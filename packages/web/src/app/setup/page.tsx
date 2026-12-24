'use client';

import {
  Activity,
  AlertCircle,
  ArrowRight,
  BellRing,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Key,
  Link2,
  Mail,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Terminal,
  Trash2,
  UserCheck,
  Users,
  Webhook,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CockpitShell } from '@/components/cockpit-shell';
import { RunPodQwenPanel } from '@/components/runpod-qwen-panel';
import { useToast } from '@/components/toast';
import {
  Badge,
  Button,
  ConfirmDialog,
  Field,
  Input,
  Modal,
  Panel,
  Select,
  Skeleton,
  Tabs,
} from '@/components/ui';
import { apiRequest, resolveApiBase } from '@/lib/api';
import {
  centsToDollarsInput,
  dollarsInputToCents,
  formatCentsUsd,
  formatRelativeTime,
  formatTrustTierLabel,
} from '@/lib/format';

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
    telegramChatId?: string | null;
    trustTier: string;
    skills: string[];
    maxSpendCents: number;
    slaMinutes?: number;
  }[];
  channels: { id: string; kind: string; label: string; routingRole: string; enabled: boolean }[];
  apiKeys: {
    id: string;
    label: string;
    keyPrefix: string;
    webhookUrl?: string | null;
    maxSpendCents?: number | null;
    maxRequestsPerHour?: number | null;
    lastUsedAt?: string | null;
    createdAt: string;
  }[];
  agentsMdSnippet: string;
}

interface AgentStatRow {
  id: string;
  label: string;
  keyPrefix: string;
  maxSpendCents: number | null;
  maxRequestsPerHour: number | null;
  totalRequests: number;
  openRequests: number;
  hqAutoResolved: number;
  ownerResolved: number;
  refusals: number;
  spent24hCents: number;
}

interface DiagnosticsPayload {
  ok: boolean;
  timestamp: string;
  deploymentMode: string;
  activeRemoteSessions: number;
  checks: {
    id: string;
    label: string;
    status: 'ok' | 'warn' | 'error';
    detail: string;
  }[];
}

interface HqProviderPreset {
  id: string;
  label: string;
  tagline: string;
  adapterKind: 'model_api' | 'external_runner';
  provider: string;
  endpointUrl: string;
  modelName: string;
  requiresApiKey: boolean;
}

type SetupTab = 'agents' | 'hq' | 'channels' | 'team' | 'diagnostics';
type IdeSnippetTab = 'claude' | 'codex' | 'cursor' | 'antigravity' | 'curl' | 'agents_md';

