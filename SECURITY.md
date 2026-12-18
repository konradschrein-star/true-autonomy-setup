# Security Policy

True Autonomy is designed as an **isolated trust boundary** between low-privilege AI worker agents and high-privilege real-world authority, credentials, remote browser sessions, and human specialists.

## Core Security Invariants

Every change to this repository must preserve these six invariants:

1. **Opaque Owner Facade:** External worker agents interact only through `contact_owner`, `check_owner_reply`, and `cancel_owner_request`. Internal resolution tiers (`hq_agent`, `specialist`, `owner`), policy rules, SOPs, specialist identities, and vault configurations are never exposed across `/v1/owner/*`, `/mcp`, or `packages/mcp-client`.
2. **Deterministic Pre-LLM Policy Gate & Monotonic Confinement:** Spend caps (including 24h rolling totals), irreversible action gates, human-only wall routing (CAPTCHAs, WebAuthn Passkeys), agent refusal handling, and Off-Hours rules are evaluated deterministically in code before any AI model runs. No downstream model or specialist below Owner can widen the emitted `PolicyEnvelope`.
3. **Hard Payment-Card Block:** Payment card items (`itemType === 'card'`, Bitwarden `type === 3`) are permanently blocked at both the adapter and `VaultBroker` layers regardless of tenant folder/domain settings.
4. **Zero-Knowledge Server-Side Blind-Fill:** Passwords, TOTP seeds, and verification codes are decrypted strictly in RAM and injected server-side as RFB KeyEvent packets over the managed noVNC proxy. Plaintext secrets are never returned to calling worker agents, specialist browsers, or audit logs.
5. **Single-Use Revocable Remote Sessions & Global Kill Switch:** Managed noVNC attach tokens live strictly in memory with a 60-second TTL, are verified via `crypto.timingSafeEqual`, and are burned on first WebSocket upgrade. Arming the Owner Kill Switch severs every active WebSocket/RFB socket immediately and halts all open escalations.
6. **Multi-Tenant Isolation & Tamper-Evident Audit:** Every tenant table enforces `tenant_id` scoping + PostgreSQL Row-Level Security, envelope encryption (`AES-256-GCM` per-tenant DEK wrapped by `MASTER_KEK_HEX`), and a SHA-256 hash-chained append-only audit log.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, use GitHub's private **Security Advisories** tab on this repository (`Security -> Advisories -> Report a vulnerability`) with:
- A clear description of the issue and affected invariant/seam
- Minimal reproduction steps or failing Vitest test case
- Potential impact and suggested fix (if known)

We aim to acknowledge reports within 48 hours and issue patched releases promptly.
