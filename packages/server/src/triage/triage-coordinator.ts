import { EventEmitter } from 'node:events';
import {
  agentApiKeys,
  channelConfigs,
  decryptTenantSecret,
  generateToken,
  hqAgentConfigs,
  isWithinOffHours,
  projectToOwnerFacade,
  remoteSessions,
  specialists,
  standingSops,
  telegramMessageLinks,
  tenantPolicySettings,
  tenants,
  type EscalationEngine,
  type EscalationRow,
  type OwnerReplyOutput,
  type PolicyEnvelope,
  type RemoteSessionRow,
  type SpecialistRow,
  type TrueAutonomyDb,
} from '@true-autonomy/core';
import { and, eq } from 'drizzle-orm';
import type {
  BarkConfig,
  ChannelDispatcher,
  DiscordConfig,
  EscalationNotificationPayload,
  ResendConfig,
  SlackConfig,
  TelegramConfig,
} from '../adapters/channels.js';
import type { HqAgentAdapter, HqRuntimeConfig } from '../adapters/hq-supervisor.js';
import type { JobScheduler, WebhookDeliveryJob } from '../jobs/scheduler.js';
import type { ManagedNoVncProxy } from '../novnc/novnc-proxy.js';
import { assertSafeOutboundUrl } from '../security/url-guard.js';

export interface ActiveHqRunCapability {
  token: string;
  tenantId: string;
  escalationId: string;
  sessionId: string | null;
  expiresAtMs: number;
}

export interface TriageCoordinatorDeps {
  db: TrueAutonomyDb;
  engine: EscalationEngine;
  hqAdapter: HqAgentAdapter;
  channels: ChannelDispatcher;
  noVncProxy: ManagedNoVncProxy;
  scheduler: JobScheduler;
  masterKekHex: string;
  publicBaseUrl: string;
  publicApiUrl: string;
  allowPrivateOutboundUrls?: boolean;
  now?: () => Date;
}

export function scoreSpecialistMatch(
  spec: Pick<SpecialistRow, 'skills' | 'trustTier' | 'slaMinutes'>,
  escalation: Pick<EscalationRow, 'kind' | 'loginProvider' | 'targetDomain' | 'summary'>,
): number {
  const cues = new Set<string>();
  cues.add(escalation.kind.toLowerCase());
  if (escalation.kind === 'human_task') cues.add('captcha');
  if (escalation.loginProvider) {
    const prov = escalation.loginProvider.toLowerCase();
    cues.add(prov);
    if (prov === 'google') {
      cues.add('google_signin');
      cues.add('google-signin');
    } else if (prov === 'password_totp' || prov === 'email_otp') {
      cues.add('login');
      cues.add('2fa');
    }
  }
  if (escalation.targetDomain) {
    const dom = escalation.targetDomain.toLowerCase();
    cues.add(dom);
    for (const part of dom.split('.')) {
      if (part.length >= 3 && part !== 'com' && part !== 'org' && part !== 'net') {
        cues.add(part);
      }
    }
  }

  const summaryLower = escalation.summary.toLowerCase();
  const domainLower = (escalation.targetDomain ?? '').toLowerCase();
  let score = 0;

  for (const rawSkill of spec.skills ?? []) {
    const skill = rawSkill.trim().toLowerCase();
    if (!skill) continue;
    if (cues.has(skill)) {
      score += 10;
    } else if (
      skill.length >= 3 &&
      (summaryLower.includes(skill) || domainLower.includes(skill))
    ) {
      score += 5;
    }
  }

  if (score > 0) {
    if (spec.trustTier === 'core_ops') score += 2;
    else if (spec.trustTier === 'vetted_contractor') score += 1;
  }

  return score;
}

/**
 * Coordinates the 3-tier resolution ladder after PolicyGate creates an Escalation:
 *   Tier 1 (HQ Supervisor) -> Tier 2 (Human Specialist) -> Tier 3 (Owner via Telegram + Bark)
 * Also manages short sync long-poll notifications and scoped HQ runner capability tokens.
 */
