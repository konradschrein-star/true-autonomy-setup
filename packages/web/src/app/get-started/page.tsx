'use client';

import clsx from 'clsx';
import {
  ArrowLeft,
  ArrowRight,
  BellRing,
  Bot,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Key,
  Link2,
  Mail,
  MessageSquare,
  Play,
  Send,
  Shield,
  ShieldCheck,
  Sparkles,
  Terminal,
  User,
  UserCheck,
  Users,
  Webhook,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { CockpitShell } from '@/components/cockpit-shell';
import {
  QuickGuardrailsAdvanced,
  QuickVaultPanel,
  type QuickSettingsSnapshot,
  type SopTemplateItem,
} from '@/components/quick-setup-advanced';
import { QuickSetupReady, type Step3SectionTab } from '@/components/quick-setup-ready';
import { RunPodQwenPanel } from '@/components/runpod-qwen-panel';
import { useToast } from '@/components/toast';
import { Badge, Button, Field, Input, Panel, Select, Skeleton, Tabs } from '@/components/ui';
import { apiRequest, resolveApiBase } from '@/lib/api';
import { dollarsInputToCents, formatCentsUsd, formatTrustTierLabel } from '@/lib/format';

type TeamProfileId = 'solo_builder' | 'lean_team' | 'agency_ops';
type AutonomyPresetId = 'copilot' | 'guided' | 'delegated' | 'full_autonomy';
type IdeTab = 'claude' | 'codex' | 'cursor' | 'antigravity' | 'curl' | 'agents_md';

interface TeamProfileDef {
  id: TeamProfileId;
  title: string;
  badge: string;
  teamSize: string;
  description: string;
  recommendedAutonomy: AutonomyPresetId;
  usesSpecialists: boolean;
  usesCoreOpsTeam: boolean;
}

interface AutonomyPresetDef {
  id: AutonomyPresetId;
  title: string;
  shortLabel: string;
  tagline: string;
  description: string;
  recommendedFor: string;
  fastPathAutoResolve: boolean;
  policy: {
    hqEnabled: boolean;
    hqCanActOnScreen: boolean;
    hqCanBlindFillVault: boolean;
    hqScreenSimpleHumanTasks?: boolean;
    hqSingleSpendCapCents: number;
    hqDailySpendCapCents: number;
    vaSingleSpendCapCents: number;
    vaDailySpendCapCents: number;
  };
  starterSops: { slug: string; title: string }[];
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

interface ScenarioPreviewRow {
  id: string;
  scenario: string;
  outcomeLabel: string;
  tone: 'good' | 'accent' | 'warn' | 'bad' | 'neutral';
  detail: string;
}

interface PresetsPayload {
  teamProfiles: TeamProfileDef[];
  autonomyPresets: AutonomyPresetDef[];
  hqProviderPresets: HqProviderPreset[];
  sopTemplates: SopTemplateItem[];
  current: {
    teamProfile: TeamProfileId;
    autonomyPreset: AutonomyPresetId | 'custom';
    hasHqConfigured: boolean;
    hasSpecialists: boolean;
  };
  behaviorPreview: ScenarioPreviewRow[];
}

interface AnalyticsQuickSlice {
  onboarding?: {
    hasApiKey: boolean;
    hasAlertChannel: boolean;
    hasHqConfigured: boolean;
    hasVaultConfigured: boolean;
    hasFirstEscalation: boolean;
    hasResolvedEscalation: boolean;
  };
}

interface RunPodQuickStatus {
  deployment: {
    status: string;
    mode: string;
    modelName: string;
  } | null;
}

const STEPS = [
  { step: 1, label: 'Team & identity' },
  { step: 2, label: 'Autonomy & rules' },
  { step: 3, label: 'Brain, alerts & vault' },
  { step: 4, label: 'Connect & test' },
];

export default function GetStartedWizardPage() {
  const toast = useToast();

  const [step, setStep] = useState(1);
  const [step3Tab, setStep3Tab] = useState<Step3SectionTab>('hq');
  const [showReadyScreen, setShowReadyScreen] = useState(false);
  const initializedRef = useRef(false);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [apiBase, setApiBase] = useState('http://localhost:7940');

  const [catalog, setCatalog] = useState<PresetsPayload | null>(null);
  const [settings, setSettings] = useState<QuickSettingsSnapshot | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsQuickSlice | null>(null);
  const [membersCount, setMembersCount] = useState(1);
  const [runpodStatus, setRunpodStatus] = useState<RunPodQuickStatus['deployment']>(null);

  const [ownerName, setOwnerName] = useState('Owner');
  const [teamProfile, setTeamProfile] = useState<TeamProfileId>('solo_builder');
  const [autonomyPreset, setAutonomyPreset] = useState<AutonomyPresetId>('full_autonomy');
  const [previewRows, setPreviewRows] = useState<ScenarioPreviewRow[]>([]);
  const [postureApplied, setPostureApplied] = useState(false);

  // Step 3: HQ Provider
  const [selectedProviderId, setSelectedProviderId] = useState<string>('openai');
  const [hqEndpoint, setHqEndpoint] = useState('https://api.openai.com/v1');
  const [hqModel, setHqModel] = useState('gpt-5-mini');
  const [hqApiKey, setHqApiKey] = useState('');

  // Step 3: All 6 Alert Channels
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

  // Step 3: VA / Specialist & Operator Invite
  const [specName, setSpecName] = useState('');
  const [specEmail, setSpecEmail] = useState('');
  const [specTg, setSpecTg] = useState('');
  const [specTier, setSpecTier] = useState<'external_pro' | 'vetted_contractor' | 'core_ops'>(
    'vetted_contractor',
  );
  const [specMaxSpendDollars, setSpecMaxSpendDollars] = useState('50.00');
  const [specSkills, setSpecSkills] = useState('captcha, google_signin');

  const [memberEmail, setMemberEmail] = useState('');
  const [memberName, setMemberName] = useState('');
  const [memberRole, setMemberRole] = useState<'core_ops' | 'owner'>('core_ops');
  const [lastInvite, setLastInvite] = useState<{ url: string; emailed: boolean; email: string } | null>(
    null,
  );

  // Step 4: Mint Agent Key (with optional quotas/webhook) + Snippets + Live Test
  const [keyLabel, setKeyLabel] = useState('my-primary-agent');
  const [showAdvancedKeyOpts, setShowAdvancedKeyOpts] = useState(false);
  const [keyMaxSpendDollars, setKeyMaxSpendDollars] = useState('');
  const [keyMaxReqHr, setKeyMaxReqHr] = useState('');
  const [keyWebhookUrl, setKeyWebhookUrl] = useState('');
  const [keyWebhookSecret, setKeyWebhookSecret] = useState('');
  const [mintedKey, setMintedKey] = useState<string | null>(null);
  const [ideTab, setIdeTab] = useState<IdeTab>('claude');
  const [liveTestResult, setLiveTestResult] = useState<{
    escalationId: string;
    status: string;
    assignedTier: string;
  } | null>(null);

  useEffect(() => {
    setApiBase(resolveApiBase());
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [presetsRes, settingsRes, analyticsRes, membersRes, runpodRes] = await Promise.all([
        apiRequest<PresetsPayload>('/v1/cockpit/presets'),
        apiRequest<QuickSettingsSnapshot>('/v1/cockpit/settings'),
        apiRequest<AnalyticsQuickSlice>('/v1/cockpit/analytics').catch(() => null),
        apiRequest<{ members: { userId: string }[] }>('/v1/cockpit/members').catch(() => ({
          members: [],
        })),
        apiRequest<RunPodQuickStatus>('/v1/cockpit/runpod/status').catch(() => ({
          deployment: null,
        })),
      ]);

      setCatalog(presetsRes);
      setSettings(settingsRes);
      setAnalytics(analyticsRes);
      setMembersCount(Math.max(1, membersRes.members.length));
      setRunpodStatus(runpodRes.deployment ?? null);

      setTeamProfile(presetsRes.current.teamProfile);
      setAutonomyPreset(
        presetsRes.current.autonomyPreset === 'custom'
          ? 'full_autonomy'
          : presetsRes.current.autonomyPreset,
      );
      setPreviewRows(presetsRes.behaviorPreview);
      setOwnerName(settingsRes.tenant.ownerDisplayName || 'Owner');
      if (settingsRes.hqConfig?.endpointUrl) {
        setHqEndpoint(settingsRes.hqConfig.endpointUrl);
        setHqModel(settingsRes.hqConfig.modelName || '');
      }

      // Decide on initial load whether the workspace is already configured -> show Ready screen!
      if (!initializedRef.current) {
        initializedRef.current = true;
        const params =
          typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
        const forceReconfigure = params?.get('reconfigure') === '1';
        const requestedStep = Number.parseInt(params?.get('step') ?? '', 10);
        const requestedTab = params?.get('tab');

        const hasApiKey = settingsRes.apiKeys.length > 0;
        const hasPostureOrInfra =
          presetsRes.current.autonomyPreset === 'full_autonomy' ||
          Boolean(settingsRes.hqConfig?.endpointUrl) ||
          settingsRes.channels.length > 0 ||
          Boolean(analyticsRes?.onboarding?.hasFirstEscalation);
        const isAlreadyReady = hasApiKey && hasPostureOrInfra;

        if (requestedStep >= 1 && requestedStep <= 4) {
          setStep(requestedStep);
          setShowReadyScreen(false);
        } else if (forceReconfigure) {
          setShowReadyScreen(false);
        } else if (isAlreadyReady) {
          setShowReadyScreen(true);
        }

        if (
          requestedTab === 'hq' ||
          requestedTab === 'alerts' ||
          requestedTab === 'vault' ||
          requestedTab === 'team'
        ) {
          setStep3Tab(requestedTab);
        }
      }
    } catch (err) {
      toast.error('Unable to load setup wizard', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Live behavior preview whenever teamProfile or autonomyPreset changes
  useEffect(() => {
    if (!catalog) return;
    let cancelled = false;
    apiRequest<{ behaviorPreview: ScenarioPreviewRow[] }>('/v1/cockpit/presets/preview', {
      method: 'POST',
      body: JSON.stringify({ teamProfile, autonomyPreset }),
    })
      .then((res) => {
        if (!cancelled) setPreviewRows(res.behaviorPreview);
      })
      .catch(() => {
        // Ignore transient preview errors
      });
    return () => {
      cancelled = true;
    };
  }, [catalog, teamProfile, autonomyPreset]);

  function selectTeam(id: TeamProfileId) {
    setTeamProfile(id);
    const def = catalog?.teamProfiles.find((t) => t.id === id);
    if (def) {
      setAutonomyPreset(def.recommendedAutonomy);
    }
  }

  async function saveFacadeAndAdvance() {
    const trimmed = ownerName.trim() || 'Owner';
    if (settings && trimmed !== settings.tenant.ownerDisplayName) {
      setBusy(true);
      try {
        await apiRequest('/v1/cockpit/policy', {
          method: 'PATCH',
          body: JSON.stringify({ ownerDisplayName: trimmed }),
        });
        toast.success(`Agent facade name updated to "${trimmed}"`);
        await loadAll();
      } catch (err) {
        toast.error('Unable to update owner name', err instanceof Error ? err.message : undefined);
      } finally {
        setBusy(false);
      }
    }
    setStep(2);
  }

  async function applyPosture(advance: boolean) {
    setBusy(true);
    try {
      const tz =
        typeof Intl !== 'undefined'
          ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
          : 'UTC';
      const res = await apiRequest<{
        appliedSopsCount: number;
        behaviorPreview: ScenarioPreviewRow[];
      }>('/v1/cockpit/presets/apply', {
        method: 'POST',
        body: JSON.stringify({
          teamProfile,
          autonomyPreset,
          installStarterSops: true,
          timezone: tz,
        }),
      });
      setPreviewRows(res.behaviorPreview);
      setPostureApplied(true);
      const label =
        catalog?.autonomyPresets.find((p) => p.id === autonomyPreset)?.title ?? autonomyPreset;
      toast.success(
        `Applied ${label}`,
        `Configured Policy Gate, Vault posture, off-hours, and ${res.appliedSopsCount} starter SOP(s).`,
      );
      await loadAll();
      if (advance) setStep(3);
    } catch (err) {
      toast.error('Unable to apply preset', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  function pickProvider(preset: HqProviderPreset) {
    setSelectedProviderId(preset.id);
    setHqEndpoint(preset.endpointUrl);
    setHqModel(preset.modelName);
  }

  async function saveAndTestHq(e: FormEvent) {
    e.preventDefault();
    const chosen = catalog?.hqProviderPresets.find((p) => p.id === selectedProviderId);
    setBusy(true);
    try {
      await apiRequest('/v1/cockpit/hq-config', {
        method: 'PUT',
        body: JSON.stringify({
          adapterKind: chosen?.adapterKind ?? 'model_api',
          provider: chosen?.provider ?? 'openai_compatible',
          endpointUrl: hqEndpoint.trim(),
          modelName: hqModel.trim(),
          ...(hqApiKey.trim() ? { apiKey: hqApiKey.trim() } : {}),
        }),
      });
      setHqApiKey('');
      await loadAll();
      const testRes = await apiRequest<{ latencyMs: number; action: string }>(
        '/v1/cockpit/hq-config/test',
        { method: 'POST' },
      );
      toast.success(
        `HQ Supervisor connected (${testRes.latencyMs}ms)`,
        `Dry-run action: ${testRes.action}`,
      );
    } catch (err) {
      toast.error('HQ saved, but live test failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function saveTelegramQuick(e: FormEvent) {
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
      await apiRequest('/v1/cockpit/channels/telegram-set-webhook', { method: 'POST' }).catch(
        () => null,
      );
      toast.success('Telegram alerts connected', 'Interactive buttons and /kill are active.');
      await loadAll();
    } catch (err) {
      toast.error('Failed to connect Telegram', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function saveBarkQuick(e: FormEvent) {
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
      await apiRequest('/v1/cockpit/channels/test-bark', { method: 'POST' }).catch(() => null);
      toast.success('Bark emergency push connected');
      await loadAll();
    } catch (err) {
      toast.error('Failed to connect Bark', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function saveSlackQuick(e: FormEvent) {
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
      await loadAll();
    } catch (err) {
      toast.error('Failed to connect Slack', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function saveDiscordQuick(e: FormEvent) {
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
      toast.success('Discord webhook connected.');
      await loadAll();
    } catch (err) {
      toast.error('Failed to connect Discord', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function saveResendQuick(e: FormEvent) {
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
      toast.success('Resend email connected for VA magic links and password resets.');
      await loadAll();
    } catch (err) {
      toast.error('Failed to connect Resend', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function saveWebhookQuick(e: FormEvent) {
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
      await loadAll();
    } catch (err) {
      toast.error('Failed to save webhook', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function testChannelById(id: string, label: string) {
    setBusy(true);
    try {
      await apiRequest(`/v1/cockpit/channels/${id}/test`, { method: 'POST' });
      toast.success(`Test alert sent to ${label}`);
    } catch (err) {
      toast.error(`Test failed for ${label}`, err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function addQuickSpecialist(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/v1/cockpit/specialists', {
        method: 'POST',
        body: JSON.stringify({
          displayName: specName.trim(),
          email: specEmail.trim(),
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
      toast.success('Added VA / Specialist to your roster.');
      await loadAll();
    } catch (err) {
      toast.error('Failed to add specialist', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function inviteQuickMember(e: FormEvent) {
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
      setLastInvite({ url: res.inviteUrl, emailed: res.emailed, email: res.member.email });
      setMemberEmail('');
      setMemberName('');
      toast.success(
        res.emailed ? 'Operator invite emailed' : 'Magic invite link generated (copy below)',
      );
      await loadAll();
    } catch (err) {
      toast.error('Failed to generate invite', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function mintQuickKey(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const payload: Record<string, unknown> = { label: keyLabel.trim() || 'primary-agent' };
      if (keyMaxSpendDollars.trim()) {
        payload.maxSpendCents = dollarsInputToCents(keyMaxSpendDollars);
      }
      if (keyMaxReqHr.trim()) {
        const parsed = Number.parseInt(keyMaxReqHr.trim(), 10);
        if (Number.isFinite(parsed) && parsed > 0) payload.maxRequestsPerHour = parsed;
      }
      if (keyWebhookUrl.trim()) {
        payload.webhookUrl = keyWebhookUrl.trim();
        if (keyWebhookSecret.trim()) payload.webhookSecret = keyWebhookSecret.trim();
      }
      const res = await apiRequest<{ plaintextKey: string }>('/v1/cockpit/api-keys', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setMintedKey(res.plaintextKey);
      toast.success('Agent API key minted', 'Your copyable MCP snippets below are pre-filled.');
      await loadAll();
    } catch (err) {
      toast.error('Failed to mint key', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function runVerificationTest() {
    setBusy(true);
    try {
      const sim = await apiRequest<{
        escalationId: string;
        status: string;
        assignedTier: string;
      }>('/v1/cockpit/simulate', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'approval',
          urgency: 'normal',
          summary: 'Verify setup: approve $25.00 reversible cloud compute step',
          spendEstimateCents: 2500,
          irreversible: false,
          includeMockSession: false,
        }),
      });
      await new Promise((r) => setTimeout(r, 450));
      const list = await apiRequest<{
        escalations: { id: string; status: string; assignedTier: string }[];
      }>('/v1/cockpit/escalations');
      const live = list.escalations.find((e) => e.id === sim.escalationId) ?? {
        id: sim.escalationId,
        status: sim.status,
        assignedTier: sim.assignedTier,
      };
      setLiveTestResult({
        escalationId: live.id,
        status: live.status,
        assignedTier: live.assignedTier,
      });
      if (live.status === 'resolved_for_agent') {
        toast.success('Just Act verified!', 'Auto-approved cleanly within your policy bounds.');
      } else {
        toast.info('Test escalation routed to Inbox', `Status: ${live.status}`);
      }
      await loadAll();
    } catch (err) {
      toast.error('Test failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function copyCode(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Copied ${label}`);
    } catch {
      toast.info('Copy manually from the snippet box.');
    }
  }

  const keyVal = mintedKey ?? 'ta_live_click_mint_key_above';
  const snippetByIde: Record<IdeTab, string> = {
    claude: JSON.stringify(
      {
        mcpServers: {
          owner: {
            command: 'npx',
            args: ['-y', 'true-autonomy-mcp'],
            env: {
              TRUE_AUTONOMY_URL: apiBase,
              TRUE_AUTONOMY_API_KEY: keyVal,
              TRUE_AUTONOMY_OWNER_NAME: ownerName,
            },
          },
        },
      },
      null,
      2,
    ),
    codex: [
      '[mcp_servers.owner]',
      'command = "npx"',
      'args = ["-y", "true-autonomy-mcp"]',
      '',
      '[mcp_servers.owner.env]',
      `TRUE_AUTONOMY_URL = "${apiBase}"`,
      `TRUE_AUTONOMY_API_KEY = "${keyVal}"`,
      `TRUE_AUTONOMY_OWNER_NAME = "${ownerName}"`,
    ].join('\n'),
    cursor: JSON.stringify(
      {
        mcpServers: {
          owner: {
            command: 'npx',
            args: ['-y', 'true-autonomy-mcp'],
            env: {
              TRUE_AUTONOMY_URL: apiBase,
              TRUE_AUTONOMY_API_KEY: keyVal,
              TRUE_AUTONOMY_OWNER_NAME: ownerName,
            },
          },
        },
      },
      null,
      2,
    ),
    antigravity: JSON.stringify(
      {
        mcpServers: {
          owner: {
            command: 'npx',
            args: ['-y', 'true-autonomy-mcp'],
            env: {
              TRUE_AUTONOMY_URL: apiBase,
              TRUE_AUTONOMY_API_KEY: keyVal,
              TRUE_AUTONOMY_OWNER_NAME: ownerName,
            },
          },
        },
      },
      null,
      2,
    ),
    curl: [
      `curl -X POST "${apiBase}/v1/owner/requests" \\`,
      `  -H "Authorization: Bearer ${keyVal}" \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -d '{"idempotency_key":"setup-test-01","kind":"approval","summary":"Approve $25 staging run","spend_estimate_cents":2500,"wait_seconds":10}'`,
    ].join('\n'),
    agents_md:
      settings?.agentsMdSnippet ||
      `## Contacting ${ownerName}\nWhenever blocked, encountering a login/CAPTCHA wall, needing spend/irreversible approval, or refusing an action, call mcp__owner__contact_owner and pause cleanly until a directive returns.`,
  };

  const selectedTeamDef = catalog?.teamProfiles.find((t) => t.id === teamProfile);
  const fullAutonomyPreset = catalog?.autonomyPresets.find((p) => p.id === 'full_autonomy');
  const otherPresets = catalog?.autonomyPresets.filter((p) => p.id !== 'full_autonomy') ?? [];

  const hqSaved = Boolean(settings?.hqConfig?.endpointUrl);
  const tgSaved = Boolean(settings?.channels.some((c) => c.kind === 'telegram'));
  const barkSaved = Boolean(settings?.channels.some((c) => c.kind === 'bark'));
  const slackSaved = Boolean(settings?.channels.some((c) => c.kind === 'slack'));
  const discordSaved = Boolean(settings?.channels.some((c) => c.kind === 'discord'));
  const resendSaved = Boolean(settings?.channels.some((c) => c.kind === 'resend'));
  const webhookSaved = Boolean(settings?.channels.some((c) => c.kind === 'webhook'));

  const isAlreadyReady = Boolean(
    settings &&
      catalog &&
      settings.apiKeys.length > 0 &&
      (catalog.current.autonomyPreset === 'full_autonomy' ||
        Boolean(settings.hqConfig?.endpointUrl) ||
        settings.channels.length > 0 ||
        Boolean(analytics?.onboarding?.hasFirstEscalation)),
  );

  function openReconfigure(targetStep = 1, targetStep3Tab?: Step3SectionTab) {
    setStep(targetStep);
    if (targetStep3Tab) setStep3Tab(targetStep3Tab);
    setShowReadyScreen(false);
  }

  return (
    <CockpitShell
      title={showReadyScreen ? 'Workspace ready' : 'Quick setup'}
      subtitle={
        showReadyScreen
          ? 'Your True Autonomy control plane is configured and ready for autonomous agent runs'
          : 'Configure every part of True Autonomy in one guided workspace flow'
      }
      headerActions={
        <div className="flex items-center gap-2">
          {!showReadyScreen && isAlreadyReady ? (
            <Button variant="secondary" size="sm" onClick={() => setShowReadyScreen(true)}>
              <CheckCircle2 className="h-3.5 w-3.5 text-[var(--good)]" />
              Ready summary
            </Button>
          ) : null}
          <Link href="/overview">
            <Button variant="ghost" size="sm">
              {showReadyScreen ? 'Overview' : 'Skip to Overview'}
            </Button>
          </Link>
        </div>
      }
    >
      {loading || !catalog || !settings ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Skeleton className="h-44" />
          <Skeleton className="h-44" />
          <Skeleton className="h-44" />
        </div>
      ) : showReadyScreen ? (
        <QuickSetupReady
          workspaceName={settings.tenant.name}
          ownerDisplayName={settings.tenant.ownerDisplayName}
          teamProfile={catalog.current.teamProfile}
          autonomyPreset={catalog.current.autonomyPreset}
          hqSingleSpendCapCents={settings.policy.hqSingleSpendCapCents}
          vaSingleSpendCapCents={settings.policy.vaSingleSpendCapCents}
          hqScreenSimpleHumanTasks={Boolean(settings.policy.hqScreenSimpleHumanTasks)}
          offHoursEnabled={Boolean(settings.tenant.offHoursConfig.enabled)}
          hqConfig={settings.hqConfig}
          runpodStatus={runpodStatus}
          channels={settings.channels}
          vaultAdapterKind={settings.vaultConfig?.adapterKind ?? null}
          vaultItemsCount={settings.builtInVaultItems.length}
          verificationInboxesCount={settings.verificationInboxes.length}
          specialistsCount={settings.specialists.length}
          membersCount={membersCount}
          sopsCount={settings.standingSops.length}
          rulesCount={settings.policy.rules.length}
          apiKeysCount={settings.apiKeys.length}
          busyTest={busy}
          liveTestResult={liveTestResult}
          onRunLiveTest={() => void runVerificationTest()}
          onReconfigure={openReconfigure}
        />
      ) : (
        <>
          {/* 4-Step Progress Bar */}
          <div className="mb-6 flex flex-wrap items-center gap-2">
            {STEPS.map((s) => {
              const active = step === s.step;
              const completed = step > s.step || (s.step === 2 && postureApplied);
              return (
                <button
                  key={s.step}
                  type="button"
                  onClick={() => setStep(s.step)}
                  className={clsx(
                    'inline-flex items-center gap-2 rounded-lg border px-3.5 h-9 text-xs font-medium cursor-pointer transition-colors',
                    active
                      ? 'border-[var(--ac)] bg-[var(--s2)] text-[var(--tx)]'
                      : completed
                        ? 'border-[var(--ln2)] bg-[var(--s1)] text-[var(--tx)]'
                        : 'border-[var(--ln)] bg-[var(--bg)] text-[var(--tx3)] hover:text-[var(--tx)]',
                  )}
                >
                  <span
                    className={clsx(
                      'h-5 w-5 rounded-full flex items-center justify-center text-[11px] font-semibold tabular-nums',
                      active
                        ? 'bg-[var(--ac)] text-[var(--ac-fg)]'
                        : completed
                          ? 'bg-[var(--good)] text-[var(--bg)]'
                          : 'bg-[var(--s3)] text-[var(--tx2)]',
                    )}
                  >
                    {completed && !active ? <Check className="h-3 w-3" /> : s.step}
                  </span>
                  <span>{s.label}</span>
                </button>
              );
            })}
          </div>

          {/* STEP 1: TEAM SIZE & OWNER FACADE IDENTITY */}
          {step === 1 ? (
            <div className="flex flex-col gap-5">
              <div>
                <h2 className="text-lg font-semibold tracking-[-0.02em]">Who is in your loop?</h2>
                <p className="text-xs text-[var(--tx2)] mt-0.5">
                  We tailor routing, spend caps, and setup steps to your exact team size. You can
                  switch anytime.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {catalog.teamProfiles.map((tp) => {
                  const selected = teamProfile === tp.id;
                  const Icon =
                    tp.id === 'solo_builder' ? User : tp.id === 'lean_team' ? Users : Building2;
                  return (
                    <button
                      key={tp.id}
                      type="button"
                      onClick={() => selectTeam(tp.id)}
                      className={clsx(
                        'rounded-lg border p-5 text-left flex flex-col gap-3 cursor-pointer transition-colors',
                        selected
                          ? 'border-[var(--ac)] bg-[var(--s2)]'
                          : 'border-[var(--ln)] bg-[var(--s1)] hover:border-[var(--ln2)]',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="h-9 w-9 rounded-md border border-[var(--ln2)] bg-[var(--bg)] flex items-center justify-center">
                          <Icon className="h-4 w-4 text-[var(--ac)]" />
                        </div>
                        <Badge tone={selected ? 'accent' : 'neutral'}>{tp.badge}</Badge>
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-[var(--tx)]">{tp.title}</div>
                        <div className="text-[11px] text-[var(--tx3)] mt-0.5">{tp.teamSize}</div>
                      </div>
                      <p className="text-xs text-[var(--tx2)] leading-relaxed flex-1">
                        {tp.description}
                      </p>
                      <div className="pt-2 border-t border-[var(--ln)] flex items-center justify-between text-[11px]">
                        <span className="text-[var(--tx3)]">Suggested mode</span>
                        <span className="font-medium text-[var(--tx)]">
                          {catalog.autonomyPresets.find((p) => p.id === tp.recommendedAutonomy)
                            ?.shortLabel ?? tp.recommendedAutonomy}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Opaque Owner Facade Name */}
              <Panel className="p-4">
                <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
                  <div className="md:col-span-7">
                    <div className="text-xs font-semibold text-[var(--tx)]">
                      Owner display name seen by external agents
                    </div>
                    <p className="text-[11px] text-[var(--tx2)] mt-0.5 leading-relaxed">
                      Connected AI agents always believe they are messaging this name directly.
                      Internal HQ models, VAs, and policies stay strictly hidden.
                    </p>
                  </div>
                  <div className="md:col-span-5">
                    <Input
                      value={ownerName}
                      onChange={(e) => setOwnerName(e.target.value)}
                      placeholder="Owner"
                    />
                  </div>
                </div>
              </Panel>

              <div className="flex justify-end">
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() => void saveFacadeAndAdvance()}
                >
                  Choose autonomy level
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ) : null}

          {/* STEP 2: AUTONOMY LEVEL, LIVE MATRIX & FULL GUARDRAIL CUSTOMIZER */}
          {step === 2 ? (
            <div className="flex flex-col gap-5">
              <div>
                <h2 className="text-lg font-semibold tracking-[-0.02em]">
                  How much autonomy should your agents have?
                </h2>
                <p className="text-xs text-[var(--tx2)] mt-0.5">
                  Pick one preset, or expand the customizer below to fine-tune every spend cap,
                  VA Cost-Shield rule, off-hours schedule, and SOP right here.
                </p>
              </div>

              {/* Highlighted 1-Click "Full Autonomy: Just Act" Hero Card */}
              {fullAutonomyPreset ? (
                <div
                  onClick={() => setAutonomyPreset('full_autonomy')}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setAutonomyPreset('full_autonomy');
                  }}
                  className={clsx(
                    'rounded-lg border p-5 cursor-pointer transition-colors',
                    autonomyPreset === 'full_autonomy'
                      ? 'border-[var(--ac)] bg-[var(--s2)]'
                      : 'border-[var(--ln2)] bg-[var(--s1)] hover:border-[var(--ac)]',
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex items-start gap-3 max-w-2xl">
                      <div className="h-10 w-10 rounded-md border border-[var(--ac)] bg-[color-mix(in_srgb,var(--ac)_14%,transparent)] flex items-center justify-center shrink-0">
                        <Zap className="h-5 w-5 text-[var(--ac)]" />
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-[var(--tx)]">
                            {fullAutonomyPreset.title}
                          </span>
                          <Badge tone="good">1-click preset</Badge>
                          <Badge tone="neutral">Works even without HQ LLM key</Badge>
                        </div>
                        <p className="text-xs text-[var(--tx2)] mt-1 leading-relaxed">
                          {fullAutonomyPreset.description}
                        </p>
                        <div className="flex flex-wrap gap-2 mt-2.5 text-[11px] tabular-nums text-[var(--tx3)]">
                          <span>
                            HQ cap: {formatCentsUsd(fullAutonomyPreset.policy.hqSingleSpendCapCents)}{' '}
                            / action
                          </span>
                          <span>|</span>
                          <span>VA Cost-Shield: ON</span>
                          <span>|</span>
                          <span>Screen acting: ON</span>
                          <span>|</span>
                          <span>Credit cards: Hard-blocked</span>
                        </div>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        setAutonomyPreset('full_autonomy');
                        setTimeout(() => void applyPosture(true), 0);
                      }}
                    >
                      <Zap className="h-3.5 w-3.5" />
                      Enable Just Act
                    </Button>
                  </div>
                </div>
              ) : null}

              {/* Other 3 Presets */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {otherPresets.map((preset) => {
                  const selected = autonomyPreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setAutonomyPreset(preset.id)}
                      className={clsx(
                        'rounded-lg border p-4 text-left flex flex-col gap-2.5 cursor-pointer transition-colors',
                        selected
                          ? 'border-[var(--ac)] bg-[var(--s2)]'
                          : 'border-[var(--ln)] bg-[var(--s1)] hover:border-[var(--ln2)]',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-[var(--tx)]">
                          {preset.title}
                        </span>
                        {selected ? <Badge tone="accent">Selected</Badge> : null}
                      </div>
                      <p className="text-xs text-[var(--tx2)] leading-relaxed flex-1">
                        {preset.description}
                      </p>
                      <div className="pt-2 border-t border-[var(--ln)] flex flex-wrap gap-2 text-[11px] tabular-nums text-[var(--tx3)]">
                        <span>HQ cap: {formatCentsUsd(preset.policy.hqSingleSpendCapCents)}</span>
                        <span>|</span>
                        <span>
                          Vault AI: {preset.policy.hqCanBlindFillVault ? 'Scoped ON' : 'Human only'}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Real-Time Plain-English "What Happens When..." Behavior Matrix */}
              <Panel className="p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div>
                    <h3 className="text-sm font-semibold flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-[var(--ac)]" />
                      Live preview: what happens under this preset
                    </h3>
                    <p className="text-xs text-[var(--tx2)]">
                      Computed directly by the deterministic Policy Gate for{' '}
                      <span className="font-medium text-[var(--tx)]">
                        {selectedTeamDef?.title ?? 'your team'}
                      </span>
                    </p>
                  </div>
                  <Badge tone="neutral">Live engine preview</Badge>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {previewRows.map((row) => (
                    <div
                      key={row.id}
                      className="rounded-md border border-[var(--ln)] bg-[var(--bg)] px-3.5 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[var(--tx)]">{row.scenario}</div>
                        <div className="text-[11px] text-[var(--tx3)] truncate mt-0.5">
                          {row.detail}
                        </div>
                      </div>
                      <Badge tone={row.tone}>{row.outcomeLabel}</Badge>
                    </div>
                  ))}
                </div>
              </Panel>

              {/* Full Software Guardrails, Off-Hours, Rules & SOPs Customizer */}
              <QuickGuardrailsAdvanced
                settings={settings}
                sopTemplates={catalog.sopTemplates}
                onSaved={loadAll}
              />

              <div className="flex items-center justify-between">
                <Button variant="ghost" onClick={() => setStep(1)}>
                  <ArrowLeft className="h-4 w-4" />
                  Back
                </Button>
                <Button variant="primary" disabled={busy} onClick={() => void applyPosture(true)}>
                  {busy ? 'Applying posture...' : 'Apply posture & continue'}
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ) : null}

          {/* STEP 3: BRAIN & RUNPOD, ALL 6 ALERTS, VAULT & OTP, VAs & TEAM */}
          {step === 3 ? (
            <div className="flex flex-col gap-5">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold tracking-[-0.02em]">
                    Connect your HQ brain & alerts
                  </h2>
                  <p className="text-xs text-[var(--tx2)] mt-0.5">
                    Every integration in True Autonomy is configurable right here: HQ LLMs, RunPod
                    Qwen4 GPU, all 6 alert channels, Credential Vault & OTP, VAs, and Team invites.
                  </p>
                </div>
                <Tabs<Step3SectionTab>
                  value={step3Tab}
                  onChange={setStep3Tab}
                  tabs={[
                    { id: 'hq', label: 'HQ Brain & RunPod', count: hqSaved ? 1 : undefined },
                    {
                      id: 'alerts',
                      label: 'Alerts',
                      count: settings.channels.length || undefined,
                    },
                    {
                      id: 'vault',
                      label: 'Vault & Email OTP',
                      count:
                        settings.builtInVaultItems.length + settings.verificationInboxes.length ||
                        undefined,
                    },
                    {
                      id: 'team',
                      label: 'VAs & Team',
                      count: settings.specialists.length || undefined,
                    },
                  ]}
                />
              </div>

              {/* TAB 3A: HQ SUPERVISOR + RUNPOD QWEN4 GPU */}
              {step3Tab === 'hq' ? (
                <div className="flex flex-col gap-5">
                  <Panel className="p-5 flex flex-col gap-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sm font-semibold">
                        <Bot className="h-4 w-4 text-[var(--ac)]" />
                        Tier 1 HQ Supervisor (API, Ollama, or Custom Runner)
                      </div>
                      {hqSaved ? (
                        <Badge tone="good">Connected</Badge>
                      ) : autonomyPreset === 'full_autonomy' ? (
                        <Badge tone="accent">Optional in Just Act</Badge>
                      ) : (
                        <Badge tone="neutral">Recommended</Badge>
                      )}
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {catalog.hqProviderPresets.map((prov) => (
                        <button
                          key={prov.id}
                          type="button"
                          onClick={() => pickProvider(prov)}
                          className={clsx(
                            'rounded-md border px-2.5 py-2 text-left cursor-pointer transition-colors',
                            selectedProviderId === prov.id
                              ? 'border-[var(--ac)] bg-[var(--s2)]'
                              : 'border-[var(--ln)] bg-[var(--bg)] hover:border-[var(--ln2)]',
                          )}
                        >
                          <div className="text-xs font-medium text-[var(--tx)]">{prov.label}</div>
                          <div className="text-[10px] text-[var(--tx3)] truncate mt-0.5">
                            {prov.tagline}
                          </div>
                        </button>
                      ))}
                    </div>

                    <form onSubmit={saveAndTestHq} className="flex flex-col gap-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <Field label="Endpoint URL">
                          <Input
                            required
                            value={hqEndpoint}
                            onChange={(e) => setHqEndpoint(e.target.value)}
                          />
                        </Field>
                        <Field label="Model name">
                          <Input
                            value={hqModel}
                            onChange={(e) => setHqModel(e.target.value)}
                            placeholder="Optional for custom runner"
                          />
                        </Field>
                        <Field label="API key / bearer token (encrypted)">
                          <Input
                            type="password"
                            value={hqApiKey}
                            onChange={(e) => setHqApiKey(e.target.value)}
                            placeholder="Leave blank for Ollama"
                          />
                        </Field>
                      </div>
                      <div>
                        <Button type="submit" size="sm" variant="primary" disabled={busy}>
                          Save & test HQ connection
                        </Button>
                      </div>
                    </form>
                  </Panel>

                  {/* Native RunPod Qwen4 GPU Provisioning Panel */}
                  <RunPodQwenPanel onWired={() => void loadAll()} />
                </div>
              ) : null}

              {/* TAB 3B: ALL 6 ALERT CHANNELS */}
              {step3Tab === 'alerts' ? (
                <div className="flex flex-col gap-5">
                  {settings.channels.length > 0 ? (
                    <Panel className="p-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-semibold text-[var(--tx)]">Connected channels:</span>
                        {settings.channels.map((ch) => (
                          <div
                            key={ch.id}
                            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--ln2)] bg-[var(--bg)] px-2.5 py-1"
                          >
                            <Badge tone="good">{ch.kind}</Badge>
                            <span className="text-[11px] text-[var(--tx2)]">{ch.label}</span>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void testChannelById(ch.id, ch.label)}
                              className="text-[11px] text-[var(--ac)] hover:underline cursor-pointer ml-1"
                            >
                              Test
                            </button>
                          </div>
                        ))}
                      </div>
                    </Panel>
                  ) : null}

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                    {/* Telegram */}
                    <Panel className="p-5 flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold">
                          <Send className="h-4 w-4 text-[var(--ac)]" />
                          Telegram interactive alerts
                        </div>
                        {tgSaved ? <Badge tone="good">Connected</Badge> : null}
                      </div>
                      <p className="text-xs text-[var(--tx2)]">
                        Approve, reply directly to alerts, check /status, or trigger /kill from your
                        phone.
                      </p>
                      <form
                        onSubmit={saveTelegramQuick}
                        className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                      >
                        <Input
                          required
                          type="password"
                          placeholder="Bot token (from @BotFather)"
                          value={tgBotToken}
                          onChange={(e) => setTgBotToken(e.target.value)}
                        />
                        <Input
                          required
                          placeholder="Your numeric Chat ID"
                          value={tgChatId}
                          onChange={(e) => setTgChatId(e.target.value)}
                        />
                        <Button
                          type="submit"
                          size="sm"
                          variant="secondary"
                          className="sm:col-span-2"
                          disabled={busy}
                        >
                          Connect Telegram & register webhook
                        </Button>
                      </form>
                    </Panel>

                    {/* Bark */}
                    <Panel className="p-5 flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold">
                          <BellRing className="h-4 w-4 text-[var(--ac)]" />
                          Bark emergency push (iOS/macOS)
                        </div>
                        {barkSaved ? <Badge tone="good">Connected</Badge> : null}
                      </div>
                      <p className="text-xs text-[var(--tx2)]">
                        Critical override ring (call=1) for urgent approvals or agent refusals.
                      </p>
                      <form
                        onSubmit={saveBarkQuick}
                        className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                      >
                        <Input
                          required
                          placeholder="https://api.day.app/push"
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
                        <Button
                          type="submit"
                          size="sm"
                          variant="secondary"
                          className="sm:col-span-2"
                          disabled={busy}
                        >
                          Save Bark & send test ring
                        </Button>
                      </form>
                    </Panel>

                    {/* Slack */}
                    <Panel className="p-5 flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold">
                          <MessageSquare className="h-4 w-4 text-[var(--ac)]" />
                          Slack (Block Kit buttons or Webhook)
                        </div>
                        {slackSaved ? <Badge tone="good">Connected</Badge> : null}
                      </div>
                      <form
                        onSubmit={saveSlackQuick}
                        className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                      >
                        <Input
                          type="password"
                          placeholder="Bot token (xoxb-...)"
                          value={slackBotToken}
                          onChange={(e) => setSlackBotToken(e.target.value)}
                        />
                        <Input
                          placeholder="Channel ID (C012345)"
                          value={slackChannelId}
                          onChange={(e) => setSlackChannelId(e.target.value)}
                        />
                        <Input
                          type="password"
                          placeholder="Signing secret (for buttons)"
                          value={slackSigningSecret}
                          onChange={(e) => setSlackSigningSecret(e.target.value)}
                        />
                        <Input
                          type="url"
                          placeholder="Or Incoming Webhook URL"
                          value={slackWebhookUrl}
                          onChange={(e) => setSlackWebhookUrl(e.target.value)}
                        />
                        <Button
                          type="submit"
                          size="sm"
                          variant="secondary"
                          className="sm:col-span-2"
                          disabled={busy}
                        >
                          Connect Slack
                        </Button>
                      </form>
                    </Panel>

                    {/* Discord */}
                    <Panel className="p-5 flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold">
                          <MessageSquare className="h-4 w-4 text-[var(--ac)]" />
                          Discord rich embed alerts
                        </div>
                        {discordSaved ? <Badge tone="good">Connected</Badge> : null}
                      </div>
                      <p className="text-xs text-[var(--tx2)]">
                        Stream urgent escalations and handoff links straight into a private Discord
                        ops channel.
                      </p>
                      <form onSubmit={saveDiscordQuick} className="flex flex-col gap-2">
                        <Input
                          required
                          type="url"
                          placeholder="https://discord.com/api/webhooks/..."
                          value={discordWebhookUrl}
                          onChange={(e) => setDiscordWebhookUrl(e.target.value)}
                        />
                        <Button type="submit" size="sm" variant="secondary" disabled={busy}>
                          Connect Discord webhook
                        </Button>
                      </form>
                    </Panel>

                    {/* Resend Email */}
                    <Panel className="p-5 flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold">
                          <Mail className="h-4 w-4 text-[var(--ac)]" />
                          Resend email (VA links & invites)
                        </div>
                        {resendSaved ? <Badge tone="good">Connected</Badge> : null}
                      </div>
                      <form
                        onSubmit={saveResendQuick}
                        className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                      >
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
                          placeholder="From address (ops@yourdomain.com)"
                          value={resendFrom}
                          onChange={(e) => setResendFrom(e.target.value)}
                        />
                        <Button
                          type="submit"
                          size="sm"
                          variant="secondary"
                          className="sm:col-span-2"
                          disabled={busy}
                        >
                          Connect Resend email
                        </Button>
                      </form>
                    </Panel>

                    {/* Signed Outbound Webhook */}
                    <Panel className="p-5 flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold">
                          <Webhook className="h-4 w-4 text-[var(--ac)]" />
                          Custom HMAC-signed alert webhook
                        </div>
                        {webhookSaved ? <Badge tone="good">Connected</Badge> : null}
                      </div>
                      <form
                        onSubmit={saveWebhookQuick}
                        className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                      >
                        <Input
                          required
                          type="url"
                          placeholder="https://ops.example.com/webhooks"
                          value={webhookUrl}
                          onChange={(e) => setWebhookUrl(e.target.value)}
                        />
                        <Input
                          required
                          type="password"
                          placeholder="HMAC signing secret"
                          value={webhookSecret}
                          onChange={(e) => setWebhookSecret(e.target.value)}
                        />
                        <Button
                          type="submit"
                          size="sm"
                          variant="secondary"
                          className="sm:col-span-2"
                          disabled={busy}
                        >
                          Connect signed webhook
                        </Button>
                      </form>
                    </Panel>
                  </div>
                </div>
              ) : null}

              {/* TAB 3C: CREDENTIAL VAULT & VERIFICATION EMAIL OTP */}
              {step3Tab === 'vault' ? (
                <QuickVaultPanel settings={settings} onSaved={loadAll} />
              ) : null}

              {/* TAB 3D: VAs / SPECIALISTS & TEAM MAGIC INVITES */}
              {step3Tab === 'team' ? (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                  <Panel className="p-5 flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sm font-semibold">
                        <Users className="h-4 w-4 text-[var(--ac)]" />
                        VA / Specialist roster (Tier 2 humans)
                      </div>
                      <Badge tone="neutral" className="tabular-nums">
                        {settings.specialists.length} active
                      </Badge>
                    </div>
                    <p className="text-xs text-[var(--tx2)]">
                      VAs handle CAPTCHAs, Google Sign-In, and browser tasks via zero-login magic
                      portal links.
                    </p>
                    <form
                      onSubmit={addQuickSpecialist}
                      className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                    >
                      <Input
                        required
                        placeholder="Name (e.g. Maya VA)"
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
                      <Input
                        placeholder="Optional Telegram Chat ID"
                        value={specTg}
                        onChange={(e) => setSpecTg(e.target.value)}
                      />
                      <Select
                        value={specTier}
                        onChange={(e) =>
                          setSpecTier(
                            e.target.value as 'external_pro' | 'vetted_contractor' | 'core_ops',
                          )
                        }
                      >
                        <option value="vetted_contractor">Vetted VA / Contractor</option>
                        <option value="core_ops">Core Ops Employee</option>
                        <option value="external_pro">External Pro (No Vault)</option>
                      </Select>
                      <Input
                        placeholder="Max spend ($)"
                        value={specMaxSpendDollars}
                        onChange={(e) => setSpecMaxSpendDollars(e.target.value)}
                        className="tabular-nums"
                      />
                      <Input
                        placeholder="Skills (captcha, google_signin)"
                        value={specSkills}
                        onChange={(e) => setSpecSkills(e.target.value)}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        variant="secondary"
                        className="sm:col-span-2"
                        disabled={busy}
                      >
                        Add specialist to roster
                      </Button>
                    </form>

                    {settings.specialists.length > 0 ? (
                      <div className="pt-2 border-t border-[var(--ln)] flex flex-col gap-1.5">
                        {settings.specialists.map((sp) => (
                          <div
                            key={sp.id}
                            className="text-[11px] flex items-center justify-between gap-2 text-[var(--tx2)]"
                          >
                            <span className="truncate font-medium text-[var(--tx)]">
                              {sp.displayName} ({sp.email})
                            </span>
                            <Badge tone="neutral">{formatTrustTierLabel(sp.trustTier)}</Badge>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </Panel>

                  <Panel className="p-5 flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sm font-semibold">
                        <UserCheck className="h-4 w-4 text-[var(--ac)]" />
                        Invite Cockpit operator (Magic link)
                      </div>
                      <Badge tone="neutral" className="tabular-nums">
                        {membersCount} member{membersCount === 1 ? '' : 's'}
                      </Badge>
                    </div>
                    <p className="text-xs text-[var(--tx2)]">
                      Generate a 7-day single-use invite link so co-founders or ops leads can access
                      this Cockpit.
                    </p>
                    <form onSubmit={inviteQuickMember} className="flex flex-col gap-2">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <Input
                          required
                          type="email"
                          placeholder="teammate@company.com"
                          value={memberEmail}
                          onChange={(e) => setMemberEmail(e.target.value)}
                        />
                        <Input
                          required
                          placeholder="Display name"
                          value={memberName}
                          onChange={(e) => setMemberName(e.target.value)}
                        />
                      </div>
                      <Select
                        value={memberRole}
                        onChange={(e) => setMemberRole(e.target.value as 'core_ops' | 'owner')}
                      >
                        <option value="core_ops">Core Ops (resolve inbox, view audit)</option>
                        <option value="owner">Co-Owner (full policy, kill switch & vault)</option>
                      </Select>
                      <Button type="submit" size="sm" variant="secondary" disabled={busy}>
                        <Link2 className="h-3.5 w-3.5" />
                        Generate magic invite link
                      </Button>
                    </form>

                    {lastInvite ? (
                      <div className="rounded-md border border-[var(--good)] bg-[var(--bg)] p-2.5 text-xs flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] break-all">{lastInvite.url}</span>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => void copyCode(lastInvite.url, 'magic invite link')}
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ) : null}
                  </Panel>
                </div>
              ) : null}

              <div className="flex items-center justify-between">
                <Button variant="ghost" onClick={() => setStep(2)}>
                  <ArrowLeft className="h-4 w-4" />
                  Back
                </Button>
                <Button variant="primary" onClick={() => setStep(4)}>
                  Connect agents & test
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ) : null}

          {/* STEP 4: PLUG IN AGENTS & FIRE LIVE TEST */}
          {step === 4 ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <Panel className="lg:col-span-7 p-5 flex flex-col gap-4">
                <div>
                  <h2 className="text-sm font-semibold flex items-center gap-2">
                    <Terminal className="h-4 w-4 text-[var(--ac)]" />
                    1. Mint a key & paste into your agent runtime
                  </h2>
                  <p className="text-xs text-[var(--tx2)] mt-0.5">
                    External agents only see your configured display name ({ownerName}), never
                    internal tiers or policies.
                  </p>
                </div>

                <form onSubmit={mintQuickKey} className="flex flex-col gap-2.5">
                  <div className="flex gap-2">
                    <Input
                      required
                      value={keyLabel}
                      onChange={(e) => setKeyLabel(e.target.value)}
                      placeholder="Agent label (e.g. claude-code)"
                    />
                    <Button type="submit" variant="primary" size="sm" disabled={busy}>
                      <Key className="h-3.5 w-3.5" />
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
                    Per-agent spend quota, rate limit & webhook (optional)
                  </button>

                  {showAdvancedKeyOpts ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3">
                      <Input
                        placeholder="Max 24h spend ($)"
                        value={keyMaxSpendDollars}
                        onChange={(e) => setKeyMaxSpendDollars(e.target.value)}
                        className="tabular-nums"
                      />
                      <Input
                        placeholder="Max requests / hour"
                        value={keyMaxReqHr}
                        onChange={(e) => setKeyMaxReqHr(e.target.value)}
                        className="tabular-nums"
                      />
                      <Input
                        type="url"
                        placeholder="Callback webhook URL (optional)"
                        value={keyWebhookUrl}
                        onChange={(e) => setKeyWebhookUrl(e.target.value)}
                      />
                      <Input
                        type="password"
                        placeholder="Webhook HMAC secret"
                        value={keyWebhookSecret}
                        onChange={(e) => setKeyWebhookSecret(e.target.value)}
                      />
                    </div>
                  ) : null}
                </form>

                {mintedKey ? (
                  <div className="rounded-md border border-[var(--good)] bg-[var(--bg)] p-2.5 text-xs flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] break-all">{mintedKey}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void copyCode(mintedKey, 'API key')}
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Tabs<IdeTab>
                    value={ideTab}
                    onChange={setIdeTab}
                    tabs={[
                      { id: 'claude', label: 'Claude Code' },
                      { id: 'codex', label: 'Codex CLI' },
                      { id: 'cursor', label: 'Cursor' },
                      { id: 'antigravity', label: 'Antigravity' },
                      { id: 'curl', label: 'cURL' },
                      { id: 'agents_md', label: 'AGENTS.md' },
                    ]}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void copyCode(snippetByIde[ideTab], `${ideTab} config`)}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Copy config
                  </Button>
                </div>

                <pre className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3 text-[11px] font-mono text-[var(--tx2)] overflow-x-auto whitespace-pre-wrap">
                  {snippetByIde[ideTab]}
                </pre>
              </Panel>

              <Panel className="lg:col-span-5 p-5 flex flex-col gap-4 self-start">
                <div>
                  <h2 className="text-sm font-semibold flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-[var(--ac)]" />
                    2. Test your live posture right now
                  </h2>
                  <p className="text-xs text-[var(--tx2)] mt-0.5 leading-relaxed">
                    Fires a real $25.00 reversible approval through your Policy Gate so you can see
                    your active preset respond immediately.
                  </p>
                </div>

                <Button variant="primary" disabled={busy} onClick={() => void runVerificationTest()}>
                  <Play className="h-4 w-4" />
                  {busy ? 'Running live check...' : 'Run $25 approval test'}
                </Button>

                {liveTestResult ? (
                  <div className="rounded-md border border-[var(--ln2)] bg-[var(--bg)] p-3.5 text-xs flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold flex items-center gap-1.5">
                        <CheckCircle2 className="h-4 w-4 text-[var(--good)]" />
                        Live test completed
                      </span>
                      <Badge
                        tone={liveTestResult.status === 'resolved_for_agent' ? 'good' : 'accent'}
                      >
                        {liveTestResult.status === 'resolved_for_agent'
                          ? 'Auto-resolved'
                          : liveTestResult.status}
                      </Badge>
                    </div>
                    <p className="text-[var(--tx2)] leading-relaxed">
                      {liveTestResult.status === 'resolved_for_agent'
                        ? 'Your autonomous preset approved the request immediately without interrupting you.'
                        : 'Your policy routed this request for human sign-off in your Escalation Inbox.'}
                    </p>
                    <Link
                      href={`/inbox?id=${encodeURIComponent(liveTestResult.escalationId)}`}
                      className="text-[var(--ac)] underline font-medium"
                    >
                      Inspect escalation & audit timeline
                    </Link>
                  </div>
                ) : null}

                <div className="pt-3 border-t border-[var(--ln)] flex flex-wrap items-center justify-between gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setStep(3)}>
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Back
                  </Button>
                  <div className="flex items-center gap-2">
                    {isAlreadyReady ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setShowReadyScreen(true)}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--good)]" />
                        Ready status
                      </Button>
                    ) : null}
                    <Link href="/overview">
                      <Button variant="secondary" size="sm">
                        <Shield className="h-3.5 w-3.5" />
                        Finish & open Overview
                      </Button>
                    </Link>
                  </div>
                </div>
              </Panel>
            </div>
          ) : null}
        </>
      )}
    </CockpitShell>
  );
}
