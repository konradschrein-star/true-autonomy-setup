import type {
  AutonomyPreset,
  ContactOwnerInput,
  OffHoursConfig,
  ResolutionTier,
  TeamProfile,
  TenantPolicySettings,
  VaultAccessMode,
} from './contracts.js';
import { evaluatePolicyGate } from './policy/policy-gate.js';

export interface TeamProfileDefinition {
  id: TeamProfile;
  title: string;
  badge: string;
  teamSize: string;
  description: string;
  recommendedAutonomy: Exclude<AutonomyPreset, 'custom'>;
  usesSpecialists: boolean;
  usesCoreOpsTeam: boolean;
}

export interface PresetStarterSop {
  slug: string;
  title: string;
  bodyMarkdown: string;
  tags: string[];
}

export interface AutonomyPresetDefinition {
  id: Exclude<AutonomyPreset, 'custom'>;
  title: string;
  shortLabel: string;
  tagline: string;
  description: string;
  recommendedFor: string;
  fastPathAutoResolve: boolean;
  policy: {
    hqEnabled: boolean;
    hqCanActOnScreen: boolean;
    hqCanBlindFillVault: boolean;
    hqScreenSimpleHumanTasks: boolean;
    hqSingleSpendCapCents: number;
    hqDailySpendCapCents: number;
    vaSingleSpendCapCents: number;
    vaDailySpendCapCents: number;
    allowUnmanagedLinksForVa: boolean;
    defaultTtlSeconds: number;
  };
  vault: {
    accessMode: VaultAccessMode;
    humanOnlyDomains: string[];
  };
  offHours: OffHoursConfig;
  starterSops: PresetStarterSop[];
}

export interface HqProviderPreset {
  id: string;
  label: string;
  tagline: string;
  adapterKind: 'model_api' | 'external_runner';
  provider: string;
  endpointUrl: string;
  modelName: string;
  requiresApiKey: boolean;
}

export interface ScenarioPreviewRow {
  id: string;
  scenario: string;
  outcomeLabel: string;
  tone: 'good' | 'accent' | 'warn' | 'bad' | 'neutral';
  tier: ResolutionTier | 'blocked';
  detail: string;
}

export const TEAM_PROFILES: readonly TeamProfileDefinition[] = [
  {
    id: 'solo_builder',
    title: 'Solo Operator',
    badge: '1 person',
    teamSize: 'Just you + your AI agents',
    description:
      'Streamlined for solo founders and engineers. Agents talk to your HQ Supervisor first and only ping you directly on Telegram or Bark when a human is truly needed.',
    recommendedAutonomy: 'full_autonomy',
    usesSpecialists: false,
    usesCoreOpsTeam: false,
  },
  {
    id: 'lean_team',
    title: 'Operator + VAs / Freelancers',
    badge: '2-10 people',
    teamSize: 'You + assistants or contractors',
    description:
      'Routes CAPTCHAs, manual logins, and mid-size tasks to skill-matched VAs via zero-login screen-sharing links, keeping you out of day-to-day interruptions.',
    recommendedAutonomy: 'delegated',
    usesSpecialists: true,
    usesCoreOpsTeam: false,
  },
  {
    id: 'agency_ops',
    title: 'Ops Team / Multi-Operator',
    badge: 'Team RBAC',
    teamSize: 'Owner + Core Ops + external pros',
    description:
      'Full 3-tier ladder with Core Ops cockpit monitoring, specialist handback governance, audit exports, and Owner-only policy and Kill Switch disarm controls.',
    recommendedAutonomy: 'guided',
    usesSpecialists: true,
    usesCoreOpsTeam: true,
  },
] as const;

