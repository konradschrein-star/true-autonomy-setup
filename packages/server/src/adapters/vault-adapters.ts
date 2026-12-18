import {
  builtInVaultItems,
  decryptTenantSecret,
  domainsRelated,
  encryptTenantSecret,
  normalizeDomain,
  tenants,
  vaultConfigs,
  verificationInboxes,
  verificationOtps,
  type TrueAutonomyDb,
  type VaultAdapter,
  type VaultItemSummary,
  type VaultItemType,
  type VaultSecretMaterial,
  type VerificationCodeMatch,
  type VerificationInboxAdapter,
} from '@true-autonomy/core';
import { and, desc, eq, gte, lt } from 'drizzle-orm';
import { assertSafeOutboundUrl } from '../security/url-guard.js';

/**
 * Live Bitwarden / Vaultwarden adapter over `bw serve` (zero two-way sync!).
 * Maps Bitwarden `type = 3` strictly to `'card'` so VaultBroker permanently blocks it.
 */
export class BitwardenServeVaultAdapter implements VaultAdapter {
  constructor(
    private readonly endpointUrl: string,
    private readonly sessionToken: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private headers(): Record<string, string> {
    const hdrs: Record<string, string> = { Accept: 'application/json' };
    if (this.sessionToken.trim().length > 0) {
      hdrs.Authorization = `Bearer ${this.sessionToken}`;
    }
    return hdrs;
  }

  private mapType(bwType: number): VaultItemType {
    if (bwType === 1) return 'login';
    if (bwType === 2) return 'note';
    if (bwType === 3) return 'card';
    return 'identity';
  }

  private async loadFolderMap(base: string): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    try {
      const res = await this.fetchImpl(`${base}/list/object/folders`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return map;
      const json = (await res.json()) as {
        success?: boolean;
        data?: { data?: { id?: string | null; name?: string }[] };
      };
      if (json.success === false) return map;
      for (const f of json.data?.data ?? []) {
        if (f.id && f.name) map.set(f.id, f.name);
      }
    } catch {
      // Best-effort folder resolution; falls back to folderId
    }
    return map;
  }

  async listItems(): Promise<VaultItemSummary[]> {
    try {
      const base = this.endpointUrl.replace(/\/$/, '');
      const [res, folderMap] = await Promise.all([
        this.fetchImpl(`${base}/list/object/items`, {
          headers: this.headers(),
          signal: AbortSignal.timeout(8000),
        }),
        this.loadFolderMap(base),
      ]);
      if (!res.ok) {
        throw new Error(`Bitwarden bw serve list failed: HTTP ${res.status}`);
      }
      const json = (await res.json()) as {
        success?: boolean;
        message?: string;
        data?: {
          data?: {
            id: string;
            name: string;
            type: number;
            folderId?: string | null;
            login?: { uris?: { uri?: string }[] };
            fields?: { name?: string; value?: string }[];
          }[];
        };
      };
      if (json.success === false) {
        throw new Error(json.message ?? 'Bitwarden bw serve returned success=false.');
      }

      const rawItems = json.data?.data ?? [];
      return rawItems.map((item) => {
        let domain = '';
        for (const entry of item.login?.uris ?? []) {
          const uri = entry?.uri?.trim();
          if (!uri) continue;
          const normalized = normalizeDomain(uri);
          if (normalized) {
            domain = normalized;
            break;
          }
        }
        const humanOnlyField = item.fields?.some(
          (f) => f.name?.toLowerCase() === 'human_only' && f.value?.toLowerCase() === 'true',
        );
        const folderName = item.folderId ? (folderMap.get(item.folderId) ?? item.folderId) : 'default';
        return {
          id: item.id,
          label: item.name,
          itemType: this.mapType(item.type),
          domain,
          folder: folderName,
          humanOnly: Boolean(humanOnlyField),
        };
      });
    } catch (err) {
      throw new Error(
        `Bitwarden vault unreachable: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async getSecret(itemId: string): Promise<VaultSecretMaterial | null> {
    const base = this.endpointUrl.replace(/\/$/, '');
    try {
      const res = await this.fetchImpl(`${base}/object/item/${encodeURIComponent(itemId)}`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        success?: boolean;
        data?: {
          type?: number;
          login?: { username?: string; password?: string; totp?: string };
        };
      };
      if (json.success === false) return null;

      // Defense-in-depth card rejection at adapter level too
      if (json.data?.type === 3) {
        throw new Error('Payment cards are permanently blocked from Vault Blind-Fill.');
      }

      let liveTotpCode: string | undefined;
      if (json.data?.login?.totp) {
        try {
          const totpRes = await this.fetchImpl(
            `${base}/object/totp/${encodeURIComponent(itemId)}`,
            { headers: this.headers(), signal: AbortSignal.timeout(5000) },
          );
          if (totpRes.ok) {
            const totpJson = (await totpRes.json()) as { success?: boolean; data?: { data?: string } };
            if (totpJson.success !== false) {
              liveTotpCode = totpJson.data?.data;
            }
          }
        } catch {
          // Fall back to local TOTP computation if seed is standard base32 / otpauth://
        }
      }

      return {
        username: json.data?.login?.username,
        password: json.data?.login?.password,
        totpSeed: json.data?.login?.totp,
        liveTotpCode,
      };
    } catch (err) {
      if (err instanceof Error && /payment card/i.test(err.message)) throw err;
      return null;
    }
  }
}

/**
 * Built-in multi-tenant envelope-encrypted Vault adapter (AES-256-GCM).
 * Zero external sidecars required for SaaS tenants.
 */
export class BuiltInEncryptedVaultAdapter implements VaultAdapter {
  constructor(
    private readonly db: TrueAutonomyDb,
    private readonly masterKekHex: string,
  ) {}

  async listItems(tenantId: string): Promise<VaultItemSummary[]> {
    const rows = await this.db
      .select()
      .from(builtInVaultItems)
      .where(eq(builtInVaultItems.tenantId, tenantId));

    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      itemType: (r.itemType as VaultItemType) || 'login',
      domain: r.domain,
      folder: r.folder,
      humanOnly: r.humanOnly,
      allowHqAutologin: r.allowHqAutologin,
    }));
  }

  async getSecret(itemId: string, tenantId: string): Promise<VaultSecretMaterial | null> {
    const [tenant] = await this.db
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    if (!tenant) return null;

    const [row] = await this.db
      .select()
      .from(builtInVaultItems)
      .where(
        and(eq(builtInVaultItems.tenantId, tenantId), eq(builtInVaultItems.id, itemId)),
      )
      .limit(1);
    if (!row) return null;

    return {
      username: decryptTenantSecret(row.usernameEnc, tenant.encryptedDek, this.masterKekHex),
      password: decryptTenantSecret(row.passwordEnc, tenant.encryptedDek, this.masterKekHex),
      totpSeed: row.totpSeedEnc
        ? decryptTenantSecret(row.totpSeedEnc, tenant.encryptedDek, this.masterKekHex)
        : undefined,
    };
  }
}

/**
 * Dynamic per-tenant VaultAdapter router choosing Bitwarden (`bw serve`) or
 * Built-In Encrypted Vault based on the tenant's `vault_configs` row.
 */
export class TenantVaultAdapterRouter implements VaultAdapter {
  private readonly builtIn: BuiltInEncryptedVaultAdapter;

  constructor(
    private readonly db: TrueAutonomyDb,
    private readonly masterKekHex: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly allowLocalVaultBridge = true,
  ) {
    this.builtIn = new BuiltInEncryptedVaultAdapter(db, masterKekHex);
  }

  private async resolveAdapter(tenantId: string): Promise<VaultAdapter> {
    const [cfg] = await this.db
      .select()
      .from(vaultConfigs)
      .where(eq(vaultConfigs.tenantId, tenantId))
      .limit(1);

    if (cfg?.adapterKind === 'bitwarden_serve') {
      assertSafeOutboundUrl(cfg.endpointUrl, {
        allowPrivateTargets: this.allowLocalVaultBridge,
        label: 'Bitwarden endpointUrl',
      });
      const [tenant] = await this.db
        .select()
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      if (tenant) {
        const sessionToken = cfg.sessionSecretEnc
          ? decryptTenantSecret(cfg.sessionSecretEnc, tenant.encryptedDek, this.masterKekHex)
          : '';
        return new BitwardenServeVaultAdapter(cfg.endpointUrl, sessionToken, this.fetchImpl);
      }
    }

    return this.builtIn;
  }

  async listItems(tenantId: string): Promise<VaultItemSummary[]> {
    const adapter = await this.resolveAdapter(tenantId);
    return adapter.listItems(tenantId);
  }

  async getSecret(itemId: string, tenantId: string): Promise<VaultSecretMaterial | null> {
    const adapter = await this.resolveAdapter(tenantId);
    return adapter.getSecret(itemId, tenantId);
  }
}

// =============================================================================
// Verification Code Inbox (Inbound Forwarding Webhook with 5-minute TTL)
// =============================================================================

interface StoredVerificationOtp {
  tenantId: string;
  senderDomain: string;
  code: string;
  receivedAt: Date;
}

const OTP_PATTERNS: readonly RegExp[] = [
  /(?:code|otp|passcode|verification|pin)[^\d]{0,20}(\d{4,8})\b/i,
  /\b(\d{6})\b/,
];

export function extractVerificationCode(subject: string, textBody: string): string | null {
  const combined = `${subject}\n${textBody}`;
  for (const re of OTP_PATTERNS) {
    const match = combined.match(re);
    if (match?.[1]) return match[1];
  }
  return null;
}

export class PostgresVerificationInbox implements VerificationInboxAdapter {
  constructor(
    private readonly db: TrueAutonomyDb,
    private readonly masterKekHex: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async recordInboundEmail(params: {
    tenantId: string;
    fromEmail: string;
    subject: string;
    textBody: string;
    receivedAt?: Date;
  }): Promise<{ stored: boolean; codeFound: boolean; senderDomain: string }> {
    const rawDomain = (params.fromEmail.split('@')[1] ?? '').replace(/[>\s].*$/, '').trim().toLowerCase();
    const senderDomain = normalizeDomain(rawDomain);
    const code = extractVerificationCode(params.subject, params.textBody);
    if (!code) return { stored: false, codeFound: false, senderDomain };

    const [tenant] = await this.db
      .select()
      .from(tenants)
      .where(eq(tenants.id, params.tenantId))
      .limit(1);
    if (!tenant) return { stored: false, codeFound: false, senderDomain };

    const now = params.receivedAt ?? new Date();
    const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);

    await this.db.insert(verificationOtps).values({
      tenantId: params.tenantId,
      senderDomain,
      codeEnc: encryptTenantSecret(code, tenant.encryptedDek, this.masterKekHex),
      receivedAt: now,
      expiresAt,
    });

    // Opportunistically prune expired OTPs
    await this.db
      .delete(verificationOtps)
      .where(and(eq(verificationOtps.tenantId, params.tenantId), lt(verificationOtps.expiresAt, now)));

    return { stored: true, codeFound: true, senderDomain };
  }

  async fetchLatestCode(params: {
    tenantId: string;
    senderDomain?: string;
    since: Date;
  }): Promise<VerificationCodeMatch | null> {
    const [tenant] = await this.db
      .select()
      .from(tenants)
      .where(eq(tenants.id, params.tenantId))
      .limit(1);
    if (!tenant) return null;

    const wantedDomain = params.senderDomain ? normalizeDomain(params.senderDomain) : '';
    const rows = await this.db
      .select()
      .from(verificationOtps)
      .where(
        and(
          eq(verificationOtps.tenantId, params.tenantId),
          gte(verificationOtps.receivedAt, params.since),
        ),
      )
      .orderBy(desc(verificationOtps.receivedAt))
      .limit(20);

    for (const row of rows) {
      if (wantedDomain && !domainsRelated(row.senderDomain, wantedDomain)) {
        continue;
      }
      return {
        code: decryptTenantSecret(row.codeEnc, tenant.encryptedDek, this.masterKekHex),
        senderDomain: row.senderDomain,
        receivedAt: row.receivedAt,
      };
    }

    // Optional scoped Gmail read-only polling if tenant configured a `gmail_readonly` inbox
    const gmailInboxes = await this.db
      .select()
      .from(verificationInboxes)
      .where(
        and(
          eq(verificationInboxes.tenantId, params.tenantId),
          eq(verificationInboxes.adapterKind, 'gmail_readonly'),
        ),
      )
      .limit(1);

    const gmail = gmailInboxes[0];
    if (gmail?.credentialsEnc) {
      try {
        const creds = JSON.parse(
          decryptTenantSecret(gmail.credentialsEnc, tenant.encryptedDek, this.masterKekHex),
        ) as { accessToken?: string };
        if (creds.accessToken) {
          const safeGmailDomain =
            wantedDomain && /^[a-z0-9.-]+$/i.test(wantedDomain) ? wantedDomain : '';
          const q = safeGmailDomain ? `from:${safeGmailDomain} newer_than:5m` : 'newer_than:5m';
          const listRes = await this.fetchImpl(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=5&q=${encodeURIComponent(q)}`,
            {
              headers: { Authorization: `Bearer ${creds.accessToken}` },
              signal: AbortSignal.timeout(8000),
            },
          );
          if (listRes.ok) {
            const listJson = (await listRes.json()) as { messages?: { id: string }[] };
            for (const m of listJson.messages ?? []) {
              const msgRes = await this.fetchImpl(
                `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`,
                {
                  headers: { Authorization: `Bearer ${creds.accessToken}` },
                  signal: AbortSignal.timeout(8000),
                },
              );
              if (!msgRes.ok) continue;
              const msgJson = (await msgRes.json()) as {
                internalDate?: string;
                snippet?: string;
                payload?: { headers?: { name: string; value: string }[] };
              };
              const subj =
                msgJson.payload?.headers?.find((h) => h.name.toLowerCase() === 'subject')?.value ??
                '';
              const from =
                msgJson.payload?.headers?.find((h) => h.name.toLowerCase() === 'from')?.value ?? '';
              const code = extractVerificationCode(subj, msgJson.snippet ?? '');
              if (code) {
                const domainMatch = from.match(/@([a-z0-9.-]+)/i);
                const resolvedDomain = normalizeDomain(domainMatch?.[1] ?? safeGmailDomain);
                if (wantedDomain && resolvedDomain && !domainsRelated(resolvedDomain, wantedDomain)) {
                  continue;
                }
                return {
                  code,
                  senderDomain: resolvedDomain,
                  receivedAt: msgJson.internalDate
                    ? new Date(Number(msgJson.internalDate))
                    : new Date(),
                };
              }
            }
          }
        }
      } catch {
        // Fail closed silently if external Gmail token expired
      }
    }