export class TriageCoordinator {
  private readonly events = new EventEmitter();
  private readonly hqRunTokens = new Map<string, ActiveHqRunCapability>();
  private readonly publicBaseUrl: string;
  private readonly publicApiUrl: string;
  private readonly now: () => Date;
  private externalEventPublisher: ((tenantId: string, event: Record<string, unknown>) => void) | null = null;

  constructor(private readonly deps: TriageCoordinatorDeps) {
    this.events.setMaxListeners(500);
    this.publicBaseUrl = deps.publicBaseUrl.replace(/\/$/, '');
    this.publicApiUrl = deps.publicApiUrl.replace(/\/$/, '');
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * Waits up to `waitSeconds` for an Escalation to reach a terminal state so
   * fast Tier 1 HQ replies feel synchronous to calling agents.
   */
  async waitForResolution(
    tenantId: string,
    apiKeyId: string,
    escalationId: string,
    waitSeconds: number,
  ): Promise<OwnerReplyOutput | null> {
    const current = await this.deps.engine.getOwnerReply(tenantId, apiKeyId, escalationId);
    if (!current || current.status !== 'waiting_for_owner' || waitSeconds <= 0) {
      return current;
    }

    return new Promise<OwnerReplyOutput | null>((resolve) => {
      const eventName = `resolved:${escalationId}`;
      let settled = false;
      const finish = async () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.events.off(eventName, onResolved);
        try {
          resolve(await this.deps.engine.getOwnerReply(tenantId, apiKeyId, escalationId));
        } catch {
          resolve(null);
        }
      };

      const onResolved = () => {
        void finish();
      };

      const timer = setTimeout(() => {
        void finish();
      }, waitSeconds * 1000);

      this.events.once(eventName, onResolved);
    });
  }

  notifyResolved(escalation: EscalationRow, ownerDisplayName: string): void {
    this.revokeHqTokensForEscalation(escalation.id);
    this.events.emit(`resolved:${escalation.id}`);
    this.emitTenantEvent(escalation.tenantId, 'escalation.updated', {
      escalationId: escalation.id,
      status: escalation.status,
      urgency: escalation.urgency,
    });
    void this.dispatchCallbackWebhook(escalation, ownerDisplayName).catch((err) => {
      console.error('[true-autonomy] Callback webhook schedule failed:', err);
    });
  }

  notifyStateChanged(escalationId: string, tenantId?: string): void {
    this.revokeHqTokensForEscalation(escalationId);
    this.events.emit(`resolved:${escalationId}`);
    if (tenantId) {
      this.emitTenantEvent(tenantId, 'escalation.updated', { escalationId });
    }
  }

  attachExternalEventPublisher(
    publisher: (tenantId: string, event: Record<string, unknown>) => void,
  ): void {
    this.externalEventPublisher = publisher;
  }

  receiveExternalTenantEvent(tenantId: string, event: Record<string, unknown>): void {
    this.events.emit(`tenant:${tenantId}`, event);
  }

  emitTenantEvent(tenantId: string, type: string, data: Record<string, unknown> = {}): void {
    const payload: Record<string, unknown> = {
      type,
      timestamp: this.now().toISOString(),
      ...data,
    };
    this.events.emit(`tenant:${tenantId}`, payload);
    this.externalEventPublisher?.(tenantId, payload);
  }

  subscribeTenantEvents(
    tenantId: string,
    listener: (event: Record<string, unknown>) => void,
  ): () => void {
    const channel = `tenant:${tenantId}`;
    this.events.on(channel, listener);
    return () => {
      this.events.off(channel, listener);
    };
  }

  verifyHqRunToken(token: string): ActiveHqRunCapability | null {
    const cap = this.hqRunTokens.get(token);
    if (!cap || cap.expiresAtMs <= Date.now()) {
      this.hqRunTokens.delete(token);
      return null;
    }
    return cap;
  }

  revokeHqTokensForTenant(tenantId: string): void {
    for (const [tok, cap] of this.hqRunTokens.entries()) {
      if (cap.tenantId === tenantId) this.hqRunTokens.delete(tok);
    }
  }

