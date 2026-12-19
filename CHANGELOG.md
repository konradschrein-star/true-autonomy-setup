# Changelog

All notable changes to **True Autonomy** are documented in this file.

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