    return null;
  }
}

export class InMemoryVerificationInbox implements VerificationInboxAdapter {
  private readonly entries: StoredVerificationOtp[] = [];

  recordInboundEmail(params: {
    tenantId: string;
    fromEmail: string;
    subject: string;
    textBody: string;
    receivedAt?: Date;
  }): { stored: boolean; codeFound: boolean } {
    const code = extractVerificationCode(params.subject, params.textBody);
    if (!code) return { stored: false, codeFound: false };

    const senderDomain = normalizeDomain(params.fromEmail.split('@')[1] ?? '');
    const now = params.receivedAt ?? new Date();
    this.entries.push({
      tenantId: params.tenantId,
      senderDomain,
      code,
      receivedAt: now,
    });
    this.pruneExpired(now);
    return { stored: true, codeFound: true };
  }

  async fetchLatestCode(params: {
    tenantId: string;
    senderDomain?: string;
    since: Date;
  }): Promise<VerificationCodeMatch | null> {
    this.pruneExpired(new Date());
    const wantedDomain = params.senderDomain ? normalizeDomain(params.senderDomain) : '';

    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i]!;
      if (entry.tenantId !== params.tenantId) continue;
      if (entry.receivedAt.getTime() < params.since.getTime()) continue;
      if (wantedDomain && !domainsRelated(entry.senderDomain, wantedDomain)) {
        continue;
      }
      return {
        code: entry.code,
        senderDomain: entry.senderDomain,
        receivedAt: entry.receivedAt,
      };
    }
    return null;
  }

  private pruneExpired(now: Date): void {
    const cutoff = now.getTime() - 10 * 60 * 1000;
    while (this.entries.length > 0 && this.entries[0]!.receivedAt.getTime() < cutoff) {
      this.entries.shift();
    }
  }
}