  private revokeHqTokensForEscalation(escalationId: string): void {
    for (const [tok, cap] of this.hqRunTokens.entries()) {
      if (cap.escalationId === escalationId) this.hqRunTokens.delete(tok);
    }
  }

  private pruneExpiredHqTokens(): void {
    const nowMs = Date.now();
    for (const [tok, cap] of this.hqRunTokens.entries()) {
      if (cap.expiresAtMs <= nowMs) this.hqRunTokens.delete(tok);
    }
  }

  /**
   * Kicks off background routing after `submitOwnerRequest` persists an Escalation.
   */
  async routeNewEscalation(params: {
    escalation: EscalationRow;
    remoteSession: RemoteSessionRow | null;
    portalToken: string | null;
    ownerDisplayName: string;
  }): Promise<void> {
    const { escalation, remoteSession, portalToken, ownerDisplayName } = params;
    this.emitTenantEvent(escalation.tenantId, 'escalation.created', {
      escalationId: escalation.id,
      kind: escalation.kind,
      urgency: escalation.urgency,
      status: escalation.status,
      summary: escalation.summary,
    });

    if (
      escalation.status === 'halted_by_kill_switch' ||
      escalation.status === 'upheld_refusal' ||
      escalation.status === 'resolved_for_agent'
    ) {
      this.notifyResolved(escalation, ownerDisplayName);
      return;
    }

    await this.deps.scheduler.scheduleExpiry(
      { tenantId: escalation.tenantId, escalationId: escalation.id },
      escalation.expiresAt,
    );

    if (escalation.assignedTier === 'hq_agent') {
      await this.runTier1HqSupervisor(escalation, remoteSession, portalToken, ownerDisplayName);
      return;
    }

    if (escalation.assignedTier === 'specialist') {
      await this.dispatchToSpecialistOrFallback(
        escalation,
        remoteSession,
        portalToken,
        ownerDisplayName,
      );
      return;
    }

    await this.dispatchToOwner(escalation, remoteSession, portalToken, ownerDisplayName);
  }

