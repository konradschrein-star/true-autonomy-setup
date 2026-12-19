'use client';

import {
  Activity,
  BellRing,
  Bot,
  Copy,
  Key,
  Mail,
  Plus,
  Send,
  Trash2,
  UserCheck,
  Users,
  Webhook,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CockpitShell } from '@/components/cockpit-shell';
import { Badge, Button, Field, Input, Panel, Select } from '@/components/ui';
import { apiRequest, resolveApiBase } from '@/lib/api';

interface SetupData {
  tenant: { slug: string; ownerDisplayName: string };
  hqConfig: {
    adapterKind: 'model_api' | 'external_runner';
    provider: string;
    endpointUrl: string;
    modelName: string;
    hasCredentials: boolean;
    timeoutSeconds: number;
  } | null;
  specialists: {
    id: string;
    displayName: string;
    email: string;
    trustTier: string;
    skills: string[];
    maxSpendCents: number;
  }[];
  channels: { id: string; kind: string; label: string; routingRole: string; enabled: boolean }[];
  apiKeys: { id: string; label: string; keyPrefix: string; createdAt: string }[];
  agentsMdSnippet: string;
}

export default function SetupPage() {
  const [data, setData] = useState<SetupData | null>(null);
  const [msg, setMsg] = useState<{ text: string; tone: 'good' | 'bad' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [apiBase, setApiBase] = useState('http://localhost:7940');

  // HQ Supervisor state
  const [hqAdapterKind, setHqAdapterKind] = useState<'model_api' | 'external_runner'>('model_api');
  const [hqProvider, setHqProvider] = useState('openai_compatible');
  const [hqEndpoint, setHqEndpoint] = useState('http://127.0.0.1:11434/v1');
  const [hqModel, setHqModel] = useState('qwen2.5:14b');
  const [hqApiKey, setHqApiKey] = useState('');

  // Specialist state
  const [specName, setSpecName] = useState('');
  const [specEmail, setSpecEmail] = useState('');
  const [specTg, setSpecTg] = useState('');
  const [specTier, setSpecTier] = useState<'external_pro' | 'vetted_contractor' | 'core_ops'>(
    'vetted_contractor',
  );
  const [specSkills, setSpecSkills] = useState('captcha, google_signin');

  // Channels state
  const [tgBotToken, setTgBotToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [barkUrl, setBarkUrl] = useState('https://api.day.app/push');
  const [barkDeviceKey, setBarkDeviceKey] = useState('');
  const [resendApiKey, setResendApiKey] = useState('');
  const [resendFrom, setResendFrom] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');

  // Team members (core_ops / owner)
  const [members, setMembers] = useState<
    { userId: string; email: string; displayName: string; role: string }[]
  >([]);
  const [memberEmail, setMemberEmail] = useState('');
  const [memberName, setMemberName] = useState('');
  const [memberPassword, setMemberPassword] = useState('');
  const [memberRole, setMemberRole] = useState<'core_ops' | 'owner'>('core_ops');

  // API key state
  const [keyLabel, setKeyLabel] = useState('');
  const [newApiKey, setNewApiKey] = useState<string | null>(null);

  useEffect(() => {
    setApiBase(resolveApiBase());
  }, []);

  const load = useCallback(async () => {
    try {
      const [res, membersRes] = await Promise.all([
        apiRequest<SetupData>('/v1/cockpit/settings'),
        apiRequest<{
          members: { userId: string; email: string; displayName: string; role: string }[];
        }>('/v1/cockpit/members').catch(() => ({ members: [] })),
      ]);
      setData(res);
      setMembers(membersRes.members);
      if (res.hqConfig) {
        setHqAdapterKind(res.hqConfig.adapterKind);
        setHqProvider(res.hqConfig.provider);
        setHqEndpoint(res.hqConfig.endpointUrl || 'http://127.0.0.1:11434/v1');
        setHqModel(res.hqConfig.modelName || '');
      }
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : 'Unable to load workspace setup',
        tone: 'bad',
      });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveHq(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest('/v1/cockpit/hq-config', {
        method: 'PUT',
        body: JSON.stringify({
          adapterKind: hqAdapterKind,
          provider: hqProvider,
          endpointUrl: hqEndpoint,
          modelName: hqModel,
          ...(hqApiKey.trim() ? { apiKey: hqApiKey.trim() } : {}),
        }),
      });
      setHqApiKey('');
      setMsg({ text: 'Saved HQ Supervisor configuration.', tone: 'good' });
      await load();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : 'Failed to save HQ Supervisor',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function testHq() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiRequest<{
        latencyMs: number;
        action: string;
        directiveType: string | null;
      }>('/v1/cockpit/hq-config/test', { method: 'POST' });
      setMsg({
        text: `HQ Supervisor responded in ${res.latencyMs}ms (action: ${res.action}${res.directiveType ? ` / ${res.directiveType}` : ''}).`,
        tone: 'good',
      });
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : 'HQ Supervisor test failed',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function addResend(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest('/v1/cockpit/channels', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'resend',
          label: 'Specialist Resend Email',
          routingRole: 'specialist_dispatch',
          config: { apiKey: resendApiKey.trim(), fromEmail: resendFrom.trim() },
        }),
      });
      setResendApiKey('');
      setResendFrom('');
      setMsg({ text: 'Connected Resend email channel for specialist magic links.', tone: 'good' });
      await load();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : 'Failed to save Resend channel',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function addWebhookChannel(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest('/v1/cockpit/channels', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'webhook',
          label: 'Custom Alert Webhook',
          routingRole: 'owner_normal',
          config: { url: webhookUrl.trim(), secret: webhookSecret.trim() },
        }),
      });
      setWebhookUrl('');
      setWebhookSecret('');
      setMsg({ text: 'Connected signed outbound alert webhook channel.', tone: 'good' });
      await load();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : 'Failed to save webhook channel',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function addMember(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest('/v1/cockpit/members', {
        method: 'POST',
        body: JSON.stringify({
          email: memberEmail.trim(),
          displayName: memberName.trim(),
          password: memberPassword,
          role: memberRole,
        }),
      });
      setMemberEmail('');
      setMemberName('');
      setMemberPassword('');
      setMsg({ text: 'Added workspace operator account.', tone: 'good' });
      await load();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : 'Failed to add member',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function addSpecialist(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest('/v1/cockpit/specialists', {
        method: 'POST',
        body: JSON.stringify({
          displayName: specName,
          email: specEmail,
          telegramChatId: specTg.trim() || undefined,
          trustTier: specTier,
          skills: specSkills
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        }),
      });
      setSpecName('');
      setSpecEmail('');
      setSpecTg('');
      setMsg({ text: 'Added specialist to roster.', tone: 'good' });
      await load();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : 'Failed to add specialist',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function addTelegram(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest('/v1/cockpit/channels', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'telegram',
          label: 'Owner Telegram',
          routingRole: 'owner_normal',
          config: { botToken: tgBotToken.trim(), chatId: tgChatId.trim() },
        }),
      });
      setTgBotToken('');
      setTgChatId('');
      setMsg({ text: 'Connected Telegram channel. Click Register webhook (/kill) to activate callbacks.', tone: 'good' });
      await load();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : 'Failed to save Telegram channel',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function addBark(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest('/v1/cockpit/channels', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'bark',
          label: 'Owner Bark Critical',
          routingRole: 'owner_critical',
          config: { endpointUrl: barkUrl.trim(), deviceKey: barkDeviceKey.trim(), defaultVolume: 9 },
        }),
      });
      setBarkDeviceKey('');
      setMsg({ text: 'Connected Bark emergency push channel.', tone: 'good' });
      await load();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : 'Failed to save Bark channel',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function testBark() {
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest('/v1/cockpit/channels/test-bark', { method: 'POST' });
      setMsg({ text: 'Sent Bark critical ring test.', tone: 'good' });
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : 'Bark test failed',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function registerTelegramWebhook() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiRequest<{ webhookUrl: string }>(
        '/v1/cockpit/channels/telegram-set-webhook',
        { method: 'POST' },
      );
      setMsg({
        text: `Registered authenticated Telegram webhook at ${res.webhookUrl}`,
        tone: 'good',
      });
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : 'Telegram webhook registration failed',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function createApiKey(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiRequest<{ plaintextKey: string }>('/v1/cockpit/api-keys', {
        method: 'POST',
        body: JSON.stringify({ label: keyLabel }),
      });
      setNewApiKey(res.plaintextKey);
      setKeyLabel('');
      setMsg({ text: 'Minted new external agent API key.', tone: 'good' });
      await load();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : 'Failed to mint API key',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function deleteItem(path: string, successText: string) {
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest(path, { method: 'DELETE' });
      setMsg({ text: successText, tone: 'good' });
      await load();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : 'Delete failed',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function copyText(text: string, label: string) {
    try {
      if (!navigator.clipboard?.writeText) {
        setMsg({ text: 'Clipboard API unavailable; please copy manually.', tone: 'bad' });
        return;
      }
      await navigator.clipboard.writeText(text);
      setMsg({ text: `Copied ${label}.`, tone: 'good' });
    } catch {
      setMsg({ text: 'Clipboard write blocked; please copy manually.', tone: 'bad' });
    }
  }

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        owner: {
          command: 'node',
          args: ['/path/to/true-autonomy/packages/mcp-client/dist/index.js'],
          env: {
            TRUE_AUTONOMY_URL: apiBase,
            TRUE_AUTONOMY_API_KEY: newApiKey ?? 'ta_live_paste_your_key_here',
            TRUE_AUTONOMY_OWNER_NAME: data?.tenant.ownerDisplayName ?? 'Owner',
          },
        },
      },
    },
    null,
    2,
  );

  return (
    <CockpitShell>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold tracking-[-0.02em]">Setup and connected agents</h1>
          <p className="text-xs text-[var(--tx2)]">
            Plug in local models or self-hosted HQ agents, configure Telegram and Bark, and connect external agents
          </p>
        </div>
        {msg ? <Badge tone={msg.tone}>{msg.text}</Badge> : null}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Panel className="p-5">
          <h2 className="text-sm font-semibold mb-3 flex items-center gap-2">
            <Bot className="h-4 w-4 text-[var(--ac)]" />
            Tier 1 HQ Supervisor (model API or self-hosted agent)
          </h2>
          <form onSubmit={saveHq} className="flex flex-col gap-3">
            <Field label="Adapter mode">
              <Select
                value={hqAdapterKind}
                onChange={(e) =>
                  setHqAdapterKind(e.target.value as 'model_api' | 'external_runner')
                }
              >
                <option value="model_api">Model API (OpenAI, Ollama, Anthropic, Gemini)</option>
                <option value="external_runner">
                  Self-hosted external runner webhook (Codex, Claude Code, AGY, CUA)
                </option>
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Provider">
                <Select value={hqProvider} onChange={(e) => setHqProvider(e.target.value)}>
                  <option value="openai_compatible">OpenAI-compatible / Ollama</option>
                  <option value="anthropic">Anthropic</option>
                  <option value="webhook_runner">Custom self-hosted runner</option>
                </Select>
              </Field>
              <Field label="Model name">
                <Input
                  value={hqModel}
                  onChange={(e) => setHqModel(e.target.value)}
                  placeholder="qwen2.5:14b or gpt-5-mini"
                />
              </Field>
            </div>
            <Field label="Endpoint URL">
              <Input
                required
                value={hqEndpoint}
                onChange={(e) => setHqEndpoint(e.target.value)}
                placeholder="http://127.0.0.1:11434/v1"
              />
            </Field>
            <Field label="API key or runner bearer token (optional for local Ollama)">
              <Input
                type="password"
                value={hqApiKey}
                onChange={(e) => setHqApiKey(e.target.value)}
                placeholder={data?.hqConfig?.hasCredentials ? 'Configured' : 'Optional secret'}
              />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" variant="primary" size="sm" disabled={busy}>
                Save HQ Supervisor
              </Button>
              <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={testHq}>
                <Activity className="h-3.5 w-3.5" />
                Test HQ connection
              </Button>
            </div>
          </form>
        </Panel>

        <Panel className="p-5 flex flex-col gap-4">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <BellRing className="h-4 w-4 text-[var(--ac)]" />
            Owner alert channels (Telegram and Bark)
          </h2>

          <form onSubmit={addTelegram} className="grid grid-cols-2 gap-2">
            <Input
              required
              type="password"
              placeholder="Telegram Bot Token"
              value={tgBotToken}
              onChange={(e) => setTgBotToken(e.target.value)}
            />
            <Input
              required
              placeholder="Owner Telegram Chat ID"
              value={tgChatId}
              onChange={(e) => setTgChatId(e.target.value)}
            />
            <Button type="submit" size="sm" disabled={busy}>
              <Send className="h-3.5 w-3.5" />
              Save Telegram bot
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={registerTelegramWebhook}
            >
              Register webhook (/kill)
            </Button>
          </form>

          <form onSubmit={addBark} className="grid grid-cols-2 gap-2 pt-3 border-t border-[var(--ln)]">
            <Input
              required
              placeholder="Bark endpoint URL"
              value={barkUrl}
              onChange={(e) => setBarkUrl(e.target.value)}
            />
            <Input
              required
              type="password"
              placeholder="Bark device key"
              value={barkDeviceKey}
              onChange={(e) => setBarkDeviceKey(e.target.value)}
            />
            <Button type="submit" size="sm" variant="primary" disabled={busy}>
              Save Bark critical ring
            </Button>
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={testBark}>
              Send test critical ring
            </Button>
          </form>

          <form onSubmit={addResend} className="grid grid-cols-2 gap-2 pt-3 border-t border-[var(--ln)]">
            <Input
              required
              type="password"
              placeholder="Resend API key (re_...)"
              value={resendApiKey}
              onChange={(e) => setResendApiKey(e.target.value)}
            />
            <Input
              required
              type="email"
              placeholder="From email (ops@domain.com)"
              value={resendFrom}
              onChange={(e) => setResendFrom(e.target.value)}
            />
            <Button type="submit" size="sm" variant="secondary" className="col-span-2" disabled={busy}>
              <Mail className="h-3.5 w-3.5" />
              Save Resend email (specialist magic links)
            </Button>
          </form>

          <form onSubmit={addWebhookChannel} className="grid grid-cols-2 gap-2 pt-3 border-t border-[var(--ln)]">
            <Input
              required
              type="url"
              placeholder="Custom webhook URL (Slack/Discord/ntfy)"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
            />
            <Input
              required
              type="password"
              minLength={16}
              placeholder="HMAC secret (min 16 chars)"
              value={webhookSecret}
              onChange={(e) => setWebhookSecret(e.target.value)}
            />
            <Button type="submit" size="sm" variant="secondary" className="col-span-2" disabled={busy}>
              <Webhook className="h-3.5 w-3.5" />
              Save signed alert webhook
            </Button>
          </form>

          <div className="flex flex-wrap gap-1.5">
            {data?.channels.map((ch) => (
              <Badge key={ch.id} tone="accent">
                {ch.kind}: {ch.label}
                <button
                  type="button"
                  aria-label={`Delete ${ch.label}`}
                  disabled={busy}
                  onClick={() =>
                    void deleteItem(`/v1/cockpit/channels/${ch.id}`, `Removed channel ${ch.label}.`)
                  }
                  className="ml-1 hover:text-[var(--bad)] cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </Badge>
            ))}
          </div>
        </Panel>

        <Panel className="p-5">
          <h2 className="text-sm font-semibold mb-3 flex items-center gap-2">
            <Users className="h-4 w-4 text-[var(--ac)]" />
            Tier 2 Specialist roster (3 trust tiers)
          </h2>
          <form onSubmit={addSpecialist} className="grid grid-cols-2 gap-2 mb-3">
            <Input
              required
              placeholder="Display name"
              value={specName}
              onChange={(e) => setSpecName(e.target.value)}
            />
            <Input
              required
              type="email"
              placeholder="Email"
              value={specEmail}
              onChange={(e) => setSpecEmail(e.target.value)}
            />
            <Select
              value={specTier}
              onChange={(e) =>
                setSpecTier(e.target.value as 'external_pro' | 'vetted_contractor' | 'core_ops')
              }
            >
              <option value="external_pro">Tier 1: External pro (magic link only)</option>
              <option value="vetted_contractor">Tier 2: Vetted contractor / VA</option>
              <option value="core_ops">Tier 3: Core ops</option>
            </Select>
            <Input
              placeholder="Telegram chat ID (optional)"
              value={specTg}
              onChange={(e) => setSpecTg(e.target.value)}
            />
            <Input
              placeholder="Skills (comma separated)"
              value={specSkills}
              onChange={(e) => setSpecSkills(e.target.value)}
              className="col-span-2"
            />
            <Button type="submit" size="sm" className="col-span-2" disabled={busy}>
              <Plus className="h-3.5 w-3.5" />
              Add specialist
            </Button>
          </form>

          <div className="space-y-1.5">
            {data?.specialists.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between rounded border border-[var(--ln)] bg-[var(--bg)] px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-medium">{s.displayName}</span>{' '}
                  <span className="text-[var(--tx3)]">({s.email})</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Badge tone="neutral">{s.trustTier}</Badge>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Remove ${s.displayName}`}
                    disabled={busy}
                    onClick={() =>
                      void deleteItem(
                        `/v1/cockpit/specialists/${s.id}`,
                        `Removed specialist ${s.displayName}.`,
                      )
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Panel>

        <Panel className="p-5 flex flex-col gap-3">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Key className="h-4 w-4 text-[var(--ac)]" />
            Connect external agents (Claude Code, Codex, Cursor, Antigravity, or custom HTTP agents)
          </h2>

          <form onSubmit={createApiKey} className="flex gap-2">
            <Input
              required
              placeholder="Agent label (e.g. claude-code or prod-worker)"
              value={keyLabel}
              onChange={(e) => setKeyLabel(e.target.value)}
            />
            <Button type="submit" variant="primary" size="sm" disabled={busy}>
              Mint key
            </Button>
          </form>

          {newApiKey ? (
            <div className="rounded-md border border-[var(--good)] bg-[var(--bg)] p-2.5 text-xs font-mono break-all">
              <div className="font-sans text-[var(--good)] mb-1">
                Copy now (shown once, stored as SHA-256 hash only):
              </div>
              {newApiKey}
            </div>
          ) : null}

          <div className="flex flex-wrap gap-1.5">
            {data?.apiKeys.map((k) => (
              <Badge key={k.id} tone="neutral">
                {k.label} ({k.keyPrefix}...)
                <button
                  type="button"
                  aria-label={`Revoke ${k.label}`}
                  disabled={busy}
                  onClick={() =>
                    void deleteItem(`/v1/cockpit/api-keys/${k.id}`, `Revoked API key ${k.label}.`)
                  }
                  className="ml-1 text-[var(--tx3)] hover:text-[var(--bad)] cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </Badge>
            ))}
          </div>

          <div className="pt-2 border-t border-[var(--ln)]">
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-medium">Drop-in AGENTS.md snippet</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void copyText(data?.agentsMdSnippet ?? '', 'AGENTS.md snippet')}
              >
                <Copy className="h-3.5 w-3.5" />
                Copy
              </Button>
            </div>
            <pre className="rounded border border-[var(--ln)] bg-[var(--bg)] p-2.5 text-[11px] text-[var(--tx2)] overflow-x-auto whitespace-pre-wrap">
              {data?.agentsMdSnippet ?? 'Loading...'}
            </pre>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-medium">MCP client config (build packages/mcp-client first)</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void copyText(mcpSnippet, 'MCP client config')}
              >
                <Copy className="h-3.5 w-3.5" />
                Copy
              </Button>
            </div>
            <pre className="rounded border border-[var(--ln)] bg-[var(--bg)] p-2.5 text-[11px] text-[var(--tx2)] overflow-x-auto">
              {mcpSnippet}
            </pre>
          </div>
        </Panel>

        <Panel className="p-5 lg:col-span-2">
          <h2 className="text-sm font-semibold mb-3 flex items-center gap-2">
            <UserCheck className="h-4 w-4 text-[var(--ac)]" />
            Cockpit operators (Owner and Core Ops RBAC)
          </h2>
          <form onSubmit={addMember} className="grid grid-cols-1 sm:grid-cols-5 gap-2 mb-3">
            <Input
              required
              placeholder="Operator name"
              value={memberName}
              onChange={(e) => setMemberName(e.target.value)}
            />
            <Input
              required
              type="email"
              placeholder="Email"
              value={memberEmail}
              onChange={(e) => setMemberEmail(e.target.value)}
            />
            <Input
              required
              type="password"
              minLength={8}
              placeholder="Initial password (8+ chars)"
              value={memberPassword}
              onChange={(e) => setMemberPassword(e.target.value)}
            />
            <Select
              value={memberRole}
              onChange={(e) => setMemberRole(e.target.value as 'core_ops' | 'owner')}
            >
              <option value="core_ops">core_ops (monitor, attach, arm stop)</option>
              <option value="owner">owner (full policy & disarm authority)</option>
            </Select>
            <Button type="submit" size="sm" variant="secondary" disabled={busy}>
              <Plus className="h-3.5 w-3.5" />
              Add operator
            </Button>
          </form>
          <div className="flex flex-wrap gap-1.5">
            {members.map((m) => (
              <Badge key={m.userId} tone={m.role === 'owner' ? 'accent' : 'neutral'}>
                {m.displayName} ({m.email}) [{m.role}]
                <button
                  type="button"
                  aria-label={`Remove ${m.email}`}
                  disabled={busy}
                  onClick={() =>
                    void deleteItem(`/v1/cockpit/members/${m.userId}`, `Removed ${m.email}.`)
                  }
                  className="ml-1 text-[var(--tx3)] hover:text-[var(--bad)] cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </Badge>
            ))}
          </div>
        </Panel>
      </div>
    </CockpitShell>
  );
}
