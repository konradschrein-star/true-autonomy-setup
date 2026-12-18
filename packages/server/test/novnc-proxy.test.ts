import http from 'node:http';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  encodeRfbKeyEvents,
  isAllowedRfbTarget,
  ManagedNoVncProxy,
} from '../src/novnc/novnc-proxy.js';

describe('Seam S4: ManagedNoVncProxy (Single-Use Token, SSRF Block, Blind-Fill RFB, Kill Switch)', () => {
  let mockRfbServer: net.Server;
  let mockRfbPort: number;
  let httpServer: http.Server;
  let httpPort: number;
  let proxy: ManagedNoVncProxy;
  const receivedRfbChunks: Buffer[] = [];

  beforeEach(async () => {
    receivedRfbChunks.length = 0;

    // Mock upstream VNC/RFB TCP server
    mockRfbServer = net.createServer((socket) => {
      socket.write(Buffer.from('RFB 003.008\n'));
      socket.on('data', (chunk) => {
        receivedRfbChunks.push(Buffer.from(chunk));
      });
    });
    await new Promise<void>((resolve) => {
      mockRfbServer.listen(0, '127.0.0.1', () => {
        mockRfbPort = (mockRfbServer.address() as net.AddressInfo).port;
        resolve();
      });
    });

    proxy = new ManagedNoVncProxy(['http://localhost:7901']);
    httpServer = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    httpServer.on('upgrade', (req, socket, head) => {
      if (!proxy.handleUpgrade(req, socket, head)) {
        socket.destroy();
      }
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        httpPort = (httpServer.address() as net.AddressInfo).port;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockRfbServer.close(() => resolve()));
  });

  it('rejects cloud metadata SSRF targets and unallowed external IPs', () => {
    const allowlist = ['127.0.0.1', '::1', '100.64.0.0/10'];
    expect(isAllowedRfbTarget('127.0.0.1', allowlist)).toBe(true);
    expect(isAllowedRfbTarget('100.88.12.5', allowlist)).toBe(true);
    expect(isAllowedRfbTarget('169.254.169.254', allowlist)).toBe(false);
    expect(isAllowedRfbTarget('8.8.8.8', allowlist)).toBe(false);
    expect(isAllowedRfbTarget('0.0.0.0', allowlist)).toBe(false);

    expect(() =>
      proxy.mintAttachToken({
        tenantId: 't-1',
        sessionId: 's-ssrf',
        targetHost: '169.254.169.254',
        targetPort: 5900,
        allowedRfbHosts: allowlist,
      }),
    ).toThrow(/SSRF/i);
  });

  it('burns single-use attach token on first connect, injects RFB Blind-Fill keystrokes, and severs socket on Kill Switch', async () => {
    const { attachToken } = proxy.mintAttachToken({
      tenantId: 'tenant-1',
      sessionId: 'sess-live-1',
      targetHost: '127.0.0.1',
      targetPort: mockRfbPort,
      allowedRfbHosts: ['127.0.0.1'],
    });

    const url = `ws://127.0.0.1:${httpPort}/novnc/sess-live-1/ws?token=${encodeURIComponent(attachToken)}`;
    const ws = new WebSocket(url, { headers: { Origin: 'http://localhost:7901' } });

    const firstMsg = await new Promise<Buffer>((resolve, reject) => {
      ws.once('message', (data) => resolve(Buffer.from(data as Buffer)));
      ws.once('error', reject);
    });
    expect(firstMsg.toString('utf8')).toBe('RFB 003.008\n');
    expect(proxy.activeSessionCount('tenant-1')).toBe(1);

    // Replaying the same attach token MUST fail closed with 401
    const replayStatus = await new Promise<number>((resolve) => {
      const replayWs = new WebSocket(url, { headers: { Origin: 'http://localhost:7901' } });
      replayWs.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      replayWs.once('open', () => {
        replayWs.close();
        resolve(200);
      });
    });
    expect(replayStatus).toBe(401);

    // Server-side Blind-Fill writes RFB KeyEvents directly to upstream VNC TCP socket
    await proxy.typeText('sess-live-1', 'Ab1');
    await new Promise((r) => setTimeout(r, 30));
    const combined = Buffer.concat(receivedRfbChunks);
    expect(combined.equals(encodeRfbKeyEvents('Ab1'))).toBe(true);

    // Kill Switch severs the open WebSocket immediately with code 4001
    const closePromise = new Promise<number>((resolve) => {
      ws.once('close', (code) => resolve(code));
    });
    const closedCount = proxy.revokeAllForTenant('tenant-1', 'kill_switch_armed');
    expect(closedCount).toBe(1);
    expect(await closePromise).toBe(4001);
    expect(proxy.activeSessionCount('tenant-1')).toBe(0);
  });

  it('blocks octal/prefix/IPv6-mapped SSRF targets, malformed upgrade URLs, missing Origin, and non-RFB TCP upstreams', async () => {
    const allowlist = ['127.0.0.1', '::1', '100.64.0.0/10', '127.0.0.0/8'];
    expect(isAllowedRfbTarget('0100.0100.1.1', allowlist)).toBe(false);
    expect(isAllowedRfbTarget('127.evil.com', allowlist)).toBe(false);
    expect(isAllowedRfbTarget('::ffff:169.254.169.254', allowlist)).toBe(false);
    expect(isAllowedRfbTarget('fe80::1', allowlist)).toBe(false);
    expect(isAllowedRfbTarget('2130706433', allowlist)).toBe(false);

    // Malformed percent encoding must return 400 cleanly without crashing
    const badEncodingStatus = await new Promise<number>((resolve) => {
      const badWs = new WebSocket(`ws://127.0.0.1:${httpPort}/novnc/%ZZ/ws?token=abc`, {
        headers: { Origin: 'http://localhost:7901' },
      });
      badWs.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      badWs.once('error', () => resolve(400));
    });
    expect(badEncodingStatus).toBe(400);

    // Missing Origin header must be rejected with 403 when allowedOrigins is non-empty
    const mintedForOrigin = proxy.mintAttachToken({
      tenantId: 'tenant-1',
      sessionId: 'sess-origin-check',
      targetHost: '127.0.0.1',
      targetPort: mockRfbPort,
      allowedRfbHosts: ['127.0.0.1'],
    });
    const missingOriginStatus = await new Promise<number>((resolve) => {
      const noOriginWs = new WebSocket(
        `ws://127.0.0.1:${httpPort}/novnc/sess-origin-check/ws?token=${encodeURIComponent(mintedForOrigin.attachToken)}`,
      );
      noOriginWs.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    });
    expect(missingOriginStatus).toBe(403);

    // Non-RFB upstream (e.g. HTTP server) is terminated immediately with close code 4002
    const fakeHttpUpstream = net.createServer((socket) => {
      socket.write(Buffer.from('HTTP/1.1 200 OK\r\n\r\n'));
    });
    let fakeHttpPort = 0;
    await new Promise<void>((resolve) => {
      fakeHttpUpstream.listen(0, '127.0.0.1', () => {
        fakeHttpPort = (fakeHttpUpstream.address() as net.AddressInfo).port;
        resolve();
      });
    });

    try {
      const mintedBadProto = proxy.mintAttachToken({
        tenantId: 'tenant-1',
        sessionId: 'sess-http-tunnel',
        targetHost: '127.0.0.1',
        targetPort: fakeHttpPort,
        allowedRfbHosts: ['127.0.0.1'],
      });
      const ws = new WebSocket(
        `ws://127.0.0.1:${httpPort}/novnc/sess-http-tunnel/ws?token=${encodeURIComponent(mintedBadProto.attachToken)}`,
        { headers: { Origin: 'http://localhost:7901' } },
      );
      const closeCode = await new Promise<number>((resolve) => {
        ws.once('close', (code) => resolve(code));
      });
      expect(closeCode).toBe(4002);
    } finally {
      await new Promise<void>((resolve) => fakeHttpUpstream.close(() => resolve()));
    }
  });
});
