import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { appendAuditEntry } from '../audit/audit-ledger.js';
import {
  ContactOwnerInputSchema,
  type ContactOwnerInput,
  type DirectiveType,
  type EscalationStatus,
  type OffHoursConfig,
  type OwnerReplyOutput,
  type PolicyEnvelope,
  type ResolutionTier,
  type RollingSpendSnapshot,
  type TenantPolicySettings,
  type TrustTier,
} from '../contracts.js';
import {
  encryptTenantSecret,
  generateApiKey,
  generateToken,
  generateWrappedTenantDek,
  scrubSecrets,
  sha256Hex,
} from '../crypto.js';
import type { TrueAutonomyDb } from '../db/client.js';
import {
  agentApiKeys,
  escalations,
  policyRules,
  remoteSessions,
  specialists,
  spendLedgerEntries,
  tenantPolicySettings,
  tenants,
  vaultConfigs,
} from '../db/schema.js';
import {
  checkMonotonicConfinement,
  evaluateHandback,
  evaluatePolicyGate,
} from '../policy/policy-gate.js';

const NON_TERMINAL_STATUSES: EscalationStatus[] = [
  'open',
  'triaging',
  'hq_acting',
  'awaiting_specialist',
  'awaiting_owner',
  'awaiting_handback_review',
];

export interface EscalationEngineConfig {
  masterKekHex: string;
  now?: () => Date;
  defaultAllowedRfbHosts?: string[];
}

export type EscalationRow = typeof escalations.$inferSelect;
export type RemoteSessionRow = typeof remoteSessions.$inferSelect;
export type TenantRow = typeof tenants.$inferSelect;
export type SpecialistRow = typeof specialists.$inferSelect;

export interface SubmitRequestResult {
  deduplicated: boolean;
  escalation: EscalationRow;
  remoteSession: RemoteSessionRow | null;
  portalToken: string | null;
  reply: OwnerReplyOutput;
}

export interface HqDecisionInput {
  action: 'resolve' | 'escalate_to_specialist' | 'escalate_to_owner' | 'uphold_refusal';
  directiveType?: DirectiveType;
  chosenOption?: string;
  message: string;
  data?: Record<string, unknown>;
  committedSpendCents?: number;
}

/**
 * Pure projection from internal Escalation state onto the Opaque Owner Facade.
 * Never reveals internal tiers, policies, SOPs, or specialist identities.
 */
export function projectToOwnerFacade(
  row: EscalationRow,
  ownerDisplayName: string,
): OwnerReplyOutput {
  const status = row.status as EscalationStatus;

  if (status === 'expired') {
    return {
      request_id: row.id,
      owner_name: ownerDisplayName,
      status: 'expired',
    };
  }

  if (status === 'cancelled') {
    return {
      request_id: row.id,
      owner_name: ownerDisplayName,
      status: 'cancelled',
    };
  }

  if (
    status === 'resolved_for_agent' ||
    status === 'upheld_refusal' ||
    status === 'halted_by_kill_switch'
  ) {
    return {
      request_id: row.id,
      owner_name: ownerDisplayName,
      status: 'directive_ready',
      directive: {
        type: (row.directiveType as DirectiveType) ?? 'terminate_task',
        chosen_option: row.directiveChosenOption ?? undefined,
        message: row.directiveMessage ?? `${ownerDisplayName} stopped this task.`,
        data: row.directiveData ?? undefined,
        issued_at: (row.resolvedAt ?? row.updatedAt).toISOString(),
      },
    };
  }

  return {
    request_id: row.id,
    owner_name: ownerDisplayName,
    status: 'waiting_for_owner',
    poll_after_seconds: status === 'hq_acting' ? 3 : 10,
  };
}

/**
 * Deep module owning the durable multi-tenant Escalation state machine,
 * Policy Gate integration, spend-ledger accounting, Kill Switch, and Audit Log.
 */
export class EscalationEngine {
  private readonly now: () => Date;
  private readonly tenantLocks = new Map<string, Promise<void>>();

  constructor(
    private readonly db: TrueAutonomyDb,
    private readonly config: EscalationEngineConfig,
  ) {
    this.now = config.now ?? (() => new Date());
  }

