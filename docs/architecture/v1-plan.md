# True Autonomy — v1 Technical Architecture Plan

**Status:** Historical pre-implementation design blueprint (see `packages/` and `docs/integrations/` for the live v0.1 implementation and exact route contracts)
**Target Repo:** `https://github.com/konradschrein-star/true-autonomy-setup` (standalone monorepo; zero coupling to external workspaces)
**Domain Vocabulary:** All capitalized domain terms follow [`GLOSSARY.md`](../../GLOSSARY.md). Architectural module terms (**Module**, **Interface**, **Implementation**, **Depth**, **Seam**, **Adapter**, **Leverage**, **Locality**) follow the deep-module design discipline.
**Prior-Art Grounding:** Informed by [`docs/research/prior-art.md`](../research/prior-art.md) and locked by [`docs/adr/0001`–`0005`](../adr/).

---

## 1. System Context & Trust Boundary

True Autonomy operates as a **standalone, multi-tenant, self-hostable trust boundary** positioned between autonomous **Worker Agents** and real-world authority, credentials, remote screens, and human **Specialists**.

```mermaid
flowchart TD
    subgraph External["External Untrusted Callers (Zero Internal Visibility)"]
        W1["Claude Code / Codex / Antigravity"]
        W2["Orchestrators (n8n / LangGraph / Custom)"]
        W3["Custom MCP or HTTP Agents"]
    end

    subgraph Facade["Opaque Owner Facade (packages/mcp-client & packages/server)"]
        MCP["MCP 2026-07-28 Tasks + Streamable HTTP"]
        REST["3-Endpoint REST + HMAC Webhooks"]
    end

    subgraph Core["Isolated Control Plane (packages/core & packages/server)"]
        KS["Global Kill Switch (Per-Tenant)"]
        PG["Deterministic Policy Gate -> Policy Envelope"]
        SM["Postgres 17 State Machine + pg-boss Timers"]
        AUD["Hash-Chained Append-Only Audit Log"]

        subgraph Tiers["3-Tier Resolution Ladder"]
            T1["Tier 1: HQ Supervisor (Pluggable Model / Self-Hosted Agent)"]
            T2["Tier 2: Specialists (External Pro / Vetted Contractor / Core Ops)"]
            T3["Tier 3: Owner (Telegram + Bark Critical Push + Off-Hours)"]
        end

        subgraph LoginBroker["Login Broker & Remote Handoff"]
            VNC["Managed noVNC WS-to-RFB Proxy + External Link Adapter"]
            VAULT["VaultAdapter (Live Bitwarden bw serve / Built-In AES-256-GCM)"]
            INBOX["VerificationInboxAdapter (Inbound Webhook / Scoped IMAP-Gmail)"]
        end
    end

    subgraph Web["UI Surfaces (packages/web - Next.js 15)"]
        COCKPIT["Owner Cockpit (Kill Switch, Inbox, Policies, Vault, Audit)"]
        PORTAL["Zero-Login Specialist & Login Portal (noVNC + Blind-Fill + Handback)"]
    end

    W1 --> MCP
    W2 --> REST
    W3 --> MCP
    W3 --> REST

    MCP --> KS
    REST --> KS
    KS --> PG
    PG --> SM
    SM --> AUD

    SM --> T1
    SM --> T2
    SM --> T3

    T1 -. "Policy-Clamped Blind-Fill / Screen Action" .-> VNC
    T1 -. "Allowlisted Credentials Only (No Cards)" .-> VAULT
    T1 -. "Scoped 5-Min OTP Only" .-> INBOX

    T2 --> PORTAL
    T3 --> COCKPIT
    PORTAL --> VNC
    VNC --> VAULT
    VNC --> INBOX
```

### Core Security Invariants
1. **Opaque Owner Facade ([ADR-0001](../adr/0001-opaque-owner-facade.md)):** Calling **Worker Agents** only ever see the **Owner Display Name** (e.g., `"Owner"` or `"Alex"`). They never see internal tiers, **Policy Gate** rules, **Standing SOPs**, **Specialist** names, or vault configurations.
2. **Fail-Closed Isolation:** Every external **Owner Request** is treated as untrusted input. Timeouts, kill-switch trips, unknown vault items, or missing tenant configs always fail closed (`expired`, `halted_by_kill_switch`, or escalated upward) — never auto-approved.
3. **Zero Workspace Coupling:** External orchestrators and agent harnesses integrate exclusively as black-box API/MCP callers using a per-tenant hashed API key. Zero code is shared or imported across repos.
4. **Zero Secret Leakage to Workers or VAs:** Passwords and TOTP seeds never enter Postgres metadata, logs, **Owner Directives**, or a **Vetted Contractor**'s browser DOM. Authentication happens via server-side RFB **Blind-Fill** over our managed noVNC proxy.

---

## 2. Monorepo Layout & Deep Module Architecture

A lean **4-package pnpm monorepo** (Node.js `>= 22`, ESM, TypeScript `5.8`, strict Zod schemas):

```text
true-autonomy/
├── README.md                      # Includes Agent & Workspace Isolation Notice
├── GLOSSARY.md                    # Ubiquitous language (External vs. Internal)
├── .project_state.md              # Project memory
├── pnpm-workspace.yaml
├── docker-compose.yml             # 1-command self-host (Postgres 17 + server + web + optional bw-serve)
├── docs/
│   ├── research/prior-art.md
│   ├── adr/0001..0005.md
│   └── architecture/v1-plan.md
└── packages/
    ├── core/                      # Deep domain modules (zero HTTP/Next.js deps; tested via PGlite)
    │   ├── src/
    │   │   ├── db/                # Drizzle schema, RLS helpers, migrations
    │   │   ├── policy/            # PolicyGate module (deterministic evaluator + PolicyEnvelope)
    │   │   ├── escalation/        # EscalationEngine deep module (state machine + KillSwitch + facade projection)
    │   │   ├── triage/            # TriageCoordinator module (3-tier routing + monotonic clamping)
    │   │   ├── vault/             # VaultBroker module (card block, policy scoping, TOTP, Blind-Fill orchestration)
    │   │   ├── audit/             # AuditLedger module (SHA-256 hash-chained append-only writer & verifier)
    │   │   └── ports/             # Minimal interfaces at real seams (>= 2 adapters each)
    │   └── test/                  # Vitest + PGlite seam tests (never co-located with src)
    ├── server/                    # Hono API, MCP 2026-07-28 Server, WS noVNC Proxy, pg-boss worker, adapters
    │   ├── src/
    │   │   ├── facade/            # Opaque Owner-Facade REST + MCP Streamable HTTP + HMAC webhook sender
    │   │   ├── cockpit/           # Tenant-authenticated Owner & Core Ops control-plane routes
    │   │   ├── portal/            # Single-use signed Specialist & Login Portal routes
    │   │   ├── novnc/             # Managed WS-to-RFB proxy + server-side RFB keystroke Blind-Fill + socket registry
    │   │   ├── adapters/
    │   │   │   ├── hq/            # ModelApiHqAdapter (OpenAI/Ollama/Anthropic/Gemini) + ExternalRunnerHqAdapter
    │   │   │   ├── vault/         # BitwardenServeVaultAdapter + BuiltInEncryptedVaultAdapter
    │   │   │   ├── inbox/         # InboundWebhookInboxAdapter + ImapGmailInboxAdapter
    │   │   │   ├── remote/        # ManagedNoVncSessionAdapter + ExternalLinkSessionAdapter
    │   │   │   └── channels/      # TelegramChannelAdapter + BarkChannelAdapter + ResendEmailAdapter + WebhookChannelAdapter
    │   │   └── jobs/              # pg-boss timer workers (TTL expiry, off-hours release, SLA reroute, webhook retries)
    │   └── test/
    ├── web/                       # Next.js 15 + React 19 + Tailwind v4 + shadcn/ui (SCS Obsidian / Gallery palette)
    │   ├── src/app/
    │   │   ├── (cockpit)/         # Owner Cockpit (Kill Switch, Inbox, Policies, Vault, Roster, Channels, Audit)
    │   │   └── portal/[token]/    # Zero-login Specialist & Login Portal (noVNC viewport + Blind-Fill + Handback)
    │   └── test/
    └── mcp-client/                # Tiny standalone stdio-to-HTTP MCP wrapper (`npx true-autonomy-mcp`)
        └── src/index.ts           # Drop-in for Claude Code, Codex, Antigravity, Cursor
```

