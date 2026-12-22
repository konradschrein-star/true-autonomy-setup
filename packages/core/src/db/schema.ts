import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  OffHoursConfig,
  PolicyEnvelope,
  PolicyRuleAction,
  PolicyRuleMatch,
} from '../contracts.js';

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  ownerDisplayName: text('owner_display_name').notNull().default('Owner'),
  planTier: text('plan_tier').notNull().default('self_hosted'),
  killSwitchActive: boolean('kill_switch_active').notNull().default(false),
  killSwitchArmedAt: timestamp('kill_switch_armed_at', { withTimezone: true }),
  killSwitchReason: text('kill_switch_reason'),
  offHoursConfig: jsonb('off_hours_config')
    .$type<OffHoursConfig>()
    .notNull()
    .default({ enabled: false, timezone: 'UTC', windows: [], strictSleep: false }),
  encryptedDek: text('encrypted_dek').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  sessionVersion: integer('session_version').notNull().default(1),
  totpSecretEnc: text('totp_secret_enc'),
  totpEnabled: boolean('totp_enabled').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHashSha256: text('token_hash_sha256').notNull().unique(),
    purpose: text('purpose').notNull().default('reset_password'), // 'reset_password' | 'operator_invite'
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('password_reset_tokens_user_idx').on(t.userId)],
);

export const tenantMemberships = pgTable(
  'tenant_memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('owner'), // 'owner' | 'core_ops'
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('tenant_memberships_tenant_user_uq').on(t.tenantId, t.userId)],
);

export const agentApiKeys = pgTable(
  'agent_api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    keyPrefix: text('key_prefix').notNull(),
    keyHashSha256: text('key_hash_sha256').notNull().unique(),
    webhookUrl: text('webhook_url'),
    webhookSecretEnc: text('webhook_secret_enc'),
    maxSpendCents: integer('max_spend_cents'),
    maxRequestsPerHour: integer('max_requests_per_hour'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('agent_api_keys_tenant_idx').on(t.tenantId)],
);

export const tenantPolicySettings = pgTable('tenant_policy_settings', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  teamProfile: text('team_profile').notNull().default('solo_builder'),
  autonomyPreset: text('autonomy_preset').notNull().default('guided'),
  hqEnabled: boolean('hq_enabled').notNull().default(true),
  hqCanActOnScreen: boolean('hq_can_act_on_screen').notNull().default(false),
  hqCanBlindFillVault: boolean('hq_can_blind_fill_vault').notNull().default(false),
  hqScreenSimpleHumanTasks: boolean('hq_screen_simple_human_tasks').notNull().default(false),
  hqSingleSpendCapCents: integer('hq_single_spend_cap_cents').notNull().default(0),
  hqDailySpendCapCents: integer('hq_daily_spend_cap_cents').notNull().default(0),
  vaSingleSpendCapCents: integer('va_single_spend_cap_cents').notNull().default(5000),
  vaDailySpendCapCents: integer('va_daily_spend_cap_cents').notNull().default(20000),
  allowUnmanagedLinksForVa: boolean('allow_unmanaged_links_for_va').notNull().default(false),
  defaultTtlSeconds: integer('default_ttl_seconds').notNull().default(3600),
  allowedRfbHosts: jsonb('allowed_rfb_hosts')
    .$type<string[]>()
    .notNull()
    .default([]),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const policyRules = pgTable(
  'policy_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    priority: integer('priority').notNull().default(100),
    enabled: boolean('enabled').notNull().default(true),
    matchJson: jsonb('match_json').$type<PolicyRuleMatch>().notNull(),
    actionJson: jsonb('action_json').$type<PolicyRuleAction>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('policy_rules_tenant_priority_idx').on(t.tenantId, t.priority)],
);

export const standingSops = pgTable(
  'standing_sops',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    bodyMarkdown: text('body_markdown').notNull(),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    version: integer('version').notNull().default(1),
    active: boolean('active').notNull().default(true),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('standing_sops_tenant_slug_uq').on(t.tenantId, t.slug)],
);

