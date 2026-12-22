import { z } from 'zod';

// =============================================================================
// External Owner Facade Vocabulary (visible to external Worker Agents)
// Zero internal tiers, policies, or specialists ever cross this surface.
// =============================================================================

export const RequestKindSchema = z.enum([
  'approval',
  'blocker',
  'human_task',
  'login_required',
  'refusal',
  'clarification',
]);
export type RequestKind = z.infer<typeof RequestKindSchema>;

export const UrgencySchema = z.enum(['normal', 'high', 'critical']);
export type Urgency = z.infer<typeof UrgencySchema>;

export const LoginProviderSchema = z.enum([
  'google',
  'password_totp',
  'email_otp',
  'passkey',
  'generic',
]);
export type LoginProvider = z.infer<typeof LoginProviderSchema>;

export const DirectiveTypeSchema = z.enum([
  'approved',
  'resume_with_instructions',
  'handled_externally_resume',
  'terminate_task',
  'refusal_upheld',
]);
export type DirectiveType = z.infer<typeof DirectiveTypeSchema>;

export const RequestOptionSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(160),
  description: z.string().max(400).optional(),
});
export type RequestOption = z.infer<typeof RequestOptionSchema>;

export const LoginContextSchema = z.object({
  target_domain: z.string().min(1).max(255),
  provider: LoginProviderSchema.default('generic'),
  account_hint: z.string().max(120).optional(),
});
export type LoginContext = z.infer<typeof LoginContextSchema>;

const SafeHttpUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine((u) => /^https?:\/\//i.test(u), {
    message: 'URL must use http:// or https:// protocol',
  });

export const RemoteSessionInputSchema = z
  .object({
    mode: z.enum(['novnc', 'external_link']),
    rfb_host: z.string().min(1).max(255).optional(),
    rfb_port: z.number().int().min(1).max(65535).optional(),
    external_url: SafeHttpUrlSchema.optional(),
    label: z.string().max(120).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.mode === 'novnc' && (!val.rfb_host || !val.rfb_port)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'novnc mode requires both rfb_host and rfb_port',
      });
    }
    if (val.mode === 'external_link' && !val.external_url) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'external_link mode requires external_url',
      });
    }
  });
export type RemoteSessionInput = z.infer<typeof RemoteSessionInputSchema>;

export const ContactOwnerInputSchema = z.object({
  idempotency_key: z.string().min(8).max(128),
  kind: RequestKindSchema,
  urgency: UrgencySchema.default('normal'),
  summary: z.string().min(5).max(500),
  details: z.string().max(4000).optional(),
  options: z.array(RequestOptionSchema).max(6).optional(),
  spend_estimate_cents: z.number().int().min(0).default(0),
  irreversible: z.boolean().default(false),
  refusal_reason: z.string().max(1000).optional(),
  login_context: LoginContextSchema.optional(),
  remote_session: RemoteSessionInputSchema.optional(),
  callback_webhook_url: SafeHttpUrlSchema.optional(),
  wait_seconds: z.number().int().min(0).max(45).default(20),
});
export type ContactOwnerInput = z.infer<typeof ContactOwnerInputSchema>;

export const OwnerDirectiveSchema = z.object({
  type: DirectiveTypeSchema,
  chosen_option: z.string().optional(),
  message: z.string().min(1).max(4000),
  data: z.record(z.unknown()).optional(),
  issued_at: z.string().datetime(),
});
export type OwnerDirective = z.infer<typeof OwnerDirectiveSchema>;

export const ExternalRequestStatusSchema = z.enum([
  'waiting_for_owner',
  'directive_ready',
  'expired',
  'cancelled',
]);
export type ExternalRequestStatus = z.infer<typeof ExternalRequestStatusSchema>;

export const OwnerReplyOutputSchema = z.object({
  request_id: z.string().uuid(),
  owner_name: z.string().min(1),
  status: ExternalRequestStatusSchema,
  poll_after_seconds: z.number().int().positive().optional(),
  directive: OwnerDirectiveSchema.optional(),
});
export type OwnerReplyOutput = z.infer<typeof OwnerReplyOutputSchema>;

// =============================================================================
// Internal Trust-Boundary Vocabulary (strictly private to control plane)
// =============================================================================

export const ResolutionTierSchema = z.enum(['hq_agent', 'specialist', 'owner']);
export type ResolutionTier = z.infer<typeof ResolutionTierSchema>;