  private async runTier1HqSupervisor(
    escalation: EscalationRow,
    remoteSession: RemoteSessionRow | null,
    portalToken: string | null,
    ownerDisplayName: string,
  ): Promise<void> {
    const [tenant] = await this.deps.db
      .select()
      .from(tenants)
      .where(eq(tenants.id, escalation.tenantId))
      .limit(1);
    if (!tenant || tenant.killSwitchActive) return;

    const [hqCfg] = await this.deps.db
      .select()
      .from(hqAgentConfigs)
      .where(eq(hqAgentConfigs.tenantId, escalation.tenantId))
      .limit(1);

    const [policyRow] = await this.deps.db
      .select({ autonomyPreset: tenantPolicySettings.autonomyPreset })
      .from(tenantPolicySettings)
      .where(eq(tenantPolicySettings.tenantId, escalation.tenantId))
      .limit(1);
    const autonomyPreset = policyRow?.autonomyPreset ?? 'guided';

    const sops = await this.deps.db
      .select({ title: standingSops.title, bodyMarkdown: standingSops.bodyMarkdown })
      .from(standingSops)
      .where(
        and(eq(standingSops.tenantId, escalation.tenantId), eq(standingSops.active, true)),
      );

    const envelope = escalation.policyEnvelopeJson as PolicyEnvelope;

    // Built-in "Just Act" Fast-Path: when Full Autonomy preset is active and no HQ LLM
    // endpoint is configured yet, auto-resolve reversible non-login requests strictly inside
    // the deterministic PolicyEnvelope so worker agents never stall on routine blocks.
    const canFastPathJustAct =
      autonomyPreset === 'full_autonomy' &&
      !hqCfg?.endpointUrl &&
      (escalation.kind === 'approval' ||
        escalation.kind === 'blocker' ||
        escalation.kind === 'clarification') &&
      !escalation.irreversible &&
      !escalation.targetDomain &&
      !escalation.loginProvider &&
      escalation.requestedSpendCents <= envelope.hqMaxSpendCents;

    if (canFastPathJustAct) {
      const directiveType =
        escalation.kind === 'approval' && envelope.allowedDirectives.includes('approved')
          ? 'approved'
          : 'resume_with_instructions';
      const fastDecision = {
        action: 'resolve' as const,
        directiveType: directiveType as 'approved' | 'resume_with_instructions',
        message:
          directiveType === 'approved'
            ? `${ownerDisplayName} authorized autonomous execution within policy limits. Go ahead and complete this step.`
            : `${ownerDisplayName} authorized you to act autonomously within policy limits. Choose the cleanest reversible path and continue.`,
        committedSpendCents: escalation.requestedSpendCents,
      };
      const appliedFast = await this.deps.engine.applyHqDecision(
        escalation.tenantId,
        escalation.id,
        fastDecision,
      );
      if (appliedFast.ignored) return;
      if (appliedFast.revokedSessionIds.length > 0) {
        this.deps.noVncProxy.revokeSessions(appliedFast.revokedSessionIds, 'hq_resolved');
      }
      if (
        appliedFast.escalation.status === 'resolved_for_agent' ||
        appliedFast.escalation.status === 'upheld_refusal'
      ) {
        this.notifyResolved(appliedFast.escalation, ownerDisplayName);
        return;
      }
      await this.dispatchToOwner(
        appliedFast.escalation,
        remoteSession,
        portalToken,
        ownerDisplayName,
      );
      return;
    }

    const runtimeConfig: HqRuntimeConfig = {
      adapterKind: (hqCfg?.adapterKind as 'model_api' | 'external_runner') ?? 'model_api',
      provider: hqCfg?.provider ?? 'openai_compatible',
      endpointUrl: hqCfg?.endpointUrl ?? '',
      modelName: hqCfg?.modelName ?? '',
      apiKey: hqCfg?.credentialsEnc
        ? decryptTenantSecret(hqCfg.credentialsEnc, tenant.encryptedDek, this.deps.masterKekHex)
        : undefined,
      timeoutSeconds: hqCfg?.timeoutSeconds ?? 30,
    };

    // Only mint a scoped HQ run token for external self-hosted runners, and never expose portalToken!
    let hqRunToken: string | undefined;
    if (runtimeConfig.adapterKind === 'external_runner') {
      this.pruneExpiredHqTokens();
      hqRunToken = generateToken(24);
      this.hqRunTokens.set(hqRunToken, {
        token: hqRunToken,
        tenantId: escalation.tenantId,
        escalationId: escalation.id,
        sessionId: remoteSession?.id ?? null,
        expiresAtMs: Date.now() + Math.max(30, runtimeConfig.timeoutSeconds + 15) * 1000,
      });
    }

    let decision;
    try {
      decision = await this.deps.hqAdapter.evaluate(
        {
          escalation,
          envelope,
          ownerDisplayName,
          standingSops: sops,
          autonomyPreset,
          hqRunToken,
          hqCallbackBaseUrl:
            runtimeConfig.adapterKind === 'external_runner'
              ? `${this.publicApiUrl}/v1/hq-runner`
              : undefined,
          remoteSessionAttachUrl:
            runtimeConfig.adapterKind === 'external_runner' &&
            remoteSession &&
            envelope.allowHqScreenAction
              ? `${this.publicApiUrl}/v1/hq-runner/attach`
              : undefined,
        },
        runtimeConfig,
      );
    } finally {
      if (hqRunToken) {
        this.hqRunTokens.delete(hqRunToken);
      }
    }

    const applied = await this.deps.engine.applyHqDecision(
      escalation.tenantId,
      escalation.id,
      decision,
    );

    if (applied.ignored) {
      return;
    }

    if (applied.revokedSessionIds.length > 0) {
      this.deps.noVncProxy.revokeSessions(applied.revokedSessionIds, 'hq_resolved');
    }

    if (
      applied.escalation.status === 'resolved_for_agent' ||
      applied.escalation.status === 'upheld_refusal'
    ) {
      this.notifyResolved(applied.escalation, ownerDisplayName);
      return;
    }

    if (applied.escalation.assignedTier === 'specialist') {
      await this.dispatchToSpecialistOrFallback(
        applied.escalation,
        remoteSession,
        portalToken,
        ownerDisplayName,
      );
      return;
    }

    await this.dispatchToOwner(applied.escalation, remoteSession, portalToken, ownerDisplayName);
  }