### Deep Modules & Seam Discipline
Every seam below passes the **two-adapter rule** (zero speculative indirection):

| Module | Depth / Responsibility | Seam / Port | Real Adapters (v1) |
| :--- | :--- | :--- | :--- |
| **`EscalationEngine`** | Owns full ticket lifecycle, idempotency, spend ledger accounting, Kill Switch enforcement, hash-chained audit writes, and External Facade projection. | Internal local-substitutable Postgres (no external repo port — tested directly against PGlite). | Postgres 17 (prod), PGlite (tests). |
| **`PolicyGate`** | Pure deterministic evaluator computing `PolicyEnvelope` from tenant rules, rolling spend ledger, Kill Switch state, Off-Hours Window, and Vault Policy. | In-process pure module (no adapter needed). | Direct execution in prod & tests. |
| **`TriageCoordinator`** | Runs 3-tier ladder clamped strictly by `PolicyEnvelope`; handles fast sync replies, HQ screen/login actions, Specialist dispatch, and Owner interrupts. | `HqAgentAdapter`, `ChannelAdapter`, `TimerScheduler` | `ModelApiHqAdapter` + `ExternalRunnerHqAdapter` + `InMemoryHqAdapter`; `Telegram` + `Bark` + `Resend` + `Webhook` + `InMemoryChannel`; `PgBossScheduler` + `FakeClockScheduler`. |
| **`VaultBroker`** | Enforces hard `type = 3` payment-card deny, tenant allowlist/denylist Vault Policy, live RFC 6238 TOTP generation, 5-min OTP extraction, and audited Blind-Fill commands. | `VaultAdapter`, `VerificationInboxAdapter` | `BitwardenServeVaultAdapter` + `BuiltInEncryptedVaultAdapter` + `FakeVaultAdapter`; `InboundWebhookInboxAdapter` + `ImapGmailInboxAdapter` + `FakeInboxAdapter`. |
| **`RemoteSessionBroker`** | Mints single-use 60s attach tokens, enforces RFB egress allowlists, indexes live sockets for instant Kill Switch/Handback revocation, and injects RFB Blind-Fill keystrokes. | `RemoteSessionAdapter` | `ManagedNoVncSessionAdapter` + `ExternalLinkSessionAdapter` + `FakeRemoteSessionAdapter`. |

---

## 3. Domain Model, State Machine & Multi-Tenant Postgres Schema

### 3.1 Internal Escalation State Machine vs. External Facade Projection

```mermaid
stateDiagram-v2
    [*] --> open : contact_owner
    open --> halted_by_kill_switch : Kill Switch active
    open --> triaging : PolicyGate -> PolicyEnvelope

    triaging --> hq_acting : Policy allows Tier 1 HQ Supervisor
    triaging --> awaiting_specialist : Policy routes Tier 2 (CAPTCHA / Vetted Task)
    triaging --> awaiting_owner : Policy forces Tier 3 (Over cap / Irreversible / Passkey)
    triaging --> upheld_refusal : Policy hard-denies unsafe request

    hq_acting --> resolved_for_agent : HQ resolves within PolicyEnvelope
    hq_acting --> awaiting_specialist : HQ escalates to human Specialist
    hq_acting --> awaiting_owner : HQ escalates to Owner
    hq_acting --> halted_by_kill_switch : Owner triggers Kill Switch

    awaiting_specialist --> awaiting_handback_review : External Pro / VA clicks Handback
    awaiting_specialist --> awaiting_owner : Specialist SLA breach / Escalate up
    awaiting_specialist --> expired : TTL elapsed (fail closed)
    awaiting_specialist --> halted_by_kill_switch : Kill Switch

    awaiting_handback_review --> resolved_for_agent : PolicyGate re-check passes
    awaiting_handback_review --> awaiting_owner : Handback exceeds scope/spend

    awaiting_owner --> resolved_for_agent : Owner answers / handles externally / clarifies / terminates
    awaiting_owner --> upheld_refusal : Owner confirms Agent Refusal
    awaiting_owner --> expired : TTL elapsed / Off-Hours expired (fail closed)
    awaiting_owner --> halted_by_kill_switch : Kill Switch

    open --> cancelled : cancel_owner_request
    awaiting_specialist --> cancelled : cancel_owner_request
    awaiting_owner --> cancelled : cancel_owner_request
```

**External Facade State Projection (what `check_owner_reply` returns to the Worker Agent):**
- `open`, `triaging`, `hq_acting`, `awaiting_specialist`, `awaiting_handback_review`, `awaiting_owner` → **`waiting_for_owner`**
- `resolved_for_agent` → **`directive_ready`** (carries `directive_type`: `approved` | `resume_with_instructions` | `handled_externally_resume` | `terminate_task`)
- `upheld_refusal` → **`directive_ready`** (carries `directive_type: "refusal_upheld"`)
- `halted_by_kill_switch` → **`directive_ready`** (carries `directive_type: "terminate_task"`, message framed as Owner immediate stop)
- `expired` → **`expired`** (fail-closed instruction: do not proceed)
- `cancelled` → **`cancelled`**

### 3.2 Multi-Tenant PostgreSQL 17 + Drizzle Schema

Every tenant-scoped table carries `tenant_id UUID NOT NULL REFERENCES tenants(id)` and enforces PostgreSQL **Row-Level Security (`ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`)** bound to `current_setting('app.current_tenant_id', true)::uuid` set inside every Drizzle transaction wrapper (`withTenantTx(tenantId, fn)`).

#### Core Tables

