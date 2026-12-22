import { describe, expect, it } from 'vitest';
import type {
  ContactOwnerInput,
  RollingSpendSnapshot,
  TenantPolicySettings,
} from '../src/contracts.js';
import { generateTotpCode, generateWrappedTenantDek } from '../src/crypto.js';
import {
  checkMonotonicConfinement,
  evaluateHandback,
  evaluatePolicyGate,
  isStrictHumanOnlyTask,
} from '../src/policy/policy-gate.js';
import { estimateRunPodMonthlyCost } from '../src/runpod-profiles.js';

function baseSettings(
  overrides: Partial<TenantPolicySettings> = {},
): TenantPolicySettings {
  return {
    killSwitchActive: false,
    hqEnabled: true,
    hqCanActOnScreen: true,
    hqCanBlindFillVault: true,
    hqSingleSpendCapCents: 2000,
    hqDailySpendCapCents: 5000,
    vaSingleSpendCapCents: 10000,
    vaDailySpendCapCents: 25000,
    allowUnmanagedLinksForVa: false,
    defaultTtlSeconds: 3600,
    offHours: {
      enabled: false,
      timezone: 'Europe/Berlin',
      windows: [{ days: [0, 1, 2, 3, 4, 5, 6], startHHMM: '22:00', endHHMM: '08:00' }],
      strictSleep: false,
    },
    vaultAccessMode: 'all_except_excluded',
    vaultAllowedDomains: [],
    vaultExcludedDomains: ['paypal.com'],
    vaultHumanOnlyDomains: ['accounts.google.com', 'chase.com'],
    rules: [],
    ...overrides,
  };
}

function baseSpend(
  overrides: Partial<RollingSpendSnapshot> = {},
): RollingSpendSnapshot {
  return {
    hqDailySpentCents: 0,
    vaDailySpentCents: 0,
    ...overrides,
  };
}

function baseRequest(
  overrides: Partial<ContactOwnerInput> = {},
): ContactOwnerInput {
  return {
    idempotency_key: 'req-00000001',
    kind: 'approval',
    urgency: 'normal',
    summary: 'Confirm continuing export of analytics CSV',
    spend_estimate_cents: 0,
    irreversible: false,
    wait_seconds: 20,
    ...overrides,
  };
}