export const hqAgentConfigs = pgTable('hq_agent_configs', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  adapterKind: text('adapter_kind').notNull().default('model_api'), // 'model_api' | 'external_runner'
  provider: text('provider').notNull().default('openai_compatible'),
  endpointUrl: text('endpoint_url').notNull().default(''),
  modelName: text('model_name').notNull().default(''),
  credentialsEnc: text('credentials_enc'),
  timeoutSeconds: integer('timeout_seconds').notNull().default(30),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const runpodDeployments = pgTable('runpod_deployments', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  apiKeyEnc: text('api_key_enc').notNull(),
  vllmApiKeyEnc: text('vllm_api_key_enc'),
  mode: text('mode').notNull().default('serverless'), // 'serverless' | 'pod'
  profileId: text('profile_id').notNull().default('qwen4_serverless_fp8'),
  modelName: text('model_name').notNull().default('Qwen/Qwen4-35B-A3B-FP8'),
  dockerImage: text('docker_image').notNull().default('vllm/vllm-openai:qwen4'),
  gpuTarget: text('gpu_target').notNull().default('ADA_48_PRO'),
  dataCenterId: text('data_center_id'),
  networkVolumeId: text('network_volume_id'),
  networkVolumeSizeGb: integer('network_volume_size_gb').notNull().default(80),
  resourceId: text('resource_id'), // RunPod endpoint ID or pod ID
  endpointUrl: text('endpoint_url'), // OpenAI-compatible /v1 base URL
  status: text('status').notNull().default('configured'), // configured | provisioning | running | stopped | error | terminated
  estimatedHourlyCents: integer('estimated_hourly_cents').notNull().default(189),
  estimatedMonthlyStorageCents: integer('estimated_monthly_storage_cents').notNull().default(560),
  autoStopHours: integer('auto_stop_hours').notNull().default(4),
  autoWiredToHq: boolean('auto_wired_to_hq').notNull().default(true),
  lastError: text('last_error'),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const specialists = pgTable(
  'specialists',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    displayName: text('display_name').notNull(),
    email: text('email').notNull(),
    telegramChatId: text('telegram_chat_id'),
    trustTier: text('trust_tier').notNull().default('vetted_contractor'), // external_pro | vetted_contractor | core_ops
    skills: jsonb('skills').$type<string[]>().notNull().default([]),
    maxSpendCents: integer('max_spend_cents').notNull().default(5000),
    slaMinutes: integer('sla_minutes').notNull().default(30),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('specialists_tenant_idx').on(t.tenantId)],
);

export const channelConfigs = pgTable(
  'channel_configs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(), // 'telegram' | 'bark' | 'resend' | 'webhook'
    label: text('label').notNull(),
    routingRole: text('routing_role').notNull().default('owner_normal'),
    enabled: boolean('enabled').notNull().default(true),
    configEnc: text('config_enc').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('channel_configs_tenant_idx').on(t.tenantId)],
);

export const vaultConfigs = pgTable('vault_configs', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  adapterKind: text('adapter_kind').notNull().default('builtin_vault'), // 'bitwarden_serve' | 'builtin_vault'
  endpointUrl: text('endpoint_url').notNull().default('http://127.0.0.1:8087'),
  sessionSecretEnc: text('session_secret_enc'),
  accessMode: text('access_mode').notNull().default('all_except_excluded'), // 'allowlist' | 'all_except_excluded'
  allowedFolders: jsonb('allowed_folders').$type<string[]>().notNull().default([]),
  excludedFolders: jsonb('excluded_folders').$type<string[]>().notNull().default([]),
  allowedDomains: jsonb('allowed_domains').$type<string[]>().notNull().default([]),
  excludedDomains: jsonb('excluded_domains').$type<string[]>().notNull().default([]),
  humanOnlyDomains: jsonb('human_only_domains')
    .$type<string[]>()
    .notNull()
    .default(['accounts.google.com']),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const builtInVaultItems = pgTable(
  'built_in_vault_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    domain: text('domain').notNull(),
    folder: text('folder').notNull().default('default'),
    itemType: text('item_type').notNull().default('login'), // 'login' | 'note' (cards forbidden)
    usernameEnc: text('username_enc').notNull(),
    passwordEnc: text('password_enc').notNull(),
    totpSeedEnc: text('totp_seed_enc'),
    allowHqAutologin: boolean('allow_hq_autologin').notNull().default(false),
    humanOnly: boolean('human_only').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('built_in_vault_items_tenant_domain_idx').on(t.tenantId, t.domain)],
);

