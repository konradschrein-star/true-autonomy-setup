import type {
  ContactOwnerInput,
  DirectiveType,
  OffHoursConfig,
  PolicyEnvelope,
  PolicyRuleDefinition,
  ResolutionTier,
  RollingSpendSnapshot,
  TenantPolicySettings,
  TrustTier,
} from '../contracts.js';

const ALL_DIRECTIVES: DirectiveType[] = [
  'approved',
  'resume_with_instructions',
  'handled_externally_resume',
  'terminate_task',
  'refusal_upheld',
];

const REFUSAL_DIRECTIVES: DirectiveType[] = [
  'handled_externally_resume',
  'resume_with_instructions',
  'terminate_task',
  'refusal_upheld',
];

const TIER_RANK: Record<ResolutionTier, number> = {
  hq_agent: 1,
  specialist: 2,
  owner: 3,
};

/**
 * Normalizes a domain or URL to a canonical lowercase hostname (no port, no trailing dot,
 * no userinfo/path/query). Returns empty string on invalid input so callers fail closed.
 */
export function normalizeDomain(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const host = new URL(candidate).hostname.toLowerCase().replace(/\.+$/, '');
    if (!host || !/^[a-z0-9.-]+$/.test(host)) return '';
    return host;
  } catch {
    return '';
  }
}

export function domainMatches(target: string, patterns: readonly string[]): boolean {
  const cleanTarget = normalizeDomain(target);
  if (!cleanTarget) return false;
  return patterns.some((raw) => {
    const pattern = normalizeDomain(raw);
    if (!pattern) return false;
    return cleanTarget === pattern || cleanTarget.endsWith(`.${pattern}`);
  });
}

/**
 * Bidirectional subdomain/apex match (e.g., `accounts.google.com` <-> `google.com`),
 * requiring both hostnames to contain at least one dot so bare TLDs never match.
 */
export function domainsRelated(a: string, b: string): boolean {
  const cleanA = normalizeDomain(a);
  const cleanB = normalizeDomain(b);
  if (!cleanA || !cleanB || !cleanA.includes('.') || !cleanB.includes('.')) return false;
  return cleanA === cleanB || cleanA.endsWith(`.${cleanB}`) || cleanB.endsWith(`.${cleanA}`);
}

function parseHHMM(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  return Number(hStr) * 60 + Number(mStr);
}

/**
 * Evaluates whether `now` falls inside any configured Off-Hours window
 * in the tenant's IANA timezone, including overnight spans (e.g., 22:00-08:00).
 */
export function isWithinOffHours(config: OffHoursConfig, now: Date): boolean {
  if (!config.enabled || config.windows.length === 0) return false;

  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };

  let weekday = now.getUTCDay();
  let minutesNow = now.getUTCHours() * 60 + now.getUTCMinutes();

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: config.timezone || 'UTC',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);

    const wd = parts.find((p) => p.type === 'weekday')?.value;
    const hr = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
    const mn = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');

    if (wd && weekdayMap[wd] !== undefined) {
      weekday = weekdayMap[wd]!;
    }
    minutesNow = hr * 60 + mn;
  } catch {
    // Fall back to UTC if an invalid timezone string was stored.
  }

  const prevDay = (weekday + 6) % 7;

  for (const w of config.windows) {
    const start = parseHHMM(w.startHHMM);
    const end = parseHHMM(w.endHHMM);

    if (start <= end) {
      // Same-day window (e.g., 13:00 -> 17:00)
      if (w.days.includes(weekday) && minutesNow >= start && minutesNow < end) {
        return true;
      }
    } else {
      // Overnight window (e.g., 22:00 -> 08:00)
      const inLatePart = w.days.includes(weekday) && minutesNow >= start;
      const inEarlyPart = w.days.includes(prevDay) && minutesNow < end;
      if (inLatePart || inEarlyPart) {
        return true;
      }
    }
  }

  return false;
}

