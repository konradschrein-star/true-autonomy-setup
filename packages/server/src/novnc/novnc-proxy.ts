import type { IncomingMessage } from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import {
  generateToken,
  timingSafeEqualStr,
  type BlindFillSink,
} from '@true-autonomy/core';
import { WebSocket, WebSocketServer } from 'ws';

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
}

/**
 * Validates RFB dial targets strictly against tenant allowlist to prevent SSRF.
 * Unconditionally blocks cloud metadata IPs (169.254.0.0/16) and wildcard binds.
 */
export function isAllowedRfbTarget(host: string, allowedPatterns: readonly string[]): boolean {
  const clean = host.trim().toLowerCase();
  if (!clean || clean === '0.0.0.0' || clean === '::' || clean.startsWith('169.254.')) {
    return false;
  }

  for (const pattern of allowedPatterns) {
    const p = pattern.trim().toLowerCase();
    if (p === clean) return true;
    // Tailscale CGNAT 100.64.0.0/10
    if (p === '100.64.0.0/10' && isTailscaleCgnatIp(clean)) return true;
    // Local RFC1918 convenience CIDR checks
    if (p === '127.0.0.0/8' && clean.startsWith('127.')) return true;
    if (p === '10.0.0.0/8' && clean.startsWith('10.')) return true;
  }

  return false;
}

function isTailscaleCgnatIp(ip: string): boolean {
  const octets = ip.split('.').map(Number);
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  return octets[0] === 100 && octets[1]! >= 64 && octets[1]! <= 127;
}

/**
 * Encodes an ASCII string into RFB protocol KeyEvent packets (type 4: press + release)
 * so credentials & OTP codes are typed server-side directly into the remote VNC stream
 * without ever transmitting the plaintext to a Specialist's browser.
 */
export function encodeRfbKeyEvents(text: string): Buffer {
  const buffers: Buffer[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    let keysym = code;
    if (code === 10 || code === 13) keysym = 0xff0d; // Return
    else if (code === 9) keysym = 0xff09; // Tab
    else if (code < 0x20 || code > 0x7e) continue;

    // Key down
    const down = Buffer.alloc(8);
    down.writeUInt8(4, 0); // RFB KeyEvent
    down.writeUInt8(1, 1); // down-flag = 1
    down.writeUInt16BE(0, 2); // padding
    down.writeUInt32BE(keysym, 4);
    buffers.push(down);

    // Key up
    const up = Buffer.alloc(8);
    up.writeUInt8(4, 0);
    up.writeUInt8(0, 1); // down-flag = 0
    up.writeUInt16BE(0, 2);
    up.writeUInt32BE(keysym, 4);
    buffers.push(up);
  }
  return Buffer.concat(buffers);
}

/**
 * Managed noVNC WebSocket-to-RFB Proxy (Seam S4):
 * - Single-use 60s attach tokens stored strictly in RAM, burned on WS upgrade
 * - SSRF-checked RFB targets (loopback / Tailscale / tenant allowlist)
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

    this.pendingTokens.set(params.sessionId, {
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
    const url = new URL(req.url ?? '/', 'http://localhost');
    const match = url.pathname.match(/^\/novnc\/([^/]+)\/ws$/);
    if (!match) return false;

    const sessionId = decodeURIComponent(match[1]!);
    const providedToken = url.searchParams.get('token') ?? '';

    // Origin check when configured
    const origin = req.headers.origin;
    if (
      this.allowedOrigins.length > 0 &&
      origin &&
      !this.allowedOrigins.includes(origin)
    ) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return true;
    }

    const pending = this.pendingTokens.get(sessionId);
    if (
      !pending ||
      pending.expiresAtMs <= Date.now() ||
      !timingSafeEqualStr(pending.token, providedToken)
    ) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return true;
    }

    // Single-use: burn token immediately before opening TCP upstream!
    this.pendingTokens.delete(sessionId);

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.attachBridge(ws, pending);
    });
    return true;
  }

  private attachBridge(ws: WebSocket, meta: PendingAttachToken): void {
    // Close any prior socket on the same session cleanly
    this.revokeSession(meta.sessionId, 'superseded');

    const upstream = net.createConnection({
      host: meta.targetHost,
      port: meta.targetPort,
    });

    const bridge: ActiveNoVncBridge = {
      tenantId: meta.tenantId,
      sessionId: meta.sessionId,
      clientWs: ws,
      upstreamTcp: upstream,
    };
    this.activeBridges.set(meta.sessionId, bridge);

    upstream.on('data', (chunk) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(chunk);
      }
    });

    ws.on('message', (data) => {
      if (!upstream.destroyed) {
        upstream.write(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      }
    });

    const cleanup = () => {
      if (this.activeBridges.get(meta.sessionId) === bridge) {
        this.activeBridges.delete(meta.sessionId);
      }
      if (!upstream.destroyed) upstream.destroy();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    };

    upstream.on('error', cleanup);
    upstream.on('close', cleanup);
    ws.on('close', cleanup);
    ws.on('error', cleanup);
  }

  /**
   * Server-side Blind-Fill: injects RFB KeyEvents directly into the upstream VNC stream.
   */
  async typeText(sessionId: string, text: string): Promise<void> {
    const bridge = this.activeBridges.get(sessionId);
    if (!bridge || bridge.upstreamTcp.destroyed) {
      throw new Error(`No active managed noVNC session "${sessionId}" for Blind-Fill.`);
    }
    const packet = encodeRfbKeyEvents(text);
    await new Promise<void>((resolve, reject) => {
      bridge.upstreamTcp.write(packet, (err) => (err ? reject(err) : resolve()));
    });
  }

  revokeSession(sessionId: string, reason = 'revoked'): boolean {
    this.pendingTokens.delete(sessionId);
    const bridge = this.activeBridges.get(sessionId);
    if (!bridge) return false;
    this.activeBridges.delete(sessionId);
    if (!bridge.upstreamTcp.destroyed) bridge.upstreamTcp.destroy();
    if (bridge.clientWs.readyState === WebSocket.OPEN) {
      bridge.clientWs.close(4001, reason);
    }
    return true;
  }

  revokeSessions(sessionIds: readonly string[], reason = 'revoked'): number {
    let closed = 0;
    for (const id of sessionIds) {
      if (this.revokeSession(id, reason)) closed++;
    }
    return closed;
  }

  revokeAllForTenant(tenantId: string, reason = 'kill_switch'): number {
    for (const [sid, tok] of this.pendingTokens.entries()) {
      if (tok.tenantId === tenantId) this.pendingTokens.delete(sid);
    }
    let closed = 0;
    for (const [sid, bridge] of this.activeBridges.entries()) {
      if (bridge.tenantId === tenantId) {
        if (this.revokeSession(sid, reason)) closed++;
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
    for (const [sid, tok] of this.pendingTokens.entries()) {
      if (tok.expiresAtMs <= now) this.pendingTokens.delete(sid);
    }
  }
}
