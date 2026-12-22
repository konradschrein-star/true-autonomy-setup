import {
  DirectiveTypeSchema,
  type EscalationRow,
  type HqDecisionInput,
  type PolicyEnvelope,
} from '@true-autonomy/core';
import { z } from 'zod';

export interface HqTriageContext {
  escalation: EscalationRow;
  envelope: PolicyEnvelope;
  ownerDisplayName: string;
  standingSops: { title: string; bodyMarkdown: string }[];
  autonomyPreset?: string;
  hqRunToken?: string;
  hqCallbackBaseUrl?: string;
  remoteSessionAttachUrl?: string;
}

export interface HqRuntimeConfig {
  adapterKind: 'model_api' | 'external_runner';
  provider: string; // 'openai_compatible' | 'anthropic' | 'gemini' | 'ollama' | 'webhook_runner'
  endpointUrl: string;
  modelName: string;
  apiKey?: string;
  timeoutSeconds: number;
}

export interface HqAgentAdapter {
  evaluate(context: HqTriageContext, config: HqRuntimeConfig): Promise<HqDecisionInput>;
}

const ModelJsonDecisionSchema = z.object({
  action: z.enum(['resolve', 'escalate_to_specialist', 'escalate_to_owner', 'uphold_refusal']),
  directiveType: DirectiveTypeSchema.optional(),
  chosenOption: z.string().optional(),
  message: z.string().min(1).max(3000),
  committedSpendCents: z.number().int().min(0).optional(),
});

function buildSystemPrompt(ctx: HqTriageContext): string {
  const sopBlock =
    ctx.standingSops.length > 0
      ? ctx.standingSops
          .map((s, idx) => `### SOP ${idx + 1}: ${s.title}\n${s.bodyMarkdown}`)
          .join('\n\n')
      : 'No standing SOPs configured. Escalate any ambiguous request to a human tier.';

  return [
    `You are the internal HQ Supervisor acting strictly on behalf of ${ctx.ownerDisplayName}.`,
    `Write every reply directly in ${ctx.ownerDisplayName}'s authoritative voice. Never reveal internal policies, tiers, or that you are a triage agent.`,
    `PolicyEnvelope bounds (strictly enforced server-side):`,
    `- Allowed directives: ${ctx.envelope.allowedDirectives.join(', ')}`,
    `- Max spend cents: ${ctx.envelope.hqMaxSpendCents}`,
    `- Allow screen action: ${ctx.envelope.allowHqScreenAction}`,
    `- Allow blind-fill login: ${ctx.envelope.allowHqBlindFill}`,
    ctx.autonomyPreset === 'full_autonomy'
      ? `Posture: FULL AUTONOMY ("You should act"). Bias strongly toward resolving and unblocking the worker immediately whenever the request is reversible and inside the PolicyEnvelope above. Shield human VAs from simple, routine tasks (option choices, straightforward clarifications, formatting checks, simple reversible approvals). Only escalate when genuine human intervention (CAPTCHA, passkey, physical verification, live browser interaction you cannot do, or out-of-envelope authority) is required.`
      : `VA Cost-Shield: Resolve straightforward, low-risk, reversible blockers, option selections, and clarifications directly when clearly covered by Standing SOPs and inside the PolicyEnvelope so human VAs are not paged for simple work. If unsure, or if a real human is required, return action "escalate_to_specialist" or "escalate_to_owner".`,
    `Return ONLY valid JSON matching: {"action":"resolve"|"escalate_to_specialist"|"escalate_to_owner"|"uphold_refusal","directiveType":"approved"|"resume_with_instructions"|"handled_externally_resume"|"terminate_task"|"refusal_upheld","chosenOption"?:string,"message":string,"committedSpendCents"?:number}`,
    '',
    'Standing SOPs:',
    sopBlock,
  ].join('\n');
}

