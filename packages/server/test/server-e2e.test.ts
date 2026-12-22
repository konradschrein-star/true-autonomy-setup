import { createHmac } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import {
  bootstrapDatabase,
  createPgliteDb,
  generateMasterKekHex,
  generateTotpCode,
  hashPassword,
  tenantMemberships,
  users,
  type HqDecisionInput,
} from '@true-autonomy/core';
import { signCockpitSession } from '../src/auth/session-auth.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChannelDispatcher, EscalationNotificationPayload } from '../src/adapters/channels.js';
import { createLiveHqAgentAdapter, type HqAgentAdapter } from '../src/adapters/hq-supervisor.js';
import type { RunPodAdapter } from '../src/adapters/runpod.js';
import { createServerRuntime, type ServerRuntime } from '../src/app.js';

describe('Seam S5: Owner-Facade HTTP + MCP + Cockpit + Portal + Bark/Telegram E2E', () => {
  let pgClient: PGlite;
  let runtime: ServerRuntime;
  const telegramCalls: EscalationNotificationPayload[] = [];
  const telegramTextCalls: string[] = [];
  const telegramAckCalls: { callbackQueryId: string; text: string }[] = [];
  const telegramEditCalls: { messageId: string; htmlText: string }[] = [];
  const barkCalls: EscalationNotificationPayload[] = [];
  let nextTgMsgId = 9000;
  let hqMockDecision: HqDecisionInput = {
    action: 'resolve',
    directiveType: 'approved',
    message: 'Yes, go ahead and publish the report.',
  };

  beforeEach(async () => {
    telegramCalls.length = 0;
    telegramTextCalls.length = 0;
    telegramAckCalls.length = 0;
    telegramEditCalls.length = 0;
    barkCalls.length = 0;
    nextTgMsgId = 9000;
    hqMockDecision = {
      action: 'resolve',
      directiveType: 'approved',
      message: 'Yes, go ahead and publish the report.',
    };

    pgClient = new PGlite();
    const db = createPgliteDb(pgClient);
    await bootstrapDatabase(pgClient);

    const slackCalls: EscalationNotificationPayload[] = [];
    const discordCalls: EscalationNotificationPayload[] = [];
    const transactionalEmails: { toEmail: string; subject: string; html: string }[] = [];

    const fakeChannels: ChannelDispatcher = {
      async sendTelegram(_cfg, payload) {
        telegramCalls.push(payload);
        nextTgMsgId += 1;
        return { ok: true, channel: 'telegram', status: 200, messageId: String(nextTgMsgId) };
      },
      async sendTelegramText(_cfg, htmlText) {
        telegramTextCalls.push(htmlText);
        return { ok: true, channel: 'telegram', status: 200 };
      },
      async answerTelegramCallback(_botToken, callbackQueryId, text) {
        telegramAckCalls.push({ callbackQueryId, text });
      },
      async editTelegramMessage(_botToken, _chatId, messageId, htmlText) {
        telegramEditCalls.push({ messageId, htmlText });
      },
      async sendBark(_cfg, payload) {
        barkCalls.push(payload);
        return { ok: true, channel: 'bark', status: 200 };
      },
      async sendSlack(_cfg, payload) {
        slackCalls.push(payload);
        return { ok: true, channel: 'slack', status: 200 };
      },
      async sendDiscord(_cfg, payload) {
        discordCalls.push(payload);
        return { ok: true, channel: 'discord', status: 200 };
      },
      async sendResendEmail() {
        return { ok: true, channel: 'resend', status: 200 };
      },
      async sendResendTransactionalEmail(_cfg, params) {
        transactionalEmails.push(params);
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

  async function signupAndCreateApiKey(ownerDisplayName = 'Alex') {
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
      body: JSON.stringify({ label: 'prod-worker' }),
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

    const { apiKey } = await signupAndCreateApiKey('Alex');

    // MCP tools/list interpolates "Alex" cleanly and exposes zero internal terms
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
    expect(mcpListText).toContain('Contact Alex directly');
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
    expect(reply.owner_name).toBe('Alex');
    expect(reply.status).toBe('directive_ready');
    expect(reply.directive?.type).toBe('approved');
    expect(reply.directive?.message).toBe('Yes, go ahead and publish the report.');
  });

  it('routes critical Agent Refusal to Owner via Telegram + Bark and supports Telegram /kill emergency stop', async () => {
    const { sessionToken, tenant, apiKey } = await signupAndCreateApiKey('Alex');

    // Configure Telegram & Bark channels
    const tgSetupRes = await runtime.app.request('/v1/cockpit/channels', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'telegram',
        label: 'Owner TG',
        config: { botToken: 'fake-bot', chatId: '123456' },
      }),
    });
    expect(tgSetupRes.status).toBe(201);
    const { webhookSecret } = (await tgSetupRes.json()) as { webhookSecret: string };
    expect(webhookSecret).toBeTruthy();
    await runtime.app.request('/v1/cockpit/channels', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'bark',
        label: 'Owner iPhone Bark',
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

    // Spoofed Telegram `/kill` without X-Telegram-Bot-Api-Secret-Token MUST fail closed (401)!
    const spoofedKillRes = await runtime.app.request(`/v1/webhooks/telegram/${tenant.slug}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: { chat: { id: 123456 }, text: '/kill Spoofed emergency stop' },
      }),
    });
    expect(spoofedKillRes.status).toBe(401);

    // Authenticated Owner triggers `/kill` straight from Telegram!
    const killRes = await runtime.app.request(`/v1/webhooks/telegram/${tenant.slug}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': webhookSecret,
      },
      body: JSON.stringify({
        message: { chat: { id: 123456 }, text: '/kill Stop everything now' },
      }),
    });
    expect(killRes.status).toBe(200);

    // Waiting worker polls and immediately receives terminate_task from Alex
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
    const { sessionToken, tenant, apiKey } = await signupAndCreateApiKey('Alex');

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

  it('enforces portal confinement (ad-hoc hold, external_pro no vault, domainless no vault), MCP negotiation, self_hosted signup lock, and owner-only RBAC', async () => {
    const { sessionToken, tenant, apiKey } = await signupAndCreateApiKey('Alex');

    // Add a vault login item
    await runtime.app.request('/v1/cockpit/vault-items', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: 'Google Vault Secret',
        domain: 'accounts.google.com',
        username: 'ops@example.com',
        password: 'TopSecretPassword!99',
      }),
    });

    // 1. Domainless escalation portal must return ZERO vault items (no full-vault leak)
    const auth = (await runtime.engine.authenticateApiKey(apiKey))!;
    const domainless = await runtime.engine.submitOwnerRequest(auth.tenant.id, auth.apiKeyId, {
      idempotency_key: 'domainless-portal-01',
      kind: 'human_task',
      urgency: 'normal',
      summary: 'Solve CAPTCHA with no target domain',
      spend_estimate_cents: 0,
      irreversible: false,
      remote_session: { mode: 'novnc', rfb_host: '127.0.0.1', rfb_port: 16020 },
      wait_seconds: 0,
    });
    const domainlessPortal = (await (
      await runtime.app.request(`/v1/portal/${domainless.portalToken}`)
    ).json()) as { permittedVaultItems: unknown[] };
    expect(domainlessPortal.permittedVaultItems).toEqual([]);

    // 2. Unassigned portal /handback MUST hold for Owner, never resolve as Owner!
    const adhocHandback = await runtime.app.request(`/v1/portal/${domainless.portalToken}/handback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        directiveType: 'approved',
        message: 'Trying to approve without being Owner',
      }),
    });
    expect(adhocHandback.status).toBe(200);
    const adhocBody = (await adhocHandback.json()) as { status: string };
    expect(adhocBody.status).toBe('awaiting_owner');

    // 3. external_pro specialist gets ZERO vault items and 403 on /blind-fill
    const extPro = await runtime.engine.createSpecialist(tenant.id, {
      displayName: 'External CPA',
      email: 'cpa@external.example',
      trustTier: 'external_pro',
      skills: ['tax'],
    });
    const googleEsc = await runtime.engine.submitOwnerRequest(auth.tenant.id, auth.apiKeyId, {
      idempotency_key: 'extpro-portal-01',
      kind: 'login_required',
      urgency: 'normal',
      summary: 'Google screen handoff for external pro',
      spend_estimate_cents: 0,
      irreversible: false,
      login_context: { target_domain: 'accounts.google.com', provider: 'google' },
      remote_session: { mode: 'novnc', rfb_host: '127.0.0.1', rfb_port: 16021 },
      wait_seconds: 0,
    });
    await runtime.engine.assignSpecialist(tenant.id, googleEsc.escalation.id, extPro.id);
    const extPortal = (await (
      await runtime.app.request(`/v1/portal/${googleEsc.portalToken}`)
    ).json()) as { permittedVaultItems: unknown[]; canUseVaultBlindFill: boolean };
    expect(extPortal.permittedVaultItems).toEqual([]);
    expect(extPortal.canUseVaultBlindFill).toBe(false);

    const extBlindFill = await runtime.app.request(`/v1/portal/${googleEsc.portalToken}/blind-fill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field: 'email_otp' }),
    });
    expect(extBlindFill.status).toBe(403);

    // 4. MCP protocolVersion negotiation, notifications/initialized -> 202, and non-UUID guard
    const mcpInit = await runtime.app.request('/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-11-25' },
      }),
    });
    expect(mcpInit.status).toBe(200);
    const mcpInitJson = (await mcpInit.json()) as { result: { protocolVersion: string } };
    expect(mcpInitJson.result.protocolVersion).toBe('2025-11-25');

    const mcpNotify = await runtime.app.request('/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    expect(mcpNotify.status).toBe(202);

    const mcpBadUuid = await runtime.app.request('/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'check_owner_reply', arguments: { request_id: 'not-a-uuid' } },
      }),
    });
    expect(mcpBadUuid.status).toBe(200);
    const mcpBadUuidJson = (await mcpBadUuid.json()) as { result: { isError: boolean } };
    expect(mcpBadUuidJson.result.isError).toBe(true);

    // 5. core_ops member is forbidden (403) from disarming Kill Switch or changing policy
    const db = createPgliteDb(pgClient);
    const [opsUser] = await db
      .insert(users)
      .values({
        email: 'ops@example.com',
        displayName: 'Core Ops',
        passwordHash: hashPassword('StrongOpsPassword!1'),
      })
      .returning();
    await db.insert(tenantMemberships).values({
      tenantId: tenant.id,
      userId: opsUser!.id,
      role: 'core_ops',
    });
    const opsToken = signCockpitSession(
      { userId: opsUser!.id, tenantId: tenant.id, email: opsUser!.email, role: 'core_ops' },
      'test-session-secret-with-at-least-32-chars',
    );
    const disarmByOps = await runtime.app.request('/v1/cockpit/kill-switch/disarm', {
      method: 'POST',
      headers: { Authorization: `Bearer ${opsToken}` },
    });
    expect(disarmByOps.status).toBe(403);

    // 6. self_hosted mode blocks public signup once a workspace already exists
    const selfHosted = createServerRuntime({
      db,
      masterKekHex: generateMasterKekHex(),
      sessionSecret: 'test-session-secret-with-at-least-32-chars',
      publicBaseUrl: 'http://localhost:7941',
      publicApiUrl: 'http://localhost:7940',
      deploymentMode: 'self_hosted',
    });
    const secondSignup = await selfHosted.app.request('/v1/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'intruder@example.com',
        password: 'IntruderPassword!1',
        displayName: 'Intruder',
        workspaceName: 'Intruder HQ',
      }),
    });
    expect(secondSignup.status).toBe(403);
  });

  it('supports Telegram reply-to-message resolution, /status, skill-matched specialist routing, portal escalate-to-owner, live adapter tests, team members, and rate limits', async () => {
    const { sessionToken, tenant, apiKey } = await signupAndCreateApiKey('Alex');

    // Configure Telegram channel and capture authenticated webhookSecret
    const tgRes = await runtime.app.request('/v1/cockpit/channels', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'telegram',
        label: 'Owner TG',
        config: { botToken: 'fake-bot', chatId: '555123' },
      }),
    });
    const { webhookSecret } = (await tgRes.json()) as { webhookSecret: string };

    // 1. Skill-matched specialist routing: Accountant listed first, Google VA listed second
    const accountantRes = await runtime.app.request('/v1/cockpit/specialists', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Tax CPA',
        email: 'tax@example.com',
        trustTier: 'vetted_contractor',
        skills: ['accounting', 'tax'],
        slaMinutes: 15,
      }),
    });
    const { specialist: accountant } = (await accountantRes.json()) as { specialist: { id: string } };

    const googleVaRes = await runtime.app.request('/v1/cockpit/specialists', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Google Auth VA',
        email: 'authva@example.com',
        trustTier: 'vetted_contractor',
        skills: ['google_signin', 'captcha'],
        slaMinutes: 30,
      }),
    });
    const { specialist: googleVa } = (await googleVaRes.json()) as { specialist: { id: string } };

    // Google login_required -> must select Google Auth VA despite Accountant having shorter SLA & appearing first!
    const googleReq = await runtime.app.request('/v1/owner/requests', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotency_key: 'skill-match-google-1',
        kind: 'login_required',
        urgency: 'high',
        summary: 'Google Sign-In required on browser session',
        login_context: { target_domain: 'accounts.google.com', provider: 'google' },
        remote_session: { mode: 'novnc', rfb_host: '127.0.0.1', rfb_port: 16030 },
        wait_seconds: 0,
      }),
    });
    expect(googleReq.status).toBe(201);
    const { request_id: googleEscId } = (await googleReq.json()) as { request_id: string };
    await new Promise((r) => setTimeout(r, 60));

    const listRes = await runtime.app.request('/v1/cockpit/escalations', {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    const listData = (await listRes.json()) as {
      escalations: { id: string; assignedSpecialistId: string | null }[];
    };
    const googleRow = listData.escalations.find((e) => e.id === googleEscId);
    expect(googleRow?.assignedSpecialistId).toBe(googleVa.id);

    // 2. Owner explicitly reassigns to Tax CPA via /v1/cockpit/escalations/:id/assign
    const assignRes = await runtime.app.request(`/v1/cockpit/escalations/${googleEscId}/assign`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ specialistId: accountant.id }),
    });
    expect(assignRes.status).toBe(200);
    const assigned = (await assignRes.json()) as { portalUrl: string };
    expect(assigned.portalUrl).toContain('/portal/');
    const assignedToken = assigned.portalUrl.split('/portal/')[1]!;

    // 3. Specialist clicks "Escalate to owner" from portal -> severs session & alerts Owner on Telegram!
    const tgCountBefore = telegramCalls.length;
    const escOwnerRes = await runtime.app.request(`/v1/portal/${assignedToken}/escalate-to-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Account requires hardware security key.' }),
    });
    expect(escOwnerRes.status).toBe(200);
    const escOwnerBody = (await escOwnerRes.json()) as { status: string };
    expect(escOwnerBody.status).toBe('awaiting_owner');
    expect(telegramCalls.length).toBe(tgCountBefore + 1);
    const ownerAlertMsgId = String(nextTgMsgId);

    // 4. GET /v1/auth/me returns live stats for Cockpit header
    const meRes = await runtime.app.request('/v1/auth/me', {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    const meJson = (await meRes.json()) as {
      stats: { openEscalations: number; awaitingOwner: number; activeRemoteSessions: number };
    };
    expect(meJson.stats.openEscalations).toBe(1);
    expect(meJson.stats.awaitingOwner).toBe(1);

    // 5. Telegram /status command replies with workspace status
    const statusRes = await runtime.app.request(`/v1/webhooks/telegram/${tenant.slug}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': webhookSecret,
      },
      body: JSON.stringify({ message: { chat: { id: 555123 }, text: '/status' } }),
    });
    expect(statusRes.status).toBe(200);
    expect(telegramTextCalls.some((t) => t.includes('Open escalations'))).toBe(true);

    // 6. Owner replies directly to the Telegram alert message -> issues resume_with_instructions!
    const replyRes = await runtime.app.request(`/v1/webhooks/telegram/${tenant.slug}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': webhookSecret,
      },
      body: JSON.stringify({
        message: {
          chat: { id: 555123 },
          text: 'Use backup workspace account B instead.',
          reply_to_message: { message_id: Number(ownerAlertMsgId) },
        },
      }),
    });
    expect(replyRes.status).toBe(200);
    const replyJson = (await replyRes.json()) as { action: string; escalationId: string };
    expect(replyJson.action).toBe('reply_resolved');
    expect(replyJson.escalationId).toBe(googleEscId);

    const workerPoll = (await (
      await runtime.app.request(`/v1/owner/requests/${googleEscId}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      })
    ).json()) as { status: string; directive?: { type: string; message: string } };
    expect(workerPoll.status).toBe('directive_ready');
    expect(workerPoll.directive?.type).toBe('resume_with_instructions');
    expect(workerPoll.directive?.message).toBe('Use backup workspace account B instead.');

    // 7. Live dry-run HQ Supervisor & Vault tests
    await runtime.app.request('/v1/cockpit/hq-config', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adapterKind: 'model_api',
        provider: 'openai_compatible',
        endpointUrl: 'https://api.openai.com/v1',
        modelName: 'gpt-5-mini',
      }),
    });
    const hqTestRes = await runtime.app.request('/v1/cockpit/hq-config/test', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    expect(hqTestRes.status).toBe(200);
    const hqTestJson = (await hqTestRes.json()) as { ok: boolean; action: string };
    expect(hqTestJson.ok).toBe(true);
    expect(hqTestJson.action).toBe('resolve');

    const vaultTestRes = await runtime.app.request('/v1/cockpit/vault-config/test', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    expect(vaultTestRes.status).toBe(200);
    const vaultTestJson = (await vaultTestRes.json()) as { ok: boolean; blockedCards: number };
    expect(vaultTestJson.ok).toBe(true);
    expect(vaultTestJson.blockedCards).toBe(0);

    // 8. Cockpit Team Members (core_ops) CRUD
    const addMemRes = await runtime.app.request('/v1/cockpit/members', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'shift-ops@example.com',
        displayName: 'Shift Ops',
        password: 'StrongPassword!2',
        role: 'core_ops',
      }),
    });
    expect(addMemRes.status).toBe(201);
    const { member } = (await addMemRes.json()) as { member: { userId: string } };

    const listMemRes = await runtime.app.request('/v1/cockpit/members', {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    const listMemJson = (await listMemRes.json()) as { members: { userId: string }[] };
    expect(listMemJson.members.length).toBe(2);

    const delMemRes = await runtime.app.request(`/v1/cockpit/members/${member.userId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    expect(delMemRes.status).toBe(200);

    // 9. Sliding-window rate limiter enforces 429 on excessive login attempts
    const limitedRuntime = createServerRuntime({
      db: createPgliteDb(pgClient),
      masterKekHex: generateMasterKekHex(),
      sessionSecret: 'test-session-secret-with-at-least-32-chars',
      publicBaseUrl: 'http://localhost:7941',
      publicApiUrl: 'http://localhost:7940',
      rateLimitOverrides: { authMax: 2, windowMs: 60_000 },
    });
    for (let i = 0; i < 2; i++) {
      const r = await limitedRuntime.app.request('/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong' }),
      });
      expect(r.status).toBe(401);
    }
    const throttled = await limitedRuntime.app.request('/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong' }),
    });
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get('retry-after')).toBeTruthy();
  });

  it('supports commercial v0.3 control plane APIs: auth mode, profile/password, workspace switching, analytics, diagnostics, timeline, audit filters/export, webhook test, portal deliverables, and SSE auth', async () => {
    const localPg = new PGlite();
    await bootstrapDatabase(localPg);
    const db = createPgliteDb(localPg);
    const webhookDeliveries: { url: string; body: unknown }[] = [];

    const runtime = createServerRuntime({
      db,
      masterKekHex: generateMasterKekHex(),
      sessionSecret: 'test-session-secret-with-at-least-32-chars',
      publicBaseUrl: 'http://localhost:7941',
      publicApiUrl: 'http://localhost:7940',
      deploymentMode: 'multi_tenant',
      channels: {
        async sendTelegram() {
          return { ok: true, channel: 'telegram', messageId: '1' };
        },
        async sendBark() {
          return { ok: true, channel: 'bark' };
        },
        async sendResendEmail() {
          return { ok: true, channel: 'resend' };
        },
        async sendSignedWebhook(url, _secret, body) {
          webhookDeliveries.push({ url, body });
          return { ok: true, channel: 'webhook', status: 200 };
        },
      },
    });

    // 1. Auth mode probe
    const modeRes = await runtime.app.request('/v1/auth/mode');
    expect(modeRes.status).toBe(200);
    const modeJson = (await modeRes.json()) as { deploymentMode: string; signupEnabled: boolean };
    expect(modeJson.deploymentMode).toBe('multi_tenant');
    expect(modeJson.signupEnabled).toBe(true);

    // 2. Signup primary workspace
    const signupRes = await runtime.app.request('/v1/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'founder@commercial.test',
        password: 'InitialPassword!1',
        displayName: 'Founder One',
        workspaceName: 'Primary Ops',
        ownerDisplayName: 'Alex',
      }),
    });
    expect(signupRes.status).toBe(201);
    const { token: tok1, tenant: tenant1 } = (await signupRes.json()) as {
      token: string;
      tenant: { id: string; name: string };
    };

    // 3. Profile & Password update
    const profRes = await runtime.app.request('/v1/auth/profile', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tok1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Alex Founder' }),
    });
    expect(profRes.status).toBe(200);

    const pwRes = await runtime.app.request('/v1/auth/password', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tok1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentPassword: 'InitialPassword!1',
        newPassword: 'RotatedPassword!2',
      }),
    });
    expect(pwRes.status).toBe(200);

    const loginRotated = await runtime.app.request('/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'founder@commercial.test', password: 'RotatedPassword!2' }),
    });
    expect(loginRotated.status).toBe(200);

    // 4. Create second workspace & switch back to primary
    const ws2Res = await runtime.app.request('/v1/auth/workspaces', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceName: 'Client Beta', ownerDisplayName: 'Ops Lead' }),
    });
    expect(ws2Res.status).toBe(201);
    const { token: tok2 } = (await ws2Res.json()) as { token: string };

    const me2 = (await (
      await runtime.app.request('/v1/auth/me', { headers: { Authorization: `Bearer ${tok2}` } })
    ).json()) as { workspaces: { tenantId: string }[]; user: { displayName: string } };
    expect(me2.workspaces.length).toBe(2);
    expect(me2.user.displayName).toBe('Alex Founder');

    const switchBack = await runtime.app.request('/v1/auth/switch-workspace', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok2}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId: tenant1.id }),
    });
    expect(switchBack.status).toBe(200);

    // 5. Mint API key with callback webhook & test it
    const keyRes = await runtime.app.request('/v1/cockpit/api-keys', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: 'prod-worker',
        webhookUrl: 'https://hooks.example.com/owner-reply',
        webhookSecret: 'super-secret-webhook-signing-key',
      }),
    });
    expect(keyRes.status).toBe(201);
    const { id: keyId } = (await keyRes.json()) as { id: string; plaintextKey: string };

    const testHookRes = await runtime.app.request(`/v1/cockpit/api-keys/${keyId}/test-webhook`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok1}` },
    });
    expect(testHookRes.status).toBe(200);
    expect(webhookDeliveries.length).toBe(1);
    expect(webhookDeliveries[0]?.url).toBe('https://hooks.example.com/owner-reply');

    // 6. Simulate escalation, verify Portal workspaceName & structured deliverable data handback
    const simRes = await runtime.app.request('/v1/cockpit/simulate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'human_task',
        urgency: 'high',
        summary: 'Solve invoice portal CAPTCHA and capture confirmation code',
        includeMockSession: true,
      }),
    });
    expect(simRes.status).toBe(201);
    const { escalationId, portalUrl } = (await simRes.json()) as {
      escalationId: string;
      portalUrl: string;
    };
    const portalToken = portalUrl.split('/portal/')[1]!;

    const portalMetaRes = await runtime.app.request(`/v1/portal/${portalToken}`);
    expect(portalMetaRes.status).toBe(200);
    const portalMeta = (await portalMetaRes.json()) as {
      workspaceName: string;
      ownerDisplayName: string;
    };
    expect(portalMeta.workspaceName).toBe('Primary Ops');
    expect(portalMeta.ownerDisplayName).toBe('Alex');

    const hbRes = await runtime.app.request(`/v1/portal/${portalToken}/handback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        directiveType: 'handled_externally_resume',
        message: 'Solved CAPTCHA and recorded invoice reference.',
        data: { invoice_ref: 'INV-2026-991' },
      }),
    });
    expect(hbRes.status).toBe(200);

    // 7. Escalation timeline, Analytics, Diagnostics, Audit filtering & CSV/JSON export
    const tlRes = await runtime.app.request(`/v1/cockpit/escalations/${escalationId}/timeline`, {
      headers: { Authorization: `Bearer ${tok1}` },
    });
    expect(tlRes.status).toBe(200);
    const tlJson = (await tlRes.json()) as { events: { eventType: string }[] };
    expect(tlJson.events.length).toBeGreaterThanOrEqual(2);

    const analyticsRes = await runtime.app.request('/v1/cockpit/analytics', {
      headers: { Authorization: `Bearer ${tok1}` },
    });
    expect(analyticsRes.status).toBe(200);
    const analytics = (await analyticsRes.json()) as {
      summary: { totalEscalations: number };
      dailyVolume: unknown[];
      onboarding: { hasApiKey: boolean; hasFirstEscalation: boolean };
    };
    expect(analytics.summary.totalEscalations).toBeGreaterThanOrEqual(1);
    expect(analytics.dailyVolume.length).toBe(7);
    expect(analytics.onboarding.hasApiKey).toBe(true);
    expect(analytics.onboarding.hasFirstEscalation).toBe(true);

    const diagRes = await runtime.app.request('/v1/cockpit/diagnostics', {
      headers: { Authorization: `Bearer ${tok1}` },
    });
    expect(diagRes.status).toBe(200);
    const diag = (await diagRes.json()) as { ok: boolean; checks: { id: string }[] };
    expect(diag.ok).toBe(true);
    expect(diag.checks.some((ch) => ch.id === 'postgres')).toBe(true);

    const filteredAuditRes = await runtime.app.request(
      '/v1/cockpit/audit?actorKind=policy_gate&q=escalation.created',
      { headers: { Authorization: `Bearer ${tok1}` } },
    );
    expect(filteredAuditRes.status).toBe(200);
    const filteredAudit = (await filteredAuditRes.json()) as { entries: { eventType: string }[] };
    expect(filteredAudit.entries.length).toBeGreaterThanOrEqual(1);

    const csvRes = await runtime.app.request('/v1/cockpit/audit/export?format=csv', {
      headers: { Authorization: `Bearer ${tok1}` },
    });
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toContain('text/csv');
    const csvText = await csvRes.text();
    expect(csvText).toContain('seq,created_at,event_type,actor_kind');

    const jsonExpRes = await runtime.app.request('/v1/cockpit/audit/export?format=json', {
      headers: { Authorization: `Bearer ${tok1}` },
    });
    expect(jsonExpRes.status).toBe(200);
    const jsonExp = (await jsonExpRes.json()) as { entries: unknown[] };
    expect(jsonExp.entries.length).toBeGreaterThanOrEqual(1);

    // 8. SSE endpoint enforces auth fail-closed
    const unauthSse = await runtime.app.request('/v1/cockpit/events');
    expect(unauthSse.status).toBe(401);

    await localPg.close();
  });

  it('supports ergonomic team profiles, live preset preview, one-click Just Act (Full Autonomy) fast-path auto-resolution, and preserves hard safety rails', async () => {
    const localPg = new PGlite();
    await bootstrapDatabase(localPg);
    const db = createPgliteDb(localPg);

    const runtime = createServerRuntime({
      db,
      masterKekHex: generateMasterKekHex(),
      sessionSecret: 'test-session-secret-with-at-least-32-chars',
      publicBaseUrl: 'http://localhost:7941',
      publicApiUrl: 'http://localhost:7940',
      deploymentMode: 'multi_tenant',
      channels: {
        async sendTelegram() {
          return { ok: true, channel: 'telegram', messageId: '1' };
        },
        async sendBark() {
          return { ok: true, channel: 'bark' };
        },
        async sendResendEmail() {
          return { ok: true, channel: 'resend' };
        },
        async sendSignedWebhook() {
          return { ok: true, channel: 'webhook', status: 200 };
        },
      },
    });

    const signupRes = await runtime.app.request('/v1/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'solo@justact.test',
        password: 'StrongPassword!9',
        displayName: 'Solo Founder',
        workspaceName: 'Just Act Studio',
        ownerDisplayName: 'Boss',
      }),
    });
    expect(signupRes.status).toBe(201);
    const { token } = (await signupRes.json()) as { token: string };

    // 1. Fetch catalog & live previews
    const presetsRes = await runtime.app.request('/v1/cockpit/presets', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(presetsRes.status).toBe(200);
    const presetsJson = (await presetsRes.json()) as {
      teamProfiles: unknown[];
      autonomyPresets: unknown[];
      hqProviderPresets: unknown[];
      sopTemplates: unknown[];
      behaviorPreview: unknown[];
    };
    expect(presetsJson.teamProfiles.length).toBe(3);
    expect(presetsJson.autonomyPresets.length).toBe(4);
    expect(presetsJson.hqProviderPresets.length).toBe(7);
    expect(presetsJson.sopTemplates.length).toBeGreaterThanOrEqual(4);
    expect(presetsJson.behaviorPreview.length).toBe(8);

    const previewJustAct = (await (
      await runtime.app.request('/v1/cockpit/presets/preview', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ teamProfile: 'solo_builder', autonomyPreset: 'full_autonomy' }),
      })
    ).json()) as {
      policy: { hqSingleSpendCapCents: number; hqCanBlindFillVault: boolean };
      behaviorPreview: { id: string; outcomeLabel: string }[];
    };
    expect(previewJustAct.policy.hqSingleSpendCapCents).toBe(25_000);
    expect(previewJustAct.policy.hqCanBlindFillVault).toBe(true);
    expect(
      previewJustAct.behaviorPreview.find((r) => r.id === 'small_spend')?.outcomeLabel,
    ).toContain('Just Act');

    // 2. Apply one-click "Just Act" preset (idempotent SOP upsert + audit entry)
    const applyRes = await runtime.app.request('/v1/cockpit/presets/apply', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        teamProfile: 'solo_builder',
        autonomyPreset: 'full_autonomy',
        installStarterSops: true,
        timezone: 'Europe/Berlin',
      }),
    });
    expect(applyRes.status).toBe(200);
    const applyJson = (await applyRes.json()) as {
      ok: boolean;
      autonomyPreset: string;
      appliedSopsCount: number;
    };
    expect(applyJson.ok).toBe(true);
    expect(applyJson.autonomyPreset).toBe('full_autonomy');
    expect(applyJson.appliedSopsCount).toBe(3);

    const meAfter = (await (
      await runtime.app.request('/v1/auth/me', { headers: { Authorization: `Bearer ${token}` } })
    ).json()) as { tenant: { teamProfile: string; autonomyPreset: string } };
    expect(meAfter.tenant.teamProfile).toBe('solo_builder');
    expect(meAfter.tenant.autonomyPreset).toBe('full_autonomy');

    // 3. Mint agent key & test Just Act fast-path with ZERO HQ LLM configured!
    const keyRes = await runtime.app.request('/v1/cockpit/api-keys', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'solo-agent' }),
    });
    const { plaintextKey: apiKey } = (await keyRes.json()) as { plaintextKey: string };

    const fastRes = await runtime.app.request('/v1/owner/requests', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotency_key: 'just-act-fast-40-usd',
        kind: 'approval',
        urgency: 'normal',
        summary: 'Spin up temporary $40 GPU batch worker',
        spend_estimate_cents: 4_000,
        irreversible: false,
        wait_seconds: 5,
      }),
    });
    expect(fastRes.status).toBe(201);
    const fastBody = (await fastRes.json()) as {
      status: string;
      directive?: { type: string; message: string };
    };
    expect(fastBody.status).toBe('directive_ready');
    expect(fastBody.directive?.type).toBe('approved');
    expect(fastBody.directive?.message).toContain('Boss');

    // 4. Hard safety rails still escalate to Owner even in Just Act mode!
    const irrevRes = await runtime.app.request('/v1/owner/requests', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotency_key: 'just-act-irrev-check',
        kind: 'approval',
        urgency: 'critical',
        summary: 'Permanently delete production database',
        spend_estimate_cents: 0,
        irreversible: true,
        wait_seconds: 0,
      }),
    });
    expect(irrevRes.status).toBe(201);
    const irrevBody = (await irrevRes.json()) as { status: string };
    expect(irrevBody.status).toBe('waiting_for_owner');

    const overCapRes = await runtime.app.request('/v1/owner/requests', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotency_key: 'just-act-overcap-check',
        kind: 'approval',
        urgency: 'high',
        summary: 'Buy $500 enterprise license',
        spend_estimate_cents: 50_000,
        irreversible: false,
        wait_seconds: 0,
      }),
    });
    expect(overCapRes.status).toBe(201);
    const overCapBody = (await overCapRes.json()) as { status: string };
    expect(overCapBody.status).toBe('waiting_for_owner');

    // 5. Audit hash chain remains 100% valid after preset apply + fast-path resolution
    const verifyRes = await runtime.app.request('/v1/cockpit/audit/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    const verifyJson = (await verifyRes.json()) as { valid: boolean; checkedEntries: number };
    expect(verifyJson.valid).toBe(true);
    expect(verifyJson.checkedEntries).toBeGreaterThanOrEqual(4);

    await localPg.close();
  });

  it('supports v0.5.0 HttpOnly cookie auth, logout-all revocation, TOTP 2FA, magic operator invites, Slack/Discord + test, inline PATCH edits, Policy Sandbox, per-agent quotas & stats, and workspace deletion', async () => {
    // 1. Signup sets HttpOnly ta_session cookie; cookie authenticates /v1/auth/me without Bearer header
    const signupRes = await runtime.app.request('/v1/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'v05-owner@example.com',
        password: 'StrongPassword!5',
        displayName: 'V05 Owner',
        workspaceName: 'V05 Operations',
        ownerDisplayName: 'Owner',
      }),
    });
    expect(signupRes.status).toBe(201);
    const setCookie = signupRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('ta_session=');
    expect(setCookie).toContain('HttpOnly');
    const sessionCookie = setCookie.split(';')[0]!;
    const signupJson = (await signupRes.json()) as { token: string; tenant: { slug: string } };
    const tenantSlug = signupJson.tenant.slug;

    const meCookieRes = await runtime.app.request('/v1/auth/me', {
      headers: { Cookie: sessionCookie },
    });
    expect(meCookieRes.status).toBe(200);
    const meCookieJson = (await meCookieRes.json()) as { user: { totpEnabled: boolean } };
    expect(meCookieJson.user.totpEnabled).toBe(false);

    // 2. Full TOTP 2FA setup -> enable -> login challenge -> verify -> disable
    const setup2faRes = await runtime.app.request('/v1/auth/2fa/setup', {
      method: 'POST',
      headers: { Cookie: sessionCookie },
    });
    expect(setup2faRes.status).toBe(200);
    const { secret: totpSecret, otpauthUri } = (await setup2faRes.json()) as {
      secret: string;
      otpauthUri: string;
    };
    expect(totpSecret.length).toBeGreaterThanOrEqual(16);
    expect(otpauthUri).toContain('otpauth://totp/');

    const validTotp = generateTotpCode(totpSecret, Date.now()).code;
    const enable2faRes = await runtime.app.request('/v1/auth/2fa/enable', {
      method: 'POST',
      headers: { Cookie: sessionCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: validTotp }),
    });
    expect(enable2faRes.status).toBe(200);

    // Login now requires 2FA challenge instead of issuing a session immediately
    const login2faRes = await runtime.app.request('/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'v05-owner@example.com', password: 'StrongPassword!5' }),
    });
    expect(login2faRes.status).toBe(200);
    const login2faJson = (await login2faRes.json()) as {
      requiresTwoFactor?: boolean;
      challengeToken?: string;
    };
    expect(login2faJson.requiresTwoFactor).toBe(true);
    expect(login2faJson.challengeToken).toBeTruthy();

    const verify2faRes = await runtime.app.request('/v1/auth/2fa/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challengeToken: login2faJson.challengeToken,
        code: generateTotpCode(totpSecret, Date.now()).code,
      }),
    });
    expect(verify2faRes.status).toBe(200);
    const verifiedCookie = (verify2faRes.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect(verifiedCookie).toContain('ta_session=');

    // Disable 2FA cleanly
    const disable2faRes = await runtime.app.request('/v1/auth/2fa/disable', {
      method: 'POST',
      headers: { Cookie: verifiedCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentPassword: 'StrongPassword!5',
        code: generateTotpCode(totpSecret, Date.now()).code,
      }),
    });
    expect(disable2faRes.status).toBe(200);

    // 3. Logout-all increments sessionVersion and immediately revokes older tokens!
    const logoutAllRes = await runtime.app.request('/v1/auth/logout-all', {
      method: 'POST',
      headers: { Cookie: verifiedCookie },
    });
    expect(logoutAllRes.status).toBe(200);

    const revokedMeRes = await runtime.app.request('/v1/auth/me', {
      headers: { Authorization: `Bearer ${signupJson.token}` },
    });
    expect(revokedMeRes.status).toBe(401);

    // Re-login after logout-all to obtain fresh session cookie (sv=2)
    const reloginRes = await runtime.app.request('/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'v05-owner@example.com', password: 'StrongPassword!5' }),
    });
    expect(reloginRes.status).toBe(200);
    const activeCookie = (reloginRes.headers.get('set-cookie') ?? '').split(';')[0]!;

    // 4. Operator magic invite link -> accept via /v1/auth/reset-password -> login works
    const inviteRes = await runtime.app.request('/v1/cockpit/members/invite', {
      method: 'POST',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'invited-ops@example.com',
        displayName: 'Invited Ops',
        role: 'core_ops',
      }),
    });
    expect(inviteRes.status).toBe(201);
    const { inviteUrl } = (await inviteRes.json()) as { inviteUrl: string };
    const inviteToken = new URL(inviteUrl).searchParams.get('token')!;
    expect(inviteToken.length).toBeGreaterThan(20);

    const acceptRes = await runtime.app.request('/v1/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: inviteToken, newPassword: 'InvitedOpsPassword!9' }),
    });
    expect(acceptRes.status).toBe(200);

    const opsLoginRes = await runtime.app.request('/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'invited-ops@example.com', password: 'InvitedOpsPassword!9' }),
    });
    expect(opsLoginRes.status).toBe(200);

    // 5. Native Slack & Discord channels + universal test + Slack HMAC interactive callback
    const slackSigningSecret = 'slack-signing-secret-v05-test';
    const slackAddRes = await runtime.app.request('/v1/cockpit/channels', {
      method: 'POST',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'slack',
        label: 'Ops Slack',
        routingRole: 'owner_normal',
        config: {
          botToken: 'xoxb-fake-token',
          channelId: 'C0123456',
          signingSecret: slackSigningSecret,
        },
      }),
    });
    expect(slackAddRes.status).toBe(201);
    const { channel: slackChannel } = (await slackAddRes.json()) as { channel: { id: string } };

    const discordAddRes = await runtime.app.request('/v1/cockpit/channels', {
      method: 'POST',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'discord',
        label: 'Ops Discord',
        routingRole: 'owner_normal',
        config: { webhookUrl: 'https://discord.com/api/webhooks/123/abc' },
      }),
    });
    expect(discordAddRes.status).toBe(201);
    const { channel: discordChannel } = (await discordAddRes.json()) as {
      channel: { id: string };
    };

    const testSlackRes = await runtime.app.request(`/v1/cockpit/channels/${slackChannel.id}/test`, {
      method: 'POST',
      headers: { Cookie: activeCookie },
    });
    expect(testSlackRes.status).toBe(200);
    const testDiscordRes = await runtime.app.request(
      `/v1/cockpit/channels/${discordChannel.id}/test`,
      { method: 'POST', headers: { Cookie: activeCookie } },
    );
    expect(testDiscordRes.status).toBe(200);

    // 6. Inline PATCH edits (SOP, Rule, Specialist, Vault item) + Policy Gate Dry-Run Sandbox
    const sopCreate = await runtime.app.request('/v1/cockpit/sops', {
      method: 'POST',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'edit-me-sop',
        title: 'Original SOP',
        bodyMarkdown: 'Original guidance text here.',
      }),
    });
    const { sop } = (await sopCreate.json()) as { sop: { id: string } };
    const sopPatch = await runtime.app.request(`/v1/cockpit/sops/${sop.id}`, {
      method: 'PATCH',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Updated SOP Title', bodyMarkdown: 'Updated SOP body text.' }),
    });
    expect(sopPatch.status).toBe(200);

    const ruleCreate = await runtime.app.request('/v1/cockpit/rules', {
      method: 'POST',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Block evil.example',
        match: { domains: ['evil.example'] },
        action: { hardDeny: true },
      }),
    });
    const { rule } = (await ruleCreate.json()) as { rule: { id: string } };

    // Policy Gate Dry-Run Sandbox reflects custom hardDeny rule with ZERO DB writes!
    const simDeny = await runtime.app.request('/v1/cockpit/policy/simulate', {
      method: 'POST',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'approval',
        targetDomain: 'evil.example',
        spendEstimateCents: 0,
      }),
    });
    expect(simDeny.status).toBe(200);
    const simDenyJson = (await simDeny.json()) as { envelope: { hardDenied: boolean } };
    expect(simDenyJson.envelope.hardDenied).toBe(true);

    // Disable rule via PATCH -> sandbox no longer denies!
    const rulePatch = await runtime.app.request(`/v1/cockpit/rules/${rule.id}`, {
      method: 'PATCH',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(rulePatch.status).toBe(200);

    const simAfterDisable = await runtime.app.request('/v1/cockpit/policy/simulate', {
      method: 'POST',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'approval',
        targetDomain: 'evil.example',
        spendEstimateCents: 0,
      }),
    });
    const simAfterJson = (await simAfterDisable.json()) as { envelope: { hardDenied: boolean } };
    expect(simAfterJson.envelope.hardDenied).toBe(false);

    // Specialist & Vault Item PATCH
    const specCreate = await runtime.app.request('/v1/cockpit/specialists', {
      method: 'POST',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'VA One',
        email: 'va1@example.com',
        trustTier: 'vetted_contractor',
        maxSpendCents: 2500,
      }),
    });
    const { specialist } = (await specCreate.json()) as { specialist: { id: string } };
    const specPatch = await runtime.app.request(`/v1/cockpit/specialists/${specialist.id}`, {
      method: 'PATCH',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'VA Senior', maxSpendCents: 10000 }),
    });
    expect(specPatch.status).toBe(200);

    const vaultCreate = await runtime.app.request('/v1/cockpit/vault-items', {
      method: 'POST',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: 'Staging App',
        domain: 'staging.example.com',
        username: 'ops',
        password: 'secret-password',
      }),
    });
    const { item: vaultItem } = (await vaultCreate.json()) as { item: { id: string } };
    const vaultPatch = await runtime.app.request(`/v1/cockpit/vault-items/${vaultItem.id}`, {
      method: 'PATCH',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Staging App Updated', allowHqAutologin: true }),
    });
    expect(vaultPatch.status).toBe(200);

    // 7. Per-agent key quotas (maxSpendCents -> 403, maxRequestsPerHour -> 429) & Slack callback resolution
    const keyRes = await runtime.app.request('/v1/cockpit/api-keys', {
      method: 'POST',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: 'quota-worker',
        maxSpendCents: 5000,
        maxRequestsPerHour: 1,
      }),
    });
    expect(keyRes.status).toBe(201);
    const { id: keyId, plaintextKey: workerKey } = (await keyRes.json()) as {
      id: string;
      plaintextKey: string;
    };

    // Over-spend blocked by per-key quota (403)
    const overSpendRes = await runtime.app.request('/v1/owner/requests', {
      method: 'POST',
      headers: { Authorization: `Bearer ${workerKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotency_key: 'quota-overspend-01',
        kind: 'approval',
        summary: 'Over key limit spend',
        spend_estimate_cents: 9000,
        wait_seconds: 0,
      }),
    });
    expect(overSpendRes.status).toBe(403);

    // Valid request succeeds (1 of 1 per hour) -> resolves via Slack interactive webhook!
    const validReqRes = await runtime.app.request('/v1/owner/requests', {
      method: 'POST',
      headers: { Authorization: `Bearer ${workerKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotency_key: 'quota-valid-slack-01',
        kind: 'approval',
        urgency: 'high',
        summary: 'Approve $20 server renewal',
        spend_estimate_cents: 2000,
        irreversible: true,
        wait_seconds: 0,
      }),
    });
    expect(validReqRes.status).toBe(201);
    const { request_id: slackEscId } = (await validReqRes.json()) as { request_id: string };

    // Second request in same hour hits per-key rate limit (429)
    const rateLimitedRes = await runtime.app.request('/v1/owner/requests', {
      method: 'POST',
      headers: { Authorization: `Bearer ${workerKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotency_key: 'quota-second-req-02',
        kind: 'approval',
        summary: 'Second request over hourly quota',
        spend_estimate_cents: 0,
        wait_seconds: 0,
      }),
    });
    expect(rateLimitedRes.status).toBe(429);

    // Raise quota via PATCH /v1/cockpit/api-keys/:id & check agent-stats
    const keyPatch = await runtime.app.request(`/v1/cockpit/api-keys/${keyId}`, {
      method: 'PATCH',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'quota-worker-pro', maxRequestsPerHour: 50 }),
    });
    expect(keyPatch.status).toBe(200);

    const statsRes = await runtime.app.request('/v1/cockpit/agent-stats', {
      headers: { Cookie: activeCookie },
    });
    expect(statsRes.status).toBe(200);
    const statsJson = (await statsRes.json()) as {
      agents: { id: string; label: string; totalRequests: number }[];
    };
    const keyStat = statsJson.agents.find((a) => a.id === keyId);
    expect(keyStat?.label).toBe('quota-worker-pro');
    expect(keyStat?.totalRequests).toBe(1);

    // Slack HMAC-SHA256 interactive callback resolves escalation!
    const tsSec = Math.floor(Date.now() / 1000).toString();
    const slackPayload = new URLSearchParams({
      payload: JSON.stringify({
        user: { id: 'U123', username: 'owner' },
        actions: [{ action_id: 'ta_approve', value: slackEscId }],
      }),
    }).toString();
    const sigHex = createHmac('sha256', slackSigningSecret)
      .update(`v0:${tsSec}:${slackPayload}`)
      .digest('hex');

    const slackCbRes = await runtime.app.request(`/v1/webhooks/slack/${tenantSlug}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Slack-Request-Timestamp': tsSec,
        'X-Slack-Signature': `v0=${sigHex}`,
      },
      body: slackPayload,
    });
    expect(slackCbRes.status).toBe(200);

    const afterSlack = (await (
      await runtime.app.request(`/v1/owner/requests/${slackEscId}`, {
        headers: { Authorization: `Bearer ${workerKey}` },
      })
    ).json()) as { status: string; directive?: { type: string } };
    expect(afterSlack.status).toBe('directive_ready');
    expect(afterSlack.directive?.type).toBe('approved');

    // 8. Workspace Deletion requires exact slug + password
    const badDel = await runtime.app.request('/v1/cockpit/workspace', {
      method: 'DELETE',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmSlug: 'wrong-slug', password: 'StrongPassword!5' }),
    });
    expect(badDel.status).toBe(400);

    const okDel = await runtime.app.request('/v1/cockpit/workspace', {
      method: 'DELETE',
      headers: { Cookie: activeCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmSlug: tenantSlug, password: 'StrongPassword!5' }),
    });
    expect(okDel.status).toBe(200);
  });

  it('provisions RunPod Qwen4 Serverless + Network Volume, auto-wires HQ Supervisor, shields VAs from simple tasks while keeping CAPTCHAs human-only, and strips Qwen4 <think> tags', async () => {
    const localPg = new PGlite();
    const localDb = createPgliteDb(localPg);
    await bootstrapDatabase(localPg);

    let createdVolumeId = '';
    let createdEndpointId = '';
    let deletedVolumeId = '';
    let deletedEndpointId = '';
    let lastMinWorkers = 0;

    const fakeRunPod: RunPodAdapter = {
      async getBalance() {
        return { balanceAmount: 25.5, billingMode: 'PREPAID' };
      },
      async getCatalog() {
        return {
          balance: { balanceAmount: 25.5, billingMode: 'PREPAID' },
          profiles: [],
          storageDatacenters: [{ id: 'EU-RO-1', storage: ['STANDARD'] }],
          existingVolumes: [],
          existingEndpoints: [],
          existingPods: [],
        };
      },
      async createNetworkVolume(_key, params) {
        createdVolumeId = 'vol_qwen4_test_01';
        return {
          id: createdVolumeId,
          name: params.name,
          size: params.sizeGb,
          dataCenter: params.dataCenterId,
          type: params.type ?? 'STANDARD',
        };
      },
      async deleteNetworkVolume(_key, volId) {
        deletedVolumeId = volId;
      },
      async createQwenServerlessEndpoint(_key, params) {
        createdEndpointId = 'ep_qwen4_test_01';
        lastMinWorkers = params.minWorkers ?? 0;
        return {
          endpoint: {
            id: createdEndpointId,
            name: params.name,
            type: 'LOAD_BALANCER',
            workers: { min: lastMinWorkers, max: params.maxWorkers ?? 1, idleTimeout: 60 },
            requestUrls: { base: `https://${createdEndpointId}.api.runpod.ai` },
          },
          openAiBaseUrl: `https://${createdEndpointId}.api.runpod.ai/v1`,
          gpuTarget: 'ADA_48_PRO,BLACKWELL_96',
        };
      },
      async getEndpoint(_key, id) {
        return {
          endpoint: {
            id,
            name: 'ta-qwen4',
            type: 'LOAD_BALANCER',
            workers: { min: lastMinWorkers, max: 1, idleTimeout: 60 },
            requestUrls: { base: `https://${id}.api.runpod.ai` },
          },
          health: { workers: { idle: lastMinWorkers, ready: lastMinWorkers, running: 0 } },
        };
      },
      async updateEndpointWorkers(_key, id, workers) {
        if (workers.min !== undefined) lastMinWorkers = workers.min;
        return {
          id,
          name: 'ta-qwen4',
          type: 'LOAD_BALANCER',
          workers: { min: lastMinWorkers, max: 1, idleTimeout: 60 },
        };
      },
      async deleteEndpoint(_key, id) {
        deletedEndpointId = id;
      },
      async createQwenPod() {
        throw new Error('not called');
      },
      async getPod() {
        throw new Error('not called');
      },
      async podAction() {
        throw new Error('not called');
      },
      async deletePod() {},
    };

    // Real createLiveHqAgentAdapter with mocked fetch returning Qwen4 <think> reasoning + JSON!
    const qwenFetch: typeof fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '<think>This is a simple invoice categorization choice, no VA needed.</think>\n{"action":"resolve","directiveType":"approved","chosenOption":"cloud","message":"Boss: Use Cloud Infrastructure category and continue."}',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const rpRuntime = createServerRuntime({
      db: localDb,
      masterKekHex: generateMasterKekHex(),
      sessionSecret: 'test-session-secret-with-at-least-32-chars',
      publicBaseUrl: 'http://localhost:7901',
      publicApiUrl: 'http://localhost:7900',
      hqAdapter: createLiveHqAgentAdapter(qwenFetch),
      runpodAdapter: fakeRunPod,
    });

    const signupRes = await rpRuntime.app.request('/v1/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'runpod-owner@example.com',
        password: 'VeryStrongPassword!1',
        displayName: 'Boss',
        workspaceName: 'RunPod Ops',
        ownerDisplayName: 'Boss',
      }),
    });
    const { token } = (await signupRes.json()) as { token: string };

    // Add a human VA so we can verify simple tasks do NOT page them while CAPTCHAs DO
    await rpRuntime.app.request('/v1/cockpit/specialists', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Maya VA',
        email: 'maya@example.com',
        trustTier: 'vetted_contractor',
        skills: ['captcha'],
      }),
    });

    // 1. Provision RunPod Qwen4 Serverless + 80GB Network Volume + Auto-wire HQ + VA Cost-Shield
    const provRes = await rpRuntime.app.request('/v1/cockpit/runpod/provision', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKey: 'rpa_fake_test_secret_123456',
        profileId: 'qwen4_serverless_fp8',
        dataCenterId: 'EU-RO-1',
        createVolume: true,
        autoWireToHq: true,
        enableVaCostShield: true,
      }),
    });
    expect(provRes.status).toBe(201);
    const provJson = (await provRes.json()) as {
      resourceId: string;
      endpointUrl: string;
      networkVolumeId: string;
      autoWiredToHq: boolean;
    };
    expect(provJson.resourceId).toBe('ep_qwen4_test_01');
    expect(provJson.endpointUrl).toBe('https://ep_qwen4_test_01.api.runpod.ai/v1');
    expect(provJson.networkVolumeId).toBe('vol_qwen4_test_01');
    expect(createdVolumeId).toBe('vol_qwen4_test_01');

    // Status response never leaks plaintext apiKey
    const statusRes = await rpRuntime.app.request('/v1/cockpit/runpod/status?refresh=1', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(statusRes.status).toBe(200);
    const statusText = await statusRes.text();
    expect(statusText).not.toContain('rpa_fake_test_secret_123456');

    // 2. Mint agent key -> simple non-CAPTCHA human_task resolves directly via Qwen4 (<think> stripped)!
    const keyRes = await rpRuntime.app.request('/v1/cockpit/api-keys', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'worker-1' }),
    });
    const { plaintextKey: agentKey } = (await keyRes.json()) as { plaintextKey: string };

    const simpleRes = await rpRuntime.app.request('/v1/owner/requests', {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotency_key: 'simple-va-shield-01',
        kind: 'human_task',
        summary: 'Pick the matching accounting category for this invoice',
        options: [
          { id: 'cloud', label: 'Cloud Infrastructure' },
          { id: 'travel', label: 'Travel' },
        ],
        wait_seconds: 5,
      }),
    });
    expect(simpleRes.status).toBe(201);
    const simpleBody = (await simpleRes.json()) as {
      status: string;
      directive?: { type: string; chosen_option?: string; message: string };
    };
    expect(simpleBody.status).toBe('directive_ready');
    expect(simpleBody.directive?.chosen_option).toBe('cloud');
    expect(simpleBody.directive?.message).not.toContain('<think>');

    // 3. CAPTCHA human_task still routes straight to Maya VA (never Qwen4)!
    const captchaRes = await rpRuntime.app.request('/v1/owner/requests', {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotency_key: 'captcha-stays-human-01',
        kind: 'human_task',
        summary: 'Solve reCAPTCHA challenge on vendor portal',
        wait_seconds: 0,
      }),
    });
    expect(captchaRes.status).toBe(201);
    const captchaBody = (await captchaRes.json()) as { status: string; request_id: string };
    expect(captchaBody.status).toBe('waiting_for_owner');
    await new Promise((r) => setTimeout(r, 60));

    const escList = (await (
      await rpRuntime.app.request('/v1/cockpit/escalations', {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as { escalations: { id: string; status: string; assignedTier: string }[] };
    const captchaRow = escList.escalations.find((e) => e.id === captchaBody.request_id);
    expect(captchaRow?.assignedTier).toBe('specialist');
    expect(captchaRow?.status).toBe('awaiting_specialist');

    // 4. Lifecycle warm_worker -> scale_to_zero -> terminate + delete volume + verify audit chain!
    const warmRes = await rpRuntime.app.request('/v1/cockpit/runpod/action', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'warm_worker' }),
    });
    expect(warmRes.status).toBe(200);
    expect(lastMinWorkers).toBe(1);

    const zeroRes = await rpRuntime.app.request('/v1/cockpit/runpod/action', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'scale_to_zero' }),
    });
    expect(zeroRes.status).toBe(200);
    expect(lastMinWorkers).toBe(0);

    const delRes = await rpRuntime.app.request('/v1/cockpit/runpod?deleteVolume=1', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(delRes.status).toBe(200);
    expect(deletedEndpointId).toBe('ep_qwen4_test_01');
    expect(deletedVolumeId).toBe('vol_qwen4_test_01');

    const chainRes = await rpRuntime.app.request('/v1/cockpit/audit/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    const chainJson = (await chainRes.json()) as { valid: boolean };
    expect(chainJson.valid).toBe(true);

    await localPg.close();
  });
});