describe('Seam S1: Deterministic PolicyGate', () => {
  it('halts immediately when Kill Switch is active regardless of request kind', () => {
    const env = evaluatePolicyGate(
      baseRequest({ kind: 'clarification', urgency: 'critical' }),
      baseSettings({ killSwitchActive: true }),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );

    expect(env.killSwitchHalted).toBe(true);
    expect(env.allowedTiers).toEqual([]);
    expect(env.startingTier).toBeNull();
    expect(env.allowedDirectives).toEqual(['terminate_task']);
    expect(env.allowHqScreenAction).toBe(false);
    expect(env.allowHqBlindFill).toBe(false);
  });

  it('allows Tier 1 HQ Supervisor for routine low-risk approval within caps', () => {
    const env = evaluatePolicyGate(
      baseRequest({ spend_estimate_cents: 1000 }),
      baseSettings(),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );

    expect(env.killSwitchHalted).toBe(false);
    expect(env.startingTier).toBe('hq_agent');
    expect(env.allowedTiers).toEqual(['hq_agent', 'specialist', 'owner']);
    expect(env.allowHqScreenAction).toBe(true);
  });

  it('deterministically routes CAPTCHAs (human_task) and Passkeys away from HQ Supervisor', () => {
    const captchaEnv = evaluatePolicyGate(
      baseRequest({
        kind: 'human_task',
        summary: 'Solve CAPTCHA on vendor onboarding form',
      }),
      baseSettings(),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );

    expect(captchaEnv.allowedTiers).toEqual(['specialist', 'owner']);
    expect(captchaEnv.startingTier).toBe('specialist');
    expect(captchaEnv.allowHqScreenAction).toBe(false);
    expect(captchaEnv.allowHqBlindFill).toBe(false);

    const passkeyEnv = evaluatePolicyGate(
      baseRequest({
        kind: 'login_required',
        summary: 'Passkey verification required for GitHub org settings',
        login_context: { target_domain: 'github.com', provider: 'passkey' },
      }),
      baseSettings(),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );

    expect(passkeyEnv.allowedTiers).toEqual(['owner']);
    expect(passkeyEnv.startingTier).toBe('owner');
    expect(passkeyEnv.allowHqBlindFill).toBe(false);
  });

  it('defeats split-spend bypass via rolling daily spend ledger', () => {
    // HQ daily cap is 5000 ($50). Already spent 4500 ($45), requesting 1000 ($10) -> bars HQ.
    const envOverHq = evaluatePolicyGate(
      baseRequest({ spend_estimate_cents: 1000 }),
      baseSettings({ hqDailySpendCapCents: 5000, vaDailySpendCapCents: 10000 }),
      baseSpend({ hqDailySpentCents: 4500, vaDailySpentCents: 4500 }),
      new Date('2026-12-18T12:00:00Z'),
    );
    expect(envOverHq.allowedTiers).toEqual(['specialist', 'owner']);
    expect(envOverHq.startingTier).toBe('specialist');

    // VA daily cap is 10000 ($100). Already spent 9500 ($95), requesting 1000 ($10) -> forces Owner.
    const envOverVa = evaluatePolicyGate(
      baseRequest({ spend_estimate_cents: 1000 }),
      baseSettings({ hqDailySpendCapCents: 5000, vaDailySpendCapCents: 10000 }),
      baseSpend({ hqDailySpentCents: 5000, vaDailySpentCents: 9500 }),
      new Date('2026-12-18T12:00:00Z'),
    );
    expect(envOverVa.allowedTiers).toEqual(['owner']);
    expect(envOverVa.startingTier).toBe('owner');
  });

  it('bars HQ Supervisor on irreversible commitments and routes to Owner', () => {
    const env = evaluatePolicyGate(
      baseRequest({
        summary: 'Sign annual enterprise SaaS agreement',
        irreversible: true,
      }),
      baseSettings(),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );

    expect(env.allowedTiers).toEqual(['owner']);
    expect(env.startingTier).toBe('owner');
    expect(env.allowHqScreenAction).toBe(false);
  });

  it('handles Agent Refusal as first-class flow barring HQ override', () => {
    const env = evaluatePolicyGate(
      baseRequest({
        kind: 'refusal',
        summary: 'Refusing to delete production billing records',
        refusal_reason: 'Action appears destructive and unverified',
      }),
      baseSettings(),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );

    expect(env.allowedTiers).toEqual(['owner']);
    expect(env.startingTier).toBe('owner');
    expect(env.allowedDirectives).not.toContain('approved');
    expect(env.allowedDirectives).toEqual([
      'handled_externally_resume',
      'resume_with_instructions',
      'terminate_task',
      'refusal_upheld',
    ]);
  });

  it('enforces vault domain rules: permits non-excluded login for HQ, blocks human_only_domains', () => {
    const allowedLogin = evaluatePolicyGate(
      baseRequest({
        kind: 'login_required',
        summary: 'Log into Linear workspace',
        login_context: { target_domain: 'linear.app', provider: 'password_totp' },
      }),
      baseSettings(),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );
    expect(allowedLogin.startingTier).toBe('hq_agent');
    expect(allowedLogin.allowHqBlindFill).toBe(true);

    const googleHumanOnly = evaluatePolicyGate(
      baseRequest({
        kind: 'login_required',
        summary: 'Google Sign-In required for primary account',
        login_context: { target_domain: 'accounts.google.com', provider: 'google' },
      }),
      baseSettings(),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );
    expect(googleHumanOnly.allowHqBlindFill).toBe(false);
    expect(googleHumanOnly.allowedTiers).toEqual(['specialist', 'owner']);
    expect(googleHumanOnly.startingTier).toBe('specialist');
  });

  it('blocks unmanaged external_link (NoMachine) for Specialists unless explicitly opted in', () => {
    const defaultEnv = evaluatePolicyGate(
      baseRequest({
        kind: 'human_task',
        remote_session: {
          mode: 'external_link',
          external_url: 'https://nomachine.example/session/123',
        },
      }),
      baseSettings({ allowUnmanagedLinksForVa: false }),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );
    expect(defaultEnv.allowUnmanagedRemoteLinkForSpecialist).toBe(false);

    const optedInEnv = evaluatePolicyGate(
      baseRequest({
        kind: 'human_task',
        remote_session: {
          mode: 'external_link',
          external_url: 'https://nomachine.example/session/123',
        },
      }),
      baseSettings({ allowUnmanagedLinksForVa: true }),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );
    expect(optedInEnv.allowUnmanagedRemoteLinkForSpecialist).toBe(true);
  });

  it('detects overnight Off-Hours window and respects Bark critical override vs Strict Sleep', () => {
    // 23:30 UTC in Europe/Berlin is 00:30 CET -> inside 22:00..08:00 window
    const nightNormal = evaluatePolicyGate(
      baseRequest({ urgency: 'normal' }),
      baseSettings({
        offHours: {
          enabled: true,
          timezone: 'Europe/Berlin',
          windows: [{ days: [0, 1, 2, 3, 4, 5, 6], startHHMM: '22:00', endHHMM: '08:00' }],
          strictSleep: false,
        },
      }),
      baseSpend(),
      new Date('2026-12-18T23:30:00Z'),
    );
    expect(nightNormal.offHoursActive).toBe(true);
    expect(nightNormal.allowBarkCriticalOverride).toBe(false);

    const nightCritical = evaluatePolicyGate(
      baseRequest({ urgency: 'critical' }),
      baseSettings({
        offHours: {
          enabled: true,
          timezone: 'Europe/Berlin',
          windows: [{ days: [0, 1, 2, 3, 4, 5, 6], startHHMM: '22:00', endHHMM: '08:00' }],
          strictSleep: false,
        },
      }),
      baseSpend(),
      new Date('2026-12-18T23:30:00Z'),
    );
    expect(nightCritical.offHoursActive).toBe(true);
    expect(nightCritical.allowBarkCriticalOverride).toBe(true);

    const strictSleepCritical = evaluatePolicyGate(
      baseRequest({ urgency: 'critical' }),
      baseSettings({
        offHours: {
          enabled: true,
          timezone: 'Europe/Berlin',
          windows: [{ days: [0, 1, 2, 3, 4, 5, 6], startHHMM: '22:00', endHHMM: '08:00' }],
          strictSleep: true,
        },
      }),
      baseSpend(),
      new Date('2026-12-18T23:30:00Z'),
    );
    expect(strictSleepCritical.offHoursActive).toBe(true);
    expect(strictSleepCritical.allowBarkCriticalOverride).toBe(false);
  });

  it('enforces monotonic confinement on HQ actions and Specialist handbacks', () => {
    const refusalEnv = evaluatePolicyGate(
      baseRequest({ kind: 'refusal', refusal_reason: 'Unsafe action' }),
      baseSettings(),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );

    const illegalHq = checkMonotonicConfinement(refusalEnv, {
      tier: 'hq_agent',
      directiveType: 'approved',
      committedSpendCents: 0,
    });
    expect(illegalHq.permitted).toBe(false);

    const standardEnv = evaluatePolicyGate(
      baseRequest({ spend_estimate_cents: 1000 }),
      baseSettings({ vaSingleSpendCapCents: 5000 }),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );

    // External Pro handback trying to raise spend above cap must escalate to Owner
    const handbackOverCap = evaluateHandback(standardEnv, 'external_pro', {
      directiveType: 'handled_externally_resume',
      reportedSpendCents: 9000,
    });
    expect(handbackOverCap.action).toBe('escalate_to_owner');

    // Vetted Contractor handback within cap releases directly to worker
    const cleanHandback = evaluateHandback(standardEnv, 'vetted_contractor', {
      directiveType: 'handled_externally_resume',
      reportedSpendCents: 1000,
    });
    expect(cleanHandback.action).toBe('release_to_worker');
  });

  it('enforces tier-specific HQ spend cap independently of higher VA spend cap', () => {
    const env = evaluatePolicyGate(
      baseRequest({ spend_estimate_cents: 0 }),
      baseSettings({
        hqSingleSpendCapCents: 0,
        hqDailySpendCapCents: 0,
        vaSingleSpendCapCents: 5000,
        vaDailySpendCapCents: 20000,
      }),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );
    expect(env.hqMaxSpendCents).toBe(0);
    expect(env.specialistMaxSpendCents).toBe(5000);

    // HQ trying to commit $50 MUST be rejected even though VA cap is $50
    const hqOverspend = checkMonotonicConfinement(env, {
      tier: 'hq_agent',
      directiveType: 'approved',
      committedSpendCents: 5000,
    });
    expect(hqOverspend.permitted).toBe(false);

    // Specialist committing $50 remains permitted
    const vaWithinCap = checkMonotonicConfinement(env, {
      tier: 'specialist',
      directiveType: 'approved',
      committedSpendCents: 5000,
    });
    expect(vaWithinCap.permitted).toBe(true);
  });

  it('blocks domain bypasses using :port, trailing dot, or userinfo and parses otpauth:// TOTP URIs', () => {
    const portBypass = evaluatePolicyGate(
      baseRequest({
        kind: 'login_required',
        login_context: { target_domain: 'accounts.google.com:443', provider: 'google' },
      }),
      baseSettings(),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );
    expect(portBypass.allowHqBlindFill).toBe(false);
    expect(portBypass.startingTier).toBe('specialist');

    const trailingDotExcluded = evaluatePolicyGate(
      baseRequest({
        kind: 'login_required',
        login_context: { target_domain: 'https://user@paypal.com.:443/pay', provider: 'password_totp' },
      }),
      baseSettings({ vaultExcludedDomains: ['paypal.com'] }),
      baseSpend(),
      new Date('2026-12-18T12:00:00Z'),
    );
    expect(trailingDotExcluded.allowHqBlindFill).toBe(false);
    expect(trailingDotExcluded.startingTier).toBe('owner');

    const totp = generateTotpCode(
      'otpauth://totp/Example:ops@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example&digits=6&period=30',
      1_700_000_000_000,
    );
    expect(totp.code).toMatch(/^\d{6}$/);
    expect(() => generateWrappedTenantDek('not-a-valid-hex-key')).toThrow(/64 hex/);
  });

  it('VA Cost-Shield routes simple non-CAPTCHA human_task to Tier 1 HQ first while keeping CAPTCHAs and remote browser walls strictly human-only', () => {
    const simpleTask = baseRequest({
      kind: 'human_task',
      summary: 'Pick the right billing category for this software receipt',
      options: [
        { id: 'cloud', label: 'Cloud Infrastructure' },
        { id: 'marketing', label: 'Marketing' },
        { id: 'travel', label: 'Travel' },
      ],
    });
    expect(isStrictHumanOnlyTask(simpleTask)).toBe(false);

    // Off by default -> goes to specialist
    const whenOff = evaluatePolicyGate(
      simpleTask,
      baseSettings({ hqScreenSimpleHumanTasks: false }),
      baseSpend(),
      new Date('2026-12-22T12:00:00Z'),
    );
    expect(whenOff.startingTier).toBe('specialist');

    // Enabled -> goes to Tier 1 HQ small model first (VA Cost-Shield!)
    const whenOn = evaluatePolicyGate(
      simpleTask,
      baseSettings({ hqScreenSimpleHumanTasks: true }),
      baseSpend(),
      new Date('2026-12-22T12:00:00Z'),
    );
    expect(whenOn.startingTier).toBe('hq_agent');
    expect(whenOn.allowedTiers).toEqual(['hq_agent', 'specialist', 'owner']);
    expect(whenOn.allowHqScreenAction).toBe(false);
    expect(whenOn.allowHqBlindFill).toBe(false);

    // CAPTCHA / anti-bot task STILL hard-routes to specialist even with VA Cost-Shield ON!
    const captchaTask = baseRequest({
      kind: 'human_task',
      summary: 'Solve Cloudflare Turnstile CAPTCHA on login page',
    });
    expect(isStrictHumanOnlyTask(captchaTask)).toBe(true);
    const captchaEnv = evaluatePolicyGate(
      captchaTask,
      baseSettings({ hqScreenSimpleHumanTasks: true }),
      baseSpend(),
      new Date('2026-12-22T12:00:00Z'),
    );
    expect(captchaEnv.startingTier).toBe('specialist');
    expect(captchaEnv.allowedTiers).toEqual(['specialist', 'owner']);

    // Live noVNC screen session attached -> stays human-only
    const screenTask = baseRequest({
      kind: 'human_task',
      summary: 'Click confirm button on live browser tab',
      remote_session: { mode: 'novnc', rfb_host: '127.0.0.1', rfb_port: 5900 },
    });
    const screenEnv = evaluatePolicyGate(
      screenTask,
      baseSettings({ hqScreenSimpleHumanTasks: true }),
      baseSpend(),
      new Date('2026-12-22T12:00:00Z'),
    );
    expect(screenEnv.startingTier).toBe('specialist');

    // RunPod Qwen4 cost estimator sanity checks
    const slsFp8 = estimateRunPodMonthlyCost({ profileId: 'qwen4_serverless_fp8' });
    expect(slsFp8.storageMonthlyUsd).toBe(5.6);
    expect(slsFp8.serverlessMedium500ReqMonthlyUsd).toBeLessThan(15);
    expect(slsFp8.estimatedMonthlySavingsAt500TasksUsd).toBeGreaterThan(230);

    const podInt4 = estimateRunPodMonthlyCost({ profileId: 'qwen4_pod_int4' });
    expect(podInt4.storageMonthlyUsd).toBe(3.5);
    expect(podInt4.podTwoHoursDayMonthlyUsd).toBeLessThan(podInt4.podAlwaysOnMonthlyUsd);
  });
});
