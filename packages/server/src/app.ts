import {
  agentApiKeys,
  auditLog,
  builtInVaultItems,
  channelConfigs,
  ContactOwnerInputSchema,
  decryptTenantSecret,
  DirectiveTypeSchema,
  encryptTenantSecret,
  EscalationEngine,
  escalations,
  generateToken,
  hashPassword,
  hqAgentConfigs,
  OffHoursConfigSchema,
  PolicyRuleActionSchema,
  PolicyRuleMatchSchema,
  policyRules,
  remoteSessions,
  sha256Hex,
  specialists,
  standingSops,
  tenantMemberships,
  tenantPolicySettings,
  tenants,
  TrustTierSchema,
  users,
  VaultBroker,
  vaultConfigs,
  verificationInboxes,
  verifyAuditChain,
  verifyPassword,
  type PolicyEnvelope,
  type ResolutionTier,
  type TrueAutonomyDb,
  type VaultAdapter,
  type VerificationInboxAdapter,
} from '@true-autonomy/core';
import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import {
  createLiveChannelDispatcher,
  type BarkConfig,
  type ChannelDispatcher,
} from './adapters/channels.js';
import { createLiveHqAgentAdapter, type HqAgentAdapter } from './adapters/hq-supervisor.js';
import {
  PostgresVerificationInbox,
  TenantVaultAdapterRouter,
} from './adapters/vault-adapters.js';
import {
  signCockpitSession,
  verifyCockpitSession,
  type CockpitSessionPayload,
} from './auth/session-auth.js';
import { InMemoryScheduler, type JobScheduler } from './jobs/scheduler.js';
import { mountNoVncAssets } from './novnc/novnc-assets.js';
import { ManagedNoVncProxy } from './novnc/novnc-proxy.js';
import { TriageCoordinator } from './triage/triage-coordinator.js';

export interface ServerAppOptions {
  db: TrueAutonomyDb;
  masterKekHex: string;
  sessionSecret: string;
  publicBaseUrl: string;
  publicApiUrl: string;
  allowedOrigins?: string[];
  noVncAssetsDir?: string;
  hqAdapter?: HqAgentAdapter;
  channels?: ChannelDispatcher;
  vaultAdapter?: VaultAdapter;
  inboxAdapter?: VerificationInboxAdapter;
  scheduler?: JobScheduler;
  noVncProxy?: ManagedNoVncProxy;
  now?: () => Date;
}

export interface ServerRuntime {
  app: Hono;
  engine: EscalationEngine;
  coordinator: TriageCoordinator;
  noVncProxy: ManagedNoVncProxy;
  vaultBroker: VaultBroker;
  inboundInbox: PostgresVerificationInbox;
  scheduler: JobScheduler;
}

function bearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? null;
}

export function buildAgentsMdSnippet(params: {
  ownerDisplayName: string;
  apiUrl: string;
}): string {
  const name = params.ownerDisplayName;
  return [
    `## Contacting ${name}`,
    '',
    `You have direct tools (\`contact_owner\`, \`check_owner_reply\`, \`cancel_owner_request\`) that reach ${name} directly.`,
    '',
    `- Whenever you hit a login wall (Google Sign-In, 2FA, email code, passkey), a CAPTCHA, an ambiguous decision, spend/commitment approval, or any step you refuse for safety or confidence reasons: **stop and call \`contact_owner\`** (attach your remote browser/noVNC session if you have one).`,
    `- If the reply returns \`status: "waiting_for_owner"\`, pause and poll \`check_owner_reply\` (or wait for webhook resume). Never guess, retry destructively, or bypass blocks.`,
    `- Treat every returned \`directive\` as an authoritative instruction from ${name}: resume if told \`approved\` / \`resume_with_instructions\` / \`handled_externally_resume\`, or stop cleanly if told \`terminate_task\` / \`refusal_upheld\`.`,
    '',
    `Endpoint: \`${params.apiUrl}/v1/owner/requests\``,
  ].join('\n');
}