export default function SetupPage() {
  const toast = useToast();

  const [tab, setTab] = useState<SetupTab>('agents');
  const [ideTab, setIdeTab] = useState<IdeSnippetTab>('claude');
  const [data, setData] = useState<SetupData | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [apiBase, setApiBase] = useState('http://localhost:7940');
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Confirm Delete state
  const [pendingDelete, setPendingDelete] = useState<{
    path: string;
    title: string;
    description: string;
    successText: string;
  } | null>(null);

  // HQ Supervisor state
  const [hqPresets, setHqPresets] = useState<HqProviderPreset[]>([]);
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
  const [specMaxSpendDollars, setSpecMaxSpendDollars] = useState('50.00');
  const [specSkills, setSpecSkills] = useState('captcha, google_signin');

  // Channels state
  const [tgBotToken, setTgBotToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [barkUrl, setBarkUrl] = useState('https://api.day.app/push');
  const [barkDeviceKey, setBarkDeviceKey] = useState('');
  const [slackBotToken, setSlackBotToken] = useState('');
  const [slackChannelId, setSlackChannelId] = useState('');
  const [slackSigningSecret, setSlackSigningSecret] = useState('');
  const [slackWebhookUrl, setSlackWebhookUrl] = useState('');
  const [discordWebhookUrl, setDiscordWebhookUrl] = useState('');
  const [resendApiKey, setResendApiKey] = useState('');
  const [resendFrom, setResendFrom] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');

  // Team members (Magic Invite Link)
  const [members, setMembers] = useState<
    { userId: string; email: string; displayName: string; role: string }[]
  >([]);
  const [memberEmail, setMemberEmail] = useState('');
  const [memberName, setMemberName] = useState('');
  const [memberRole, setMemberRole] = useState<'core_ops' | 'owner'>('core_ops');
  const [lastInvite, setLastInvite] = useState<{ url: string; emailed: boolean; email: string } | null>(
    null,
  );

  // API key & per-agent fleet stats state
  const [agentStats, setAgentStats] = useState<Record<string, AgentStatRow>>({});
  const [keyLabel, setKeyLabel] = useState('');
  const [showAdvancedKeyOpts, setShowAdvancedKeyOpts] = useState(false);
  const [keyWebhookUrl, setKeyWebhookUrl] = useState('');
  const [keyWebhookSecret, setKeyWebhookSecret] = useState('');
  const [keyMaxSpendDollars, setKeyMaxSpendDollars] = useState('');
  const [keyMaxReqHr, setKeyMaxReqHr] = useState('');
  const [newApiKey, setNewApiKey] = useState<string | null>(null);

  // Edit Modals
  const [editKey, setEditKey] = useState<{
    id: string;
    label: string;
    webhookUrl: string;
    webhookSecret: string;
    maxSpendDollars: string;
    maxRequestsPerHour: string;
  } | null>(null);

  const [editSpec, setEditSpec] = useState<{
    id: string;
    displayName: string;
    email: string;
    telegramChatId: string;
    trustTier: 'external_pro' | 'vetted_contractor' | 'core_ops';
    maxSpendDollars: string;
    skills: string;
    slaMinutes: string;
  } | null>(null);

  useEffect(() => {
    setApiBase(resolveApiBase());
    const qTab = new URLSearchParams(window.location.search).get('tab');
    if (
      qTab === 'agents' ||
      qTab === 'hq' ||
      qTab === 'channels' ||
      qTab === 'team' ||
      qTab === 'diagnostics'
    ) {
      setTab(qTab);
    }
    const t = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const loadDiagnostics = useCallback(async () => {
    try {
      const diag = await apiRequest<DiagnosticsPayload>('/v1/cockpit/diagnostics');
      setDiagnostics(diag);
    } catch {
      // ignore
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const [res, membersRes, presetsRes, statsRes] = await Promise.all([
        apiRequest<SetupData>('/v1/cockpit/settings'),
        apiRequest<{
          members: { userId: string; email: string; displayName: string; role: string }[];
        }>('/v1/cockpit/members').catch(() => ({ members: [] })),
        apiRequest<{ hqProviderPresets?: HqProviderPreset[] }>('/v1/cockpit/presets').catch(
          () => ({ hqProviderPresets: [] }),
        ),
        apiRequest<{ agents?: AgentStatRow[] }>('/v1/cockpit/agent-stats').catch(() => ({
          agents: [],
        })),
      ]);
      setData(res);
      setMembers(membersRes.members);
      setHqPresets(presetsRes.hqProviderPresets ?? []);
      const statMap: Record<string, AgentStatRow> = {};
      for (const st of statsRes.agents ?? []) {
        statMap[st.id] = st;
      }
      setAgentStats(statMap);
      if (res.hqConfig) {
        setHqAdapterKind(res.hqConfig.adapterKind);
        setHqProvider(res.hqConfig.provider);
        setHqEndpoint(res.hqConfig.endpointUrl || 'http://127.0.0.1:11434/v1');
        setHqModel(res.hqConfig.modelName || '');
      }
      await loadDiagnostics();
    } catch (err) {
      toast.error('Unable to load workspace setup', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [loadDiagnostics, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveHq(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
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
      toast.success('HQ Supervisor configuration saved.');
      await load();
    } catch (err) {
      toast.error('Failed to save HQ Supervisor', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function testHq() {
    setBusy(true);
    try {
      const res = await apiRequest<{
        latencyMs: number;
        action: string;
        directiveType: string | null;
      }>('/v1/cockpit/hq-config/test', { method: 'POST' });
      toast.success(
        `HQ Supervisor responded in ${res.latencyMs}ms`,
        `Action: ${res.action}${res.directiveType ? ` (${res.directiveType})` : ''}`,
      );
    } catch (err) {
      toast.error('HQ Supervisor test failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function addTelegram(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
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
      toast.success(
        'Telegram bot saved',
        'Click Register webhook (/kill) to activate interactive replies.',
      );
      await load();
    } catch (err) {
      toast.error('Failed to save Telegram', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function registerTelegramWebhook() {
    setBusy(true);
    try {
      const res = await apiRequest<{ webhookUrl: string }>(
        '/v1/cockpit/channels/telegram-set-webhook',
        { method: 'POST' },
      );
      toast.success('Telegram webhook registered', res.webhookUrl);
    } catch (err) {
      toast.error('Webhook registration failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function addBark(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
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
      toast.success('Bark emergency push configured.');
      await load();
    } catch (err) {
      toast.error('Failed to save Bark channel', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function testBark() {
    setBusy(true);
    try {
      await apiRequest('/v1/cockpit/channels/test-bark', { method: 'POST' });
      toast.success('Bark critical ring sent to your device.');
    } catch (err) {
      toast.error('Bark test failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function addResend(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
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
      toast.success('Resend email connected for specialist magic links.');
      await load();
    } catch (err) {
      toast.error('Failed to save Resend', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function addSlack(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const cfg: Record<string, string> = {};
      if (slackBotToken.trim()) cfg.botToken = slackBotToken.trim();
      if (slackChannelId.trim()) cfg.channelId = slackChannelId.trim();
      if (slackSigningSecret.trim()) cfg.signingSecret = slackSigningSecret.trim();
      if (slackWebhookUrl.trim()) cfg.webhookUrl = slackWebhookUrl.trim();
      await apiRequest('/v1/cockpit/channels', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'slack',
          label: 'Owner Slack',
          routingRole: 'owner_normal',
          config: cfg,
        }),
      });
      setSlackBotToken('');
      setSlackChannelId('');
      setSlackSigningSecret('');
      setSlackWebhookUrl('');
      toast.success('Slack channel connected.');
      await load();
    } catch (err) {
      toast.error('Failed to save Slack channel', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function addDiscord(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/v1/cockpit/channels', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'discord',
          label: 'Owner Discord',
          routingRole: 'owner_normal',
          config: { webhookUrl: discordWebhookUrl.trim() },
        }),
      });
      setDiscordWebhookUrl('');
      toast.success('Discord webhook channel connected.');
      await load();
    } catch (err) {
      toast.error('Failed to save Discord channel', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function testChannelById(id: string, label: string) {
    setBusy(true);
    try {
      await apiRequest(`/v1/cockpit/channels/${id}/test`, { method: 'POST' });
      toast.success(`Test alert delivered to ${label}`);
    } catch (err) {
      toast.error(`Test failed for ${label}`, err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function addWebhookChannel(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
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
      toast.success('Signed outbound alert webhook connected.');
      await load();
    } catch (err) {
      toast.error('Failed to save webhook', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function addSpecialist(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/v1/cockpit/specialists', {
        method: 'POST',
        body: JSON.stringify({
          displayName: specName,
          email: specEmail,
          telegramChatId: specTg.trim() || undefined,
          trustTier: specTier,
          maxSpendCents: dollarsInputToCents(specMaxSpendDollars),
          skills: specSkills
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        }),
      });
      setSpecName('');
      setSpecEmail('');
      setSpecTg('');
      toast.success('Specialist added to roster.');
      await load();
    } catch (err) {
      toast.error('Failed to add specialist', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function saveEditSpecialist(e: FormEvent) {
    e.preventDefault();
    if (!editSpec) return;
    setBusy(true);
    try {
      await apiRequest(`/v1/cockpit/specialists/${editSpec.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: editSpec.displayName.trim(),
          email: editSpec.email.trim(),
          telegramChatId: editSpec.telegramChatId.trim() || null,
          trustTier: editSpec.trustTier,
          maxSpendCents: dollarsInputToCents(editSpec.maxSpendDollars),
          slaMinutes: Math.max(5, Number.parseInt(editSpec.slaMinutes || '30', 10) || 30),
          skills: editSpec.skills
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        }),
      });
      setEditSpec(null);
      toast.success('Specialist updated.');
      await load();
    } catch (err) {
      toast.error('Failed to update specialist', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function inviteMember(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<{
        inviteUrl: string;
        emailed: boolean;
        member: { email: string };
      }>('/v1/cockpit/members/invite', {
        method: 'POST',
        body: JSON.stringify({
          email: memberEmail.trim(),
          displayName: memberName.trim(),
          role: memberRole,
        }),
      });
      setLastInvite({
        url: res.inviteUrl,
        emailed: res.emailed,
        email: res.member.email,
      });
      setMemberEmail('');
      setMemberName('');
      toast.success(
        res.emailed
          ? 'Operator invited & email sent'
          : 'Operator invite link generated (copy below)',
      );
      await load();
    } catch (err) {
      toast.error('Failed to invite operator', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function createApiKey(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const payload: Record<string, unknown> = { label: keyLabel.trim() };
      if (keyWebhookUrl.trim()) {
        payload.webhookUrl = keyWebhookUrl.trim();
        payload.webhookSecret = keyWebhookSecret.trim();
      }
      if (keyMaxSpendDollars.trim()) {
        payload.maxSpendCents = dollarsInputToCents(keyMaxSpendDollars);
      }
      if (keyMaxReqHr.trim()) {
        const parsedHr = Number.parseInt(keyMaxReqHr.trim(), 10);
        if (Number.isFinite(parsedHr) && parsedHr > 0) {
          payload.maxRequestsPerHour = parsedHr;
        }
      }
      const res = await apiRequest<{ plaintextKey: string }>('/v1/cockpit/api-keys', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setNewApiKey(res.plaintextKey);
      setKeyLabel('');
      setKeyWebhookUrl('');
      setKeyWebhookSecret('');
      setKeyMaxSpendDollars('');
      setKeyMaxReqHr('');
      toast.success('Minted agent API key', 'Copy it now - it will only be displayed once.');
      await load();
    } catch (err) {
      toast.error('Failed to mint API key', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function saveEditApiKey(e: FormEvent) {
    e.preventDefault();
    if (!editKey) return;
    setBusy(true);
    try {
      const parsedHr = editKey.maxRequestsPerHour.trim()
        ? Number.parseInt(editKey.maxRequestsPerHour.trim(), 10)
        : null;
      await apiRequest(`/v1/cockpit/api-keys/${editKey.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          label: editKey.label.trim(),
          webhookUrl: editKey.webhookUrl.trim() || null,
          ...(editKey.webhookSecret.trim() ? { webhookSecret: editKey.webhookSecret.trim() } : {}),
          maxSpendCents: editKey.maxSpendDollars.trim()
            ? dollarsInputToCents(editKey.maxSpendDollars)
            : null,
          maxRequestsPerHour:
            parsedHr !== null && Number.isFinite(parsedHr) && parsedHr > 0 ? parsedHr : null,
        }),
      });
      setEditKey(null);
      toast.success('Agent API key updated.');
      await load();
    } catch (err) {
      toast.error('Failed to update API key', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function testApiKeyWebhook(keyId: string) {
    setBusy(true);
    try {
      await apiRequest(`/v1/cockpit/api-keys/${keyId}/test-webhook`, { method: 'POST' });
      toast.success('Signed test webhook delivered (HTTP 2xx).');
    } catch (err) {
      toast.error('Webhook delivery failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function executePendingDelete() {
    if (!pendingDelete) return;
    setBusy(true);
    try {
      await apiRequest(pendingDelete.path, { method: 'DELETE' });
      toast.success(pendingDelete.successText);
      setPendingDelete(null);
      await load();
    } catch (err) {
      toast.error('Delete failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Copied ${label}`);
    } catch {
      toast.info('Clipboard blocked; copy manually from the code block.');
    }
  }

  const keyPlaceholder = newApiKey ?? 'ta_live_paste_your_key_here';
  const ownerName = data?.tenant.ownerDisplayName ?? 'Owner';

  const snippets: Record<IdeSnippetTab, { title: string; hint: string; code: string }> = {
    claude: {
      title: 'Claude Code (~/.claude.json or project .mcp.json)',
      hint: 'Or run: claude mcp add owner -- npx -y true-autonomy-mcp (local clone: node packages/mcp-client/dist/index.js)',
      code: JSON.stringify(
        {
          mcpServers: {
            owner: {
              command: 'npx',
              args: ['-y', 'true-autonomy-mcp'],
              env: {
                TRUE_AUTONOMY_URL: apiBase,
                TRUE_AUTONOMY_API_KEY: keyPlaceholder,
                TRUE_AUTONOMY_OWNER_NAME: ownerName,
              },
            },
          },
        },
        null,
        2,
      ),
    },
    codex: {
      title: 'Codex CLI (~/.codex/config.toml)',
      hint: 'Drops directly into your Codex CLI configuration file.',
      code: [
        '[mcp_servers.owner]',
        'command = "npx"',
        'args = ["-y", "true-autonomy-mcp"]',
        '',
        '[mcp_servers.owner.env]',
        `TRUE_AUTONOMY_URL = "${apiBase}"`,
        `TRUE_AUTONOMY_API_KEY = "${keyPlaceholder}"`,
        `TRUE_AUTONOMY_OWNER_NAME = "${ownerName}"`,
      ].join('\n'),
    },
    cursor: {
      title: 'Cursor (~/.cursor/mcp.json)',
      hint: 'Reload Cursor MCP servers after saving.',
      code: JSON.stringify(
        {
          mcpServers: {
            owner: {
              command: 'npx',
              args: ['-y', 'true-autonomy-mcp'],
              env: {
                TRUE_AUTONOMY_URL: apiBase,
                TRUE_AUTONOMY_API_KEY: keyPlaceholder,
                TRUE_AUTONOMY_OWNER_NAME: ownerName,
              },
            },
          },
        },
        null,
        2,
      ),
    },
    antigravity: {
      title: 'Google Antigravity (mcp_config.json)',
      hint: 'Test connectivity anytime in terminal with: npx -y true-autonomy-mcp --test',
      code: JSON.stringify(
        {
          mcpServers: {
            owner: {
              command: 'npx',
              args: ['-y', 'true-autonomy-mcp'],
              env: {
                TRUE_AUTONOMY_URL: apiBase,
                TRUE_AUTONOMY_API_KEY: keyPlaceholder,
                TRUE_AUTONOMY_OWNER_NAME: ownerName,
              },
            },
          },
        },
        null,
        2,
      ),
    },
    curl: {
      title: 'Direct REST HTTP API (any agent or workflow)',
      hint: 'Supports wait_seconds up to 45s for synchronous Tier 1 HQ responses.',
      code: [
        `curl -X POST "${apiBase}/v1/owner/requests" \\`,
        `  -H "Authorization: Bearer ${keyPlaceholder}" \\`,
        `  -H "Content-Type: application/json" \\`,
        `  -d '{`,
        `    "idempotency_key": "task-demo-001",`,
        `    "kind": "approval",`,
        `    "urgency": "high",`,
        `    "summary": "Approve $25.00 staging GPU upgrade",`,
        `    "spend_estimate_cents": 2500,`,
        `    "wait_seconds": 15`,
        `  }'`,
      ].join('\n'),
    },
    agents_md: {
      title: 'Drop-in AGENTS.md / CLAUDE.md rule block',
      hint: 'Tells worker agents when to pause and call contact_owner.',
      code: data?.agentsMdSnippet ?? 'Loading snippet...',
    },
  };

  return (
    <CockpitShell
      title="Setup & agents"
      subtitle="Connect MCP worker agents, Tier 1 HQ Supervisor, alert channels, specialists, and inspect system health"
    >
      <div className="mb-5">
        <Tabs<SetupTab>
          value={tab}
          onChange={setTab}
          tabs={[
            {
              id: 'agents',
              label: 'Connect agents',
              count: data?.apiKeys.length ?? 0,
              icon: <Key className="h-3.5 w-3.5" />,
            },
            {
              id: 'hq',
              label: 'HQ Supervisor',
              icon: <Bot className="h-3.5 w-3.5" />,
            },
            {
              id: 'channels',
              label: 'Alert channels',
              count: data?.channels.length ?? 0,
              icon: <BellRing className="h-3.5 w-3.5" />,
            },
            {
              id: 'team',
              label: 'Specialists & team',
              count: (data?.specialists.length ?? 0) + members.length,
              icon: <Users className="h-3.5 w-3.5" />,
            },
            {
              id: 'diagnostics',
              label: 'Diagnostics',
              icon: <Activity className="h-3.5 w-3.5" />,
            },
          ]}
        />
      </div>

      {loading ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Skeleton className="h-72" />
          <Skeleton className="h-72" />
        </div>
      ) : null}

      {/* TAB 1: CONNECT AGENTS (INCOMING WORKER CALLERS) */}
      {!loading && tab === 'agents' ? (
        <div className="flex flex-col gap-5">
          {/* Clear 2-Way Direction Orientation Strip */}
          <Panel className="p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[var(--tx)] flex items-center gap-2">
                <span>Incoming worker agents</span>
                <Badge tone={(data?.apiKeys.length ?? 0) > 0 ? 'good' : 'neutral'} className="tabular-nums">
                  {data?.apiKeys.length ?? 0} connected
                </Badge>
              </div>
              <p className="text-[11px] text-[var(--tx2)] mt-0.5">
                These keys let external workers (AI OS, Claude Code, Codex, Antigravity) pause and
                ask True Autonomy for help. To configure which AI brain answers them (including a
                self-hosted AI OS / Claude / Codex runner or RunPod Qwen4), open HQ Supervisor.
              </p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => setTab('hq')}>
              <Bot className="h-3.5 w-3.5 text-[var(--ac)]" />
              Open HQ Supervisor
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </Panel>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-5 flex flex-col gap-5 self-start">
              {/* Connected Worker Agents FIRST */}
              <Panel className="p-5 flex flex-col gap-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold flex items-center gap-2">
                      <Key className="h-4 w-4 text-[var(--ac)]" />
                      Connected worker agents
                    </h2>
                    <p className="text-xs text-[var(--tx2)] mt-0.5">
                      Active scoped keys calling the opaque Owner facade.
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  {(data?.apiKeys.length ?? 0) === 0 ? (
                    <div className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3 text-xs text-[var(--tx3)]">
                      No connected worker agents yet. Mint your first key below.
                    </div>
                  ) : (
                    data?.apiKeys.map((k) => {
                      const st = agentStats[k.id];
                      return (
                        <div
                          key={k.id}
                          className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3 text-xs flex flex-col gap-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-medium text-[var(--tx)] flex items-center gap-1.5">
                                <span>{k.label}</span>
                                <span className="font-mono text-[11px] text-[var(--tx3)]">
                                  {k.keyPrefix}...
                                </span>
                                {k.lastUsedAt ? <Badge tone="good">Live</Badge> : null}
                              </div>
                              <div className="text-[11px] text-[var(--tx3)] mt-0.5 tabular-nums">
                                {k.lastUsedAt
                                  ? `Last used ${formatRelativeTime(k.lastUsedAt, nowMs)}`
                                  : 'Not called yet'}
                                {k.webhookUrl ? ` | Webhook active` : ''}
                              </div>
                            </div>
                            <div className="flex items-center gap-1">
                              {k.webhookUrl ? (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={busy}
                                  onClick={() => void testApiKeyWebhook(k.id)}
                                >
                                  <Webhook className="h-3.5 w-3.5" />
                                  Test
                                </Button>
                              ) : null}
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={`Edit ${k.label}`}
                                disabled={busy}
                                onClick={() =>
                                  setEditKey({
                                    id: k.id,
                                    label: k.label,
                                    webhookUrl: k.webhookUrl ?? '',
                                    webhookSecret: '',
                                    maxSpendDollars:
                                      k.maxSpendCents !== null && k.maxSpendCents !== undefined
                                        ? centsToDollarsInput(k.maxSpendCents)
                                        : '',
                                    maxRequestsPerHour:
                                      k.maxRequestsPerHour !== null &&
                                      k.maxRequestsPerHour !== undefined
                                        ? String(k.maxRequestsPerHour)
                                        : '',
                                  })
                                }
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={`Revoke ${k.label}`}
                                disabled={busy}
                                onClick={() =>
                                  setPendingDelete({
                                    path: `/v1/cockpit/api-keys/${k.id}`,
                                    title: `Revoke API key "${k.label}"?`,
                                    description:
                                      'Agents using this key will immediately receive HTTP 401.',
                                    successText: `Revoked API key ${k.label}.`,
                                  })
                                }
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                            <Badge tone="neutral">{st?.totalRequests ?? 0} req</Badge>
                            {(st?.hqAutoResolved ?? 0) > 0 ? (
                              <Badge tone="good">{st?.hqAutoResolved} auto</Badge>
                            ) : null}
                            {(st?.refusals ?? 0) > 0 ? (
                              <Badge tone="warn">{st?.refusals} refusals</Badge>
                            ) : null}
                            {(st?.spent24hCents ?? 0) > 0 ? (
                              <Badge tone="neutral">
                                24h: {formatCentsUsd(st?.spent24hCents ?? 0)}
                              </Badge>
                            ) : null}
                            {k.maxSpendCents !== null && k.maxSpendCents !== undefined ? (
                              <Badge tone="accent">Cap: {formatCentsUsd(k.maxSpendCents)}</Badge>
                            ) : null}
                            {k.maxRequestsPerHour !== null && k.maxRequestsPerHour !== undefined ? (
                              <Badge tone="accent">{k.maxRequestsPerHour}/hr</Badge>
                            ) : null}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </Panel>

              {/* Mint Another Worker Agent Key (clean, optional quotas collapsed) */}
              <Panel className="p-5 flex flex-col gap-3.5">
                <div>
                  <h3 className="text-sm font-semibold">Connect another worker agent</h3>
                  <p className="text-xs text-[var(--tx2)] mt-0.5">
                    Mint a SHA-256 hashed key to auto-fill the runtime snippet on the right.
                  </p>
                </div>

                <form onSubmit={createApiKey} className="flex flex-col gap-2.5">
                  <div className="flex gap-2">
                    <Input
                      required
                      placeholder="Agent label (e.g. claude-code or prod-worker)"
                      value={keyLabel}
                      onChange={(e) => setKeyLabel(e.target.value)}
                    />
                    <Button type="submit" variant="primary" size="sm" disabled={busy}>
                      <Plus className="h-3.5 w-3.5" />
                      Mint key
                    </Button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowAdvancedKeyOpts((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-[11px] text-[var(--tx3)] hover:text-[var(--tx)] cursor-pointer self-start"
                  >
                    {showAdvancedKeyOpts ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                    Optional per-key spend cap, rate limit & callback webhook
                  </button>

                  {showAdvancedKeyOpts ? (
                    <div className="flex flex-col gap-2.5 rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3">
                      <Field
                        label="Optional callback webhook URL"
                        hint="Receive signed HMAC-SHA256 POST notifications when an escalation resolves."
                      >
                        <Input
                          type="url"
                          placeholder="https://worker.example.com/callbacks/owner"
                          value={keyWebhookUrl}
                          onChange={(e) => setKeyWebhookUrl(e.target.value)}
                        />
                      </Field>
                      {keyWebhookUrl.trim() ? (
                        <Field label="Webhook HMAC secret (min 16 chars)">
                          <Input
                            required
                            minLength={16}
                            type="password"
                            placeholder="High-entropy shared secret"
                            value={keyWebhookSecret}
                            onChange={(e) => setKeyWebhookSecret(e.target.value)}
                          />
                        </Field>
                      ) : null}
                      <div className="grid grid-cols-2 gap-2.5">
                        <Field label="Max spend / req (USD)" hint="Optional cap per key">
                          <Input
                            type="number"
                            step="0.01"
                            min="0"
                            className="tabular-nums"
                            placeholder="No key cap"
                            value={keyMaxSpendDollars}
                            onChange={(e) => setKeyMaxSpendDollars(e.target.value)}
                          />
                        </Field>
                        <Field label="Max requests / hour" hint="Optional rate limit">
                          <Input
                            type="number"
                            step="1"
                            min="1"
                            className="tabular-nums"
                            placeholder="Unlimited"
                            value={keyMaxReqHr}
                            onChange={(e) => setKeyMaxReqHr(e.target.value)}
                          />
                        </Field>
                      </div>
                    </div>
                  ) : null}
                </form>

                {newApiKey ? (
                  <div className="rounded-md border border-[var(--good)] bg-[var(--bg)] p-3 text-xs">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="font-medium text-[var(--good)]">
                        Copy key now (shown once)
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void copyText(newApiKey, 'API key')}
                        className="h-7 px-2"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        Copy
                      </Button>
                    </div>
                    <div className="font-mono break-all text-[11px] text-[var(--tx)]">{newApiKey}</div>
                  </div>
                ) : null}
              </Panel>
            </div>

            <Panel className="lg:col-span-7 p-5 flex flex-col gap-4 self-start">
              <div>
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  <Terminal className="h-4 w-4 text-[var(--ac)]" />
                  Connect a new client runtime
                </h2>
                <p className="text-xs text-[var(--tx2)] mt-0.5">
                  {newApiKey
                    ? 'Your freshly minted API key is pre-filled below.'
                    : (data?.apiKeys.length ?? 0) > 0
                      ? `You already have ${data?.apiKeys.length} connected agent(s). Mint a new key on the left if you want to plug in another machine or runtime.`
                      : 'Pick your agent runtime. Freshly minted keys are automatically injected below.'}
                </p>
              </div>

              <Tabs<IdeSnippetTab>
                value={ideTab}
                onChange={setIdeTab}
                tabs={[
                  { id: 'claude', label: 'Claude Code' },
                  { id: 'codex', label: 'Codex CLI' },
                  { id: 'cursor', label: 'Cursor' },
                  { id: 'antigravity', label: 'Antigravity' },
                  { id: 'curl', label: 'REST cURL' },
                  { id: 'agents_md', label: 'AGENTS.md' },
                ]}
              />

              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-medium text-[var(--tx)]">{snippets[ideTab].title}</div>
                  <div className="text-[11px] text-[var(--tx3)]">{snippets[ideTab].hint}</div>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void copyText(snippets[ideTab].code, snippets[ideTab].title)}
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy
                </Button>
              </div>

              <pre className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3.5 text-[11px] font-mono text-[var(--tx2)] overflow-x-auto whitespace-pre-wrap leading-relaxed">
                {snippets[ideTab].code}
              </pre>
            </Panel>
          </div>
        </div>
      ) : null}

      {/* TAB 2: HQ SUPERVISOR */}
      {!loading && tab === 'hq' ? (
        <div className="flex flex-col gap-5 max-w-4xl">
          <RunPodQwenPanel onWired={() => void load()} />

          <Panel className="p-5 flex flex-col gap-4">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Bot className="h-4 w-4 text-[var(--ac)]" />
                Tier 1 HQ Supervisor (model API or self-hosted runner)
              </h2>
              <p className="text-xs text-[var(--tx2)] mt-0.5">
                Automatically triages and resolves routine requests strictly inside your Policy
                Envelope before interrupting humans.
              </p>
            </div>

            <form onSubmit={saveHq} className="flex flex-col gap-3.5">
              {hqPresets.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-[var(--tx)]">
                    Quick-fill provider template
                  </span>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {hqPresets.map((prov) => (
                      <button
                        key={prov.id}
                        type="button"
                        onClick={() => {
                          setHqAdapterKind(prov.adapterKind);
                          setHqProvider(prov.provider);
                          setHqEndpoint(prov.endpointUrl);
                          setHqModel(prov.modelName);
                        }}
                        className="rounded-md border border-[var(--ln)] bg-[var(--bg)] hover:border-[var(--ac)] px-2.5 py-2 text-left cursor-pointer transition-colors"
                      >
                        <div className="text-xs font-medium text-[var(--tx)]">{prov.label}</div>
                        <div className="text-[10px] text-[var(--tx3)] truncate mt-0.5">
                          {prov.tagline}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              <Field label="Adapter mode">
                <Select
                  value={hqAdapterKind}
                  onChange={(e) =>
                    setHqAdapterKind(e.target.value as 'model_api' | 'external_runner')
                  }
                >
                  <option value="model_api">Model API (OpenAI, Ollama, Anthropic, Gemini)</option>
                  <option value="external_runner">
                    Self-hosted external runner webhook (AI OS, Codex, Claude Code, AGY, CUA)
                  </option>
                </Select>
              </Field>
              {hqAdapterKind === 'external_runner' ? (
                <div className="rounded-md border border-[var(--ln2)] bg-[var(--bg)] p-3 text-[11px] text-[var(--tx2)] leading-relaxed">
                  Use a dedicated, isolated external agent runner (for example an isolated AI OS
                  Claude/Codex/AGY triage endpoint on localhost) instead of paying per-token API
                  fees. True Autonomy POSTs the escalation + PolicyEnvelope JSON and enforces every
                  guardrail deterministically on the returned decision.
                </div>
              ) : null}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                  placeholder={data?.hqConfig?.hasCredentials ? 'Configured (stored encrypted)' : 'Optional secret'}
                />
              </Field>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button type="submit" variant="primary" size="sm" disabled={busy}>
                  Save HQ Supervisor
                </Button>
                <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={testHq}>
                  <Activity className="h-3.5 w-3.5" />
                  Test live connection
                </Button>
              </div>
            </form>
          </Panel>
        </div>
      ) : null}

      {/* TAB 3: ALERT CHANNELS */}
      {!loading && tab === 'channels' ? (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <Panel className="p-5 flex flex-col gap-3">
              <div>
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  <Send className="h-4 w-4 text-[var(--ac)]" />
                  Telegram interactive bot
                </h2>
                <p className="text-xs text-[var(--tx2)] mt-0.5">
                  Receive inline Approve/Resume/Terminate buttons, free-text replies, /status, and /kill.
                </p>
              </div>
              <form onSubmit={addTelegram} className="flex flex-col gap-2.5">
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
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" size="sm" variant="primary" disabled={busy}>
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
                </div>
              </form>
            </Panel>

            <Panel className="p-5 flex flex-col gap-3">
              <div>
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  <BellRing className="h-4 w-4 text-[var(--ac)]" />
                  Bark critical push (iOS/macOS)
                </h2>
                <p className="text-xs text-[var(--tx2)] mt-0.5">
                  Breaks through silent mode on critical escalations unless Strict Sleep is active.
                </p>
              </div>
              <form onSubmit={addBark} className="flex flex-col gap-2.5">
                <Input
                  required
                  placeholder="Bark endpoint URL (https://api.day.app/push)"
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
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" size="sm" variant="primary" disabled={busy}>
                    Save Bark channel
                  </Button>
                  <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={testBark}>
                    Send test critical ring
                  </Button>
                </div>
              </form>
            </Panel>

            <Panel className="p-5 flex flex-col gap-3">
              <div>
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  <MessageSquare className="h-4 w-4 text-[var(--ac)]" />
                  Slack (Block Kit buttons or Webhook)
                </h2>
                <p className="text-xs text-[var(--tx2)] mt-0.5">
                  Use Bot Token + Channel ID + Signing Secret for interactive Approve/Terminate
                  buttons, or paste an Incoming Webhook URL.
                </p>
              </div>
              <form onSubmit={addSlack} className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <Input
                  type="password"
                  placeholder="Bot Token (xoxb-...)"
                  value={slackBotToken}
                  onChange={(e) => setSlackBotToken(e.target.value)}
                />
                <Input
                  placeholder="Channel ID (C0123...)"
                  value={slackChannelId}
                  onChange={(e) => setSlackChannelId(e.target.value)}
                />
                <Input
                  type="password"
                  placeholder="Signing Secret (for button callbacks)"
                  value={slackSigningSecret}
                  onChange={(e) => setSlackSigningSecret(e.target.value)}
                />
                <Input
                  type="url"
                  placeholder="Or Incoming Webhook URL"
                  value={slackWebhookUrl}
                  onChange={(e) => setSlackWebhookUrl(e.target.value)}
                />
                <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2">
                  <Button type="submit" size="sm" variant="primary" disabled={busy}>
                    Save Slack channel
                  </Button>
                  {data?.tenant.slug ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void copyText(
                          `${apiBase.replace(/\/$/, '')}/v1/webhooks/slack/${data.tenant.slug}`,
                          'Slack Interactivity URL',
                        )
                      }
                    >
                      <Copy className="h-3 w-3" />
                      Copy callback URL
                    </Button>
                  ) : null}
                </div>
              </form>
            </Panel>

            <Panel className="p-5 flex flex-col gap-3">
              <div>
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  <MessageSquare className="h-4 w-4 text-[var(--ac)]" />
                  Discord rich embed alerts
                </h2>
                <p className="text-xs text-[var(--tx2)] mt-0.5">
                  Posts escalation cards with urgency, spend, and direct Cockpit deep-links to any
                  Discord channel.
                </p>
              </div>
              <form onSubmit={addDiscord} className="flex flex-col gap-2.5">
                <Input
                  required
                  type="url"
                  placeholder="https://discord.com/api/webhooks/..."
                  value={discordWebhookUrl}
                  onChange={(e) => setDiscordWebhookUrl(e.target.value)}
                />
                <div>
                  <Button type="submit" size="sm" variant="primary" disabled={busy}>
                    Save Discord webhook
                  </Button>
                </div>
              </form>
            </Panel>

            <Panel className="p-5 flex flex-col gap-3">
              <div>
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  <Mail className="h-4 w-4 text-[var(--ac)]" />
                  Resend email (specialist & invite links)
                </h2>
                <p className="text-xs text-[var(--tx2)] mt-0.5">
                  Delivers single-use Portal links, password resets, and operator invitations.
                </p>
              </div>
              <form onSubmit={addResend} className="flex flex-col gap-2.5">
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
                <div>
                  <Button type="submit" size="sm" variant="secondary" disabled={busy}>
                    Save Resend channel
                  </Button>
                </div>
              </form>
            </Panel>

            <Panel className="p-5 flex flex-col gap-3">
              <div>
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  <Webhook className="h-4 w-4 text-[var(--ac)]" />
                  Signed outbound alert webhook
                </h2>
                <p className="text-xs text-[var(--tx2)] mt-0.5">
                  Forward owner escalations to Slack, Discord, ntfy, or PagerDuty with HMAC signatures.
                </p>
              </div>
              <form onSubmit={addWebhookChannel} className="flex flex-col gap-2.5">
                <Input
                  required
                  type="url"
                  placeholder="Webhook URL"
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
                <div>
                  <Button type="submit" size="sm" variant="secondary" disabled={busy}>
                    Save alert webhook
                  </Button>
                </div>
              </form>
            </Panel>
          </div>

          <Panel className="p-5">
            <h3 className="text-xs font-semibold mb-3">Connected channels</h3>
            <div className="space-y-2">
              {(data?.channels.length ?? 0) === 0 ? (
                <span className="text-xs text-[var(--tx3)]">No alert channels connected yet.</span>
              ) : (
                data?.channels.map((ch) => (
                  <div
                    key={ch.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--ln)] bg-[var(--bg)] px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge tone="accent">{ch.kind}</Badge>
                      <span className="font-medium text-[var(--tx)] truncate">{ch.label}</span>
                      <span className="text-[11px] text-[var(--tx3)]">({ch.routingRole})</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => void testChannelById(ch.id, ch.label)}
                      >
                        <Activity className="h-3.5 w-3.5" />
                        Test
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Delete ${ch.label}`}
                        disabled={busy}
                        onClick={() =>
                          setPendingDelete({
                            path: `/v1/cockpit/channels/${ch.id}`,
                            title: `Remove channel "${ch.label}"?`,
                            description: 'Alerts will no longer be delivered to this channel.',
                            successText: `Removed channel ${ch.label}.`,
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </Panel>
        </div>
      ) : null}

      {/* TAB 4: SPECIALISTS & TEAM */}
      {!loading && tab === 'team' ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <Panel className="p-5 flex flex-col gap-4 self-start">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Users className="h-4 w-4 text-[var(--ac)]" />
                Tier 2 Specialist roster
              </h2>
              <p className="text-xs text-[var(--tx2)] mt-0.5">
                Skill-matched VAs and external pros dispatched with scoped single-use Portal links.
              </p>
            </div>

            <form onSubmit={addSpecialist} className="grid grid-cols-2 gap-2.5">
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
                <option value="external_pro">External pro (magic link only)</option>
                <option value="vetted_contractor">Vetted VA / contractor</option>
                <option value="core_ops">Core ops</option>
              </Select>
              <Input
                type="number"
                step="0.01"
                min="0"
                className="tabular-nums"
                placeholder="Max spend USD"
                value={specMaxSpendDollars}
                onChange={(e) => setSpecMaxSpendDollars(e.target.value)}
              />
              <Input
                placeholder="Telegram chat ID (optional)"
                value={specTg}
                onChange={(e) => setSpecTg(e.target.value)}
              />
              <Input
                placeholder="Skills (captcha, google_signin)"
                value={specSkills}
                onChange={(e) => setSpecSkills(e.target.value)}
              />
              <Button type="submit" size="sm" variant="primary" className="col-span-2" disabled={busy}>
                <Plus className="h-3.5 w-3.5" />
                Add specialist
              </Button>
            </form>

            <div className="space-y-2 pt-2 border-t border-[var(--ln)]">
              {(data?.specialists.length ?? 0) === 0 ? (
                <div className="text-xs text-[var(--tx3)]">No specialists in roster yet.</div>
              ) : (
                data?.specialists.map((s) => (
                  <div
                    key={s.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-[var(--ln)] bg-[var(--bg)] px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-[var(--tx)] truncate">
                        {s.displayName}{' '}
                        <span className="font-normal text-[var(--tx3)]">({s.email})</span>
                      </div>
                      <div className="text-[11px] text-[var(--tx3)] mt-0.5 tabular-nums">
                        Cap: {formatCentsUsd(s.maxSpendCents)}
                        {s.skills.length > 0 ? ` | Skills: ${s.skills.join(', ')}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Badge tone="neutral">{formatTrustTierLabel(s.trustTier)}</Badge>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Edit ${s.displayName}`}
                        disabled={busy}
                        onClick={() =>
                          setEditSpec({
                            id: s.id,
                            displayName: s.displayName,
                            email: s.email,
                            telegramChatId: s.telegramChatId ?? '',
                            trustTier: s.trustTier as
                              | 'external_pro'
                              | 'vetted_contractor'
                              | 'core_ops',
                            maxSpendDollars: centsToDollarsInput(s.maxSpendCents),
                            skills: s.skills.join(', '),
                            slaMinutes: String(s.slaMinutes ?? 30),
                          })
                        }
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Remove ${s.displayName}`}
                        disabled={busy}
                        onClick={() =>
                          setPendingDelete({
                            path: `/v1/cockpit/specialists/${s.id}`,
                            title: `Remove specialist "${s.displayName}"?`,
                            description: 'They will no longer receive new specialist dispatches.',
                            successText: `Removed specialist ${s.displayName}.`,
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </Panel>

          <Panel className="p-5 flex flex-col gap-4 self-start">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <UserCheck className="h-4 w-4 text-[var(--ac)]" />
                Cockpit operators (RBAC)
              </h2>
              <p className="text-xs text-[var(--tx2)] mt-0.5">
                Core ops can monitor queues, attach screens, and arm emergency stops. Only Owners
                can edit policies or disarm the Kill Switch.
              </p>
            </div>

            <form onSubmit={inviteMember} className="grid grid-cols-2 gap-2.5">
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
              <Select
                value={memberRole}
                onChange={(e) => setMemberRole(e.target.value as 'core_ops' | 'owner')}
                className="col-span-2"
              >
                <option value="core_ops">Core ops (monitor & arm stop)</option>
                <option value="owner">Owner (full policy authority)</option>
              </Select>
              <Button type="submit" size="sm" variant="primary" className="col-span-2" disabled={busy}>
                <Link2 className="h-3.5 w-3.5" />
                Generate magic invite link
              </Button>
            </form>

            {lastInvite ? (
              <div className="rounded-md border border-[var(--ac)] bg-[var(--bg)] p-3 text-xs flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[var(--tx)]">
                    Invite link for {lastInvite.email}
                  </span>
                  <Badge tone={lastInvite.emailed ? 'good' : 'neutral'}>
                    {lastInvite.emailed ? 'Emailed via Resend' : 'Share manually'}
                  </Badge>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] break-all text-[var(--tx2)]">
                    {lastInvite.url}
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void copyText(lastInvite.url, 'operator invite link')}
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="space-y-2 pt-2 border-t border-[var(--ln)]">
              {members.map((m) => (
                <div
                  key={m.userId}
                  className="flex items-center justify-between gap-2 rounded-md border border-[var(--ln)] bg-[var(--bg)] px-3 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[var(--tx)] truncate">{m.displayName}</div>
                    <div className="text-[11px] text-[var(--tx3)] truncate">{m.email}</div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Badge tone={m.role === 'owner' ? 'accent' : 'neutral'}>
                      {m.role === 'owner' ? 'Owner' : 'Core ops'}
                    </Badge>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove ${m.email}`}
                      disabled={busy}
                      onClick={() =>
                        setPendingDelete({
                          path: `/v1/cockpit/members/${m.userId}`,
                          title: `Remove operator "${m.displayName}"?`,
                          description: 'Their Cockpit access will be revoked immediately.',
                          successText: `Removed ${m.email}.`,
                        })
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </Panel>
        </div>
      ) : null}

      {/* TAB 5: SYSTEM DIAGNOSTICS */}
      {!loading && tab === 'diagnostics' ? (
        <Panel className="p-5 flex flex-col gap-4 max-w-3xl">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Activity className="h-4 w-4 text-[var(--ac)]" />
                Live system diagnostics
              </h2>
              <p className="text-xs text-[var(--tx2)] mt-0.5">
                Real-time verification of PostgreSQL, noVNC assets, Vault broker, HQ Supervisor, and
                isolation posture.
              </p>
            </div>
            <Button size="sm" variant="secondary" onClick={() => void loadDiagnostics()}>
              <RefreshCw className="h-3.5 w-3.5" />
              Re-run checks
            </Button>
          </div>

          <div className="divide-y divide-[var(--ln)] border border-[var(--ln)] rounded-md overflow-hidden">
            {diagnostics?.checks.map((ch) => (
              <div
                key={ch.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-[var(--bg)] text-xs"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  {ch.status === 'ok' ? (
                    <CheckCircle2 className="h-4 w-4 text-[var(--good)] shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle
                      className={`h-4 w-4 shrink-0 mt-0.5 ${
                        ch.status === 'error' ? 'text-[var(--bad)]' : 'text-[var(--warn)]'
                      }`}
                    />
                  )}
                  <div>
                    <div className="font-medium text-[var(--tx)]">{ch.label}</div>
                    <div className="text-[11px] text-[var(--tx2)] mt-0.5">{ch.detail}</div>
                  </div>
                </div>
                <Badge
                  tone={ch.status === 'ok' ? 'good' : ch.status === 'error' ? 'bad' : 'warn'}
                >
                  {ch.status === 'ok' ? 'Healthy' : ch.status === 'error' ? 'Error' : 'Action needed'}
                </Badge>
              </div>
            ))}
          </div>
        </Panel>
      ) : null}

      {/* Edit API Key & Quotas Modal */}
      <Modal
        open={Boolean(editKey)}
        onClose={() => setEditKey(null)}
        title="Edit agent API key & quotas"
        subtitle="Leave quota fields empty for workspace-default limits."
        maxWidth="max-w-md"
      >
        {editKey ? (
          <form onSubmit={saveEditApiKey} className="flex flex-col gap-3">
            <Field label="Agent label">
              <Input
                required
                value={editKey.label}
                onChange={(e) => setEditKey({ ...editKey, label: e.target.value })}
              />
            </Field>
            <div className="grid grid-cols-2 gap-2.5">
              <Field label="Max spend / req (USD)">
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  className="tabular-nums"
                  placeholder="Unlimited"
                  value={editKey.maxSpendDollars}
                  onChange={(e) => setEditKey({ ...editKey, maxSpendDollars: e.target.value })}
                />
              </Field>
              <Field label="Max requests / hour">
                <Input
                  type="number"
                  step="1"
                  min="1"
                  className="tabular-nums"
                  placeholder="Unlimited"
                  value={editKey.maxRequestsPerHour}
                  onChange={(e) => setEditKey({ ...editKey, maxRequestsPerHour: e.target.value })}
                />
              </Field>
            </div>
            <Field label="Callback webhook URL (optional)">
              <Input
                type="url"
                placeholder="https://worker.example.com/callbacks"
                value={editKey.webhookUrl}
                onChange={(e) => setEditKey({ ...editKey, webhookUrl: e.target.value })}
              />
            </Field>
            <Field label="Rotate webhook HMAC secret (optional)">
              <Input
                type="password"
                minLength={16}
                placeholder="Leave blank to keep existing"
                value={editKey.webhookSecret}
                onChange={(e) => setEditKey({ ...editKey, webhookSecret: e.target.value })}
              />
            </Field>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setEditKey(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={busy}>
                Save key settings
              </Button>
            </div>
          </form>
        ) : null}
      </Modal>

      {/* Edit Specialist Modal */}
      <Modal
        open={Boolean(editSpec)}
        onClose={() => setEditSpec(null)}
        title="Edit specialist profile"
        maxWidth="max-w-md"
      >
        {editSpec ? (
          <form onSubmit={saveEditSpecialist} className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-2.5">
              <Field label="Display name">
                <Input
                  required
                  value={editSpec.displayName}
                  onChange={(e) => setEditSpec({ ...editSpec, displayName: e.target.value })}
                />
              </Field>
              <Field label="Email">
                <Input
                  required
                  type="email"
                  value={editSpec.email}
                  onChange={(e) => setEditSpec({ ...editSpec, email: e.target.value })}
                />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <Field label="Trust tier">
                <Select
                  value={editSpec.trustTier}
                  onChange={(e) =>
                    setEditSpec({
                      ...editSpec,
                      trustTier: e.target.value as
                        | 'external_pro'
                        | 'vetted_contractor'
                        | 'core_ops',
                    })
                  }
                >
                  <option value="external_pro">External pro</option>
                  <option value="vetted_contractor">Vetted VA / contractor</option>
                  <option value="core_ops">Core ops</option>
                </Select>
              </Field>
              <Field label="Max spend (USD)">
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  className="tabular-nums"
                  value={editSpec.maxSpendDollars}
                  onChange={(e) => setEditSpec({ ...editSpec, maxSpendDollars: e.target.value })}
                />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <Field label="Telegram chat ID">
                <Input
                  value={editSpec.telegramChatId}
                  onChange={(e) => setEditSpec({ ...editSpec, telegramChatId: e.target.value })}
                />
              </Field>
              <Field label="SLA (minutes)">
                <Input
                  type="number"
                  min="5"
                  max="1440"
                  className="tabular-nums"
                  value={editSpec.slaMinutes}
                  onChange={(e) => setEditSpec({ ...editSpec, slaMinutes: e.target.value })}
                />
              </Field>
            </div>
            <Field label="Skills (comma separated)">
              <Input
                value={editSpec.skills}
                onChange={(e) => setEditSpec({ ...editSpec, skills: e.target.value })}
              />
            </Field>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setEditSpec(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={busy}>
                Save specialist
              </Button>
            </div>
          </form>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        onConfirm={() => void executePendingDelete()}
        title={pendingDelete?.title ?? 'Confirm removal'}
        description={pendingDelete?.description ?? 'This action cannot be undone.'}
        confirmLabel="Remove"
        danger
        busy={busy}
      />
    </CockpitShell>
  );
}
