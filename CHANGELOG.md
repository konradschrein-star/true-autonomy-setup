# Changelog

All notable changes to **True Autonomy** are documented in this file.

## [0.6.1] - Smart Ready-to-Go Screen & All-in-One Quick Setup

### Added
- **Smart "You are ready to go" Quick Setup State (`packages/web/src/components/quick-setup-ready.tsx`)**: Opening `/get-started` on an already-configured workspace displays a live **"You are ready to go"** status screen (6 live configuration summary cards, inline `$25` live verification test, direct links to `/overview` & `/inbox`, and one-click per-module `Edit` / `Reconfigure setup`) instead of repeating the onboarding setup flow.
- **Full-Software Configurability Inside Quick Setup (`packages/web/src/components/quick-setup-advanced.tsx`, `packages/web/src/app/get-started/page.tsx`)**: Every True Autonomy subsystem is now configurable directly in Quick Setup: opaque owner facade identity, spend caps, VA Cost-Shield, off-hours/sleep windows, deterministic routing rules, standing SOPs + starter templates, RunPod Qwen4 GPU provisioning, all 6 alert channels (Telegram, Bark, Slack, Discord, Resend, HMAC webhooks), Built-in Vault / Bitwarden `bw serve` + verification email OTP inboxes, VA roster & magic operator invites, and per-agent API key spend/rate quotas + `AGENTS.md` snippet.
- **Decluttered Setup -> Connect Agents UX (`packages/web/src/app/setup/page.tsx`)**: Shows active **Connected worker agents** first with live badges, adds a clear two-way orientation strip distinguishing **Incoming worker agents** (callers) from **HQ Supervisor** (decision brain, including self-hosted AI OS / Claude / Codex / AGY external runners), and collapses optional per-key spend/rate/webhook inputs cleanly.

## [0.6.0] - RunPod Qwen4 GPU Provisioning (REST v2) & VA Cost-Shield Screening

### Added
- **RunPod Qwen4 GPU Control Plane (`packages/core/src/runpod-profiles.ts`, `packages/server/src/adapters/runpod.ts`)**: Native RunPod REST v2 (`https://api.runpod.io/v2`) provisioning, live GPU pricing/stock/balance lookup, persistent Network Volume creation, Load-Balanced Scale-to-Zero Serverless (`LOAD_BALANCER`, `vllm/vllm-openai:qwen4`, `$0/hr` idle) and On-Demand Secure Cloud Pods (with generated `VLLM_API_KEY` + automatic `stopAt` cost guard), lifecycle controls (`start`/`stop`/`scale_to_zero`/`warm_worker`/`terminate`), and automatic wiring into Tier 1 HQ Supervisor.
- **VA Cost-Shield Screening (`hqScreenSimpleHumanTasks`)**: Opt-in Policy Gate toggle that lets a fast Tier 1 small model (such as `Qwen/Qwen4-35B-A3B-FP8` or `AWQ-INT4`) screen non-CAPTCHA routine `human_task` items before paging a human VA, while deterministically keeping CAPTCHAs, anti-bot challenges, passkeys, payment cards, KYC, and live browser sessions strictly human-only.
- **Qwen4 Reasoning & Serverless Cold-Start Resilience (`packages/server/src/adapters/hq-supervisor.ts`)**: Strips `<think>...</think>` reasoning blocks and code fences before JSON validation and retries transient RunPod Serverless scale-from-zero warm-up responses cleanly within the request timeout budget.
- **Cockpit RunPod Qwen4 UI & CLI (`packages/web/src/components/runpod-qwen-panel.tsx`, `pnpm runpod:qwen4`)**: Live RunPod cost estimator, VA savings comparison, explicit cost confirmation dialog, and one-click GPU provisioning/teardown in `/setup?tab=hq` and terminal CLI.

## [0.5.0] - Commercial Security, Native Slack & Discord, Inline Editing, Policy Sandbox, & Automated Releases

