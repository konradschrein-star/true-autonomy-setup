# Self-Hosting & Plug-and-Play Integration Guide

True Autonomy runs as a **strictly isolated** standalone service. External agents and orchestrators (Claude Code, Codex, Cursor, Antigravity, n8n, LangGraph, or custom automation suites) plug in exclusively over the Opaque Owner Facade using a minted per-tenant API key (`ta_live_...`).

---

## 1. Option A: 1-Command Full-Stack Docker Compose (Fastest)

```bash
git clone https://github.com/konradschrein-star/true-autonomy-setup.git true-autonomy
cd true-autonomy
node scripts/setup.mjs        # generates .env with random Postgres, KEK & session secrets
docker compose up -d --build  # starts Postgres 17 + Control Plane (7940) + Web Cockpit (7941)
```

Open `http://localhost:7941` to create your first workspace (Debian `novnc` assets are pre-bundled inside the container).

---

## 2. Option B: Production Linux VPS (PM2 + Nginx TLS + Postgres 17)

```bash
git clone https://github.com/konradschrein-star/true-autonomy-setup.git /opt/true-autonomy
cd /opt/true-autonomy
node scripts/setup.mjs
# Edit .env: set PUBLIC_BASE_URL, PUBLIC_API_URL, NEXT_PUBLIC_API_URL & NOVNC_ALLOWED_ORIGINS to https://autonomy.example.com

# Install host noVNC assets for embedded browser handoff
sudo apt-get update && sudo apt-get install -y novnc

# Start isolated Postgres 17 container (127.0.0.1:5449)
docker compose up -d postgres

# Install, verify, and build
corepack enable
corepack pnpm install --frozen-lockfile
set -a && source .env && set +a
corepack pnpm test
corepack pnpm build

# Launch under PM2 (127.0.0.1:7940 & 127.0.0.1:7941)
pm2 start deploy/vps1/ecosystem.config.cjs
pm2 save
```

Install `deploy/vps1/nginx-true-autonomy.conf` into `/etc/nginx/sites-available/`, replace `autonomy.example.com` with your domain, symlink into `sites-enabled/`, run `nginx -t && systemctl reload nginx`, and issue TLS via `certbot --nginx`.

---

## 3. Claude Code, Codex, Antigravity & Cursor (MCP)

First build the lightweight stdio MCP bridge on the machine running your agent:

```bash
pnpm install
pnpm --filter true-autonomy-mcp build
```

Then add this block to your MCP client config (replace path, URL, key, and your chosen Owner Display Name):

```json
{
  "mcpServers": {
    "owner": {
      "command": "node",
      "args": ["/path/to/true-autonomy/packages/mcp-client/dist/index.js"],
      "env": {
        "TRUE_AUTONOMY_URL": "https://autonomy.example.com",
        "TRUE_AUTONOMY_API_KEY": "ta_live_...",
        "TRUE_AUTONOMY_OWNER_NAME": "Alex"
      }
    }
  }
}
```

Then paste the generated **AGENTS.md** snippet from Cockpit -> **Setup and agents** into your agent's global instructions (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, or `~/.gemini/GEMINI.md`).

---

## 4. Custom Orchestrators & HTTP Agents (REST + Signed Webhooks)

Any external orchestrator calls one endpoint whenever a worker hits a blocker, CAPTCHA, Google Sign-In, spend approval, or safety refusal:

```bash
curl -X POST https://autonomy.example.com/v1/owner/requests \
  -H "Authorization: Bearer ta_live_..." \
  -H "Content-Type: application/json" \
  -d '{
    "idempotency_key": "run-9f31-step-4",
    "kind": "login_required",
    "urgency": "high",
    "summary": "Google Sign-In required on browser session #4",
    "login_context": {
      "target_domain": "accounts.google.com",
      "provider": "google"
    },
    "remote_session": {
      "mode": "novnc",
      "rfb_host": "127.0.0.1",
      "rfb_port": 16004,
      "label": "Isolated worker browser"
    },
    "callback_webhook_url": "https://orchestrator.example.com/webhooks/true-autonomy",
    "wait_seconds": 25
  }'
```

- Fast Tier 1 HQ decisions return synchronously within `wait_seconds`.
- Human escalations return `status: "waiting_for_owner"` with `request_id`; poll `GET /v1/owner/requests/:id?wait=25` or verify the HMAC-SHA256 signed webhook (`X-TrueAutonomy-Timestamp` + `X-TrueAutonomy-Signature-256`).

---

## 5. Connecting Live Bitwarden / Vaultwarden (`bw serve`)

True Autonomy never two-way syncs passwords into Postgres. Run `bw serve` strictly on loopback (`127.0.0.1:8087`) or a private Tailscale IP:

```bash
bw login --apikey
export BW_SESSION="$(bw unlock --raw)"
bw serve --hostname 127.0.0.1 --port 8087
```

In Cockpit -> **Policies and vault**, choose **Live Bitwarden / Vaultwarden (`bw serve`)**, set `http://127.0.0.1:8087` and your `BW_SESSION`, and pick **Everything except payment cards and excluded domains**. Payment cards (`type = 3`) are permanently hard-blocked in code.

---

## 6. Connecting Bark iOS Critical Ring (Zero SMS Cost)

1. Install **Bark** on iOS and enable **Critical Alerts** in iOS Notification Settings.
2. Copy your Bark server URL (e.g. `https://api.day.app/push` or your self-hosted Bark server) and device key into Cockpit -> **Setup and agents** -> **Bark critical ring**.
3. Click **Send test critical ring** to verify it breaks through Silent / Do Not Disturb with a 30-second repeating phone ring (`level: "critical"`, `call: "1"`).

---

## 7. Plugging In a Custom Self-Hosted HQ Agent

See [`docs/integrations/plugin-guide.md`](./plugin-guide.md) for the full 6-seam external plugin architecture (custom HQ Supervisor webhooks, Slack/Discord/ntfy alert bridges, custom IMAP/SMS OTP feeders, and Policy-as-Code sync).
