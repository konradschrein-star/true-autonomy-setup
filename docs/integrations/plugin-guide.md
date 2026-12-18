# External Plugin & Extension Guide

True Autonomy is designed as an **isolated trust boundary**. Instead of forking or modifying core code for custom workflows, build your extensions in a **separate plugin repository** (e.g. `my-autonomy-plugins`) that connects through the 6 clean HTTP/Webhook/MCP seams below.

> **Isolation invariant:** Never give low-privilege worker agents read access to True Autonomy or your plugin repository. Worker agents should only ever hold a `ta_live_...` API key and call the Opaque Owner Facade.

---

## The 6 External Plugin Seams (Zero Core Edits Required)

### 1. Custom Tier 1 HQ Supervisor Plugin (Local Model, Codex, Claude Code, AGY, or CUA)
Host an HTTP endpoint in your plugin repo (e.g. `http://127.0.0.1:7950/hq-evaluate`) and register it in Cockpit -> **Setup and agents** -> **Self-hosted external runner webhook** (`PUT /v1/cockpit/hq-config`, `adapterKind: "external_runner"`).

- **Payload sent to your plugin (`POST`):**
  ```json
  {
    "escalation_id": "uuid",
    "kind": "approval | blocker | human_task | login_required | refusal | clarification",
    "urgency": "normal | high | critical",
    "summary": "string",
    "context": {},
    "owner_display_name": "Alex",
    "policy_envelope": {
      "allowedDirectives": ["approved", "resume_with_instructions", "handled_externally_resume", "terminate_task"],
      "maxSpendCents": 2000,
      "hqMaxSpendCents": 2000,
      "specialistMaxSpendCents": 5000,
      "allowHqScreenAction": true,
      "allowHqBlindFill": true
    },
    "standing_sops": [{ "title": "...", "bodyMarkdown": "..." }],
    "hq_run_token": "ephemeral-scoped-token",
    "hq_callback_base_url": "https://autonomy.example.com/v1/hq-runner",
    "remote_session_attach_url": "https://autonomy.example.com/v1/hq-runner/attach"
  }
  ```
- **Scoped HQ Runner Callbacks:** While handling a `login_required` or screen escalation, your runner authenticates with `Authorization: Bearer {hq_run_token}` (automatically revoked the moment your runner returns) and may invoke:
  - `GET {hq_callback_base_url}/vault-items` — lists permitted vault item metadata (`id`, `label`, `domain`, `folder`; zero secrets) scoped to the escalation domain.
  - `POST {hq_callback_base_url}/attach` — mints a single-use 60s managed noVNC WebSocket attach URL (`{ sessionId, wsUrl, expiresAt }`) when `allowHqScreenAction` is `true`.
  - `POST {hq_callback_base_url}/blind-fill` — injects a credential or email OTP server-side without returning plaintext:
    ```http
    POST {hq_callback_base_url}/blind-fill
    Authorization: Bearer {hq_run_token}
    Content-Type: application/json

    { "itemId": "<vault-item-id>", "field": "username | password | totp | email_otp" }
    ```
  Core re-checks `PolicyEnvelope`, domain scoping, the hard payment-card block, and the Global Kill Switch on every call.
- **Required JSON response:**
  ```json
  {
    "action": "resolve | escalate_to_specialist | escalate_to_owner | uphold_refusal",
    "directiveType": "approved | resume_with_instructions | handled_externally_resume | terminate_task | refusal_upheld",
    "message": "Authoritative reply written directly in the Owner's voice.",
    "committedSpendCents": 0
  }
  ```

### 2. Custom Alert / Dispatch Channel Plugin (Slack, Discord, Voice, ntfy, CRM)
Register a webhook channel via `POST /v1/cockpit/channels` (`kind: "webhook"`, `config: { "url": "...", "secret": "..." }`).

Core signs every outbound delivery with:
- `X-TrueAutonomy-Timestamp`: ISO-8601 UTC timestamp
- `X-TrueAutonomy-Signature-256`: `sha256=<hex HMAC-SHA256(secret, "${timestamp}.${rawBody}")>`

Verify the signature using timing-safe comparison and reject timestamps older than 300 seconds.

### 3. Custom Verification Email / SMS OTP Plugin
Create an inbound verification webhook via `POST /v1/cockpit/verification-inboxes`. Forward any incoming verification email or SMS text from Cloudflare Email Workers, Resend Inbound, Postmark, or your own IMAP watcher:
```json
{
  "from": "noreply@google.com",
  "subject": "Your verification code",
  "text": "Use code 482910 to verify your sign-in."
}
```
Core extracts the 4-8 digit OTP, encrypts it in PostgreSQL (default 5-minute read freshness window, pruned after 10 minutes), and makes it available strictly through server-side Blind-Fill.

### 4. Custom Vault Sidecar Plugin (Bitwarden / Vaultwarden / 1Password / KeePassXC)
Implement a loopback HTTP bridge exposing the 3 read endpoints of `bw serve`:
- `GET /list/object/items`
- `GET /object/item/:id`
- `GET /object/totp/:id`

Point **Policies and vault** (`adapterKind: "bitwarden_serve"`) at `http://127.0.0.1:<port>`. Payment cards (`type === 3`) are hard-blocked unconditionally by core.

### 5. Declarative Policy-as-Code & SOP Sync Plugin
Keep your tenant's `ownerDisplayName`, spend ceilings, Off-Hours windows, `policy_rules`, `standing_sops`, and `specialists` as version-controlled JSON/YAML in your separate plugin repository and reconcile them via `/v1/cockpit/*` after authenticating with `POST /v1/auth/login`.

### 6. External Agent / Orchestrator Integrations
Connect any agent runtime exclusively through the **Opaque Owner Facade**:
- `POST /v1/owner/requests` (or MCP tool `contact_owner`)
- `GET /v1/owner/requests/:id?wait=25` (or MCP tool `check_owner_reply`)
- `POST /v1/owner/requests/:id/cancel` (or MCP tool `cancel_owner_request`)