### Added
- **HttpOnly Cookie Session Auth + Global Revocation**: Cockpit authentication now uses `HttpOnly; SameSite=Lax` cookies (`ta_session`, `Secure` on HTTPS) with zero `?token=` query leaks on live SSE streams (`EventSource({ withCredentials: true })`). Added `POST /v1/auth/logout`, `POST /v1/auth/logout-all` (`session_version` revocation), and `DELETE /v1/cockpit/workspace` (Owner-only GDPR teardown with slug + password confirmation).
- **Owner & Operator TOTP 2FA**: Full RFC 6238 authenticator-app 2FA flow (`POST /v1/auth/2fa/setup`, `/enable`, `/disable`, `/verify`) integrated into the Account & Security modal and Login screen.
- **Self-Service Password Reset & Operator Magic Invite Links**: Added `/reset-password`, `POST /v1/auth/forgot-password`, `POST /v1/auth/reset-password`, and `POST /v1/cockpit/members/invite` so core ops teammates join via 48-hour single-use links without sharing plaintext passwords.
- **Native Slack & Discord Channels + Universal Channel Tester**: Added native Slack Block Kit dispatch + HMAC-verified interactive button callbacks (`POST /v1/webhooks/slack/:tenantSlug`), Discord rich embed webhooks, and `POST /v1/cockpit/channels/:id/test` for every configured channel.
- **Full Inline Editing (`PATCH`)**: Added in-place editing modals and `PATCH` endpoints for Built-in Vault items, Custom Policy Rules (plus pause/resume toggle), Standing SOPs, Tier 2 Specialists, and Agent API keys.
- **Interactive Policy Gate Dry-Run Sandbox**: Added `POST /v1/cockpit/policy/simulate` and a live Policy Sandbox inside `/policies` to test hypothetical spend, domains, login providers, and irreversibility flags against live rules with zero DB writes.
- **Per-Agent Fleet Analytics & Quotas**: Added `GET /v1/cockpit/agent-stats` and optional per-API-key `maxSpendCents` (HTTP 403) + `maxRequestsPerHour` (HTTP 429) enforcement on `/v1/owner/requests` and `/mcp`.
- **Multi-Replica SSE Pub/Sub Bridge**: Bridges live Cockpit SSE events across horizontally scaled API replicas via PostgreSQL `LISTEN/NOTIFY` (`ta_tenant_events`).
- **Reference Self-Hosted HQ Runner (`examples/hq-runner/`) & Automated Releases (`.github/workflows/release.yml`)**: Zero-dependency TypeScript external runner example plus tag-triggered multi-arch GHCR Docker builds, npm publishing for `true-autonomy-mcp`, and GitHub Releases.
- **Real-Browser Playwright E2E Suite**: Automated headless Chromium end-to-end verification across signup, Quick Setup Wizard, Just Act verification, Inbox, Policy Sandbox, Setup, and Audit Log in CI.

## [0.4.0] - Zero-Friction Guided Setup, Team Profiles, & One-Click "Just Act" Autonomy

### Added
- **Team Profiles & 4 Autonomy Presets (`packages/core/src/presets.ts`)**: Shared deterministic presets for `Solo Operator`, `Operator + VAs`, and `Ops Team` across `Full Autonomy: Just Act`, `High Autonomy: Delegate & Ship`, `Guided Autonomy`, and `Ask Me First (Co-Pilot)`.
- **One-Click "Just Act" Fast-Path**: Enabling `Full Autonomy: Just Act` atomically configures spend caps ($250/action, $1,000/24h), screen actions, scoped non-card Vault Blind-Fill, off-hours, and starter Bias-to-Action SOPs, and auto-resolves reversible non-login requests strictly inside PolicyEnvelope even before an HQ LLM API key is connected (while permanently enforcing payment card hard-block, irreversible Owner sign-off, agent refusal review, and Kill Switch).
- **60-Second Guided Setup Wizard (`/get-started`)**: Progressive 4-step wizard (Team size -> Autonomy level with live real-engine "What happens when..." preview -> Quick-connect HQ provider presets & alerts -> Mint key, copy IDE config, and fire a live $25 approval test). New signups route straight into `/get-started`.
- **One-Click Controls Everywhere**: Overview Autonomy Posture bar with 1-click "Enable Just Act", `Cmd/Ctrl+K` quick posture switchers, Policies preset bar + 1-click starter SOP templates, and 5 quick-fill HQ provider templates (`OpenAI`, `Anthropic Claude`, `Local Ollama`, `OpenRouter`, `Self-Hosted Runner`).

