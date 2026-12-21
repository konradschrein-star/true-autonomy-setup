import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';

/**
 * Reference Self-Hosted Tier 1 HQ Supervisor Runner for True Autonomy.
 *
 * Run with Node 22.6+:
 *   HQ_RUNNER_SECRET=my-secret PORT=7960 node --experimental-strip-types index.ts
 *
 * Configure in Cockpit -> Setup & agents -> HQ Supervisor -> Self-Hosted Runner:
 *   Endpoint URL: http://127.0.0.1:7960/triage
 *   API Key / Bearer Token: my-secret
 */

interface PolicyEnvelopePayload {
  killSwitchHalted: boolean;
  hardDenied: boolean;
  allowedTiers: string[];
  startingTier: string;
  allowedDirectives: string[];
  hqMaxSpendCents: number;
  allowHqScreenAction: boolean;
  allowHqBlindFill: boolean;
  reasons: string[];
}

interface HqRunnerRequestPayload {
  escalation_id: string;
  kind: string;
  urgency: string;
  summary: string;
  context?: Record<string, unknown>;
  owner_display_name: string;
  policy_envelope: PolicyEnvelopePayload;
  standing_sops: { title: string; bodyMarkdown: string }[];
  hq_run_token?: string;
  hq_callback_base_url?: string;
  remote_session_attach_url?: string;
}

interface HqRunnerDecision {
  action: 'resolve' | 'escalate_to_specialist' | 'escalate_to_owner' | 'uphold_refusal';
  directiveType?:
    | 'approved'
    | 'resume_with_instructions'
    | 'handled_externally_resume'
    | 'terminate_task'
    | 'refusal_upheld';
  chosenOption?: string;
  message: string;
  committedSpendCents?: number;
}

const PORT = Number(process.env.PORT ?? '7960');
const HOST = process.env.HOST ?? '127.0.0.1';
const RUNNER_SECRET = process.env.HQ_RUNNER_SECRET ?? '';

function constantTimeBearerMatch(authHeader: string | undefined, expected: string): boolean {
  if (!expected) return true;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const presented = Buffer.from(authHeader.slice('Bearer '.length).trim(), 'utf8');
  const target = Buffer.from(expected, 'utf8');
  if (presented.length !== target.length) return false;
  return timingSafeEqual(presented, target);
}

async function listPermittedVaultItems(
  callbackBaseUrl: string,
  hqRunToken: string,
): Promise<{ id: string; label: string; domain: string; folder: string }[]> {
  try {
    const res = await fetch(`${callbackBaseUrl.replace(/\/$/, '')}/v1/hq-runner/vault-items`, {
      headers: { Authorization: `Bearer ${hqRunToken}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      items?: { id: string; label: string; domain: string; folder: string }[];
    };
    return data.items ?? [];
  } catch {
    return [];
  }
}

async function evaluateEscalation(payload: HqRunnerRequestPayload): Promise<HqRunnerDecision> {
  const { kind, summary, owner_display_name: ownerName, policy_envelope: env } = payload;

  // 1. Connectivity probe from Cockpit "Test live connection"
  if (payload.escalation_id === '00000000-0000-0000-0000-000000000000') {
    return {
      action: 'resolve',
      directiveType: 'approved',
      message: `${ownerName} confirmed self-hosted HQ runner connectivity.`,
    };
  }

  // 2. Never auto-override safety refusals
  if (kind === 'refusal') {
    return {
      action: 'escalate_to_owner',
      message: 'Agent refusal forwarded for direct owner review.',
    };
  }

  // 3. Demonstrate zero-knowledge Vault metadata discovery (no plaintext passwords ever leave server)
  if (
    kind === 'login_required' &&
    env.allowHqBlindFill &&
    payload.hq_callback_base_url &&
    payload.hq_run_token
  ) {
    const items = await listPermittedVaultItems(payload.hq_callback_base_url, payload.hq_run_token);
    if (items.length > 0) {
      // A full computer-use runner (Playwright / CUA / Codex) can now attach via
      // POST /v1/hq-runner/attach and trigger POST /v1/hq-runner/blind-fill with items[0].id.
      return {
        action: 'escalate_to_specialist',
        message: `Matched ${items.length} scoped vault item(s) for ${items[0]!.domain}; handing to human specialist or CUA worker.`,
      };
    }
    return {
      action: 'escalate_to_owner',
      message: 'No permitted Vault login matched target domain.',
    };
  }

  // 4. Routine clarifications & reversible approvals within PolicyEnvelope
  if (
    (kind === 'clarification' || kind === 'approval' || kind === 'blocker') &&
    env.allowedDirectives.includes('approved')
  ) {
    const matchingSop = payload.standing_sops[0];
    return {
      action: 'resolve',
      directiveType: kind === 'approval' ? 'approved' : 'resume_with_instructions',
      message: matchingSop
        ? `${ownerName}: Approved under standing SOP "${matchingSop.title}". Proceed cleanly with "${summary}".`
        : `${ownerName}: Approved within policy bounds. Proceed with "${summary}".`,
    };
  }

  // 5. Fail closed to Owner for anything unhandled
  return {
    action: 'escalate_to_owner',
    message: 'Escalating to owner for human confirmation.',
  };
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'true-autonomy-hq-runner-example' }));
    return;
  }

  if (req.method !== 'POST' || req.url !== '/triage') {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found. Send POST /triage.' }));
    return;
  }

  if (!constantTimeBearerMatch(req.headers.authorization, RUNNER_SECRET)) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized runner token' }));
    return;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }

  try {
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as HqRunnerRequestPayload;
    const decision = await evaluateEscalation(payload);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(decision));
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        error: err instanceof Error ? err.message : 'Invalid JSON request payload',
      }),
    );
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[hq-runner] Listening on http://${HOST}:${PORT}/triage`);
  if (!RUNNER_SECRET) {
    console.warn('[hq-runner] Warning: HQ_RUNNER_SECRET is empty; set it before exposing beyond loopback.');
  }
});