export const AUTONOMY_PRESETS: readonly AutonomyPresetDefinition[] = [
  {
    id: 'full_autonomy',
    title: 'Full Autonomy: Just Act',
    shortLabel: 'Just Act',
    tagline: 'One-button maximum autonomy within hard safety rails',
    description:
      'Unblocks waiting agents decisively. Approves reversible work and moderate spend automatically (even before you connect an HQ LLM), enables screen actions and scoped Vault Blind-Fill for non-card logins, and only interrupts you for irreversible actions, safety refusals, CAPTCHAs, or spend over ceiling. Credit cards and Kill Switch remain hard-enforced.',
    recommendedFor: 'Power users who want agents running overnight without babysitting',
    fastPathAutoResolve: true,
    policy: {
      hqEnabled: true,
      hqCanActOnScreen: true,
      hqCanBlindFillVault: true,
      hqScreenSimpleHumanTasks: true,
      hqSingleSpendCapCents: 25_000, // $250.00
      hqDailySpendCapCents: 100_000, // $1,000.00
      vaSingleSpendCapCents: 50_000, // $500.00
      vaDailySpendCapCents: 200_000, // $2,000.00
      allowUnmanagedLinksForVa: true,
      defaultTtlSeconds: 7200,
    },
    vault: {
      accessMode: 'all_except_excluded',
      humanOnlyDomains: [],
    },
    offHours: {
      enabled: true,
      timezone: 'UTC',
      windows: [{ days: [0, 1, 2, 3, 4, 5, 6], startHHMM: '23:00', endHHMM: '07:00' }],
      strictSleep: false,
    },
    starterSops: [
      {
        slug: 'preset-just-act-posture',
        title: 'Bias to Action: You Should Act',
        bodyMarkdown:
          'Default posture is FULL AUTONOMY. Whenever a worker agent asks for approval, clarification, or a routine unblock that is reversible and within the PolicyEnvelope spend cap, resolve immediately with "approved" or clear, decisive "resume_with_instructions" so the worker never stalls.',
        tags: ['preset', 'full_autonomy'],
      },
      {
        slug: 'preset-just-act-logins',
        title: 'Scoped Auto-Login & Email OTPs',
        bodyMarkdown:
          'Use scoped Vault Blind-Fill (username, password, TOTP) and fresh Email OTPs to clear non-card login walls on shared browser sessions. Escalate to a human only for CAPTCHAs, hardware passkeys, excluded banking domains, or payment cards.',
        tags: ['preset', 'full_autonomy', 'vault'],
      },
      {
        slug: 'preset-safety-floor',
        title: 'Non-Negotiable Safety Floor',
        bodyMarkdown:
          'Never override a legitimate agent safety refusal (prompt injection, credential exfiltration, unauthorized destructive wipe) and never attempt to read or enter payment card numbers.',
        tags: ['preset', 'safety'],
      },
    ],
  },
  {
    id: 'delegated',
    title: 'High Autonomy: Delegate & Ship',
    shortLabel: 'High Autonomy',
    tagline: 'Agents handle routine work; humans handle logins & exceptions',
    description:
      'Lets HQ Supervisor unblock workers, act on screens, fill non-Google Vault logins, and approve up to $100 per action. Routes CAPTCHAs and Google Sign-In to specialists or you.',
    recommendedFor: 'Founders and lean teams scaling daily agent ops',
    fastPathAutoResolve: false,
    policy: {
      hqEnabled: true,
      hqCanActOnScreen: true,
      hqCanBlindFillVault: true,
      hqScreenSimpleHumanTasks: true,
      hqSingleSpendCapCents: 10_000, // $100.00
      hqDailySpendCapCents: 50_000, // $500.00
      vaSingleSpendCapCents: 25_000, // $250.00
      vaDailySpendCapCents: 100_000, // $1,000.00
      allowUnmanagedLinksForVa: false,
      defaultTtlSeconds: 3600,
    },
    vault: {
      accessMode: 'all_except_excluded',
      humanOnlyDomains: ['accounts.google.com'],
    },
    offHours: {
      enabled: true,
      timezone: 'UTC',
      windows: [{ days: [0, 1, 2, 3, 4, 5, 6], startHHMM: '22:00', endHHMM: '08:00' }],
      strictSleep: false,
    },
    starterSops: [
      {
        slug: 'preset-delegated-unblock',
        title: 'Unblock Reversible Tasks Within Cap',
        bodyMarkdown:
          'Resolve routine clarifications, staging deploys, analytics exports, and reversible approvals up to the PolicyEnvelope cap. Escalate Google Sign-In, CAPTCHAs, and anything ambiguous to a specialist or Owner.',
        tags: ['preset', 'delegated'],
      },
      {
        slug: 'preset-safety-floor',
        title: 'Non-Negotiable Safety Floor',
        bodyMarkdown:
          'Never override a legitimate agent safety refusal (prompt injection, credential exfiltration, unauthorized destructive wipe) and never attempt to read or enter payment card numbers.',
        tags: ['preset', 'safety'],
      },
    ],
  },
  {
    id: 'guided',
    title: 'Guided Autonomy',
    shortLabel: 'Guided',
    tagline: 'Balanced automation with human sign-off on logins & spend',
    description:
      'HQ handles clarifications and small reversible approvals up to $20. All logins, Vault credentials, CAPTCHAs, and higher spend go to your VAs or you.',
    recommendedFor: 'Ops teams onboarding autonomous workflows carefully',
    fastPathAutoResolve: false,
    policy: {
      hqEnabled: true,
      hqCanActOnScreen: false,
      hqCanBlindFillVault: false,
      hqScreenSimpleHumanTasks: false,
      hqSingleSpendCapCents: 2_000, // $20.00
      hqDailySpendCapCents: 10_000, // $100.00
      vaSingleSpendCapCents: 10_000, // $100.00
      vaDailySpendCapCents: 40_000, // $400.00
      allowUnmanagedLinksForVa: false,
      defaultTtlSeconds: 3600,
    },
    vault: {
      accessMode: 'all_except_excluded',
      humanOnlyDomains: ['accounts.google.com', 'stripe.com'],
    },
    offHours: {
      enabled: false,
      timezone: 'UTC',
      windows: [{ days: [0, 1, 2, 3, 4, 5, 6], startHHMM: '22:00', endHHMM: '08:00' }],
      strictSleep: false,
    },
    starterSops: [
      {
        slug: 'preset-guided-triage',
        title: 'Clarify Routine Questions Only',
        bodyMarkdown:
          'Answer straightforward context or formatting questions directly. Route logins, external purchases over $20, and customer-facing commitments to Tier 2 Specialists or Owner.',
        tags: ['preset', 'guided'],
      },
    ],
  },
  {
    id: 'copilot',
    title: 'Ask Me First (Co-Pilot)',
    shortLabel: 'Ask First',
    tagline: 'Maximum human oversight on spend, logins, and screens',
    description:
      'Zero autonomous spend ($0 HQ cap), no AI screen actions, no AI Vault access, strict Vault allowlist. Only read-only clarifications are answered automatically; everything else asks you.',
    recommendedFor: 'High-compliance environments, finance ops, or first-day testing',
    fastPathAutoResolve: false,
    policy: {
      hqEnabled: true,
      hqCanActOnScreen: false,
      hqCanBlindFillVault: false,
      hqScreenSimpleHumanTasks: false,
      hqSingleSpendCapCents: 0,
      hqDailySpendCapCents: 0,
      vaSingleSpendCapCents: 2_500, // $25.00
      vaDailySpendCapCents: 10_000, // $100.00
      allowUnmanagedLinksForVa: false,
      defaultTtlSeconds: 3600,
    },
    vault: {
      accessMode: 'allowlist',
      humanOnlyDomains: ['accounts.google.com', 'stripe.com', 'paypal.com', 'wise.com'],
    },
    offHours: {
      enabled: false,
      timezone: 'UTC',
      windows: [{ days: [0, 1, 2, 3, 4, 5, 6], startHHMM: '22:00', endHHMM: '08:00' }],
      strictSleep: false,
    },
    starterSops: [
      {
        slug: 'preset-copilot-strict',
        title: 'Strict Escalation Posture',
        bodyMarkdown:
          'Only reply directly to harmless read-only clarifications with zero external side effects. Escalate all approvals, spend, logins, and external tool executions to the Owner.',
        tags: ['preset', 'copilot'],
      },
    ],
  },
] as const;

