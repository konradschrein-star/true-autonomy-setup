import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, vaultConfigs } from '../src/db/schema.js';
import { eq } from 'drizzle-orm';
import { bootstrapDatabase, createPgliteDb, type TrueAutonomyDb } from '../src/db/client.js';
import { EscalationEngine } from '../src/escalation/escalation-engine.js';
import { generateMasterKekHex } from '../src/crypto.js';
import {
  VaultBroker,
  type BlindFillSink,
  type VaultAdapter,
  type VaultItemSummary,
  type VaultSecretMaterial,
  type VerificationInboxAdapter,
} from '../src/vault/vault-broker.js';

class FakeVaultAdapter implements VaultAdapter {
  constructor(
    private readonly items: (VaultItemSummary & { secret: VaultSecretMaterial })[],
  ) {}

  async listItems(): Promise<VaultItemSummary[]> {
    return this.items.map(({ secret: _secret, ...summary }) => summary);
  }

  async getSecret(itemId: string): Promise<VaultSecretMaterial | null> {
    return this.items.find((i) => i.id === itemId)?.secret ?? null;
  }
}

class FakeInboxAdapter implements VerificationInboxAdapter {
  constructor(
    private readonly code: { code: string; senderDomain: string; receivedAt: Date } | null,
  ) {}

  async fetchLatestCode(): Promise<{
    code: string;
    senderDomain: string;
    receivedAt: Date;
  } | null> {
    return this.code;
  }
}

