import { EventEmitter } from 'node:events';
import {
  agentApiKeys,
  channelConfigs,
  decryptTenantSecret,
  generateToken,
  hqAgentConfigs,
  projectToOwnerFacade,
  remoteSessions,
  specialists,
  standingSops,
  tenants,
  type EscalationEngine,
  type EscalationRow,
  type OwnerReplyOutput,
  type PolicyEnvelope,
  type RemoteSessionRow,
  type TrueAutonomyDb,
} from '@true-autonomy/core';
import { and, eq } from 'drizzle-orm';
import type {
  BarkConfig,
  ChannelDispatcher,
  EscalationNotificationPayload,
  ResendConfig,
  TelegramConfig,
} from '../adapters/channels.js';
import type { HqAgentAdapter, HqRuntimeConfig } from '../adapters/hq-supervisor.js';
import type { JobScheduler } from '../jobs/scheduler.js';
import type { ManagedNoVncProxy } from '../novnc/novnc-proxy.js';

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
}

/**
 * Coordinates the 3-tier resolution ladder after PolicyGate creates an Escalation:
 *   Tier 1 (HQ Supervisor) -> Tier 2 (Human Specialist) -> Tier 3 (Owner via Telegram + Bark)
 * Also manages short sync long-poll notifications and scoped HQ runner capability tokens.
 */
export class TriageCoordinator {
  private readonly events = new EventEmitter();
  private readonly hqRunTokens = new Map<string, ActiveHqRunCapability>();