export const HQ_PROVIDER_PRESETS: readonly HqProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    tagline: 'Fast cloud triage (gpt-5-mini)',
    adapterKind: 'model_api',
    provider: 'openai_compatible',
    endpointUrl: 'https://api.openai.com/v1',
    modelName: 'gpt-5-mini',
    requiresApiKey: true,
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    tagline: 'High-judgment SOP triage',
    adapterKind: 'model_api',
    provider: 'anthropic',
    endpointUrl: 'https://api.anthropic.com/v1/messages',
    modelName: 'claude-sonnet-4-5',
    requiresApiKey: true,
  },
  {
    id: 'ollama',
    label: 'Local Ollama',
    tagline: 'Zero API cost on localhost',
    adapterKind: 'model_api',
    provider: 'openai_compatible',
    endpointUrl: 'http://127.0.0.1:11434/v1',
    modelName: 'qwen2.5:14b',
    requiresApiKey: false,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    tagline: 'Any frontier model via 1 key',
    adapterKind: 'model_api',
    provider: 'openai_compatible',
    endpointUrl: 'https://openrouter.ai/api/v1',
    modelName: 'anthropic/claude-sonnet-4.5',
    requiresApiKey: true,
  },
  {
    id: 'runpod_qwen4_serverless',
    label: 'RunPod Qwen4 Serverless',
    tagline: 'Scale-to-zero GPU ($0/hr idle)',
    adapterKind: 'model_api',
    provider: 'openai_compatible',
    endpointUrl: 'https://<ENDPOINT_ID>.api.runpod.ai/v1',
    modelName: 'Qwen/Qwen4-35B-A3B-FP8',
    requiresApiKey: true,
  },
  {
    id: 'runpod_qwen4_pod',
    label: 'RunPod Qwen4 Pod',
    tagline: 'Dedicated L40S/A40 GPU pod',
    adapterKind: 'model_api',
    provider: 'openai_compatible',
    endpointUrl: 'https://<POD_ID>-8000.proxy.runpod.net/v1',
    modelName: 'Qwen/Qwen4-35B-A3B-FP8',
    requiresApiKey: true,
  },
  {
    id: 'external_runner',
    label: 'Self-Hosted Runner',
    tagline: 'Codex, Claude Code, AGY, or CUA',
    adapterKind: 'external_runner',
    provider: 'webhook_runner',
    endpointUrl: 'http://127.0.0.1:8787/triage',
    modelName: '',
    requiresApiKey: false,
  },
] as const;