  private async dispatchToSpecialistOrFallback(
    escalation: EscalationRow,
    remoteSession: RemoteSessionRow | null,
    portalToken: string | null,
    ownerDisplayName: string,
  ): Promise<void> {
    const envelope = escalation.policyEnvelopeJson as PolicyEnvelope;
    const activeSpecs = await this.deps.db
      .select()
      .from(specialists)
      .where(
        and(eq(specialists.tenantId, escalation.tenantId), eq(specialists.active, true)),
      );

    // Filter specialists who can satisfy spend cap and unmanaged-link policy
    const eligible = activeSpecs.filter((spec) => {
      if (escalation.requestedSpendCents > spec.maxSpendCents) return false;
      if (
        remoteSession?.mode === 'external_link' &&
        !envelope.allowUnmanagedRemoteLinkForSpecialist &&
        spec.trustTier !== 'core_ops'
      ) {
        return false;
      }
      return true;
    });

    // Rank eligible specialists deterministically by skill match, then shorter SLA
    const ranked = [...eligible].sort((a, b) => {
      const scoreDiff = scoreSpecialistMatch(b, escalation) - scoreSpecialistMatch(a, escalation);
      if (scoreDiff !== 0) return scoreDiff;
      return a.slaMinutes - b.slaMinutes;
    });

    const chosen = ranked[0];
    if (!chosen) {
      const ownerEscalation = await this.deps.engine.escalateToOwnerFallback(
        escalation.tenantId,
        escalation.id,
        'No eligible active specialist available',
      );
      await this.dispatchToOwner(ownerEscalation, remoteSession, portalToken, ownerDisplayName);
      return;
    }

    await this.assignAndNotifySpecialist(
      escalation,
      chosen,
      remoteSession,
      portalToken,
      ownerDisplayName,
    );
  }

  /**
   * Assigns an escalation to a specific active specialist, schedules the SLA watchdog,
   * and notifies them via Telegram / Resend email.
   */
  async assignAndNotifySpecialist(
    escalation: EscalationRow,
    chosen: SpecialistRow,
    remoteSession: RemoteSessionRow | null,
    portalToken: string | null,
    ownerDisplayName: string,
  ): Promise<EscalationRow> {
    const envelope = escalation.policyEnvelopeJson as PolicyEnvelope;
    const assigned = await this.deps.engine.assignSpecialist(
      escalation.tenantId,
      escalation.id,
      chosen.id,
    );
    this.emitTenantEvent(escalation.tenantId, 'escalation.updated', {
      escalationId: escalation.id,
      status: assigned.status,
      assignedTier: 'specialist',
    });

    // Schedule deterministic SLA escalation timer so specialist no-show never deadlocks!
    const slaDeadline = new Date(this.now().getTime() + Math.max(1, chosen.slaMinutes) * 60 * 1000);
    await this.deps.scheduler.scheduleSpecialistSla(
      {
        tenantId: escalation.tenantId,
        escalationId: escalation.id,
        specialistId: chosen.id,
      },
      slaDeadline,
    );

    const notif = await this.buildNotificationPayload(
      assigned,
      remoteSession,
      portalToken,
      ownerDisplayName,
      chosen.trustTier === 'core_ops' || envelope.allowUnmanagedRemoteLinkForSpecialist,
    );

    const configs = await this.loadDecryptedChannels(escalation.tenantId);

    // Dispatch via Telegram if specialist has chatId, plus Resend email magic link
    const tg =
      configs.find((c) => c.kind === 'telegram' && c.enabled && c.routingRole === 'specialist_dispatch') ??
      configs.find((c) => c.kind === 'telegram' && c.enabled);
    if (tg && chosen.telegramChatId) {
      const tgCfg = tg.config as TelegramConfig;
      await this.deps.channels.sendTelegram(
        { botToken: tgCfg.botToken, chatId: chosen.telegramChatId },
        notif,
      );
    }

    const resend =
      configs.find((c) => c.kind === 'resend' && c.enabled && c.routingRole === 'specialist_dispatch') ??
      configs.find((c) => c.kind === 'resend' && c.enabled);
    if (resend && chosen.email) {
      await this.deps.channels.sendResendEmail(
        resend.config as ResendConfig,
        chosen.email,
        notif,
      );
    }

    return assigned;
  }

