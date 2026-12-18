---
status: accepted
---

# 0004: Explicit Postgres State Machine + pg-boss and Stateless MCP Polling

Long-running **Escalations** (lasting minutes or hours) are persisted as an explicit PostgreSQL 17 state machine paired with **`pg-boss`** (MIT) for durable TTL expiry, specialist SLA timeouts, and signed webhook retries. Over MCP, async waiting uses stateless Streamable HTTP / stdio `tools/call` with bounded short long-poll (`wait_seconds <= 45s`) plus explicit handle polling (`check_owner_reply`), never MCP URL-mode Elicitation (leaving room for the MCP Tasks extension once widely supported across hosts).

## Considered Options

- **Temporal / Trigger.dev:** Rejected for v1 because they introduce separate cluster/worker infrastructure for a workflow that is fundamentally a small deterministic state machine plus timers and retries.
- **Restate (BSL-1.1) / Inngest (SSPL-1.0):** Rejected due to source-available/restrictive licensing incompatible with a clean commercial/self-hostable multi-tenant product.
- **MCP URL-mode Elicitation:** Rejected because the MCP specification requires verifying that the user visiting the out-of-band URL is the *same* authenticated host user (`sub`), which legally and architecturally breaks third-party **Specialist** delegation.
- **Explicit Postgres state tables + `pg-boss` + stateless MCP / REST polling + HMAC webhooks (chosen):** Zero infrastructure beyond Postgres, clean MIT licensing, full PGlite testability of the core state machine, and seamless short long-poll (`<= 45s`) for fast **HQ Supervisor** replies before falling back to durable async handles.

## Consequences

- State updates enforce conditional status predicates in Postgres, per-tenant audit appends are serialized via PostgreSQL advisory transaction locks (`pg_advisory_xact_lock`), and `pg-boss` handles durable expiry, SLA watchdogs, and webhook retries.
- Deploying self-hosted True Autonomy requires only Postgres + the Node.js monorepo containers (plus optional `bw serve` sidecar).