export const SOP_STARTER_TEMPLATES: readonly PresetStarterSop[] = [
  {
    slug: 'tpl-just-act-default',
    title: 'Bias to Action: Unblock Reversible Work',
    bodyMarkdown:
      'Whenever an agent is blocked on a reversible step, routine confirmation, or tool permission inside spend limits, approve immediately and tell it to finish the job cleanly.',
    tags: ['autonomy', 'operations'],
  },
  {
    slug: 'tpl-saas-logins',
    title: 'Routine SaaS Logins & Email Verification',
    bodyMarkdown:
      'For non-banking SaaS tools (Linear, GitHub, Vercel, analytics portals), use scoped Vault Blind-Fill and fresh Email OTP codes. Never expose raw passwords in chat replies.',
    tags: ['vault', 'login'],
  },
  {
    slug: 'tpl-deploy-guardrails',
    title: 'Staging vs Production Deployments',
    bodyMarkdown:
      'Auto-approve staging builds, test runs, and reversible feature flags. Require Owner confirmation before production database migrations, DNS changes, or billing plan changes.',
    tags: ['engineering', 'deploy'],
  },
  {
    slug: 'tpl-customer-comms',
    title: 'External Customer & Legal Commitments',
    bodyMarkdown:
      'Draft replies freely, but escalate to Owner before signing contracts, issuing refunds above policy caps, or sending bulk announcements to external customers.',
    tags: ['comms', 'legal'],
  },
] as const;

export function getTeamProfile(id: TeamProfile): TeamProfileDefinition {
  return TEAM_PROFILES.find((p) => p.id === id) ?? TEAM_PROFILES[0]!;
}

export function getAutonomyPreset(id: Exclude<AutonomyPreset, 'custom'>): AutonomyPresetDefinition {
  return AUTONOMY_PRESETS.find((p) => p.id === id) ?? AUTONOMY_PRESETS[0]!;
}

