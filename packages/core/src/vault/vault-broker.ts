import { eq } from 'drizzle-orm';
import { appendAuditEntry } from '../audit/audit-ledger.js';
import type { ResolutionTier, VaultAccessMode } from '../contracts.js';
import { generateTotpCode } from '../crypto.js';
import type { TrueAutonomyDb } from '../db/client.js';
import { tenants, vaultConfigs, verificationInboxes } from '../db/schema.js';
import { domainMatches, domainsRelated, normalizeDomain } from '../policy/policy-gate.js';

export type VaultItemType = 'login' | 'note' | 'card' | 'identity';

export interface VaultItemSummary {
  id: string;
  label: string;
  itemType: VaultItemType;
  domain: string;
  folder: string;
  humanOnly: boolean;
  allowHqAutologin?: boolean;
}

export interface VaultSecretMaterial {
  username?: string;
  password?: string;
  totpSeed?: string;
  liveTotpCode?: string;
}

export interface VaultAdapter {
  listItems(tenantId: string): Promise<VaultItemSummary[]>;
  getSecret(itemId: string, tenantId: string): Promise<VaultSecretMaterial | null>;
}

export interface VerificationCodeMatch {
  code: string;
  senderDomain: string;
  receivedAt: Date;
}

export interface VerificationInboxAdapter {
  fetchLatestCode(params: {
    tenantId: string;
    senderDomain?: string;
    since: Date;
  }): Promise<VerificationCodeMatch | null>;
}

export interface BlindFillSink {
  typeText(sessionId: string, text: string): Promise<void>;
}

export type BlindFillField = 'username' | 'password' | 'totp';

function domainMatchesList(domain: string, list: readonly string[]): boolean {
  return domainMatches(domain, list);
}

function folderMatchesList(folder: string, list: readonly string[]): boolean {
  const clean = folder.trim().toLowerCase();
  if (!clean) return false;
  return list.some((entry) => entry.trim().toLowerCase() === clean);
}

/**
 * Deep module governing Vault access policies, hard payment-card blocking,
 * live RFC 6238 TOTP generation, verification OTP retrieval, and server-side Blind-Fill.
 */
