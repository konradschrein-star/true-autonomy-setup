import type { IncomingMessage } from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import {
  generateToken,
  timingSafeEqualStr,
  type BlindFillSink,
} from '@true-autonomy/core';
import { WebSocket, WebSocketServer } from 'ws';
import { parseStrictIpv4 } from '../security/url-guard.js';

interface PendingAttachToken {
  token: string;
  tenantId: string;
  sessionId: string;
  targetHost: string;
  targetPort: number;
  expiresAtMs: number;
}

interface ActiveNoVncBridge {
  tenantId: string;
  sessionId: string;
  clientWs: WebSocket;
  upstreamTcp: net.Socket;
  rfbVerified: boolean;
}

function ipv4ToUint32(octets: [number, number, number, number]): number {
  return (
    ((octets[0] << 24) >>> 0) +
    ((octets[1] << 16) >>> 0) +
    ((octets[2] << 8) >>> 0) +
    octets[3]
  );
}

function matchesIpv4Cidr(ip: string, cidr: string): boolean {
  const slashIdx = cidr.indexOf('/');
  if (slashIdx === -1) return false;
  const baseIp = parseStrictIpv4(cidr.slice(0, slashIdx));
  const prefixRaw = cidr.slice(slashIdx + 1);
  if (!baseIp || !/^\d{1,2}$/.test(prefixRaw)) return false;
  const prefix = Number(prefixRaw);
  if (prefix < 0 || prefix > 32) return false;

  const targetIp = parseStrictIpv4(ip);
  if (!targetIp) return false;

  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipv4ToUint32(targetIp) & mask) === (ipv4ToUint32(baseIp) & mask);
}

/**
 * Validates RFB dial targets strictly against tenant allowlist to prevent SSRF.
 * Unconditionally blocks cloud metadata IPs (169.254.0.0/16), link-local IPv6,
 * IPv4-mapped IPv6, octal/hex IP obfuscations, and wildcard binds.
 */
export function isAllowedRfbTarget(host: string, allowedPatterns: readonly string[]): boolean {
  const clean = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return false;
  if (
    clean === '0.0.0.0' ||
    clean === '::' ||
    clean === '::0' ||
    clean.startsWith('169.254.') ||
    clean.startsWith('fe80:') ||
    clean.startsWith('::ffff:') ||
    clean.startsWith('0:0:0:0:0:ffff:')
  ) {
    return false;
  }

  // Reject octal/hex/integer IPv4 obfuscation (e.g. 0100.0100.1.1, 2130706433, 0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(clean)) return false;
  if (/^[0-9a-fx.]+$/i.test(clean) && !parseStrictIpv4(clean)) return false;

  for (const pattern of allowedPatterns) {
    const p = pattern.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!p) continue;
    if (p.includes('/')) {
      if (matchesIpv4Cidr(clean, p)) return true;
      continue;
    }
    if (p === clean) return true;
  }

  return false;
}

const SHIFTED_ASCII = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZ~!@#$%^&*()_+{}|:"<>?');
const KEYSYM_SHIFT_L = 0xffe1;

function writeRfbKeyEvent(keysym: number, down: boolean): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeUInt8(4, 0); // RFB KeyEvent
  buf.writeUInt8(down ? 1 : 0, 1);
  buf.writeUInt16BE(0, 2);
  buf.writeUInt32BE(keysym >>> 0, 4);
  return buf;
}

/**
 * Encodes UTF-8 text into RFB protocol KeyEvent packets (type 4: press + release),
 * including Shift_L wrapping for shifted ASCII characters and X11 Unicode keysyms,
 * so credentials & OTP codes are typed server-side directly into the remote VNC stream
 * without ever transmitting the plaintext to a Specialist's browser.
 */
