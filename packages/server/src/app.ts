import { existsSync } from 'node:fs';
import {
  AUTONOMY_PRESETS,
  AutonomyPresetSchema,
  HQ_PROVIDER_PRESETS,
  RUNPOD_QWEN4_PROFILES,
  RunPodProfileIdSchema,
  SOP_STARTER_TEMPLATES,
  TEAM_PROFILES,
  TeamProfileSchema,
  agentApiKeys,
  appendAuditEntry,
  auditLog,
  buildOtpAuthUri,
  buildPolicyBehaviorPreview,
  buildPresetPolicySettings,
  builtInVaultItems,
  channelConfigs,
  ContactOwnerInputSchema,
  decryptTenantSecret,
  decryptWithMasterKey,
  DirectiveTypeSchema,
  domainMatches,
  domainsRelated,
  encryptTenantSecret,
  encryptWithMasterKey,
  EscalationEngine,
  escalations,
  estimateRunPodMonthlyCost,
  evaluatePolicyGate,
  generateToken,
  generateTotpCode,
  generateTotpSecretBase32,
  getRunPodQwenProfile,
  hashPassword,
  hqAgentConfigs,
  isWithinOffHours,
  normalizeDomain,
  OffHoursConfigSchema,
  passwordResetTokens,
  PolicyRuleActionSchema,
  PolicyRuleMatchSchema,
  policyRules,
  remoteSessions,
  runpodDeployments,
  sha256Hex,
  specialists,
  spendLedgerEntries,
  standingSops,
  telegramMessageLinks,
  tenantMemberships,
  tenantPolicySettings,
  tenants,
  timingSafeEqualStr,
  TrustTierSchema,
  users,
  VaultBroker,
  vaultConfigs,
  verificationInboxes,
  verifyAuditChain,
  verifyPassword,
  verifyTotpCode,
  type EscalationRow,
  type PolicyEnvelope,
  type TrueAutonomyDb,
  type VaultAdapter,
  type VerificationInboxAdapter,
} from '@true-autonomy/core';
import { and, asc, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import {
  createLiveChannelDispatcher,
  verifySlackSignature,
  type BarkConfig,
  type ChannelDispatcher,
  type DiscordConfig,
  type ResendConfig,
  type SlackConfig,
  type TelegramConfig,
} from './adapters/channels.js';
import { createLiveHqAgentAdapter, type HqAgentAdapter } from './adapters/hq-supervisor.js';
import {
  createLiveRunPodAdapter,
  RunPodApiError,
  type RunPodAdapter,
} from './adapters/runpod.js';
import {
  PostgresVerificationInbox,
  TenantVaultAdapterRouter,
} from './adapters/vault-adapters.js';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  COCKPIT_COOKIE_NAME,
  parseCookieValue,
  signCockpitSession,
  signTwoFactorChallenge,
  verifyCockpitSession,
  verifyTwoFactorChallenge,
  type CockpitSessionPayload,
} from './auth/session-auth.js';
import { InMemoryScheduler, type JobScheduler } from './jobs/scheduler.js';
import { mountNoVncAssets } from './novnc/novnc-assets.js';
import { ManagedNoVncProxy } from './novnc/novnc-proxy.js';
import { createRateLimiter } from './security/rate-limit.js';
import { assertSafeOutboundUrl, isPrivateOrMetadataHost } from './security/url-guard.js';
import { TriageCoordinator } from './triage/triage-coordinator.js';

export interface ServerAppOptions {
  db: TrueAutonomyDb;
  masterKekHex: string;
  sessionSecret: string;
  publicBaseUrl: string;
  publicApiUrl: string;
  allowedOrigins?: string[];
  noVncAssetsDir?: string;
  deploymentMode?: 'multi_tenant' | 'self_hosted';
  allowLocalVaultBridge?: boolean;
  rateLimitOverrides?: {
    authMax?: number;
    portalMax?: number;
    windowMs?: number;
  };
  hqAdapter?: HqAgentAdapter;
  runpodAdapter?: RunPodAdapter;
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

function escapeTgHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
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

const UuidSchema = z.string().uuid();
const SUPPORTED_MCP_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
  '2026-07-28',
] as const;

