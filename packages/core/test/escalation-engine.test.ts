import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendAuditEntry, verifyAuditChain } from '../src/audit/audit-ledger.js';
import { bootstrapDatabase, createPgliteDb, type TrueAutonomyDb } from '../src/db/client.js';
import { EscalationEngine } from '../src/escalation/escalation-engine.js';
import { generateMasterKekHex } from '../src/crypto.js';

describe('Seam S2: EscalationEngine (PGlite real Postgres)', () => {
  let client: PGlite;
  let db: TrueAutonomyDb;
  let engine: EscalationEngine;
  const masterKekHex = generateMasterKekHex();

  beforeEach(async () => {
    client = new PGlite();
    db = createPgliteDb(client);
    await bootstrapDatabase(client);
    engine = new EscalationEngine(db, { masterKekHex });
  });

  afterEach(async () => {
    await client.close();
  });

  it('enforces multi-tenant isolation and opaque Owner Facade projection', async () => {
    const tenantA = await engine.createTenant({
      slug: 'alex-ops',
      name: 'Alex Ops',
      ownerDisplayName: 'Alex',
    });
    const tenantB = await engine.createTenant({
      slug: 'other-co',
      name: 'Other Co',
      ownerDisplayName: 'Owner',
    });

    const keyA = await engine.createAgentApiKey(tenantA.id, 'claude-code');
    const keyB = await engine.createAgentApiKey(tenantB.id, 'other-agent');

    const created = await engine.submitOwnerRequest(tenantA.id, keyA.id, {
      idempotency_key: 'idem-opaque-001',
      kind: 'human_task',
      urgency: 'normal',
      summary: 'Solve CAPTCHA on Stripe partner portal',
      spend_estimate_cents: 0,
      irreversible: false,
      wait_seconds: 0,
    });

    // External facade shows ONLY owner_display_name + opaque status
    expect(created.reply.owner_name).toBe('Alex');
    expect(created.reply.status).toBe('waiting_for_owner');
    expect(JSON.stringify(created.reply)).not.toContain('specialist');
    expect(JSON.stringify(created.reply)).not.toContain('hq_agent');
    expect(JSON.stringify(created.reply)).not.toContain('policy_envelope');

    // Cross-tenant access fails closed (returns null)
    const crossTenant = await engine.getOwnerReply(tenantB.id, keyB.id, created.reply.request_id);
    expect(crossTenant).toBeNull();
  });

  it('deduplicates retries cleanly via idempotency_key', async () => {
    const tenant = await engine.createTenant({ slug: 'idem-org', name: 'Idem Org' });
    const key = await engine.createAgentApiKey(tenant.id, 'worker-1');

    const first = await engine.submitOwnerRequest(tenant.id, key.id, {
      idempotency_key: 'retry-key-123456',
      kind: 'approval',
      urgency: 'normal',
      summary: 'Approve $10 domain renewal',
      spend_estimate_cents: 1000,
      irreversible: false,
      wait_seconds: 0,
    });

    const second = await engine.submitOwnerRequest(tenant.id, key.id, {
      idempotency_key: 'retry-key-123456',
      kind: 'approval',
      urgency: 'normal',
      summary: 'Approve $10 domain renewal',
      spend_estimate_cents: 1000,
      irreversible: false,
      wait_seconds: 0,
    });

    expect(second.deduplicated).toBe(true);
    expect(second.reply.request_id).toBe(first.reply.request_id);
  });

  it('defeats split-spend bypass across consecutive escalations using rolling Postgres spend ledger', async () => {
    const tenant = await engine.createTenant({
      slug: 'budget-org',
      name: 'Budget Org',
      policyOverrides: {
        hqEnabled: false,
        vaSingleSpendCapCents: 5000, // $50 single
        vaDailySpendCapCents: 10000, // $100 daily
      },
    });
    const key = await engine.createAgentApiKey(tenant.id, 'worker-spend');

    // Five $40 escalations: #1 ($40) and #2 ($80) fit in VA cap; #3 ($120) must route to Owner!
    const results = [];
    for (let i = 1; i <= 3; i++) {
      const res = await engine.submitOwnerRequest(tenant.id, key.id, {
        idempotency_key: `split-spend-000${i}`,
        kind: 'approval',
        urgency: 'normal',
        summary: `Purchase batch #${i}`,
        spend_estimate_cents: 4000,
        irreversible: false,
        wait_seconds: 0,
      });
      results.push(res.escalation);
    }

    expect(results[0]!.assignedTier).toBe('specialist');
    expect(results[1]!.assignedTier).toBe('specialist');
    expect(results[2]!.assignedTier).toBe('owner');
    expect(results[2]!.status).toBe('awaiting_owner');
  });

  it('enforces monotonic confinement when HQ tries to violate PolicyEnvelope', async () => {
    const tenant = await engine.createTenant({
      slug: 'confine-org',
      name: 'Confine Org',
      policyOverrides: {
        hqEnabled: true,
        hqSingleSpendCapCents: 1000,
        hqDailySpendCapCents: 2000,
      },
    });
    const key = await engine.createAgentApiKey(tenant.id, 'worker-hq');

    const { escalation } = await engine.submitOwnerRequest(tenant.id, key.id, {
      idempotency_key: 'hq-confine-001',
      kind: 'approval',
      urgency: 'normal',
      summary: 'Confirm routine campaign step',
      spend_estimate_cents: 500,
      irreversible: false,
      wait_seconds: 0,
    });
    expect(escalation.assignedTier).toBe('hq_agent');

    // HQ tries to commit $500 (50000c) above policy maxSpendCents -> rejected & escalated!
    const clamped = await engine.applyHqDecision(tenant.id, escalation.id, {
      action: 'resolve',
      directiveType: 'approved',
      message: 'Approved huge amount',
      committedSpendCents: 500000,
    });

    expect(clamped.escalatedDueToPolicyViolation).toBe(true);
    expect(clamped.escalation.status).toBe('awaiting_owner');
    expect(clamped.escalation.assignedTier).toBe('owner');
  });

  it('handles Specialist Handback re-validation and revokes attached remote session', async () => {
    const tenant = await engine.createTenant({
      slug: 'handback-org',
      name: 'Handback Org',
      ownerDisplayName: 'Alex',
    });
    const key = await engine.createAgentApiKey(tenant.id, 'worker-captcha');
    const specialist = await engine.createSpecialist(tenant.id, {
      displayName: 'Alex VA',
      email: 'alex@example.com',
      trustTier: 'vetted_contractor',
      skills: ['captcha'],
      maxSpendCents: 5000,
    });

    const { escalation, remoteSession } = await engine.submitOwnerRequest(tenant.id, key.id, {
      idempotency_key: 'captcha-handback-001',
      kind: 'human_task',
      urgency: 'normal',
      summary: 'Solve CAPTCHA on vendor site',
      spend_estimate_cents: 0,
      irreversible: false,
      remote_session: {
        mode: 'novnc',
        rfb_host: '127.0.0.1',
        rfb_port: 16001,
      },
      wait_seconds: 0,
    });
    expect(remoteSession).not.toBeNull();

    await engine.assignSpecialist(tenant.id, escalation.id, specialist.id);

    const handback = await engine.submitSpecialistHandback(tenant.id, escalation.id, specialist.id, {
      directiveType: 'handled_externally_resume',
      message: 'CAPTCHA solved, you are logged in now.',
      reportedSpendCents: 0,
    });

    expect(handback.escalation.status).toBe('resolved_for_agent');
    expect(handback.revokedSessionIds).toEqual([remoteSession!.id]);

    const reply = await engine.getOwnerReply(tenant.id, key.id, escalation.id);
    expect(reply?.status).toBe('directive_ready');
    expect(reply?.owner_name).toBe('Alex');
    expect(reply?.directive?.type).toBe('handled_externally_resume');
    expect(reply?.directive?.message).toBe('CAPTCHA solved, you are logged in now.');
  });

  it('arms Global Kill Switch: halts all open escalations, revokes all remote sessions, blocks new calls, and keeps audit chain valid', async () => {
    const tenant = await engine.createTenant({
      slug: 'kill-org',
      name: 'Kill Org',
      ownerDisplayName: 'Alex',
    });
    const key = await engine.createAgentApiKey(tenant.id, 'worker-kill');

    const { escalation, remoteSession } = await engine.submitOwnerRequest(tenant.id, key.id, {
      idempotency_key: 'pre-kill-0001',
      kind: 'human_task',
      urgency: 'high',
      summary: 'Active browser session waiting for human',
      spend_estimate_cents: 0,
      irreversible: false,
      remote_session: {
        mode: 'novnc',
        rfb_host: '127.0.0.1',
        rfb_port: 16002,
      },
      wait_seconds: 0,
    });

    const killResult = await engine.armKillSwitch(tenant.id, 'owner-1', 'Emergency stop test');
    expect(killResult.haltedEscalationIds).toContain(escalation.id);
    expect(killResult.revokedSessionIds).toContain(remoteSession!.id);

    const existingReply = await engine.getOwnerReply(tenant.id, key.id, escalation.id);
    expect(existingReply?.status).toBe('directive_ready');
    expect(existingReply?.directive?.type).toBe('terminate_task');

    // Subsequent calls while armed immediately halt
    const whileArmed = await engine.submitOwnerRequest(tenant.id, key.id, {
      idempotency_key: 'during-kill-0002',
      kind: 'clarification',
      urgency: 'normal',
      summary: 'Can I continue working?',
      spend_estimate_cents: 0,
      irreversible: false,
      wait_seconds: 0,
    });
    expect(whileArmed.reply.status).toBe('directive_ready');
    expect(whileArmed.reply.directive?.type).toBe('terminate_task');

    // Hash-chained audit log verifies with zero breaks (3 entries: req1, kill_switch, req2)
    const chainCheck = await verifyAuditChain(db, tenant.id);
    expect(chainCheck.valid).toBe(true);
    expect(chainCheck.checkedEntries).toBe(3);

    // Tampering with a single audit payload breaks the chain deterministically
    await client.exec(`UPDATE audit_log SET payload_json = '{"tampered":true}'::jsonb WHERE seq = 1`);
    const tamperedCheck = await verifyAuditChain(db, tenant.id);
    expect(tamperedCheck.valid).toBe(false);
    expect(tamperedCheck.brokenAtSeq).toBe(1);
  });

  it('prevents in-flight HQ decision from overwriting Kill Switch halt and keeps concurrent audit chain intact', async () => {
    const tenant = await engine.createTenant({
      slug: 'race-org',
      name: 'Race Org',
      policyOverrides: { hqEnabled: true },
    });
    const key = await engine.createAgentApiKey(tenant.id, 'worker-race');

    const { escalation } = await engine.submitOwnerRequest(tenant.id, key.id, {
      idempotency_key: 'inflight-hq-kill-1',
      kind: 'approval',
      urgency: 'normal',
      summary: 'Routine approval while Kill Switch gets armed',
      spend_estimate_cents: 0,
      irreversible: false,
      wait_seconds: 0,
    });
    expect(escalation.status).toBe('hq_acting');

    // Owner arms Kill Switch while HQ is still computing
    await engine.armKillSwitch(tenant.id, 'owner-1', 'Emergency stop');

    // Late HQ resolution MUST be ignored and NEVER overwrite halted_by_kill_switch
    const lateHq = await engine.applyHqDecision(tenant.id, escalation.id, {
      action: 'resolve',
      directiveType: 'approved',
      message: 'Approved late',
    });
    expect(lateHq.ignored).toBe(true);
    expect(lateHq.escalation.status).toBe('halted_by_kill_switch');
    expect(lateHq.escalation.directiveType).toBe('terminate_task');

    // Concurrent audit log appends stay strictly serialized and pass verifyAuditChain
    await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        appendAuditEntry(db, {
          tenantId: tenant.id,
          eventType: `concurrent.event.${idx}`,
          actorKind: 'system',
          actorId: 'test',
          payload: { idx },
        }),
      ),
    );
    const verify = await verifyAuditChain(db, tenant.id);
    expect(verify.valid).toBe(true);
    expect(verify.checkedEntries).toBe(12);
  });

  it('holds unassigned ad-hoc portal handback for Owner review instead of resolving as Owner', async () => {
    const tenant = await engine.createTenant({ slug: 'adhoc-org', name: 'AdHoc Org' });
    const key = await engine.createAgentApiKey(tenant.id, 'worker-adhoc');

    const { escalation } = await engine.submitOwnerRequest(tenant.id, key.id, {
      idempotency_key: 'adhoc-portal-001',
      kind: 'human_task',
      urgency: 'normal',
      summary: 'Solve CAPTCHA via shared portal link',
      spend_estimate_cents: 0,
      irreversible: false,
      remote_session: { mode: 'novnc', rfb_host: '127.0.0.1', rfb_port: 16011 },
      wait_seconds: 0,
    });

    const res = await engine.submitAdHocPortalHandback(tenant.id, escalation.id, {
      directiveType: 'approved',
      message: 'Done from unassigned link',
    });
    expect(res.escalation.status).toBe('awaiting_owner');
    expect(res.escalation.assignedTier).toBe('owner');
    expect(res.escalation.resolvedAt).toBeNull();
  });
});
