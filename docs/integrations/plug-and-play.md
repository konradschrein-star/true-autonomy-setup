# Plug-and-Play Integration Guide

True Autonomy stays **strictly isolated** from every external codebase (AI OS v2, TubeAPI, Content Forge, Claude Code, Codex, Antigravity). External systems plug in purely over the Opaque Owner Facade using a minted per-tenant API key (`ta_live_...`).

---

## 1. Hosting on VPS 1 (PM2 + Nginx + Postgres 17)

```bash
# 1. Clone into /opt/true-autonomy and install
git clone <your-repo-url> /opt/true-autonomy
cd /opt/true-autonomy
cp .env.example .env
# Edit .env: set DATABASE_URL (port 5449), MASTER_KEK_HEX, SESSION_SECRET, PUBLIC_BASE_URL, PUBLIC_API_URL

# 2. Start isolated Postgres 17 container
docker compose up -d

# 3. Install, verify, and build web cockpit
pnpm install --frozen-lockfile
pnpm test
pnpm build

# 4. Launch under PM2 (ports 7940 & 7941 — zero overlap with AI OS on 7800/7801 or dev on 7900/7901)
pm2 start deploy/vps1/ecosystem.config.cjs
pm2 save
```

Install `deploy/vps1/nginx-true-autonomy.conf` into `/etc/nginx/sites-available/`, symlink into `sites-enabled/`, run `nginx -t && systemctl reload nginx`, and issue TLS with `certbot --nginx`.

---

## 2. Claude Code, Codex, Antigravity & Cursor (MCP)

Add this block to your MCP host config (replace URL, key, and your chosen Owner Display Name):

```json
{
  "mcpServers": {
    "owner": {
      "command": "node",
      "args": ["/opt/true-autonomy/packages/mcp-client/dist/index.js"],
      "env": {
        "TRUE_AUTONOMY_URL": "https://autonomy.example.com",
        "TRUE_AUTONOMY_API_KEY": "ta_live_...",
        "TRUE_AUTONOMY_OWNER_NAME": "Konrad"
      }
    }
  }
}
```

Then paste the generated **AGENTS.md** snippet from Cockpit -> **Setup and agents** into the worker's instructions.

---

## 3. AI OS v2, TubeAPI & Content Forge (HTTP + Signed Webhooks)

Any external orchestrator calls one endpoint whenever an agent hits a blocker, CAPTCHA, Google Sign-In, spend approval, or safety refusal:

```bash
curl -X POST https://autonomy.example.com/v1/owner/requests \
  -H "Authorization: Bearer ta_live_..." \
  -H "Content-Type: application/json" \
  -d '{
    "idempotency_key": "aios-run-9f31-step-4",
    "kind": "login_required",
    "urgency": "high",
    "summary": "Google Sign-In required on browser profile yt-04",
    "login_context": {
      "target_domain": "accounts.google.com",
      "provider": "google"
    },
    "remote_session": {
      "mode": "novnc",
      "rfb_host": "100.64.0.12",
      "rfb_port": 16004,
      "label": "yt-04 browser"
    },
    "callback_webhook_url": "https://os.schreinercontentsystems.com/api/engine/inbox/in/true-autonomy",
    "wait_seconds": 25
  }'
```

- Fast Tier 1 HQ decisions return synchronously within `wait_seconds`.
- Human escalations return `status: "waiting_for_owner"` with `request_id`; poll `GET /v1/owner/requests/:id?wait=25` or receive the HMAC-SHA256 signed webhook (`X-TrueAutonomy-Timestamp` + `X-TrueAutonomy-Signature-256`).

---

## 4. Connecting Live Bitwarden / Vaultwarden (`bw serve`)

Never two-way sync passwords into Postgres. Run `bw serve` strictly on loopback (`127.0.0.1:8087`) or private Tailscale:

```bash
bw login --apikey
export BW_SESSION="$(bw unlock --raw)"
bw serve --hostname 127.0.0.1 --port 8087
```

In Cockpit -> **Policies and vault**, choose **Live Bitwarden / Vaultwarden (`bw serve`)**, paste `http://127.0.0.1:8087` and your `BW_SESSION`, and pick **Everything except payment cards and excluded domains**. Payment cards (`type = 3`) are permanently blocked in code.

---

## 5. Connecting Bark iOS Critical Ring (Zero SMS Cost)

1. Install **Bark** on iOS and enable **Critical Alerts** in iOS Notification Settings.
2. Copy your Bark server URL (e.g. `https://api.day.app/push` or your self-hosted Bark server) and device key into Cockpit -> **Setup and agents** -> **Bark critical ring**.
3. Click **Send test critical ring** to verify it breaks through Silent / Do Not Disturb with a 30-second repeating phone ring (`level: "critical"`, `call: "1"`).

---

## 6. Plugging In a Custom Self-Hosted HQ Agent (Codex / Claude / AGY / Local Model)

- **Local model (Ollama / LM Studio / vLLM):** Choose `Model API` -> `OpenAI-compatible / Ollama` -> endpoint `http://127.0.0.1:11434/v1` -> model name.
- **Privileged self-hosted runner (Codex / Claude Code / AGY / CUA):** Choose `Self-hosted external runner webhook`. True Autonomy sends the escalation + `policy_envelope` + ephemeral `hq_run_token` + `remote_session_attach_url`. Your runner may call `POST /v1/hq-runner/blind-fill` (using `Authorization: Bearer <hq_run_token>`) strictly within `policy_envelope`, and returns JSON:

```json
{
  "action": "resolve",
  "directiveType": "handled_externally_resume",
  "message": "Signed in cleanly. Continue exporting analytics."
}
```