1. **`tenants`**
   - `id` (uuid PK), `slug` (text unique), `name` (text)
   - `owner_display_name` (text NOT NULL DEFAULT `'Owner'`) — interpolated into the Owner Facade
   - `plan_tier` (enum: `'self_hosted' | 'starter' | 'pro' | 'team'`)
   - `kill_switch_active` (boolean NOT NULL DEFAULT `false`), `kill_switch_armed_at` (timestamptz), `kill_switch_reason` (text)
   - `off_hours_config` (jsonb: `{ timezone, windows: [{ days: number[], startHHMM, endHHMM }], strictSleep: boolean }`)
   - `encrypted_dek` (bytea NOT NULL) — per-tenant Data Encryption Key wrapped by root KMS/env Master KEK (`AES-256-GCM`)
   - `created_at`, `updated_at`

2. **`users` & `tenant_memberships`**
   - Standard email/password (Argon2id) + optional GitHub/Google OAuth for Cockpit login; membership roles: `'owner' | 'core_ops'`.

3. **`agent_api_keys`** (external Worker Agent credentials)
   - `id` (uuid PK), `tenant_id`, `label` (text — e.g. `"prod-orchestrator"`, `"claude-code-laptop"`, `"browser-worker"`)
   - `key_prefix` (text — `ta_live_xxxx`), `key_hash_sha256` (text unique)
   - `webhook_url` (text nullable), `webhook_secret_enc` (bytea nullable)
   - `default_budget_cap_cents` (integer), `revoked_at` (timestamptz nullable), `last_used_at` (timestamptz)

4. **`policy_rules`** (deterministic Policy Gate rules per tenant)
   - `id` (uuid PK), `tenant_id`, `priority` (int), `enabled` (boolean), `name` (text)
   - `match` (jsonb: `{ kinds?, urgencies?, domains?, irreversible?, minSpendCents?, hasRemoteSession?, requiresLogin? }`)
   - `action` (jsonb: `{ maxTierAllowed, forceMinTier?, blockHqAgent?, blockExternalLinks?, maxAutoSpendCents?, requireOwnerReviewOnHandback?, hardDeny?, ttlSeconds? }`)
   - **Tenant Global Policy Defaults** (`tenant_policy_settings`):
     - `hq_single_spend_cap_cents` (int DEFAULT `0`), `hq_daily_spend_cap_cents` (int DEFAULT `0`)
     - `va_single_spend_cap_cents` (int DEFAULT `5000`), `va_daily_spend_cap_cents` (int DEFAULT `20000`)
     - `allow_unmanaged_links_for_va` (boolean DEFAULT `false`)
     - `default_ttl_seconds` (int DEFAULT `3600`)

5. **`standing_sops`** (versioned SOPs owned strictly inside this trust boundary)
   - `id` (uuid PK), `tenant_id`, `slug` (text), `title` (text), `body_markdown` (text), `tags` (text[]), `version` (int), `active` (boolean), `updated_by`, `updated_at`

6. **`hq_agent_configs`** (pluggable Tier 1 HQ Supervisor per tenant)
   - `id` (uuid PK), `tenant_id`, `enabled` (boolean), `adapter_kind` (enum: `'model_api' | 'external_runner'`)
   - `provider` (enum: `'openai_compatible' | 'anthropic' | 'gemini' | 'ollama' | 'webhook_runner' | 'local_command'`)
   - `endpoint_url` (text), `model_name` (text), `credentials_enc` (bytea)
   - `can_act_on_screen` (boolean DEFAULT `false`), `can_blind_fill_vault` (boolean DEFAULT `false`)
   - `max_steps_per_escalation` (int DEFAULT `15`), `timeout_seconds` (int DEFAULT `45`)

7. **`specialists`** (Tier 2 human roster)
   - `id` (uuid PK), `tenant_id`, `display_name` (text), `email` (text), `telegram_chat_id` (text nullable)
   - `trust_tier` (enum: `'external_pro' | 'vetted_contractor' | 'core_ops'`)
   - `skills` (text[] — e.g. `['captcha', 'google_signin', 'accounting', 'legal', 'billing', 'ops']`)
   - `max_spend_cents` (int), `sla_minutes` (int DEFAULT `30`), `hourly_rate_cents` (int nullable)
   - `active` (boolean DEFAULT `true`), `availability_schedule` (jsonb)

8. **`channel_configs`** (Telegram, Bark, Resend, Custom Webhook per tenant)
   - `id` (uuid PK), `tenant_id`, `kind` (enum: `'telegram' | 'bark' | 'resend' | 'webhook'`)
   - `label` (text), `enabled` (boolean), `config_enc` (bytea — bot token, chat ID, Bark push URL + default sound/volume, Resend key + from address, webhook URL + secret)
   - `routing_role` (enum: `'owner_normal' | 'owner_critical' | 'specialist_dispatch'`)

9. **`vault_configs` & `built_in_vault_items`** (Login Broker storage — zero Bitwarden sync!)
   - `vault_configs`: `id`, `tenant_id`, `adapter_kind` (`'bitwarden_serve' | 'builtin_vault'`), `endpoint_url` (e.g. loopback/Tailscale `http://127.0.0.1:8087`), `session_secret_enc` (bytea), `access_mode` (`'allowlist' | 'all_except_excluded'`), `allowed_folders` (text[]), `excluded_folders` (text[]), `excluded_domains` (text[]), `human_only_domains` (text[] — e.g. banking/root cloud), `hard_block_payment_cards` (boolean NOT NULL DEFAULT `true` — immutable invariant enforced in code!)
   - `built_in_vault_items` (for SaaS tenants without Bitwarden): `id`, `tenant_id`, `label`, `domain`, `folder`, `item_type` (`'login' | 'note'` — never `'card'`), `username_enc` (bytea), `password_enc` (bytea), `totp_seed_enc` (bytea nullable), `allow_hq_autologin` (boolean DEFAULT `false`), `human_only` (boolean DEFAULT `false`)

10. **`verification_inboxes`** (Verification Code extraction)
    - `id`, `tenant_id`, `adapter_kind` (`'inbound_webhook' | 'imap_readonly' | 'gmail_readonly'`), `inbox_address` (text), `inbound_token_hash` (text), `credentials_enc` (bytea), `allowed_sender_domains` (text[]), `max_age_seconds` (int DEFAULT `300`)

11. **`escalations`** (the durable state machine table)
    - `id` (uuid PK), `tenant_id`, `api_key_id` (FK `agent_api_keys`)
    - `idempotency_key` (text NOT NULL) — **UNIQUE (`tenant_id`, `idempotency_key`)**
    - `kind` (enum: `'approval' | 'blocker' | 'human_task' | 'login_required' | 'refusal' | 'clarification'`)
    - `urgency` (enum: `'normal' | 'high' | 'critical'`)
    - `status` (enum: `'open' | 'triaging' | 'hq_acting' | 'awaiting_specialist' | 'awaiting_owner' | 'awaiting_handback_review' | 'resolved_for_agent' | 'upheld_refusal' | 'halted_by_kill_switch' | 'expired' | 'cancelled'`)
    - `summary` (text), `context_json` (jsonb — structured form fields/options/metadata, scrubbed against raw secret patterns)
    - `requested_spend_cents` (int DEFAULT `0`), `irreversible` (boolean DEFAULT `false`), `target_domain` (text nullable), `login_provider` (enum nullable: `'google' | 'password_totp' | 'email_otp' | 'passkey' | 'generic'`)
    - `refusal_reason` (text nullable — populated when `kind = 'refusal'`)
    - `policy_envelope_json` (jsonb NOT NULL — immutable snapshot of Policy Gate output)
    - `assigned_tier` (enum: `'hq_agent' | 'specialist' | 'owner'`), `assigned_specialist_id` (uuid nullable FK `specialists`)
    - `resolved_by_tier` (enum nullable), `resolved_by_actor_id` (text nullable)
    - `directive_type` (enum nullable: `'approved' | 'resume_with_instructions' | 'handled_externally_resume' | 'terminate_task' | 'refusal_upheld'`)
    - `directive_message` (text nullable), `directive_data` (jsonb nullable)
    - `callback_webhook_url` (text nullable), `expires_at` (timestamptz NOT NULL), `resolved_at` (timestamptz nullable), `created_at`, `updated_at`