export function encodeRfbKeyEvents(text: string): Buffer {
  const normalized = text.replace(/\r\n/g, '\n');
  const buffers: Buffer[] = [];
  for (const ch of normalized) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;

    let keysym: number;
    let needsShift = false;

    if (cp === 10 || cp === 13) {
      keysym = 0xff0d; // Return
    } else if (cp === 9) {
      keysym = 0xff09; // Tab
    } else if (cp >= 0x20 && cp <= 0x7e) {
      keysym = cp;
      needsShift = SHIFTED_ASCII.has(ch);
    } else if (cp >= 0xa0 && cp <= 0xff) {
      keysym = cp; // Latin-1 maps directly in X11 keysyms
    } else if (cp > 0xff && cp <= 0x10ffff) {
      keysym = 0x01000000 | cp; // X11 direct Unicode keysym
    } else {
      continue;
    }

    if (needsShift) buffers.push(writeRfbKeyEvent(KEYSYM_SHIFT_L, true));
    buffers.push(writeRfbKeyEvent(keysym, true));
    buffers.push(writeRfbKeyEvent(keysym, false));
    if (needsShift) buffers.push(writeRfbKeyEvent(KEYSYM_SHIFT_L, false));
  }
  return Buffer.concat(buffers);
}

function rawDataToBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) {
    return Buffer.concat(data.map((item) => (Buffer.isBuffer(item) ? item : Buffer.from(item))));
  }
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return Buffer.from(String(data));
}

/**
 * Managed noVNC WebSocket-to-RFB Proxy (Seam S4):
 * - Single-use 60s attach tokens stored strictly in RAM, burned on WS upgrade
 * - SSRF-checked RFB targets (tenant allowlist + strict canonical IP validation)
 * - RFB protocol banner verification (`RFB `) before forwarding client traffic
 * - Active socket registry for instant revocation on Handback, TTL, or Kill Switch
 * - Implements BlindFillSink for zero-knowledge server-side credential typing
 */
export class ManagedNoVncProxy implements BlindFillSink {
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly pendingTokens = new Map<string, PendingAttachToken>();
  private readonly activeBridges = new Map<string, ActiveNoVncBridge>();

  constructor(private readonly allowedOrigins: readonly string[] = []) {}

  mintAttachToken(params: {
    tenantId: string;
    sessionId: string;
    targetHost: string;
    targetPort: number;
    allowedRfbHosts: readonly string[];
    ttlSeconds?: number;
  }): { attachToken: string; expiresAt: string } {
    if (!isAllowedRfbTarget(params.targetHost, params.allowedRfbHosts)) {
      throw new Error(`RFB target host "${params.targetHost}" rejected by SSRF allowlist.`);
    }

    this.pruneExpiredTokens();
    const token = generateToken(32);
    const expiresAtMs = Date.now() + (params.ttlSeconds ?? 60) * 1000;

    this.pendingTokens.set(token, {
      token,
      tenantId: params.tenantId,
      sessionId: params.sessionId,
      targetHost: params.targetHost,
      targetPort: params.targetPort,
      expiresAtMs,
    });

    return {
      attachToken: token,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    let url: URL;
    let sessionId: string;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
      const match = url.pathname.match(/^\/novnc\/([^/]+)\/ws$/);
      if (!match) return false;
      sessionId = decodeURIComponent(match[1]!);
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return true;
    }

    const providedToken = url.searchParams.get('token') ?? '';

    // Origin check when configured: require an explicit matching Origin header
    const origin = req.headers.origin;
    if (
      this.allowedOrigins.length > 0 &&
      (!origin || !this.allowedOrigins.includes(origin))
    ) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return true;
    }

    const pending = this.pendingTokens.get(providedToken);
    if (
      !pending ||
      pending.sessionId !== sessionId ||
      pending.expiresAtMs <= Date.now() ||
      !timingSafeEqualStr(pending.token, providedToken)
    ) {
      if (pending && pending.expiresAtMs <= Date.now()) {
        this.pendingTokens.delete(providedToken);
      }
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return true;
    }

