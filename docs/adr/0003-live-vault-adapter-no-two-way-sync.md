---
status: accepted
---

# 0003: Live Vault Adapter with Server-Side Blind-Fill (No Two-Way Sync)

Credentials and live TOTP codes are served behind a single `VaultAdapter` seam with two v1 implementations: a live **Bitwarden / Vaultwarden** adapter (via `bw serve`) and a **built-in envelope-encrypted Vault** (`AES-256-GCM`) for zero-setup multi-tenant SaaS users. We explicitly reject two-way credential syncing with Bitwarden; instead, secrets are queried on demand and injected into **Managed Sessions** via server-side **Blind-Fill** over the RFB/noVNC proxy.

## Considered Options

- **Two-way sync between Bitwarden and Postgres:** Rejected because duplicating passwords into a second store doubles blast radius, creates conflict-resolution bugs, and leaves stale credentials active after revocation in Bitwarden.
- **Bitwarden-only (requiring `bw serve` for every tenant):** Rejected for multi-tenant SaaS because running one unlocked `bw serve` daemon per SaaS tenant adds heavy container/memory ops before a customer even tests the product.
- **Live `VaultAdapter` (`bitwarden_serve` + built-in encrypted vault) + Server-Side Blind-Fill (chosen):** Self-hosters and power users connect straight to Bitwarden/Vaultwarden live with zero duplicated secrets, SaaS tenants work immediately with the built-in encrypted vault, and neither worker agents nor VAs ever see raw passwords or TOTP seeds.

## Consequences

- Bitwarden item `type = 3` (Payment Card) is hard-blocked at the adapter and **Policy Gate** layers regardless of folder/allowlist configuration, supporting the operator's "everything except credit cards" policy safely.
- Because official Bitwarden CLI/`bw serve` does not support headless FIDO2/WebAuthn passkey signing, passkey challenges deterministically route to human tiers rather than relying on fragile reverse-engineered vault extractors.