12. **`spend_ledger_entries`** (defeats split-spend ceiling bypass!)
    - `id`, `tenant_id`, `escalation_id`, `tier` (`'hq_agent' | 'specialist' | 'owner'`), `amount_cents` (int NOT NULL), `status` (`'reserved' | 'committed' | 'released'`), `created_at`
    - Indexed on `(tenant_id, tier, created_at)` for atomic rolling 24h sum checks inside the Policy Gate transaction.

13. **`remote_sessions`** (Managed noVNC & External Links)
    - `id` (uuid PK), `tenant_id`, `escalation_id` (FK `escalations`)
    - `mode` (enum: `'managed_novnc_proxy' | 'external_link'`)
    - `target_host` (text — validated against tenant RFB allowlist for managed mode), `target_port` (int nullable), `external_url_enc` (bytea nullable)
    - `portal_token_hash` (text unique — single-use / scoped portal join hash)
    - `status` (enum: `'pending' | 'active' | 'handed_back' | 'revoked' | 'expired'`)
    - `active_holder_kind` (enum nullable: `'hq_agent' | 'specialist' | 'owner'`), `expires_at` (timestamptz), `revoked_at` (timestamptz nullable), `revocation_reason` (text nullable)

14. **`audit_log`** (hash-chained append-only ledger — `UPDATE`/`DELETE` revoked at DB role level)
    - `seq` (bigserial PK), `tenant_id` (uuid NOT NULL), `escalation_id` (uuid nullable)
    - `event_type` (text — e.g. `escalation.created`, `policy.evaluated`, `hq.action`, `vault.blind_fill`, `inbox.otp_fetched`, `remote.attached`, `remote.revoked`, `handback.submitted`, `kill_switch.armed`, `directive.issued`)
    - `actor_kind` (`'worker' | 'policy_gate' | 'hq_agent' | 'specialist' | 'owner' | 'system'`), `actor_id` (text)
    - `payload_json` (jsonb — scrubbed; zero secrets ever logged)
    - `prev_hash` (text NOT NULL), `entry_hash` (text NOT NULL — `SHA-256(prev_hash || tenant_id || seq || event_type || canonical_json)`)
    - `created_at` (timestamptz NOT NULL DEFAULT `now()`)

---

## 4. Deterministic Policy Gate, Kill Switch & 3-Tier Triage Loop