export class VaultBroker {
  constructor(
    private readonly db: TrueAutonomyDb,
    private readonly vault: VaultAdapter,
    private readonly inbox: VerificationInboxAdapter,
    private readonly sink: BlindFillSink,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async loadContext(tenantId: string) {
    const [tenant] = await this.db
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    if (!tenant) throw new Error(`Tenant "${tenantId}" not found.`);

    const [cfg] = await this.db
      .select()
      .from(vaultConfigs)
      .where(eq(vaultConfigs.tenantId, tenantId))
      .limit(1);

    return {
      tenant,
      accessMode: (cfg?.accessMode as VaultAccessMode) ?? 'all_except_excluded',
      allowedFolders: cfg?.allowedFolders ?? [],
      excludedFolders: cfg?.excludedFolders ?? [],
      allowedDomains: cfg?.allowedDomains ?? [],
      excludedDomains: cfg?.excludedDomains ?? [],
      humanOnlyDomains: cfg?.humanOnlyDomains ?? ['accounts.google.com'],
    };
  }

  private assertItemPermitted(
    item: VaultItemSummary,
    actorKind: ResolutionTier,
    ctx: Awaited<ReturnType<VaultBroker['loadContext']>>,
  ): void {
    // Hard Invariant: Payment Cards (Bitwarden type = 3) are NEVER exposed to automated or VA Blind-Fill.
    if (item.itemType === 'card') {
      throw new Error('Payment cards are permanently blocked from Vault Blind-Fill.');
    }

    if (actorKind === 'owner') return;

    if (folderMatchesList(item.folder, ctx.excludedFolders)) {
      throw new Error(`Vault folder "${item.folder}" is excluded by policy.`);
    }
    if (domainMatchesList(item.domain, ctx.excludedDomains)) {
      throw new Error(`Vault domain "${item.domain}" is excluded by policy.`);
    }

    if (ctx.accessMode === 'allowlist') {
      const folderOk = folderMatchesList(item.folder, ctx.allowedFolders);
      const domainOk = domainMatchesList(item.domain, ctx.allowedDomains);
      if (!folderOk && !domainOk) {
        throw new Error(`Vault item "${item.label}" is not in the tenant allowlist.`);
      }
    }

    if (actorKind === 'hq_agent') {
      if (item.allowHqAutologin === false) {
        throw new Error(`Vault item "${item.label}" does not allow Tier 1 HQ autologin.`);
      }
      if (item.humanOnly || domainMatchesList(item.domain, ctx.humanOnlyDomains)) {
        throw new Error(`Vault item "${item.label}" is restricted to human tiers.`);
      }
    }
  }

  async listPermittedItems(
    tenantId: string,
    actorKind: ResolutionTier,
    targetDomain?: string,
  ): Promise<VaultItemSummary[]> {
    const ctx = await this.loadContext(tenantId);
    if (ctx.tenant.killSwitchActive) {
      return [];
    }

    const all = await this.vault.listItems(tenantId);
    const filterDomain = targetDomain ? normalizeDomain(targetDomain) : '';

    return all.filter((item) => {
      if (filterDomain && !domainsRelated(item.domain, filterDomain)) {
        return false;
      }
      try {
        this.assertItemPermitted(item, actorKind, ctx);
        return true;
      } catch {
        return false;
      }
    });
  }

  /**
   * Injects a single credential field directly into an active Managed noVNC session
   * without returning the plaintext secret to the caller or logging it.
   */
  async executeBlindFill(params: {
    tenantId: string;
    escalationId: string;
    sessionId: string;
    actorKind: ResolutionTier;
    actorId: string;
    itemId: string;
    field: BlindFillField;
    requiredDomain?: string;
  }): Promise<{ ok: true; itemId: string; itemLabel: string; field: BlindFillField }> {
    const ctx = await this.loadContext(params.tenantId);
    if (ctx.tenant.killSwitchActive) {
      throw new Error('Kill Switch is active; Blind-Fill blocked.');
    }

    const items = await this.vault.listItems(params.tenantId);
    const item = items.find((i) => i.id === params.itemId);
    if (!item) {
      throw new Error(`Vault item "${params.itemId}" not found.`);
    }

    this.assertItemPermitted(item, params.actorKind, ctx);

    if (
      params.actorKind !== 'owner' &&
      params.requiredDomain &&
      !domainsRelated(item.domain, params.requiredDomain)
    ) {
      throw new Error(
        `Vault item domain "${item.domain}" does not match escalation target domain "${params.requiredDomain}".`,
      );
    }

    const secret = await this.vault.getSecret(item.id, params.tenantId);
    if (!secret) {
      throw new Error(`Secret material unavailable for item "${item.id}".`);
    }

    let textToInject = '';
    if (params.field === 'username') {
      if (!secret.username) throw new Error('Item has no username.');
      textToInject = secret.username;
    } else if (params.field === 'password') {
      if (!secret.password) throw new Error('Item has no password.');
      textToInject = secret.password;
    } else if (params.field === 'totp') {
      if (secret.liveTotpCode) {
        textToInject = secret.liveTotpCode;
      } else if (secret.totpSeed) {
        textToInject = generateTotpCode(secret.totpSeed, this.now().getTime()).code;
      } else {
        throw new Error('Item has no TOTP configured.');
      }
    }

    await this.sink.typeText(params.sessionId, textToInject);

    await appendAuditEntry(this.db, {
      tenantId: params.tenantId,
      escalationId: params.escalationId,
      eventType: 'vault.blind_fill',
      actorKind: params.actorKind,
      actorId: params.actorId,
      payload: {
        sessionId: params.sessionId,
        itemId: item.id,
        itemLabel: item.label,
        domain: item.domain,
        field: params.field,
      },
    });

    return {
      ok: true,
      itemId: item.id,
      itemLabel: item.label,
      field: params.field,
    };
  }

  async executeEmailOtpBlindFill(params: {
    tenantId: string;
    escalationId: string;
    sessionId: string;
    actorKind: ResolutionTier;
    actorId: string;
    senderDomain?: string;
    requiredDomain?: string;
    maxAgeSeconds?: number;
  }): Promise<{ ok: true; senderDomain: string; receivedAt: string }> {
    const ctx = await this.loadContext(params.tenantId);
    if (ctx.tenant.killSwitchActive) {
      throw new Error('Kill Switch is active; Email OTP Blind-Fill blocked.');
    }

    if (params.actorKind !== 'owner' && params.requiredDomain) {
      if (domainMatchesList(params.requiredDomain, ctx.excludedDomains)) {
        throw new Error(`Email OTP for excluded domain "${params.requiredDomain}" is blocked.`);
      }
      if (
        params.actorKind === 'hq_agent' &&
        domainMatchesList(params.requiredDomain, ctx.humanOnlyDomains)
      ) {
        throw new Error(`Email OTP for human-only domain "${params.requiredDomain}" is restricted.`);
      }
      if (params.senderDomain && !domainsRelated(params.senderDomain, params.requiredDomain)) {
        throw new Error(
          `Requested OTP sender domain "${params.senderDomain}" does not match escalation target domain "${params.requiredDomain}".`,
        );
      }
    }

    const inboxes = await this.db
      .select()
      .from(verificationInboxes)
      .where(eq(verificationInboxes.tenantId, params.tenantId));

    const configuredMaxAge = inboxes.reduce<number | null>((min, inbox) => {
      if (inbox.maxAgeSeconds > 0 && (min === null || inbox.maxAgeSeconds < min)) {
        return inbox.maxAgeSeconds;
      }
      return min;
    }, null);

    const maxAgeSec = params.maxAgeSeconds ?? configuredMaxAge ?? 300;
    const now = this.now();
    const since = new Date(now.getTime() - maxAgeSec * 1000);

    const effectiveSenderFilter = params.senderDomain ?? params.requiredDomain;
    const match = await this.inbox.fetchLatestCode({
      tenantId: params.tenantId,
      senderDomain: effectiveSenderFilter,
      since,
    });

    if (!match) {
      throw new Error('No recent verification code found in configured inbox.');
    }

    if (now.getTime() - match.receivedAt.getTime() > maxAgeSec * 1000) {
      throw new Error('Latest verification code is too old and rejected fail-closed.');
    }

    const allowedSenders = inboxes.flatMap((i) => i.allowedSenderDomains ?? []);
    if (allowedSenders.length > 0 && !domainMatchesList(match.senderDomain, allowedSenders)) {
      throw new Error(`OTP sender domain "${match.senderDomain}" is not in allowedSenderDomains.`);
    }

    if (params.actorKind !== 'owner') {
      if (domainMatchesList(match.senderDomain, ctx.excludedDomains)) {
        throw new Error(`OTP sender domain "${match.senderDomain}" is excluded by vault policy.`);
      }
      if (
        params.actorKind === 'hq_agent' &&
        domainMatchesList(match.senderDomain, ctx.humanOnlyDomains)
      ) {
        throw new Error(`OTP sender domain "${match.senderDomain}" is restricted to human tiers.`);
      }
      if (params.requiredDomain && !domainsRelated(match.senderDomain, params.requiredDomain)) {
        throw new Error(
          `Matched OTP sender "${match.senderDomain}" does not match target domain "${params.requiredDomain}".`,
        );
      }
    }

    await this.sink.typeText(params.sessionId, match.code);

    await appendAuditEntry(this.db, {
      tenantId: params.tenantId,
      escalationId: params.escalationId,
      eventType: 'inbox.otp_blind_fill',
      actorKind: params.actorKind,
      actorId: params.actorId,
      payload: {
        sessionId: params.sessionId,
        senderDomain: match.senderDomain,
        receivedAt: match.receivedAt.toISOString(),
      },
    });

    return {
      ok: true,
      senderDomain: match.senderDomain,
      receivedAt: match.receivedAt.toISOString(),
    };
  }
}