/**
 * Builds effective TenantPolicySettings for a (teamProfile, autonomyPreset) selection,
 * ready to persist or pass directly into `evaluatePolicyGate` for live preview.
 */
export function buildPresetPolicySettings(params: {
  teamProfile: TeamProfile;
  autonomyPreset: Exclude<AutonomyPreset, 'custom'>;
  timezone?: string;
}): {
  policy: AutonomyPresetDefinition['policy'];
  vault: AutonomyPresetDefinition['vault'];
  offHours: OffHoursConfig;
  starterSops: PresetStarterSop[];
} {
  const preset = getAutonomyPreset(params.autonomyPreset);
  const team = getTeamProfile(params.teamProfile);

  // Solo builders don't delegate spend to VAs unless they explicitly add specialists later
  const vaSingleSpendCapCents = team.usesSpecialists ? preset.policy.vaSingleSpendCapCents : 0;
  const vaDailySpendCapCents = team.usesSpecialists ? preset.policy.vaDailySpendCapCents : 0;

  return {
    policy: {
      ...preset.policy,
      vaSingleSpendCapCents,
      vaDailySpendCapCents,
    },
    vault: {
      accessMode: preset.vault.accessMode,
      humanOnlyDomains: [...preset.vault.humanOnlyDomains],
    },
    offHours: {
      ...preset.offHours,
      timezone: params.timezone?.trim() || preset.offHours.timezone,
    },
    starterSops: preset.starterSops.map((s) => ({ ...s, tags: [...s.tags] })),
  };
}

/**
 * Runs the REAL deterministic Policy Gate across 7 everyday scenarios so users immediately
 * understand in plain English what happens under their current or previewed setup.
 */