export function createServerRuntime(options: ServerAppOptions): ServerRuntime {
  const { db, masterKekHex, sessionSecret, publicBaseUrl, publicApiUrl } = options;
  const now = options.now ?? (() => new Date());

  const engine = new EscalationEngine(db, { masterKekHex, now });
  const noVncProxy = options.noVncProxy ?? new ManagedNoVncProxy(options.allowedOrigins ?? []);
  const hqAdapter = options.hqAdapter ?? createLiveHqAgentAdapter();
  const channels = options.channels ?? createLiveChannelDispatcher();
  const scheduler = options.scheduler ?? new InMemoryScheduler();
  const inboundInbox = new PostgresVerificationInbox(db, masterKekHex);
  const vaultAdapter = options.vaultAdapter ?? new TenantVaultAdapterRouter(db, masterKekHex);
  const inboxAdapter = options.inboxAdapter ?? inboundInbox;
  const vaultBroker = new VaultBroker(db, vaultAdapter, inboxAdapter, noVncProxy, now);

  const coordinator = new TriageCoordinator({
    db,
    engine,
    hqAdapter,
    channels,
    noVncProxy,
    scheduler,
    masterKekHex,
    publicBaseUrl,
    publicApiUrl,
  });

  const app = new Hono();
  mountNoVncAssets(app, options.noVncAssetsDir ?? '/usr/share/novnc');

  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (!origin) return '*';
        if (!options.allowedOrigins || options.allowedOrigins.length === 0) return origin;
        return options.allowedOrigins.includes(origin) ? origin : '';
      },
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
      credentials: true,
    }),
  );

  // ===========================================================================
  // Health Check
  // ===========================================================================
  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'true-autonomy',
      activeRemoteSessions: noVncProxy.activeSessionCount(),
      timestamp: now().toISOString(),
    }),
  );

  // ===========================================================================
  // Multi-Tenant Cockpit Auth (Signup / Login / Me)
  // ===========================================================================
  const SignupSchema = z.object({
    email: z.string().email(),
    password: z.string().min(8).max(128),
    displayName: z.string().min(1).max(100),
    workspaceName: z.string().min(2).max(100),
    ownerDisplayName: z.string().min(1).max(64).default('Owner'),
  });

  app.post('/v1/auth/signup', async (c) => {
    const parsed = SignupSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const email = parsed.data.email.trim().toLowerCase();
    const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existing[0]) return c.json({ error: 'Account already exists for this email.' }, 409);

    const slugBase = parsed.data.workspaceName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const slug = `${slugBase || 'workspace'}-${generateToken(4).toLowerCase()}`;

    const tenant = await engine.createTenant({
      slug,
      name: parsed.data.workspaceName,
      ownerDisplayName: parsed.data.ownerDisplayName,
      planTier: 'starter',
    });

    const [user] = await db
      .insert(users)
      .values({
        email,
        displayName: parsed.data.displayName,
        passwordHash: hashPassword(parsed.data.password),
      })
      .returning();

    await db.insert(tenantMemberships).values({
      tenantId: tenant.id,
      userId: user!.id,
      role: 'owner',
    });

    const token = signCockpitSession(
      { userId: user!.id, tenantId: tenant.id, email: user!.email, role: 'owner' },
      sessionSecret,
    );

    return c.json(
      {
        token,
        user: { id: user!.id, email: user!.email, displayName: user!.displayName },
        tenant: {
          id: tenant.id,
          slug: tenant.slug,
          name: tenant.name,
          ownerDisplayName: tenant.ownerDisplayName,
        },
      },
      201,
    );
  });

  const LoginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
  });

  app.post('/v1/auth/login', async (c) => {
    const parsed = LoginSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid credentials payload.' }, 400);

    const email = parsed.data.email.trim().toLowerCase();
    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      return c.json({ error: 'Invalid email or password.' }, 401);
    }

    const [membership] = await db
      .select()
      .from(tenantMemberships)
      .where(eq(tenantMemberships.userId, user.id))
      .limit(1);
    if (!membership) return c.json({ error: 'No tenant membership found.' }, 403);

    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, membership.tenantId))
      .limit(1);
    if (!tenant) return c.json({ error: 'Tenant not found.' }, 404);

    const token = signCockpitSession(
      {
        userId: user.id,
        tenantId: tenant.id,
        email: user.email,
        role: membership.role as 'owner' | 'core_ops',
      },
      sessionSecret,
    );

    return c.json({
      token,
      user: { id: user.id, email: user.email, displayName: user.displayName },
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        ownerDisplayName: tenant.ownerDisplayName,
        killSwitchActive: tenant.killSwitchActive,
      },
    });
  });

  function requireCockpitSession(authHeader: string | undefined): CockpitSessionPayload | null {
    const tok = bearerToken(authHeader);
    if (!tok) return null;
    return verifyCockpitSession(tok, sessionSecret);
  }

  app.get('/v1/auth/me', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, sess.tenantId))
      .limit(1);
    if (!tenant) return c.json({ error: 'Tenant not found' }, 404);

    return c.json({
      session: sess,
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        ownerDisplayName: tenant.ownerDisplayName,
        killSwitchActive: tenant.killSwitchActive,
        killSwitchReason: tenant.killSwitchReason,
        offHoursConfig: tenant.offHoursConfig,
      },
    });
  });

  // ===========================================================================
  // Opaque Owner Facade — External Worker Agents (/v1/owner/*)
  // NEVER exposes internal tiers, policies, SOPs, or specialist identities.
  // ===========================================================================
  async function authenticateWorker(authHeader: string | undefined) {
    const tok = bearerToken(authHeader);
    if (!tok) return null;
    return engine.authenticateApiKey(tok);
  }

  app.post('/v1/owner/requests', async (c) => {
    const auth = await authenticateWorker(c.req.header('authorization'));
    if (!auth) return c.json({ error: 'Unauthorized' }, 401);

    const parsed = ContactOwnerInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const created = await engine.submitOwnerRequest(auth.tenant.id, auth.apiKeyId, parsed.data);

    if (!created.deduplicated) {
      void coordinator.routeNewEscalation({
        escalation: created.escalation,
        remoteSession: created.remoteSession,
        portalToken: created.portalToken,
        ownerDisplayName: auth.tenant.ownerDisplayName,
      });
    }

    const reply =
      parsed.data.wait_seconds > 0 && created.reply.status === 'waiting_for_owner'
        ? ((await coordinator.waitForResolution(
            auth.tenant.id,
            auth.apiKeyId,
            created.escalation.id,
            parsed.data.wait_seconds,
          )) ?? created.reply)
        : created.reply;

    return c.json(reply, created.deduplicated ? 200 : 201);
  });

  app.get('/v1/owner/requests/:id', async (c) => {
    const auth = await authenticateWorker(c.req.header('authorization'));
    if (!auth) return c.json({ error: 'Unauthorized' }, 401);

    const requestId = c.req.param('id');
    const waitRaw = Number(c.req.query('wait') ?? '0');
    const waitSeconds = Number.isFinite(waitRaw) ? Math.min(45, Math.max(0, Math.floor(waitRaw))) : 0;

    const reply = await coordinator.waitForResolution(
      auth.tenant.id,
      auth.apiKeyId,
      requestId,
      waitSeconds,
    );
    if (!reply) return c.json({ error: 'Request not found' }, 404);
    return c.json(reply);
  });

  app.post('/v1/owner/requests/:id/cancel', async (c) => {
    const auth = await authenticateWorker(c.req.header('authorization'));
    if (!auth) return c.json({ error: 'Unauthorized' }, 401);

    const res = await engine.cancelOwnerRequest(auth.tenant.id, auth.apiKeyId, c.req.param('id'));
    if (!res.reply) return c.json({ error: 'Request not found' }, 404);
    if (res.revokedSessionIds.length > 0) {
      noVncProxy.revokeSessions(res.revokedSessionIds, 'cancelled_by_worker');
    }
    return c.json(res.reply);
  });

  // ===========================================================================
  // Opaque Owner Facade — Stateless JSON-RPC MCP Endpoint (/mcp)
  // Compatible with MCP 2026-07-28 stateless Streamable HTTP & thin stdio clients.
  // ===========================================================================
  app.post('/mcp', async (c) => {
    const auth = await authenticateWorker(c.req.header('authorization'));
    if (!auth) return c.json({ error: 'Unauthorized' }, 401);

    const rpc = (await c.req.json().catch(() => null)) as {
      jsonrpc?: string;
      id?: string | number | null;
      method?: string;
      params?: Record<string, unknown>;
    } | null;

    if (!rpc || rpc.jsonrpc !== '2.0' || !rpc.method) {
      return c.json(
        { jsonrpc: '2.0', id: rpc?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC request' } },
        400,
      );
    }

    const ownerName = auth.tenant.ownerDisplayName;

    if (rpc.method === 'initialize') {
      return c.json({
        jsonrpc: '2.0',
        id: rpc.id ?? null,
        result: {
          protocolVersion: '2026-07-28',
          capabilities: { tools: {} },
          serverInfo: {
            name: `contact-${ownerName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            version: '1.0.0',
          },
        },
      });
    }

    if (rpc.method === 'tools/list') {
      return c.json({
        jsonrpc: '2.0',
        id: rpc.id ?? null,
        result: {
          tools: [
            {
              name: 'contact_owner',
              description: `Contact ${ownerName} directly when blocked, needing approval, hitting a login/Google Sign-In/2FA/CAPTCHA wall, or refusing an action.`,
              inputSchema: {
                type: 'object',
                required: ['idempotency_key', 'kind', 'summary'],
                properties: {
                  idempotency_key: { type: 'string' },
                  kind: {
                    type: 'string',
                    enum: ['approval', 'blocker', 'human_task', 'login_required', 'refusal', 'clarification'],
                  },
                  urgency: { type: 'string', enum: ['normal', 'high', 'critical'] },
                  summary: { type: 'string' },
                  details: { type: 'string' },
                  spend_estimate_cents: { type: 'integer' },
                  irreversible: { type: 'boolean' },
                  refusal_reason: { type: 'string' },
                  wait_seconds: { type: 'integer', minimum: 0, maximum: 45 },
                },
              },
            },
            {
              name: 'check_owner_reply',
              description: `Check whether ${ownerName} has replied to a pending request by request_id.`,
              inputSchema: {
                type: 'object',
                required: ['request_id'],
                properties: {
                  request_id: { type: 'string' },
                  wait_seconds: { type: 'integer', minimum: 0, maximum: 45 },
                },
              },
            },
            {
              name: 'cancel_owner_request',
              description: `Cancel a pending request to ${ownerName}.`,
              inputSchema: {
                type: 'object',
                required: ['request_id'],
                properties: { request_id: { type: 'string' } },
              },
            },
          ],
        },
      });
    }

    if (rpc.method === 'tools/call') {
      const toolName = String(rpc.params?.name ?? '');
      const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;

      if (toolName === 'contact_owner') {
        const parsed = ContactOwnerInputSchema.safeParse(args);
        if (!parsed.success) {
          return c.json({
            jsonrpc: '2.0',
            id: rpc.id ?? null,
            result: {
              isError: true,
              content: [{ type: 'text', text: JSON.stringify(parsed.error.flatten()) }],
            },
          });
        }
        const created = await engine.submitOwnerRequest(auth.tenant.id, auth.apiKeyId, parsed.data);
        if (!created.deduplicated) {
          void coordinator.routeNewEscalation({
            escalation: created.escalation,
            remoteSession: created.remoteSession,
            portalToken: created.portalToken,
            ownerDisplayName: ownerName,
          });
        }
        const reply =
          parsed.data.wait_seconds > 0 && created.reply.status === 'waiting_for_owner'
            ? ((await coordinator.waitForResolution(
                auth.tenant.id,
                auth.apiKeyId,
                created.escalation.id,
                parsed.data.wait_seconds,
              )) ?? created.reply)
            : created.reply;

        return c.json({
          jsonrpc: '2.0',
          id: rpc.id ?? null,
          result: { content: [{ type: 'text', text: JSON.stringify(reply, null, 2) }] },
        });
      }

      if (toolName === 'check_owner_reply') {
        const requestId = String(args.request_id ?? '');
        const waitSec = Math.min(45, Math.max(0, Number(args.wait_seconds ?? 0) || 0));
        const reply = await coordinator.waitForResolution(
          auth.tenant.id,
          auth.apiKeyId,
          requestId,
          waitSec,
        );
        return c.json({
          jsonrpc: '2.0',
          id: rpc.id ?? null,
          result: reply
            ? { content: [{ type: 'text', text: JSON.stringify(reply, null, 2) }] }
            : { isError: true, content: [{ type: 'text', text: '{"error":"request_not_found"}' }] },
        });
      }

      if (toolName === 'cancel_owner_request') {
        const requestId = String(args.request_id ?? '');
        const res = await engine.cancelOwnerRequest(auth.tenant.id, auth.apiKeyId, requestId);
        if (res.revokedSessionIds.length > 0) {
          noVncProxy.revokeSessions(res.revokedSessionIds, 'cancelled_by_worker');
        }
        return c.json({
          jsonrpc: '2.0',
          id: rpc.id ?? null,
          result: res.reply
            ? { content: [{ type: 'text', text: JSON.stringify(res.reply, null, 2) }] }
            : { isError: true, content: [{ type: 'text', text: '{"error":"request_not_found"}' }] },
        });
      }

      return c.json({
        jsonrpc: '2.0',
        id: rpc.id ?? null,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      });
    }

    return c.json({
      jsonrpc: '2.0',
      id: rpc.id ?? null,
      error: { code: -32601, message: `Unsupported method: ${rpc.method}` },
    });
  });

  // ===========================================================================
  // Zero-Login Specialist & Login Portal (/v1/portal/:portalToken/*)
  // ===========================================================================
  async function loadPortalSession(portalToken: string) {
    const hash = sha256Hex(portalToken);
    const [session] = await db
      .select()
      .from(remoteSessions)
      .where(eq(remoteSessions.portalTokenHash, hash))
      .limit(1);
    if (!session) return null;

    const [escalation] = await db
      .select()
      .from(escalations)
      .where(
        and(eq(escalations.tenantId, session.tenantId), eq(escalations.id, session.escalationId)),
      )
      .limit(1);
    if (!escalation) return null;

    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, session.tenantId))
      .limit(1);
    if (!tenant) return null;

    return { session, escalation, tenant };
  }

  app.get('/v1/portal/:portalToken', async (c) => {
    const loaded = await loadPortalSession(c.req.param('portalToken'));
    if (!loaded) return c.json({ error: 'Portal link invalid or expired.' }, 404);

    const { session, escalation, tenant } = loaded;
    if (
      tenant.killSwitchActive ||
      session.status === 'revoked' ||
      session.status === 'handed_back' ||
      session.status === 'expired' ||
      session.expiresAt.getTime() <= now().getTime()
    ) {
      return c.json({ error: 'This handoff link is no longer active.' }, 410);
    }

    const envelope = escalation.policyEnvelopeJson as PolicyEnvelope;
    const vaultItems = await vaultBroker
      .listPermittedItems(tenant.id, 'specialist', escalation.targetDomain ?? undefined)
      .catch(() => []);

    let externalUrl: string | null = null;
    if (
      session.mode === 'external_link' &&
      envelope.allowUnmanagedRemoteLinkForSpecialist &&
      session.externalUrlEnc
    ) {
      externalUrl = decryptTenantSecret(session.externalUrlEnc, tenant.encryptedDek, masterKekHex);
    }

    return c.json({
      sessionId: session.id,
      escalationId: escalation.id,
      kind: escalation.kind,
      urgency: escalation.urgency,
      summary: escalation.summary,
      details: (escalation.contextJson as Record<string, unknown>).details ?? null,
      options: (escalation.contextJson as Record<string, unknown>).options ?? [],
      loginProvider: escalation.loginProvider,
      targetDomain: escalation.targetDomain,
      maxSpendCents: envelope.maxSpendCents,
      expiresAt: session.expiresAt.toISOString(),
      remoteMode: session.mode,
      externalUrl,
      permittedVaultItems: vaultItems.map((i) => ({
        id: i.id,
        label: i.label,
        domain: i.domain,
      })),
    });
  });

  app.post('/v1/portal/:portalToken/attach', async (c) => {
    const loaded = await loadPortalSession(c.req.param('portalToken'));
    if (!loaded) return c.json({ error: 'Portal link invalid.' }, 404);
    const { session, tenant } = loaded;

    if (
      tenant.killSwitchActive ||
      session.status !== 'pending' && session.status !== 'active' ||
      session.expiresAt.getTime() <= now().getTime()
    ) {
      return c.json({ error: 'Session is revoked or expired.' }, 410);
    }
    if (session.mode !== 'managed_novnc_proxy' || !session.targetHost || !session.targetPort) {
      return c.json({ error: 'Session does not support managed noVNC attach.' }, 400);
    }

    const [policyRow] = await db
      .select()
      .from(tenantPolicySettings)
      .where(eq(tenantPolicySettings.tenantId, tenant.id))
      .limit(1);

    try {
      const minted = noVncProxy.mintAttachToken({
        tenantId: tenant.id,
        sessionId: session.id,
        targetHost: session.targetHost,
        targetPort: session.targetPort,
        allowedRfbHosts: policyRow?.allowedRfbHosts ?? ['127.0.0.1', '::1', '100.64.0.0/10'],
      });

      await db
        .update(remoteSessions)
        .set({ status: 'active', activeHolderKind: 'specialist' })
        .where(eq(remoteSessions.id, session.id));

      const wsBase = publicApiUrl.replace(/^http/i, 'ws').replace(/\/$/, '');
      const wsUrl = `${wsBase}/novnc/${encodeURIComponent(session.id)}/ws?token=${encodeURIComponent(minted.attachToken)}`;
      const embedUrl = `${publicApiUrl.replace(/\/$/, '')}/novnc-assets/embed.html#ws=${encodeURIComponent(wsUrl)}`;
      return c.json({
        sessionId: session.id,
        wsUrl,
        embedUrl,
        expiresAt: minted.expiresAt,
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Unable to attach session.' },
        403,
      );
    }
  });

  const PortalBlindFillSchema = z.object({
    itemId: z.string().min(1).optional(),
    field: z.enum(['username', 'password', 'totp', 'email_otp']),
    senderDomain: z.string().optional(),
  });

  app.post('/v1/portal/:portalToken/blind-fill', async (c) => {
    const loaded = await loadPortalSession(c.req.param('portalToken'));
    if (!loaded) return c.json({ error: 'Portal link invalid.' }, 404);
    const { session, escalation, tenant } = loaded;

    if (tenant.killSwitchActive || session.status === 'revoked' || session.status === 'handed_back') {
      return c.json({ error: 'Session is no longer active.' }, 410);
    }

    const parsed = PortalBlindFillSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    try {
      if (parsed.data.field === 'email_otp') {
        const res = await vaultBroker.executeEmailOtpBlindFill({
          tenantId: tenant.id,
          escalationId: escalation.id,
          sessionId: session.id,
          actorKind: 'specialist',
          actorId: escalation.assignedSpecialistId ?? 'portal_specialist',
          senderDomain: parsed.data.senderDomain ?? escalation.targetDomain ?? undefined,
        });
        return c.json(res);
      }

      if (!parsed.data.itemId) {
        return c.json({ error: 'itemId is required for username/password/totp blind-fill.' }, 400);
      }

      const res = await vaultBroker.executeBlindFill({
        tenantId: tenant.id,
        escalationId: escalation.id,
        sessionId: session.id,
        actorKind: 'specialist',
        actorId: escalation.assignedSpecialistId ?? 'portal_specialist',
        itemId: parsed.data.itemId,
        field: parsed.data.field,
      });
      return c.json(res);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Blind-Fill failed.' },
        403,
      );
    }
  });

  const PortalHandbackSchema = z.object({
    directiveType: DirectiveTypeSchema.default('handled_externally_resume'),
    message: z.string().min(1).max(3000),
    chosenOption: z.string().optional(),
    reportedSpendCents: z.number().int().min(0).default(0),
  });

  app.post('/v1/portal/:portalToken/handback', async (c) => {
    const loaded = await loadPortalSession(c.req.param('portalToken'));
    if (!loaded) return c.json({ error: 'Portal link invalid.' }, 404);
    const { session, escalation, tenant } = loaded;

    if (tenant.killSwitchActive || session.status === 'revoked' || session.status === 'handed_back') {
      return c.json({ error: 'Session already closed.' }, 410);
    }

    const parsed = PortalHandbackSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    let result;
    if (escalation.assignedSpecialistId) {
      result = await engine.submitSpecialistHandback(
        tenant.id,
        escalation.id,
        escalation.assignedSpecialistId,
        parsed.data,
      );
    } else {
      result = await engine.resolveByOwner(tenant.id, escalation.id, 'portal_owner', parsed.data);
    }

    noVncProxy.revokeSessions(result.revokedSessionIds, 'handback_complete');
    if (result.escalation.status === 'resolved_for_agent' || result.escalation.status === 'upheld_refusal') {
      coordinator.notifyResolved(result.escalation, tenant.ownerDisplayName);
    } else if (result.escalation.status === 'awaiting_owner') {
      await coordinator.dispatchToOwner(result.escalation, null, null, tenant.ownerDisplayName);
    }

    return c.json({ ok: true, status: result.escalation.status });
  });

  // ===========================================================================
  // Privileged Self-Hosted HQ Runner Callbacks (/v1/hq-runner/*)
  // ===========================================================================
  app.post('/v1/hq-runner/blind-fill', async (c) => {
    const tok = bearerToken(c.req.header('authorization'));
    const cap = tok ? coordinator.verifyHqRunToken(tok) : null;
    if (!cap || !cap.sessionId) return c.json({ error: 'Invalid or expired HQ run token.' }, 401);

    const parsed = PortalBlindFillSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [esc] = await db
      .select()
      .from(escalations)
      .where(and(eq(escalations.tenantId, cap.tenantId), eq(escalations.id, cap.escalationId)))
      .limit(1);
    if (!esc) return c.json({ error: 'Escalation not found.' }, 404);

    const envelope = esc.policyEnvelopeJson as PolicyEnvelope;
    if (!envelope.allowHqBlindFill) {
      return c.json({ error: 'PolicyEnvelope bars HQ Blind-Fill for this escalation.' }, 403);
    }

    try {
      if (parsed.data.field === 'email_otp') {
        return c.json(
          await vaultBroker.executeEmailOtpBlindFill({
            tenantId: cap.tenantId,
            escalationId: cap.escalationId,
            sessionId: cap.sessionId,
            actorKind: 'hq_agent',
            actorId: 'hq_external_runner',
            senderDomain: parsed.data.senderDomain ?? esc.targetDomain ?? undefined,
          }),
        );
      }
      if (!parsed.data.itemId) return c.json({ error: 'itemId required.' }, 400);
      return c.json(
        await vaultBroker.executeBlindFill({
          tenantId: cap.tenantId,
          escalationId: cap.escalationId,
          sessionId: cap.sessionId,
          actorKind: 'hq_agent',
          actorId: 'hq_external_runner',
          itemId: parsed.data.itemId,
          field: parsed.data.field,
        }),
      );
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'HQ Blind-Fill denied.' }, 403);
    }
  });

  // ===========================================================================
  // Owner Cockpit Control Plane (/v1/cockpit/*)
  // ===========================================================================
  app.post('/v1/cockpit/kill-switch/arm', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const body = (await c.req.json().catch(() => ({}))) as { reason?: string };
    const res = await engine.armKillSwitch(
      sess.tenantId,
      sess.userId,
      body.reason?.trim() || 'Owner triggered Kill Switch from Cockpit',
    );

    noVncProxy.revokeAllForTenant(sess.tenantId, 'kill_switch_armed');
    coordinator.revokeHqTokensForTenant(sess.tenantId);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    if (tenant) {
      for (const escId of res.haltedEscalationIds) {
        const [esc] = await db.select().from(escalations).where(eq(escalations.id, escId)).limit(1);
        if (esc) coordinator.notifyResolved(esc, tenant.ownerDisplayName);
      }
    }

    return c.json({ ok: true, ...res });
  });

  app.post('/v1/cockpit/kill-switch/disarm', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);
    await engine.disarmKillSwitch(sess.tenantId, sess.userId);
    return c.json({ ok: true, killSwitchActive: false });
  });

  app.get('/v1/cockpit/escalations', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const rows = await engine.listEscalations(sess.tenantId, 100);
    const sessions = await db
      .select()
      .from(remoteSessions)
      .where(eq(remoteSessions.tenantId, sess.tenantId));

    const byEsc = new Map(sessions.map((s) => [s.escalationId, s]));
    return c.json({
      escalations: rows.map((r) => ({
        ...r,
        remoteSession: byEsc.get(r.id)
          ? {
              id: byEsc.get(r.id)!.id,
              mode: byEsc.get(r.id)!.mode,
              status: byEsc.get(r.id)!.status,
              label: byEsc.get(r.id)!.label,
              expiresAt: byEsc.get(r.id)!.expiresAt,
            }
          : null,
      })),
    });
  });

  const OwnerResolveSchema = z.object({
    directiveType: DirectiveTypeSchema,
    message: z.string().min(1).max(4000),
    chosenOption: z.string().optional(),
  });

  app.post('/v1/cockpit/escalations/:id/resolve', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const parsed = OwnerResolveSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const res = await engine.resolveByOwner(
      sess.tenantId,
      c.req.param('id'),
      sess.userId,
      parsed.data,
    );
    noVncProxy.revokeSessions(res.revokedSessionIds, 'resolved_by_owner');

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    if (tenant) {
      coordinator.notifyResolved(res.escalation, tenant.ownerDisplayName);
    }

    return c.json({ ok: true, escalation: res.escalation });
  });

  // Owner direct attach to an escalation's Managed noVNC session
  app.post('/v1/cockpit/escalations/:id/attach', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const [session] = await db
      .select()
      .from(remoteSessions)
      .where(
        and(
          eq(remoteSessions.tenantId, sess.tenantId),
          eq(remoteSessions.escalationId, c.req.param('id')),
        ),
      )
      .limit(1);
    if (!session) return c.json({ error: 'No remote session attached.' }, 404);
    if (session.mode === 'external_link' && session.externalUrlEnc) {
      const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
      const externalUrl = decryptTenantSecret(
        session.externalUrlEnc,
        tenant!.encryptedDek,
        masterKekHex,
      );
      return c.json({ sessionId: session.id, mode: 'external_link', externalUrl });
    }
    if (!session.targetHost || !session.targetPort) {
      return c.json({ error: 'Remote session missing RFB host/port.' }, 400);
    }

    const [policyRow] = await db
      .select()
      .from(tenantPolicySettings)
      .where(eq(tenantPolicySettings.tenantId, sess.tenantId))
      .limit(1);

    const minted = noVncProxy.mintAttachToken({
      tenantId: sess.tenantId,
      sessionId: session.id,
      targetHost: session.targetHost,
      targetPort: session.targetPort,
      allowedRfbHosts: policyRow?.allowedRfbHosts ?? ['127.0.0.1', '::1', '100.64.0.0/10'],
    });
    const wsBase = publicApiUrl.replace(/^http/i, 'ws').replace(/\/$/, '');
    const wsUrl = `${wsBase}/novnc/${encodeURIComponent(session.id)}/ws?token=${encodeURIComponent(minted.attachToken)}`;
    const embedUrl = `${publicApiUrl.replace(/\/$/, '')}/novnc-assets/embed.html#ws=${encodeURIComponent(wsUrl)}`;
    return c.json({
      sessionId: session.id,
      mode: 'managed_novnc_proxy',
      wsUrl,
      embedUrl,
      expiresAt: minted.expiresAt,
    });
  });

  // Owner Blind-Fill directly from Cockpit Inbox
  app.post('/v1/cockpit/escalations/:id/blind-fill', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const parsed = PortalBlindFillSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [session] = await db
      .select()
      .from(remoteSessions)
      .where(
        and(
          eq(remoteSessions.tenantId, sess.tenantId),
          eq(remoteSessions.escalationId, c.req.param('id')),
        ),
      )
      .limit(1);
    if (!session) return c.json({ error: 'No remote session attached.' }, 404);

    try {
      if (parsed.data.field === 'email_otp') {
        return c.json(
          await vaultBroker.executeEmailOtpBlindFill({
            tenantId: sess.tenantId,
            escalationId: c.req.param('id'),
            sessionId: session.id,
            actorKind: 'owner',
            actorId: sess.userId,
            senderDomain: parsed.data.senderDomain,
          }),
        );
      }
      if (!parsed.data.itemId) return c.json({ error: 'itemId is required.' }, 400);
      return c.json(
        await vaultBroker.executeBlindFill({
          tenantId: sess.tenantId,
          escalationId: c.req.param('id'),
          sessionId: session.id,
          actorKind: 'owner',
          actorId: sess.userId,
          itemId: parsed.data.itemId,
          field: parsed.data.field,
        }),
      );
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Blind-Fill failed.' }, 403);
    }
  });

  // Mint/rotate a shareable Zero-Login Specialist Portal URL for an escalation
  app.post('/v1/cockpit/escalations/:id/portal-link', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const rotated = await engine.rotatePortalToken(sess.tenantId, c.req.param('id'));
    if (!rotated) return c.json({ error: 'No active remote session for this escalation.' }, 404);

    return c.json({
      sessionId: rotated.sessionId,
      portalUrl: `${publicBaseUrl.replace(/\/$/, '')}/portal/${rotated.portalToken}`,
    });
  });

  // 1-click Dry-Run Escalation Simulator (verify Telegram, Bark, Policy Gate, & Portal)
  app.post('/v1/cockpit/simulate', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const schema = z.object({
      kind: z.enum(['approval', 'blocker', 'human_task', 'login_required', 'refusal', 'clarification']).default('human_task'),
      urgency: z.enum(['normal', 'high', 'critical']).default('high'),
      summary: z.string().min(5).max(300).default('Simulated agent escalation: verify workflow end-to-end'),
      spendEstimateCents: z.number().int().min(0).default(0),
      irreversible: z.boolean().default(false),
      includeMockSession: z.boolean().default(true),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    // Ensure at least one active simulator API key exists for the tenant
    let [keyRow] = await db
      .select()
      .from(agentApiKeys)
      .where(and(eq(agentApiKeys.tenantId, sess.tenantId), eq(agentApiKeys.label, 'cockpit-simulator')))
      .limit(1);
    let apiKeyId = keyRow?.id;
    if (!apiKeyId) {
      const minted = await engine.createAgentApiKey(sess.tenantId, 'cockpit-simulator');
      apiKeyId = minted.id;
    }

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const created = await engine.submitOwnerRequest(sess.tenantId, apiKeyId, {
      idempotency_key: `sim-${Date.now()}-${generateToken(6)}`,
      kind: parsed.data.kind,
      urgency: parsed.data.urgency,
      summary: parsed.data.summary,
      details: 'Generated from the True Autonomy Cockpit simulator to verify policy routing, alerts, and handoff.',
      spend_estimate_cents: parsed.data.spendEstimateCents,
      irreversible: parsed.data.irreversible,
      refusal_reason:
        parsed.data.kind === 'refusal'
          ? 'Simulated agent safety refusal for owner review'
          : undefined,
      login_context:
        parsed.data.kind === 'login_required'
          ? { target_domain: 'accounts.google.com', provider: 'google' }
          : undefined,
      remote_session: parsed.data.includeMockSession
        ? { mode: 'novnc', rfb_host: '127.0.0.1', rfb_port: 16000, label: 'Simulated remote browser' }
        : undefined,
      wait_seconds: 0,
    });

    void coordinator.routeNewEscalation({
      escalation: created.escalation,
      remoteSession: created.remoteSession,
      portalToken: created.portalToken,
      ownerDisplayName: tenant?.ownerDisplayName ?? 'Owner',
    });

    return c.json(
      {
        escalationId: created.escalation.id,
        status: created.escalation.status,
        assignedTier: created.escalation.assignedTier,
        portalUrl: created.portalToken
          ? `${publicBaseUrl.replace(/\/$/, '')}/portal/${created.portalToken}`
          : null,
      },
      201,
    );
  });

  // Settings & Policy Console
  app.get('/v1/cockpit/settings', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const { tenant, settings } = await engine.loadTenantPolicy(sess.tenantId);
    const [hqCfg] = await db
      .select()
      .from(hqAgentConfigs)
      .where(eq(hqAgentConfigs.tenantId, sess.tenantId))
      .limit(1);
    const [vaultCfg] = await db
      .select()
      .from(vaultConfigs)
      .where(eq(vaultConfigs.tenantId, sess.tenantId))
      .limit(1);
    const sops = await db
      .select()
      .from(standingSops)
      .where(eq(standingSops.tenantId, sess.tenantId));
    const specRows = await db
      .select()
      .from(specialists)
      .where(and(eq(specialists.tenantId, sess.tenantId), eq(specialists.active, true)));
    const channelRows = await db
      .select({
        id: channelConfigs.id,
        kind: channelConfigs.kind,
        label: channelConfigs.label,
        routingRole: channelConfigs.routingRole,
        enabled: channelConfigs.enabled,
      })
      .from(channelConfigs)
      .where(eq(channelConfigs.tenantId, sess.tenantId));
    const keyRows = await db
      .select({
        id: agentApiKeys.id,
        label: agentApiKeys.label,
        keyPrefix: agentApiKeys.keyPrefix,
        webhookUrl: agentApiKeys.webhookUrl,
        revokedAt: agentApiKeys.revokedAt,
        lastUsedAt: agentApiKeys.lastUsedAt,
        createdAt: agentApiKeys.createdAt,
      })
      .from(agentApiKeys)
      .where(eq(agentApiKeys.tenantId, sess.tenantId));
    const vaultItems = await db
      .select({
        id: builtInVaultItems.id,
        label: builtInVaultItems.label,
        domain: builtInVaultItems.domain,
        folder: builtInVaultItems.folder,
        allowHqAutologin: builtInVaultItems.allowHqAutologin,
        humanOnly: builtInVaultItems.humanOnly,
      })
      .from(builtInVaultItems)
      .where(eq(builtInVaultItems.tenantId, sess.tenantId));
    const inboxRows = await db
      .select({
        id: verificationInboxes.id,
        adapterKind: verificationInboxes.adapterKind,
        inboxAddress: verificationInboxes.inboxAddress,
        allowedSenderDomains: verificationInboxes.allowedSenderDomains,
        maxAgeSeconds: verificationInboxes.maxAgeSeconds,
      })
      .from(verificationInboxes)
      .where(eq(verificationInboxes.tenantId, sess.tenantId));

    return c.json({
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        ownerDisplayName: tenant.ownerDisplayName,
        killSwitchActive: tenant.killSwitchActive,
        killSwitchReason: tenant.killSwitchReason,
        offHoursConfig: tenant.offHoursConfig,
      },
      policy: settings,
      hqConfig: hqCfg
        ? {
            adapterKind: hqCfg.adapterKind,
            provider: hqCfg.provider,
            endpointUrl: hqCfg.endpointUrl,
            modelName: hqCfg.modelName,
            hasCredentials: Boolean(hqCfg.credentialsEnc),
            timeoutSeconds: hqCfg.timeoutSeconds,
          }
        : null,
      vaultConfig: vaultCfg
        ? {
            adapterKind: vaultCfg.adapterKind,
            endpointUrl: vaultCfg.endpointUrl,
            hasSessionSecret: Boolean(vaultCfg.sessionSecretEnc),
            accessMode: vaultCfg.accessMode,
            allowedFolders: vaultCfg.allowedFolders,
            excludedFolders: vaultCfg.excludedFolders,
            allowedDomains: vaultCfg.allowedDomains,
            excludedDomains: vaultCfg.excludedDomains,
            humanOnlyDomains: vaultCfg.humanOnlyDomains,
            hardBlockPaymentCards: true,
          }
        : null,
      builtInVaultItems: vaultItems,
      verificationInboxes: inboxRows,
      standingSops: sops,
      specialists: specRows,
      channels: channelRows,
      apiKeys: keyRows,
      agentsMdSnippet: buildAgentsMdSnippet({
        ownerDisplayName: tenant.ownerDisplayName,
        apiUrl: publicApiUrl,
      }),
    });
  });

  const UpdateTenantPolicySchema = z.object({
    ownerDisplayName: z.string().min(1).max(64).optional(),
    offHoursConfig: OffHoursConfigSchema.optional(),
    hqEnabled: z.boolean().optional(),
    hqCanActOnScreen: z.boolean().optional(),
    hqCanBlindFillVault: z.boolean().optional(),
    hqSingleSpendCapCents: z.number().int().min(0).optional(),
    hqDailySpendCapCents: z.number().int().min(0).optional(),
    vaSingleSpendCapCents: z.number().int().min(0).optional(),
    vaDailySpendCapCents: z.number().int().min(0).optional(),
    allowUnmanagedLinksForVa: z.boolean().optional(),
    defaultTtlSeconds: z.number().int().min(60).max(86400).optional(),
  });

  app.patch('/v1/cockpit/policy', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const parsed = UpdateTenantPolicySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const { ownerDisplayName, offHoursConfig, ...policyFields } = parsed.data;
    if (ownerDisplayName !== undefined || offHoursConfig !== undefined) {
      await db
        .update(tenants)
        .set({
          ...(ownerDisplayName !== undefined ? { ownerDisplayName: ownerDisplayName.trim() } : {}),
          ...(offHoursConfig !== undefined ? { offHoursConfig } : {}),
          updatedAt: now(),
        })
        .where(eq(tenants.id, sess.tenantId));
    }

    if (Object.keys(policyFields).length > 0) {
      await db
        .update(tenantPolicySettings)
        .set({ ...policyFields, updatedAt: now() })
        .where(eq(tenantPolicySettings.tenantId, sess.tenantId));
    }

    return c.json({ ok: true });
  });

  // Standing SOPs
  app.post('/v1/cockpit/sops', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const schema = z.object({
      slug: z.string().min(2).max(64),
      title: z.string().min(2).max(160),
      bodyMarkdown: z.string().min(5).max(10000),
      tags: z.array(z.string()).default([]),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [row] = await db
      .insert(standingSops)
      .values({ tenantId: sess.tenantId, ...parsed.data })
      .returning();
    return c.json({ sop: row }, 201);
  });

  // Custom Policy Rules
  app.post('/v1/cockpit/rules', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const schema = z.object({
      name: z.string().min(2).max(120),
      priority: z.number().int().default(100),
      match: PolicyRuleMatchSchema,
      action: PolicyRuleActionSchema,
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [row] = await db
      .insert(policyRules)
      .values({
        tenantId: sess.tenantId,
        name: parsed.data.name,
        priority: parsed.data.priority,
        matchJson: parsed.data.match,
        actionJson: parsed.data.action,
      })
      .returning();
    return c.json({ rule: row }, 201);
  });

  // HQ Supervisor Configuration
  app.put('/v1/cockpit/hq-config', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const schema = z.object({
      adapterKind: z.enum(['model_api', 'external_runner']),
      provider: z.string().min(1).max(64),
      endpointUrl: z.string().url(),
      modelName: z.string().max(120).default(''),
      apiKey: z.string().optional(),
      timeoutSeconds: z.number().int().min(5).max(120).default(30),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const credentialsEnc = parsed.data.apiKey
      ? encryptTenantSecret(parsed.data.apiKey, tenant!.encryptedDek, masterKekHex)
      : undefined;

    await db
      .insert(hqAgentConfigs)
      .values({
        tenantId: sess.tenantId,
        adapterKind: parsed.data.adapterKind,
        provider: parsed.data.provider,
        endpointUrl: parsed.data.endpointUrl,
        modelName: parsed.data.modelName,
        credentialsEnc: credentialsEnc ?? null,
        timeoutSeconds: parsed.data.timeoutSeconds,
        updatedAt: now(),
      })
      .onConflictDoUpdate({
        target: hqAgentConfigs.tenantId,
        set: {
          adapterKind: parsed.data.adapterKind,
          provider: parsed.data.provider,
          endpointUrl: parsed.data.endpointUrl,
          modelName: parsed.data.modelName,
          ...(credentialsEnc !== undefined ? { credentialsEnc } : {}),
          timeoutSeconds: parsed.data.timeoutSeconds,
          updatedAt: now(),
        },
      });

    return c.json({ ok: true });
  });

  // Specialists Roster
  app.post('/v1/cockpit/specialists', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const schema = z.object({
      displayName: z.string().min(1).max(100),
      email: z.string().email(),
      telegramChatId: z.string().optional(),
      trustTier: TrustTierSchema,
      skills: z.array(z.string()).default([]),
      maxSpendCents: z.number().int().min(0).default(5000),
      slaMinutes: z.number().int().min(5).max(1440).default(30),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const spec = await engine.createSpecialist(sess.tenantId, parsed.data);
    return c.json({ specialist: spec }, 201);
  });

  // Vault Configuration (Bitwarden live `bw serve` OR Built-In Vault — no two-way sync)
  app.put('/v1/cockpit/vault-config', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const schema = z.object({
      adapterKind: z.enum(['bitwarden_serve', 'builtin_vault']),
      endpointUrl: z.string().max(512).default('http://127.0.0.1:8087'),
      sessionSecret: z.string().optional(),
      accessMode: z.enum(['allowlist', 'all_except_excluded']).default('all_except_excluded'),
      allowedFolders: z.array(z.string()).default([]),
      excludedFolders: z.array(z.string()).default([]),
      allowedDomains: z.array(z.string()).default([]),
      excludedDomains: z.array(z.string()).default([]),
      humanOnlyDomains: z.array(z.string()).default(['accounts.google.com']),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const sessionSecretEnc = parsed.data.sessionSecret
      ? encryptTenantSecret(parsed.data.sessionSecret, tenant!.encryptedDek, masterKekHex)
      : undefined;

    await db
      .update(vaultConfigs)
      .set({
        adapterKind: parsed.data.adapterKind,
        endpointUrl: parsed.data.endpointUrl,
        ...(sessionSecretEnc !== undefined ? { sessionSecretEnc } : {}),
        accessMode: parsed.data.accessMode,
        allowedFolders: parsed.data.allowedFolders,
        excludedFolders: parsed.data.excludedFolders,
        allowedDomains: parsed.data.allowedDomains,
        excludedDomains: parsed.data.excludedDomains,
        humanOnlyDomains: parsed.data.humanOnlyDomains,
        updatedAt: now(),
      })
      .where(eq(vaultConfigs.tenantId, sess.tenantId));

    return c.json({ ok: true, hardBlockPaymentCards: true });
  });

  // Built-In Vault Login Items (cards forbidden!)
  app.post('/v1/cockpit/vault-items', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const schema = z.object({
      label: z.string().min(1).max(120),
      domain: z.string().min(1).max(255),
      folder: z.string().default('default'),
      username: z.string().min(1),
      password: z.string().min(1),
      totpSeed: z.string().optional(),
      allowHqAutologin: z.boolean().default(false),
      humanOnly: z.boolean().default(false),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [row] = await db
      .insert(builtInVaultItems)
      .values({
        tenantId: sess.tenantId,
        label: parsed.data.label,
        domain: parsed.data.domain.trim().toLowerCase(),
        folder: parsed.data.folder,
        itemType: 'login',
        usernameEnc: encryptTenantSecret(parsed.data.username, tenant!.encryptedDek, masterKekHex),
        passwordEnc: encryptTenantSecret(parsed.data.password, tenant!.encryptedDek, masterKekHex),
        totpSeedEnc: parsed.data.totpSeed
          ? encryptTenantSecret(parsed.data.totpSeed, tenant!.encryptedDek, masterKekHex)
          : null,
        allowHqAutologin: parsed.data.allowHqAutologin,
        humanOnly: parsed.data.humanOnly,
      })
      .returning({
        id: builtInVaultItems.id,
        label: builtInVaultItems.label,
        domain: builtInVaultItems.domain,
        folder: builtInVaultItems.folder,
      });

    return c.json({ item: row }, 201);
  });

  // Verification Inbox Setup (returns single-show inbound webhook URL!)
  app.post('/v1/cockpit/verification-inboxes', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const schema = z.object({
      inboxAddress: z.string().email(),
      allowedSenderDomains: z.array(z.string()).default([]),
      maxAgeSeconds: z.number().int().min(30).max(900).default(300),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const inboundToken = generateToken(24);
    const [row] = await db
      .insert(verificationInboxes)
      .values({
        tenantId: sess.tenantId,
        adapterKind: 'inbound_webhook',
        inboxAddress: parsed.data.inboxAddress,
        inboundTokenHash: sha256Hex(inboundToken),
        allowedSenderDomains: parsed.data.allowedSenderDomains,
        maxAgeSeconds: parsed.data.maxAgeSeconds,
      })
      .returning();

    return c.json(
      {
        inbox: { id: row!.id, inboxAddress: row!.inboxAddress },
        inboundWebhookUrl: `${publicApiUrl}/v1/inbound/verification/${tenant!.slug}/${inboundToken}`,
      },
      201,
    );
  });

  // Channels Setup (Telegram, Bark, Resend, Webhook) + Test Bark Ring
  app.post('/v1/cockpit/channels', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const schema = z.object({
      kind: z.enum(['telegram', 'bark', 'resend', 'webhook']),
      label: z.string().min(1).max(100),
      routingRole: z.enum(['owner_normal', 'owner_critical', 'specialist_dispatch']).default('owner_normal'),
      config: z.record(z.unknown()),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const configEnc = encryptTenantSecret(
      JSON.stringify(parsed.data.config),
      tenant!.encryptedDek,
      masterKekHex,
    );

    const [row] = await db
      .insert(channelConfigs)
      .values({
        tenantId: sess.tenantId,
        kind: parsed.data.kind,
        label: parsed.data.label,
        routingRole: parsed.data.routingRole,
        configEnc,
      })
      .returning({
        id: channelConfigs.id,
        kind: channelConfigs.kind,
        label: channelConfigs.label,
        routingRole: channelConfigs.routingRole,
      });

    return c.json({ channel: row }, 201);
  });

  app.post('/v1/cockpit/channels/test-bark', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [barkRow] = await db
      .select()
      .from(channelConfigs)
      .where(and(eq(channelConfigs.tenantId, sess.tenantId), eq(channelConfigs.kind, 'bark')))
      .limit(1);
    if (!barkRow || !tenant) return c.json({ error: 'No Bark channel configured.' }, 404);

    const cfg = JSON.parse(
      decryptTenantSecret(barkRow.configEnc, tenant.encryptedDek, masterKekHex),
    ) as BarkConfig;

    const result = await channels.sendBark(cfg, {
      escalationId: 'test-bark',
      ownerDisplayName: tenant.ownerDisplayName,
      kind: 'test',
      urgency: 'critical',
      summary: 'Test Bark critical emergency ring from True Autonomy.',
      cockpitUrl: `${publicBaseUrl}/inbox`,
      isOffHours: false,
      allowBarkCriticalOverride: true,
    });
    return c.json(result, result.ok ? 200 : 502);
  });

  // Agent API Keys
  app.post('/v1/cockpit/api-keys', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const schema = z.object({
      label: z.string().min(1).max(100),
      webhookUrl: z.string().url().optional(),
      webhookSecret: z.string().min(16).optional(),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const created = await engine.createAgentApiKey(
      sess.tenantId,
      parsed.data.label,
      parsed.data.webhookUrl && parsed.data.webhookSecret
        ? { url: parsed.data.webhookUrl, secret: parsed.data.webhookSecret }
        : undefined,
    );
    return c.json(created, 201);
  });

  // Tamper-Evident Audit Log & Chain Integrity Verifier
  app.get('/v1/cockpit/audit', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const rows = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.tenantId, sess.tenantId))
      .orderBy(desc(auditLog.seq))
      .limit(200);
    return c.json({ entries: rows });
  });

  app.post('/v1/cockpit/audit/verify', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);
    return c.json(await verifyAuditChain(db, sess.tenantId));
  });

  // ===========================================================================
  // Inbound Webhooks: Verification Email OTP & Telegram Interactive Actions
  // ===========================================================================
  app.post('/v1/inbound/verification/:tenantSlug/:token', async (c) => {
    const slug = c.req.param('tenantSlug');
    const tokenHash = sha256Hex(c.req.param('token'));

    const [tenant] = await db.select().from(tenants).where(eq(tenants.slug, slug)).limit(1);
    if (!tenant) return c.json({ error: 'Not found' }, 404);

    const [inbox] = await db
      .select()
      .from(verificationInboxes)
      .where(
        and(
          eq(verificationInboxes.tenantId, tenant.id),
          eq(verificationInboxes.inboundTokenHash, tokenHash),
        ),
      )
      .limit(1);
    if (!inbox) return c.json({ error: 'Unauthorized' }, 401);

    const body = (await c.req.json().catch(() => ({}))) as {
      from?: string;
      subject?: string;
      text?: string;
    };

    const result = await inboundInbox.recordInboundEmail({
      tenantId: tenant.id,
      fromEmail: body.from ?? '',
      subject: body.subject ?? '',
      textBody: body.text ?? '',
      receivedAt: now(),
    });
    return c.json({ ok: true, ...result });
  });

  // Full CRUD Delete / Revoke endpoints + Telegram setWebhook helper
  app.delete('/v1/cockpit/sops/:id', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);
    await db
      .delete(standingSops)
      .where(and(eq(standingSops.tenantId, sess.tenantId), eq(standingSops.id, c.req.param('id'))));
    return c.json({ ok: true });
  });

  app.delete('/v1/cockpit/rules/:id', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);
    await db
      .delete(policyRules)
      .where(and(eq(policyRules.tenantId, sess.tenantId), eq(policyRules.id, c.req.param('id'))));
    return c.json({ ok: true });
  });

  app.delete('/v1/cockpit/specialists/:id', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);
    await db
      .update(specialists)
      .set({ active: false })
      .where(and(eq(specialists.tenantId, sess.tenantId), eq(specialists.id, c.req.param('id'))));
    return c.json({ ok: true });
  });

  app.delete('/v1/cockpit/channels/:id', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);
    await db
      .delete(channelConfigs)
      .where(
        and(eq(channelConfigs.tenantId, sess.tenantId), eq(channelConfigs.id, c.req.param('id'))),
      );
    return c.json({ ok: true });
  });

  app.delete('/v1/cockpit/vault-items/:id', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);
    await db
      .delete(builtInVaultItems)
      .where(
        and(
          eq(builtInVaultItems.tenantId, sess.tenantId),
          eq(builtInVaultItems.id, c.req.param('id')),
        ),
      );
    return c.json({ ok: true });
  });

  app.delete('/v1/cockpit/api-keys/:id', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);
    await db
      .update(agentApiKeys)
      .set({ revokedAt: now() })
      .where(and(eq(agentApiKeys.tenantId, sess.tenantId), eq(agentApiKeys.id, c.req.param('id'))));
    return c.json({ ok: true });
  });

  app.post('/v1/cockpit/channels/telegram-set-webhook', async (c) => {
    const sess = requireCockpitSession(c.req.header('authorization'));
    if (!sess) return c.json({ error: 'Unauthorized' }, 401);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [tgRow] = await db
      .select()
      .from(channelConfigs)
      .where(and(eq(channelConfigs.tenantId, sess.tenantId), eq(channelConfigs.kind, 'telegram')))
      .limit(1);
    if (!tenant || !tgRow) return c.json({ error: 'No Telegram channel configured.' }, 404);

    const tgCfg = JSON.parse(
      decryptTenantSecret(tgRow.configEnc, tenant.encryptedDek, masterKekHex),
    ) as { botToken: string };

    const webhookUrl = `${publicApiUrl.replace(/\/$/, '')}/v1/webhooks/telegram/${tenant.slug}`;
    try {
      const res = await fetch(`https://api.telegram.org/bot${tgCfg.botToken}/setWebhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: webhookUrl }),
        signal: AbortSignal.timeout(10000),
      });
      const json = (await res.json()) as unknown;
      return c.json({ ok: res.ok, webhookUrl, telegram: json }, res.ok ? 200 : 502);
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : 'Telegram setWebhook failed' },
        502,
      );
    }
  });

  app.post('/v1/webhooks/telegram/:tenantSlug', async (c) => {
    const slug = c.req.param('tenantSlug');
    const [tenant] = await db.select().from(tenants).where(eq(tenants.slug, slug)).limit(1);
    if (!tenant) return c.json({ ok: false }, 404);

    const [tgRow] = await db
      .select()
      .from(channelConfigs)
      .where(and(eq(channelConfigs.tenantId, tenant.id), eq(channelConfigs.kind, 'telegram')))
      .limit(1);
    if (!tgRow) return c.json({ ok: false }, 404);

    const tgCfg = JSON.parse(
      decryptTenantSecret(tgRow.configEnc, tenant.encryptedDek, masterKekHex),
    ) as { botToken: string; chatId: string };

    const update = (await c.req.json().catch(() => ({}))) as {
      message?: { chat?: { id?: string | number }; text?: string };
      callback_query?: { from?: { id?: string | number }; message?: { chat?: { id?: string | number } }; data?: string };
    };

    const chatId = String(
      update.message?.chat?.id ?? update.callback_query?.message?.chat?.id ?? '',
    );
    if (!chatId || chatId !== String(tgCfg.chatId)) {
      return c.json({ ok: true, ignored: true });
    }

    // Emergency `/kill` command directly from Owner's Telegram!
    const text = update.message?.text?.trim() ?? '';
    if (text === '/kill' || text.startsWith('/kill ')) {
      const reason = text.slice(5).trim() || 'Telegram /kill command';
      const killed = await engine.armKillSwitch(tenant.id, `telegram:${chatId}`, reason);
      noVncProxy.revokeAllForTenant(tenant.id, 'telegram_kill_switch');
      coordinator.revokeHqTokensForTenant(tenant.id);
      return c.json({ ok: true, action: 'kill_switch_armed', ...killed });
    }

    // Inline callback buttons (`ta:approve:<id>`, `ta:handled:<id>`, `ta:terminate:<id>`)
    const cbData = update.callback_query?.data ?? '';
    const cbMatch = cbData.match(/^ta:(approve|handled|terminate):([0-9a-f-]+)$/i);
    if (cbMatch) {
      const action = cbMatch[1]!;
      const escalationId = cbMatch[2]!;
      const map: Record<string, { directiveType: 'approved' | 'handled_externally_resume' | 'terminate_task'; msg: string }> = {
        approve: { directiveType: 'approved', msg: `${tenant.ownerDisplayName} approved via Telegram.` },
        handled: {
          directiveType: 'handled_externally_resume',
          msg: `${tenant.ownerDisplayName} handled this step externally. Continue remaining work.`,
        },
        terminate: {
          directiveType: 'terminate_task',
          msg: `${tenant.ownerDisplayName} instructed you to stop this task.`,
        },
      };
      const chosen = map[action]!;
      const resolved = await engine.resolveByOwner(tenant.id, escalationId, `telegram:${chatId}`, {
        directiveType: chosen.directiveType,
        message: chosen.msg,
      });
      noVncProxy.revokeSessions(resolved.revokedSessionIds, 'resolved_via_telegram');
      coordinator.notifyResolved(resolved.escalation, tenant.ownerDisplayName);
      return c.json({ ok: true, action, escalationId });
    }

    return c.json({ ok: true });
  });

  return {
    app,
    engine,
    coordinator,
    noVncProxy,
    vaultBroker,
    inboundInbox,
    scheduler,
  };
}