export const TrustTierSchema = z.enum([
  'external_pro',
  'vetted_contractor',
  'core_ops',
]);
export type TrustTier = z.infer<typeof TrustTierSchema>;

export const EscalationStatusSchema = z.enum([
  'open',
  'triaging',
  'hq_acting',
  'awaiting_specialist',
  'awaiting_owner',
  'awaiting_handback_review',
  'resolved_for_agent',
  'upheld_refusal',
  'halted_by_kill_switch',
  'expired',
  'cancelled',
]);
export type EscalationStatus = z.infer<typeof EscalationStatusSchema>;

export const VaultAccessModeSchema = z.enum(['allowlist', 'all_except_excluded']);
export type VaultAccessMode = z.infer<typeof VaultAccessModeSchema>;

export const OffHoursWindowSchema = z.object({
  days: z.array(z.number().int().min(0).max(6)).min(1), // 0 = Sun ... 6 = Sat
  startHHMM: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  endHHMM: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});

export const OffHoursConfigSchema = z.object({
  enabled: z.boolean().default(false),
  timezone: z.string().default('UTC'),
  windows: z.array(OffHoursWindowSchema).default([]),
  strictSleep: z.boolean().default(false),
});
export type OffHoursConfig = z.infer<typeof OffHoursConfigSchema>;

export const PolicyRuleMatchSchema = z.object({
  kinds: z.array(RequestKindSchema).optional(),
  urgencies: z.array(UrgencySchema).optional(),
  domains: z.array(z.string()).optional(),
  irreversible: z.boolean().optional(),
  minSpendCents: z.number().int().min(0).optional(),
  requiresLogin: z.boolean().optional(),
});
export type PolicyRuleMatch = z.infer<typeof PolicyRuleMatchSchema>;

export const PolicyRuleActionSchema = z.object({
  blockHqAgent: z.boolean().optional(),
  forceMinTier: ResolutionTierSchema.optional(),
  maxAutoSpendCents: z.number().int().min(0).optional(),
  requireOwnerReviewOnHandback: z.boolean().optional(),
  hardDeny: z.boolean().optional(),
  ttlSeconds: z.number().int().min(60).max(86400).optional(),
});
export type PolicyRuleAction = z.infer<typeof PolicyRuleActionSchema>;

export interface PolicyRuleDefinition {
  id: string;
  name: string;
  priority: number;
  enabled: boolean;
  match: PolicyRuleMatch;
  action: PolicyRuleAction;
}

export const TeamProfileSchema = z.enum(['solo_builder', 'lean_team', 'agency_ops']);
export type TeamProfile = z.infer<typeof TeamProfileSchema>;

export const AutonomyPresetSchema = z.enum([
  'copilot',
  'guided',
  'delegated',
  'full_autonomy',
  'custom',
]);
export type AutonomyPreset = z.infer<typeof AutonomyPresetSchema>;

export interface TenantPolicySettings {
  killSwitchActive: boolean;
  teamProfile?: TeamProfile;
  autonomyPreset?: AutonomyPreset;
  hqEnabled: boolean;
  hqCanActOnScreen: boolean;
  hqCanBlindFillVault: boolean;
  hqScreenSimpleHumanTasks?: boolean;
  hqSingleSpendCapCents: number;
  hqDailySpendCapCents: number;
  vaSingleSpendCapCents: number;
  vaDailySpendCapCents: number;
  allowUnmanagedLinksForVa: boolean;
  defaultTtlSeconds: number;
  offHours: OffHoursConfig;
  vaultAccessMode: VaultAccessMode;
  vaultAllowedDomains: string[];
  vaultExcludedDomains: string[];
  vaultHumanOnlyDomains: string[];
  rules: PolicyRuleDefinition[];
}

export interface RollingSpendSnapshot {
  hqDailySpentCents: number;
  vaDailySpentCents: number;
}

export interface PolicyEnvelope {
  killSwitchHalted: boolean;
  hardDenied: boolean;
  allowedTiers: ResolutionTier[];
  startingTier: ResolutionTier | null;
  allowedDirectives: DirectiveType[];
  maxSpendCents: number;
  hqMaxSpendCents: number;
  specialistMaxSpendCents: number;
  allowHqScreenAction: boolean;
  allowHqBlindFill: boolean;
  allowUnmanagedRemoteLinkForSpecialist: boolean;
  requireHandbackRevalidation: boolean;
  offHoursActive: boolean;
  allowBarkCriticalOverride: boolean;
  ttlSeconds: number;
  reasons: string[];
}
