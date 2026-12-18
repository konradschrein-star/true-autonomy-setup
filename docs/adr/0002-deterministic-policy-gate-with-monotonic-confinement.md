---
status: accepted
---

# 0002: Deterministic Policy Gate with Monotonic Confinement Before HQ Supervisor

Every incoming **Escalation**, **HQ Supervisor** action, and **Specialist** **Handback** passes through a deterministic TypeScript + Zod **Policy Gate** before any LLM acts or any external **Worker Agent** resumes. The Policy Gate emits a **Policy Envelope** that strictly bounds permitted outcomes, spend ceilings, credential scopes, and remote-session access; no downstream AI model or specialist below **Owner** can widen that envelope.

## Considered Options

- **LLM-first triage with prompt-based guardrails:** Rejected because a single misjudgment or adversarial payload in a worker's summary could approve over-cap spend, trigger automated interaction on human-only walls (CAPTCHAs, bank sign-offs, passkeys), or access payment cards.
- **External Rego/OPA or Cedar daemon from day 1:** Rejected for v1 because pure TypeScript + Zod rules evaluated transactionally alongside Postgres budget ledgers have zero external runtime complexity, deterministic unit/PGlite testing, and can still host a Cedar adapter later behind the same `PolicyEvaluator` interface if enterprise tenants demand custom policy DSLs.
- **Deterministic TS/Zod Policy Gate + Monotonic Confinement (chosen):** Hard invariants execute in code first: active **Kill Switch** forces immediate halt; payment cards (`type = 3`) are unconditionally blocked from automated/HQ access; CAPTCHAs, WebAuthn/Passkeys, over-ceiling spend, and irreversible legal/financial actions deterministically route to human tiers.

## Consequences

- Even when the **HQ Supervisor** is a powerful self-hosted coding/computer-use agent with screen and vault permissions, its tool calls are enforced server-side against the active **Policy Envelope** and severed instantly if the **Kill Switch** trips.
- Any **External Pro** or **Vetted Contractor** handback re-enters the **Policy Gate** before releasing an **Owner Directive** back to the worker.
