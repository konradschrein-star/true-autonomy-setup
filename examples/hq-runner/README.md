# Reference Self-Hosted HQ Supervisor Runner

This minimal, zero-dependency TypeScript server shows how to plug your own self-hosted agent (Claude Code, Codex CLI, OpenClaw, Antigravity, local Ollama pipeline, or computer-use agent) into **True Autonomy** as a **Tier 1 HQ Supervisor (`external_runner`)**.

## How It Works

1. When a worker agent calls `contact_owner` and the **Deterministic Policy Gate** permits Tier 1 HQ, True Autonomy sends a `POST` request to your runner URL with:
   - `escalation_id`, `kind`, `urgency`, `summary`, `context`, `owner_display_name`
   - `policy_envelope`: the immutable hard bounds enforced by the Policy Gate (`hqMaxSpendCents`, `allowHqBlindFill`, `allowHqScreenAction`, `allowedDirectives`, `allowedTiers`)
   - `standing_sops`: your active workspace SOPs
   - `hq_callback_base_url` + `hq_run_token`: a short-lived, single-escalation token you can use to query permitted non-card Vault metadata (`GET /v1/hq-runner/vault-items`), attach to managed noVNC (`POST /v1/hq-runner/attach`), or invoke server-side Blind-Fill (`POST /v1/hq-runner/blind-fill`) without ever seeing plaintext passwords or TOTP seeds
2. Your runner inspects the packet, runs whatever internal reasoning/tooling you choose, and returns strict JSON:
   - `{ "action": "resolve", "directiveType": "approved" | "resume_with_instructions" | "handled_externally_resume" | "terminate_task", "message": "..." }`
   - `{ "action": "escalate_to_specialist", "message": "..." }`
   - `{ "action": "escalate_to_owner", "message": "..." }`
3. Even if a runner tries to exceed `policy_envelope` (for example, approving an irreversible action or exceeding spend caps), True Autonomy's Policy Gate rejects or clamps the response deterministically.

## Run Locally (Node 22+)

```bash
cd examples/hq-runner
HQ_RUNNER_SECRET=replace-with-strong-token PORT=7960 npm start
```

Then in True Autonomy Cockpit -> **Setup & agents** -> **HQ Supervisor**:
- Select **Self-Hosted Runner**
- Set Endpoint URL to `http://127.0.0.1:7960/triage`
- Paste `replace-with-strong-token` in the API key / bearer token field
- Click **Save HQ Supervisor** and **Test live connection**