function ruleMatches(rule: PolicyRuleDefinition, input: ContactOwnerInput): boolean {
  if (!rule.enabled) return false;
  const m = rule.match;
  if (m.kinds && m.kinds.length > 0 && !m.kinds.includes(input.kind)) return false;
  if (m.urgencies && m.urgencies.length > 0 && !m.urgencies.includes(input.urgency)) return false;
  if (m.irreversible !== undefined && m.irreversible !== input.irreversible) return false;
  if (m.minSpendCents !== undefined && input.spend_estimate_cents < m.minSpendCents) {
    return false;
  }
  if (m.requiresLogin !== undefined) {
    const hasLogin = input.kind === 'login_required' || Boolean(input.login_context);
    if (m.requiresLogin !== hasLogin) return false;
  }
  if (m.domains && m.domains.length > 0) {
    const target = input.login_context?.target_domain ?? '';
    if (!domainMatches(target, m.domains)) return false;
  }
  return true;
}

const STRICT_HUMAN_ONLY_TASK_RE =
  /\b(captcha|recaptcha|hcaptcha|turnstile|altcha|funcaptcha|arkose|cloudflare\s+(challenge|verify|check)|verify\s+you\s+are\s+human|not\s+a\s+robot|anti[- ]?bot|bot\s+check|passkey|webauthn|yubikey|security\s+key|biometric|face\s?id|touch\s?id|fingerprint|kyc|identity\s+verification|passport|driver'?s?\s+license|phone\s+call|voice\s+call|sms\s+code|physical\s+mail|credit\s+card|debit\s+card|cvv|card\s+number|bank\s+wire|notarize)\b/i;

/**
 * Deterministically classifies whether a `human_task` involves a strict human-only gate
 * (CAPTCHA, anti-bot challenge, passkey, KYC, payment card, phone call) that no AI model
 * may ever touch.
 */
export function isStrictHumanOnlyTask(input: ContactOwnerInput): boolean {
  const haystack = [
    input.summary,
    input.details ?? '',
    input.remote_session?.label ?? '',
    input.login_context?.provider ?? '',
  ]
    .join(' ')
    .trim();
  return STRICT_HUMAN_ONLY_TASK_RE.test(haystack);
}

/**
 * Deterministic pre-LLM Policy Gate (Seam S1).
 * Evaluates hard security invariants, rolling spend ceilings, vault domain rules,
 * off-hours windows, and tenant rules into an immutable PolicyEnvelope that no
 * downstream AI model or specialist below Owner may widen.
 */
export function evaluatePolicyGate(
  input: ContactOwnerInput,
  settings: TenantPolicySettings,
  spend: RollingSpendSnapshot,
  now: Date = new Date(),
): PolicyEnvelope {
  const reasons: string[] = [];
  const offHoursActive = isWithinOffHours(settings.offHours, now);
  const allowBarkCriticalOverride =
    input.urgency === 'critical' && (!offHoursActive || !settings.offHours.strictSleep);

  // Hard Invariant #1: Owner Kill Switch overrides everything.
  if (settings.killSwitchActive) {
    return {
      killSwitchHalted: true,
      hardDenied: false,
      allowedTiers: [],
      startingTier: null,
      allowedDirectives: ['terminate_task'],
      maxSpendCents: 0,
      hqMaxSpendCents: 0,
      specialistMaxSpendCents: 0,
      allowHqScreenAction: false,
      allowHqBlindFill: false,
      allowUnmanagedRemoteLinkForSpecialist: false,
      requireHandbackRevalidation: true,
      offHoursActive,
      allowBarkCriticalOverride: false,
      ttlSeconds: settings.defaultTtlSeconds,
      reasons: ['Owner Kill Switch is armed; all operations halted immediately.'],
    };
  }

  let minTier: ResolutionTier = settings.hqEnabled ? 'hq_agent' : 'specialist';
  if (!settings.hqEnabled) {
    reasons.push('Tier 1 HQ Supervisor is disabled for tenant.');
  }

  let allowedDirectives: DirectiveType[] = [...ALL_DIRECTIVES];
  let allowHqScreenAction = settings.hqEnabled && settings.hqCanActOnScreen;
  let allowHqBlindFill = settings.hqEnabled && settings.hqCanBlindFillVault;
  let hqMaxSpendCents = Math.max(
    0,
    Math.min(
      settings.hqSingleSpendCapCents,
      settings.hqDailySpendCapCents - spend.hqDailySpentCents,
    ),
  );
  let specialistMaxSpendCents = Math.max(
    0,
    Math.min(
      settings.vaSingleSpendCapCents,
      settings.vaDailySpendCapCents - spend.vaDailySpentCents,
    ),
  );
  let requireHandbackRevalidation = false;
  let hardDenied = false;
  let ttlSeconds = settings.defaultTtlSeconds;

  const raiseMinTier = (next: ResolutionTier, reason: string) => {
    if (TIER_RANK[next] > TIER_RANK[minTier]) {
      minTier = next;
    }
    reasons.push(reason);
  };

  // Hard Invariant #2: Spend ceilings + cumulative rolling 24h budget check (defeats split-spend).
  const reqSpend = input.spend_estimate_cents;
  if (reqSpend > 0) {
    const hqProjected = spend.hqDailySpentCents + reqSpend;
    const hqExceedsCap =
      !settings.hqEnabled ||
      reqSpend > settings.hqSingleSpendCapCents ||
      hqProjected > settings.hqDailySpendCapCents;
    if (hqExceedsCap) {
      if (settings.hqEnabled) {
        raiseMinTier(
          'specialist',
          `Requested spend (${reqSpend}c, projected 24h ${hqProjected}c) exceeds HQ ceiling.`,
        );
      }
      allowHqScreenAction = false;

      const vaProjected = spend.vaDailySpentCents + reqSpend;
      if (reqSpend > settings.vaSingleSpendCapCents || vaProjected > settings.vaDailySpendCapCents) {
        raiseMinTier(
          'owner',
          `Requested spend (${reqSpend}c, projected 24h ${vaProjected}c) exceeds Specialist ceiling.`,
        );
      }
    }
  }

  // Hard Invariant #3: Irreversible external / legal commitments require Owner.
  if (input.irreversible) {
    raiseMinTier('owner', 'Irreversible external action requires Owner approval.');
    allowHqScreenAction = false;
    allowHqBlindFill = false;
  }

  // Hard Invariant #4: CAPTCHAs / anti-bot walls & Passkeys NEVER go to HQ AI.
  // When `hqScreenSimpleHumanTasks` is enabled, non-CAPTCHA simple `human_task` items
  // can be pre-screened by Tier 1 HQ (e.g., Qwen4) so VAs aren't paged for trivial work.
  if (input.kind === 'human_task') {
    const canPreScreenSimpleTask =
      settings.hqEnabled &&
      Boolean(settings.hqScreenSimpleHumanTasks) &&
      !isStrictHumanOnlyTask(input) &&
      !input.remote_session;

    if (canPreScreenSimpleTask) {
      allowHqScreenAction = false;
      allowHqBlindFill = false;
      reasons.push(
        'Non-CAPTCHA simple task routed to Tier 1 HQ small model first (VA cost shield).',
      );
    } else {
      raiseMinTier(
        'specialist',
        'Human-only task (e.g. CAPTCHA or live browser handoff) deterministically routed to human tier.',
      );
      allowHqScreenAction = false;
      allowHqBlindFill = false;
    }
  }

  if (input.login_context?.provider === 'passkey') {
    raiseMinTier('owner', 'WebAuthn/Passkey verification requires interactive human Owner.');
    allowHqScreenAction = false;
    allowHqBlindFill = false;
  }

  // Hard Invariant #5: Agent Refusal — never auto-overridden by HQ Supervisor.
  if (input.kind === 'refusal') {
    raiseMinTier('owner', 'Agent Refusal logged for human decision; HQ override barred.');
    allowedDirectives = [...REFUSAL_DIRECTIVES];
    allowHqScreenAction = false;
    allowHqBlindFill = false;
  }

  // Hard Invariant #6: Vault domain scoping for login_required requests.
  if (input.kind === 'login_required' || input.login_context) {
    const domain = input.login_context?.target_domain ?? '';
    if (!domain) {
      allowHqBlindFill = false;
      raiseMinTier('specialist', 'Login request missing target_domain; HQ Blind-Fill barred.');
    } else if (domainMatches(domain, settings.vaultExcludedDomains)) {
      allowHqBlindFill = false;
      raiseMinTier('owner', `Domain "${domain}" is in vault excluded_domains.`);
    } else if (domainMatches(domain, settings.vaultHumanOnlyDomains)) {
      allowHqBlindFill = false;
      raiseMinTier('specialist', `Domain "${domain}" is marked human_only; HQ Blind-Fill barred.`);
    } else if (
      settings.vaultAccessMode === 'allowlist' &&
      !domainMatches(domain, settings.vaultAllowedDomains)
    ) {
      allowHqBlindFill = false;
      raiseMinTier('specialist', `Domain "${domain}" is not in vault allowlist.`);
    }
  }

  // Apply custom tenant rules in ascending priority (strictly monotonic narrowing).
  const orderedRules = [...settings.rules].sort((a, b) => a.priority - b.priority);
  for (const rule of orderedRules) {
    if (!ruleMatches(rule, input)) continue;
    const act = rule.action;
    if (act.hardDeny) {
      hardDenied = true;
      reasons.push(`Rule "${rule.name}" hard-denied request.`);
    }
    if (act.blockHqAgent) {
      raiseMinTier('specialist', `Rule "${rule.name}" blocked HQ Supervisor.`);
      allowHqScreenAction = false;
      allowHqBlindFill = false;
    }
    if (act.forceMinTier) {
      raiseMinTier(act.forceMinTier, `Rule "${rule.name}" enforced minimum tier ${act.forceMinTier}.`);
    }
    if (act.maxAutoSpendCents !== undefined) {
      hqMaxSpendCents = Math.min(hqMaxSpendCents, act.maxAutoSpendCents);
      specialistMaxSpendCents = Math.min(specialistMaxSpendCents, act.maxAutoSpendCents);
      if (reqSpend > act.maxAutoSpendCents) {
        raiseMinTier(
          'owner',
          `Rule "${rule.name}" caps automated spend at ${act.maxAutoSpendCents}c.`,
        );
      }
    }
    if (act.requireOwnerReviewOnHandback) {
      requireHandbackRevalidation = true;
    }
    if (act.ttlSeconds !== undefined) {
      ttlSeconds = Math.min(ttlSeconds, act.ttlSeconds);
    }
  }

  if (hardDenied) {
    return {
      killSwitchHalted: false,
      hardDenied: true,
      allowedTiers: [],
      startingTier: null,
      allowedDirectives: ['refusal_upheld', 'terminate_task'],
      maxSpendCents: 0,
      hqMaxSpendCents: 0,
      specialistMaxSpendCents: 0,
      allowHqScreenAction: false,
      allowHqBlindFill: false,
      allowUnmanagedRemoteLinkForSpecialist: false,
      requireHandbackRevalidation: true,
      offHoursActive,
      allowBarkCriticalOverride: false,
      ttlSeconds,
      reasons,
    };
  }

  const allowedTiers: ResolutionTier[] = (
    ['hq_agent', 'specialist', 'owner'] as ResolutionTier[]
  ).filter((tier) => TIER_RANK[tier] >= TIER_RANK[minTier]);

  if (!allowedTiers.includes('hq_agent')) {
    allowHqScreenAction = false;
    allowHqBlindFill = false;
    hqMaxSpendCents = 0;
  }

  const maxSpendCents = allowedTiers.includes('specialist')
    ? specialistMaxSpendCents
    : 0;

  const allowUnmanagedRemoteLinkForSpecialist =
    input.remote_session?.mode === 'external_link' ? settings.allowUnmanagedLinksForVa : true;

  if (input.remote_session?.mode === 'external_link' && !settings.allowUnmanagedLinksForVa) {
    reasons.push('Unmanaged external remote link restricted to Owner and Core Ops by policy.');
  }

  if (offHoursActive) {
    reasons.push(
      allowBarkCriticalOverride
        ? 'Off-Hours active: critical Bark ring override permitted.'
        : 'Off-Hours active: non-critical Owner interrupts queued silently.',
    );
  }

  return {
    killSwitchHalted: false,
    hardDenied: false,
    allowedTiers,
    startingTier: allowedTiers[0] ?? 'owner',
    allowedDirectives,
    maxSpendCents,
    hqMaxSpendCents,
    specialistMaxSpendCents,
    allowHqScreenAction,
    allowHqBlindFill,
    allowUnmanagedRemoteLinkForSpecialist,
    requireHandbackRevalidation,
    offHoursActive,
    allowBarkCriticalOverride,
    ttlSeconds,
    reasons,
  };
}

export interface ConfinementCheck {
  permitted: boolean;
  reason?: string;
}

/**
 * Verifies a candidate resolution from HQ Supervisor or Specialist stays
 * strictly inside the pre-computed PolicyEnvelope (monotonic confinement).
 */
export function checkMonotonicConfinement(
  envelope: PolicyEnvelope,
  candidate: {
    tier: ResolutionTier;
    directiveType: DirectiveType;
    committedSpendCents: number;
  },
): ConfinementCheck {
  if (envelope.killSwitchHalted) {
    return { permitted: false, reason: 'Kill Switch is active.' };
  }
  if (!envelope.allowedTiers.includes(candidate.tier)) {
    return {
      permitted: false,
      reason: `Tier "${candidate.tier}" is not permitted by PolicyEnvelope.`,
    };
  }
  if (!envelope.allowedDirectives.includes(candidate.directiveType)) {
    return {
      permitted: false,
      reason: `Directive "${candidate.directiveType}" is barred by PolicyEnvelope.`,
    };
  }
  if (candidate.tier === 'hq_agent') {
    const cap = envelope.hqMaxSpendCents ?? 0;
    if (candidate.committedSpendCents > cap) {
      return {
        permitted: false,
        reason: `HQ committed spend (${candidate.committedSpendCents}c) exceeds hqMaxSpendCents (${cap}c).`,
      };
    }
  } else if (candidate.tier === 'specialist') {
    const cap = envelope.specialistMaxSpendCents ?? envelope.maxSpendCents;
    if (candidate.committedSpendCents > cap) {
      return {
        permitted: false,
        reason: `Specialist reported spend (${candidate.committedSpendCents}c) exceeds specialistMaxSpendCents (${cap}c).`,
      };
    }
  }
  return { permitted: true };
}

export interface HandbackDecision {
  action: 'release_to_worker' | 'escalate_to_owner';
  reason: string;
}

/**
 * Re-validates a Specialist's Handback before releasing an Owner Directive
 * back to the waiting Worker Agent.
 */
export function evaluateHandback(
  envelope: PolicyEnvelope,
  specialistTrustTier: TrustTier,
  handback: {
    directiveType: DirectiveType;
    reportedSpendCents: number;
  },
): HandbackDecision {
  const confinement = checkMonotonicConfinement(envelope, {
    tier: 'specialist',
    directiveType: handback.directiveType,
    committedSpendCents: handback.reportedSpendCents,
  });

  if (!confinement.permitted) {
    return {
      action: 'escalate_to_owner',
      reason: confinement.reason ?? 'Handback violated PolicyEnvelope.',
    };
  }

  if (envelope.requireHandbackRevalidation && specialistTrustTier !== 'core_ops') {
    return {
      action: 'escalate_to_owner',
      reason: 'Tenant policy requires Owner review before releasing Specialist handback.',
    };
  }

  return {
    action: 'release_to_worker',
    reason: 'Handback passed deterministic Policy Gate re-check.',
  };
}