### Fixed
- Aligned Custom Policy Rule builder in `/policies` with `PolicyRuleMatchSchema` (`domains`) and `PolicyRuleActionSchema` (`hardDeny`, `forceMinTier`) and normalized Anthropic `/v1/messages` endpoint URLs in `hq-supervisor.ts`.

## [0.3.0] - Commercial Product & UX Overhaul

### Added
- **Workspace Shell & Navigation**: Responsive `240px` left sidebar with mobile slide-over drawer, multi-tenant Workspace Switcher + Create Workspace modal, `Cmd/Ctrl+K` Command Palette, global Toast notifications, reusable Confirmation Dialogs, and Account & Password modal (`PATCH /v1/auth/profile`, `PATCH /v1/auth/password`, `POST /v1/auth/workspaces`, `POST /v1/auth/switch-workspace`).
- **Real-Time Live Updates**: Server-Sent Events stream (`GET /v1/cockpit/events`) with heartbeat and optional browser desktop notifications for `escalation.awaiting_owner`.
- **Overview Command Center (`/overview`)**: Live KPI strip, interactive 6-step Workspace Readiness Checklist, 7-day escalation volume chart, 24-hour USD spend guardrail progress bars, and recent escalations feed (`GET /v1/cockpit/analytics`).
- **Commercial Split-Screen Auth (`/`)**: Deployment-mode aware login/signup (`GET /v1/auth/mode`), password visibility toggle, and self-hosted registration lock indicator.
- **Pro-Grade Escalation Inbox (`/inbox`)**: Live search, urgency/age sorting, keyboard navigation (`j`/`k`, `Ctrl+Enter`), mobile master/detail switching, Custom Dry-Run Simulator Modal, Escalation Lifecycle Timeline (`GET /v1/cockpit/escalations/:id/timeline`), canned quick-reply chips, and fullscreen noVNC toggle.
- **Tabbed Policies & Setup (`/policies`, `/setup`)**: Focused tabs replacing long scrolling walls, USD dollar spend inputs, accessible toggle switches, per-IDE copyable agent setup snippets (`Claude Code`, `Codex CLI`, `Cursor`, `Antigravity`, `REST cURL`, `AGENTS.md`), API key callback webhook testing (`POST /v1/cockpit/api-keys/:id/test-webhook`), and live System Diagnostics (`GET /v1/cockpit/diagnostics`).
- **Branded Specialist Portal (`/portal/[token]`)**: Workspace branding, 3-step visual progress rail, light/dark toggle, fullscreen screen toggle, USD spend input, structured deliverable key-value fields (`data`), and confirmation before escalating to owner.
- **Compliance Audit Export (`/audit`)**: Search, actor/event filtering, clickable JSON Payload Inspector Modal, and RFC 4180 CSV + JSON export (`GET /v1/cockpit/audit/export`).
- **MCP CLI Diagnostics & Docker Healthchecks**: Added `--version`, `--help`, and `--test` flags + npm publish metadata to `true-autonomy-mcp`, and native `HEALTHCHECK` probes to `Dockerfile` and `docker-compose.yml`.

## [0.2.0] - Telegram Two-Way Ops, Skill Routing, & Hardening

### Added
- Two-way Telegram reply-to-message resolution, `/status`, `/help`, `/kill`, and callback query editing.
- Skill-based Tier 2 specialist routing (`scoreSpecialistMatch`) and manual Owner assignment (`POST /v1/cockpit/escalations/:id/assign`).
- Portal-to-Owner escalation (`POST /v1/portal/:token/escalate-to-owner`), live HQ & Vault dry-run connection tests, Cockpit RBAC team members CRUD, and sliding-window rate limiting on auth & portal routes.

## [0.1.0] - Initial Public Open-Source Release

### Added
- Standalone multi-tenant escalation control plane (`@true-autonomy/core`, `@true-autonomy/server`, `@true-autonomy/web`, `true-autonomy-mcp`).
- Opaque Owner Facade (`/v1/owner/*`, `/mcp`, stdio MCP bridge), Deterministic Policy Gate, 3-tier resolution ladder, Managed HTML5 noVNC proxy, Zero-Knowledge Bitwarden/Built-in Vault Blind-Fill (payment cards hard-blocked), Email OTP inbox, Global Kill Switch, and SHA-256 hash-chained audit ledger.