export const verificationInboxes = pgTable(
  'verification_inboxes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    adapterKind: text('adapter_kind').notNull().default('inbound_webhook'), // 'inbound_webhook' | 'imap_readonly' | 'gmail_readonly'
    inboxAddress: text('inbox_address').notNull(),
    inboundTokenHash: text('inbound_token_hash'),
    credentialsEnc: text('credentials_enc'),
    allowedSenderDomains: jsonb('allowed_sender_domains').$type<string[]>().notNull().default([]),
    maxAgeSeconds: integer('max_age_seconds').notNull().default(300),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('verification_inboxes_tenant_idx').on(t.tenantId)],
);

export const verificationOtps = pgTable(
  'verification_otps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    senderDomain: text('sender_domain').notNull(),
    codeEnc: text('code_enc').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('verification_otps_tenant_received_idx').on(t.tenantId, t.receivedAt)],
);

export const escalations = pgTable(
  'escalations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    apiKeyId: uuid('api_key_id')
      .notNull()
      .references(() => agentApiKeys.id),
    idempotencyKey: text('idempotency_key').notNull(),
    kind: text('kind').notNull(),
    urgency: text('urgency').notNull().default('normal'),
    status: text('status').notNull().default('open'),
    summary: text('summary').notNull(),
    contextJson: jsonb('context_json').$type<Record<string, unknown>>().notNull().default({}),
    requestedSpendCents: integer('requested_spend_cents').notNull().default(0),
    irreversible: boolean('irreversible').notNull().default(false),
    targetDomain: text('target_domain'),
    loginProvider: text('login_provider'),
    refusalReason: text('refusal_reason'),
    policyEnvelopeJson: jsonb('policy_envelope_json').$type<PolicyEnvelope>().notNull(),
    assignedTier: text('assigned_tier').notNull().default('owner'),
    assignedSpecialistId: uuid('assigned_specialist_id').references(() => specialists.id, {
      onDelete: 'set null',
    }),
    resolvedByTier: text('resolved_by_tier'),
    resolvedByActorId: text('resolved_by_actor_id'),
    directiveType: text('directive_type'),
    directiveChosenOption: text('directive_chosen_option'),
    directiveMessage: text('directive_message'),
    directiveData: jsonb('directive_data').$type<Record<string, unknown>>(),
    callbackWebhookUrl: text('callback_webhook_url'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('escalations_tenant_idem_uq').on(t.tenantId, t.idempotencyKey),
    index('escalations_tenant_status_idx').on(t.tenantId, t.status),
  ],
);

export const spendLedgerEntries = pgTable(
  'spend_ledger_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    escalationId: uuid('escalation_id')
      .notNull()
      .references(() => escalations.id, { onDelete: 'cascade' }),
    tier: text('tier').notNull(),
    amountCents: integer('amount_cents').notNull(),
    status: text('status').notNull().default('reserved'), // 'reserved' | 'committed' | 'released'
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('spend_ledger_tenant_tier_created_idx').on(t.tenantId, t.tier, t.createdAt)],
);

export const remoteSessions = pgTable(
  'remote_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    escalationId: uuid('escalation_id')
      .notNull()
      .references(() => escalations.id, { onDelete: 'cascade' }),
    mode: text('mode').notNull(), // 'managed_novnc_proxy' | 'external_link'
    label: text('label'),
    targetHost: text('target_host'),
    targetPort: integer('target_port'),
    externalUrlEnc: text('external_url_enc'),
    portalTokenHash: text('portal_token_hash').notNull().unique(),
    status: text('status').notNull().default('pending'), // 'pending' | 'active' | 'handed_back' | 'revoked' | 'expired'
    activeHolderKind: text('active_holder_kind'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revocationReason: text('revocation_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('remote_sessions_tenant_escalation_idx').on(t.tenantId, t.escalationId)],
);

export const auditLog = pgTable(
  'audit_log',
  {
    seq: bigserial('seq', { mode: 'number' }).primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    escalationId: uuid('escalation_id'),
    eventType: text('event_type').notNull(),
    actorKind: text('actor_kind').notNull(),
    actorId: text('actor_id').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    prevHash: text('prev_hash').notNull(),
    entryHash: text('entry_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('audit_log_tenant_seq_idx').on(t.tenantId, t.seq)],
);

export const telegramMessageLinks = pgTable(
  'telegram_message_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    escalationId: uuid('escalation_id')
      .notNull()
      .references(() => escalations.id, { onDelete: 'cascade' }),
    chatId: text('chat_id').notNull(),
    messageId: text('message_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('telegram_message_links_tenant_chat_msg_uq').on(t.tenantId, t.chatId, t.messageId),
  ],
);
