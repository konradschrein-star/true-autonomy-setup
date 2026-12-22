import type { PGlite } from '@electric-sql/pglite';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { drizzle as drizzlePostgres } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';

export type TrueAutonomyDb = PgDatabase<PgQueryResultHKT, typeof schema>;

export function createPgliteDb(client: PGlite): TrueAutonomyDb {
  return drizzlePglite(client, { schema }) as unknown as TrueAutonomyDb;
}

export function createPostgresDb(connectionString: string): {
  db: TrueAutonomyDb;
  sqlClient: postgres.Sql;
} {
  const sqlClient = postgres(connectionString, { max: 15 });
  const db = drizzlePostgres(sqlClient, { schema }) as unknown as TrueAutonomyDb;
  return { db, sqlClient };
}

/**
 * Idempotent SQL bootstrap creating all multi-tenant tables, indexes, and
 * PostgreSQL Row-Level Security policies. Works identically on Postgres 17
 * and in-memory PGlite for fast seam tests.
 */
export const BOOTSTRAP_SQL = `
CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  owner_display_name TEXT NOT NULL DEFAULT 'Owner',
  plan_tier TEXT NOT NULL DEFAULT 'self_hosted',
  kill_switch_active BOOLEAN NOT NULL DEFAULT FALSE,
  kill_switch_armed_at TIMESTAMPTZ,
  kill_switch_reason TEXT,
  off_hours_config JSONB NOT NULL DEFAULT '{"enabled":false,"timezone":"UTC","windows":[],"strictSleep":false}'::jsonb,
  encrypted_dek TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  session_version INTEGER NOT NULL DEFAULT 1,
  totp_secret_enc TEXT,
  totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash_sha256 TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL DEFAULT 'reset_password',
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS password_reset_tokens_user_idx ON password_reset_tokens (user_id);

CREATE TABLE IF NOT EXISTS tenant_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'owner',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS agent_api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash_sha256 TEXT NOT NULL UNIQUE,
  webhook_url TEXT,
  webhook_secret_enc TEXT,
  max_spend_cents INTEGER,
  max_requests_per_hour INTEGER,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS agent_api_keys_tenant_idx ON agent_api_keys (tenant_id);

CREATE TABLE IF NOT EXISTS tenant_policy_settings (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  team_profile TEXT NOT NULL DEFAULT 'solo_builder',
  autonomy_preset TEXT NOT NULL DEFAULT 'guided',
  hq_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  hq_can_act_on_screen BOOLEAN NOT NULL DEFAULT FALSE,
  hq_can_blind_fill_vault BOOLEAN NOT NULL DEFAULT FALSE,
  hq_single_spend_cap_cents INTEGER NOT NULL DEFAULT 0,
  hq_daily_spend_cap_cents INTEGER NOT NULL DEFAULT 0,
  va_single_spend_cap_cents INTEGER NOT NULL DEFAULT 5000,
  va_daily_spend_cap_cents INTEGER NOT NULL DEFAULT 20000,
  allow_unmanaged_links_for_va BOOLEAN NOT NULL DEFAULT FALSE,
  default_ttl_seconds INTEGER NOT NULL DEFAULT 3600,
  allowed_rfb_hosts JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS policy_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 100,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  match_json JSONB NOT NULL,
  action_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS policy_rules_tenant_priority_idx ON policy_rules (tenant_id, priority);

CREATE TABLE IF NOT EXISTS standing_sops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  body_markdown TEXT NOT NULL,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  version INTEGER NOT NULL DEFAULT 1,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, slug)
);

CREATE TABLE IF NOT EXISTS hq_agent_configs (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  adapter_kind TEXT NOT NULL DEFAULT 'model_api',
  provider TEXT NOT NULL DEFAULT 'openai_compatible',
  endpoint_url TEXT NOT NULL DEFAULT '',
  model_name TEXT NOT NULL DEFAULT '',
  credentials_enc TEXT,
  timeout_seconds INTEGER NOT NULL DEFAULT 30,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS runpod_deployments (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  api_key_enc TEXT NOT NULL,
  vllm_api_key_enc TEXT,
  mode TEXT NOT NULL DEFAULT 'serverless',
  profile_id TEXT NOT NULL DEFAULT 'qwen4_serverless_fp8',
  model_name TEXT NOT NULL DEFAULT 'Qwen/Qwen4-35B-A3B-FP8',
  docker_image TEXT NOT NULL DEFAULT 'vllm/vllm-openai:qwen4',
  gpu_target TEXT NOT NULL DEFAULT 'ADA_48_PRO',
  data_center_id TEXT,
  network_volume_id TEXT,
  network_volume_size_gb INTEGER NOT NULL DEFAULT 80,
  resource_id TEXT,
  endpoint_url TEXT,
  status TEXT NOT NULL DEFAULT 'configured',
  estimated_hourly_cents INTEGER NOT NULL DEFAULT 189,
  estimated_monthly_storage_cents INTEGER NOT NULL DEFAULT 560,
  auto_stop_hours INTEGER NOT NULL DEFAULT 4,
  auto_wired_to_hq BOOLEAN NOT NULL DEFAULT TRUE,
  last_error TEXT,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS specialists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL,
  telegram_chat_id TEXT,
  trust_tier TEXT NOT NULL DEFAULT 'vetted_contractor',
  skills JSONB NOT NULL DEFAULT '[]'::jsonb,
  max_spend_cents INTEGER NOT NULL DEFAULT 5000,
  sla_minutes INTEGER NOT NULL DEFAULT 30,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS specialists_tenant_idx ON specialists (tenant_id);

CREATE TABLE IF NOT EXISTS channel_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  routing_role TEXT NOT NULL DEFAULT 'owner_normal',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  config_enc TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS channel_configs_tenant_idx ON channel_configs (tenant_id);

CREATE TABLE IF NOT EXISTS vault_configs (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  adapter_kind TEXT NOT NULL DEFAULT 'builtin_vault',
  endpoint_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:8087',
  session_secret_enc TEXT,
  access_mode TEXT NOT NULL DEFAULT 'all_except_excluded',
  allowed_folders JSONB NOT NULL DEFAULT '[]'::jsonb,
  excluded_folders JSONB NOT NULL DEFAULT '[]'::jsonb,
  allowed_domains JSONB NOT NULL DEFAULT '[]'::jsonb,
  excluded_domains JSONB NOT NULL DEFAULT '[]'::jsonb,
  human_only_domains JSONB NOT NULL DEFAULT '["accounts.google.com"]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS built_in_vault_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  domain TEXT NOT NULL,
  folder TEXT NOT NULL DEFAULT 'default',
  item_type TEXT NOT NULL DEFAULT 'login',
  username_enc TEXT NOT NULL,
  password_enc TEXT NOT NULL,
  totp_seed_enc TEXT,
  allow_hq_autologin BOOLEAN NOT NULL DEFAULT FALSE,
  human_only BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS built_in_vault_items_tenant_domain_idx ON built_in_vault_items (tenant_id, domain);

CREATE TABLE IF NOT EXISTS verification_inboxes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  adapter_kind TEXT NOT NULL DEFAULT 'inbound_webhook',
  inbox_address TEXT NOT NULL,
  inbound_token_hash TEXT,
  credentials_enc TEXT,
  allowed_sender_domains JSONB NOT NULL DEFAULT '[]'::jsonb,
  max_age_seconds INTEGER NOT NULL DEFAULT 300,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS verification_inboxes_tenant_idx ON verification_inboxes (tenant_id);

CREATE TABLE IF NOT EXISTS verification_otps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sender_domain TEXT NOT NULL,
  code_enc TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS verification_otps_tenant_received_idx ON verification_otps (tenant_id, received_at);

CREATE TABLE IF NOT EXISTS escalations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  api_key_id UUID NOT NULL REFERENCES agent_api_keys(id),
  idempotency_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  urgency TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'open',
  summary TEXT NOT NULL,
  context_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  requested_spend_cents INTEGER NOT NULL DEFAULT 0,
  irreversible BOOLEAN NOT NULL DEFAULT FALSE,
  target_domain TEXT,
  login_provider TEXT,
  refusal_reason TEXT,
  policy_envelope_json JSONB NOT NULL,
  assigned_tier TEXT NOT NULL DEFAULT 'owner',
  assigned_specialist_id UUID REFERENCES specialists(id) ON DELETE SET NULL,
  resolved_by_tier TEXT,
  resolved_by_actor_id TEXT,
  directive_type TEXT,
  directive_chosen_option TEXT,
  directive_message TEXT,
  directive_data JSONB,
  callback_webhook_url TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS escalations_tenant_status_idx ON escalations (tenant_id, status);

CREATE TABLE IF NOT EXISTS spend_ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  escalation_id UUID NOT NULL REFERENCES escalations(id) ON DELETE CASCADE,
  tier TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'reserved',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS spend_ledger_tenant_tier_created_idx ON spend_ledger_entries (tenant_id, tier, created_at);

CREATE TABLE IF NOT EXISTS remote_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  escalation_id UUID NOT NULL REFERENCES escalations(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  label TEXT,
  target_host TEXT,
  target_port INTEGER,
  external_url_enc TEXT,
  portal_token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  active_holder_kind TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revocation_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS remote_sessions_tenant_escalation_idx ON remote_sessions (tenant_id, escalation_id);

CREATE TABLE IF NOT EXISTS audit_log (
  seq BIGSERIAL PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  escalation_id UUID,
  event_type TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_log_tenant_seq_idx ON audit_log (tenant_id, seq);

CREATE TABLE IF NOT EXISTS telegram_message_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  escalation_id UUID NOT NULL REFERENCES escalations(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, chat_id, message_id)
);

ALTER TABLE tenant_policy_settings ADD COLUMN IF NOT EXISTS team_profile TEXT NOT NULL DEFAULT 'solo_builder';
ALTER TABLE tenant_policy_settings ADD COLUMN IF NOT EXISTS autonomy_preset TEXT NOT NULL DEFAULT 'guided';
ALTER TABLE tenant_policy_settings ADD COLUMN IF NOT EXISTS hq_screen_simple_human_tasks BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret_enc TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE agent_api_keys ADD COLUMN IF NOT EXISTS max_spend_cents INTEGER;
ALTER TABLE agent_api_keys ADD COLUMN IF NOT EXISTS max_requests_per_hour INTEGER;
`;

export const RLS_SQL = `
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'agent_api_keys', 'tenant_policy_settings', 'policy_rules', 'standing_sops',
    'hq_agent_configs', 'runpod_deployments', 'specialists', 'channel_configs', 'vault_configs',
    'built_in_vault_items', 'verification_inboxes', 'verification_otps', 'escalations',
    'spend_ledger_entries', 'remote_sessions', 'audit_log', 'telegram_message_links'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I USING (NULLIF(current_setting(''app.current_tenant_id'', true), '''') IS NULL OR tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)',
      tbl
    );
  END LOOP;
END $$;
`;

export async function bootstrapDatabase(
  target: PGlite | postgres.Sql,
): Promise<void> {
  if ('exec' in target && typeof target.exec === 'function') {
    await target.exec(BOOTSTRAP_SQL);
    await target.exec(RLS_SQL);
    return;
  }
  const sqlClient = target as postgres.Sql;
  await sqlClient.unsafe(BOOTSTRAP_SQL);
  await sqlClient.unsafe(RLS_SQL);
}
