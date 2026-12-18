import { PGlite } from '@electric-sql/pglite';
import {
  bootstrapDatabase,
  createPgliteDb,
  generateMasterKekHex,
  type HqDecisionInput,
} from '@true-autonomy/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChannelDispatcher, EscalationNotificationPayload } from '../src/adapters/channels.js';
import type { HqAgentAdapter } from '../src/adapters/hq-supervisor.js';
import { createServerRuntime, type ServerRuntime } from '../src/app.js';

describe('Seam S5: Owner-Facade HTTP + MCP + Cockpit + Portal + Bark/Telegram E2E', () => {
  let pgClient: PGlite;
  let runtime: ServerRuntime;
  const telegramCalls: EscalationNotificationPayload[] = [];
  const barkCalls: EscalationNotificationPayload[] = [];
  let hqMockDecision: HqDecisionInput = {
    action: 'resolve',
    directiveType: 'approved',
    message: 'Yes, go ahead and publish the report.',
  };

  beforeEach(async () => {
    telegramCalls.length = 0;
    barkCalls.length = 0;
    hqMockDecision = {
      action: 'resolve',
      directiveType: 'approved',
      message: 'Yes, go ahead and publish the report.',
    };

    pgClient = new PGlite();
    const db = createPgliteDb(pgClient);
    await bootstrapDatabase(pgClient);

    const fakeChannels: ChannelDispatcher = {
      async sendTelegram(_cfg, payload) {
        telegramCalls.push(payload);
        return { ok: true, channel: 'telegram', status: 200 };
      },
      async sendBark(_cfg, payload) {
        barkCalls.push(payload);
        return { ok: true, channel: 'bark', status: 200 };
      },
      async sendResendEmail() {
        return { ok: true, channel: 'resend', status: 200 };
      },
      async sendSignedWebhook() {
        return { ok: true, channel: 'webhook', status: 200 };
      },
    };

    const fakeHq: HqAgentAdapter = {
      async evaluate() {
        return hqMockDecision;
      },
    };

    runtime = createServerRuntime({
      db,
      masterKekHex: generateMasterKekHex(),
      sessionSecret: 'test-session-secret-with-at-least-32-chars',
      publicBaseUrl: 'http://localhost:7901',
      publicApiUrl: 'http://localhost:7900',
      hqAdapter: fakeHq,
      channels: fakeChannels,
    });
  });

  afterEach(async () => {
    await pgClient.close();
  });

  async function signupAndCreateApiKey(ownerDisplayName = 'Konrad') {
    const signupRes = await runtime.app.request('/v1/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `${ownerDisplayName.toLowerCase()}@example.com`,
        password: 'VeryStrongPassword!1',
        displayName: ownerDisplayName,
        workspaceName: `${ownerDisplayName} HQ`,
        ownerDisplayName,
      }),
    });
    expect(signupRes.status).toBe(201);
    const signup = (await signupRes.json()) as {
      token: string;
      tenant: { id: string; slug: string; ownerDisplayName: string };
    };

    const keyRes = await runtime.app.request('/v1/cockpit/api-keys', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${signup.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ label: 'ai-os-prod' }),
    });
    expect(keyRes.status).toBe(201);
    const key = (await keyRes.json()) as { plaintextKey: string };

    return {
      sessionToken: signup.token,
      tenant: signup.tenant,
      apiKey: key.plaintextKey,
    };
  }

  it('rejects unauthenticated calls fail-closed and interpolates owner_display_name over MCP & REST', async () => {
    const unauth = await runtime.app.request('/v1/owner/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(unauth.status).toBe(401);

    const { apiKey } = await signupAndCreateApiKey('Konrad');

    // MCP tools/list interpolates "Konrad" cleanly and exposes zero internal terms
    const mcpListRes = await runtime.app.request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(mcpListRes.status).toBe(200);
    const mcpListText = await mcpListRes.text();
    expect(mcpListText).toContain('Contact Konrad directly');
    expect(mcpListText).not.toContain('hq_agent');
    expect(mcpListText).not.toContain('vetted_contractor');

    // Fast HQ Supervisor resolves synchronously within wait_seconds!
    const reqRes = await runtime.app.request('/v1/owner/requests', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotency_key: 'fast-hq-00001',
        kind: 'approval',
        urgency: 'normal',
        summary: 'Confirm exporting weekly YouTube metrics',
        wait_seconds: 5,
      }),
    });
    expect(reqRes.status).toBe(201);
    const reply = (await reqRes.json()) as {
      owner_name: string;
      status: string;
      directive?: { type: string; message: string };
    };
    expect(reply.owner_name).toBe('Konrad');
    expect(reply.status).toBe('directive_ready');
    expect(reply.directive?.type).toBe('approved');
    expect(reply.directive?.message).toBe('Yes, go ahead and publish the report.');
  });

  it('routes critical Agent Refusal to Owner via Telegram + Bark and supports Telegram /kill emergency stop', async () => {
    const { sessionToken, tenant, apiKey } = await signupAndCreateApiKey('Konrad');

    // Configure Telegram & Bark channels
    await runtime.app.request('/v1/cockpit/channels', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'telegram',
        label: 'Konrad TG',
        config: { botToken: 'fake-bot', chatId: '123456' },
      }),
    });
    await runtime.app.request('/v1/cockpit/channels', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'bark',
        label: 'Konrad iPhone Bark',
        routingRole: 'owner_critical',
        config: { endpointUrl: 'https://api.day.app/push', deviceKey: 'dev-key' },
      }),
    });

    const refusalRes = await runtime.app.request('/v1/owner/requests', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotency_key: 'refusal-00001',
        kind: 'refusal',
        urgency: 'critical',
        summary: 'Stopping before wiring funds to unverified IBAN',
        refusal_reason: 'Destination IBAN is not on allowlist',
        wait_seconds: 0,
      }),
    });
    expect(refusalRes.status).toBe(201);
    const refusalReply = (await refusalRes.json()) as { request_id: string; status: string };
    expect(refusalReply.status).toBe('waiting_for_owner');

    await new Promise((r) => setTimeout(r, 50));
    expect(telegramCalls.length).toBe(1);
    expect(barkCalls.length).toBe(1);
    expect(barkCalls[0]?.urgency).toBe('critical');

    // Owner triggers `/kill` straight from Telegram!
    const killRes = await runtime.app.request(`/v1/webhooks/telegram/${tenant.slug}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: { chat: { id: 123456 }, text: '/kill Stop everything now' },
      }),
    });
    expect(killRes.status).toBe(200);

    // Waiting worker polls and immediately receives terminate_task from Konrad
    const pollRes = await runtime.app.request(`/v1/owner/requests/${refusalReply.request_id}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const polled = (await pollRes.json()) as {
      status: string;
      directive?: { type: string };
    };
    expect(polled.status).toBe('directive_ready');
    expect(polled.directive?.type).toBe('terminate_task');

    // Audit chain remains 100% intact
    const verifyRes = await runtime.app.request('/v1/cockpit/audit/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    const verify = (await verifyRes.json()) as { valid: boolean };
    expect(verify.valid).toBe(true);
  });

  it('ingests verification email OTP via inbound webhook and keeps Built-In Vault secrets hidden from Portal response', async () => {
    const { sessionToken, apiKey } = await signupAndCreateApiKey('Owner');

    // Create Built-In Vault Login item
    await runtime.app.request('/v1/cockpit/vault-items', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: 'Google Workspace Primary',
        domain: 'accounts.google.com',
        username: 'ops@example.com',
        password: 'NeverLeakThisPassword!88',
        totpSeed: 'JBSWY3DPEHPK3PXP',
        humanOnly: true,
      }),
    });

    // Create inbound verification webhook & push a Google OTP email
    const inboxRes = await runtime.app.request('/v1/cockpit/verification-inboxes', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ inboxAddress: 'verify@example.com' }),
    });
    expect(inboxRes.status).toBe(201);
    const { inboundWebhookUrl } = (await inboxRes.json()) as { inboundWebhookUrl: string };
    const webhookPath = new URL(inboundWebhookUrl).pathname;

    const inboundRes = await runtime.app.request(webhookPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'noreply@google.com',
        subject: 'Your Google verification code',
        text: 'Use code 739104 to finish signing in.',
      }),
    });
    expect(inboundRes.status).toBe(200);
    const inboundData = (await inboundRes.json()) as { codeFound: boolean };
    expect(inboundData.codeFound).toBe(true);

    // Submit a Google Sign-In login_required escalation with a managed noVNC session
    const created = await runtime.engine.submitOwnerRequest(
      (await runtime.engine.authenticateApiKey(apiKey))!.tenant.id,
      (await runtime.engine.authenticateApiKey(apiKey))!.apiKeyId,
      {
        idempotency_key: 'google-login-001',
        kind: 'login_required',
        urgency: 'normal',
        summary: 'Google Sign-In required on browser session',
        spend_estimate_cents: 0,
        irreversible: false,
        login_context: { target_domain: 'accounts.google.com', provider: 'google' },
        remote_session: { mode: 'novnc', rfb_host: '127.0.0.1', rfb_port: 16010 },
        wait_seconds: 0,
      },
    );

    const portalRes = await runtime.app.request(`/v1/portal/${created.portalToken}`);
    expect(portalRes.status).toBe(200);
    const portalText = await portalRes.text();
    expect(portalText).toContain('Google Workspace Primary');
    expect(portalText).not.toContain('NeverLeakThisPassword!88');
    expect(portalText).not.toContain('JBSWY3DPEHPK3PXP');

    // Verify noVNC embed page is served with no-store headers and hash scrubbing
    const embedRes = await runtime.app.request('/novnc-assets/embed.html');
    expect(embedRes.status).toBe(200);
    expect(embedRes.headers.get('cache-control')).toContain('no-store');
    expect(await embedRes.text()).toContain('history.replaceState');
  });

  it('auto-escalates Specialist SLA breach to Owner and supports Cockpit simulator + full CRUD delete/revoke', async () => {
    const { sessionToken, tenant, apiKey } = await signupAndCreateApiKey('Konrad');

    // Wire Telegram channel + Specialist with 10-min SLA
    const tgChRes = await runtime.app.request('/v1/cockpit/channels', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'telegram',
        label: 'Owner TG',
        config: { botToken: 'fake-bot', chatId: '777' },
      }),
    });
    const { channel } = (await tgChRes.json()) as { channel: { id: string } };

    const specRes = await runtime.app.request('/v1/cockpit/specialists', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Slow VA',
        email: 'va@example.com',
        trustTier: 'vetted_contractor',
        skills: ['captcha'],
        slaMinutes: 10,
      }),
    });
    const { specialist } = (await specRes.json()) as { specialist: { id: string } };

    // Submit human_task -> assigned to specialist
    const reqRes = await runtime.app.request('/v1/owner/requests', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotency_key: 'sla-breach-001',
        kind: 'human_task',
        urgency: 'high',
        summary: 'Solve vendor onboarding CAPTCHA',
        wait_seconds: 0,
      }),
    });
    const created = (await reqRes.json()) as { request_id: string };
    await new Promise((r) => setTimeout(r, 40));

    // Trigger Specialist SLA breach -> escalates to Owner and fires Telegram!
    await runtime.coordinator.handleSpecialistSlaBreach(tenant.id, created.request_id);
    expect(telegramCalls.length).toBe(1);

    // Cockpit 1-click simulator works + portal link rotation works
    const simRes = await runtime.app.request('/v1/cockpit/simulate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'login_required', urgency: 'normal' }),
    });
    expect(simRes.status).toBe(201);
    const sim = (await simRes.json()) as { escalationId: string; portalUrl: string | null };
    expect(sim.portalUrl).toContain('/portal/');

    const rotRes = await runtime.app.request(
      `/v1/cockpit/escalations/${sim.escalationId}/portal-link`,
      { method: 'POST', headers: { Authorization: `Bearer ${sessionToken}` } },
    );
    expect(rotRes.status).toBe(200);

    // Clean delete endpoints work
    const delSpec = await runtime.app.request(`/v1/cockpit/specialists/${specialist.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    expect(delSpec.status).toBe(200);

    const delCh = await runtime.app.request(`/v1/cockpit/channels/${channel.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    expect(delCh.status).toBe(200);
  });
});