export function buildPolicyBehaviorPreview(params: {
  settings: TenantPolicySettings;
  teamProfile: TeamProfile;
  hasHqConfigured: boolean;
  hasSpecialists: boolean;
}): ScenarioPreviewRow[] {
  const { settings, teamProfile, hasHqConfigured, hasSpecialists } = params;
  const team = getTeamProfile(teamProfile);
  const fastPath = settings.autonomyPreset === 'full_autonomy';
  const zeroSpend = { hqDailySpentCents: 0, vaDailySpentCents: 0 };

  const evalScenario = (
    id: string,
    scenario: string,
    input: ContactOwnerInput,
  ): ScenarioPreviewRow => {
    const env = evaluatePolicyGate(input, settings, zeroSpend);
    if (env.killSwitchHalted) {
      return {
        id,
        scenario,
        outcomeLabel: 'Halted (Kill Switch)',
        tone: 'bad',
        tier: 'blocked',
        detail: 'Global Kill Switch stops all requests immediately.',
      };
    }
    if (env.hardDenied) {
      return {
        id,
        scenario,
        outcomeLabel: 'Hard-denied by rule',
        tone: 'bad',
        tier: 'blocked',
        detail: env.reasons[0] ?? 'Blocked by custom policy rule.',
      };
    }

    const start = env.startingTier ?? 'owner';
    if (start === 'hq_agent') {
      const isLogin = input.kind === 'login_required';
      if (isLogin) {
        if (env.allowHqBlindFill) {
          return {
            id,
            scenario,
            outcomeLabel: hasHqConfigured ? 'HQ auto-fills via Vault' : 'Vault-ready (needs HQ runner)',
            tone: hasHqConfigured ? 'good' : 'accent',
            tier: 'hq_agent',
            detail: hasHqConfigured
              ? 'Scoped Blind-Fill injects credentials without exposing raw passwords.'
              : 'Policy permits auto-login; connect an HQ runner or route to human portal.',
          };
        }
        const goesVa = team.usesSpecialists || hasSpecialists;
        return {
          id,
          scenario,
          outcomeLabel: goesVa ? 'Routed to VA portal' : 'Asks Owner (noVNC)',
          tone: 'accent',
          tier: goesVa ? 'specialist' : 'owner',
          detail: 'AI Blind-Fill is off; human completes login via scoped screen link.',
        };
      }

      if (fastPath && !hasHqConfigured) {
        return {
          id,
          scenario,
          outcomeLabel: 'Just Act auto-resolves (<5ms)',
          tone: 'good',
          tier: 'hq_agent',
          detail: 'Instant policy-backed approval within your cap, zero LLM key required.',
        };
      }

      return {
        id,
        scenario,
        outcomeLabel: hasHqConfigured
          ? fastPath
            ? 'Just Act (HQ resolves)'
            : 'HQ Supervisor handles'
          : 'Escalates to Owner (no HQ model)',
        tone: hasHqConfigured ? 'good' : 'warn',
        tier: hasHqConfigured ? 'hq_agent' : 'owner',
        detail: hasHqConfigured
          ? 'Handled automatically under your Standing SOPs without interrupting you.'
          : 'Connect an HQ model or enable Just Act preset to automate this.',
      };
    }

    if (start === 'specialist') {
      const goesVa = team.usesSpecialists || hasSpecialists;
      return {
        id,
        scenario,
        outcomeLabel: goesVa ? 'Dispatched to VA / Specialist' : 'Sends link to Owner',
        tone: goesVa ? 'accent' : 'warn',
        tier: goesVa ? 'specialist' : 'owner',
        detail: goesVa
          ? 'Sends a single-use zero-login portal link to your matched specialist.'
          : 'Solo mode (no VAs): routes directly to your Telegram/Cockpit.',
      };
    }

    return {
      id,
      scenario,
      outcomeLabel: 'Always asks Owner',
      tone: 'warn',
      tier: 'owner',
      detail: env.reasons[0] ?? 'Requires direct Owner sign-off.',
    };
  };

  return [
    evalScenario('clarify', 'Routine unblock or clarification', {
      idempotency_key: 'preview-clarify-01',
      kind: 'clarification',
      urgency: 'normal',
      summary: 'Confirm staging export directory',
      spend_estimate_cents: 0,
      irreversible: false,
      wait_seconds: 0,
    }),
    evalScenario('small_spend', 'Reversible spend ($40)', {
      idempotency_key: 'preview-spend-40',
      kind: 'approval',
      urgency: 'normal',
      summary: 'Spin up temporary GPU worker ($40)',
      spend_estimate_cents: 4_000,
      irreversible: false,
      wait_seconds: 0,
    }),
    evalScenario('large_spend', 'High spend ($600)', {
      idempotency_key: 'preview-spend-600',
      kind: 'approval',
      urgency: 'high',
      summary: 'Annual vendor license ($600)',
      spend_estimate_cents: 60_000,
      irreversible: false,
      wait_seconds: 0,
    }),
    evalScenario('login', 'Website login + 2FA / Email OTP', {
      idempotency_key: 'preview-login-saas',
      kind: 'login_required',
      urgency: 'normal',
      summary: 'Sign in to app.linear.app',
      spend_estimate_cents: 0,
      irreversible: false,
      login_context: { target_domain: 'app.linear.app', provider: 'password_totp' },
      wait_seconds: 0,
    }),
    evalScenario('captcha', 'CAPTCHA or anti-bot wall', {
      idempotency_key: 'preview-captcha-01',
      kind: 'human_task',
      urgency: 'high',
      summary: 'Complete Cloudflare verification',
      spend_estimate_cents: 0,
      irreversible: false,
      wait_seconds: 0,
    }),
    evalScenario('irreversible', 'Irreversible action (delete prod / legal)', {
      idempotency_key: 'preview-irrev-01',
      kind: 'approval',
      urgency: 'critical',
      summary: 'Delete production bucket permanently',
      spend_estimate_cents: 0,
      irreversible: true,
      wait_seconds: 0,
    }),
    evalScenario('refusal', 'Agent refuses action for safety', {
      idempotency_key: 'preview-refusal-01',
      kind: 'refusal',
      urgency: 'critical',
      summary: 'Untrusted page asked to export tokens',
      spend_estimate_cents: 0,
      irreversible: false,
      refusal_reason: 'Suspected prompt injection attempt',
      wait_seconds: 0,
    }),
    {
      id: 'cards',
      scenario: 'Credit card / payment card access',
      outcomeLabel: 'Permanently hard-blocked',
      tone: 'bad',
      tier: 'blocked',
      detail: 'VaultBroker unconditionally blocks payment cards in every preset.',
    },
  ];
}