  constructor(private readonly deps: TriageCoordinatorDeps) {
    this.events.setMaxListeners(500);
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
      const timer = setTimeout(async () => {
        this.events.off(eventName, onResolved);
        resolve(await this.deps.engine.getOwnerReply(tenantId, apiKeyId, escalationId));
      }, waitSeconds * 1000);

      const onResolved = async () => {
        clearTimeout(timer);
        this.events.off(eventName, onResolved);
        resolve(await this.deps.engine.getOwnerReply(tenantId, apiKeyId, escalationId));
      };

      this.events.once(eventName, onResolved);
    });
  }

  notifyResolved(escalation: EscalationRow, ownerDisplayName: string): void {
    this.revokeHqTokensForEscalation(escalation.id);
    this.events.emit(`resolved:${escalation.id}`);
    void this.dispatchCallbackWebhook(escalation, ownerDisplayName);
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

    const sops = await this.deps.db
      .select({ title: standingSops.title, bodyMarkdown: standingSops.bodyMarkdown })
      .from(standingSops)
      .where(
        and(eq(standingSops.tenantId, escalation.tenantId), eq(standingSops.active, true)),
      );

    const envelope = escalation.policyEnvelopeJson as PolicyEnvelope;

    // Issue short-lived scoped HQ runner token for external self-hosted agents
    const hqRunToken = generateToken(24);
    this.hqRunTokens.set(hqRunToken, {
      token: hqRunToken,
      tenantId: escalation.tenantId,
      escalationId: escalation.id,
      sessionId: remoteSession?.id ?? null,
      expiresAtMs: Date.now() + 120 * 1000,
    });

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

    const decision = await this.deps.hqAdapter.evaluate(
      {
        escalation,
        envelope,
        ownerDisplayName,
        standingSops: sops,
        hqRunToken,
        hqCallbackBaseUrl: `${this.deps.publicApiUrl}/v1/hq-runner`,
        remoteSessionAttachUrl:
          remoteSession && portalToken
            ? `${this.deps.publicBaseUrl}/portal/${portalToken}`
            : undefined,
      },
      runtimeConfig,
    );

    const applied = await this.deps.engine.applyHqDecision(
      escalation.tenantId,
      escalation.id,
      decision,
    );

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

    const chosen = eligible[0];
    if (!chosen) {
      await this.dispatchToOwner(escalation, remoteSession, portalToken, ownerDisplayName);
      return;
    }

    await this.deps.engine.assignSpecialist(escalation.tenantId, escalation.id, chosen.id);

    // Schedule deterministic SLA escalation timer so specialist no-show never deadlocks!
    const slaDeadline = new Date(Date.now() + Math.max(1, chosen.slaMinutes) * 60 * 1000);
    await this.deps.scheduler.scheduleSpecialistSla(
      {
        tenantId: escalation.tenantId,
        escalationId: escalation.id,
        specialistId: chosen.id,
      },
      slaDeadline,
    );

    const notif = await this.buildNotificationPayload(
      escalation,
      remoteSession,
      portalToken,
      ownerDisplayName,
      chosen.trustTier === 'core_ops' || envelope.allowUnmanagedRemoteLinkForSpecialist,
    );

    const configs = await this.loadDecryptedChannels(escalation.tenantId);

    // Dispatch via Telegram if specialist has chatId, plus Resend email magic link
    const tg = configs.find((c) => c.kind === 'telegram' && c.enabled);
    if (tg && chosen.telegramChatId) {
      const tgCfg = tg.config as TelegramConfig;
      await this.deps.channels.sendTelegram(
        { botToken: tgCfg.botToken, chatId: chosen.telegramChatId },
        notif,
      );
    }

    const resend = configs.find((c) => c.kind === 'resend' && c.enabled);
    if (resend && chosen.email) {
      await this.deps.channels.sendResendEmail(
        resend.config as ResendConfig,
        chosen.email,
        notif,
      );
    }
  }

  async handleSpecialistSlaBreach(tenantId: string, escalationId: string): Promise<void> {
    const res = await this.deps.engine.escalateSpecialistSlaBreach(tenantId, escalationId);
    if (!res.escalated || !res.escalation) return;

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

    const configs = await this.loadDecryptedChannels(escalation.tenantId);
    for (const ch of configs) {
      if (!ch.enabled) continue;
      if (ch.kind === 'telegram') {
        await this.deps.channels.sendTelegram(ch.config as TelegramConfig, notif);
      } else if (
        ch.kind === 'bark' &&
        (escalation.urgency === 'high' || escalation.urgency === 'critical')
      ) {
        await this.deps.channels.sendBark(ch.config as BarkConfig, notif);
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
    const envelope = escalation.policyEnvelopeJson as PolicyEnvelope;
    let externalRemoteUrl: string | null = null;

    if (includeExternalUrl && remoteSession?.mode === 'external_link' && remoteSession.externalUrlEnc) {
      const [tenant] = await this.deps.db
        .select()
        .from(tenants)
        .where(eq(tenants.id, escalation.tenantId))
        .limit(1);
      if (tenant) {
        externalRemoteUrl = decryptTenantSecret(
          remoteSession.externalUrlEnc,
          tenant.encryptedDek,
          this.deps.masterKekHex,
        );
      }
    }

    return {
      escalationId: escalation.id,
      ownerDisplayName,
      kind: escalation.kind,
      urgency: escalation.urgency as 'normal' | 'high' | 'critical',
      summary: escalation.summary,
      refusalReason: escalation.refusalReason,
      portalUrl: portalToken ? `${this.deps.publicBaseUrl}/portal/${portalToken}` : null,
      cockpitUrl: `${this.deps.publicBaseUrl}/inbox?id=${escalation.id}`,
      externalRemoteUrl,
      isOffHours: envelope.offHoursActive,
      allowBarkCriticalOverride: envelope.allowBarkCriticalOverride,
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

    const [tenant] = await this.deps.db
      .select()
      .from(tenants)
      .where(eq(tenants.id, escalation.tenantId))
      .limit(1);
    if (!tenant) return;

    const secret = keyRow?.webhookSecretEnc
      ? decryptTenantSecret(keyRow.webhookSecretEnc, tenant.encryptedDek, this.deps.masterKekHex)
      : 'unsigned-local';

    const payload = projectToOwnerFacade(escalation, ownerDisplayName);
    await this.deps.scheduler.scheduleWebhook({
      tenantId: escalation.tenantId,
      escalationId: escalation.id,
      url,
      secret,
      payload,
    });
  }
}