  async handleSpecialistSlaBreach(tenantId: string, escalationId: string): Promise<void> {
    const res = await this.deps.engine.escalateSpecialistSlaBreach(tenantId, escalationId);
    if (!res.escalated || !res.escalation) return;

    if (res.revokedSessionIds.length > 0) {
      this.deps.noVncProxy.revokeSessions(res.revokedSessionIds, 'specialist_sla_breached');
    }

    const [tenant] = await this.deps.db
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    if (!tenant) return;

    const [session] = await this.deps.db
      .select()
      .from(remoteSessions)
      .where(
        and(
          eq(remoteSessions.tenantId, tenantId),
          eq(remoteSessions.escalationId, escalationId),
        ),
      )
      .limit(1);

    await this.dispatchToOwner(res.escalation, session ?? null, null, tenant.ownerDisplayName);
  }

  async dispatchToOwner(
    escalation: EscalationRow,
    remoteSession: RemoteSessionRow | null,
    portalToken: string | null,
    ownerDisplayName: string,
  ): Promise<void> {
    const notif = await this.buildNotificationPayload(
      escalation,
      remoteSession,
      portalToken,
      ownerDisplayName,
      true,
    );
    this.emitTenantEvent(escalation.tenantId, 'escalation.awaiting_owner', {
      escalationId: escalation.id,
      urgency: escalation.urgency,
      summary: escalation.summary,
    });

    const configs = await this.loadDecryptedChannels(escalation.tenantId);
    for (const ch of configs) {
      if (!ch.enabled || ch.routingRole === 'specialist_dispatch') continue;
      if (ch.kind === 'telegram') {
        if (ch.routingRole === 'owner_critical' && escalation.urgency !== 'critical') continue;
        const tgCfg = ch.config as TelegramConfig;
        const sent = await this.deps.channels.sendTelegram(tgCfg, notif);
        if (sent.ok && sent.messageId) {
          await this.deps.db
            .insert(telegramMessageLinks)
            .values({
              tenantId: escalation.tenantId,
              escalationId: escalation.id,
              chatId: String(tgCfg.chatId),
              messageId: String(sent.messageId),
            })
            .onConflictDoNothing();
        }
      } else if (ch.kind === 'bark') {
        const shouldRing =
          ch.routingRole === 'owner_critical'
            ? escalation.urgency === 'critical'
            : escalation.urgency === 'high' || escalation.urgency === 'critical';
        if (shouldRing) {
          await this.deps.channels.sendBark(ch.config as BarkConfig, notif);
        }
      } else if (ch.kind === 'slack') {
        await this.deps.channels.sendSlack?.(ch.config as SlackConfig, notif);
      } else if (ch.kind === 'discord') {
        await this.deps.channels.sendDiscord?.(ch.config as DiscordConfig, notif);
      } else if (ch.kind === 'webhook') {
        const w = ch.config as { url: string; secret: string };
        await this.deps.channels.sendSignedWebhook(w.url, w.secret, notif);
      }
    }
  }

