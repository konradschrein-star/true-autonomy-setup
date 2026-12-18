---
status: accepted
---

# 0005: Managed noVNC Signed Proxy vs. Tier-Restricted External Remote Links

Remote screen handoff sits behind a `RemoteSessionAdapter` seam with two v1 modes: **`managed_novnc_proxy`** (our own single-use, time-boxed WebSocket-to-RFB proxy enforcing instant revocation, **Kill Switch** severing, server-side **Blind-Fill**, and a **Handback** banner) and **`external_link`** (operator-supplied links such as NoMachine or custom URLs). By default, **`external_link`** is permitted only for **Owner** and **Core Ops**, while **Vetted Contractors** and **External Pros** receive revocable **`managed_novnc_proxy`** sessions.

## Considered Options

- **Direct Steel Browser / raw noVNC URLs:** Rejected after primary-source inspection of `steel-dev/steel-browser` (`casting.handler.ts`) confirmed zero viewer authentication, zero signed tokens, and zero per-viewer revocation.
- **Apache Guacamole or Teleport in v1:** Deferred (`Guacamole` reserved for Phase 2 VNC/RDP/SSH expansion; `Teleport` rejected due to AGPL-3.0 and enterprise IAM overhead incompatible with zero-login VA portals).
- **Dual `RemoteSessionAdapter` with tier-gated unmanaged links (chosen):** Keeps v1 minimal and fast (reusing the exact single-use 60s token + WS-to-RFB pattern proven on VPS/noVNC), allows operators to drop in NoMachine or custom URLs immediately for themselves/Core Ops, and guarantees cryptographic revocation + Blind-Fill whenever delegating to VAs or external pros.

## Consequences

- Active managed WebSocket sockets are indexed by `tenant_id` and `escalation_id` in memory so triggering the **Kill Switch** or clicking **Hand back to AI** tears down the live RFB stream within milliseconds.
- Any tenant wanting to allow an unmanaged external link for a **Vetted Contractor** must explicitly opt in via tenant **Policy Gate** settings, creating an explicit audit record.