  private async withTenantLock<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tenantLocks.get(tenantId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.catch(() => {}).then(() => current);
    this.tenantLocks.set(tenantId, chained);

    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (this.tenantLocks.get(tenantId) === chained) {
        this.tenantLocks.delete(tenantId);
      }
    }
  }

  async createTenant(input: {
    slug: string;
    name: string;
    ownerDisplayName?: string;
    planTier?: string;
    offHours?: OffHoursConfig;
    policyOverrides?: Partial<{
      hqEnabled: boolean;
      hqCanActOnScreen: boolean;
      hqCanBlindFillVault: boolean;
      hqSingleSpendCapCents: number;
      hqDailySpendCapCents: number;
      vaSingleSpendCapCents: number;
      vaDailySpendCapCents: number;
      allowUnmanagedLinksForVa: boolean;
      defaultTtlSeconds: number;
      allowedRfbHosts: string[];
    }>;
  }): Promise<TenantRow> {
    const encryptedDek = generateWrappedTenantDek(this.config.masterKekHex);
    const planTier = input.planTier ?? 'self_hosted';
    const [tenant] = await this.db
      .insert(tenants)
      .values({
        slug: input.slug,
        name: input.name,
        ownerDisplayName: input.ownerDisplayName?.trim() || 'Owner',
        planTier,
        offHoursConfig: input.offHours ?? {
          enabled: false,
          timezone: 'UTC',
          windows: [],
          strictSleep: false,
        },
        encryptedDek,
      })
      .returning();

    const defaultRfbHosts =
      input.policyOverrides?.allowedRfbHosts ??
      this.config.defaultAllowedRfbHosts ??
      (planTier === 'self_hosted' ? ['127.0.0.1', '::1', '100.64.0.0/10'] : []);

    await this.db.insert(tenantPolicySettings).values({
      tenantId: tenant!.id,
      ...input.policyOverrides,
      allowedRfbHosts: defaultRfbHosts,
    });

    await this.db.insert(vaultConfigs).values({
      tenantId: tenant!.id,
    });

    return tenant!;
  }

  async createAgentApiKey(
    tenantId: string,
    label: string,
    webhook?: { url: string; secret: string },
  ): Promise<{ id: string; plaintextKey: string; keyPrefix: string }> {
    const tenant = await this.requireTenant(tenantId);
    const generated = generateApiKey();
    const webhookSecretEnc = webhook?.secret
      ? encryptTenantSecret(webhook.secret, tenant.encryptedDek, this.config.masterKekHex)
      : null;

    const [row] = await this.db
      .insert(agentApiKeys)
      .values({
        tenantId,
        label,
        keyPrefix: generated.keyPrefix,
        keyHashSha256: generated.keyHashSha256,
        webhookUrl: webhook?.url ?? null,
        webhookSecretEnc,
      })
      .returning();

    return {
      id: row!.id,
      plaintextKey: generated.plaintextKey,
      keyPrefix: row!.keyPrefix,
    };
  }

  async authenticateApiKey(
    plaintextKey: string,
  ): Promise<{ tenant: TenantRow; apiKeyId: string; webhookUrl: string | null } | null> {
    if (!plaintextKey.startsWith('ta_live_')) return null;
    const hash = sha256Hex(plaintextKey);
    const found = await this.db
      .select()
      .from(agentApiKeys)
      .where(eq(agentApiKeys.keyHashSha256, hash))
      .limit(1);

    const key = found[0];
    if (!key || key.revokedAt) return null;

    const tenant = await this.requireTenant(key.tenantId);
    await this.db
      .update(agentApiKeys)
      .set({ lastUsedAt: this.now() })
      .where(eq(agentApiKeys.id, key.id));

    return { tenant, apiKeyId: key.id, webhookUrl: key.webhookUrl };
  }

  async createSpecialist(
    tenantId: string,
    input: {
      displayName: string;
      email: string;
      telegramChatId?: string;
      trustTier: TrustTier;
      skills: string[];
      maxSpendCents?: number;
      slaMinutes?: number;
    },
  ): Promise<SpecialistRow> {
    const [row] = await this.db
      .insert(specialists)
      .values({
        tenantId,
        displayName: input.displayName,
        email: input.email,
        telegramChatId: input.telegramChatId ?? null,
        trustTier: input.trustTier,
        skills: input.skills,
        maxSpendCents: input.maxSpendCents ?? 5000,
        slaMinutes: input.slaMinutes ?? 30,
      })
      .returning();
    return row!;
  }

  async loadTenantPolicy(tenantId: string): Promise<{
    tenant: TenantRow;
    settings: TenantPolicySettings;
    spend: RollingSpendSnapshot;
  }> {
    const tenant = await this.requireTenant(tenantId);
    const [policyRow] = await this.db
      .select()
      .from(tenantPolicySettings)
      .where(eq(tenantPolicySettings.tenantId, tenantId))
      .limit(1);

    const [vaultRow] = await this.db
      .select()
      .from(vaultConfigs)
      .where(eq(vaultConfigs.tenantId, tenantId))
      .limit(1);

    const ruleRows = await this.db
      .select()
      .from(policyRules)
      .where(eq(policyRules.tenantId, tenantId));

    const since = new Date(this.now().getTime() - 24 * 60 * 60 * 1000);
    const ledgerRows = await this.db
      .select({
        tier: spendLedgerEntries.tier,
        total: sql<number>`COALESCE(SUM(${spendLedgerEntries.amountCents}), 0)::int`,
      })
      .from(spendLedgerEntries)
      .where(
        and(
          eq(spendLedgerEntries.tenantId, tenantId),
          inArray(spendLedgerEntries.status, ['reserved', 'committed']),
          gte(spendLedgerEntries.createdAt, since),
        ),
      )
      .groupBy(spendLedgerEntries.tier);

    let hqDailySpentCents = 0;
    let vaDailySpentCents = 0;
    for (const r of ledgerRows) {
      if (r.tier === 'hq_agent') hqDailySpentCents += Number(r.total);
      if (r.tier === 'specialist') vaDailySpentCents += Number(r.total);
    }

    const settings: TenantPolicySettings = {
      killSwitchActive: tenant.killSwitchActive,
      teamProfile: (policyRow?.teamProfile as TenantPolicySettings['teamProfile']) ?? 'solo_builder',
      autonomyPreset:
        (policyRow?.autonomyPreset as TenantPolicySettings['autonomyPreset']) ?? 'guided',
      hqEnabled: policyRow?.hqEnabled ?? true,
      hqCanActOnScreen: policyRow?.hqCanActOnScreen ?? false,
      hqCanBlindFillVault: policyRow?.hqCanBlindFillVault ?? false,
      hqScreenSimpleHumanTasks: policyRow?.hqScreenSimpleHumanTasks ?? false,
      hqSingleSpendCapCents: policyRow?.hqSingleSpendCapCents ?? 0,
      hqDailySpendCapCents: policyRow?.hqDailySpendCapCents ?? 0,
      vaSingleSpendCapCents: policyRow?.vaSingleSpendCapCents ?? 5000,
      vaDailySpendCapCents: policyRow?.vaDailySpendCapCents ?? 20000,
      allowUnmanagedLinksForVa: policyRow?.allowUnmanagedLinksForVa ?? false,
      defaultTtlSeconds: policyRow?.defaultTtlSeconds ?? 3600,
      offHours: tenant.offHoursConfig,
      vaultAccessMode: (vaultRow?.accessMode as 'allowlist' | 'all_except_excluded') ?? 'all_except_excluded',
      vaultAllowedDomains: vaultRow?.allowedDomains ?? [],
      vaultExcludedDomains: vaultRow?.excludedDomains ?? [],
      vaultHumanOnlyDomains: vaultRow?.humanOnlyDomains ?? ['accounts.google.com'],
      rules: ruleRows.map((r) => ({
        id: r.id,
        name: r.name,
        priority: r.priority,
        enabled: r.enabled,
        match: r.matchJson,
        action: r.actionJson,
      })),
    };

    return {
      tenant,
      settings,
      spend: { hqDailySpentCents, vaDailySpentCents },
    };
  }

  /**
   * Entry point for external Worker Agents calling `contact_owner`.
   * Idempotent, Policy-Gate-checked, audit-logged, and projected to the opaque Owner Facade.
   */
  async submitOwnerRequest(
    tenantId: string,
    apiKeyId: string,
    rawInput: ContactOwnerInput,
  ): Promise<SubmitRequestResult> {
    const input = ContactOwnerInputSchema.parse(rawInput);

    return this.withTenantLock(tenantId, async () => {
      const { tenant, settings, spend } = await this.loadTenantPolicy(tenantId);

      // 1. Idempotency check
      const existingRows = await this.db
        .select()
        .from(escalations)
        .where(
          and(
            eq(escalations.tenantId, tenantId),
            eq(escalations.idempotencyKey, input.idempotency_key),
          ),
        )
        .limit(1);

      if (existingRows[0]) {
        const existingSession = await this.db
          .select()
          .from(remoteSessions)
          .where(eq(remoteSessions.escalationId, existingRows[0].id))
          .limit(1);

        return {
          deduplicated: true,
          escalation: existingRows[0],
          remoteSession: existingSession[0] ?? null,
          portalToken: null,
          reply: projectToOwnerFacade(existingRows[0], tenant.ownerDisplayName),
        };
      }

      // 2. Deterministic Policy Gate evaluation
      const now = this.now();
      const envelope = evaluatePolicyGate(input, settings, spend, now);
      const expiresAt = new Date(now.getTime() + envelope.ttlSeconds * 1000);

      let initialStatus: EscalationStatus;
      let assignedTier: ResolutionTier = envelope.startingTier ?? 'owner';
      let directiveType: DirectiveType | null = null;
      let directiveMessage: string | null = null;
      let resolvedAt: Date | null = null;

      if (envelope.killSwitchHalted) {
        initialStatus = 'halted_by_kill_switch';
        assignedTier = 'owner';
        directiveType = 'terminate_task';
        directiveMessage = `${tenant.ownerDisplayName} has paused all autonomous operations. Stop immediately.`;
        resolvedAt = now;
      } else if (envelope.hardDenied) {
        initialStatus = 'upheld_refusal';
        assignedTier = 'owner';
        directiveType = 'refusal_upheld';
        directiveMessage = `${tenant.ownerDisplayName} declined this request. Do not proceed.`;
        resolvedAt = now;
      } else if (assignedTier === 'hq_agent') {
        initialStatus = 'hq_acting';
      } else if (assignedTier === 'specialist') {
        initialStatus = 'awaiting_specialist';
      } else {
        initialStatus = 'awaiting_owner';
      }

      const safeContext = scrubSecrets({
        details: input.details,
        options: input.options,
        login_context: input.login_context,
      });

      let escalation: EscalationRow;
      try {
        const [created] = await this.db
          .insert(escalations)
          .values({
            tenantId,
            apiKeyId,
            idempotencyKey: input.idempotency_key,
            kind: input.kind,
            urgency: input.urgency,
            status: initialStatus,
            summary: input.summary,
            contextJson: safeContext,
            requestedSpendCents: input.spend_estimate_cents,
            irreversible: input.irreversible,
            targetDomain: input.login_context?.target_domain ?? null,
            loginProvider: input.login_context?.provider ?? null,
            refusalReason: input.refusal_reason ?? null,
            policyEnvelopeJson: envelope,
            assignedTier,
            directiveType,
            directiveMessage,
            callbackWebhookUrl: input.callback_webhook_url ?? null,
            expiresAt,
            resolvedAt,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        escalation = created!;
      } catch (err) {
        const pgCode =
          (err as { code?: string; cause?: { code?: string } })?.code ??
          (err as { cause?: { code?: string } })?.cause?.code;
        if (pgCode === '23505') {
          const [concurrent] = await this.db
            .select()
            .from(escalations)
            .where(
              and(
                eq(escalations.tenantId, tenantId),
                eq(escalations.idempotencyKey, input.idempotency_key),
              ),
            )
            .limit(1);
          if (concurrent) {
            const [concurrentSession] = await this.db
              .select()
              .from(remoteSessions)
              .where(eq(remoteSessions.escalationId, concurrent.id))
              .limit(1);
            return {
              deduplicated: true,
              escalation: concurrent,
              remoteSession: concurrentSession ?? null,
              portalToken: null,
              reply: projectToOwnerFacade(concurrent, tenant.ownerDisplayName),
            };
          }
        }
        throw err;
      }

      // 3. Reserve spend ledger budget atomically if non-terminal & > 0
      if (
        input.spend_estimate_cents > 0 &&
        !envelope.killSwitchHalted &&
        !envelope.hardDenied &&
        assignedTier !== 'owner'
      ) {
        await this.db.insert(spendLedgerEntries).values({
          tenantId,
          escalationId: escalation.id,
          tier: assignedTier,
          amountCents: input.spend_estimate_cents,
          status: 'reserved',
          createdAt: now,
        });
      }

      // 4. Attach Remote Handoff Session if provided & request is live
      let remoteSession: RemoteSessionRow | null = null;
      let portalToken: string | null = null;
      if (input.remote_session && !envelope.killSwitchHalted && !envelope.hardDenied) {
        portalToken = generateToken(32);
        const externalUrlEnc =
          input.remote_session.mode === 'external_link' && input.remote_session.external_url
            ? encryptTenantSecret(
                input.remote_session.external_url,
                tenant.encryptedDek,
                this.config.masterKekHex,
              )
            : null;

        const [sessionRow] = await this.db
          .insert(remoteSessions)
          .values({
            tenantId,
            escalationId: escalation.id,
            mode:
              input.remote_session.mode === 'novnc' ? 'managed_novnc_proxy' : 'external_link',
            label: input.remote_session.label ?? null,
            targetHost: input.remote_session.rfb_host ?? null,
            targetPort: input.remote_session.rfb_port ?? null,
            externalUrlEnc,
            portalTokenHash: sha256Hex(portalToken),
            status: 'pending',
            expiresAt,
            createdAt: now,
          })
          .returning();

        remoteSession = sessionRow ?? null;
      }

      // 5. Append hash-chained audit entry
      await appendAuditEntry(this.db, {
        tenantId,
        escalationId: escalation.id,
        eventType: input.kind === 'refusal' ? 'agent_refusal.logged' : 'escalation.created',
        actorKind: 'policy_gate',
        actorId: apiKeyId,
        payload: {
          kind: input.kind,
          urgency: input.urgency,
          status: escalation.status,
          assignedTier,
          spendCents: input.spend_estimate_cents,
          policyReasons: envelope.reasons,
        },
      });

      return {
        deduplicated: false,
        escalation,
        remoteSession,
        portalToken,
        reply: projectToOwnerFacade(escalation, tenant.ownerDisplayName),
      };
    });
  }

  async getOwnerReply(
    tenantId: string,
    apiKeyId: string,
    requestId: string,
  ): Promise<OwnerReplyOutput | null> {
    const tenant = await this.requireTenant(tenantId);
    const [row] = await this.db
      .select()
      .from(escalations)
      .where(
        and(
          eq(escalations.tenantId, tenantId),
          eq(escalations.apiKeyId, apiKeyId),
          eq(escalations.id, requestId),
        ),
      )
      .limit(1);

    if (!row) return null;
    return projectToOwnerFacade(row, tenant.ownerDisplayName);
  }

  async cancelOwnerRequest(
    tenantId: string,
    apiKeyId: string,
    requestId: string,
  ): Promise<{ reply: OwnerReplyOutput | null; revokedSessionIds: string[] }> {
    const tenant = await this.requireTenant(tenantId);
    const [row] = await this.db
      .select()
      .from(escalations)
      .where(
        and(
          eq(escalations.tenantId, tenantId),
          eq(escalations.apiKeyId, apiKeyId),
          eq(escalations.id, requestId),
        ),
      )
      .limit(1);

    if (!row) return { reply: null, revokedSessionIds: [] };
    if (!NON_TERMINAL_STATUSES.includes(row.status as EscalationStatus)) {
      return { reply: projectToOwnerFacade(row, tenant.ownerDisplayName), revokedSessionIds: [] };
    }

    const now = this.now();
    const [updated] = await this.db
      .update(escalations)
      .set({ status: 'cancelled', updatedAt: now })
      .where(and(eq(escalations.tenantId, tenantId), eq(escalations.id, row.id)))
      .returning();

    await this.releaseSpendReservations(tenantId, [row.id]);
    const revokedSessionIds = await this.revokeRemoteSessions(
      tenantId,
      [row.id],
      'cancelled_by_worker',
    );

    await appendAuditEntry(this.db, {
      tenantId,
      escalationId: row.id,
      eventType: 'escalation.cancelled',
      actorKind: 'worker',
      actorId: apiKeyId,
      payload: { revokedSessionIds },
    });

    return {
      reply: projectToOwnerFacade(updated!, tenant.ownerDisplayName),
      revokedSessionIds,
    };
  }

  /**
   * Applies Tier 1 HQ Supervisor output with strict monotonic confinement.
   * Any attempt to exceed PolicyEnvelope auto-escalates to Owner and logs a violation.
   */
  async applyHqDecision(
    tenantId: string,
    escalationId: string,
    decision: HqDecisionInput,
  ): Promise<{
    escalation: EscalationRow;
    escalatedDueToPolicyViolation: boolean;
    revokedSessionIds: string[];
    ignored?: boolean;
  }> {
    const tenant = await this.requireTenant(tenantId);
    const existing = await this.requireEscalation(tenantId, escalationId);

    // Fail-closed: never let an in-flight HQ call overwrite a Kill Switch halt, cancellation, or already-moved escalation.
    if (tenant.killSwitchActive || existing.status !== 'hq_acting') {
      return {
        escalation: existing,
        escalatedDueToPolicyViolation: false,
        revokedSessionIds: [],
        ignored: true,
      };
    }

    const envelope = existing.policyEnvelopeJson as PolicyEnvelope;
    const now = this.now();

    if (decision.action === 'escalate_to_specialist' || decision.action === 'escalate_to_owner') {
      const nextTier: ResolutionTier =
        decision.action === 'escalate_to_specialist' && envelope.allowedTiers.includes('specialist')
          ? 'specialist'
          : 'owner';
      const nextStatus: EscalationStatus =
        nextTier === 'specialist' ? 'awaiting_specialist' : 'awaiting_owner';

      const [updated] = await this.db
        .update(escalations)
        .set({ assignedTier: nextTier, status: nextStatus, updatedAt: now })
        .where(
          and(
            eq(escalations.tenantId, tenantId),
            eq(escalations.id, escalationId),
            eq(escalations.status, 'hq_acting'),
          ),
        )
        .returning();

      if (!updated) {
        const fresh = await this.requireEscalation(tenantId, escalationId);
        return { escalation: fresh, escalatedDueToPolicyViolation: false, revokedSessionIds: [], ignored: true };
      }

      if (nextTier === 'specialist') {
        await this.reassignSpendReservations(tenantId, escalationId, 'specialist');
      } else {
        await this.releaseSpendReservations(tenantId, [escalationId]);
      }

      await appendAuditEntry(this.db, {
        tenantId,
        escalationId,
        eventType: 'hq.escalated',
        actorKind: 'hq_agent',
        actorId: 'hq_supervisor',
        payload: { nextTier, reason: decision.message },
      });

      return { escalation: updated, escalatedDueToPolicyViolation: false, revokedSessionIds: [] };
    }

    const directiveType: DirectiveType =
      decision.action === 'uphold_refusal'
        ? 'refusal_upheld'
        : (decision.directiveType ?? 'approved');

    const actualSpendCents = Math.max(0, decision.committedSpendCents ?? existing.requestedSpendCents);
    const confinement = checkMonotonicConfinement(envelope, {
      tier: 'hq_agent',
      directiveType,
      committedSpendCents: actualSpendCents,
    });

    if (!confinement.permitted) {
      const [escalated] = await this.db
        .update(escalations)
        .set({
          assignedTier: 'owner',
          status: 'awaiting_owner',
          updatedAt: now,
        })
        .where(
          and(
            eq(escalations.tenantId, tenantId),
            eq(escalations.id, escalationId),
            eq(escalations.status, 'hq_acting'),
          ),
        )
        .returning();

      if (!escalated) {
        const fresh = await this.requireEscalation(tenantId, escalationId);
        return { escalation: fresh, escalatedDueToPolicyViolation: false, revokedSessionIds: [], ignored: true };
      }

      await this.releaseSpendReservations(tenantId, [escalationId]);

      await appendAuditEntry(this.db, {
        tenantId,
        escalationId,
        eventType: 'hq.policy_violation_clamped',
        actorKind: 'policy_gate',
        actorId: 'monotonic_confinement',
        payload: {
          attemptedDirective: directiveType,
          attemptedSpendCents: actualSpendCents,
          reason: confinement.reason,
        },
      });

      return {
        escalation: escalated,
        escalatedDueToPolicyViolation: true,
        revokedSessionIds: [],
      };
    }

    const finalStatus: EscalationStatus =
      directiveType === 'refusal_upheld' ? 'upheld_refusal' : 'resolved_for_agent';

    const [resolved] = await this.db
      .update(escalations)
      .set({
        status: finalStatus,
        resolvedByTier: 'hq_agent',
        resolvedByActorId: 'hq_supervisor',
        directiveType,
        directiveChosenOption: decision.chosenOption ?? null,
        directiveMessage: decision.message,
        directiveData: decision.data ? scrubSecrets(decision.data) : null,
        resolvedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(escalations.tenantId, tenantId),
          eq(escalations.id, escalationId),
          eq(escalations.status, 'hq_acting'),
        ),
      )
      .returning();

    if (!resolved) {
      const fresh = await this.requireEscalation(tenantId, escalationId);
      return { escalation: fresh, escalatedDueToPolicyViolation: false, revokedSessionIds: [], ignored: true };
    }

    if (directiveType === 'terminate_task' || directiveType === 'refusal_upheld') {
      await this.releaseSpendReservations(tenantId, [escalationId]);
    } else {
      await this.commitSpend(tenantId, escalationId, 'hq_agent', actualSpendCents);
    }

    const revokedSessionIds = await this.revokeRemoteSessions(
      tenantId,
      [escalationId],
      'hq_resolved',
    );

    await appendAuditEntry(this.db, {
      tenantId,
      escalationId,
      eventType: 'directive.issued',
      actorKind: 'hq_agent',
      actorId: 'hq_supervisor',
      payload: { directiveType, status: finalStatus, revokedSessionIds },
    });

    return { escalation: resolved, escalatedDueToPolicyViolation: false, revokedSessionIds };
  }

  async assignSpecialist(
    tenantId: string,
    escalationId: string,
    specialistId: string,
  ): Promise<EscalationRow> {
    const tenant = await this.requireTenant(tenantId);
    if (tenant.killSwitchActive) {
      throw new Error('Kill Switch is active; cannot assign specialist.');
    }
    const existing = await this.requireEscalation(tenantId, escalationId);
    if (!NON_TERMINAL_STATUSES.includes(existing.status as EscalationStatus)) {
      throw new Error(`Escalation is already terminal (${existing.status}); cannot assign specialist.`);
    }

    const [spec] = await this.db
      .select()
      .from(specialists)
      .where(and(eq(specialists.tenantId, tenantId), eq(specialists.id, specialistId)))
      .limit(1);
    if (!spec || !spec.active) {
      throw new Error('Specialist is not active in tenant.');
    }

    const now = this.now();
    const [updated] = await this.db
      .update(escalations)
      .set({
        assignedTier: 'specialist',
        assignedSpecialistId: specialistId,
        status: 'awaiting_specialist',
        updatedAt: now,
      })
      .where(
        and(
          eq(escalations.tenantId, tenantId),
          eq(escalations.id, escalationId),
          inArray(escalations.status, NON_TERMINAL_STATUSES),
        ),
      )
      .returning();

    if (!updated) {
      throw new Error('Escalation status changed concurrently; cannot assign specialist.');
    }

    await this.reassignSpendReservations(tenantId, escalationId, 'specialist');

    await appendAuditEntry(this.db, {
      tenantId,
      escalationId,
      eventType: 'specialist.assigned',
      actorKind: 'system',
      actorId: 'triage',
      payload: { specialistId },
    });

    return updated;
  }

  async escalateToOwnerFallback(
    tenantId: string,
    escalationId: string,
    reason: string,
  ): Promise<EscalationRow> {
    const existing = await this.requireEscalation(tenantId, escalationId);
    if (!NON_TERMINAL_STATUSES.includes(existing.status as EscalationStatus)) {
      return existing;
    }

    const now = this.now();
    const [updated] = await this.db
      .update(escalations)
      .set({
        assignedTier: 'owner',
        assignedSpecialistId: null,
        status: 'awaiting_owner',
        updatedAt: now,
      })
      .where(
        and(
          eq(escalations.tenantId, tenantId),
          eq(escalations.id, escalationId),
          inArray(escalations.status, NON_TERMINAL_STATUSES),
        ),
      )
      .returning();

    if (!updated) {
      return this.requireEscalation(tenantId, escalationId);
    }

    await this.releaseSpendReservations(tenantId, [escalationId]);

    await appendAuditEntry(this.db, {
      tenantId,
      escalationId,
      eventType: 'triage.owner_fallback',
      actorKind: 'system',
      actorId: 'triage',
      payload: { reason },
    });

    return updated;
  }

  async submitSpecialistHandback(
    tenantId: string,
    escalationId: string,
    specialistId: string,
    handback: {
      directiveType: DirectiveType;
      message: string;
      chosenOption?: string;
      data?: Record<string, unknown>;
      reportedSpendCents?: number;
    },
  ): Promise<{ escalation: EscalationRow; revokedSessionIds: string[] }> {
    const tenant = await this.requireTenant(tenantId);
    if (tenant.killSwitchActive) {
      throw new Error('Kill Switch is active; specialist handback rejected.');
    }

    const existing = await this.requireEscalation(tenantId, escalationId);
    if (existing.status !== 'awaiting_specialist') {
      throw new Error(`Escalation is not awaiting specialist handback (status: ${existing.status}).`);
    }
    if (existing.assignedSpecialistId !== specialistId) {
      throw new Error('Specialist is not assigned to this escalation.');
    }

    const [spec] = await this.db
      .select()
      .from(specialists)
      .where(and(eq(specialists.tenantId, tenantId), eq(specialists.id, specialistId)))
      .limit(1);

    if (!spec || !spec.active) {
      throw new Error('Specialist not found or inactive in tenant.');
    }

    const now = this.now();
    // Always sever remote session immediately on Handback!
    const revokedSessionIds = await this.revokeRemoteSessions(
      tenantId,
      [escalationId],
      'specialist_handback',
      'handed_back',
    );

    const actualSpendCents = Math.max(0, handback.reportedSpendCents ?? existing.requestedSpendCents);
    let decision = evaluateHandback(
      existing.policyEnvelopeJson as PolicyEnvelope,
      spec.trustTier as TrustTier,
      {
        directiveType: handback.directiveType,
        reportedSpendCents: actualSpendCents,
      },
    );

    if (
      decision.action === 'release_to_worker' &&
      handback.directiveType !== 'terminate_task' &&
      handback.directiveType !== 'refusal_upheld' &&
      actualSpendCents > spec.maxSpendCents
    ) {
      decision = {
        action: 'escalate_to_owner',
        reason: `Reported spend (${actualSpendCents}c) exceeds specialist limit (${spec.maxSpendCents}c).`,
      };
    }

    if (decision.action === 'escalate_to_owner') {
      const [held] = await this.db
        .update(escalations)
        .set({
          status: 'awaiting_owner',
          assignedTier: 'owner',
          assignedSpecialistId: null,
          directiveType: handback.directiveType,
          directiveChosenOption: handback.chosenOption ?? null,
          directiveMessage: handback.message,
          directiveData: handback.data ? scrubSecrets(handback.data) : null,
          updatedAt: now,
        })
        .where(
          and(
            eq(escalations.tenantId, tenantId),
            eq(escalations.id, escalationId),
            eq(escalations.status, 'awaiting_specialist'),
          ),
        )
        .returning();

      await this.releaseSpendReservations(tenantId, [escalationId]);

      await appendAuditEntry(this.db, {
        tenantId,
        escalationId,
        eventType: 'handback.held_for_owner',
        actorKind: 'policy_gate',
        actorId: specialistId,
        payload: { reason: decision.reason, trustTier: spec.trustTier },
      });

      return { escalation: held ?? (await this.requireEscalation(tenantId, escalationId)), revokedSessionIds };
    }

    const finalStatus: EscalationStatus =
      handback.directiveType === 'refusal_upheld' ? 'upheld_refusal' : 'resolved_for_agent';

    const [resolved] = await this.db
      .update(escalations)
      .set({
        status: finalStatus,
        resolvedByTier: 'specialist',
        resolvedByActorId: specialistId,
        directiveType: handback.directiveType,
        directiveChosenOption: handback.chosenOption ?? null,
        directiveMessage: handback.message,
        directiveData: handback.data ? scrubSecrets(handback.data) : null,
        resolvedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(escalations.tenantId, tenantId),
          eq(escalations.id, escalationId),
          eq(escalations.status, 'awaiting_specialist'),
        ),
      )
      .returning();

    if (!resolved) {
      throw new Error('Escalation status changed concurrently during specialist handback.');
    }

    if (handback.directiveType === 'terminate_task' || handback.directiveType === 'refusal_upheld') {
      await this.releaseSpendReservations(tenantId, [escalationId]);
    } else {
      await this.commitSpend(tenantId, escalationId, 'specialist', actualSpendCents);
    }

    await appendAuditEntry(this.db, {
      tenantId,
      escalationId,
      eventType: 'handback.released',
      actorKind: 'specialist',
      actorId: specialistId,
      payload: { directiveType: handback.directiveType, revokedSessionIds },
    });

    return { escalation: resolved, revokedSessionIds };
  }

  /**
   * Handles handback from an unassigned/ad-hoc portal link.
   * Fail-closed: NEVER resolves as Owner; always severs the remote session and holds for Owner review.
   */
  async submitAdHocPortalHandback(
    tenantId: string,
    escalationId: string,
    handback: {
      directiveType: DirectiveType;
      message: string;
      chosenOption?: string;
      data?: Record<string, unknown>;
    },
  ): Promise<{ escalation: EscalationRow; revokedSessionIds: string[] }> {
    const tenant = await this.requireTenant(tenantId);
    if (tenant.killSwitchActive) {
      throw new Error('Kill Switch is active; portal handback rejected.');
    }

    const existing = await this.requireEscalation(tenantId, escalationId);
    if (!NON_TERMINAL_STATUSES.includes(existing.status as EscalationStatus)) {
      throw new Error(`Escalation is already terminal (${existing.status}).`);
    }

    const now = this.now();
    const revokedSessionIds = await this.revokeRemoteSessions(
      tenantId,
      [escalationId],
      'ad_hoc_portal_handback',
      'handed_back',
    );

    const [held] = await this.db
      .update(escalations)
      .set({
        status: 'awaiting_owner',
        assignedTier: 'owner',
        assignedSpecialistId: null,
        directiveType: handback.directiveType,
        directiveChosenOption: handback.chosenOption ?? null,
        directiveMessage: handback.message,
        directiveData: handback.data ? scrubSecrets(handback.data) : null,
        updatedAt: now,
      })
      .where(
        and(
          eq(escalations.tenantId, tenantId),
          eq(escalations.id, escalationId),
          inArray(escalations.status, NON_TERMINAL_STATUSES),
        ),
      )
      .returning();

    await this.releaseSpendReservations(tenantId, [escalationId]);

    await appendAuditEntry(this.db, {
      tenantId,
      escalationId,
      eventType: 'handback.held_for_owner',
      actorKind: 'policy_gate',
      actorId: 'ad_hoc_portal',
      payload: { reason: 'Unassigned portal handback always requires Owner confirmation' },
    });

    return { escalation: held ?? (await this.requireEscalation(tenantId, escalationId)), revokedSessionIds };
  }

  /**
   * Explicit specialist/portal escalation straight to the Owner when the human helper
   * hits an unexpected wall, ambiguity, or policy restriction.
   */
  async escalatePortalToOwner(
    tenantId: string,
    escalationId: string,
    actorId: string,
    reason: string,
  ): Promise<{ escalation: EscalationRow; revokedSessionIds: string[] }> {
    const tenant = await this.requireTenant(tenantId);
    if (tenant.killSwitchActive) {
      throw new Error('Kill Switch is active; portal escalation rejected.');
    }

    const existing = await this.requireEscalation(tenantId, escalationId);
    if (!NON_TERMINAL_STATUSES.includes(existing.status as EscalationStatus)) {
      throw new Error(`Escalation is already terminal (${existing.status}).`);
    }

    const now = this.now();
    const revokedSessionIds = await this.revokeRemoteSessions(
      tenantId,
      [escalationId],
      'escalated_to_owner_by_specialist',
      'handed_back',
    );

    const [updated] = await this.db
      .update(escalations)
      .set({
        status: 'awaiting_owner',
        assignedTier: 'owner',
        assignedSpecialistId: null,
        directiveMessage: reason.trim() || 'Escalated to Owner from portal.',
        updatedAt: now,
      })
      .where(
        and(
          eq(escalations.tenantId, tenantId),
          eq(escalations.id, escalationId),
          inArray(escalations.status, NON_TERMINAL_STATUSES),
        ),
      )
      .returning();

    await this.releaseSpendReservations(tenantId, [escalationId]);

    await appendAuditEntry(this.db, {
      tenantId,
      escalationId,
      eventType: 'specialist.escalated_to_owner',
      actorKind: 'specialist',
      actorId,
      payload: { reason, revokedSessionIds },
    });

    return {
      escalation: updated ?? (await this.requireEscalation(tenantId, escalationId)),
      revokedSessionIds,
    };
  }

  async resolveByOwner(
    tenantId: string,
    escalationId: string,
    ownerActorId: string,
    resolution: {
      directiveType: DirectiveType;
      message: string;
      chosenOption?: string;
      data?: Record<string, unknown>;
    },
  ): Promise<{ escalation: EscalationRow; revokedSessionIds: string[] }> {
    const existing = await this.requireEscalation(tenantId, escalationId);
    if (!NON_TERMINAL_STATUSES.includes(existing.status as EscalationStatus)) {
      throw new Error(`Escalation is already terminal (${existing.status}).`);
    }
    const now = this.now();
    const finalStatus: EscalationStatus =
      resolution.directiveType === 'refusal_upheld' ? 'upheld_refusal' : 'resolved_for_agent';

    const [resolved] = await this.db
      .update(escalations)
      .set({
        status: finalStatus,
        resolvedByTier: 'owner',
        resolvedByActorId: ownerActorId,
        directiveType: resolution.directiveType,
        directiveChosenOption: resolution.chosenOption ?? null,
        directiveMessage: resolution.message,
        directiveData: resolution.data ? scrubSecrets(resolution.data) : null,
        resolvedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(escalations.tenantId, tenantId),
          eq(escalations.id, escalationId),
          inArray(escalations.status, NON_TERMINAL_STATUSES),
        ),
      )
      .returning();

    if (!resolved) {
      throw new Error('Escalation was already resolved concurrently.');
    }

    if (resolution.directiveType === 'terminate_task' || resolution.directiveType === 'refusal_upheld') {
      await this.releaseSpendReservations(tenantId, [escalationId]);
    } else {
      await this.commitSpendReservations(tenantId, escalationId);
    }

    const revokedSessionIds = await this.revokeRemoteSessions(
      tenantId,
      [escalationId],
      'resolved_by_owner',
    );

    await appendAuditEntry(this.db, {
      tenantId,
      escalationId,
      eventType: 'directive.issued',
      actorKind: 'owner',
      actorId: ownerActorId,
      payload: { directiveType: resolution.directiveType, status: finalStatus, revokedSessionIds },
    });

    return { escalation: resolved, revokedSessionIds };
  }

  async escalateSpecialistSlaBreach(
    tenantId: string,
    escalationId: string,
  ): Promise<{ escalated: boolean; escalation: EscalationRow | null; revokedSessionIds: string[] }> {
    const existing = await this.requireEscalation(tenantId, escalationId);
    if (existing.status !== 'awaiting_specialist') {
      return { escalated: false, escalation: existing, revokedSessionIds: [] };
    }

    const now = this.now();
    const [updated] = await this.db
      .update(escalations)
      .set({
        assignedTier: 'owner',
        assignedSpecialistId: null,
        status: 'awaiting_owner',
        updatedAt: now,
      })
      .where(
        and(
          eq(escalations.tenantId, tenantId),
          eq(escalations.id, escalationId),
          eq(escalations.status, 'awaiting_specialist'),
        ),
      )
      .returning();

    if (!updated) {
      return { escalated: false, escalation: await this.requireEscalation(tenantId, escalationId), revokedSessionIds: [] };
    }

    await this.releaseSpendReservations(tenantId, [escalationId]);

    // Rotate portal tokens on live sessions so the timed-out specialist's link is immediately invalidated,
    // while keeping the session attachable by the Owner from Cockpit.
    const liveSessions = await this.db
      .select({ id: remoteSessions.id })
      .from(remoteSessions)
      .where(
        and(
          eq(remoteSessions.tenantId, tenantId),
          eq(remoteSessions.escalationId, escalationId),
          inArray(remoteSessions.status, ['pending', 'active']),
        ),
      );
    for (const s of liveSessions) {
      await this.db
        .update(remoteSessions)
        .set({ portalTokenHash: sha256Hex(generateToken(32)) })
        .where(eq(remoteSessions.id, s.id));
    }
    const revokedSessionIds = liveSessions.map((s) => s.id);

    await appendAuditEntry(this.db, {
      tenantId,
      escalationId,
      eventType: 'specialist.sla_breached',
      actorKind: 'system',
      actorId: 'sla_watchdog',
      payload: { previousSpecialistId: existing.assignedSpecialistId, revokedSessionIds },
    });

    return { escalated: true, escalation: updated, revokedSessionIds };
  }

  async rotatePortalToken(
    tenantId: string,
    escalationId: string,
  ): Promise<{ sessionId: string; portalToken: string } | null> {
    const [session] = await this.db
      .select()
      .from(remoteSessions)
      .where(
        and(
          eq(remoteSessions.tenantId, tenantId),
          eq(remoteSessions.escalationId, escalationId),
          inArray(remoteSessions.status, ['pending', 'active']),
        ),
      )
      .limit(1);

    if (!session || session.expiresAt <= this.now()) return null;
    const portalToken = generateToken(32);
    await this.db
      .update(remoteSessions)
      .set({ portalTokenHash: sha256Hex(portalToken) })
      .where(eq(remoteSessions.id, session.id));

    await appendAuditEntry(this.db, {
      tenantId,
      escalationId,
      eventType: 'remote.portal_link_rotated',
      actorKind: 'owner',
      actorId: 'cockpit',
      payload: { sessionId: session.id },
    });

    return { sessionId: session.id, portalToken };
  }

  async expireEscalation(
    tenantId: string,
    escalationId: string,
  ): Promise<{ expired: boolean; revokedSessionIds: string[] }> {
    const existing = await this.requireEscalation(tenantId, escalationId);
    if (!NON_TERMINAL_STATUSES.includes(existing.status as EscalationStatus)) {
      return { expired: false, revokedSessionIds: [] };
    }

    const now = this.now();
    await this.db
      .update(escalations)
      .set({ status: 'expired', updatedAt: now })
      .where(and(eq(escalations.tenantId, tenantId), eq(escalations.id, escalationId)));

    await this.releaseSpendReservations(tenantId, [escalationId]);
    const revokedSessionIds = await this.revokeRemoteSessions(
      tenantId,
      [escalationId],
      'ttl_expired',
      'expired',
    );

    await appendAuditEntry(this.db, {
      tenantId,
      escalationId,
      eventType: 'escalation.expired',
      actorKind: 'system',
      actorId: 'ttl_reaper',
      payload: { revokedSessionIds },
    });

    return { expired: true, revokedSessionIds };
  }

  /**
   * One-button Owner Global Kill Switch: halts every open Escalation, releases spend,
   * revokes all Remote Handoff Sessions, and blocks all new requests until disarmed.
   */
  async armKillSwitch(
    tenantId: string,
    ownerActorId: string,
    reason: string,
  ): Promise<{ haltedEscalationIds: string[]; revokedSessionIds: string[] }> {
    const tenant = await this.requireTenant(tenantId);
    const now = this.now();

    await this.db
      .update(tenants)
      .set({
        killSwitchActive: true,
        killSwitchArmedAt: now,
        killSwitchReason: reason,
        updatedAt: now,
      })
      .where(eq(tenants.id, tenantId));

    const haltedRows = await this.db
      .update(escalations)
      .set({
        status: 'halted_by_kill_switch',
        resolvedByTier: 'owner',
        resolvedByActorId: ownerActorId,
        directiveType: 'terminate_task',
        directiveMessage: `${tenant.ownerDisplayName} triggered an immediate emergency stop. Terminate all work now.`,
        resolvedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(escalations.tenantId, tenantId),
          inArray(escalations.status, NON_TERMINAL_STATUSES),
        ),
      )
      .returning({ id: escalations.id });

    const haltedEscalationIds = haltedRows.map((r) => r.id);
    if (haltedEscalationIds.length > 0) {
      await this.releaseSpendReservations(tenantId, haltedEscalationIds);
    }

    const revokedRows = await this.db
      .update(remoteSessions)
      .set({
        status: 'revoked',
        revokedAt: now,
        revocationReason: 'kill_switch_armed',
      })
      .where(
        and(
          eq(remoteSessions.tenantId, tenantId),
          inArray(remoteSessions.status, ['pending', 'active']),
        ),
      )
      .returning({ id: remoteSessions.id });

    const revokedSessionIds = revokedRows.map((r) => r.id);

    await appendAuditEntry(this.db, {
      tenantId,
      eventType: 'kill_switch.armed',
      actorKind: 'owner',
      actorId: ownerActorId,
      payload: {
        reason,
        haltedCount: haltedEscalationIds.length,
        revokedSessionCount: revokedSessionIds.length,
      },
    });

    return { haltedEscalationIds, revokedSessionIds };
  }

  async disarmKillSwitch(tenantId: string, ownerActorId: string): Promise<void> {
    const now = this.now();
    await this.db
      .update(tenants)
      .set({
        killSwitchActive: false,
        killSwitchArmedAt: null,
        killSwitchReason: null,
        updatedAt: now,
      })
      .where(eq(tenants.id, tenantId));

    await appendAuditEntry(this.db, {
      tenantId,
      eventType: 'kill_switch.disarmed',
      actorKind: 'owner',
      actorId: ownerActorId,
      payload: {},
    });
  }

  async listEscalations(tenantId: string, limit = 50): Promise<EscalationRow[]> {
    return this.db
      .select()
      .from(escalations)
      .where(eq(escalations.tenantId, tenantId))
      .orderBy(desc(escalations.createdAt))
      .limit(limit);
  }

  private async requireTenant(tenantId: string): Promise<TenantRow> {
    const [row] = await this.db
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    if (!row) throw new Error(`Tenant "${tenantId}" not found.`);
    return row;
  }

  private async requireEscalation(tenantId: string, escalationId: string): Promise<EscalationRow> {
    const [row] = await this.db
      .select()
      .from(escalations)
      .where(and(eq(escalations.tenantId, tenantId), eq(escalations.id, escalationId)))
      .limit(1);
    if (!row) throw new Error(`Escalation "${escalationId}" not found in tenant.`);
    return row;
  }

  private async releaseSpendReservations(tenantId: string, escalationIds: string[]): Promise<void> {
    if (escalationIds.length === 0) return;
    await this.db
      .update(spendLedgerEntries)
      .set({ status: 'released' })
      .where(
        and(
          eq(spendLedgerEntries.tenantId, tenantId),
          inArray(spendLedgerEntries.escalationId, escalationIds),
          eq(spendLedgerEntries.status, 'reserved'),
        ),
      );
  }

  private async commitSpendReservations(tenantId: string, escalationId: string): Promise<void> {
    await this.db
      .update(spendLedgerEntries)
      .set({ status: 'committed' })
      .where(
        and(
          eq(spendLedgerEntries.tenantId, tenantId),
          eq(spendLedgerEntries.escalationId, escalationId),
          eq(spendLedgerEntries.status, 'reserved'),
        ),
      );
  }

  private async reassignSpendReservations(
    tenantId: string,
    escalationId: string,
    tier: ResolutionTier,
  ): Promise<void> {
    await this.db
      .update(spendLedgerEntries)
      .set({ tier })
      .where(
        and(
          eq(spendLedgerEntries.tenantId, tenantId),
          eq(spendLedgerEntries.escalationId, escalationId),
          eq(spendLedgerEntries.status, 'reserved'),
        ),
      );
  }

  private async commitSpend(
    tenantId: string,
    escalationId: string,
    tier: ResolutionTier,
    amountCents: number,
  ): Promise<void> {
    if (amountCents <= 0) {
      await this.releaseSpendReservations(tenantId, [escalationId]);
      return;
    }
    const updated = await this.db
      .update(spendLedgerEntries)
      .set({ status: 'committed', tier, amountCents })
      .where(
        and(
          eq(spendLedgerEntries.tenantId, tenantId),
          eq(spendLedgerEntries.escalationId, escalationId),
          eq(spendLedgerEntries.status, 'reserved'),
        ),
      )
      .returning({ id: spendLedgerEntries.id });

    if (updated.length === 0) {
      await this.db.insert(spendLedgerEntries).values({
        tenantId,
        escalationId,
        tier,
        amountCents,
        status: 'committed',
        createdAt: this.now(),
      });
    }
  }

  private async revokeRemoteSessions(
    tenantId: string,
    escalationIds: string[],
    reason: string,
    status: 'revoked' | 'handed_back' | 'expired' = 'revoked',
  ): Promise<string[]> {
    if (escalationIds.length === 0) return [];
    const rows = await this.db
      .update(remoteSessions)
      .set({
        status,
        revokedAt: this.now(),
        revocationReason: reason,
      })
      .where(
        and(
          eq(remoteSessions.tenantId, tenantId),
          inArray(remoteSessions.escalationId, escalationIds),
          inArray(remoteSessions.status, ['pending', 'active']),
        ),
      )
      .returning({ id: remoteSessions.id });
    return rows.map((r) => r.id);
  }
}