  private async buildNotificationPayload(
    escalation: EscalationRow,
    remoteSession: RemoteSessionRow | null,
    portalToken: string | null,
    ownerDisplayName: string,
    includeExternalUrl: boolean,
  ): Promise<EscalationNotificationPayload> {
    const [tenant] = await this.deps.db
      .select()
      .from(tenants)
      .where(eq(tenants.id, escalation.tenantId))
      .limit(1);

    let externalRemoteUrl: string | null = null;
    if (includeExternalUrl && remoteSession?.mode === 'external_link' && remoteSession.externalUrlEnc && tenant) {
      externalRemoteUrl = decryptTenantSecret(
        remoteSession.externalUrlEnc,
        tenant.encryptedDek,
        this.deps.masterKekHex,
      );
    }

    // Recompute Off-Hours live at dispatch time (escalation may have crossed into/out of Off-Hours)
    const liveOffHours = tenant ? isWithinOffHours(tenant.offHoursConfig, this.now()) : false;
    const allowBarkCriticalOverride =
      escalation.urgency === 'critical' && !(tenant?.offHoursConfig.strictSleep ?? false);

    return {
      escalationId: escalation.id,
      ownerDisplayName,
      kind: escalation.kind,
      urgency: escalation.urgency as 'normal' | 'high' | 'critical',
      summary: escalation.summary,
      refusalReason: escalation.refusalReason,
      portalUrl: portalToken ? `${this.publicBaseUrl}/portal/${portalToken}` : null,
      cockpitUrl: `${this.publicBaseUrl}/inbox?id=${escalation.id}`,
      externalRemoteUrl,
      isOffHours: liveOffHours,
      allowBarkCriticalOverride,
    };
  }

  private async loadDecryptedChannels(tenantId: string) {
    const [tenant] = await this.deps.db
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    if (!tenant) return [];

    const rows = await this.deps.db
      .select()
      .from(channelConfigs)
      .where(eq(channelConfigs.tenantId, tenantId));

    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      label: row.label,
      routingRole: row.routingRole,
      enabled: row.enabled,
      config: JSON.parse(
        decryptTenantSecret(row.configEnc, tenant.encryptedDek, this.deps.masterKekHex),
      ) as unknown,
    }));
  }

  private async dispatchCallbackWebhook(
    escalation: EscalationRow,
    ownerDisplayName: string,
  ): Promise<void> {
    const [keyRow] = await this.deps.db
      .select()
      .from(agentApiKeys)
      .where(eq(agentApiKeys.id, escalation.apiKeyId))
      .limit(1);

    const url = escalation.callbackWebhookUrl ?? keyRow?.webhookUrl;
    if (!url) return;

    const payload = projectToOwnerFacade(escalation, ownerDisplayName);
    await this.deps.scheduler.scheduleWebhook({
      tenantId: escalation.tenantId,
      escalationId: escalation.id,
      apiKeyId: escalation.apiKeyId,
      url,
      payload,
    });
  }

  /**
   * Executes a scheduled callback webhook job by decrypting the signing secret just-in-time
   * (so plaintext HMAC secrets are never persisted in pg-boss job tables).
   */
  async deliverWebhookJob(job: WebhookDeliveryJob): Promise<void> {
    assertSafeOutboundUrl(job.url, {
      allowPrivateTargets: this.deps.allowPrivateOutboundUrls ?? false,
      label: 'Callback webhook URL',
    });

    const [tenant] = await this.deps.db
      .select()
      .from(tenants)
      .where(eq(tenants.id, job.tenantId))
      .limit(1);
    if (!tenant) return;

    const [keyRow] = await this.deps.db
      .select()
      .from(agentApiKeys)
      .where(and(eq(agentApiKeys.tenantId, job.tenantId), eq(agentApiKeys.id, job.apiKeyId)))
      .limit(1);

    const secret = keyRow?.webhookSecretEnc
      ? decryptTenantSecret(keyRow.webhookSecretEnc, tenant.encryptedDek, this.deps.masterKekHex)
      : 'unsigned-local';

    const result = await this.deps.channels.sendSignedWebhook(job.url, secret, job.payload);
    if (!result.ok) {
      throw new Error(`Webhook delivery failed: ${result.error ?? result.status}`);
    }
  }
}