    // Single-use: burn token immediately before opening TCP upstream!
    this.pendingTokens.delete(providedToken);

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.attachBridge(ws, pending);
    });
    return true;
  }

  private attachBridge(ws: WebSocket, meta: PendingAttachToken): void {
    // Close only a prior active bridge on the same session (do not delete newer pending tokens)
    this.closeActiveBridge(meta.sessionId, 'superseded');

    const upstream = net.createConnection({
      host: meta.targetHost,
      port: meta.targetPort,
    });

    const bridge: ActiveNoVncBridge = {
      tenantId: meta.tenantId,
      sessionId: meta.sessionId,
      clientWs: ws,
      upstreamTcp: upstream,
      rfbVerified: false,
    };
    this.activeBridges.set(meta.sessionId, bridge);

    let bannerBuf = Buffer.alloc(0);
    const queuedClientFrames: Buffer[] = [];

    const cleanup = (closeCode = 1000, closeReason = '') => {
      clearTimeout(bannerTimer);
      if (this.activeBridges.get(meta.sessionId) === bridge) {
        this.activeBridges.delete(meta.sessionId);
      }
      if (!upstream.destroyed) upstream.destroy();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(closeCode, closeReason);
      }
    };

    const bannerTimer = setTimeout(() => {
      if (!bridge.rfbVerified) {
        cleanup(4002, 'rfb_banner_timeout');
      }
    }, 5000);

    upstream.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (!bridge.rfbVerified) {
        bannerBuf = Buffer.concat([bannerBuf, buf]);
        if (bannerBuf.length < 4) return;
        if (!bannerBuf.subarray(0, 4).equals(Buffer.from('RFB '))) {
          cleanup(4002, 'invalid_rfb_upstream');
          return;
        }
        bridge.rfbVerified = true;
        clearTimeout(bannerTimer);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(bannerBuf);
        }
        bannerBuf = Buffer.alloc(0);
        for (const frame of queuedClientFrames.splice(0)) {
          if (!upstream.destroyed) upstream.write(frame);
        }
        return;
      }

      if (ws.readyState === WebSocket.OPEN) {
        ws.send(buf);
      }
    });

    ws.on('message', (data) => {
      if (upstream.destroyed) return;
      const buf = rawDataToBuffer(data);
      if (!bridge.rfbVerified) {
        if (queuedClientFrames.length < 32) {
          queuedClientFrames.push(buf);
        }
        return;
      }
      upstream.write(buf);
    });

    upstream.on('error', () => cleanup());
    upstream.on('close', () => cleanup());
    ws.on('close', () => cleanup());
    ws.on('error', () => cleanup());
  }

  private closeActiveBridge(sessionId: string, reason: string): boolean {
    const bridge = this.activeBridges.get(sessionId);
    if (!bridge) return false;
    this.activeBridges.delete(sessionId);
    if (!bridge.upstreamTcp.destroyed) bridge.upstreamTcp.destroy();
    if (bridge.clientWs.readyState === WebSocket.OPEN) {
      bridge.clientWs.close(4001, reason);
    }
    return true;
  }

  /**
   * Server-side Blind-Fill: injects RFB KeyEvents directly into the upstream VNC stream.
   */
  async typeText(sessionId: string, text: string): Promise<void> {
    const bridge = this.activeBridges.get(sessionId);
    if (!bridge || bridge.upstreamTcp.destroyed || !bridge.rfbVerified) {
      throw new Error(`No active managed noVNC session "${sessionId}" for Blind-Fill.`);
    }
    const packet = encodeRfbKeyEvents(text);
    await new Promise<void>((resolve, reject) => {
      bridge.upstreamTcp.write(packet, (err) => (err ? reject(err) : resolve()));
    });
  }

  revokeSession(sessionId: string, reason = 'revoked'): boolean {
    for (const [tok, pending] of this.pendingTokens.entries()) {
      if (pending.sessionId === sessionId) this.pendingTokens.delete(tok);
    }
    return this.closeActiveBridge(sessionId, reason);
  }

  revokeSessions(sessionIds: readonly string[], reason = 'revoked'): number {
    let closed = 0;
    for (const id of sessionIds) {
      if (this.revokeSession(id, reason)) closed++;
    }
    return closed;
  }

  revokeAllForTenant(tenantId: string, reason = 'kill_switch'): number {
    for (const [tok, pending] of this.pendingTokens.entries()) {
      if (pending.tenantId === tenantId) this.pendingTokens.delete(tok);
    }
    let closed = 0;
    for (const [sid, bridge] of this.activeBridges.entries()) {
      if (bridge.tenantId === tenantId) {
        if (this.closeActiveBridge(sid, reason)) closed++;
      }
    }
    return closed;
  }

  activeSessionCount(tenantId?: string): number {
    if (!tenantId) return this.activeBridges.size;
    let count = 0;
    for (const bridge of this.activeBridges.values()) {
      if (bridge.tenantId === tenantId) count++;
    }
    return count;
  }

  private pruneExpiredTokens(): void {
    const now = Date.now();
    for (const [tok, pending] of this.pendingTokens.entries()) {
      if (pending.expiresAtMs <= now) this.pendingTokens.delete(tok);
    }
  }
}
