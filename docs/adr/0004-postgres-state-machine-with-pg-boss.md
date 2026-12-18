---
status: accepted
---

# 0004: Explicit Postgres State Machine + pg-boss and MCP 2026-07-28 Tasks

Long-running **Escalations** (lasting minutes or hours) are persisted as an explicit PostgreSQL 17 state machine paired with **`pg-boss`** (MIT) for durable SLA timers, off-hours wakeups, escalation re-routing, and signed webhook retries. Over MCP, async waiting uses the stateless **MCP `2026-07-28` Tasks extension** (`io.modelcontextprotocol/tasks`) plus explicit handle polling (`check_owner_reply`), never MCP URL-mode Elicitation.

## Considered Options

- **Temporal / Trigger.dev:** Rejected for v1 because they introduce separate cluster/worker infrastructure for a workflow that is fundamentally a small deterministic state machine plus timers and retries.
- **Restate (BSL-1.1) / Inngest (SSPL-1.0):** Rejected due to source-available/restrictive licensing incompatible with a clean commercial/self-hostable multi-tenant product.
- **MCP URL-mode Elicitation:** Rejected because the MCP `2026-07-28` specification requires verifying that the user visiting the out-of-band URL is the *same* authenticated host user (`sub`), which legally and architecturally breaks third-party **Specialist** delegation.
- **Explicit Postgres state tables + `pg-boss` + MCP Tasks / REST polling + HMAC webhooks (chosen):** Zero infrastructure beyond Postgres, clean MIT licensing, full PGlite testability of the core state machine, and seamless short long-poll (`<= 45s`) for fast **HQ Supervisor** replies before falling back to durable async handles.

## Consequences

- Every state transition is atomic in the same Postgres transaction as its hash-chained audit entry and scheduled timeout job.
- Deploying self-hosted True Autonomy requires only Postgres + the Node.js monorepo containers (plus optional `bw serve` sidecar).
