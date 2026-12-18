import { asc, desc, eq, sql } from 'drizzle-orm';
import { scrubSecrets, sha256Hex } from '../crypto.js';
import type { TrueAutonomyDb } from '../db/client.js';
import { auditLog } from '../db/schema.js';

const GENESIS_HASH = '0'.repeat(64);
const tenantAuditLocks = new Map<string, Promise<void>>();

async function withTenantAuditLock<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  const prev = tenantAuditLocks.get(tenantId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.catch(() => {}).then(() => current);
  tenantAuditLocks.set(tenantId, chained);

  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (tenantAuditLocks.get(tenantId) === chained) {
      tenantAuditLocks.delete(tenantId);
    }
  }
}

function canonicalStringify(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') {
    return JSON.stringify(obj);
  }
  if (Array.isArray(obj)) {
    return `[${obj.map(canonicalStringify).join(',')}]`;
  }
  const entries = Object.entries(obj as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(',')}}`;
}

function computeEntryHash(input: {
  prevHash: string;
  tenantId: string;
  eventType: string;
  actorKind: string;
  actorId: string;
  payload: Record<string, unknown>;
}): string {
  const preimage = [
    input.prevHash,
    input.tenantId,
    input.eventType,
    input.actorKind,
    input.actorId,
    canonicalStringify(input.payload),
  ].join('|');
  return sha256Hex(preimage);
}

export interface AppendAuditInput {
  tenantId: string;
  escalationId?: string | null;
  eventType: string;
  actorKind: 'worker' | 'policy_gate' | 'hq_agent' | 'specialist' | 'owner' | 'system';
  actorId: string;
  payload?: Record<string, unknown>;
}

/**
 * Appends a secret-scrubbed, SHA-256 hash-chained audit record for a tenant.
 * Serialized per tenant (in-process lock + Postgres advisory transaction lock)
 * so concurrent writes can never fork or corrupt prev_hash.
 */
export async function appendAuditEntry(
  db: TrueAutonomyDb,
  input: AppendAuditInput,
): Promise<{ seq: number; entryHash: string }> {
  const safePayload = scrubSecrets(input.payload ?? {});

  return withTenantAuditLock(input.tenantId, async () => {
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${input.tenantId}))`);

      const previous = await tx
        .select({ entryHash: auditLog.entryHash })
        .from(auditLog)
        .where(eq(auditLog.tenantId, input.tenantId))
        .orderBy(desc(auditLog.seq))
        .limit(1);

      const prevHash = previous[0]?.entryHash ?? GENESIS_HASH;
      const entryHash = computeEntryHash({
        prevHash,
        tenantId: input.tenantId,
        eventType: input.eventType,
        actorKind: input.actorKind,
        actorId: input.actorId,
        payload: safePayload,
      });

      const inserted = await tx
        .insert(auditLog)
        .values({
          tenantId: input.tenantId,
          escalationId: input.escalationId ?? null,
          eventType: input.eventType,
          actorKind: input.actorKind,
          actorId: input.actorId,
          payloadJson: safePayload,
          prevHash,
          entryHash,
        })
        .returning({ seq: auditLog.seq, entryHash: auditLog.entryHash });

      return inserted[0]!;
    });
  });
}

export interface AuditChainVerification {
  valid: boolean;
  checkedEntries: number;
  brokenAtSeq?: number;
  reason?: string;
}

/**
 * Verifies every entry in a tenant's append-only audit chain against tamper or deletion.
 */
export async function verifyAuditChain(
  db: TrueAutonomyDb,
  tenantId: string,
): Promise<AuditChainVerification> {
  const rows = await db
    .select()
    .from(auditLog)
    .where(eq(auditLog.tenantId, tenantId))
    .orderBy(asc(auditLog.seq));

  let expectedPrev = GENESIS_HASH;
  for (const row of rows) {
    if (row.prevHash !== expectedPrev) {
      return {
        valid: false,
        checkedEntries: rows.length,
        brokenAtSeq: row.seq,
        reason: `prev_hash mismatch at seq ${row.seq}`,
      };
    }

    const recomputed = computeEntryHash({
      prevHash: row.prevHash,
      tenantId: row.tenantId,
      eventType: row.eventType,
      actorKind: row.actorKind,
      actorId: row.actorId,
      payload: row.payloadJson,
    });

    if (recomputed !== row.entryHash) {
      return {
        valid: false,
        checkedEntries: rows.length,
        brokenAtSeq: row.seq,
        reason: `entry_hash mismatch at seq ${row.seq} (payload tampered)`,
      };
    }

    expectedPrev = row.entryHash;
  }

  return { valid: true, checkedEntries: rows.length };
}
