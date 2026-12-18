# Contributing to True Autonomy

Thank you for contributing to True Autonomy!

## Prefer External Plugins for Custom Workflows

Before modifying core code, check whether your use case belongs in an **external plugin** instead — see [`docs/integrations/plugin-guide.md`](./docs/integrations/plugin-guide.md). True Autonomy already exposes clean external seams for:
- Custom Tier 1 HQ Supervisor runners (local models, Codex, Claude Code, custom computer-use agents)
- Custom alert channels (Slack, Discord, ntfy, PagerDuty, webhooks)
- Custom verification email/SMS OTP ingress
- Custom vault bridges (`bw serve`-compatible HTTP sidecars)
- Declarative policy/SOP sync via `/v1/cockpit/*`

## Working on Core

### Architecture & Vocabulary
Read these first so terminology and module seams stay consistent:
- [`GLOSSARY.md`](./GLOSSARY.md) — strict separation of External Owner Facade vs. Internal Trust Boundary vocabulary
- [`docs/adr/`](./docs/adr/) — accepted Architecture Decision Records
- [`docs/architecture/v1-plan.md`](./docs/architecture/v1-plan.md) — deep module structure and TDD seams (`S1`–`S5`)

### Local Development
```bash
pnpm setup                 # Generates a local .env with random crypto keys
docker compose up -d postgres
pnpm install
pnpm test                  # Runs all Vitest + PGlite + noVNC proxy + brand audit suites
pnpm typecheck             # Strict TypeScript check across all 4 packages
pnpm build                 # Builds mcp-client and Next.js 15 web cockpit
```

### Code & Testing Standards
- **Keep it simple and readable.** Avoid unnecessary abstractions; introduce a new port/interface only when at least two concrete adapters justify the seam.
- **TDD at public seams (`S1`–`S5`):** Place tests in `packages/*/test/` (never co-located inside `src/`). Use PGlite for Postgres seams and in-memory adapters for external third-party APIs.
- **Strict TypeScript + Zod:** Validate all external inputs at runtime; wrap all outbound HTTP calls in `try/catch` with explicit timeouts.
- **UI Standards (`packages/web`):** Consume CSS custom properties from `globals.css` (Obsidian `#08090A` / Gallery `#FCFCFC` + Slate Blue accent), `lucide-react` icons (`14px`–`16px`), and `tabular-nums` on numbers/timers. `packages/web/test/brand-audit.test.ts` enforces zero emojis, zero em/en dashes in UI copy, and zero purple/indigo/zinc boilerplate.

### Pull Request Checklist
- [ ] `pnpm test` passes (zero skipped tests)
- [ ] `pnpm typecheck` passes with zero errors
- [ ] `pnpm build` passes cleanly
- [ ] No secrets, `.env` files, or private hostnames/IPs committed
- [ ] All 6 Security Invariants in `SECURITY.md` preserved
