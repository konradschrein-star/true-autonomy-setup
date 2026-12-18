---
status: accepted
---

# 0001: Opaque Owner Facade on the External Agent Interface

Every external worker agent (Claude Code, Codex, Antigravity, AI OS, TubeAPI, Content Forge, or any MCP/HTTP caller) interacts exclusively with a minimal, authoritative **Owner Facade** (`contact_owner`, `check_owner_reply`, `cancel_owner_request`) interpolated with the tenant's configurable `owner_display_name` (defaulting to `"Owner"`). Internal resolution tiers (`hq_agent`, `specialist`, `owner`), policy rules, SOP contents, specialist identities, and routing states are never exposed across the external interface.

## Considered Options

- **Transparent routing API (`escalate`, `dispatch_va`, `triage_status`):** Rejected because external agents often refuse or down-weight instructions that appear to come from another AI or third party, and because exposing internal policy boundaries helps compromised or confused agents probe for lower-scrutiny paths.
- **Opaque Owner Facade (chosen):** External agents always believe they are addressing the Owner directly and receive authoritative `OwnerDirective` responses, while the full ground truth (actual tier, specialist ID, vault event, policy trace) is recorded exclusively inside the isolated control plane and hash-chained audit log.

## Consequences

- External wire contracts and internal domain models intentionally use separate vocabularies (tracked in `GLOSSARY.md`).
- An explicit translation layer maps internal `Escalation` states (`triaging`, `awaiting_specialist`, `awaiting_owner`) onto a single external pending state (`waiting_for_owner`) and maps internal resolutions onto authoritative `OwnerDirective` instructions.