### 4.1 Deterministic Pre-LLM Policy Gate (Layer 0)
Every incoming **Owner Request** enters a single PostgreSQL transaction:
1. **Idempotency Check:** If `(tenant_id, idempotency_key)` exists, return the existing projected state immediately (zero duplicate dispatches or Bark alerts).
2. **Global Kill Switch Check (Hard Invariant #1):** If `tenant.kill_switch_active === true`, transition immediately to `halted_by_kill_switch`, emit an audit row, and return `directive_type: "terminate_task"` framed from `owner_display_name`.
3. **Rolling Spend Ceiling Check (Hard Invariant #2):** Query `spend_ledger_entries` for the tenant's 24h rolling total + `requested_spend_cents`. If it exceeds Tier 1 (`hq_agent`) cap, bar Tier 1; if it exceeds Tier 2 (`specialist`) cap, force Tier 3 (`owner`). Reserve budget atomically if allowed.
4. **Hard Action-Class & Human-Only Invariants (Hard Invariants #3–#6):**
   - **Payment Cards (`Bitwarden type = 3`):** Unconditionally forbidden from `hq_agent` and `specialist` Blind-Fill. Any request requiring a credit card / payment confirmation deterministically requires `owner` (or explicit `core_ops` policy).
   - **CAPTCHAs & WebAuthn Passkeys (`kind = 'human_task'` or `login_provider = 'passkey'`):** Deterministically barred from `hq_agent` — routes to `specialist` (Tier 2 Vetted Contractor / Core Ops) or `owner` (Tier 3).
   - **Irreversible External / Legal Commitments (`irreversible = true`):** Deterministically barred from `hq_agent`; routes to `owner` unless an explicit tenant rule delegates to `core_ops`.
   - **Unmanaged Remote Links (`mode = 'external_link'`):** Allowed only for `owner` and `core_ops` unless `allow_unmanaged_links_for_va === true`.
   - **Vault Domain Check (`login_required`):** Evaluates `vault_configs` (`allowlist` OR `all_except_excluded` minus `human_only_domains`). If target domain is `human_only` (e.g., primary Google account, bank, billing), `allow_hq_blind_fill = false` and `min_tier = 'owner'` (or `'core_ops'`).
5. **Agent Refusal Rule:** When `kind = 'refusal'`, log explicitly as an **Agent Refusal**, bar the **HQ Supervisor** from instructing the worker to bypass its own safety boundary, and allow resolution ONLY via: (a) handling the step externally, (b) clarifying/narrowing scope, (c) terminating cleanly, or (d) upholding the refusal.
6. **Emit Immutable `PolicyEnvelope`:**
   ```typescript
   type PolicyEnvelope = {
     allowedTiers: readonly ('hq_agent' | 'specialist' | 'owner')[];
     startingTier: 'hq_agent' | 'specialist' | 'owner';
     allowedDirectives: readonly DirectiveType[];
     maxSpendCents: number;
     allowHqScreenAction: boolean;
     allowHqBlindFill: boolean;
     allowedVaultRefs: readonly string[];     // empty if vault denied; NEVER includes type=3 cards
     allowUnmanagedRemoteLink: boolean;
     requireHandbackRevalidation: boolean;
     offHoursActive: boolean;
     allowBarkCriticalOverride: boolean;
     ttlSeconds: number;
     reasons: readonly string[];              // human-readable audit trace
   };
   ```

### 4.2 3-Tier Triage & Execution Loop (Monotonic Confinement)
- **Tier 1 — HQ Supervisor (`hq_acting`, only if `'hq_agent' ∈ PolicyEnvelope.allowedTiers`):**
  - Receives the Escalation summary, active tenant **Standing SOPs**, and the **Policy Envelope** boundaries.
  - Runs via the tenant's configured **`HqAgentAdapter`**:
    - **`ModelApiHqAdapter`**: Calls any configured OpenAI-compatible, Ollama, Anthropic, or Gemini endpoint with structured Zod JSON output (`resolve_directly` | `escalate_to_specialist` | `escalate_to_owner` | `uphold_refusal`). Can inspect an attached noVNC screenshot if vision is enabled.
    - **`ExternalRunnerHqAdapter`**: Calls the tenant's own self-hosted agent runner (webhook or local Codex/Claude/AGY/CUA daemon) with a short-lived scoped capability token (`hq_run_token`, invalidated immediately on completion or Kill Switch). That runner can operate the attached Managed noVNC session and call strictly scoped server endpoints (`POST /internal/hq/blind-fill`, `POST /internal/hq/email-otp`) — the server re-checks `PolicyEnvelope` on every single tool call!
  - **Monotonic Clamping:** If the HQ Supervisor emits a directive outside `PolicyEnvelope.allowedDirectives`, tries to spend above `maxSpendCents`, or touches an unpermitted domain/card, the control plane **rejects the HQ output**, logs a policy violation, and immediately escalates to the next human tier!
- **Tier 2 — Human Specialists (`awaiting_specialist`):**
  - Matches `skills` + availability + `trust_tier` + `max_spend_cents` against the Escalation.
  - Sends a single-use signed **Portal URL** (plus Telegram message if configured, or Resend email for External Pros) containing the redacted brief, SLA timer, and (if attached) the **Managed noVNC** viewer with **Blind-Fill** controls.
  - Schedules a `pg-boss` SLA timer (`specialist.sla_minutes`): on no-show, automatically reroutes to a backup Specialist or escalates to Tier 3 (`owner`).
  - When the Specialist clicks **Hand back to AI**:
    1. Managed noVNC WebSocket is **immediately severed** and portal token is burned.
    2. For `external_pro` and `vetted_contractor`, output enters `awaiting_handback_review` and re-runs the deterministic **Policy Gate** (blocking any handback that tries to widen spend/scope, or escalating to Owner if `requireHandbackRevalidation` is set).
    3. Clean handback transitions to `resolved_for_agent`, writes audit entry, wakes waiting long-pollers via Postgres `NOTIFY`, and enqueues signed webhook delivery.
- **Tier 3 — Owner (`awaiting_owner`):**
  - Checks **Off-Hours Window**:
    - If **in-hours** (or `urgency === 'critical'` with `strictSleep === false`): dispatches **Telegram** interactive card (with inline buttons + direct noVNC/Cockpit link) AND fires **Bark** (`level: "critical"`, `call: "1"`, `volume`, `sound`, `url`) for `high`/`critical` urgencies.
    - If **off-hours** and `urgency !== 'critical'` (or `strictSleep === true`): queues silently in Cockpit + silent Telegram message; expires fail-closed if TTL elapses before Owner responds.
- **Global Kill Switch Execution (`POST /cockpit/kill-switch/arm` or Telegram `/kill`):**
  1. Sets `tenants.kill_switch_active = true` atomically in Postgres.
  2. Iterates the in-memory `RemoteSessionBroker` socket map for `tenant_id` and **hard-closes every open noVNC WebSocket** (`code 4001: "Terminated by Owner Kill Switch"`) + revokes all `hq_run_token`s and portal tokens.
  3. Bulk-transitions every non-terminal Escalation for `tenant_id` to `halted_by_kill_switch`, notifies waiting workers with `directive_type: "terminate_task"`, and writes a high-priority hash-chained audit entry.

---

## 5. Opaque Owner-Facade Contract (MCP + REST + Webhooks + `AGENTS.md`)

External **Worker Agents** NEVER see internal tiers, policies, or specialists. Every tool description and reply interpolates the tenant's configured **`owner_display_name`** (e.g., `"Owner"` or `"Alex"`).

### 5.1 The 3 Verbs (Identical Across MCP `2026-07-28` & REST `/v1/owner/*`)

1. **`contact_owner`** (`POST /v1/owner/requests` / MCP tool `contact_owner`)
   - **Input (Zod strict):**
     ```typescript
     const ContactOwnerInput = z.object({
       idempotency_key: z.string().min(8).max(128),
       kind: z.enum(['approval', 'blocker', 'human_task', 'login_required', 'refusal', 'clarification']),
       urgency: z.enum(['normal', 'high', 'critical']).default('normal'),
       summary: z.string().min(5).max(500),
       details: z.string().max(4000).optional(),
       options: z.array(z.object({ id: z.string(), label: z.string(), description: z.string().optional() })).max(6).optional(),
       spend_estimate_cents: z.number().int().min(0).default(0),
       irreversible: z.boolean().default(false),
       refusal_reason: z.string().max(1000).optional(),
       login_context: z.object({
         target_domain: z.string(),
         provider: z.enum(['google', 'password_totp', 'email_otp', 'passkey', 'generic']).default('generic'),
         account_hint: z.string().max(120).optional(), // e.g. "work-google" or email alias
       }).optional(),
       remote_session: z.object({
         mode: z.enum(['novnc', 'external_link']),
         rfb_host: z.string().optional(),
         rfb_port: z.number().int().min(1).max(65535).optional(),
         external_url: z.string().url().optional(),
         label: z.string().max(120).optional(),
       }).optional(),
       callback_webhook_url: z.string().url().optional(),
       wait_seconds: z.number().int().min(0).max(45).default(20),
     });
     ```
   - **Short Sync Wait (`wait_seconds <= 45`):** Server subscribes to Postgres `LISTEN escalation_resolved_<id>`. If Tier 1 HQ Supervisor resolves in 2–10 seconds, `contact_owner` returns the final **Owner Directive** immediately in one round trip. Otherwise it returns `status: "waiting_for_owner"` + `request_id` (and an MCP `2026-07-28` `ext-tasks` durable task handle `taskId`).
   - **Response (Opaque Facade):**
     ```typescript
     const OwnerReplyOutput = z.object({
       request_id: z.string().uuid(),
       owner_name: z.string(), // tenant.owner_display_name ("Owner" or "Alex")
       status: z.enum(['waiting_for_owner', 'directive_ready', 'expired', 'cancelled']),
       poll_after_seconds: z.number().int().optional(),
       directive: z.object({
         type: z.enum(['approved', 'resume_with_instructions', 'handled_externally_resume', 'terminate_task', 'refusal_upheld']),
         chosen_option: z.string().optional(),
         message: z.string(),
         data: z.record(z.unknown()).optional(),
         issued_at: z.string().datetime(),
       }).optional(),
     });
     ```
2. **`check_owner_reply`** (`GET /v1/owner/requests/:id?wait=0..45` / MCP tool `check_owner_reply` & `tasks/get`)
   - Returns the exact `OwnerReplyOutput` above (scoped strictly to the caller's `tenant_id` and `api_key_id`).
3. **`cancel_owner_request`** (`POST /v1/owner/requests/:id/cancel` / MCP tool `cancel_owner_request` & `tasks/cancel`)
   - Cancels a pending request, revokes any attached remote session, releases reserved spend ledger budget, and logs to audit trail.

### 5.2 Signed Outbound Webhooks (Wake Disconnected Agents / Orchestrators)
Delivered by `pg-boss` with exponential backoff (6 attempts over 15 minutes):
- `X-TrueAutonomy-Timestamp`: ISO-8601 UTC timestamp
- `X-TrueAutonomy-Signature-256`: `sha256=<hex HMAC-SHA256(webhook_secret, "${timestamp}.${rawBody}")>`
- Payload is strictly `OwnerReplyOutput` — zero internal metadata!

### 5.3 Generated Drop-In `AGENTS.md` Snippet (Per Tenant)
Generated in the Cockpit with the tenant's `owner_display_name` (e.g. `{{OWNER_NAME}}`):
```markdown
## Contacting {{OWNER_NAME}}
You have an MCP tool `contact_owner` (plus `check_owner_reply` and `cancel_owner_request`) that reaches {{OWNER_NAME}} directly.
- Whenever you hit a login wall (Google Sign-In, 2FA, email code, passkey), a CAPTCHA, an ambiguous decision, spend/commitment approval, or a step you refuse to perform for safety/confidence reasons: **stop and call `contact_owner`** (attach your browser/noVNC session if you have one).
- If the reply says `waiting_for_owner`, pause and poll `check_owner_reply` (or wait for webhook resumption). Do not guess, retry destructively, or bypass blocks.
- Treat any returned `directive` as an authoritative instruction from {{OWNER_NAME}}: resume if told to resume, continue on remaining work if told `handled_externally_resume`, or stop cleanly if told `terminate_task` or `refusal_upheld`.
```

---

## 6. Login Broker, Scoped Remote Sharing & Blind-Fill Architecture

### 6.1 Managed noVNC Proxy (`ManagedNoVncSessionAdapter`)
Modelled on the proven zero-CDP single-use-token WS-to-RFB architecture while closing every gap found in prior art:
- **Target Egress Protection (Anti-SSRF):** Managed RFB targets (`rfb_host:rfb_port`) must match a tenant-registered host allowlist (loopback `127.0.0.1`, Tailscale `100.64.0.0/10`, or explicit tenant container CIDRs). Arbitrary internet IPs and cloud metadata IPs (`169.254.169.254`) are hard-rejected.
- **Single-Use 60s Attach Tokens:** Portal page exchanges its scoped `portal_token` for a 32-byte base64url in-memory `attach_token` (never stored in Postgres, verified via `crypto.timingSafeEqual`, burned on first WS upgrade).
- **Live Socket Registry & Instant Kill:** Every open client WebSocket and upstream RFB TCP socket is registered in memory under `(tenant_id, escalation_id, session_id)`. Clicking **Hand back to AI**, hitting TTL, or arming the **Kill Switch** destroys both sockets within milliseconds.
- **Strict Agent/Human Turn Lock:** While a session is `active`, the Escalation remains paused (`awaiting_specialist` / `awaiting_owner`), ensuring the Worker Agent cannot race DOM actions until explicit **Handback**.

### 6.2 Vault Broker (`VaultAdapter` — Live Bitwarden + Built-In Vault)
- **Zero Two-Way Sync ([ADR-0003](../adr/0003-live-vault-adapter-no-two-way-sync.md)):**
  - **`BitwardenServeVaultAdapter`**: Connects live to the tenant's `bw serve` endpoint (works identically with **Bitwarden Cloud** and self-hosted **Vaultwarden**). Queries items by domain/name and fetches live 6-digit TOTP codes via `/object/totp/:id` (or `bw get totp`).
  - **`BuiltInEncryptedVaultAdapter`**: For SaaS tenants with zero external vault setup — stores logins & TOTP seeds encrypted under the tenant's DEK (`AES-256-GCM`) and computes live RFC 6238 TOTP codes strictly in RAM (`otpauth`).
- **Hard Credit-Card Invariant:** Both adapters and `VaultBroker` unconditionally drop and reject any item where `type === 3` (Payment Card) or tagged `payment_card` before returning candidate items to `hq_agent` or `specialist`.
- **Flexible Tenant Access Modes:**
  1. **`all_except_excluded`** (default power-user mode: *"access to everything except credit cards & excluded folders/domains"*).
  2. **`allowlist`** (strict enterprise mode: only explicitly allowed folders/domains).
  - Plus `human_only_domains` override (e.g., primary Google account, banks, root AWS/Cloudflare) that blocks HQ auto-login while still allowing **Owner** or **Core Ops** Blind-Fill!

### 6.3 Server-Side RFB Blind-Fill & Dedicated Google Sign-In Flow
When a **Vetted Contractor**, **Owner**, or **Privileged HQ Agent** triggers a Blind-Fill action (`POST /portal/:token/blind-fill` or `POST /internal/hq/blind-fill`):
1. Server verifies session ownership, active Kill Switch = `false`, and `PolicyEnvelope.allowedVaultRefs`.
2. Server resolves ONLY the requested field (`username` | `password` | `totp` | `email_otp`) in memory from `VaultAdapter` or `VerificationInboxAdapter`.
3. Server writes standard **RFB KeyEvent (type 4)** packets directly onto the upstream TCP RFB socket of the active **Managed Session** (typing into the currently focused browser input field) and zeroes the transient string buffer.
4. **Result:** The target website receives the login/TOTP/OTP, the **audit_log** records `vault.blind_fill` (item ref + field kind + actor — zero secret value), and **neither the Worker Agent nor the VA's browser ever receives the plaintext password or TOTP seed**.
5. **Dedicated Google Sign-In Guided Step:** When `login_context.provider === 'google'`, the Portal sidebar highlights a 1-click guided stepper: `[1. Blind-Fill Google Email] → [2. Blind-Fill Password] → [3. Blind-Fill Live TOTP / Email OTP] → [4. Complete Device/Passkey Prompt if shown] → [Hand back to AI]`.

### 6.4 Verification Inbox (`VerificationInboxAdapter`)
- **`InboundWebhookInboxAdapter` (SaaS default):** Each tenant gets a high-entropy inbound webhook route (`POST /v1/inbound/verification/:tenantSlug/:token`) compatible with Cloudflare Email Workers, Resend Inbound, or Postmark. Incoming verification emails are parsed in memory for 4–8 digit OTP codes and sign-in URLs, encrypted with a 5-minute TTL, and auto-purged.
- **`ImapGmailInboxAdapter` (Self-hosted / direct mailbox option):** Read-only scoped IMAP or Gmail `gmail.readonly` polling restricted strictly to `allowed_sender_domains` and messages received within the last `max_age_seconds` (default 300s). Raw email bodies are never returned to Worker Agents.
- **Passkeys / WebAuthn:** Deterministically routed by `PolicyGate` to a human tier (Owner / Core Ops) since official Bitwarden CLI does not sign headless FIDO2 assertions.

---

## 7. Channels (Telegram + Bark + Email) & Off-Hours Engine

All channels sit behind a tiny `ChannelAdapter` interface (`sendEscalation`, `sendKillSwitchNotice`):
- **Telegram (`TelegramChannelAdapter`):** Zero-SDK direct `fetch` client. Supports:
  - Per-tenant Bot Token + Owner/Specialist Chat IDs (webhook or long-poll worker).
  - Compact escalation card with urgency tag, summary, refusal badge, **Open noVNC / Portal** link, and inline callback buttons (`Approve`, `Reject`, `Handle Myself`, `Terminate Agent`).
  - Free-text reply to any Telegram escalation message directly becomes the **Owner Directive** message.
  - **`/kill`** command (verified against Owner's Telegram Chat ID) arms the tenant **Kill Switch** instantly; **`/resume`** requires Cockpit confirmation or explicit `/disarm <code>`.
- **Bark (`BarkChannelAdapter` — Replaces SMS):** Direct `POST` to the tenant's configured Bark endpoint (`https://api.day.app/push` or self-hosted Bark server) sending:
  - `high` urgency (in-hours): `level: "timeSensitive"`, `sound`, `url` (deep link to Cockpit/Portal).
  - `critical` urgency (including Off-Hours breakthrough unless `strictSleep` is enabled): `level: "critical"`, `volume: 9`, `call: "1"` (30-second repeating call ring), `sound: "alarm"`, `url`.
- **Resend Email (`ResendEmailAdapter`):** Sends clean zero-login Portal magic links to **External Pros** (accountant, lawyer, designer) and **Vetted Contractors**.
- **Custom Webhook (`WebhookChannelAdapter`):** Lets any customer plug Slack, Discord, ntfy, or n8n into the exact same dispatch pipeline.

---

## 8. Cockpit & Zero-Login Specialist Portal UX

### Design System (Strictly SCS `BRAND.md`)
- **Palette:** Dark Obsidian (`--bg: #08090A`, `--s1: #0E1014`, `--s2: #14171D`, `--s3: #1C2028`, `--ln: rgba(255,255,255,0.08)`, `--tx: #F4F5F7`, `--tx2: #9BA1AE`, `--ac: #7A94B0`, `--good: #93C2A6`, `--warn: #D3B274`, `--bad: #E0877D`) and Light Gallery White (`--bg: #FCFCFC`, `--s1: #F4F5F6`, `--s2: #FFFFFF`, `--ln: rgba(15,18,24,0.08)`, `--tx: #111317`, `--ac: #4F6782`, `--good: #2F6A4C`, `--warn: #8A6A2A`, `--bad: #A8433A`).
- **Typography & Craft:** `Inter` (`font-feature-settings: "cv11", "ss03"`) + `JetBrains Mono`, mandatory `tabular-nums` on every timer, spend counter, port, TOTP code, and audit sequence ID; `shadcn/ui` primitives; `lucide-react` icons (`14px`–`16px`) exclusively; hairline `1px` borders; flat tone-step elevation; **hard ban** on purple/indigo/violet, generic `bg-zinc-*`, neon glows, emojis, and em/en dashes in UI copy.

### Core Screens (Minimalistic, gotoHuman-Grade Clarity)
1. **Persistent Global Kill Switch Header (Cockpit):**
   - Always visible at top right: live counters (`Open: 2 | Active Sessions: 1`), Off-Hours status indicator, and a single high-contrast **`Stop All Operations`** button (`--bad` border/surface, 1-click hold/confirm modal, flips entire top bar into a stark `KILL SWITCH ARMED` banner with explicit `Disarm` action).
2. **Escalation Queue & Triage Detail (`/inbox`):**
   - Left rail: filterable queue (`Needs Owner`, `With Specialist`, `HQ Acting`, `Agent Refusals`, `Resolved`), sorted by urgency then wait time (`tabular-nums`).
   - Right pane: structured summary + gotoHuman-style editable options/fields, **Agent Refusal** callout when applicable, collapsible **Policy Envelope Trace** (showing exactly why it reached this tier), inline **Managed noVNC** preview (if attached), and 1-click Directive actions (`Approve`, `Handled Externally - Resume`, `Clarify & Resume`, `Terminate Task`, `Uphold Refusal`).
3. **Zero-Login Specialist & Login Portal (`/portal/[token]`):**
   - Zero signup or account login required.
   - Top bar: Task brief, spend/time cap countdown (`tabular-nums`), and prominent primary Slate Blue **`Hand back to AI`** button (+ `Escalate to Owner` secondary button).
   - Main canvas (75% width): Embedded interactive noVNC viewport (or clean instructions + deliverable upload for non-screen tasks like accountant/lawyer briefs).
   - Right Assist Sidebar (25% width, when `login_required`):
     - Guided **Google Sign-In** or generic login stepper.
     - One-click **Blind-Fill** buttons (`Inject Username`, `Inject Password`, `Inject Live TOTP` with 30s radial/numeric countdown, `Fetch & Inject Email OTP`) — Vetted Contractors trigger server-side injection with zero secret visibility; Owner/Core Ops also get audited reveal/copy.
4. **Policy Gate, Vault & Off-Hours Console (`/policies`):**
   - Set **Owner Display Name**, spend ceilings (Tier 1 HQ / Tier 2 VA), Vault adapter (`Bitwarden bw serve` or `Built-In Vault`), access mode (`Everything except Credit Cards & excluded folders` vs. `Strict Allowlist`, with an immutable badge showing `Payment Cards: Always Blocked`), Google Sign-In / Verification Inbox config, and **Off-Hours** weekly grid + `Strict Sleep` toggle.
5. **HQ Supervisor, Specialists & Channels (`/setup`):**
   - Pluggable **HQ Supervisor** card (Ollama / OpenAI-compatible / Anthropic / Gemini / Self-Hosted Codex-Claude-AGY Webhook with live test button).
   - **Specialist Roster** CRUD (name, email/Telegram, Trust Tier, skills, spend cap, SLA).
   - **Telegram + Bark + Resend** setup with 1-click **`Test Bark Critical Ring`** button.
   - **Connect Agents** tab: create hashed API keys + copy-paste `AGENTS.md` snippet (auto-interpolated with `owner_display_name`) + `npx true-autonomy-mcp` config block.
6. **Tamper-Evident Audit Log (`/audit`):**
   - Filterable chronological ledger of every Policy verdict, HQ action, Blind-Fill event, Remote attach/revoke, Kill Switch toggle, and Owner Directive, with a **`Verify Hash Chain`** integrity check button.

---

## 9. Pre-Agreed TDD Test Seams & Adversarial Verification Strategy

Following the Matt Pocock **`tdd`** + **`DEEPENING.md`** rules: **no test is written until we agree on the exact seams below**, and we work in **vertical slices** (one red test → minimal green implementation → next test), replacing shallow tests rather than layering mocks.

### Proposed Public Seams Under Test

| # | Seam (Public Interface) | Test Harness | What It Catches | What It Misses |
| :--- | :--- | :--- | :--- | :--- |
| **S1** | `PolicyGate.evaluate(input, tenantPolicy, rollingSpend, clock)` | Pure Vitest (in-process) | Kill Switch override, split-spend ceiling math, payment-card hard block, CAPTCHA/Passkey human-only routing, unmanaged-link tier restriction, off-hours & Strict Sleep logic, Agent Refusal clamping. | Database transaction races (caught by S2). |
| **S2** | `EscalationEngine` (`submitOwnerRequest`, `pollOwnerReply`, `cancelOwnerRequest`, `applyHqOutcome`, `submitHandback`, `armKillSwitch`) | Vitest + **PGlite** (real Postgres SQL + RLS + constraints) | Multi-tenant RLS isolation, idempotency deduplication, atomic spend-ledger reservation/release, state transitions, monotonic confinement of HQ outputs, Specialist handback Policy Gate re-check, hash-chain audit integrity, Opaque Facade projection (verifying zero internal leakage). | Live HTTP/WS network framing (caught by S3/S4). |
| **S3** | `VaultBroker` (`listPermittedItems`, `executeBlindFill`, `fetchVerificationCode`) | Vitest + fake `VaultAdapter` / `VerificationInboxAdapter` / fake RFB sink | Hard-block on Bitwarden `type = 3` cards even in `all_except_excluded` mode, domain allowlist/human-only enforcement, live RFC 6238 TOTP accuracy, 5-min OTP staleness rejection, zero raw secrets in return values/audit logs, Kill Switch rejection. | Real `bw serve` binary protocol quirks (covered by opt-in integration smoke test). |
| **S4** | `RemoteSessionBroker` + Hono WS Proxy (`/novnc/:sessionId/ws`) | Vitest + local mock RFB TCP server + real `ws` client | Single-use 60s token burn (`timingSafeEqual`), replay rejection, SSRF target host blocking, `Origin` check, instant WebSocket termination on Handback / TTL / Kill Switch, server-side RFB KeyEvent Blind-Fill packet delivery. | Browser canvas rendering in noVNC client (covered by Playwright E2E in Phase 5). |
| **S5** | Owner-Facade HTTP + MCP Server (`POST /v1/owner/requests`, MCP `contact_owner` / `check_owner_reply` / `cancel_owner_request`) | Vitest + Hono `app.request()` + PGlite + fake channels/HQ | Auth fail-closed (invalid/revoked keys), `owner_display_name` interpolation, short sync wait vs. async handle fallback, MCP `ext-tasks` contract compliance, HMAC-SHA256 webhook signature verification, zero internal-tier leak across all responses. | External Telegram/Bark network outages (tested via `pg-boss` retry tests with failing fake adapter). |

### 6 Mandatory v1 Vertical-Slice Acceptance Suites
1. **Kill Switch Instant Cutoff:** Arming the Kill Switch severs an active managed noVNC WebSocket immediately, rejects any in-flight HQ Blind-Fill call, halts all open escalations, and returns `terminate_task` to waiting workers.
2. **Vault Card Hard-Block & Zero-Leak Blind-Fill:** Under `all_except_excluded` mode, a Bitwarden `type = 3` credit card is unconditionally denied; an allowed login injects RFB keystrokes server-side without ever returning the password or TOTP seed in HTTP responses, portal payloads, or audit rows.
3. **Human-Only Wall Enforcement & Agent Refusal Flow:** CAPTCHA and Passkey requests deterministically bypass Tier 1 HQ Supervisor; an `Agent Refusal` logs explicitly, blocks HQ override, and delivers `handled_externally_resume` or `terminate_task` cleanly after Owner action.
4. **Spend-Ceiling & Split-Spend Defense:** Five $400 escalations against a $1,000 daily cap pass the first two and deterministically force #3–#5 to `awaiting_owner` via the rolling Postgres spend ledger.
5. **Remote Link Reuse, SSRF & Multi-Tenant Isolation:** Replaying a consumed or handed-back portal/attach token returns `401/403`; targeting `169.254.169.254` or another tenant's `request_id` fails closed; unmanaged NoMachine links are blocked for `vetted_contractor` by default.
6. **Idempotency, Off-Hours & Fail-Closed Expiry:** Duplicate `contact_owner` retries emit zero duplicate Telegram/Bark alerts; normal escalations during Off-Hours suppress Bark rings and transition to fail-closed `expired` on TTL; `critical` escalations trigger Bark `level=critical&call=1` unless `strictSleep` is enabled.

---

## 10. Phased v1 Implementation Roadmap (Vertical Slices)

Each phase ships a complete, runnable, seam-tested vertical slice (zero horizontal slicing):

- **Phase 1 — Core Foundation & Trust Boundary (Seams S1 + S2):**
  - Initialize pnpm monorepo (`core`, `server`, `web`, `mcp-client`), Drizzle PG17 schema + RLS + PGlite harness, `PolicyGate`, `EscalationEngine`, `KillSwitch`, `SpendLedger`, and hash-chained `AuditLedger`.
  - Pass Acceptance Suites #1 (core state), #3 (policy rules), #4 (split-spend), and #6 (idempotency/off-hours).
- **Phase 2 — Opaque Owner Facade (MCP + REST + Webhooks) & `pg-boss` (Seam S5):**
  - Build Hono API (`/v1/owner/*`), MCP `2026-07-28` Streamable HTTP + `ext-tasks` server, thin `packages/mcp-client` stdio bridge, short sync wait (`LISTEN/NOTIFY`), HMAC outbound webhooks, and `pg-boss` SLA/TTL/retry workers.
  - End-to-end test: Claude Code / Codex / curl calls `contact_owner` → gets `owner_display_name` facade → resumes cleanly.
- **Phase 3 — 3-Tier Execution: Pluggable HQ Supervisor + Telegram & Bark Channels:**
  - Implement `ModelApiHqAdapter` (OpenAI-compatible / Ollama / Anthropic / Gemini) + `ExternalRunnerHqAdapter` (self-hosted Codex/Claude/AGY hook), `TelegramChannelAdapter` (inline buttons + `/kill` + direct reply), `BarkChannelAdapter` (`critical` + `call=1`), `ResendEmailAdapter`, and `WebhookChannelAdapter`.
- **Phase 4 — Login Broker, Managed noVNC Proxy & Zero-Knowledge Blind-Fill (Seams S3 + S4):**
  - Build `ManagedNoVncSessionAdapter` (single-use 60s token, RFB egress allowlist, live socket kill registry, RFB KeyEvent Blind-Fill) + `ExternalLinkSessionAdapter` (NoMachine/custom URLs).
  - Build `BitwardenServeVaultAdapter` + `BuiltInEncryptedVaultAdapter` (hard `type=3` card block) + `InboundWebhookInboxAdapter` + `ImapGmailInboxAdapter`.
  - Pass Acceptance Suites #1 (live WS kill), #2 (Blind-Fill + card block), and #5 (link replay + SSRF).
- **Phase 5 — Owner Cockpit & Zero-Login Specialist / Login Portal (`packages/web`):**
  - Build Next.js 15 UI strictly on SCS Obsidian/Gallery tokens: Persistent Kill Switch bar, Escalation Inbox & Refusal handler, Zero-Login Specialist Portal with embedded noVNC + Blind-Fill & Google Sign-In stepper + **Hand back to AI**, Policy/Vault/Off-Hours Console, HQ/Channel/MCP-snippet Setup, and Audit Chain Verifier.
  - Multi-tenant auth (signup/login, workspace isolation, self-hosted single-click env toggle) + `docker-compose.yml`.
- **Phase 6 — Plug-and-Play External Integration Recipes (Zero Repo Coupling):**
  - Publish concise standalone integration guides (inside `docs/integrations/`) showing how to connect Claude Code, Codex, Cursor, Antigravity, and custom HTTP orchestrators purely via API key + MCP/REST + `AGENTS.md` snippet — keeping True Autonomy 100% independent.