export function createServerRuntime(options: ServerAppOptions): ServerRuntime {
  const { db, masterKekHex, sessionSecret } = options;
  const publicBaseUrl = options.publicBaseUrl.replace(/\/$/, '');
  const publicApiUrl = options.publicApiUrl.replace(/\/$/, '');
  const isSecureCookie =
    publicBaseUrl.startsWith('https://') || publicApiUrl.startsWith('https://');
  const deploymentMode = options.deploymentMode ?? 'multi_tenant';
  const allowLocalVaultBridge =
    options.allowLocalVaultBridge ?? deploymentMode === 'self_hosted';
  const allowPrivateOutbound = deploymentMode === 'self_hosted' || allowLocalVaultBridge;
  const now = options.now ?? (() => new Date());

  // Automatically include publicApiUrl's origin for embedded /novnc-assets/embed.html WS connections
  const configuredOrigins = options.allowedOrigins ?? [];
  const noVncOrigins = [...configuredOrigins];
  if (noVncOrigins.length > 0) {
    try {
      const apiOrigin = new URL(publicApiUrl).origin;
      if (!noVncOrigins.includes(apiOrigin)) {
        noVncOrigins.push(apiOrigin);
      }
    } catch {
      // Ignore malformed publicApiUrl in tests
    }
  }

  const engine = new EscalationEngine(db, { masterKekHex, now });
  const noVncProxy = options.noVncProxy ?? new ManagedNoVncProxy(noVncOrigins);
  const hqAdapter = options.hqAdapter ?? createLiveHqAgentAdapter();
  const runpodAdapter = options.runpodAdapter ?? createLiveRunPodAdapter();
  const channels = options.channels ?? createLiveChannelDispatcher();
  const scheduler = options.scheduler ?? new InMemoryScheduler();
  const inboundInbox = new PostgresVerificationInbox(db, masterKekHex);
  const vaultAdapter =
    options.vaultAdapter ??
    new TenantVaultAdapterRouter(db, masterKekHex, fetch, allowLocalVaultBridge);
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
    allowPrivateOutboundUrls: allowPrivateOutbound,
    now,
  });

  const app = new Hono();
  mountNoVncAssets(app, options.noVncAssetsDir ?? '/usr/share/novnc');

  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (!origin) return '*';
        if (noVncOrigins.length === 0) return origin;
        return noVncOrigins.includes(origin) ? origin : '';
      },
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'Mcp-Session-Id', 'MCP-Protocol-Version'],
      credentials: true,
    }),
  );

  // Brute-force protection on public auth and zero-login portal routes
  app.use(
    '/v1/auth/login',
    createRateLimiter({
      keyPrefix: 'auth_login',
      windowMs: options.rateLimitOverrides?.windowMs ?? 5 * 60 * 1000,
      maxRequests: options.rateLimitOverrides?.authMax ?? 40,
    }),
  );
  app.use(
    '/v1/auth/signup',
    createRateLimiter({
      keyPrefix: 'auth_signup',
      windowMs: options.rateLimitOverrides?.windowMs ?? 5 * 60 * 1000,
      maxRequests: options.rateLimitOverrides?.authMax ?? 20,
    }),
  );
  app.use(
    '/v1/auth/2fa/verify',
    createRateLimiter({
      keyPrefix: 'auth_2fa',
      windowMs: options.rateLimitOverrides?.windowMs ?? 5 * 60 * 1000,
      maxRequests: options.rateLimitOverrides?.authMax ?? 25,
    }),
  );
  app.use(
    '/v1/auth/forgot-password',
    createRateLimiter({
      keyPrefix: 'auth_forgot',
      windowMs: options.rateLimitOverrides?.windowMs ?? 15 * 60 * 1000,
      maxRequests: options.rateLimitOverrides?.authMax ?? 10,
    }),
  );
  app.use(
    '/v1/auth/reset-password',
    createRateLimiter({
      keyPrefix: 'auth_reset',
      windowMs: options.rateLimitOverrides?.windowMs ?? 15 * 60 * 1000,
      maxRequests: options.rateLimitOverrides?.authMax ?? 15,
    }),
  );
  app.use(
    '/v1/portal/*',
    createRateLimiter({
      keyPrefix: 'portal',
      windowMs: options.rateLimitOverrides?.windowMs ?? 60 * 1000,
      maxRequests: options.rateLimitOverrides?.portalMax ?? 120,
    }),
  );

  function isRemoteSessionActive(
    session: typeof remoteSessions.$inferSelect,
    tenant: typeof tenants.$inferSelect,
  ): boolean {
    if (tenant.killSwitchActive) return false;
    if (session.status !== 'pending' && session.status !== 'active') return false;
    if (session.expiresAt.getTime() <= now().getTime()) return false;
    return true;
  }

  function routeInBackground(params: {
    escalation: typeof escalations.$inferSelect;
    remoteSession: typeof remoteSessions.$inferSelect | null;
    portalToken: string | null;
    ownerDisplayName: string;
  }): void {
    void coordinator.routeNewEscalation(params).catch((err) => {
      console.error('[true-autonomy] Background escalation triage failed:', err);
    });
  }

  // ===========================================================================
  // Health Check & Public Deployment Mode
  // ===========================================================================
  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'true-autonomy',
      activeRemoteSessions: noVncProxy.activeSessionCount(),
      timestamp: now().toISOString(),
    }),
  );

  app.get('/v1/auth/mode', async (c) => {
    let signupEnabled = true;
    if (deploymentMode === 'self_hosted') {
      const existing = await db.select({ id: tenants.id }).from(tenants).limit(1);
      signupEnabled = existing.length === 0;
    }
    return c.json({ deploymentMode, signupEnabled });
  });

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
    if (deploymentMode === 'self_hosted') {
      const existingTenants = await db.select({ id: tenants.id }).from(tenants).limit(1);
      if (existingTenants.length > 0) {
        return c.json({ error: 'Public signup is disabled in self_hosted mode.' }, 403);
      }
    }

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
      planTier: deploymentMode === 'self_hosted' ? 'self_hosted' : 'starter',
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
      {
        userId: user!.id,
        tenantId: tenant.id,
        email: user!.email,
        role: 'owner',
        sv: user!.sessionVersion,
      },
      sessionSecret,
    );
    c.header('Set-Cookie', buildSessionCookie(token, isSecureCookie));

    return c.json(
      {
        token,
        user: {
          id: user!.id,
          email: user!.email,
          displayName: user!.displayName,
          totpEnabled: false,
        },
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

    if (user.totpEnabled && user.totpSecretEnc) {
      const challengeToken = signTwoFactorChallenge(
        {
          userId: user.id,
          tenantId: tenant.id,
          email: user.email,
          role: membership.role as 'owner' | 'core_ops',
          sv: user.sessionVersion,
        },
        sessionSecret,
      );
      return c.json({
        requiresTwoFactor: true,
        challengeToken,
      });
    }

    const token = signCockpitSession(
      {
        userId: user.id,
        tenantId: tenant.id,
        email: user.email,
        role: membership.role as 'owner' | 'core_ops',
        sv: user.sessionVersion,
      },
      sessionSecret,
    );
    c.header('Set-Cookie', buildSessionCookie(token, isSecureCookie));

    return c.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        totpEnabled: user.totpEnabled,
      },
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        ownerDisplayName: tenant.ownerDisplayName,
        killSwitchActive: tenant.killSwitchActive,
      },
    });
  });

  // Complete TOTP 2FA login challenge
  app.post('/v1/auth/2fa/verify', async (c) => {
    const schema = z.object({
      challengeToken: z.string().min(10),
      code: z.string().min(6).max(12),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid 2FA verification payload.' }, 400);

    const challenge = verifyTwoFactorChallenge(parsed.data.challengeToken, sessionSecret);
    if (!challenge) return c.json({ error: '2FA challenge expired. Please sign in again.' }, 401);

    const [user] = await db.select().from(users).where(eq(users.id, challenge.userId)).limit(1);
    if (!user || !user.totpEnabled || !user.totpSecretEnc || user.sessionVersion !== challenge.sv) {
      return c.json({ error: 'Invalid 2FA session.' }, 401);
    }

    const secret = decryptWithMasterKey(user.totpSecretEnc, masterKekHex);
    if (!verifyTotpCode(secret, parsed.data.code, now().getTime())) {
      return c.json({ error: 'Invalid 6-digit authenticator code.' }, 401);
    }

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, challenge.tenantId)).limit(1);
    if (!tenant) return c.json({ error: 'Workspace not found.' }, 404);

    const token = signCockpitSession(
      {
        userId: user.id,
        tenantId: tenant.id,
        email: user.email,
        role: challenge.role,
        sv: user.sessionVersion,
      },
      sessionSecret,
    );
    c.header('Set-Cookie', buildSessionCookie(token, isSecureCookie));

    return c.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        totpEnabled: true,
      },
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        ownerDisplayName: tenant.ownerDisplayName,
        killSwitchActive: tenant.killSwitchActive,
      },
    });
  });

  app.post('/v1/auth/logout', (c) => {
    c.header('Set-Cookie', buildClearSessionCookie(isSecureCookie));
    return c.json({ ok: true });
  });

  async function resolveCockpitSessionToken(
    rawTok: string | null,
    opts?: { requireOwner?: boolean },
  ): Promise<{ ok: true; sess: CockpitSessionPayload } | { ok: false; status: 401 | 403; error: string }> {
    if (!rawTok) return { ok: false, status: 401, error: 'Unauthorized' };
    const decoded = verifyCockpitSession(rawTok, sessionSecret);
    if (!decoded) return { ok: false, status: 401, error: 'Unauthorized' };

    const [userRow] = await db
      .select({ sessionVersion: users.sessionVersion })
      .from(users)
      .where(eq(users.id, decoded.userId))
      .limit(1);
    if (!userRow || userRow.sessionVersion !== (decoded.sv ?? 1)) {
      return { ok: false, status: 401, error: 'Session revoked. Please sign in again.' };
    }

    const [membership] = await db
      .select({ role: tenantMemberships.role })
      .from(tenantMemberships)
      .where(
        and(
          eq(tenantMemberships.tenantId, decoded.tenantId),
          eq(tenantMemberships.userId, decoded.userId),
        ),
      )
      .limit(1);
    if (!membership) {
      return { ok: false, status: 401, error: 'Membership revoked or not found.' };
    }

    const liveRole = membership.role as 'owner' | 'core_ops';
    if (opts?.requireOwner && liveRole !== 'owner') {
      return { ok: false, status: 403, error: 'Owner role required for this action.' };
    }

    return { ok: true, sess: { ...decoded, role: liveRole, sv: userRow.sessionVersion } };
  }

  async function authenticateCockpit(
    c: Context,
    opts?: { requireOwner?: boolean },
  ): Promise<{ ok: true; sess: CockpitSessionPayload } | { ok: false; response: Response }> {
    const rawTok =
      bearerToken(c.req.header('authorization')) ??
      parseCookieValue(c.req.header('cookie'), COCKPIT_COOKIE_NAME);
    const resolved = await resolveCockpitSessionToken(rawTok, opts);
    if (!resolved.ok) {
      return { ok: false, response: c.json({ error: resolved.error }, resolved.status) };
    }
    return { ok: true, sess: resolved.sess };
  }

  app.post('/v1/auth/logout-all', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    await db
      .update(users)
      .set({ sessionVersion: sql`${users.sessionVersion} + 1` })
      .where(eq(users.id, auth.sess.userId));
    await appendAuditEntry(db, {
      tenantId: auth.sess.tenantId,
      eventType: 'auth.sessions_revoked',
      actorKind: auth.sess.role === 'owner' ? 'owner' : 'system',
      actorId: auth.sess.userId,
      payload: { email: auth.sess.email },
    });
    c.header('Set-Cookie', buildClearSessionCookie(isSecureCookie));
    return c.json({ ok: true });
  });

  // Owner/Operator Cockpit TOTP 2FA Management
  app.post('/v1/auth/2fa/setup', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const [user] = await db.select().from(users).where(eq(users.id, auth.sess.userId)).limit(1);
    if (!user) return c.json({ error: 'User not found' }, 404);

    const secret = generateTotpSecretBase32(20);
    const encrypted = encryptWithMasterKey(secret, masterKekHex);
    await db
      .update(users)
      .set({ totpSecretEnc: encrypted, totpEnabled: false })
      .where(eq(users.id, user.id));

    return c.json({
      secret,
      otpauthUri: buildOtpAuthUri('True Autonomy', user.email, secret),
    });
  });

  app.post('/v1/auth/2fa/enable', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const schema = z.object({ code: z.string().min(6).max(12) });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid authenticator code.' }, 400);

    const [user] = await db.select().from(users).where(eq(users.id, auth.sess.userId)).limit(1);
    if (!user || !user.totpSecretEnc) {
      return c.json({ error: 'Start 2FA setup before enabling.' }, 400);
    }

    const secret = decryptWithMasterKey(user.totpSecretEnc, masterKekHex);
    if (!verifyTotpCode(secret, parsed.data.code, now().getTime())) {
      return c.json({ error: 'Code did not match. Verify device clock and try again.' }, 401);
    }

    await db.update(users).set({ totpEnabled: true }).where(eq(users.id, user.id));
    await appendAuditEntry(db, {
      tenantId: auth.sess.tenantId,
      eventType: 'auth.2fa_enabled',
      actorKind: auth.sess.role === 'owner' ? 'owner' : 'system',
      actorId: user.id,
      payload: { email: user.email },
    });
    return c.json({ ok: true, totpEnabled: true });
  });

  app.post('/v1/auth/2fa/disable', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const schema = z.object({
      currentPassword: z.string().min(1),
      code: z.string().min(6).max(12),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [user] = await db.select().from(users).where(eq(users.id, auth.sess.userId)).limit(1);
    if (!user || !verifyPassword(parsed.data.currentPassword, user.passwordHash)) {
      return c.json({ error: 'Current password is incorrect.' }, 401);
    }
    if (!user.totpEnabled || !user.totpSecretEnc) {
      return c.json({ error: '2FA is not currently enabled.' }, 400);
    }
    const secret = decryptWithMasterKey(user.totpSecretEnc, masterKekHex);
    if (!verifyTotpCode(secret, parsed.data.code, now().getTime())) {
      return c.json({ error: 'Invalid 6-digit authenticator code.' }, 401);
    }

    await db
      .update(users)
      .set({ totpEnabled: false, totpSecretEnc: null })
      .where(eq(users.id, user.id));
    await appendAuditEntry(db, {
      tenantId: auth.sess.tenantId,
      eventType: 'auth.2fa_disabled',
      actorKind: auth.sess.role === 'owner' ? 'owner' : 'system',
      actorId: user.id,
      payload: { email: user.email },
    });
    return c.json({ ok: true, totpEnabled: false });
  });

  // Self-service Forgot Password & Single-Use Token Password Reset (also handles operator invites)
  app.post('/v1/auth/forgot-password', async (c) => {
    const schema = z.object({ email: z.string().email() });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Valid email is required.' }, 400);

    const email = parsed.data.email.trim().toLowerCase();
    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (user) {
      const rawToken = generateToken(32);
      const expiresAt = new Date(now().getTime() + 60 * 60 * 1000);
      await db.insert(passwordResetTokens).values({
        userId: user.id,
        tokenHashSha256: sha256Hex(rawToken),
        purpose: 'reset_password',
        expiresAt,
      });

      const [membership] = await db
        .select({ tenantId: tenantMemberships.tenantId })
        .from(tenantMemberships)
        .where(eq(tenantMemberships.userId, user.id))
        .limit(1);
      if (membership) {
        const [tenant] = await db
          .select()
          .from(tenants)
          .where(eq(tenants.id, membership.tenantId))
          .limit(1);
        const [resendRow] = await db
          .select()
          .from(channelConfigs)
          .where(
            and(
              eq(channelConfigs.tenantId, membership.tenantId),
              eq(channelConfigs.kind, 'resend'),
              eq(channelConfigs.enabled, true),
            ),
          )
          .limit(1);
        if (tenant && resendRow) {
          const cfg = JSON.parse(
            decryptTenantSecret(resendRow.configEnc, tenant.encryptedDek, masterKekHex),
          ) as ResendConfig;
          const resetUrl = `${publicBaseUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;
          await channels.sendResendTransactionalEmail?.(cfg, {
            toEmail: user.email,
            subject: `Reset your True Autonomy password (${tenant.name})`,
            html: `<p>Click the link below within 60 minutes to reset your True Autonomy password:</p><p><a href="${escapeTgHtml(resetUrl)}">Reset Password</a></p>`,
          });
        }
      }
    }

    // Always return generic 200 to prevent email enumeration
    return c.json({
      ok: true,
      message:
        'If an account exists and Resend email is configured for your workspace, a password reset link has been sent.',
    });
  });

  app.post('/v1/auth/reset-password', async (c) => {
    const schema = z.object({
      token: z.string().min(16),
      newPassword: z.string().min(8).max(128),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const tokenHash = sha256Hex(parsed.data.token.trim());
    const [row] = await db
      .select()
      .from(passwordResetTokens)
      .where(
        and(
          eq(passwordResetTokens.tokenHashSha256, tokenHash),
          isNull(passwordResetTokens.usedAt),
        ),
      )
      .limit(1);

    if (!row || row.expiresAt.getTime() <= now().getTime()) {
      return c.json({ error: 'Reset or invite link is invalid or expired.' }, 400);
    }

    const stamp = now();
    await db
      .update(passwordResetTokens)
      .set({ usedAt: stamp })
      .where(eq(passwordResetTokens.id, row.id));

    await db
      .update(users)
      .set({
        passwordHash: hashPassword(parsed.data.newPassword),
        sessionVersion: sql`${users.sessionVersion} + 1`,
      })
      .where(eq(users.id, row.userId));

    return c.json({ ok: true, purpose: row.purpose });
  });

  app.get('/v1/auth/me', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, sess.tenantId))
      .limit(1);
    if (!tenant) return c.json({ error: 'Tenant not found' }, 404);

    const [user] = await db
      .select({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        totpEnabled: users.totpEnabled,
      })
      .from(users)
      .where(eq(users.id, sess.userId))
      .limit(1);

    const workspaceRows = await db
      .select({
        tenantId: tenants.id,
        slug: tenants.slug,
        name: tenants.name,
        ownerDisplayName: tenants.ownerDisplayName,
        role: tenantMemberships.role,
      })
      .from(tenantMemberships)
      .innerJoin(tenants, eq(tenants.id, tenantMemberships.tenantId))
      .where(eq(tenantMemberships.userId, sess.userId));

    const openRows = await db
      .select({ status: escalations.status })
      .from(escalations)
      .where(
        and(
          eq(escalations.tenantId, sess.tenantId),
          inArray(escalations.status, [
            'open',
            'triaging',
            'hq_acting',
            'awaiting_specialist',
            'awaiting_owner',
            'awaiting_handback_review',
          ]),
        ),
      );
    const awaitingOwner = openRows.filter((r) => r.status === 'awaiting_owner').length;

    const [policyMeta] = await db
      .select({
        teamProfile: tenantPolicySettings.teamProfile,
        autonomyPreset: tenantPolicySettings.autonomyPreset,
      })
      .from(tenantPolicySettings)
      .where(eq(tenantPolicySettings.tenantId, sess.tenantId))
      .limit(1);

    return c.json({
      session: sess,
      deploymentMode,
      user: user ?? { id: sess.userId, email: sess.email, displayName: sess.email },
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        ownerDisplayName: tenant.ownerDisplayName,
        killSwitchActive: tenant.killSwitchActive,
        killSwitchReason: tenant.killSwitchReason,
        offHoursConfig: tenant.offHoursConfig,
        teamProfile: policyMeta?.teamProfile ?? 'solo_builder',
        autonomyPreset: policyMeta?.autonomyPreset ?? 'guided',
      },
      workspaces: workspaceRows,
      stats: {
        openEscalations: openRows.length,
        awaitingOwner,
        activeRemoteSessions: noVncProxy.activeSessionCount(sess.tenantId),
        offHoursActive: isWithinOffHours(tenant.offHoursConfig, now()),
      },
    });
  });

  app.patch('/v1/auth/profile', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const schema = z.object({ displayName: z.string().min(1).max(100) });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    await db
      .update(users)
      .set({ displayName: parsed.data.displayName.trim() })
      .where(eq(users.id, auth.sess.userId));
    return c.json({ ok: true, displayName: parsed.data.displayName.trim() });
  });

  app.patch('/v1/auth/password', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const schema = z.object({
      currentPassword: z.string().min(1),
      newPassword: z.string().min(8).max(128),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [user] = await db.select().from(users).where(eq(users.id, auth.sess.userId)).limit(1);
    if (!user || !verifyPassword(parsed.data.currentPassword, user.passwordHash)) {
      return c.json({ error: 'Current password is incorrect.' }, 401);
    }

    await db
      .update(users)
      .set({ passwordHash: hashPassword(parsed.data.newPassword) })
      .where(eq(users.id, user.id));
    return c.json({ ok: true });
  });

  app.post('/v1/auth/workspaces', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    if (deploymentMode === 'self_hosted') {
      return c.json({ error: 'Additional workspaces are disabled in self_hosted mode.' }, 403);
    }

    const schema = z.object({
      workspaceName: z.string().min(2).max(100),
      ownerDisplayName: z.string().min(1).max(64).default('Owner'),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const slugBase = parsed.data.workspaceName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const slug = `${slugBase || 'workspace'}-${generateToken(4).toLowerCase()}`;

    const tenant = await engine.createTenant({
      slug,
      name: parsed.data.workspaceName.trim(),
      ownerDisplayName: parsed.data.ownerDisplayName.trim(),
      planTier: 'starter',
    });

    await db.insert(tenantMemberships).values({
      tenantId: tenant.id,
      userId: auth.sess.userId,
      role: 'owner',
    });

    const token = signCockpitSession(
      {
        userId: auth.sess.userId,
        tenantId: tenant.id,
        email: auth.sess.email,
        role: 'owner',
        sv: auth.sess.sv ?? 1,
      },
      sessionSecret,
    );
    c.header('Set-Cookie', buildSessionCookie(token, isSecureCookie));

    return c.json(
      {
        token,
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

  app.post('/v1/auth/switch-workspace', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const schema = z.object({ tenantId: z.string().uuid() });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [membership] = await db
      .select()
      .from(tenantMemberships)
      .where(
        and(
          eq(tenantMemberships.userId, auth.sess.userId),
          eq(tenantMemberships.tenantId, parsed.data.tenantId),
        ),
      )
      .limit(1);
    if (!membership) return c.json({ error: 'Not a member of this workspace.' }, 403);

    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, parsed.data.tenantId))
      .limit(1);
    if (!tenant) return c.json({ error: 'Workspace not found.' }, 404);

    const token = signCockpitSession(
      {
        userId: auth.sess.userId,
        tenantId: tenant.id,
        email: auth.sess.email,
        role: membership.role as 'owner' | 'core_ops',
        sv: auth.sess.sv ?? 1,
      },
      sessionSecret,
    );
    c.header('Set-Cookie', buildSessionCookie(token, isSecureCookie));

    return c.json({
      token,
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        ownerDisplayName: tenant.ownerDisplayName,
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

  async function enforceApiKeyQuotas(
    tenantId: string,
    apiKeyId: string,
    spendEstimateCents: number,
  ): Promise<{ ok: true } | { ok: false; status: 403 | 429; error: string }> {
    const [keyRow] = await db
      .select({
        maxSpendCents: agentApiKeys.maxSpendCents,
        maxRequestsPerHour: agentApiKeys.maxRequestsPerHour,
      })
      .from(agentApiKeys)
      .where(and(eq(agentApiKeys.tenantId, tenantId), eq(agentApiKeys.id, apiKeyId)))
      .limit(1);
    if (!keyRow) return { ok: true };

    if (keyRow.maxSpendCents !== null && spendEstimateCents > keyRow.maxSpendCents) {
      return {
        ok: false,
        status: 403,
        error: `Requested spend (${spendEstimateCents}c) exceeds per-agent key limit (${keyRow.maxSpendCents}c).`,
      };
    }

    if (keyRow.maxRequestsPerHour !== null && keyRow.maxRequestsPerHour > 0) {
      const hourAgo = new Date(now().getTime() - 60 * 60 * 1000);
      const [cnt] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(escalations)
        .where(
          and(
            eq(escalations.tenantId, tenantId),
            eq(escalations.apiKeyId, apiKeyId),
            gte(escalations.createdAt, hourAgo),
          ),
        );
      if ((cnt?.count ?? 0) >= keyRow.maxRequestsPerHour) {
        return {
          ok: false,
          status: 429,
          error: `Per-agent hourly escalation quota (${keyRow.maxRequestsPerHour}/hr) exceeded.`,
        };
      }
    }

    return { ok: true };
  }

  app.post('/v1/owner/requests', async (c) => {
    const auth = await authenticateWorker(c.req.header('authorization'));
    if (!auth) return c.json({ error: 'Unauthorized' }, 401);

    const parsed = ContactOwnerInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const quota = await enforceApiKeyQuotas(
      auth.tenant.id,
      auth.apiKeyId,
      parsed.data.spend_estimate_cents,
    );
    if (!quota.ok) return c.json({ error: quota.error }, quota.status);

    if (parsed.data.callback_webhook_url) {
      try {
        assertSafeOutboundUrl(parsed.data.callback_webhook_url, {
          allowPrivateTargets: allowPrivateOutbound,
          label: 'callback_webhook_url',
        });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Invalid callback URL' }, 400);
      }
    }

    const created = await engine.submitOwnerRequest(auth.tenant.id, auth.apiKeyId, parsed.data);

    if (!created.deduplicated) {
      routeInBackground({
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

    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid request_id UUID' }, 400);

    const requestId = idParsed.data;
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

    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid request_id UUID' }, 400);

    const res = await engine.cancelOwnerRequest(auth.tenant.id, auth.apiKeyId, idParsed.data);
    if (!res.reply) return c.json({ error: 'Request not found' }, 404);
    if (res.revokedSessionIds.length > 0) {
      noVncProxy.revokeSessions(res.revokedSessionIds, 'cancelled_by_worker');
    }
    coordinator.notifyStateChanged(idParsed.data, auth.tenant.id);
    return c.json(res.reply);
  });

  // ===========================================================================
  // Opaque Owner Facade — Stateless JSON-RPC MCP Endpoint (/mcp)
  // Compatible with MCP Streamable HTTP & thin stdio clients.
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

    // JSON-RPC notifications (e.g. notifications/initialized) require 202 Accepted with empty body
    if (rpc.method.startsWith('notifications/') || rpc.id === undefined) {
      if (rpc.method.startsWith('notifications/')) {
        return c.body(null, 202);
      }
    }

    const ownerName = auth.tenant.ownerDisplayName;

    if (rpc.method === 'ping') {
      return c.json({ jsonrpc: '2.0', id: rpc.id ?? null, result: {} });
    }

    if (rpc.method === 'initialize') {
      const requestedVersion =
        typeof rpc.params?.protocolVersion === 'string' ? rpc.params.protocolVersion : '';
      const negotiatedVersion = (SUPPORTED_MCP_VERSIONS as readonly string[]).includes(
        requestedVersion,
      )
        ? requestedVersion
        : SUPPORTED_MCP_VERSIONS[0];

      return c.json({
        jsonrpc: '2.0',
        id: rpc.id ?? null,
        result: {
          protocolVersion: negotiatedVersion,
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
                  idempotency_key: { type: 'string', minLength: 8, maxLength: 128 },
                  kind: {
                    type: 'string',
                    enum: ['approval', 'blocker', 'human_task', 'login_required', 'refusal', 'clarification'],
                  },
                  urgency: { type: 'string', enum: ['normal', 'high', 'critical'] },
                  summary: { type: 'string', minLength: 5, maxLength: 500 },
                  details: { type: 'string', maxLength: 4000 },
                  options: { type: 'array', items: { type: 'string' }, maxItems: 8 },
                  spend_estimate_cents: { type: 'integer', minimum: 0 },
                  irreversible: { type: 'boolean' },
                  refusal_reason: { type: 'string', maxLength: 1000 },
                  login_context: {
                    type: 'object',
                    required: ['target_domain'],
                    properties: {
                      target_domain: { type: 'string' },
                      provider: {
                        type: 'string',
                        enum: ['google', 'password_totp', 'email_otp', 'passkey', 'generic'],
                      },
                      account_hint: { type: 'string' },
                    },
                  },
                  remote_session: {
                    type: 'object',
                    required: ['mode'],
                    properties: {
                      mode: { type: 'string', enum: ['novnc', 'external_link'] },
                      rfb_host: { type: 'string' },
                      rfb_port: { type: 'integer', minimum: 1, maximum: 65535 },
                      external_url: { type: 'string', format: 'uri' },
                      label: { type: 'string' },
                    },
                  },
                  callback_webhook_url: { type: 'string', format: 'uri' },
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
                  request_id: { type: 'string', format: 'uuid' },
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
                properties: { request_id: { type: 'string', format: 'uuid' } },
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
        if (parsed.data.callback_webhook_url) {
          try {
            assertSafeOutboundUrl(parsed.data.callback_webhook_url, {
              allowPrivateTargets: allowPrivateOutbound,
              label: 'callback_webhook_url',
            });
          } catch (err) {
            return c.json({
              jsonrpc: '2.0',
              id: rpc.id ?? null,
              result: {
                isError: true,
                content: [{ type: 'text', text: JSON.stringify({ error: err instanceof Error ? err.message : 'Invalid callback URL' }) }],
              },
            });
          }
        }
        const quota = await enforceApiKeyQuotas(
          auth.tenant.id,
          auth.apiKeyId,
          parsed.data.spend_estimate_cents,
        );
        if (!quota.ok) {
          return c.json({
            jsonrpc: '2.0',
            id: rpc.id ?? null,
            result: {
              isError: true,
              content: [{ type: 'text', text: JSON.stringify({ error: quota.error }) }],
            },
          });
        }
        const created = await engine.submitOwnerRequest(auth.tenant.id, auth.apiKeyId, parsed.data);
        if (!created.deduplicated) {
          routeInBackground({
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
        const idParsed = UuidSchema.safeParse(args.request_id);
        if (!idParsed.success) {
          return c.json({
            jsonrpc: '2.0',
            id: rpc.id ?? null,
            result: { isError: true, content: [{ type: 'text', text: '{"error":"invalid_request_id"}' }] },
          });
        }
        const waitSec = Math.min(45, Math.max(0, Number(args.wait_seconds ?? 0) || 0));
        const reply = await coordinator.waitForResolution(
          auth.tenant.id,
          auth.apiKeyId,
          idParsed.data,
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
        const idParsed = UuidSchema.safeParse(args.request_id);
        if (!idParsed.success) {
          return c.json({
            jsonrpc: '2.0',
            id: rpc.id ?? null,
            result: { isError: true, content: [{ type: 'text', text: '{"error":"invalid_request_id"}' }] },
          });
        }
        const res = await engine.cancelOwnerRequest(auth.tenant.id, auth.apiKeyId, idParsed.data);
        if (res.revokedSessionIds.length > 0) {
          noVncProxy.revokeSessions(res.revokedSessionIds, 'cancelled_by_worker');
        }
        coordinator.notifyStateChanged(idParsed.data, auth.tenant.id);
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

    const assignedSpecialist = escalation.assignedSpecialistId
      ? (
          await db
            .select()
            .from(specialists)
            .where(
              and(
                eq(specialists.tenantId, tenant.id),
                eq(specialists.id, escalation.assignedSpecialistId),
              ),
            )
            .limit(1)
        )[0] ?? null
      : null;

    return { session, escalation, tenant, assignedSpecialist };
  }

  app.get('/v1/portal/:portalToken', async (c) => {
    const loaded = await loadPortalSession(c.req.param('portalToken'));
    if (!loaded) return c.json({ error: 'Portal link invalid or expired.' }, 404);

    const { session, escalation, tenant, assignedSpecialist } = loaded;
    if (!isRemoteSessionActive(session, tenant)) {
      return c.json({ error: 'This handoff link is no longer active.' }, 410);
    }

    const envelope = escalation.policyEnvelopeJson as PolicyEnvelope;
    const trustTier = assignedSpecialist?.trustTier ?? null;
    const canUseVault =
      trustTier !== 'external_pro' && Boolean(escalation.targetDomain);

    const vaultItems = canUseVault
      ? await vaultBroker
          .listPermittedItems(tenant.id, 'specialist', escalation.targetDomain ?? undefined)
          .catch(() => [])
      : [];

    let externalUrl: string | null = null;
    const canReceiveExternalUrl =
      envelope.allowUnmanagedRemoteLinkForSpecialist || trustTier === 'core_ops';
    if (session.mode === 'external_link' && canReceiveExternalUrl && session.externalUrlEnc) {
      externalUrl = decryptTenantSecret(session.externalUrlEnc, tenant.encryptedDek, masterKekHex);
    }

    const effectiveMaxSpendCents = assignedSpecialist
      ? Math.min(envelope.specialistMaxSpendCents, assignedSpecialist.maxSpendCents)
      : envelope.specialistMaxSpendCents;

    return c.json({
      sessionId: session.id,
      escalationId: escalation.id,
      workspaceName: tenant.name,
      ownerDisplayName: tenant.ownerDisplayName,
      kind: escalation.kind,
      urgency: escalation.urgency,
      summary: escalation.summary,
      details: (escalation.contextJson as Record<string, unknown>).details ?? null,
      options: (escalation.contextJson as Record<string, unknown>).options ?? [],
      loginProvider: escalation.loginProvider,
      targetDomain: escalation.targetDomain,
      trustTier,
      maxSpendCents: effectiveMaxSpendCents,
      expiresAt: session.expiresAt.toISOString(),
      remoteMode: session.mode,
      externalUrl,
      canUseVaultBlindFill: canUseVault && session.mode === 'managed_novnc_proxy',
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

    if (!isRemoteSessionActive(session, tenant)) {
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
        allowedRfbHosts: policyRow?.allowedRfbHosts ?? [],
      });

      await db
        .update(remoteSessions)
        .set({ status: 'active', activeHolderKind: 'specialist' })
        .where(eq(remoteSessions.id, session.id));

      const wsBase = publicApiUrl.replace(/^http/i, 'ws');
      const wsUrl = `${wsBase}/novnc/${encodeURIComponent(session.id)}/ws?token=${encodeURIComponent(minted.attachToken)}`;
      const embedUrl = `${publicApiUrl}/novnc-assets/embed.html#ws=${encodeURIComponent(wsUrl)}`;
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
    const { session, escalation, tenant, assignedSpecialist } = loaded;

    if (!isRemoteSessionActive(session, tenant)) {
      return c.json({ error: 'Session is no longer active.' }, 410);
    }
    if (session.mode !== 'managed_novnc_proxy') {
      return c.json({ error: 'Blind-Fill is only supported on managed noVNC sessions.' }, 400);
    }
    if (assignedSpecialist?.trustTier === 'external_pro') {
      return c.json({ error: 'External pros are not permitted to invoke Vault Blind-Fill.' }, 403);
    }
    if (!escalation.targetDomain) {
      return c.json({ error: 'Vault Blind-Fill requires a scoped escalation target domain.' }, 403);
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
          senderDomain: parsed.data.senderDomain ?? escalation.targetDomain,
          requiredDomain: escalation.targetDomain,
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
        requiredDomain: escalation.targetDomain,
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
    data: z.record(z.unknown()).optional(),
  });

  app.post('/v1/portal/:portalToken/handback', async (c) => {
    const loaded = await loadPortalSession(c.req.param('portalToken'));
    if (!loaded) return c.json({ error: 'Portal link invalid.' }, 404);
    const { session, escalation, tenant } = loaded;

    if (!isRemoteSessionActive(session, tenant)) {
      return c.json({ error: 'Session already closed.' }, 410);
    }

    const parsed = PortalHandbackSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    try {
      const result = escalation.assignedSpecialistId
        ? await engine.submitSpecialistHandback(
            tenant.id,
            escalation.id,
            escalation.assignedSpecialistId,
            parsed.data,
          )
        : await engine.submitAdHocPortalHandback(tenant.id, escalation.id, parsed.data);

      noVncProxy.revokeSessions(result.revokedSessionIds, 'handback_complete');
      if (result.escalation.status === 'resolved_for_agent' || result.escalation.status === 'upheld_refusal') {
        coordinator.notifyResolved(result.escalation, tenant.ownerDisplayName);
      } else if (result.escalation.status === 'awaiting_owner') {
        await coordinator.dispatchToOwner(result.escalation, null, null, tenant.ownerDisplayName);
      }

      return c.json({ ok: true, status: result.escalation.status });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Handback rejected.' },
        409,
      );
    }
  });

  app.post('/v1/portal/:portalToken/escalate-to-owner', async (c) => {
    const loaded = await loadPortalSession(c.req.param('portalToken'));
    if (!loaded) return c.json({ error: 'Portal link invalid.' }, 404);
    const { session, escalation, tenant } = loaded;

    if (!isRemoteSessionActive(session, tenant)) {
      return c.json({ error: 'Session already closed.' }, 410);
    }

    const body = (await c.req.json().catch(() => ({}))) as { reason?: string };
    const reason =
      typeof body.reason === 'string' && body.reason.trim().length > 0
        ? body.reason.trim().slice(0, 2000)
        : 'Specialist escalated this task to Owner from portal.';

    try {
      const result = await engine.escalatePortalToOwner(
        tenant.id,
        escalation.id,
        escalation.assignedSpecialistId ?? 'portal_helper',
        reason,
      );
      noVncProxy.revokeSessions(result.revokedSessionIds, 'escalated_to_owner');
      await coordinator.dispatchToOwner(result.escalation, null, null, tenant.ownerDisplayName);
      return c.json({ ok: true, status: result.escalation.status });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Unable to escalate to Owner.' },
        409,
      );
    }
  });

  // ===========================================================================
  // Privileged Self-Hosted HQ Runner Callbacks (/v1/hq-runner/*)
  // ===========================================================================
  app.get('/v1/hq-runner/vault-items', async (c) => {
    const tok = bearerToken(c.req.header('authorization'));
    const cap = tok ? coordinator.verifyHqRunToken(tok) : null;
    if (!cap) return c.json({ error: 'Invalid or expired HQ run token.' }, 401);

    const [esc] = await db
      .select()
      .from(escalations)
      .where(and(eq(escalations.tenantId, cap.tenantId), eq(escalations.id, cap.escalationId)))
      .limit(1);
    if (!esc || esc.status !== 'hq_acting') return c.json({ error: 'Escalation not active for HQ.' }, 409);

    const envelope = esc.policyEnvelopeJson as PolicyEnvelope;
    if (!envelope.allowHqBlindFill) {
      return c.json({ error: 'PolicyEnvelope bars HQ Blind-Fill for this escalation.' }, 403);
    }

    const items = await vaultBroker
      .listPermittedItems(cap.tenantId, 'hq_agent', esc.targetDomain ?? undefined)
      .catch(() => []);

    return c.json({
      items: items.map((i) => ({ id: i.id, label: i.label, domain: i.domain, folder: i.folder })),
    });
  });

  app.post('/v1/hq-runner/attach', async (c) => {
    const tok = bearerToken(c.req.header('authorization'));
    const cap = tok ? coordinator.verifyHqRunToken(tok) : null;
    if (!cap || !cap.sessionId) return c.json({ error: 'Invalid or expired HQ run token.' }, 401);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, cap.tenantId)).limit(1);
    const [esc] = await db
      .select()
      .from(escalations)
      .where(and(eq(escalations.tenantId, cap.tenantId), eq(escalations.id, cap.escalationId)))
      .limit(1);
    const [session] = await db
      .select()
      .from(remoteSessions)
      .where(and(eq(remoteSessions.tenantId, cap.tenantId), eq(remoteSessions.id, cap.sessionId)))
      .limit(1);

    if (!tenant || !esc || !session || esc.status !== 'hq_acting' || !isRemoteSessionActive(session, tenant)) {
      return c.json({ error: 'Remote session is not active for HQ.' }, 410);
    }

    const envelope = esc.policyEnvelopeJson as PolicyEnvelope;
    if (!envelope.allowHqScreenAction) {
      return c.json({ error: 'PolicyEnvelope bars HQ screen actions for this escalation.' }, 403);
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
        allowedRfbHosts: policyRow?.allowedRfbHosts ?? [],
      });

      await db
        .update(remoteSessions)
        .set({ status: 'active', activeHolderKind: 'hq_agent' })
        .where(eq(remoteSessions.id, session.id));

      const wsBase = publicApiUrl.replace(/^http/i, 'ws');
      const wsUrl = `${wsBase}/novnc/${encodeURIComponent(session.id)}/ws?token=${encodeURIComponent(minted.attachToken)}`;
      return c.json({ sessionId: session.id, wsUrl, expiresAt: minted.expiresAt });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'HQ attach denied.' }, 403);
    }
  });

  app.post('/v1/hq-runner/blind-fill', async (c) => {
    const tok = bearerToken(c.req.header('authorization'));
    const cap = tok ? coordinator.verifyHqRunToken(tok) : null;
    if (!cap || !cap.sessionId) return c.json({ error: 'Invalid or expired HQ run token.' }, 401);

    const parsed = PortalBlindFillSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, cap.tenantId)).limit(1);
    const [esc] = await db
      .select()
      .from(escalations)
      .where(and(eq(escalations.tenantId, cap.tenantId), eq(escalations.id, cap.escalationId)))
      .limit(1);
    const [session] = await db
      .select()
      .from(remoteSessions)
      .where(and(eq(remoteSessions.tenantId, cap.tenantId), eq(remoteSessions.id, cap.sessionId)))
      .limit(1);

    if (!tenant || !esc || !session || esc.status !== 'hq_acting' || !isRemoteSessionActive(session, tenant)) {
      return c.json({ error: 'Escalation or remote session is not active for HQ.' }, 410);
    }

    const envelope = esc.policyEnvelopeJson as PolicyEnvelope;
    if (!envelope.allowHqBlindFill) {
      return c.json({ error: 'PolicyEnvelope bars HQ Blind-Fill for this escalation.' }, 403);
    }
    if (!esc.targetDomain) {
      return c.json({ error: 'HQ Blind-Fill requires a scoped escalation target domain.' }, 403);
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
            senderDomain: parsed.data.senderDomain ?? esc.targetDomain,
            requiredDomain: esc.targetDomain,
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
          requiredDomain: esc.targetDomain,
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
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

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
    coordinator.emitTenantEvent(sess.tenantId, 'kill_switch.changed', { active: true });

    return c.json({ ok: true, ...res });
  });

  app.post('/v1/cockpit/kill-switch/disarm', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;
    await engine.disarmKillSwitch(sess.tenantId, sess.userId);
    coordinator.emitTenantEvent(sess.tenantId, 'kill_switch.changed', { active: false });
    return c.json({ ok: true, killSwitchActive: false });
  });

  // Real-time Server-Sent Events stream for Cockpit live updates (prefers HttpOnly cookie; zero query-token leak in browser)
  app.get('/v1/cockpit/events', async (c) => {
    const rawTok =
      bearerToken(c.req.header('authorization')) ??
      parseCookieValue(c.req.header('cookie'), COCKPIT_COOKIE_NAME) ??
      c.req.query('token') ??
      null;
    const resolved = await resolveCockpitSessionToken(rawTok);
    if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);
    const decoded = resolved.sess;

    c.header('Cache-Control', 'no-cache, no-transform');
    c.header('X-Accel-Buffering', 'no');

    return streamSSE(c, async (stream) => {
      let closed = false;
      const unsubscribe = coordinator.subscribeTenantEvents(decoded.tenantId, (event) => {
        if (closed) return;
        const eventType = typeof event.type === 'string' ? event.type : 'update';
        void stream
          .writeSSE({
            event: eventType,
            data: JSON.stringify(event),
          })
          .catch(() => {
            closed = true;
          });
      });

      stream.onAbort(() => {
        closed = true;
        unsubscribe();
      });

      await stream.writeSSE({
        event: 'connected',
        data: JSON.stringify({ tenantId: decoded.tenantId, timestamp: now().toISOString() }),
      });

      // Keep SSE connection alive with periodic pings while open
      while (!closed) {
        await stream.sleep(25_000);
        if (closed) break;
        await stream
          .writeSSE({
            event: 'ping',
            data: JSON.stringify({ timestamp: now().toISOString() }),
          })
          .catch(() => {
            closed = true;
          });
      }
      unsubscribe();
    });
  });

  // Workspace Analytics, 7-day volume, Spend Guardrails, & Onboarding Readiness
  app.get('/v1/cockpit/analytics', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const { tenant, settings, spend } = await engine.loadTenantPolicy(sess.tenantId);
    const allEscs = await engine.listEscalations(sess.tenantId, 500);
    const [hqCfg] = await db
      .select({ id: hqAgentConfigs.tenantId, endpointUrl: hqAgentConfigs.endpointUrl })
      .from(hqAgentConfigs)
      .where(eq(hqAgentConfigs.tenantId, sess.tenantId))
      .limit(1);
    const [vaultCfg] = await db
      .select({ adapterKind: vaultConfigs.adapterKind, endpointUrl: vaultConfigs.endpointUrl })
      .from(vaultConfigs)
      .where(eq(vaultConfigs.tenantId, sess.tenantId))
      .limit(1);
    const builtInCount = await db
      .select({ id: builtInVaultItems.id })
      .from(builtInVaultItems)
      .where(eq(builtInVaultItems.tenantId, sess.tenantId))
      .limit(1);
    const activeChannels = await db
      .select({ id: channelConfigs.id })
      .from(channelConfigs)
      .where(and(eq(channelConfigs.tenantId, sess.tenantId), eq(channelConfigs.enabled, true)))
      .limit(1);
    const activeKeys = await db
      .select({ id: agentApiKeys.id, label: agentApiKeys.label })
      .from(agentApiKeys)
      .where(and(eq(agentApiKeys.tenantId, sess.tenantId), isNull(agentApiKeys.revokedAt)));
    const nonSimKeys = activeKeys.filter((k) => k.label !== 'cockpit-simulator');

    const openStatuses = new Set([
      'open',
      'triaging',
      'hq_acting',
      'awaiting_specialist',
      'awaiting_owner',
      'awaiting_handback_review',
    ]);
    const openCount = allEscs.filter((e) => openStatuses.has(e.status)).length;
    const awaitingOwnerCount = allEscs.filter((e) => e.status === 'awaiting_owner').length;
    const awaitingSpecialistCount = allEscs.filter((e) => e.status === 'awaiting_specialist').length;
    const resolvedEscs = allEscs.filter(
      (e) => e.status === 'resolved_for_agent' || e.status === 'upheld_refusal',
    );
    const hqResolvedCount = resolvedEscs.filter((e) => e.resolvedByTier === 'hq_agent').length;
    const specialistResolvedCount = resolvedEscs.filter(
      (e) => e.resolvedByTier === 'specialist',
    ).length;
    const ownerResolvedCount = resolvedEscs.filter((e) => e.resolvedByTier === 'owner').length;
    const hqAutoResolutionPct =
      resolvedEscs.length > 0 ? Math.round((hqResolvedCount / resolvedEscs.length) * 100) : 0;

    const responseSecs = resolvedEscs
      .filter((e) => e.resolvedAt)
      .map((e) => Math.max(0, Math.round((e.resolvedAt!.getTime() - e.createdAt.getTime()) / 1000)))
      .sort((a, b) => a - b);
    const medianResponseSeconds =
      responseSecs.length > 0 ? responseSecs[Math.floor(responseSecs.length / 2)]! : null;

    // 7-day daily buckets (UTC date)
    const today = now();
    const dailyMap = new Map<
      string,
      { date: string; label: string; total: number; hqAuto: number; human: number }
    >();
    const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today.getTime() - i * 86_400_000);
      const key = d.toISOString().slice(0, 10);
      dailyMap.set(key, {
        date: key,
        label: weekdayNames[d.getUTCDay()] ?? key.slice(5),
        total: 0,
        hqAuto: 0,
        human: 0,
      });
    }
    for (const esc of allEscs) {
      const key = esc.createdAt.toISOString().slice(0, 10);
      const bucket = dailyMap.get(key);
      if (bucket) {
        bucket.total += 1;
        if (esc.resolvedByTier === 'hq_agent') bucket.hqAuto += 1;
        else if (esc.resolvedByTier === 'specialist' || esc.resolvedByTier === 'owner') {
          bucket.human += 1;
        }
      }
    }

    const recentEscalations = allEscs.slice(0, 6).map((e) => ({
      id: e.id,
      kind: e.kind,
      urgency: e.urgency,
      status: e.status,
      summary: e.summary,
      assignedTier: e.assignedTier,
      resolvedByTier: e.resolvedByTier,
      createdAt: e.createdAt.toISOString(),
    }));

    const activeSpecsCount = await db
      .select({ id: specialists.id })
      .from(specialists)
      .where(and(eq(specialists.tenantId, sess.tenantId), eq(specialists.active, true)))
      .limit(1);

    const teamProfile = settings.teamProfile ?? 'solo_builder';
    const autonomyPreset = settings.autonomyPreset ?? 'guided';
    const behaviorPreview = buildPolicyBehaviorPreview({
      settings,
      teamProfile,
      hasHqConfigured: Boolean(hqCfg?.endpointUrl),
      hasSpecialists: activeSpecsCount.length > 0,
    });

    return c.json({
      posture: {
        teamProfile,
        autonomyPreset,
        hasHqConfigured: Boolean(hqCfg?.endpointUrl),
        hasSpecialists: activeSpecsCount.length > 0,
      },
      behaviorPreview,
      summary: {
        totalEscalations: allEscs.length,
        openEscalations: openCount,
        awaitingOwner: awaitingOwnerCount,
        awaitingSpecialist: awaitingSpecialistCount,
        resolvedEscalations: resolvedEscs.length,
        hqAutoResolutionPct,
        medianResponseSeconds,
        activeRemoteSessions: noVncProxy.activeSessionCount(sess.tenantId),
        killSwitchActive: tenant.killSwitchActive,
        offHoursActive: isWithinOffHours(tenant.offHoursConfig, today),
      },
      tiers: {
        hqAgent: hqResolvedCount,
        specialist: specialistResolvedCount,
        owner: ownerResolvedCount,
      },
      spend24h: {
        hqSpentCents: spend.hqDailySpentCents,
        hqCapCents: settings.hqDailySpendCapCents,
        vaSpentCents: spend.vaDailySpentCents,
        vaCapCents: settings.vaDailySpendCapCents,
      },
      dailyVolume: Array.from(dailyMap.values()),
      recentEscalations,
      onboarding: {
        hasApiKey: nonSimKeys.length > 0,
        hasAlertChannel: activeChannels.length > 0,
        hasHqConfigured: Boolean(hqCfg?.endpointUrl),
        hasVaultConfigured:
          vaultCfg?.adapterKind === 'bitwarden_serve' || builtInCount.length > 0,
        hasFirstEscalation: allEscs.length > 0,
        hasResolvedEscalation: resolvedEscs.length > 0,
      },
    });
  });

  // Live System Diagnostics for self-hosted & cloud operators
  app.get('/v1/cockpit/diagnostics', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const checks: {
      id: string;
      label: string;
      status: 'ok' | 'warn' | 'error';
      detail: string;
    }[] = [];

    // 1. Postgres connectivity
    try {
      const t0 = Date.now();
      await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
      checks.push({
        id: 'postgres',
        label: 'PostgreSQL Control Plane',
        status: 'ok',
        detail: `Connected (${Date.now() - t0}ms query latency)`,
      });
    } catch (err) {
      checks.push({
        id: 'postgres',
        label: 'PostgreSQL Control Plane',
        status: 'error',
        detail: err instanceof Error ? err.message : 'Database unreachable',
      });
    }

    // 2. noVNC static assets
    const noVncDir = options.noVncAssetsDir ?? '/usr/share/novnc';
    const hasNoVnc = existsSync(noVncDir);
    checks.push({
      id: 'novnc_assets',
      label: 'Managed noVNC Browser Assets',
      status: hasNoVnc ? 'ok' : 'warn',
      detail: hasNoVnc
        ? `Ready at ${noVncDir} (${noVncProxy.activeSessionCount(sess.tenantId)} active session(s))`
        : `Directory ${noVncDir} not found locally; external links still work`,
    });

    // 3. Vault Broker
    const [vaultCfg] = await db
      .select()
      .from(vaultConfigs)
      .where(eq(vaultConfigs.tenantId, sess.tenantId))
      .limit(1);
    try {
      const items = await vaultBroker.listPermittedItems(sess.tenantId, 'owner');
      checks.push({
        id: 'vault',
        label: 'Credential Vault Broker',
        status: 'ok',
        detail: `${vaultCfg?.adapterKind === 'bitwarden_serve' ? 'Bitwarden live bridge' : 'Built-in Vault'} (${items.length} permitted login(s), payment cards hard-blocked)`,
      });
    } catch (err) {
      checks.push({
        id: 'vault',
        label: 'Credential Vault Broker',
        status: 'warn',
        detail: err instanceof Error ? err.message : 'Vault adapter unreachable',
      });
    }

    // 4. HQ Supervisor
    const [hqCfg] = await db
      .select()
      .from(hqAgentConfigs)
      .where(eq(hqAgentConfigs.tenantId, sess.tenantId))
      .limit(1);
    checks.push({
      id: 'hq_supervisor',
      label: 'Tier 1 HQ Supervisor',
      status: hqCfg?.endpointUrl ? 'ok' : 'warn',
      detail: hqCfg?.endpointUrl
        ? `${hqCfg.adapterKind === 'external_runner' ? 'Self-hosted runner' : hqCfg.provider} (${hqCfg.modelName || 'custom endpoint'})`
        : 'Not configured; escalations route directly to Tier 2/3',
    });

    // 5. Alert Channels
    const chRows = await db
      .select({ kind: channelConfigs.kind, enabled: channelConfigs.enabled })
      .from(channelConfigs)
      .where(and(eq(channelConfigs.tenantId, sess.tenantId), eq(channelConfigs.enabled, true)));
    const kinds = Array.from(new Set(chRows.map((r) => r.kind)));
    checks.push({
      id: 'channels',
      label: 'Owner Alert Channels',
      status: chRows.length > 0 ? 'ok' : 'warn',
      detail:
        chRows.length > 0
          ? `${chRows.length} active channel(s): ${kinds.join(', ')}`
          : 'No alert channel configured yet (Telegram, Bark, Resend, or Webhook)',
    });

    // 6. Security & Deployment Mode
    checks.push({
      id: 'deployment',
      label: 'Deployment & Isolation Mode',
      status: 'ok',
      detail: `Mode: ${deploymentMode} | Local Vault Bridge: ${allowLocalVaultBridge ? 'enabled' : 'disabled'}`,
    });

    return c.json({
      ok: checks.every((ch) => ch.status !== 'error'),
      timestamp: now().toISOString(),
      deploymentMode,
      activeRemoteSessions: noVncProxy.activeSessionCount(sess.tenantId),
      checks,
    });
  });

  // Ergonomic Autonomy Presets, Team Profiles, Provider Templates & Live Behavior Simulator
  app.get('/v1/cockpit/presets', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const { settings } = await engine.loadTenantPolicy(sess.tenantId);
    const [hqCfg] = await db
      .select({ endpointUrl: hqAgentConfigs.endpointUrl })
      .from(hqAgentConfigs)
      .where(eq(hqAgentConfigs.tenantId, sess.tenantId))
      .limit(1);
    const activeSpecs = await db
      .select({ id: specialists.id })
      .from(specialists)
      .where(and(eq(specialists.tenantId, sess.tenantId), eq(specialists.active, true)))
      .limit(1);

    const teamProfile = settings.teamProfile ?? 'solo_builder';
    const autonomyPreset = settings.autonomyPreset ?? 'guided';

    return c.json({
      teamProfiles: TEAM_PROFILES,
      autonomyPresets: AUTONOMY_PRESETS,
      hqProviderPresets: HQ_PROVIDER_PRESETS,
      sopTemplates: SOP_STARTER_TEMPLATES,
      current: {
        teamProfile,
        autonomyPreset,
        hasHqConfigured: Boolean(hqCfg?.endpointUrl),
        hasSpecialists: activeSpecs.length > 0,
      },
      behaviorPreview: buildPolicyBehaviorPreview({
        settings,
        teamProfile,
        hasHqConfigured: Boolean(hqCfg?.endpointUrl),
        hasSpecialists: activeSpecs.length > 0,
      }),
    });
  });

  app.post('/v1/cockpit/presets/preview', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const schema = z.object({
      teamProfile: TeamProfileSchema,
      autonomyPreset: z.enum(['copilot', 'guided', 'delegated', 'full_autonomy']),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const { settings } = await engine.loadTenantPolicy(sess.tenantId);
    const [hqCfg] = await db
      .select({ endpointUrl: hqAgentConfigs.endpointUrl })
      .from(hqAgentConfigs)
      .where(eq(hqAgentConfigs.tenantId, sess.tenantId))
      .limit(1);
    const activeSpecs = await db
      .select({ id: specialists.id })
      .from(specialists)
      .where(and(eq(specialists.tenantId, sess.tenantId), eq(specialists.active, true)))
      .limit(1);

    const bundle = buildPresetPolicySettings({
      teamProfile: parsed.data.teamProfile,
      autonomyPreset: parsed.data.autonomyPreset,
      timezone: settings.offHours.timezone,
    });

    const previewSettings = {
      ...settings,
      teamProfile: parsed.data.teamProfile,
      autonomyPreset: parsed.data.autonomyPreset,
      ...bundle.policy,
      offHours: bundle.offHours,
      vaultAccessMode: bundle.vault.accessMode,
      vaultHumanOnlyDomains: bundle.vault.humanOnlyDomains,
    };

    return c.json({
      policy: bundle.policy,
      vault: bundle.vault,
      offHours: bundle.offHours,
      starterSopsCount: bundle.starterSops.length,
      behaviorPreview: buildPolicyBehaviorPreview({
        settings: previewSettings,
        teamProfile: parsed.data.teamProfile,
        hasHqConfigured: Boolean(hqCfg?.endpointUrl),
        hasSpecialists: activeSpecs.length > 0,
      }),
    });
  });

  app.post('/v1/cockpit/presets/apply', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const schema = z.object({
      teamProfile: TeamProfileSchema.optional(),
      autonomyPreset: z.enum(['copilot', 'guided', 'delegated', 'full_autonomy']),
      installStarterSops: z.boolean().default(true),
      timezone: z.string().min(1).max(64).optional(),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const { tenant, settings } = await engine.loadTenantPolicy(sess.tenantId);
    const nextTeamProfile = parsed.data.teamProfile ?? settings.teamProfile ?? 'solo_builder';
    const bundle = buildPresetPolicySettings({
      teamProfile: nextTeamProfile,
      autonomyPreset: parsed.data.autonomyPreset,
      timezone: parsed.data.timezone ?? tenant.offHoursConfig.timezone ?? 'UTC',
    });

    const stamp = now();
    await db
      .update(tenantPolicySettings)
      .set({
        teamProfile: nextTeamProfile,
        autonomyPreset: parsed.data.autonomyPreset,
        ...bundle.policy,
        updatedAt: stamp,
      })
      .where(eq(tenantPolicySettings.tenantId, sess.tenantId));

    await db
      .update(vaultConfigs)
      .set({
        accessMode: bundle.vault.accessMode,
        humanOnlyDomains: bundle.vault.humanOnlyDomains,
        updatedAt: stamp,
      })
      .where(eq(vaultConfigs.tenantId, sess.tenantId));

    await db
      .update(tenants)
      .set({
        offHoursConfig: bundle.offHours,
        updatedAt: stamp,
      })
      .where(eq(tenants.id, sess.tenantId));

    let appliedSopsCount = 0;
    if (parsed.data.installStarterSops) {
      for (const sop of bundle.starterSops) {
        await db
          .insert(standingSops)
          .values({
            tenantId: sess.tenantId,
            slug: sop.slug,
            title: sop.title,
            bodyMarkdown: sop.bodyMarkdown,
            tags: sop.tags,
            active: true,
            updatedAt: stamp,
          })
          .onConflictDoUpdate({
            target: [standingSops.tenantId, standingSops.slug],
            set: {
              title: sop.title,
              bodyMarkdown: sop.bodyMarkdown,
              tags: sop.tags,
              active: true,
              updatedAt: stamp,
            },
          });
        appliedSopsCount += 1;
      }
    }

    await appendAuditEntry(db, {
      tenantId: sess.tenantId,
      eventType: 'autonomy_preset.applied',
      actorKind: 'owner',
      actorId: sess.userId,
      payload: {
        teamProfile: nextTeamProfile,
        autonomyPreset: parsed.data.autonomyPreset,
        hqSingleSpendCapCents: bundle.policy.hqSingleSpendCapCents,
        hqDailySpendCapCents: bundle.policy.hqDailySpendCapCents,
        hqCanActOnScreen: bundle.policy.hqCanActOnScreen,
        hqCanBlindFillVault: bundle.policy.hqCanBlindFillVault,
        appliedSopsCount,
      },
    });

    coordinator.emitTenantEvent(sess.tenantId, 'policy.updated', {
      teamProfile: nextTeamProfile,
      autonomyPreset: parsed.data.autonomyPreset,
    });

    const refreshed = await engine.loadTenantPolicy(sess.tenantId);
    const [hqCfg] = await db
      .select({ endpointUrl: hqAgentConfigs.endpointUrl })
      .from(hqAgentConfigs)
      .where(eq(hqAgentConfigs.tenantId, sess.tenantId))
      .limit(1);
    const activeSpecs = await db
      .select({ id: specialists.id })
      .from(specialists)
      .where(and(eq(specialists.tenantId, sess.tenantId), eq(specialists.active, true)))
      .limit(1);

    return c.json({
      ok: true,
      teamProfile: nextTeamProfile,
      autonomyPreset: parsed.data.autonomyPreset,
      appliedSopsCount,
      behaviorPreview: buildPolicyBehaviorPreview({
        settings: refreshed.settings,
        teamProfile: nextTeamProfile,
        hasHqConfigured: Boolean(hqCfg?.endpointUrl),
        hasSpecialists: activeSpecs.length > 0,
      }),
    });
  });

  app.get('/v1/cockpit/escalations', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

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

  // Escalation Event Timeline from append-only audit log
  app.get('/v1/cockpit/escalations/:id/timeline', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid escalation ID' }, 400);

    const rows = await db
      .select({
        seq: auditLog.seq,
        eventType: auditLog.eventType,
        actorKind: auditLog.actorKind,
        actorId: auditLog.actorId,
        payloadJson: auditLog.payloadJson,
        createdAt: auditLog.createdAt,
      })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.tenantId, auth.sess.tenantId),
          eq(auditLog.escalationId, idParsed.data),
        ),
      )
      .orderBy(asc(auditLog.seq))
      .limit(100);

    return c.json({ events: rows });
  });

  const OwnerResolveSchema = z.object({
    directiveType: DirectiveTypeSchema,
    message: z.string().min(1).max(4000),
    chosenOption: z.string().optional(),
  });

  app.post('/v1/cockpit/escalations/:id/resolve', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid escalation ID' }, 400);

    const parsed = OwnerResolveSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    try {
      const res = await engine.resolveByOwner(
        sess.tenantId,
        idParsed.data,
        sess.userId,
        parsed.data,
      );
      noVncProxy.revokeSessions(res.revokedSessionIds, 'resolved_by_owner');

      const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
      if (tenant) {
        coordinator.notifyResolved(res.escalation, tenant.ownerDisplayName);
      }

      return c.json({ ok: true, escalation: res.escalation });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unable to resolve escalation.' }, 409);
    }
  });

  // Owner direct attach to an escalation's Managed noVNC session
  app.post('/v1/cockpit/escalations/:id/attach', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid escalation ID' }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [session] = await db
      .select()
      .from(remoteSessions)
      .where(
        and(
          eq(remoteSessions.tenantId, sess.tenantId),
          eq(remoteSessions.escalationId, idParsed.data),
        ),
      )
      .limit(1);
    if (!tenant || !session) return c.json({ error: 'No remote session attached.' }, 404);
    if (!isRemoteSessionActive(session, tenant)) {
      return c.json({ error: 'Remote session is revoked, expired, or halted by Kill Switch.' }, 410);
    }
    if (session.mode === 'external_link' && session.externalUrlEnc) {
      const externalUrl = decryptTenantSecret(
        session.externalUrlEnc,
        tenant.encryptedDek,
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

    try {
      const minted = noVncProxy.mintAttachToken({
        tenantId: sess.tenantId,
        sessionId: session.id,
        targetHost: session.targetHost,
        targetPort: session.targetPort,
        allowedRfbHosts: policyRow?.allowedRfbHosts ?? [],
      });
      await db
        .update(remoteSessions)
        .set({ status: 'active', activeHolderKind: 'owner' })
        .where(eq(remoteSessions.id, session.id));

      const wsBase = publicApiUrl.replace(/^http/i, 'ws');
      const wsUrl = `${wsBase}/novnc/${encodeURIComponent(session.id)}/ws?token=${encodeURIComponent(minted.attachToken)}`;
      const embedUrl = `${publicApiUrl}/novnc-assets/embed.html#ws=${encodeURIComponent(wsUrl)}`;
      return c.json({
        sessionId: session.id,
        mode: 'managed_novnc_proxy',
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

  // Owner-only assigned credential + live TOTP helper for login handoff tickets.
  // Strictly gated to Owner role (never exposed to Specialist Portal) and unconditionally blocks cards.
  app.get('/v1/cockpit/escalations/:id/credentials', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid escalation ID' }, 400);

    const [escalation] = await db
      .select()
      .from(escalations)
      .where(and(eq(escalations.tenantId, sess.tenantId), eq(escalations.id, idParsed.data)))
      .limit(1);
    if (!escalation) return c.json({ error: 'Escalation not found.' }, 404);

    const requestedItemId = c.req.query('itemId')?.trim() || '';
    const ctx = (escalation.contextJson ?? {}) as {
      details?: string;
      accountHint?: string;
      loginContext?: { accountHint?: string; targetDomain?: string; provider?: string };
      login_context?: { account_hint?: string; target_domain?: string; provider?: string };
    };
    const accountHint =
      ctx.accountHint ??
      ctx.loginContext?.accountHint ??
      ctx.login_context?.account_hint ??
      null;
    const targetDomain = escalation.targetDomain ?? null;
    const hintHaystack = `${accountHint ?? ''} ${escalation.summary} ${ctx.details ?? ''}`.toLowerCase();

    const permitted = await vaultBroker
      .listPermittedItems(sess.tenantId, 'owner')
      .catch(() => []);
    const nonCardItems = permitted.filter((item) => item.itemType !== 'card');

    const GENERIC_HINT_TOKENS = new Set([
      'gmail',
      'google',
      'youtube',
      'studio',
      'channel',
      'deadport',
      'browser',
      'profile',
      'account',
      'login',
      'minipc',
      'mini',
      'default',
    ]);
    const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const scored = nonCardItems
      .map((item) => {
        const domainMatched = Boolean(
          targetDomain &&
            item.domain &&
            (domainsRelated(item.domain, targetDomain) ||
              (targetDomain.toLowerCase().includes('google.com') &&
                (item.domain.toLowerCase().includes('google.com') ||
                  item.domain.toLowerCase().includes('gmail.com') ||
                  item.domain.toLowerCase().includes('youtube.com')))),
        );
        let score = domainMatched ? 50 : 0;
        let hintMatched = false;
        const lbl = item.label.trim().toLowerCase();
        if (lbl && hintHaystack.includes(lbl)) {
          score += 200;
          hintMatched = true;
        }
        const parts = lbl
          .split('|')
          .map((p) => p.trim())
          .filter(Boolean);
        for (const part of parts) {
          if (part.includes('@') && hintHaystack.includes(part)) {
            score += 180;
            hintMatched = true;
          } else if (part.length >= 3) {
            const re = new RegExp(`(?<![a-z0-9_-])${escapeRegExp(part)}(?![a-z0-9_-])`, 'i');
            if (re.test(hintHaystack)) {
              score += 150;
              hintMatched = true;
            }
          }
        }
        for (const tok of lbl.split(/[^a-z0-9@._-]+/).filter((t) => t.length >= 3)) {
          if (GENERIC_HINT_TOKENS.has(tok)) continue;
          if (tok.includes('@')) {
            if (hintHaystack.includes(tok)) {
              score += 180;
              hintMatched = true;
            }
            continue;
          }
          const re = new RegExp(`(?<![a-z0-9_-])${escapeRegExp(tok)}(?![a-z0-9_-])`, 'i');
          if (re.test(hintHaystack)) {
            score += 25;
            hintMatched = true;
          }
        }
        return { item, domainMatched, hintMatched, score };
      })
      .sort((a, b) => b.score - a.score);

    const candidates = scored.map(({ item, domainMatched }) => ({
      id: item.id,
      label: item.label,
      domain: item.domain,
      folder: item.folder,
      domainMatched,
    }));

    const domainMatchesCount = scored.filter((entry) => entry.domainMatched).length;
    const top = scored[0] ?? null;
    const chosen = requestedItemId
      ? scored.find((entry) => entry.item.id === requestedItemId)?.item ?? null
      : top &&
          (top.hintMatched ||
            (top.domainMatched && (!accountHint || domainMatchesCount === 1)) ||
            (!targetDomain && scored.length === 1))
        ? top.item
        : null;

    if (!chosen) {
      return c.json({
        candidates,
        credential: null,
        accountHint,
        targetDomain,
      });
    }

    const secret = await vaultAdapter.getSecret(chosen.id, sess.tenantId).catch(() => null);
    if (!secret) {
      return c.json({
        candidates,
        credential: null,
        accountHint,
        targetDomain,
      });
    }

    let totpCode: string | null = null;
    let totpSecondsRemaining: number | null = null;
    let totpValidUntil: string | null = null;
    const hasTotp = Boolean(secret.totpSeed && secret.totpSeed.trim().length > 0);
    if (secret.totpSeed && secret.totpSeed.trim().length > 0) {
      try {
        const generated = generateTotpCode(secret.totpSeed.trim(), now().getTime());
        totpCode = generated.code;
        totpSecondsRemaining = generated.secondsRemaining;
        totpValidUntil = generated.validUntil;
      } catch {
        totpCode = null;
      }
    }

    await appendAuditEntry(db, {
      tenantId: sess.tenantId,
      escalationId: escalation.id,
      actorKind: 'owner',
      actorId: sess.userId,
      eventType: 'vault.owner_credential_viewed',
      payload: {
        vaultItemId: chosen.id,
        label: chosen.label,
        domain: chosen.domain,
        hasTotp,
      },
    });

    return c.json({
      candidates,
      credential: {
        itemId: chosen.id,
        label: chosen.label,
        domain: chosen.domain,
        folder: chosen.folder,
        username: secret.username ?? '',
        password: secret.password ?? '',
        hasTotp,
        totpCode,
        totpSecondsRemaining,
        totpValidUntil,
        totpPeriod: 30,
      },
      accountHint,
      targetDomain,
    });
  });

  // Owner Blind-Fill directly from Cockpit Inbox
  app.post('/v1/cockpit/escalations/:id/blind-fill', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid escalation ID' }, 400);

    const parsed = PortalBlindFillSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [session] = await db
      .select()
      .from(remoteSessions)
      .where(
        and(
          eq(remoteSessions.tenantId, sess.tenantId),
          eq(remoteSessions.escalationId, idParsed.data),
        ),
      )
      .limit(1);
    if (!tenant || !session) return c.json({ error: 'No remote session attached.' }, 404);
    if (!isRemoteSessionActive(session, tenant)) {
      return c.json({ error: 'Remote session is no longer active.' }, 410);
    }
    if (session.mode !== 'managed_novnc_proxy') {
      return c.json({ error: 'Blind-Fill is only supported on managed noVNC sessions.' }, 400);
    }

    try {
      if (parsed.data.field === 'email_otp') {
        return c.json(
          await vaultBroker.executeEmailOtpBlindFill({
            tenantId: sess.tenantId,
            escalationId: idParsed.data,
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
          escalationId: idParsed.data,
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
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid escalation ID' }, 400);

    const rotated = await engine.rotatePortalToken(sess.tenantId, idParsed.data);
    if (!rotated) return c.json({ error: 'No active remote session for this escalation.' }, 404);

    // Sever any prior connected WebSocket holder when the portal token is rotated
    noVncProxy.revokeSession(rotated.sessionId, 'portal_link_rotated');

    return c.json({
      sessionId: rotated.sessionId,
      portalUrl: `${publicBaseUrl}/portal/${rotated.portalToken}`,
    });
  });

  // Owner assign/reassign an open escalation directly to a chosen active Specialist
  app.post('/v1/cockpit/escalations/:id/assign', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid escalation ID' }, 400);

    const bodySchema = z.object({ specialistId: z.string().uuid() });
    const parsed = bodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [esc] = await db
      .select()
      .from(escalations)
      .where(and(eq(escalations.tenantId, sess.tenantId), eq(escalations.id, idParsed.data)))
      .limit(1);
    const [spec] = await db
      .select()
      .from(specialists)
      .where(
        and(
          eq(specialists.tenantId, sess.tenantId),
          eq(specialists.id, parsed.data.specialistId),
          eq(specialists.active, true),
        ),
      )
      .limit(1);

    if (!tenant || !esc) return c.json({ error: 'Escalation not found.' }, 404);
    if (!spec) return c.json({ error: 'Active specialist not found.' }, 404);

    try {
      const [session] = await db
        .select()
        .from(remoteSessions)
        .where(
          and(
            eq(remoteSessions.tenantId, sess.tenantId),
            eq(remoteSessions.escalationId, esc.id),
          ),
        )
        .limit(1);

      let portalToken: string | null = null;
      if (session && isRemoteSessionActive(session, tenant)) {
        const rotated = await engine.rotatePortalToken(sess.tenantId, esc.id);
        if (rotated) {
          noVncProxy.revokeSession(rotated.sessionId, 'reassigned_to_specialist');
          portalToken = rotated.portalToken;
        }
      }

      const assigned = await coordinator.assignAndNotifySpecialist(
        esc,
        spec,
        session ?? null,
        portalToken,
        tenant.ownerDisplayName,
      );

      return c.json({
        ok: true,
        escalation: assigned,
        specialist: { id: spec.id, displayName: spec.displayName },
        portalUrl: portalToken ? `${publicBaseUrl}/portal/${portalToken}` : null,
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Unable to assign specialist.' },
        409,
      );
    }
  });

  // 1-click Dry-Run Escalation Simulator (verify Telegram, Bark, Policy Gate, & Portal)
  app.post('/v1/cockpit/simulate', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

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
    const [keyRow] = await db
      .select()
      .from(agentApiKeys)
      .where(
        and(
          eq(agentApiKeys.tenantId, sess.tenantId),
          eq(agentApiKeys.label, 'cockpit-simulator'),
          isNull(agentApiKeys.revokedAt),
        ),
      )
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

    routeInBackground({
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
        portalUrl: created.portalToken ? `${publicBaseUrl}/portal/${created.portalToken}` : null,
      },
      201,
    );
  });

  // Settings & Policy Console
  app.get('/v1/cockpit/settings', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const { tenant, settings } = await engine.loadTenantPolicy(sess.tenantId);
    const [policyRow] = await db
      .select({ allowedRfbHosts: tenantPolicySettings.allowedRfbHosts })
      .from(tenantPolicySettings)
      .where(eq(tenantPolicySettings.tenantId, sess.tenantId))
      .limit(1);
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
        maxSpendCents: agentApiKeys.maxSpendCents,
        maxRequestsPerHour: agentApiKeys.maxRequestsPerHour,
        revokedAt: agentApiKeys.revokedAt,
        lastUsedAt: agentApiKeys.lastUsedAt,
        createdAt: agentApiKeys.createdAt,
      })
      .from(agentApiKeys)
      .where(and(eq(agentApiKeys.tenantId, sess.tenantId), isNull(agentApiKeys.revokedAt)));
    const builtInItems = await db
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
    const activeVaultItems = await vaultBroker
      .listPermittedItems(sess.tenantId, 'owner')
      .then((items) =>
        items.map((i) => ({ id: i.id, label: i.label, domain: i.domain, folder: i.folder })),
      )
      .catch(() =>
        builtInItems.map((i) => ({ id: i.id, label: i.label, domain: i.domain, folder: i.folder })),
      );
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
      policy: {
        ...settings,
        allowedRfbHosts: policyRow?.allowedRfbHosts ?? [],
      },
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
      vaultItems: activeVaultItems,
      builtInVaultItems: builtInItems,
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
    teamProfile: TeamProfileSchema.optional(),
    autonomyPreset: AutonomyPresetSchema.optional(),
    offHoursConfig: OffHoursConfigSchema.optional(),
    hqEnabled: z.boolean().optional(),
    hqCanActOnScreen: z.boolean().optional(),
    hqCanBlindFillVault: z.boolean().optional(),
    hqScreenSimpleHumanTasks: z.boolean().optional(),
    hqSingleSpendCapCents: z.number().int().min(0).optional(),
    hqDailySpendCapCents: z.number().int().min(0).optional(),
    vaSingleSpendCapCents: z.number().int().min(0).optional(),
    vaDailySpendCapCents: z.number().int().min(0).optional(),
    allowUnmanagedLinksForVa: z.boolean().optional(),
    defaultTtlSeconds: z.number().int().min(60).max(86400).optional(),
    allowedRfbHosts: z.array(z.string().min(1).max(128)).max(50).optional(),
  });

  app.patch('/v1/cockpit/policy', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const parsed = UpdateTenantPolicySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const { ownerDisplayName, offHoursConfig, allowedRfbHosts, autonomyPreset, ...policyFields } =
      parsed.data;
    if (allowedRfbHosts && !allowPrivateOutbound) {
      for (const entry of allowedRfbHosts) {
        const hostOnly = entry.split('/')[0] ?? '';
        if (isPrivateOrMetadataHost(hostOnly)) {
          return c.json(
            { error: `RFB host "${entry}" is not permitted in multi-tenant mode.` },
            400,
          );
        }
      }
    }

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

    const manualPolicyTouched = Object.keys(policyFields).some((k) => k !== 'teamProfile');
    const resolvedAutonomyPreset =
      autonomyPreset ?? (manualPolicyTouched ? ('custom' as const) : undefined);

    const updateSet = {
      ...policyFields,
      ...(resolvedAutonomyPreset !== undefined ? { autonomyPreset: resolvedAutonomyPreset } : {}),
      ...(allowedRfbHosts !== undefined ? { allowedRfbHosts } : {}),
    };
    if (Object.keys(updateSet).length > 0) {
      await db
        .update(tenantPolicySettings)
        .set({ ...updateSet, updatedAt: now() })
        .where(eq(tenantPolicySettings.tenantId, sess.tenantId));
    }

    return c.json({ ok: true });
  });

  // Custom Policy Gate Dry-Run Sandbox (evaluates live policy + custom rules with zero DB writes)
  app.post('/v1/cockpit/policy/simulate', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const schema = z.object({
      kind: z.enum(['approval', 'blocker', 'human_task', 'login_required', 'refusal', 'clarification']).default('approval'),
      urgency: z.enum(['normal', 'high', 'critical']).default('normal'),
      spendEstimateCents: z.number().int().min(0).default(0),
      irreversible: z.boolean().default(false),
      targetDomain: z.string().max(255).optional(),
      loginProvider: z.enum(['google', 'password_totp', 'email_otp', 'passkey', 'generic']).optional(),
      remoteSessionMode: z.enum(['none', 'novnc', 'external_link']).default('none'),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const { settings, spend } = await engine.loadTenantPolicy(sess.tenantId);
    const input = {
      idempotency_key: 'sandbox-dry-run-01',
      kind: parsed.data.kind,
      urgency: parsed.data.urgency,
      summary: 'Policy Gate dry-run simulation',
      spend_estimate_cents: parsed.data.spendEstimateCents,
      irreversible: parsed.data.irreversible,
      ...(parsed.data.targetDomain?.trim()
        ? {
            login_context: {
              target_domain: parsed.data.targetDomain.trim(),
              provider: parsed.data.loginProvider ?? 'generic',
            },
          }
        : {}),
      ...(parsed.data.remoteSessionMode !== 'none'
        ? {
            remote_session:
              parsed.data.remoteSessionMode === 'novnc'
                ? { mode: 'novnc' as const, rfb_host: '127.0.0.1', rfb_port: 5900 }
                : { mode: 'external_link' as const, external_url: 'https://remote.example.com/s/demo' },
          }
        : {}),
      wait_seconds: 0,
    };

    const envelope = evaluatePolicyGate(input, settings, spend, now());
    return c.json({
      envelope,
      spend24h: spend,
      autonomyPreset: settings.autonomyPreset ?? 'guided',
      teamProfile: settings.teamProfile ?? 'solo_builder',
    });
  });

  // Per-Agent Fleet Analytics (escalation counts, auto-resolution, refusals, 24h spend, & quotas)
  app.get('/v1/cockpit/agent-stats', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const keys = await db
      .select({
        id: agentApiKeys.id,
        label: agentApiKeys.label,
        keyPrefix: agentApiKeys.keyPrefix,
        webhookUrl: agentApiKeys.webhookUrl,
        maxSpendCents: agentApiKeys.maxSpendCents,
        maxRequestsPerHour: agentApiKeys.maxRequestsPerHour,
        lastUsedAt: agentApiKeys.lastUsedAt,
        createdAt: agentApiKeys.createdAt,
      })
      .from(agentApiKeys)
      .where(and(eq(agentApiKeys.tenantId, sess.tenantId), isNull(agentApiKeys.revokedAt)))
      .orderBy(desc(agentApiKeys.createdAt));

    const escRows = await db
      .select({
        apiKeyId: escalations.apiKeyId,
        kind: escalations.kind,
        status: escalations.status,
        resolvedByTier: escalations.resolvedByTier,
        createdAt: escalations.createdAt,
      })
      .from(escalations)
      .where(eq(escalations.tenantId, sess.tenantId));

    const dayAgo = new Date(now().getTime() - 24 * 60 * 60 * 1000);
    const spendRows = await db
      .select({
        apiKeyId: escalations.apiKeyId,
        amountCents: spendLedgerEntries.amountCents,
      })
      .from(spendLedgerEntries)
      .innerJoin(escalations, eq(escalations.id, spendLedgerEntries.escalationId))
      .where(
        and(
          eq(spendLedgerEntries.tenantId, sess.tenantId),
          inArray(spendLedgerEntries.status, ['reserved', 'committed']),
          gte(spendLedgerEntries.createdAt, dayAgo),
        ),
      );

    const openSet = new Set([
      'open',
      'triaging',
      'hq_acting',
      'awaiting_specialist',
      'awaiting_owner',
      'awaiting_handback_review',
    ]);

    const stats = keys.map((k) => {
      const rows = escRows.filter((e) => e.apiKeyId === k.id);
      const spent24hCents = spendRows
        .filter((s) => s.apiKeyId === k.id)
        .reduce((sum, r) => sum + r.amountCents, 0);
      return {
        ...k,
        totalRequests: rows.length,
        openRequests: rows.filter((r) => openSet.has(r.status)).length,
        hqAutoResolved: rows.filter((r) => r.resolvedByTier === 'hq_agent').length,
        ownerResolved: rows.filter((r) => r.resolvedByTier === 'owner').length,
        refusals: rows.filter((r) => r.kind === 'refusal').length,
        spent24hCents,
      };
    });

    return c.json({ agents: stats });
  });

  // Owner Workspace Deletion (GDPR / clean teardown, requires slug + password verification)
  app.delete('/v1/cockpit/workspace', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const schema = z.object({
      confirmSlug: z.string().min(1),
      password: z.string().min(1),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [user] = await db.select().from(users).where(eq(users.id, sess.userId)).limit(1);
    if (!tenant || !user) return c.json({ error: 'Workspace or owner not found.' }, 404);
    if (parsed.data.confirmSlug.trim() !== tenant.slug) {
      return c.json({ error: 'Workspace slug confirmation did not match.' }, 400);
    }
    if (!verifyPassword(parsed.data.password, user.passwordHash)) {
      return c.json({ error: 'Password verification failed.' }, 401);
    }

    noVncProxy.revokeAllForTenant(sess.tenantId, 'workspace_deleted');
    coordinator.revokeHqTokensForTenant(sess.tenantId);
    await db.delete(tenants).where(eq(tenants.id, sess.tenantId));
    c.header('Set-Cookie', buildClearSessionCookie(isSecureCookie));
    return c.json({ ok: true, deletedTenantId: sess.tenantId });
  });

  // Standing SOPs
  app.post('/v1/cockpit/sops', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const schema = z.object({
      slug: z.string().min(2).max(64),
      title: z.string().min(2).max(160),
      bodyMarkdown: z.string().min(5).max(10000),
      tags: z.array(z.string()).default([]),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    try {
      const [row] = await db
        .insert(standingSops)
        .values({ tenantId: sess.tenantId, ...parsed.data })
        .returning();
      return c.json({ sop: row }, 201);
    } catch (err) {
      const pgCode =
        (err as { code?: string; cause?: { code?: string } })?.code ??
        (err as { cause?: { code?: string } })?.cause?.code;
      if (pgCode === '23505') {
        return c.json({ error: 'A standing SOP with this slug already exists.' }, 409);
      }
      throw err;
    }
  });

  // Custom Policy Rules
  app.post('/v1/cockpit/rules', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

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
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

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

    try {
      assertSafeOutboundUrl(parsed.data.endpointUrl, {
        allowPrivateTargets: allowPrivateOutbound,
        label: 'HQ endpointUrl',
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Invalid HQ endpoint URL' }, 400);
    }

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

  // Live HQ Supervisor dry-run connectivity test (does not persist an escalation)
  app.post('/v1/cockpit/hq-config/test', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [hqCfg] = await db
      .select()
      .from(hqAgentConfigs)
      .where(eq(hqAgentConfigs.tenantId, sess.tenantId))
      .limit(1);
    if (!tenant || !hqCfg || !hqCfg.endpointUrl) {
      return c.json({ error: 'Configure and save an HQ Supervisor endpoint first.' }, 404);
    }

    try {
      assertSafeOutboundUrl(hqCfg.endpointUrl, {
        allowPrivateTargets: allowPrivateOutbound,
        label: 'HQ endpointUrl',
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Invalid HQ endpoint URL' }, 400);
    }

    const started = Date.now();
    const syntheticEscalation = {
      id: '00000000-0000-0000-0000-000000000000',
      tenantId: tenant.id,
      apiKeyId: '00000000-0000-0000-0000-000000000000',
      idempotencyKey: 'hq-connectivity-test',
      kind: 'clarification',
      urgency: 'normal',
      status: 'hq_acting',
      summary: 'Dry-run connectivity probe: reply with resolve/approved and a brief acknowledgement.',
      contextJson: { details: 'Connectivity test from True Autonomy Cockpit.' },
      requestedSpendCents: 0,
      irreversible: false,
      targetDomain: null,
      loginProvider: null,
      refusalReason: null,
      policyEnvelopeJson: {
        killSwitchHalted: false,
        hardDenied: false,
        allowedTiers: ['hq_agent', 'specialist', 'owner'],
        startingTier: 'hq_agent',
        allowedDirectives: ['approved', 'resume_with_instructions', 'terminate_task'],
        maxSpendCents: 0,
        hqMaxSpendCents: 0,
        specialistMaxSpendCents: 0,
        allowHqScreenAction: false,
        allowHqBlindFill: false,
        allowUnmanagedRemoteLinkForSpecialist: false,
        requireHandbackRevalidation: true,
        offHoursActive: false,
        allowBarkCriticalOverride: false,
        ttlSeconds: 300,
        reasons: [],
      } as PolicyEnvelope,
      assignedTier: 'hq_agent',
      assignedSpecialistId: null,
      resolvedByTier: null,
      resolvedByActorId: null,
      directiveType: null,
      directiveChosenOption: null,
      directiveMessage: null,
      directiveData: null,
      callbackWebhookUrl: null,
      expiresAt: new Date(now().getTime() + 300_000),
      resolvedAt: null,
      createdAt: now(),
      updatedAt: now(),
    } as EscalationRow;

    const decision = await hqAdapter.evaluate(
      {
        escalation: syntheticEscalation,
        envelope: syntheticEscalation.policyEnvelopeJson as PolicyEnvelope,
        ownerDisplayName: tenant.ownerDisplayName,
        standingSops: [],
      },
      {
        adapterKind: hqCfg.adapterKind as 'model_api' | 'external_runner',
        provider: hqCfg.provider,
        endpointUrl: hqCfg.endpointUrl,
        modelName: hqCfg.modelName,
        apiKey: hqCfg.credentialsEnc
          ? decryptTenantSecret(hqCfg.credentialsEnc, tenant.encryptedDek, masterKekHex)
          : undefined,
        timeoutSeconds: Math.min(20, hqCfg.timeoutSeconds),
      },
    );

    const latencyMs = Date.now() - started;
    const failed =
      decision.action === 'escalate_to_owner' &&
      /(failed|returned HTTP|error|not configured|validation|non-JSON|invalid JSON)/i.test(
        decision.message,
      );

    return c.json(
      {
        ok: !failed,
        latencyMs,
        action: decision.action,
        directiveType: decision.directiveType ?? null,
        message: decision.message,
      },
      failed ? 502 : 200,
    );
  });

  // ===========================================================================
  // RunPod Qwen4 GPU Control Plane (REST v2: Serverless Scale-to-Zero & On-Demand Pods)
  // ===========================================================================
  app.get('/v1/cockpit/runpod/status', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [dep] = await db
      .select()
      .from(runpodDeployments)
      .where(eq(runpodDeployments.tenantId, sess.tenantId))
      .limit(1);

    const defaultProfiles = RUNPOD_QWEN4_PROFILES.map((profile) => ({
      profile,
      liveHourlyUsd: profile.defaultHourlyUsd,
      liveAvailability: 'LIVE_CHECK_REQUIRED',
      matchedGpuName:
        profile.mode === 'serverless' ? profile.gpuPools.join(' / ') : profile.podGpuIds[0]!,
      cost: estimateRunPodMonthlyCost({ profileId: profile.id }),
    }));

    let liveStatus: Record<string, unknown> | null = null;
    let balance: { balanceAmount: number; billingMode: string } | null = null;

    if (dep && tenant && c.req.query('refresh') === '1') {
      const apiKey = decryptTenantSecret(dep.apiKeyEnc, tenant.encryptedDek, masterKekHex);
      try {
        balance = await runpodAdapter.getBalance(apiKey).catch(() => null);
        if (dep.resourceId && dep.mode === 'serverless') {
          const epInfo = await runpodAdapter.getEndpoint(apiKey, dep.resourceId);
          liveStatus = {
            workers: epInfo.endpoint.workers,
            health: epInfo.health?.workers ?? null,
            requestUrls: epInfo.endpoint.requestUrls ?? null,
          };
          const ready = epInfo.health?.workers?.ready ?? 0;
          const running = epInfo.health?.workers?.running ?? 0;
          const nextStatus = ready > 0 || running > 0 ? 'running' : 'idle_zero';
          await db
            .update(runpodDeployments)
            .set({ status: nextStatus, lastError: null, lastSyncedAt: now(), updatedAt: now() })
            .where(eq(runpodDeployments.tenantId, sess.tenantId));
          dep.status = nextStatus;
        } else if (dep.resourceId && dep.mode === 'pod') {
          const pod = await runpodAdapter.getPod(apiKey, dep.resourceId);
          liveStatus = {
            podStatus: pod.status,
            actions: pod.actions,
            costPerHr: pod.cost,
            stopAt: pod.stopAt,
            dataCenterId: pod.dataCenterId,
          };
          const nextStatus = pod.status.toLowerCase();
          await db
            .update(runpodDeployments)
            .set({
              status: nextStatus,
              estimatedHourlyCents: Math.round((pod.cost || 0) * 100),
              lastError: null,
              lastSyncedAt: now(),
              updatedAt: now(),
            })
            .where(eq(runpodDeployments.tenantId, sess.tenantId));
          dep.status = nextStatus;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to sync RunPod resource status.';
        await db
          .update(runpodDeployments)
          .set({ lastError: msg, lastSyncedAt: now(), updatedAt: now() })
          .where(eq(runpodDeployments.tenantId, sess.tenantId));
        dep.lastError = msg;
      }
    }

    return c.json({
      profiles: defaultProfiles,
      balance,
      liveStatus,
      deployment: dep
        ? {
            hasApiKey: true,
            mode: dep.mode,
            profileId: dep.profileId,
            modelName: dep.modelName,
            dockerImage: dep.dockerImage,
            gpuTarget: dep.gpuTarget,
            dataCenterId: dep.dataCenterId,
            networkVolumeId: dep.networkVolumeId,
            networkVolumeSizeGb: dep.networkVolumeSizeGb,
            resourceId: dep.resourceId,
            endpointUrl: dep.endpointUrl,
            status: dep.status,
            estimatedHourlyCents: dep.estimatedHourlyCents,
            estimatedMonthlyStorageCents: dep.estimatedMonthlyStorageCents,
            autoStopHours: dep.autoStopHours,
            autoWiredToHq: dep.autoWiredToHq,
            lastError: dep.lastError,
            lastSyncedAt: dep.lastSyncedAt,
            updatedAt: dep.updatedAt,
          }
        : null,
    });
  });

  app.post('/v1/cockpit/runpod/catalog', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const schema = z.object({ apiKey: z.string().min(8).max(256).optional() });
    const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [dep] = await db
      .select()
      .from(runpodDeployments)
      .where(eq(runpodDeployments.tenantId, sess.tenantId))
      .limit(1);

    const apiKey =
      parsed.data.apiKey?.trim() ||
      (dep && tenant
        ? decryptTenantSecret(dep.apiKeyEnc, tenant.encryptedDek, masterKekHex)
        : '');
    if (!apiKey) {
      return c.json({ error: 'Provide a RunPod API key to inspect live GPU prices & balance.' }, 400);
    }

    try {
      const catalog = await runpodAdapter.getCatalog(apiKey);
      return c.json(catalog);
    } catch (err) {
      const status = err instanceof RunPodApiError && err.status === 401 ? 401 : 502;
      return c.json(
        { error: err instanceof Error ? err.message : 'RunPod catalog lookup failed.' },
        status,
      );
    }
  });

  app.post('/v1/cockpit/runpod/provision', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const schema = z.object({
      apiKey: z.string().min(8).max(256).optional(),
      profileId: RunPodProfileIdSchema.default('qwen4_serverless_fp8'),
      modelNameOverride: z.string().min(3).max(160).optional(),
      dataCenterId: z.string().min(2).max(32).optional(),
      existingVolumeId: z.string().min(2).max(64).optional(),
      createVolume: z.boolean().default(true),
      volumeSizeGb: z.number().int().min(10).max(2048).optional(),
      cloud: z.enum(['SECURE', 'COMMUNITY']).default('SECURE'),
      gpuIdOverride: z.string().min(2).max(120).optional(),
      minWorkers: z.number().int().min(0).max(3).default(0),
      maxWorkers: z.number().int().min(1).max(5).default(1),
      idleTimeoutSeconds: z.number().int().min(5).max(1800).default(60),
      autoStopHours: z.number().int().min(0).max(72).default(4),
      hfToken: z.string().max(256).optional(),
      autoWireToHq: z.boolean().default(true),
      enableVaCostShield: z.boolean().default(true),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    if (!tenant) return c.json({ error: 'Tenant not found.' }, 404);

    const [existingDep] = await db
      .select()
      .from(runpodDeployments)
      .where(eq(runpodDeployments.tenantId, sess.tenantId))
      .limit(1);

    const apiKey =
      parsed.data.apiKey?.trim() ||
      (existingDep
        ? decryptTenantSecret(existingDep.apiKeyEnc, tenant.encryptedDek, masterKekHex)
        : '');
    if (!apiKey) {
      return c.json({ error: 'RunPod API key is required.' }, 400);
    }

    const profile = getRunPodQwenProfile(parsed.data.profileId);
    const effectiveModel = parsed.data.modelNameOverride?.trim() || profile.modelName;
    const volumeSizeGb = parsed.data.volumeSizeGb ?? profile.recommendedVolumeGb;

    try {
      const balance = await runpodAdapter.getBalance(apiKey);
      if (balance.billingMode === 'PREPAID' && balance.balanceAmount < 0.25) {
        return c.json(
          {
            error: `RunPod prepaid balance ($${balance.balanceAmount.toFixed(2)}) is too low to provision a GPU + Network Volume. Add credits on RunPod first.`,
          },
          402,
        );
      }

      let volumeId = parsed.data.existingVolumeId?.trim() || existingDep?.networkVolumeId || undefined;
      let dataCenterId = parsed.data.dataCenterId?.trim() || existingDep?.dataCenterId || undefined;

      if (!volumeId && parsed.data.createVolume) {
        if (!dataCenterId) {
          const cat = await runpodAdapter.getCatalog(apiKey);
          const euPreferred = cat.storageDatacenters.find((d) => /^EU/i.test(d.id));
          dataCenterId = euPreferred?.id ?? cat.storageDatacenters[0]?.id ?? 'EU-RO-1';
        }
        const vol = await runpodAdapter.createNetworkVolume(apiKey, {
          name: `ta-qwen4-${tenant.slug.slice(0, 18)}`,
          sizeGb: volumeSizeGb,
          dataCenterId,
          type: 'STANDARD',
        });
        volumeId = vol.id;
        dataCenterId = vol.dataCenter || dataCenterId;
      }

      const stamp = now();
      let resourceId: string;
      let openAiBaseUrl: string;
      let gpuTarget: string;
      let hqBearerToken: string;
      let vllmApiKeyEnc: string | null = null;
      let initialStatus: string;
      let hourlyCents = Math.round(profile.defaultHourlyUsd * 100);

      if (profile.mode === 'serverless') {
        const created = await runpodAdapter.createQwenServerlessEndpoint(apiKey, {
          name: `ta-qwen4-${tenant.slug.slice(0, 18)}`,
          profileId: profile.id,
          modelNameOverride: effectiveModel,
          volumeId,
          dataCenterId,
          minWorkers: parsed.data.minWorkers,
          maxWorkers: parsed.data.maxWorkers,
          idleTimeoutSeconds: parsed.data.idleTimeoutSeconds,
          hfToken: parsed.data.hfToken,
        });
        resourceId = created.endpoint.id;
        openAiBaseUrl = created.openAiBaseUrl;
        gpuTarget = created.gpuTarget;
        hqBearerToken = apiKey; // RunPod edge auth on LOAD_BALANCER serverless endpoints
        initialStatus = parsed.data.minWorkers > 0 ? 'provisioning' : 'idle_zero';
      } else {
        const vllmApiKey = `ta_vllm_${generateToken(24)}`;
        vllmApiKeyEnc = encryptTenantSecret(vllmApiKey, tenant.encryptedDek, masterKekHex);
        const created = await runpodAdapter.createQwenPod(apiKey, {
          name: `ta-qwen4-${tenant.slug.slice(0, 18)}`,
          profileId: profile.id,
          modelNameOverride: effectiveModel,
          gpuId: parsed.data.gpuIdOverride,
          cloud: parsed.data.cloud,
          volumeId,
          volumeSizeGb,
          dataCenterId,
          autoStopHours: parsed.data.autoStopHours,
          vllmApiKey,
          hfToken: parsed.data.hfToken,
        });
        resourceId = created.pod.id;
        openAiBaseUrl = created.openAiBaseUrl;
        gpuTarget = created.gpuTarget;
        hqBearerToken = vllmApiKey;
        initialStatus = created.pod.status.toLowerCase();
        if (created.pod.cost > 0) {
          hourlyCents = Math.round(created.pod.cost * 100);
        }
      }

      const cost = estimateRunPodMonthlyCost({
        profileId: profile.id,
        hourlyComputeUsd: hourlyCents / 100,
        volumeSizeGb,
      });

      const apiKeyEnc = encryptTenantSecret(apiKey, tenant.encryptedDek, masterKekHex);
      await db
        .insert(runpodDeployments)
        .values({
          tenantId: sess.tenantId,
          apiKeyEnc,
          vllmApiKeyEnc,
          mode: profile.mode,
          profileId: profile.id,
          modelName: effectiveModel,
          dockerImage: profile.dockerImage,
          gpuTarget,
          dataCenterId: dataCenterId ?? null,
          networkVolumeId: volumeId ?? null,
          networkVolumeSizeGb: volumeSizeGb,
          resourceId,
          endpointUrl: openAiBaseUrl,
          status: initialStatus,
          estimatedHourlyCents: hourlyCents,
          estimatedMonthlyStorageCents: Math.round(cost.storageMonthlyUsd * 100),
          autoStopHours: parsed.data.autoStopHours,
          autoWiredToHq: parsed.data.autoWireToHq,
          lastError: null,
          lastSyncedAt: stamp,
          updatedAt: stamp,
        })
        .onConflictDoUpdate({
          target: runpodDeployments.tenantId,
          set: {
            apiKeyEnc,
            vllmApiKeyEnc,
            mode: profile.mode,
            profileId: profile.id,
            modelName: effectiveModel,
            dockerImage: profile.dockerImage,
            gpuTarget,
            dataCenterId: dataCenterId ?? null,
            networkVolumeId: volumeId ?? null,
            networkVolumeSizeGb: volumeSizeGb,
            resourceId,
            endpointUrl: openAiBaseUrl,
            status: initialStatus,
            estimatedHourlyCents: hourlyCents,
            estimatedMonthlyStorageCents: Math.round(cost.storageMonthlyUsd * 100),
            autoStopHours: parsed.data.autoStopHours,
            autoWiredToHq: parsed.data.autoWireToHq,
            lastError: null,
            lastSyncedAt: stamp,
            updatedAt: stamp,
          },
        });

      if (parsed.data.autoWireToHq) {
        const hqCredsEnc = encryptTenantSecret(hqBearerToken, tenant.encryptedDek, masterKekHex);
        await db
          .insert(hqAgentConfigs)
          .values({
            tenantId: sess.tenantId,
            adapterKind: 'model_api',
            provider: 'openai_compatible',
            endpointUrl: openAiBaseUrl,
            modelName: effectiveModel,
            credentialsEnc: hqCredsEnc,
            timeoutSeconds: 120,
            updatedAt: stamp,
          })
          .onConflictDoUpdate({
            target: hqAgentConfigs.tenantId,
            set: {
              adapterKind: 'model_api',
              provider: 'openai_compatible',
              endpointUrl: openAiBaseUrl,
              modelName: effectiveModel,
              credentialsEnc: hqCredsEnc,
              timeoutSeconds: 120,
              updatedAt: stamp,
            },
          });
      }

      if (parsed.data.enableVaCostShield) {
        await db
          .update(tenantPolicySettings)
          .set({
            hqEnabled: true,
            hqScreenSimpleHumanTasks: true,
            updatedAt: stamp,
          })
          .where(eq(tenantPolicySettings.tenantId, sess.tenantId));
      }

      await appendAuditEntry(db, {
        tenantId: sess.tenantId,
        eventType: 'runpod.provisioned',
        actorKind: 'owner',
        actorId: sess.userId,
        payload: {
          mode: profile.mode,
          profileId: profile.id,
          modelName: effectiveModel,
          gpuTarget,
          dataCenterId: dataCenterId ?? null,
          networkVolumeId: volumeId ?? null,
          networkVolumeSizeGb: volumeSizeGb,
          resourceId,
          autoWiredToHq: parsed.data.autoWireToHq,
          enableVaCostShield: parsed.data.enableVaCostShield,
        },
      });

      coordinator.emitTenantEvent(sess.tenantId, 'policy.updated', { runpodResourceId: resourceId });

      return c.json(
        {
          ok: true,
          mode: profile.mode,
          resourceId,
          endpointUrl: openAiBaseUrl,
          modelName: effectiveModel,
          networkVolumeId: volumeId ?? null,
          dataCenterId: dataCenterId ?? null,
          autoWiredToHq: parsed.data.autoWireToHq,
          enableVaCostShield: parsed.data.enableVaCostShield,
          cost,
        },
        201,
      );
    } catch (err) {
      const status = err instanceof RunPodApiError && err.status === 401 ? 401 : 502;
      return c.json(
        { error: err instanceof Error ? err.message : 'RunPod provisioning failed.' },
        status,
      );
    }
  });

  app.post('/v1/cockpit/runpod/action', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const schema = z.object({
      action: z.enum(['start', 'stop', 'restart', 'scale_to_zero', 'warm_worker', 'wire_hq']),
      autoStopHours: z.number().int().min(0).max(72).optional(),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [dep] = await db
      .select()
      .from(runpodDeployments)
      .where(eq(runpodDeployments.tenantId, sess.tenantId))
      .limit(1);
    if (!tenant || !dep || !dep.resourceId) {
      return c.json({ error: 'No RunPod Qwen4 deployment found for this workspace.' }, 404);
    }

    const apiKey = decryptTenantSecret(dep.apiKeyEnc, tenant.encryptedDek, masterKekHex);
    const stamp = now();

    try {
      if (parsed.data.action === 'wire_hq') {
        if (!dep.endpointUrl) return c.json({ error: 'Deployment has no endpoint URL.' }, 400);
        const hqToken =
          dep.mode === 'pod' && dep.vllmApiKeyEnc
            ? decryptTenantSecret(dep.vllmApiKeyEnc, tenant.encryptedDek, masterKekHex)
            : apiKey;
        const hqCredsEnc = encryptTenantSecret(hqToken, tenant.encryptedDek, masterKekHex);
        await db
          .insert(hqAgentConfigs)
          .values({
            tenantId: sess.tenantId,
            adapterKind: 'model_api',
            provider: 'openai_compatible',
            endpointUrl: dep.endpointUrl,
            modelName: dep.modelName,
            credentialsEnc: hqCredsEnc,
            timeoutSeconds: 120,
            updatedAt: stamp,
          })
          .onConflictDoUpdate({
            target: hqAgentConfigs.tenantId,
            set: {
              adapterKind: 'model_api',
              provider: 'openai_compatible',
              endpointUrl: dep.endpointUrl,
              modelName: dep.modelName,
              credentialsEnc: hqCredsEnc,
              timeoutSeconds: 120,
              updatedAt: stamp,
            },
          });
        await db
          .update(runpodDeployments)
          .set({ autoWiredToHq: true, updatedAt: stamp })
          .where(eq(runpodDeployments.tenantId, sess.tenantId));
        return c.json({ ok: true, action: 'wire_hq', endpointUrl: dep.endpointUrl });
      }

      if (dep.mode === 'serverless') {
        if (parsed.data.action === 'scale_to_zero' || parsed.data.action === 'stop') {
          await runpodAdapter.updateEndpointWorkers(apiKey, dep.resourceId, { min: 0 });
          await db
            .update(runpodDeployments)
            .set({ status: 'idle_zero', lastSyncedAt: stamp, updatedAt: stamp })
            .where(eq(runpodDeployments.tenantId, sess.tenantId));
        } else if (parsed.data.action === 'warm_worker' || parsed.data.action === 'start') {
          await runpodAdapter.updateEndpointWorkers(apiKey, dep.resourceId, { min: 1 });
          await db
            .update(runpodDeployments)
            .set({ status: 'running', lastSyncedAt: stamp, updatedAt: stamp })
            .where(eq(runpodDeployments.tenantId, sess.tenantId));
        } else {
          return c.json({ error: 'Action not supported on serverless endpoint.' }, 400);
        }
      } else {
        const podAct =
          parsed.data.action === 'scale_to_zero'
            ? 'stop'
            : parsed.data.action === 'warm_worker'
              ? 'start'
              : parsed.data.action;
        const stopHrs = parsed.data.autoStopHours ?? dep.autoStopHours;
        const stopAtIso =
          podAct === 'start' && stopHrs > 0
            ? new Date(stamp.getTime() + stopHrs * 3600_000).toISOString()
            : undefined;
        const updatedPod = await runpodAdapter.podAction(apiKey, dep.resourceId, podAct, stopAtIso);
        await db
          .update(runpodDeployments)
          .set({
            status: updatedPod.status.toLowerCase(),
            lastSyncedAt: stamp,
            updatedAt: stamp,
          })
          .where(eq(runpodDeployments.tenantId, sess.tenantId));
      }

      await appendAuditEntry(db, {
        tenantId: sess.tenantId,
        eventType: 'runpod.action',
        actorKind: 'owner',
        actorId: sess.userId,
        payload: { action: parsed.data.action, resourceId: dep.resourceId, mode: dep.mode },
      });

      return c.json({ ok: true, action: parsed.data.action });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'RunPod lifecycle action failed.' },
        502,
      );
    }
  });

  app.delete('/v1/cockpit/runpod', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;
    const deleteVolume = c.req.query('deleteVolume') === '1';

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [dep] = await db
      .select()
      .from(runpodDeployments)
      .where(eq(runpodDeployments.tenantId, sess.tenantId))
      .limit(1);
    if (!tenant || !dep) return c.json({ error: 'No RunPod deployment configured.' }, 404);

    const apiKey = decryptTenantSecret(dep.apiKeyEnc, tenant.encryptedDek, masterKekHex);
    try {
      if (dep.resourceId) {
        if (dep.mode === 'serverless') {
          await runpodAdapter.deleteEndpoint(apiKey, dep.resourceId);
        } else {
          await runpodAdapter.deletePod(apiKey, dep.resourceId);
        }
      }
      if (deleteVolume && dep.networkVolumeId) {
        await runpodAdapter.deleteNetworkVolume(apiKey, dep.networkVolumeId);
      }

      // Unwire HQ Supervisor if it was pointing directly at this terminated RunPod URL
      if (dep.endpointUrl) {
        const [hqCfg] = await db
          .select({ endpointUrl: hqAgentConfigs.endpointUrl })
          .from(hqAgentConfigs)
          .where(eq(hqAgentConfigs.tenantId, sess.tenantId))
          .limit(1);
        if (hqCfg?.endpointUrl === dep.endpointUrl) {
          await db.delete(hqAgentConfigs).where(eq(hqAgentConfigs.tenantId, sess.tenantId));
        }
      }

      await db.delete(runpodDeployments).where(eq(runpodDeployments.tenantId, sess.tenantId));
      await appendAuditEntry(db, {
        tenantId: sess.tenantId,
        eventType: 'runpod.terminated',
        actorKind: 'owner',
        actorId: sess.userId,
        payload: {
          resourceId: dep.resourceId,
          mode: dep.mode,
          deletedVolume: deleteVolume && Boolean(dep.networkVolumeId),
          networkVolumeId: dep.networkVolumeId,
        },
      });

      return c.json({
        ok: true,
        deletedResourceId: dep.resourceId,
        deletedVolume: deleteVolume && Boolean(dep.networkVolumeId),
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to terminate RunPod deployment.' },
        502,
      );
    }
  });

  // Live Vault connectivity & card-block check (returns metadata counts only, zero secrets)
  app.post('/v1/cockpit/vault-config/test', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const [vaultCfg] = await db
      .select()
      .from(vaultConfigs)
      .where(eq(vaultConfigs.tenantId, sess.tenantId))
      .limit(1);

    const started = Date.now();
    try {
      const rawItems = await vaultAdapter.listItems(sess.tenantId);
      const blockedCards = rawItems.filter((i) => i.itemType === 'card').length;
      const permittedOwner = await vaultBroker.listPermittedItems(sess.tenantId, 'owner');
      const permittedHq = await vaultBroker.listPermittedItems(sess.tenantId, 'hq_agent');
      return c.json({
        ok: true,
        adapterKind: vaultCfg?.adapterKind ?? 'builtin_vault',
        latencyMs: Date.now() - started,
        totalItems: rawItems.length,
        blockedCards,
        permittedForOwner: permittedOwner.length,
        permittedForHq: permittedHq.length,
      });
    } catch (err) {
      return c.json(
        {
          ok: false,
          adapterKind: vaultCfg?.adapterKind ?? 'builtin_vault',
          latencyMs: Date.now() - started,
          error: err instanceof Error ? err.message : 'Vault connection test failed.',
        },
        502,
      );
    }
  });

  // Workspace Team Members (Owner can invite/remove `core_ops` operators)
  app.get('/v1/cockpit/members', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;

    const rows = await db
      .select({
        userId: tenantMemberships.userId,
        role: tenantMemberships.role,
        createdAt: tenantMemberships.createdAt,
        email: users.email,
        displayName: users.displayName,
      })
      .from(tenantMemberships)
      .innerJoin(users, eq(users.id, tenantMemberships.userId))
      .where(eq(tenantMemberships.tenantId, auth.sess.tenantId));

    return c.json({ members: rows });
  });

  app.post('/v1/cockpit/members', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const schema = z.object({
      email: z.string().email(),
      displayName: z.string().min(1).max(100),
      password: z.string().min(8).max(128),
      role: z.enum(['core_ops', 'owner']).default('core_ops'),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const email = parsed.data.email.trim().toLowerCase();
    const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existing[0]) {
      return c.json({ error: 'A user account with this email already exists.' }, 409);
    }

    const [createdUser] = await db
      .insert(users)
      .values({
        email,
        displayName: parsed.data.displayName.trim(),
        passwordHash: hashPassword(parsed.data.password),
      })
      .returning();

    await db.insert(tenantMemberships).values({
      tenantId: sess.tenantId,
      userId: createdUser!.id,
      role: parsed.data.role,
    });

    return c.json(
      {
        member: {
          userId: createdUser!.id,
          email: createdUser!.email,
          displayName: createdUser!.displayName,
          role: parsed.data.role,
        },
      },
      201,
    );
  });

  // Invite Team Operator via Single-Use Magic Setup Link (no plaintext password sharing!)
  app.post('/v1/cockpit/members/invite', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const schema = z.object({
      email: z.string().email(),
      displayName: z.string().min(1).max(100),
      role: z.enum(['core_ops', 'owner']).default('core_ops'),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const email = parsed.data.email.trim().toLowerCase();
    const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existing[0]) {
      return c.json({ error: 'A user account with this email already exists.' }, 409);
    }

    // Create account with unguessable random password until invitee completes /reset-password
    const [createdUser] = await db
      .insert(users)
      .values({
        email,
        displayName: parsed.data.displayName.trim(),
        passwordHash: hashPassword(generateToken(32)),
      })
      .returning();

    await db.insert(tenantMemberships).values({
      tenantId: sess.tenantId,
      userId: createdUser!.id,
      role: parsed.data.role,
    });

    const inviteToken = generateToken(32);
    await db.insert(passwordResetTokens).values({
      userId: createdUser!.id,
      tokenHashSha256: sha256Hex(inviteToken),
      purpose: 'operator_invite',
      expiresAt: new Date(now().getTime() + 48 * 60 * 60 * 1000),
    });

    const inviteUrl = `${publicBaseUrl}/reset-password?token=${encodeURIComponent(inviteToken)}&invite=1`;
    let emailed = false;

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [resendRow] = await db
      .select()
      .from(channelConfigs)
      .where(
        and(
          eq(channelConfigs.tenantId, sess.tenantId),
          eq(channelConfigs.kind, 'resend'),
          eq(channelConfigs.enabled, true),
        ),
      )
      .limit(1);

    if (tenant && resendRow) {
      const cfg = JSON.parse(
        decryptTenantSecret(resendRow.configEnc, tenant.encryptedDek, masterKekHex),
      ) as ResendConfig;
      const sendRes = await channels.sendResendTransactionalEmail?.(cfg, {
        toEmail: email,
        subject: `You were invited to ${tenant.name} on True Autonomy`,
        html: `<p>You have been invited as <strong>${parsed.data.role}</strong> on <strong>${escapeTgHtml(tenant.name)}</strong>.</p><p><a href="${escapeTgHtml(inviteUrl)}">Set your password and join</a> (expires in 48 hours).</p>`,
      });
      emailed = Boolean(sendRes?.ok);
    }

    return c.json(
      {
        member: {
          userId: createdUser!.id,
          email: createdUser!.email,
          displayName: createdUser!.displayName,
          role: parsed.data.role,
        },
        inviteUrl,
        emailed,
      },
      201,
    );
  });

  app.delete('/v1/cockpit/members/:userId', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;
    const targetUserId = c.req.param('userId');

    if (targetUserId === sess.userId) {
      return c.json({ error: 'You cannot remove your own Owner membership.' }, 400);
    }

    await db
      .delete(tenantMemberships)
      .where(
        and(
          eq(tenantMemberships.tenantId, sess.tenantId),
          eq(tenantMemberships.userId, targetUserId),
        ),
      );
    return c.json({ ok: true });
  });

  // Specialists Roster
  app.post('/v1/cockpit/specialists', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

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
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const schema = z.object({
      adapterKind: z.enum(['bitwarden_serve', 'builtin_vault']),
      endpointUrl: z.string().max(512).default('http://127.0.0.1:8087'),
      sessionSecret: z.string().optional(),
      accessMode: z.enum(['allowlist', 'all_except_excluded']).default('all_except_excluded'),
      allowedFolders: z.array(z.string()).optional(),
      excludedFolders: z.array(z.string()).optional(),
      allowedDomains: z.array(z.string()).optional(),
      excludedDomains: z.array(z.string()).optional(),
      humanOnlyDomains: z.array(z.string()).optional(),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    if (parsed.data.adapterKind === 'bitwarden_serve') {
      try {
        assertSafeOutboundUrl(parsed.data.endpointUrl, {
          allowPrivateTargets: allowLocalVaultBridge,
          label: 'Bitwarden endpointUrl',
        });
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : 'Invalid Bitwarden endpoint URL' },
          400,
        );
      }
    }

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
        ...(parsed.data.allowedFolders !== undefined ? { allowedFolders: parsed.data.allowedFolders } : {}),
        ...(parsed.data.excludedFolders !== undefined ? { excludedFolders: parsed.data.excludedFolders } : {}),
        ...(parsed.data.allowedDomains !== undefined ? { allowedDomains: parsed.data.allowedDomains } : {}),
        ...(parsed.data.excludedDomains !== undefined ? { excludedDomains: parsed.data.excludedDomains } : {}),
        ...(parsed.data.humanOnlyDomains !== undefined ? { humanOnlyDomains: parsed.data.humanOnlyDomains } : {}),
        updatedAt: now(),
      })
      .where(eq(vaultConfigs.tenantId, sess.tenantId));

    return c.json({ ok: true, hardBlockPaymentCards: true });
  });

  // Built-In Vault Login Items (cards forbidden!)
  app.post('/v1/cockpit/vault-items', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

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
        domain: normalizeDomain(parsed.data.domain) || parsed.data.domain.trim().toLowerCase(),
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
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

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

  app.delete('/v1/cockpit/verification-inboxes/:id', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;
    await db
      .delete(verificationInboxes)
      .where(
        and(
          eq(verificationInboxes.tenantId, sess.tenantId),
          eq(verificationInboxes.id, c.req.param('id')),
        ),
      );
    return c.json({ ok: true });
  });

  // Channels Setup (Telegram, Bark, Slack, Discord, Resend, Webhook) + Universal Channel Tester
  app.post('/v1/cockpit/channels', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const schema = z.object({
      kind: z.enum(['telegram', 'bark', 'resend', 'webhook', 'slack', 'discord']),
      label: z.string().min(1).max(100),
      routingRole: z.enum(['owner_normal', 'owner_critical', 'specialist_dispatch']).default('owner_normal'),
      config: z.record(z.unknown()),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const configToStore: Record<string, unknown> = { ...parsed.data.config };
    let generatedWebhookSecret: string | undefined;

    try {
      if (parsed.data.kind === 'bark') {
        const endpointUrl = String(configToStore.endpointUrl ?? '');
        assertSafeOutboundUrl(endpointUrl, {
          allowPrivateTargets: allowPrivateOutbound,
          label: 'Bark endpointUrl',
        });
      } else if (parsed.data.kind === 'webhook') {
        const url = String(configToStore.url ?? '');
        assertSafeOutboundUrl(url, {
          allowPrivateTargets: allowPrivateOutbound,
          label: 'Channel webhook url',
        });
      } else if (parsed.data.kind === 'discord') {
        const webhookUrl = String(configToStore.webhookUrl ?? '');
        assertSafeOutboundUrl(webhookUrl, {
          allowPrivateTargets: allowPrivateOutbound,
          label: 'Discord webhookUrl',
        });
      } else if (parsed.data.kind === 'slack') {
        const webhookUrl = typeof configToStore.webhookUrl === 'string' ? configToStore.webhookUrl.trim() : '';
        const botToken = typeof configToStore.botToken === 'string' ? configToStore.botToken.trim() : '';
        const channelId = typeof configToStore.channelId === 'string' ? configToStore.channelId.trim() : '';
        if (!webhookUrl && (!botToken || !channelId)) {
          return c.json(
            { error: 'Slack requires either a Webhook URL or a Bot Token + Channel ID.' },
            400,
          );
        }
        if (webhookUrl) {
          assertSafeOutboundUrl(webhookUrl, {
            allowPrivateTargets: allowPrivateOutbound,
            label: 'Slack webhookUrl',
          });
        }
      } else if (parsed.data.kind === 'telegram') {
        const existingSecret =
          typeof configToStore.webhookSecret === 'string' && configToStore.webhookSecret.length >= 16
            ? configToStore.webhookSecret
            : generateToken(24);
        configToStore.webhookSecret = existingSecret;
        generatedWebhookSecret = existingSecret;
      }
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Invalid channel config' }, 400);
    }

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const configEnc = encryptTenantSecret(
      JSON.stringify(configToStore),
      tenant!.encryptedDek,
      masterKekHex,
    );

    // Replace existing channel for the same (tenantId, kind, routingRole) to prevent shadowed duplicates
    const [existing] = await db
      .select({ id: channelConfigs.id })
      .from(channelConfigs)
      .where(
        and(
          eq(channelConfigs.tenantId, sess.tenantId),
          eq(channelConfigs.kind, parsed.data.kind),
          eq(channelConfigs.routingRole, parsed.data.routingRole),
        ),
      )
      .limit(1);

    let row;
    if (existing) {
      [row] = await db
        .update(channelConfigs)
        .set({ label: parsed.data.label, configEnc, enabled: true })
        .where(eq(channelConfigs.id, existing.id))
        .returning({
          id: channelConfigs.id,
          kind: channelConfigs.kind,
          label: channelConfigs.label,
          routingRole: channelConfigs.routingRole,
        });
    } else {
      [row] = await db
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
    }

    return c.json(
      {
        channel: row,
        ...(generatedWebhookSecret ? { webhookSecret: generatedWebhookSecret } : {}),
      },
      201,
    );
  });

  app.post('/v1/cockpit/channels/test-bark', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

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

    try {
      assertSafeOutboundUrl(cfg.endpointUrl, {
        allowPrivateTargets: allowPrivateOutbound,
        label: 'Bark endpointUrl',
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Blocked Bark URL' }, 400);
    }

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

  // Universal Channel Connectivity Test (Telegram, Bark, Slack, Discord, Webhook, Resend)
  app.post('/v1/cockpit/channels/:id/test', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid channel ID' }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [row] = await db
      .select()
      .from(channelConfigs)
      .where(and(eq(channelConfigs.tenantId, sess.tenantId), eq(channelConfigs.id, idParsed.data)))
      .limit(1);
    if (!tenant || !row) return c.json({ error: 'Channel not found.' }, 404);

    const cfg = JSON.parse(decryptTenantSecret(row.configEnc, tenant.encryptedDek, masterKekHex)) as Record<
      string,
      unknown
    >;
    const testPayload = {
      escalationId: `test-${row.kind}`,
      ownerDisplayName: tenant.ownerDisplayName,
      kind: 'test',
      urgency: 'high' as const,
      summary: `Connectivity test from True Autonomy (${row.label}).`,
      cockpitUrl: `${publicBaseUrl}/inbox`,
      isOffHours: false,
      allowBarkCriticalOverride: true,
    };

    let result;
    if (row.kind === 'telegram') {
      result = await channels.sendTelegram(cfg as unknown as TelegramConfig, testPayload);
    } else if (row.kind === 'bark') {
      result = await channels.sendBark(cfg as unknown as BarkConfig, {
        ...testPayload,
        urgency: 'critical',
      });
    } else if (row.kind === 'slack') {
      result = (await channels.sendSlack?.(cfg as unknown as SlackConfig, testPayload)) ?? {
        ok: false,
        channel: 'slack',
        error: 'Slack dispatcher not available',
      };
    } else if (row.kind === 'discord') {
      result = (await channels.sendDiscord?.(cfg as unknown as DiscordConfig, testPayload)) ?? {
        ok: false,
        channel: 'discord',
        error: 'Discord dispatcher not available',
      };
    } else if (row.kind === 'webhook') {
      result = await channels.sendSignedWebhook(String(cfg.url ?? ''), String(cfg.secret ?? ''), testPayload);
    } else if (row.kind === 'resend') {
      result = await channels.sendResendEmail(cfg as unknown as ResendConfig, sess.email, testPayload);
    } else {
      return c.json({ error: `Unsupported channel kind: ${row.kind}` }, 400);
    }

    return c.json(result, result.ok ? 200 : 502);
  });

  // Agent API Keys
  app.post('/v1/cockpit/api-keys', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const schema = z.object({
      label: z.string().min(1).max(100),
      webhookUrl: z.string().url().optional(),
      webhookSecret: z.string().min(16).optional(),
      maxSpendCents: z.number().int().min(0).nullable().optional(),
      maxRequestsPerHour: z.number().int().min(1).max(10000).nullable().optional(),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    if (parsed.data.webhookUrl) {
      try {
        assertSafeOutboundUrl(parsed.data.webhookUrl, {
          allowPrivateTargets: allowPrivateOutbound,
          label: 'API key webhookUrl',
        });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Invalid webhookUrl' }, 400);
      }
    }

    const created = await engine.createAgentApiKey(
      sess.tenantId,
      parsed.data.label,
      parsed.data.webhookUrl && parsed.data.webhookSecret
        ? { url: parsed.data.webhookUrl, secret: parsed.data.webhookSecret }
        : undefined,
    );

    if (parsed.data.maxSpendCents !== undefined || parsed.data.maxRequestsPerHour !== undefined) {
      await db
        .update(agentApiKeys)
        .set({
          ...(parsed.data.maxSpendCents !== undefined
            ? { maxSpendCents: parsed.data.maxSpendCents }
            : {}),
          ...(parsed.data.maxRequestsPerHour !== undefined
            ? { maxRequestsPerHour: parsed.data.maxRequestsPerHour }
            : {}),
        })
        .where(eq(agentApiKeys.id, created.id));
    }

    return c.json(created, 201);
  });

  // Test an Agent API Key's signed callback webhook
  app.post('/v1/cockpit/api-keys/:id/test-webhook', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid API key ID' }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [keyRow] = await db
      .select()
      .from(agentApiKeys)
      .where(
        and(
          eq(agentApiKeys.tenantId, sess.tenantId),
          eq(agentApiKeys.id, idParsed.data),
          isNull(agentApiKeys.revokedAt),
        ),
      )
      .limit(1);
    if (!tenant || !keyRow) return c.json({ error: 'Active API key not found.' }, 404);
    if (!keyRow.webhookUrl || !keyRow.webhookSecretEnc) {
      return c.json({ error: 'No callback webhook configured on this API key.' }, 400);
    }

    try {
      assertSafeOutboundUrl(keyRow.webhookUrl, {
        allowPrivateTargets: allowPrivateOutbound,
        label: 'API key webhookUrl',
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Blocked webhook URL' }, 400);
    }

    const secret = decryptTenantSecret(keyRow.webhookSecretEnc, tenant.encryptedDek, masterKekHex);
    const result = await channels.sendSignedWebhook(keyRow.webhookUrl, secret, {
      event: 'owner_reply.test',
      api_key_label: keyRow.label,
      owner_display_name: tenant.ownerDisplayName,
      timestamp: now().toISOString(),
    });
    return c.json(result, result.ok ? 200 : 502);
  });

  // Tamper-Evident Audit Log, Search/Filter, Export, & Chain Integrity Verifier
  app.get('/v1/cockpit/audit', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const eventTypeFilter = c.req.query('eventType')?.trim() ?? '';
    const actorKindFilter = c.req.query('actorKind')?.trim() ?? '';
    const qFilter = c.req.query('q')?.trim().toLowerCase() ?? '';
    const limitRaw = Number(c.req.query('limit') ?? '200');
    const limit = Number.isFinite(limitRaw) ? Math.min(500, Math.max(1, Math.floor(limitRaw))) : 200;

    const conditions = [eq(auditLog.tenantId, sess.tenantId)];
    if (eventTypeFilter) conditions.push(eq(auditLog.eventType, eventTypeFilter));
    if (actorKindFilter) conditions.push(eq(auditLog.actorKind, actorKindFilter));

    const rows = await db
      .select()
      .from(auditLog)
      .where(and(...conditions))
      .orderBy(desc(auditLog.seq))
      .limit(qFilter ? 500 : limit);

    const filtered = qFilter
      ? rows
          .filter((r) => {
            const hay = `${r.eventType} ${r.actorKind} ${r.actorId ?? ''} ${r.escalationId ?? ''} ${JSON.stringify(r.payloadJson ?? {})}`.toLowerCase();
            return hay.includes(qFilter);
          })
          .slice(0, limit)
      : rows;

    return c.json({ entries: filtered });
  });

  app.get('/v1/cockpit/audit/export', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const format = c.req.query('format') === 'csv' ? 'csv' : 'json';
    const rows = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.tenantId, sess.tenantId))
      .orderBy(asc(auditLog.seq))
      .limit(2000);

    if (format === 'csv') {
      const escapeCsv = (val: unknown): string => {
        const str = String(val ?? '');
        if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
        return str;
      };
      const header = [
        'seq',
        'created_at',
        'event_type',
        'actor_kind',
        'actor_id',
        'escalation_id',
        'entry_hash',
        'payload_json',
      ].join(',');
      const lines = rows.map((r) =>
        [
          r.seq,
          r.createdAt.toISOString(),
          r.eventType,
          r.actorKind,
          r.actorId ?? '',
          r.escalationId ?? '',
          r.entryHash,
          JSON.stringify(r.payloadJson ?? {}),
        ]
          .map(escapeCsv)
          .join(','),
      );
      c.header('Content-Type', 'text/csv; charset=utf-8');
      c.header('Content-Disposition', 'attachment; filename="true-autonomy-audit.csv"');
      return c.body([header, ...lines].join('\n'));
    }

    c.header('Content-Type', 'application/json; charset=utf-8');
    c.header('Content-Disposition', 'attachment; filename="true-autonomy-audit.json"');
    return c.body(JSON.stringify({ exportedAt: now().toISOString(), entries: rows }, null, 2));
  });

  app.post('/v1/cockpit/audit/verify', async (c) => {
    const auth = await authenticateCockpit(c);
    if (!auth.ok) return auth.response;
    return c.json(await verifyAuditChain(db, auth.sess.tenantId));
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

    const rawFrom = body.from ?? '';
    const senderDomain = normalizeDomain((rawFrom.split('@')[1] ?? '').replace(/[>\s].*$/, ''));
    if (
      inbox.allowedSenderDomains.length > 0 &&
      (!senderDomain || !domainMatches(senderDomain, inbox.allowedSenderDomains))
    ) {
      return c.json({ ok: true, stored: false, codeFound: false, ignoredSender: true });
    }

    const result = await inboundInbox.recordInboundEmail({
      tenantId: tenant.id,
      fromEmail: rawFrom,
      subject: body.subject ?? '',
      textBody: body.text ?? '',
      receivedAt: now(),
    });
    return c.json({ ok: true, ...result });
  });

  // Full Inline Edit (PATCH) + Delete / Revoke endpoints + Slack/Telegram Webhooks
  app.patch('/v1/cockpit/sops/:id', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid SOP ID' }, 400);

    const schema = z.object({
      title: z.string().min(2).max(160).optional(),
      bodyMarkdown: z.string().min(5).max(10000).optional(),
      tags: z.array(z.string()).optional(),
      active: z.boolean().optional(),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [updated] = await db
      .update(standingSops)
      .set({ ...parsed.data, updatedAt: now() })
      .where(and(eq(standingSops.tenantId, auth.sess.tenantId), eq(standingSops.id, idParsed.data)))
      .returning();
    if (!updated) return c.json({ error: 'SOP not found.' }, 404);
    return c.json({ sop: updated });
  });

  app.patch('/v1/cockpit/rules/:id', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid rule ID' }, 400);

    const schema = z.object({
      name: z.string().min(2).max(120).optional(),
      priority: z.number().int().optional(),
      enabled: z.boolean().optional(),
      match: PolicyRuleMatchSchema.optional(),
      action: PolicyRuleActionSchema.optional(),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const { match, action, ...rest } = parsed.data;
    const [updated] = await db
      .update(policyRules)
      .set({
        ...rest,
        ...(match !== undefined ? { matchJson: match } : {}),
        ...(action !== undefined ? { actionJson: action } : {}),
      })
      .where(and(eq(policyRules.tenantId, auth.sess.tenantId), eq(policyRules.id, idParsed.data)))
      .returning();
    if (!updated) return c.json({ error: 'Policy rule not found.' }, 404);
    return c.json({ rule: updated });
  });

  app.patch('/v1/cockpit/specialists/:id', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid specialist ID' }, 400);

    const schema = z.object({
      displayName: z.string().min(1).max(100).optional(),
      email: z.string().email().optional(),
      telegramChatId: z.string().nullable().optional(),
      trustTier: TrustTierSchema.optional(),
      skills: z.array(z.string()).optional(),
      maxSpendCents: z.number().int().min(0).optional(),
      slaMinutes: z.number().int().min(5).max(1440).optional(),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [updated] = await db
      .update(specialists)
      .set(parsed.data)
      .where(and(eq(specialists.tenantId, auth.sess.tenantId), eq(specialists.id, idParsed.data)))
      .returning();
    if (!updated) return c.json({ error: 'Specialist not found.' }, 404);
    return c.json({ specialist: updated });
  });

  app.patch('/v1/cockpit/vault-items/:id', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid vault item ID' }, 400);

    const schema = z.object({
      label: z.string().min(1).max(120).optional(),
      domain: z.string().min(1).max(255).optional(),
      folder: z.string().max(100).optional(),
      username: z.string().min(1).optional(),
      password: z.string().min(1).optional(),
      totpSeed: z.string().nullable().optional(),
      allowHqAutologin: z.boolean().optional(),
      humanOnly: z.boolean().optional(),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, auth.sess.tenantId)).limit(1);
    if (!tenant) return c.json({ error: 'Tenant not found.' }, 404);

    const { username, password, totpSeed, domain, ...rest } = parsed.data;
    const [updated] = await db
      .update(builtInVaultItems)
      .set({
        ...rest,
        ...(domain !== undefined ? { domain: normalizeDomain(domain) || domain.trim().toLowerCase() } : {}),
        ...(username !== undefined
          ? { usernameEnc: encryptTenantSecret(username, tenant.encryptedDek, masterKekHex) }
          : {}),
        ...(password !== undefined
          ? { passwordEnc: encryptTenantSecret(password, tenant.encryptedDek, masterKekHex) }
          : {}),
        ...(totpSeed !== undefined
          ? {
              totpSeedEnc: totpSeed
                ? encryptTenantSecret(totpSeed, tenant.encryptedDek, masterKekHex)
                : null,
            }
          : {}),
      })
      .where(
        and(
          eq(builtInVaultItems.tenantId, auth.sess.tenantId),
          eq(builtInVaultItems.id, idParsed.data),
        ),
      )
      .returning({
        id: builtInVaultItems.id,
        label: builtInVaultItems.label,
        domain: builtInVaultItems.domain,
        folder: builtInVaultItems.folder,
        allowHqAutologin: builtInVaultItems.allowHqAutologin,
        humanOnly: builtInVaultItems.humanOnly,
      });
    if (!updated) return c.json({ error: 'Vault item not found.' }, 404);
    return c.json({ item: updated });
  });

  app.patch('/v1/cockpit/api-keys/:id', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const idParsed = UuidSchema.safeParse(c.req.param('id'));
    if (!idParsed.success) return c.json({ error: 'Invalid API key ID' }, 400);

    const schema = z.object({
      label: z.string().min(1).max(100).optional(),
      webhookUrl: z.string().url().nullable().optional(),
      webhookSecret: z.string().min(16).optional(),
      maxSpendCents: z.number().int().min(0).nullable().optional(),
      maxRequestsPerHour: z.number().int().min(1).max(10000).nullable().optional(),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    if (parsed.data.webhookUrl) {
      try {
        assertSafeOutboundUrl(parsed.data.webhookUrl, {
          allowPrivateTargets: allowPrivateOutbound,
          label: 'API key webhookUrl',
        });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Invalid webhookUrl' }, 400);
      }
    }

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, auth.sess.tenantId)).limit(1);
    if (!tenant) return c.json({ error: 'Tenant not found.' }, 404);

    const { webhookSecret, ...rest } = parsed.data;
    const [updated] = await db
      .update(agentApiKeys)
      .set({
        ...rest,
        ...(webhookSecret !== undefined
          ? { webhookSecretEnc: encryptTenantSecret(webhookSecret, tenant.encryptedDek, masterKekHex) }
          : {}),
      })
      .where(
        and(
          eq(agentApiKeys.tenantId, auth.sess.tenantId),
          eq(agentApiKeys.id, idParsed.data),
          isNull(agentApiKeys.revokedAt),
        ),
      )
      .returning({
        id: agentApiKeys.id,
        label: agentApiKeys.label,
        keyPrefix: agentApiKeys.keyPrefix,
        webhookUrl: agentApiKeys.webhookUrl,
        maxSpendCents: agentApiKeys.maxSpendCents,
        maxRequestsPerHour: agentApiKeys.maxRequestsPerHour,
      });
    if (!updated) return c.json({ error: 'Active API key not found.' }, 404);
    return c.json({ apiKey: updated });
  });

  // Slack Interactive Block Kit Callback Webhook (HMAC-SHA256 verified via X-Slack-Signature)
  app.post('/v1/webhooks/slack/:tenantSlug', async (c) => {
    const slug = c.req.param('tenantSlug');
    const [tenant] = await db.select().from(tenants).where(eq(tenants.slug, slug)).limit(1);
    if (!tenant) return c.json({ error: 'Not found' }, 404);

    const [slackRow] = await db
      .select()
      .from(channelConfigs)
      .where(and(eq(channelConfigs.tenantId, tenant.id), eq(channelConfigs.kind, 'slack')))
      .limit(1);
    if (!slackRow) return c.json({ error: 'Slack channel not configured' }, 404);

    const slackCfg = JSON.parse(
      decryptTenantSecret(slackRow.configEnc, tenant.encryptedDek, masterKekHex),
    ) as SlackConfig;

    const rawBody = await c.req.text();
    const tsHeader = c.req.header('x-slack-request-timestamp') ?? '';
    const sigHeader = c.req.header('x-slack-signature') ?? '';
    if (
      !slackCfg.signingSecret ||
      !verifySlackSignature({
        signingSecret: slackCfg.signingSecret,
        timestampHeader: tsHeader,
        signatureHeader: sigHeader,
        rawBody,
        nowMs: now().getTime(),
      })
    ) {
      return c.json({ error: 'Invalid Slack signature.' }, 401);
    }

    type SlackInteractionPayload = {
      user?: { id?: string; username?: string };
      actions?: { action_id?: string; value?: string }[];
    };
    let payloadObj: SlackInteractionPayload | null = null;
    try {
      const params = new URLSearchParams(rawBody);
      const rawPayload = params.get('payload');
      payloadObj = rawPayload
        ? (JSON.parse(rawPayload) as SlackInteractionPayload)
        : (JSON.parse(rawBody) as SlackInteractionPayload);
    } catch {
      return c.json({ error: 'Malformed Slack interaction payload.' }, 400);
    }

    const action = payloadObj?.actions?.[0];
    const escalationId = action?.value ?? '';
    const actionId = action?.action_id ?? '';
    const slackActor = `slack:${payloadObj?.user?.username || payloadObj?.user?.id || 'operator'}`;

    const directiveMap: Record<
      string,
      { directiveType: 'approved' | 'handled_externally_resume' | 'terminate_task'; msg: string }
    > = {
      ta_approve: {
        directiveType: 'approved',
        msg: `${tenant.ownerDisplayName} approved via Slack.`,
      },
      ta_handled: {
        directiveType: 'handled_externally_resume',
        msg: `${tenant.ownerDisplayName} handled this step externally via Slack. Continue remaining work.`,
      },
      ta_terminate: {
        directiveType: 'terminate_task',
        msg: `${tenant.ownerDisplayName} instructed you to stop this task via Slack.`,
      },
    };
    const chosen = directiveMap[actionId];
    if (!chosen || !UuidSchema.safeParse(escalationId).success) {
      return c.json({ ok: true, ignored: true });
    }

    try {
      const resolved = await engine.resolveByOwner(tenant.id, escalationId, slackActor, {
        directiveType: chosen.directiveType,
        message: chosen.msg,
      });
      noVncProxy.revokeSessions(resolved.revokedSessionIds, 'resolved_via_slack');
      coordinator.notifyResolved(resolved.escalation, tenant.ownerDisplayName);
      return c.json({
        replace_original: true,
        text: `[RESOLVED: ${chosen.directiveType}] ${resolved.escalation.summary}`,
      });
    } catch {
      return c.json({
        response_type: 'ephemeral',
        text: 'This escalation has already been resolved.',
      });
    }
  });

  app.delete('/v1/cockpit/sops/:id', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    await db
      .delete(standingSops)
      .where(and(eq(standingSops.tenantId, auth.sess.tenantId), eq(standingSops.id, c.req.param('id'))));
    return c.json({ ok: true });
  });

  app.delete('/v1/cockpit/rules/:id', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    await db
      .delete(policyRules)
      .where(and(eq(policyRules.tenantId, auth.sess.tenantId), eq(policyRules.id, c.req.param('id'))));
    return c.json({ ok: true });
  });

  app.delete('/v1/cockpit/specialists/:id', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    await db
      .update(specialists)
      .set({ active: false })
      .where(and(eq(specialists.tenantId, auth.sess.tenantId), eq(specialists.id, c.req.param('id'))));
    return c.json({ ok: true });
  });

  app.delete('/v1/cockpit/channels/:id', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    await db
      .delete(channelConfigs)
      .where(
        and(eq(channelConfigs.tenantId, auth.sess.tenantId), eq(channelConfigs.id, c.req.param('id'))),
      );
    return c.json({ ok: true });
  });

  app.delete('/v1/cockpit/vault-items/:id', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    await db
      .delete(builtInVaultItems)
      .where(
        and(
          eq(builtInVaultItems.tenantId, auth.sess.tenantId),
          eq(builtInVaultItems.id, c.req.param('id')),
        ),
      );
    return c.json({ ok: true });
  });

  app.delete('/v1/cockpit/api-keys/:id', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    await db
      .update(agentApiKeys)
      .set({ revokedAt: now() })
      .where(and(eq(agentApiKeys.tenantId, auth.sess.tenantId), eq(agentApiKeys.id, c.req.param('id'))));
    return c.json({ ok: true });
  });

  app.post('/v1/cockpit/channels/telegram-set-webhook', async (c) => {
    const auth = await authenticateCockpit(c, { requireOwner: true });
    if (!auth.ok) return auth.response;
    const sess = auth.sess;

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, sess.tenantId)).limit(1);
    const [tgRow] = await db
      .select()
      .from(channelConfigs)
      .where(and(eq(channelConfigs.tenantId, sess.tenantId), eq(channelConfigs.kind, 'telegram')))
      .limit(1);
    if (!tenant || !tgRow) return c.json({ error: 'No Telegram channel configured.' }, 404);

    const tgCfg = JSON.parse(
      decryptTenantSecret(tgRow.configEnc, tenant.encryptedDek, masterKekHex),
    ) as TelegramConfig;

    // Ensure a strong Telegram secret_token exists and is persisted
    let webhookSecret = tgCfg.webhookSecret;
    if (!webhookSecret || webhookSecret.length < 16) {
      webhookSecret = generateToken(24);
      const updatedEnc = encryptTenantSecret(
        JSON.stringify({ ...tgCfg, webhookSecret }),
        tenant.encryptedDek,
        masterKekHex,
      );
      await db
        .update(channelConfigs)
        .set({ configEnc: updatedEnc })
        .where(eq(channelConfigs.id, tgRow.id));
    }

    const webhookUrl = `${publicApiUrl}/v1/webhooks/telegram/${tenant.slug}`;
    try {
      const res = await fetch(`https://api.telegram.org/bot${tgCfg.botToken}/setWebhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: webhookUrl, secret_token: webhookSecret }),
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
    ) as TelegramConfig;

    // Fail-closed: authenticate every Telegram webhook delivery with X-Telegram-Bot-Api-Secret-Token
    const suppliedSecret = c.req.header('x-telegram-bot-api-secret-token') ?? '';
    if (!tgCfg.webhookSecret || !timingSafeEqualStr(tgCfg.webhookSecret, suppliedSecret)) {
      return c.json({ ok: false, error: 'Invalid Telegram webhook secret token.' }, 401);
    }

    const update = (await c.req.json().catch(() => ({}))) as {
      message?: {
        message_id?: string | number;
        chat?: { id?: string | number };
        text?: string;
        reply_to_message?: { message_id?: string | number };
      };
      callback_query?: {
        id?: string;
        from?: { id?: string | number };
        message?: { message_id?: string | number; chat?: { id?: string | number }; text?: string };
        data?: string;
      };
    };

    const chatId = String(
      update.message?.chat?.id ?? update.callback_query?.message?.chat?.id ?? '',
    );
    if (!chatId || chatId !== String(tgCfg.chatId)) {
      return c.json({ ok: true, ignored: true });
    }

    const text = update.message?.text?.trim() ?? '';

    // `/status` & `/help` operational commands directly from Telegram
    if (text === '/status' || text === '/help') {
      if (text === '/help') {
        await channels.sendTelegramText?.(
          tgCfg,
          [
            `<b>True Autonomy Commands</b>`,
            `• <code>/status</code> - Live queue & session counts`,
            `• <code>/kill [reason]</code> - Emergency stop all operations`,
            `• Reply directly to any alert card to send custom instructions to the waiting agent.`,
          ].join('\n'),
        );
        return c.json({ ok: true, action: 'help' });
      }
      const openRows = await db
        .select({ status: escalations.status })
        .from(escalations)
        .where(
          and(
            eq(escalations.tenantId, tenant.id),
            inArray(escalations.status, [
              'open',
              'triaging',
              'hq_acting',
              'awaiting_specialist',
              'awaiting_owner',
              'awaiting_handback_review',
            ]),
          ),
        );
      const awaitingOwner = openRows.filter((r) => r.status === 'awaiting_owner').length;
      const activeSessions = noVncProxy.activeSessionCount(tenant.id);
      await channels.sendTelegramText?.(
        tgCfg,
        [
          `<b>Workspace Status: ${escapeTgHtml(tenant.name)}</b>`,
          `Kill Switch: <b>${tenant.killSwitchActive ? 'ARMED' : 'Normal'}</b>`,
          `Open escalations: <b>${openRows.length}</b> (awaiting Owner: <b>${awaitingOwner}</b>)`,
          `Active remote sessions: <b>${activeSessions}</b>`,
        ].join('\n'),
      );
      return c.json({
        ok: true,
        action: 'status',
        openEscalations: openRows.length,
        awaitingOwner,
        activeRemoteSessions: activeSessions,
      });
    }

    // Emergency `/kill` command directly from Owner's Telegram!
    if (text === '/kill' || text.startsWith('/kill ')) {
      const reason = text.slice(5).trim() || 'Telegram /kill command';
      const killed = await engine.armKillSwitch(tenant.id, `telegram:${chatId}`, reason);
      noVncProxy.revokeAllForTenant(tenant.id, 'telegram_kill_switch');
      coordinator.revokeHqTokensForTenant(tenant.id);
      for (const escId of killed.haltedEscalationIds) {
        const [esc] = await db.select().from(escalations).where(eq(escalations.id, escId)).limit(1);
        if (esc) coordinator.notifyResolved(esc, tenant.ownerDisplayName);
      }
      coordinator.emitTenantEvent(tenant.id, 'kill_switch.changed', { active: true });
      await channels.sendTelegramText?.(
        tgCfg,
        `<b>KILL SWITCH ARMED</b>\nHalted escalations: ${killed.haltedEscalationIds.length}\nRevoked remote sessions: ${killed.revokedSessionIds.length}`,
      );
      return c.json({ ok: true, action: 'kill_switch_armed', ...killed });
    }

    // Direct free-text reply to an escalation Telegram card -> issues `resume_with_instructions`
    const replyToId = update.message?.reply_to_message?.message_id;
    if (replyToId !== undefined && text.length > 0 && !text.startsWith('/')) {
      const [link] = await db
        .select()
        .from(telegramMessageLinks)
        .where(
          and(
            eq(telegramMessageLinks.tenantId, tenant.id),
            eq(telegramMessageLinks.chatId, chatId),
            eq(telegramMessageLinks.messageId, String(replyToId)),
          ),
        )
        .limit(1);
      if (link) {
        try {
          const resolved = await engine.resolveByOwner(
            tenant.id,
            link.escalationId,
            `telegram:${chatId}`,
            {
              directiveType: 'resume_with_instructions',
              message: text.slice(0, 4000),
            },
          );
          noVncProxy.revokeSessions(resolved.revokedSessionIds, 'resolved_via_telegram_reply');
          coordinator.notifyResolved(resolved.escalation, tenant.ownerDisplayName);
          await channels.sendTelegramText?.(
            tgCfg,
            `<b>Sent to agent:</b> ${escapeTgHtml(resolved.escalation.summary.slice(0, 80))}`,
          );
          return c.json({ ok: true, action: 'reply_resolved', escalationId: link.escalationId });
        } catch {
          return c.json({ ok: true, alreadyResolved: true, escalationId: link.escalationId });
        }
      }
    }

    // Inline callback buttons (`ta:approve:<id>`, `ta:handled:<id>`, `ta:terminate:<id>`)
    const cbData = update.callback_query?.data ?? '';
    const cbId = update.callback_query?.id;
    const cbMsgId = update.callback_query?.message?.message_id;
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
      try {
        const resolved = await engine.resolveByOwner(tenant.id, escalationId, `telegram:${chatId}`, {
          directiveType: chosen.directiveType,
          message: chosen.msg,
        });
        noVncProxy.revokeSessions(resolved.revokedSessionIds, 'resolved_via_telegram');
        coordinator.notifyResolved(resolved.escalation, tenant.ownerDisplayName);
        if (cbId) {
          await channels.answerTelegramCallback?.(tgCfg.botToken, cbId, `Issued: ${chosen.directiveType}`);
        }
        if (cbMsgId !== undefined) {
          await channels.editTelegramMessage?.(
            tgCfg.botToken,
            chatId,
            String(cbMsgId),
            `<b>[RESOLVED: ${chosen.directiveType}]</b>\n${escapeTgHtml(resolved.escalation.summary)}`,
          );
        }
        return c.json({ ok: true, action, escalationId });
      } catch {
        if (cbId) {
          await channels.answerTelegramCallback?.(tgCfg.botToken, cbId, 'Already resolved.');
        }
        return c.json({ ok: true, alreadyResolved: true, escalationId });
      }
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
