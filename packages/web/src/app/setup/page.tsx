'use client';

import { BellRing, Bot, Copy, Key, Plus, Send, Trash2, Users } from 'lucide-react';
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
  const [msg, setMsg] = useState<string | null>(null);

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

  // API key state
  const [keyLabel, setKeyLabel] = useState('');
  const [newApiKey, setNewApiKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await apiRequest<SetupData>('/v1/cockpit/settings');
    setData(res);
    if (res.hqConfig) {
      setHqAdapterKind(res.hqConfig.adapterKind);
      setHqProvider(res.hqConfig.provider);
      setHqEndpoint(res.hqConfig.endpointUrl || 'http://127.0.0.1:11434/v1');
      setHqModel(res.hqConfig.modelName || '');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveHq(e: FormEvent) {
    e.preventDefault();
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
    setMsg('Saved HQ Supervisor configuration.');
    await load();
  }

  async function addSpecialist(e: FormEvent) {
    e.preventDefault();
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
    setMsg('Added specialist to roster.');
    await load();
  }

  async function addTelegram(e: FormEvent) {
    e.preventDefault();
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
    setMsg('Connected Telegram channel.');
    await load();
  }

  async function addBark(e: FormEvent) {
    e.preventDefault();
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
    setMsg('Connected Bark emergency push channel.');
    await load();
  }

  async function testBark() {
    try {
      await apiRequest('/v1/cockpit/channels/test-bark', { method: 'POST' });
      setMsg('Sent Bark critical ring test.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Bark test failed');
    }
  }

  async function registerTelegramWebhook() {
    try {
      const res = await apiRequest<{ webhookUrl: string }>(
        '/v1/cockpit/channels/telegram-set-webhook',
        { method: 'POST' },
      );
      setMsg(`Registered Telegram webhook at ${res.webhookUrl}`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Telegram webhook registration failed');
    }
  }

  async function createApiKey(e: FormEvent) {
    e.preventDefault();
    const res = await apiRequest<{ plaintextKey: string }>('/v1/cockpit/api-keys', {
      method: 'POST',
      body: JSON.stringify({ label: keyLabel }),
    });
    setNewApiKey(res.plaintextKey);
    setKeyLabel('');
    await load();
  }

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        owner: {
          command: 'npx',
          args: ['-y', 'true-autonomy-mcp'],
          env: {
            TRUE_AUTONOMY_URL: resolveApiBase(),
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
        {msg ? <Badge tone="good">{msg}</Badge> : null}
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
            <Button type="submit" variant="primary" size="sm" className="self-start">
              Save HQ Supervisor
            </Button>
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
            <Button type="submit" size="sm">
              <Send className="h-3.5 w-3.5" />
              Save Telegram bot
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={registerTelegramWebhook}>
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
            <Button type="submit" size="sm" variant="primary">
              Save Bark critical ring
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={testBark}>
              Send test critical ring
            </Button>
          </form>

          <div className="flex flex-wrap gap-1.5">
            {data?.channels.map((ch) => (
              <Badge key={ch.id} tone="accent">
                {ch.kind}: {ch.label}
                <button
                  type="button"
                  aria-label={`Delete ${ch.label}`}
                  onClick={async () => {
                    await apiRequest(`/v1/cockpit/channels/${ch.id}`, { method: 'DELETE' });
                    await load();
                  }}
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
            <Button type="submit" size="sm" className="col-span-2">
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
                    onClick={async () => {
                      await apiRequest(`/v1/cockpit/specialists/${s.id}`, { method: 'DELETE' });
                      await load();
                    }}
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
            <Button type="submit" variant="primary" size="sm">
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
                  onClick={async () => {
                    await apiRequest(`/v1/cockpit/api-keys/${k.id}`, { method: 'DELETE' });
                    await load();
                  }}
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
                onClick={() => navigator.clipboard?.writeText(data?.agentsMdSnippet ?? '')}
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
              <span className="text-xs font-medium">MCP client config</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => navigator.clipboard?.writeText(mcpSnippet)}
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
      </div>
    </CockpitShell>
  );
}