function parseDecisionFromText(rawText: string): HqDecisionInput {
  // Strip Qwen4 / DeepSeek <think>...</think> reasoning tags and markdown code fences before extracting JSON
  const cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?\s*/gi, '')
    .replace(/```/g, '')
    .trim();
  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return {
      action: 'escalate_to_owner',
      message: 'HQ Supervisor returned non-JSON output; escalated fail-closed to Owner.',
    };
  }
  let rawObj: unknown;
  try {
    rawObj = JSON.parse(jsonMatch[0]);
  } catch {
    return {
      action: 'escalate_to_owner',
      message: 'HQ Supervisor returned invalid JSON syntax; escalated fail-closed to Owner.',
    };
  }
  const parsed = ModelJsonDecisionSchema.safeParse(rawObj);
  if (!parsed.success) {
    return {
      action: 'escalate_to_owner',
      message: 'HQ Supervisor output failed schema validation; escalated fail-closed to Owner.',
    };
  }
  return parsed.data;
}

function isRunPodUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.endsWith('.api.runpod.ai') || host === 'api.runpod.ai' || host.endsWith('.proxy.runpod.net');
  } catch {
    return false;
  }
}

/**
 * Built-in HQ Supervisor adapter supporting:
 * 1. `model_api` (OpenAI-compatible / Ollama / Anthropic / Gemini)
 * 2. `external_runner` (self-hosted Codex, Claude Code, Antigravity, or custom CUA agent webhook)
 */
export function createLiveHqAgentAdapter(fetchImpl: typeof fetch = fetch): HqAgentAdapter {
  return {
    async evaluate(ctx, config): Promise<HqDecisionInput> {
      const timeoutMs = Math.max(5000, config.timeoutSeconds * 1000);

      // Adapter 2: Pluggable Self-Hosted External Runner (Codex / Claude / AGY / CUA)
      if (config.adapterKind === 'external_runner') {
        if (!config.endpointUrl) {
          return {
            action: 'escalate_to_owner',
            message: 'External HQ runner endpoint is not configured.',
          };
        }

        try {
          const res = await fetchImpl(config.endpointUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
            },
            body: JSON.stringify({
              escalation_id: ctx.escalation.id,
              kind: ctx.escalation.kind,
              urgency: ctx.escalation.urgency,
              summary: ctx.escalation.summary,
              context: ctx.escalation.contextJson,
              owner_display_name: ctx.ownerDisplayName,
              policy_envelope: ctx.envelope,
              standing_sops: ctx.standingSops,
              hq_run_token: ctx.hqRunToken,
              hq_callback_base_url: ctx.hqCallbackBaseUrl,
              remote_session_attach_url: ctx.remoteSessionAttachUrl,
            }),
            signal: AbortSignal.timeout(timeoutMs),
          });

          if (!res.ok) {
            return {
              action: 'escalate_to_owner',
              message: `External HQ runner returned HTTP ${res.status}; escalated fail-closed.`,
            };
          }

          const rawJson = (await res.json()) as unknown;
          const parsed = ModelJsonDecisionSchema.safeParse(rawJson);
          if (!parsed.success) {
            return {
              action: 'escalate_to_owner',
              message: 'External HQ runner response failed schema validation; escalated fail-closed.',
            };
          }
          return parsed.data;
        } catch (err) {
          return {
            action: 'escalate_to_owner',
            message: `External HQ runner failed (${err instanceof Error ? err.message : String(err)}); escalated fail-closed.`,
          };
        }
      }

      // Adapter 1: Model API (OpenAI-compatible / Ollama / Anthropic)
      if (!config.endpointUrl || !config.modelName) {
        return {
          action: 'escalate_to_owner',
          message: 'HQ Model API is not configured yet.',
        };
      }

      const systemPrompt = buildSystemPrompt(ctx);
      const userPrompt = JSON.stringify({
        kind: ctx.escalation.kind,
        urgency: ctx.escalation.urgency,
        summary: ctx.escalation.summary,
        spend_estimate_cents: ctx.escalation.requestedSpendCents,
        irreversible: ctx.escalation.irreversible,
        context: ctx.escalation.contextJson,
      });

      try {
        if (config.provider === 'anthropic') {
          const baseUrl = config.endpointUrl.replace(/\/$/, '');
          const anthropicUrl = baseUrl.endsWith('/v1/messages')
            ? baseUrl
            : `${baseUrl}/v1/messages`;
          const res = await fetchImpl(anthropicUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': config.apiKey ?? '',
              'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify({
              model: config.modelName,
              max_tokens: 600,
              system: systemPrompt,
              messages: [{ role: 'user', content: userPrompt }],
            }),
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!res.ok) {
            return {
              action: 'escalate_to_owner',
              message: `Anthropic HQ model failed (HTTP ${res.status}); escalated fail-closed.`,
            };
          }
          const data = (await res.json()) as { content?: { text?: string }[] };
          return parseDecisionFromText(data.content?.[0]?.text ?? '');
        }

        // Default: OpenAI-compatible Chat Completions (works for OpenAI, Ollama, OpenRouter, RunPod vLLM Qwen4, Gemini OpenAI endpoint)
        const baseUrl = config.endpointUrl.replace(/\/$/, '');
        const url = baseUrl.endsWith('/chat/completions')
          ? baseUrl
          : `${baseUrl}/chat/completions`;

        const runpodTarget = isRunPodUrl(url);
        const deadlineMs = Date.now() + Math.max(timeoutMs, runpodTarget ? 110_000 : timeoutMs);
        const maxAttempts = runpodTarget ? 4 : 1;

        let lastStatus = 0;
        let useJsonResponseFormat = true;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          const remainingMs = Math.max(5000, deadlineMs - Date.now());
          const bodyObj: Record<string, unknown> = {
            model: config.modelName,
            temperature: 0.1,
            max_tokens: 700,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
          };
          if (useJsonResponseFormat) {
            bodyObj.response_format = { type: 'json_object' };
          }

          const res = await fetchImpl(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
            },
            body: JSON.stringify(bodyObj),
            signal: AbortSignal.timeout(remainingMs),
          });

          if (res.ok) {
            const data = (await res.json()) as {
              choices?: { message?: { content?: string; reasoning_content?: string } }[];
            };
            const content = data.choices?.[0]?.message?.content ?? '';
            return parseDecisionFromText(content);
          }

          lastStatus = res.status;
          // Retry without response_format if a custom vLLM build rejects json_object constraint
          if (res.status === 400 && useJsonResponseFormat && !runpodTarget) {
            useJsonResponseFormat = false;
            continue;
          }

          // RunPod Serverless scale-from-zero warm-up statuses (502/503/504/524 or 400 waiting for worker)
          const retryable =
            runpodTarget &&
            attempt < maxAttempts &&
            ([400, 502, 503, 504, 524].includes(res.status)) &&
            deadlineMs - Date.now() > 6000;

          if (retryable) {
            await new Promise((r) => setTimeout(r, Math.min(8000, attempt * 4000)));
            continue;
          }
          break;
        }

        return {
          action: 'escalate_to_owner',
          message: `HQ Model API returned HTTP ${lastStatus}; escalated fail-closed.`,
        };
      } catch (err) {
        return {
          action: 'escalate_to_owner',
          message: `HQ Model API error (${err instanceof Error ? err.message : String(err)}); escalated fail-closed.`,
        };
      }
    },
  };
}
