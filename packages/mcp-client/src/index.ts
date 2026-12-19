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
const CLI_VERSION = '0.2.0';
const cliArgs = process.argv.slice(2);

if (cliArgs.includes('--version') || cliArgs.includes('-v')) {
  process.stdout.write(`true-autonomy-mcp ${CLI_VERSION}\n`);
  process.exit(0);
}

if (cliArgs.includes('--help') || cliArgs.includes('-h')) {
  process.stdout.write(
    [
      `true-autonomy-mcp v${CLI_VERSION} - Zero-knowledge Opaque Owner Facade MCP bridge`,
      '',
      'Usage:',
      '  true-autonomy-mcp           Start stdio MCP server (for Claude Code, Codex, Cursor, Antigravity)',
      '  true-autonomy-mcp --test    Verify connectivity to TRUE_AUTONOMY_URL and API key auth',
      '  true-autonomy-mcp --version Print CLI version',
      '  true-autonomy-mcp --help    Show this help message',
      '',
      'Environment variables:',
      '  TRUE_AUTONOMY_URL           Control plane API URL (default: http://127.0.0.1:7940)',
      '  TRUE_AUTONOMY_API_KEY       Scoped agent API key (required, starts with ta_live_)',
      '  TRUE_AUTONOMY_OWNER_NAME    Display name shown on MCP tools (default: Owner)',
      '',
    ].join('\n'),
  );
  process.exit(0);
}

const baseUrl = (process.env.TRUE_AUTONOMY_URL ?? 'http://127.0.0.1:7940').replace(/\/$/, '');
const apiKey = process.env.TRUE_AUTONOMY_API_KEY ?? '';
const ownerName = process.env.TRUE_AUTONOMY_OWNER_NAME?.trim() || 'Owner';

async function runConnectivityTest(): Promise<void> {
  if (!apiKey) {
    console.error('[true-autonomy-mcp] FAIL: TRUE_AUTONOMY_API_KEY is not set.');
    process.exit(1);
  }
  try {
    const healthRes = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(10000) });
    if (!healthRes.ok) {
      console.error(`[true-autonomy-mcp] FAIL: GET ${baseUrl}/health returned HTTP ${healthRes.status}`);
      process.exit(1);
    }

    const mcpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      signal: AbortSignal.timeout(10000),
    });
    if (!mcpRes.ok) {
      console.error(
        `[true-autonomy-mcp] FAIL: POST ${baseUrl}/mcp returned HTTP ${mcpRes.status} (check TRUE_AUTONOMY_API_KEY).`,
      );
      process.exit(1);
    }
    const payload = (await mcpRes.json()) as { result?: { tools?: { name: string }[] } };
    const toolNames = (payload.result?.tools ?? []).map((t) => t.name).join(', ');
    process.stdout.write(
      `[true-autonomy-mcp] OK: connected to ${baseUrl} as "${ownerName}" (tools: ${toolNames || 'none'})\n`,
    );
    process.exit(0);
  } catch (err) {
    console.error(
      `[true-autonomy-mcp] FAIL: unable to reach ${baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}

if (cliArgs.includes('--test')) {
  void runConnectivityTest();
} else {
  if (!apiKey) {
    console.error('[true-autonomy-mcp] TRUE_AUTONOMY_API_KEY environment variable is required.');
    process.exit(1);
  }

  const callApi = async (path: string, init: RequestInit): Promise<{ ok: boolean; text: string }> => {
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
  };

  const server = new McpServer({
    name: `contact-${ownerName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    version: CLI_VERSION,
  });

  server.tool(
    'contact_owner',
    `Contact ${ownerName} directly when blocked, needing approval, hitting a login/Google Sign-In/2FA/CAPTCHA wall, or refusing an action.`,
    {
      idempotency_key: z.string().min(8).max(128),
      kind: z.enum([
        'approval',
        'blocker',
        'human_task',
        'login_required',
        'refusal',
        'clarification',
      ]),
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
          provider: z
            .enum(['google', 'password_totp', 'email_otp', 'passkey', 'generic'])
            .default('generic'),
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

  const start = async () => {
    const transport = new StdioServerTransport();
    await server.connect(transport);
  };

  start().catch((err) => {
    console.error('[true-autonomy-mcp] Fatal error:', err);
    process.exit(1);
  });
}
