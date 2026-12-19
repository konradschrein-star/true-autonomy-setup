import { hmacSha256Hex } from '@true-autonomy/core';

export interface TelegramConfig {
  botToken: string;
  chatId: string;
  webhookSecret?: string;
}

export interface BarkConfig {
  endpointUrl: string; // e.g. https://api.day.app/push or self-hosted Bark URL
  deviceKey: string;
  defaultSound?: string;
  defaultVolume?: number;
}

export interface ResendConfig {
  apiKey: string;
  fromEmail: string;
}

export interface EscalationNotificationPayload {
  escalationId: string;
  ownerDisplayName: string;
  kind: string;
  urgency: 'normal' | 'high' | 'critical';
  summary: string;
  refusalReason?: string | null;
  portalUrl?: string | null;
  cockpitUrl: string;
  externalRemoteUrl?: string | null;
  isOffHours: boolean;
  allowBarkCriticalOverride: boolean;
}

export interface ChannelResult {
  ok: boolean;
  channel: string;
  status?: number;
  messageId?: string;
  error?: string;
}

export interface ChannelDispatcher {
  sendTelegram(config: TelegramConfig, payload: EscalationNotificationPayload): Promise<ChannelResult>;
  sendTelegramText?(config: TelegramConfig, htmlText: string): Promise<ChannelResult>;
  answerTelegramCallback?(botToken: string, callbackQueryId: string, text: string): Promise<void>;
  editTelegramMessage?(botToken: string, chatId: string, messageId: string, htmlText: string): Promise<void>;
  sendBark(config: BarkConfig, payload: EscalationNotificationPayload): Promise<ChannelResult>;
  sendResendEmail(
    config: ResendConfig,
    toEmail: string,
    payload: EscalationNotificationPayload,
  ): Promise<ChannelResult>;
  sendSignedWebhook(
    url: string,
    secret: string,
    body: unknown,
  ): Promise<ChannelResult>;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function createLiveChannelDispatcher(
  fetchImpl: typeof fetch = fetch,
): ChannelDispatcher {
  return {
    async sendTelegram(config, payload) {
      const lines = [
        `<b>[${payload.urgency.toUpperCase()}] ${escapeHtml(payload.kind)}</b>`,
        escapeHtml(payload.summary),
      ];
      if (payload.refusalReason) {
        lines.push(`<b>Agent Refusal:</b> ${escapeHtml(payload.refusalReason)}`);
      }
      if (payload.portalUrl) {
        lines.push(`<a href="${escapeHtml(payload.portalUrl)}">Open Screen / Login Portal</a>`);
      }
      if (payload.externalRemoteUrl) {
        lines.push(`<a href="${escapeHtml(payload.externalRemoteUrl)}">Open External Remote Link</a>`);
      }
      lines.push(`<a href="${escapeHtml(payload.cockpitUrl)}">Open in Cockpit</a>`);

      const inlineKeyboard = [
        [
          { text: 'Approve', callback_data: `ta:approve:${payload.escalationId}` },
          { text: 'Handled - Resume', callback_data: `ta:handled:${payload.escalationId}` },
        ],
        [
          { text: 'Terminate Agent', callback_data: `ta:terminate:${payload.escalationId}` },
        ],
      ];

      try {
        const res = await fetchImpl(
          `https://api.telegram.org/bot${config.botToken}/sendMessage`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: config.chatId,
              text: lines.join('\n'),
              parse_mode: 'HTML',
              disable_notification: payload.isOffHours && !payload.allowBarkCriticalOverride,
              reply_markup: { inline_keyboard: inlineKeyboard },
            }),
            signal: AbortSignal.timeout(10000),
          },
        );
        if (!res.ok) {
          return { ok: false, channel: 'telegram', status: res.status, error: await res.text() };
        }
        const json = (await res.json().catch(() => null)) as {
          result?: { message_id?: number | string };
        } | null;
        const messageId =
          json?.result?.message_id !== undefined ? String(json.result.message_id) : undefined;
        return { ok: true, channel: 'telegram', status: res.status, messageId };
      } catch (err) {
        return {
          ok: false,
          channel: 'telegram',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async sendTelegramText(config, htmlText) {
      try {
        const res = await fetchImpl(
          `https://api.telegram.org/bot${config.botToken}/sendMessage`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: config.chatId,
              text: htmlText,
              parse_mode: 'HTML',
            }),
            signal: AbortSignal.timeout(10000),
          },
        );
        if (!res.ok) {
          return { ok: false, channel: 'telegram', status: res.status, error: `HTTP ${res.status}` };
        }
        return { ok: true, channel: 'telegram', status: res.status };
      } catch (err) {
        return {
          ok: false,
          channel: 'telegram',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async answerTelegramCallback(botToken, callbackQueryId, text) {
      try {
        await fetchImpl(`https://api.telegram.org/bot${botToken}/answerCallbackQuery`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
          signal: AbortSignal.timeout(5000),
        });
      } catch {
        // Best-effort UI ack
      }
    },

    async editTelegramMessage(botToken, chatId, messageId, htmlText) {
      try {
        await fetchImpl(`https://api.telegram.org/bot${botToken}/editMessageText`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            message_id: Number(messageId) || messageId,
            text: htmlText,
            parse_mode: 'HTML',
            reply_markup: { inline_keyboard: [] },
          }),
          signal: AbortSignal.timeout(5000),
        });
      } catch {
        // Best-effort message cleanup
      }
    },

    async sendBark(config, payload) {
      if (payload.isOffHours && !payload.allowBarkCriticalOverride) {
        return { ok: true, channel: 'bark', status: 204 };
      }

      const isCritical = payload.urgency === 'critical';
      const body: Record<string, unknown> = {
        device_key: config.deviceKey,
        title: `[${payload.urgency.toUpperCase()}] Agent needs ${payload.ownerDisplayName}`,
        body: payload.summary,
        level: isCritical ? 'critical' : 'timeSensitive',
        volume: config.defaultVolume ?? (isCritical ? 9 : 6),
        sound: config.defaultSound ?? (isCritical ? 'alarm' : 'minuet'),
        url: payload.portalUrl ?? payload.cockpitUrl,
        group: 'true-autonomy',
      };
      if (isCritical) {
        body.call = '1'; // 30-second repeating phone-style ring on iOS
      }

      try {
        const res = await fetchImpl(config.endpointUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) {
          return { ok: false, channel: 'bark', status: res.status, error: `Bark push failed (HTTP ${res.status})` };
        }
        return { ok: true, channel: 'bark', status: res.status };
      } catch (err) {
        return {
          ok: false,
          channel: 'bark',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async sendResendEmail(config, toEmail, payload) {
      const link = payload.portalUrl ?? payload.cockpitUrl;
      try {
        const res = await fetchImpl('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `ta-esc-${payload.escalationId}`,
          },
          body: JSON.stringify({
            from: config.fromEmail,
            to: [toEmail],
            subject: `[${payload.urgency.toUpperCase()}] Action requested: ${payload.summary.slice(0, 80)}`,
            html: `<p><strong>Task:</strong> ${escapeHtml(payload.summary)}</p><p><a href="${escapeHtml(link)}">Open Handoff Portal</a></p>`,
          }),
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) {
          return { ok: false, channel: 'resend', status: res.status, error: await res.text() };
        }
        return { ok: true, channel: 'resend', status: res.status };
      } catch (err) {
        return {
          ok: false,
          channel: 'resend',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async sendSignedWebhook(url, secret, body) {
      const timestamp = new Date().toISOString();
      const rawBody = JSON.stringify(body);
      const signature = `sha256=${hmacSha256Hex(secret, `${timestamp}.${rawBody}`)}`;

      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-TrueAutonomy-Timestamp': timestamp,
            'X-TrueAutonomy-Signature-256': signature,
          },
          body: rawBody,
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) {
          return { ok: false, channel: 'webhook', status: res.status, error: `Webhook returned HTTP ${res.status}` };
        }
        return { ok: true, channel: 'webhook', status: res.status };
      } catch (err) {
        return {
          ok: false,
          channel: 'webhook',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}