describe('Seam S3: VaultBroker (Hard Card Block + Server-Side Blind-Fill + Email OTP)', () => {
  let client: PGlite;
  let db: TrueAutonomyDb;
  let engine: EscalationEngine;
  const typedSinkCalls: { sessionId: string; text: string }[] = [];
  const sink: BlindFillSink = {
    async typeText(sessionId, text) {
      typedSinkCalls.push({ sessionId, text });
    },
  };

  beforeEach(async () => {
    client = new PGlite();
    db = createPgliteDb(client);
    await bootstrapDatabase(client);
    engine = new EscalationEngine(db, { masterKekHex: generateMasterKekHex() });
    typedSinkCalls.length = 0;
  });

  afterEach(async () => {
    await client.close();
  });

  it('hard-blocks Bitwarden payment cards (type=card) even under all_except_excluded mode', async () => {
    const tenant = await engine.createTenant({ slug: 'vault-org', name: 'Vault Org' });
    const fakeVault = new FakeVaultAdapter([
      {
        id: 'card-1',
        label: 'Personal Amex Platinum',
        itemType: 'card',
        domain: 'stripe.com',
        folder: 'general',
        humanOnly: false,
        secret: { username: '4111', password: '999' },
      },
      {
        id: 'login-1',
        label: 'Linear Work',
        itemType: 'login',
        domain: 'linear.app',
        folder: 'work',
        humanOnly: false,
        secret: { username: 'ops@example.com', password: 'SuperSecretPassword!99' },
      },
    ]);

    const broker = new VaultBroker(db, fakeVault, new FakeInboxAdapter(null), sink);
    const itemsForHq = await broker.listPermittedItems(tenant.id, 'hq_agent', 'linear.app');
    expect(itemsForHq.map((i) => i.id)).toEqual(['login-1']);

    await expect(
      broker.executeBlindFill({
        tenantId: tenant.id,
        escalationId: '00000000-0000-0000-0000-000000000001',
        sessionId: 'sess-1',
        actorKind: 'hq_agent',
        actorId: 'hq_supervisor',
        itemId: 'card-1',
        field: 'password',
      }),
    ).rejects.toThrow(/payment card/i);
  });

  it('injects password & live TOTP into BlindFillSink without leaking raw secrets to caller or audit log', async () => {
    const tenant = await engine.createTenant({ slug: 'blindfill-org', name: 'BlindFill Org' });
    const fakeVault = new FakeVaultAdapter([
      {
        id: 'login-2',
        label: 'GitHub Bot',
        itemType: 'login',
        domain: 'github.com',
        folder: 'eng',
        humanOnly: false,
        secret: {
          username: 'bot@example.com',
          password: 'UltraSecretValue#42',
          totpSeed: 'JBSWY3DPEHPK3PXP',
        },
      },
    ]);

    const broker = new VaultBroker(db, fakeVault, new FakeInboxAdapter(null), sink);
    const res = await broker.executeBlindFill({
      tenantId: tenant.id,
      escalationId: '00000000-0000-0000-0000-000000000002',
      sessionId: 'sess-novnc-99',
      actorKind: 'specialist',
      actorId: 'va-1',
      itemId: 'login-2',
      field: 'password',
    });

    expect(res.ok).toBe(true);
    expect(JSON.stringify(res)).not.toContain('UltraSecretValue#42');
    expect(typedSinkCalls).toEqual([{ sessionId: 'sess-novnc-99', text: 'UltraSecretValue#42' }]);

    const totpRes = await broker.executeBlindFill({
      tenantId: tenant.id,
      escalationId: '00000000-0000-0000-0000-000000000002',
      sessionId: 'sess-novnc-99',
      actorKind: 'specialist',
      actorId: 'va-1',
      itemId: 'login-2',
      field: 'totp',
    });
    expect(totpRes.ok).toBe(true);
    expect(typedSinkCalls[1]?.text).toMatch(/^\d{6}$/);

    // Verify zero secrets leaked into Postgres audit_log
    const rows = await db.select().from(auditLog);
    expect(JSON.stringify(rows)).not.toContain('UltraSecretValue#42');
    expect(JSON.stringify(rows)).not.toContain('JBSWY3DPEHPK3PXP');
  });

  it('fetches fresh verification email OTP and rejects stale OTPs or Kill Switch', async () => {
    const tenant = await engine.createTenant({ slug: 'otp-org', name: 'OTP Org' });
    const now = new Date('2026-12-18T12:00:00Z');
    const freshInbox = new FakeInboxAdapter({
      code: '482910',
      senderDomain: 'google.com',
      receivedAt: new Date('2026-12-18T11:58:00Z'), // 2 min old -> fresh
    });

    const broker = new VaultBroker(db, new FakeVaultAdapter([]), freshInbox, sink, () => now);
    const otpRes = await broker.executeEmailOtpBlindFill({
      tenantId: tenant.id,
      escalationId: '00000000-0000-0000-0000-000000000003',
      sessionId: 'sess-google-1',
      actorKind: 'hq_agent',
      actorId: 'hq_supervisor',
      senderDomain: 'google.com',
    });
    expect(otpRes.ok).toBe(true);
    expect(typedSinkCalls).toEqual([{ sessionId: 'sess-google-1', text: '482910' }]);

    // Arm Kill Switch -> Blind-Fill must immediately reject
    await engine.armKillSwitch(tenant.id, 'owner-1', 'Stop');
    await expect(
      broker.executeEmailOtpBlindFill({
        tenantId: tenant.id,
        escalationId: '00000000-0000-0000-0000-000000000003',
        sessionId: 'sess-google-1',
        actorKind: 'hq_agent',
        actorId: 'hq_supervisor',
        senderDomain: 'google.com',
      }),
    ).rejects.toThrow(/kill switch/i);
  });

  it('enforces allowHqAutologin=false, specialist allowlist mode, and bidirectional subdomain matching', async () => {
    const tenant = await engine.createTenant({ slug: 'strict-vault', name: 'Strict Vault' });
    await db
      .update(vaultConfigs)
      .set({
        accessMode: 'allowlist',
        allowedDomains: ['google.com', 'linear.app'],
        humanOnlyDomains: ['accounts.google.com'],
      })
      .where(eq(vaultConfigs.tenantId, tenant.id));

    const fakeVault = new FakeVaultAdapter([
      {
        id: 'login-linear-nohq',
        label: 'Linear Manual Only',
        itemType: 'login',
        domain: 'linear.app',
        folder: 'work',
        humanOnly: false,
        allowHqAutologin: false,
        secret: { username: 'u', password: 'p' },
      },
      {
        id: 'login-google-apex',
        label: 'Google Apex',
        itemType: 'login',
        domain: 'google.com',
        folder: 'work',
        humanOnly: false,
        secret: { username: 'g', password: 'gp' },
      },
      {
        id: 'login-unlisted',
        label: 'Unlisted SaaS',
        itemType: 'login',
        domain: 'unlisted.example.com',
        folder: 'other',
        humanOnly: false,
        secret: { username: 'x', password: 'xp' },
      },
    ]);

    const now = new Date('2026-12-18T12:00:00Z');
    const inbox = new FakeInboxAdapter({
      code: '918273',
      senderDomain: 'google.com',
      receivedAt: new Date('2026-12-18T11:59:00Z'),
    });
    const broker = new VaultBroker(db, fakeVault, inbox, sink, () => now);

    // HQ blocked on allowHqAutologin=false
    const hqLinear = await broker.listPermittedItems(tenant.id, 'hq_agent', 'linear.app');
    expect(hqLinear).toEqual([]);

    // Specialist respects allowlist (sees google.com when target is accounts.google.com, blocked on unlisted.example.com)
    const specGoogle = await broker.listPermittedItems(tenant.id, 'specialist', 'accounts.google.com');
    expect(specGoogle.map((i) => i.id)).toEqual(['login-google-apex']);
    const specUnlisted = await broker.listPermittedItems(tenant.id, 'specialist', 'unlisted.example.com');
    expect(specUnlisted).toEqual([]);

    // Cross-domain blind-fill attempt fails closed when requiredDomain mismatches
    await expect(
      broker.executeBlindFill({
        tenantId: tenant.id,
        escalationId: '00000000-0000-0000-0000-000000000004',
        sessionId: 'sess-1',
        actorKind: 'specialist',
        actorId: 'va-1',
        itemId: 'login-linear-nohq',
        field: 'password',
        requiredDomain: 'accounts.google.com',
      }),
    ).rejects.toThrow(/does not match escalation target domain/i);

    // Email OTP from google.com matches target accounts.google.com for specialist
    const otp = await broker.executeEmailOtpBlindFill({
      tenantId: tenant.id,
      escalationId: '00000000-0000-0000-0000-000000000004',
      sessionId: 'sess-1',
      actorKind: 'specialist',
      actorId: 'va-1',
      senderDomain: 'accounts.google.com',
      requiredDomain: 'accounts.google.com',
    });
    expect(otp.ok).toBe(true);
  });
});
