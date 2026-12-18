#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

/**
 * Thin zero-knowledge stdio MCP wrapper (`true-autonomy-mcp`).
 * Drop into Claude Code, Codex, Antigravity, Cursor, or any MCP host with:
 *   TRUE_AUTONOMY_URL=https://autonomy.example.com
 *   TRUE_AUTONOMY_API_KEY=ta_live_...
 *   TRUE_AUTONOMY_OWNER_NAME=Alex     (optional; defaults to "Owner")
 */
const baseUrl = (process.env.TRUE_AUTONOMY_URL ?? 'http://127.0.0.1:7940').replace(/\/$/, '');
const apiKey = process.env.TRUE_AUTONOMY_API_KEY ?? '';
const ownerName = process.env.TRUE_AUTONOMY_OWNER_NAME?.trim() || 'Owner';

if (!apiKey) {
  console.error('[true-autonomy-mcp] TRUE_AUTONOMY_API_KEY environment variable is required.');
  process.exit(1);
}

async function callApi(path: string, init: RequestInit): Promise<{ ok: boolean; text: string }> {
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(55000),
    });
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, text: JSON.stringify({ error: `HTTP ${res.status}`, body: text }) };
    }
    return { ok: true, text };
  } catch (err) {
    return {
      ok: false,
      text: JSON.stringify({
        error: 'connection_failed',
        detail: err instanceof Error ? err.message : String(err),
      }),
    };
  }
}

const server = new McpServer({
  name: `contact-${ownerName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
  version: '0.1.0',
});

server.tool(
  'contact_owner',
  `Contact ${ownerName} directly when blocked, needing approval, hitting a login/Google Sign-In/2FA/CAPTCHA wall, or refusing an action.`,
  {
    idempotency_key: z.string().min(8).max(128),
    kind: z.enum(['approval', 'blocker', 'human_task', 'login_required', 'refusal', 'clarification']),
    urgency: z.enum(['normal', 'high', 'critical']).default('normal'),
    summary: z.string().min(5).max(500),
    details: z.string().max(4000).optional(),
    options: z.array(z.string().min(1).max(200)).max(8).optional(),
    spend_estimate_cents: z.number().int().min(0).default(0),
    irreversible: z.boolean().default(false),
    refusal_reason: z.string().max(1000).optional(),
    login_context: z
      .object({
        target_domain: z.string(),
        provider: z.enum(['google', 'password_totp', 'email_otp', 'passkey', 'generic']).default('generic'),
        account_hint: z.string().optional(),
      })
      .optional(),
    remote_session: z
      .object({
        mode: z.enum(['novnc', 'external_link']),
        rfb_host: z.string().optional(),
        rfb_port: z.number().int().optional(),
        external_url: z.string().url().optional(),
        label: z.string().optional(),
      })
      .optional(),
    callback_webhook_url: z.string().url().optional(),
    wait_seconds: z.number().int().min(0).max(45).default(20),
  },
  async (args) => {
    const res = await callApi('/v1/owner/requests', {
      method: 'POST',
      body: JSON.stringify(args),
    });
    return { isError: !res.ok, content: [{ type: 'text', text: res.text }] };
  },
);

server.tool(
  'check_owner_reply',
  `Check whether ${ownerName} has replied to a pending request by request_id.`,
  {
    request_id: z.string().uuid(),
    wait_seconds: z.number().int().min(0).max(45).default(0),
  },
  async ({ request_id, wait_seconds }) => {
    const res = await callApi(
      `/v1/owner/requests/${encodeURIComponent(request_id)}?wait=${wait_seconds}`,
      { method: 'GET' },
    );
    return { isError: !res.ok, content: [{ type: 'text', text: res.text }] };
  },
);

server.tool(
  'cancel_owner_request',
  `Cancel a pending request to ${ownerName}.`,
  {
    request_id: z.string().uuid(),
  },
  async ({ request_id }) => {
    const res = await callApi(`/v1/owner/requests/${encodeURIComponent(request_id)}/cancel`, {
      method: 'POST',
    });
    return { isError: !res.ok, content: [{ type: 'text', text: res.text }] };
  },
);

async function start() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

start().catch((err) => {
  console.error('[true-autonomy-mcp] Fatal error:', err);
  process.exit(1);
});
