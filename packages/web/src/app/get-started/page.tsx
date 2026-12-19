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
  Copy,
  Key,
  Play,
  Send,
  Shield,
  ShieldCheck,
  Sparkles,
  Terminal,
  User,
  Users,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CockpitShell } from '@/components/cockpit-shell';
import { useToast } from '@/components/toast';
import { Badge, Button, Field, Input, Panel, Select, Skeleton, Tabs } from '@/components/ui';
import { apiRequest, resolveApiBase } from '@/lib/api';
import { formatCentsUsd } from '@/lib/format';

type TeamProfileId = 'solo_builder' | 'lean_team' | 'agency_ops';
type AutonomyPresetId = 'copilot' | 'guided' | 'delegated' | 'full_autonomy';
type IdeTab = 'claude' | 'codex' | 'cursor' | 'antigravity' | 'curl';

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
  current: {
    teamProfile: TeamProfileId;
    autonomyPreset: AutonomyPresetId | 'custom';
    hasHqConfigured: boolean;
    hasSpecialists: boolean;
  };
  behaviorPreview: ScenarioPreviewRow[];
}

const STEPS = [
  { step: 1, label: 'Team size' },
  { step: 2, label: 'Autonomy level' },
  { step: 3, label: 'Brain & alerts' },
  { step: 4, label: 'Connect & test' },
];

export default function GetStartedWizardPage() {
  const toast = useToast();

  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [apiBase, setApiBase] = useState('http://localhost:7940');
  const [ownerName, setOwnerName] = useState('Owner');

  const [catalog, setCatalog] = useState<PresetsPayload | null>(null);
  const [teamProfile, setTeamProfile] = useState<TeamProfileId>('solo_builder');
  const [autonomyPreset, setAutonomyPreset] = useState<AutonomyPresetId>('full_autonomy');
  const [previewRows, setPreviewRows] = useState<ScenarioPreviewRow[]>([]);
  const [postureApplied, setPostureApplied] = useState(false);

  // Step 3: HQ Provider + Alerts + Optional First VA
  const [selectedProviderId, setSelectedProviderId] = useState<string>('openai');
  const [hqEndpoint, setHqEndpoint] = useState('https://api.openai.com/v1');
  const [hqModel, setHqModel] = useState('gpt-5-mini');
  const [hqApiKey, setHqApiKey] = useState('');
  const [hqSaved, setHqSaved] = useState(false);

  const [tgBotToken, setTgBotToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [tgSaved, setTgSaved] = useState(false);

  const [barkUrl, setBarkUrl] = useState('https://api.day.app/push');
  const [barkDeviceKey, setBarkDeviceKey] = useState('');
  const [barkSaved, setBarkSaved] = useState(false);

  const [specName, setSpecName] = useState('');
  const [specEmail, setSpecEmail] = useState('');
  const [specSkills, setSpecSkills] = useState('captcha, google_signin');
  const [specAddedCount, setSpecAddedCount] = useState(0);

  // Step 4: Mint Agent Key + Copyable Snippet + Live Test
  const [keyLabel, setKeyLabel] = useState('my-primary-agent');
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

  const loadCatalog = useCallback(async () => {
    try {
      const [presetsRes, settingsRes] = await Promise.all([
        apiRequest<PresetsPayload>('/v1/cockpit/presets'),
        apiRequest<{
          tenant: { ownerDisplayName: string };
          channels: { kind: string }[];
          hqConfig: { endpointUrl: string } | null;
        }>('/v1/cockpit/settings'),
      ]);
      setCatalog(presetsRes);
      setTeamProfile(presetsRes.current.teamProfile);
      setAutonomyPreset(
        presetsRes.current.autonomyPreset === 'custom'
          ? 'full_autonomy'
          : presetsRes.current.autonomyPreset,
      );
      setPreviewRows(presetsRes.behaviorPreview);
      setOwnerName(settingsRes.tenant.ownerDisplayName || 'Owner');
      setHqSaved(Boolean(settingsRes.hqConfig?.endpointUrl));
      setTgSaved(settingsRes.channels.some((ch) => ch.kind === 'telegram'));
      setBarkSaved(settingsRes.channels.some((ch) => ch.kind === 'bark'));
    } catch (err) {
      toast.error('Unable to load setup wizard', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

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
      setHqSaved(true);
      const testRes = await apiRequest<{ latencyMs: number; action: string }>(
        '/v1/cockpit/hq-config/test',
        { method: 'POST' },
      );
      toast.success(`HQ Supervisor connected (${testRes.latencyMs}ms)`, `Dry-run action: ${testRes.action}`);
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
      setTgSaved(true);
      await apiRequest('/v1/cockpit/channels/telegram-set-webhook', { method: 'POST' }).catch(
        () => null,
      );
      toast.success('Telegram alerts connected', 'Interactive buttons and /kill are active.');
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
      setBarkSaved(true);
      await apiRequest('/v1/cockpit/channels/test-bark', { method: 'POST' }).catch(() => null);
      toast.success('Bark emergency push connected');
    } catch (err) {
      toast.error('Failed to connect Bark', err instanceof Error ? err.message : undefined);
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
          trustTier: 'vetted_contractor',
          skills: specSkills
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        }),
      });
      setSpecName('');
      setSpecEmail('');
      setSpecAddedCount((c) => c + 1);
      toast.success('Added VA / Specialist to your roster.');
    } catch (err) {
      toast.error('Failed to add specialist', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function mintQuickKey(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<{ plaintextKey: string }>('/v1/cockpit/api-keys', {
        method: 'POST',
        body: JSON.stringify({ label: keyLabel.trim() || 'primary-agent' }),
      });
      setMintedKey(res.plaintextKey);
      toast.success('Agent API key minted', 'Your copyable MCP snippets below are pre-filled.');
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
      // Give fast-path or HQ ~400ms to finish if applicable, then read fresh status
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
            command: 'node',
            args: ['/path/to/true-autonomy/packages/mcp-client/dist/index.js'],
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
      'command = "node"',
      'args = ["/path/to/true-autonomy/packages/mcp-client/dist/index.js"]',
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
            command: 'node',
            args: ['/path/to/true-autonomy/packages/mcp-client/dist/index.js'],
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
            command: 'node',
            args: ['/path/to/true-autonomy/packages/mcp-client/dist/index.js'],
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
  };

  const selectedTeamDef = catalog?.teamProfiles.find((t) => t.id === teamProfile);
  const fullAutonomyPreset = catalog?.autonomyPresets.find((p) => p.id === 'full_autonomy');
  const otherPresets = catalog?.autonomyPresets.filter((p) => p.id !== 'full_autonomy') ?? [];

  return (
    <CockpitShell
      title="Quick setup"
      subtitle="Configure your team shape, autonomy posture, alerts, and first agent in under 60 seconds"
      headerActions={
        <Link href="/overview">
          <Button variant="ghost" size="sm">
            Skip to Overview
          </Button>
        </Link>
      }
    >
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

      {loading || !catalog ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Skeleton className="h-44" />
          <Skeleton className="h-44" />
          <Skeleton className="h-44" />
        </div>
      ) : null}

      {/* STEP 1: TEAM SIZE & SHAPE */}
      {!loading && catalog && step === 1 ? (
        <div className="flex flex-col gap-5">
          <div>
            <h2 className="text-lg font-semibold tracking-[-0.02em]">Who is in your loop?</h2>
            <p className="text-xs text-[var(--tx2)] mt-0.5">
              We tailor routing, spend caps, and setup steps to your exact team size. You can switch
              anytime.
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

          <div className="flex justify-end">
            <Button variant="primary" onClick={() => setStep(2)}>
              Choose autonomy level
              <ArrowRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      ) : null}

      {/* STEP 2: AUTONOMY LEVEL & LIVE "WHAT HAPPENS WHEN..." MATRIX */}
      {!loading && catalog && step === 2 ? (
        <div className="flex flex-col gap-5">
          <div>
            <h2 className="text-lg font-semibold tracking-[-0.02em]">
              How much autonomy should your agents have?
            </h2>
            <p className="text-xs text-[var(--tx2)] mt-0.5">
              Pick one preset. Every policy cap, vault rule, off-hours schedule, and starter SOP is
              configured for you automatically.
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
                        HQ cap: {formatCentsUsd(fullAutonomyPreset.policy.hqSingleSpendCapCents)} /
                        action
                      </span>
                      <span>|</span>
                      <span>Screen acting: ON</span>
                      <span>|</span>
                      <span>Scoped Vault Blind-Fill: ON</span>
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
                    <span className="text-sm font-semibold text-[var(--tx)]">{preset.title}</span>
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
                    <div className="text-[11px] text-[var(--tx3)] truncate mt-0.5">{row.detail}</div>
                  </div>
                  <Badge tone={row.tone}>{row.outcomeLabel}</Badge>
                </div>
              ))}
            </div>
          </Panel>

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

      {/* STEP 3: BRAIN (HQ SUPERVISOR) & ALERTS QUICK-CONNECT */}
      {!loading && catalog && step === 3 ? (
        <div className="flex flex-col gap-5">
          <div>
            <h2 className="text-lg font-semibold tracking-[-0.02em]">
              Connect your HQ brain & alerts
            </h2>
            <p className="text-xs text-[var(--tx2)] mt-0.5">
              Optional right now: you can skip any card and configure it later under Setup & agents.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* HQ Supervisor One-Click Provider Cards */}
            <Panel className="p-5 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Bot className="h-4 w-4 text-[var(--ac)]" />
                  Tier 1 HQ Supervisor
                </div>
                {hqSaved ? (
                  <Badge tone="good">Connected</Badge>
                ) : autonomyPreset === 'full_autonomy' ? (
                  <Badge tone="accent">Optional in Just Act</Badge>
                ) : (
                  <Badge tone="neutral">Recommended</Badge>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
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
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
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
                </div>
                <Field label="API key / bearer token (stored encrypted)">
                  <Input
                    type="password"
                    value={hqApiKey}
                    onChange={(e) => setHqApiKey(e.target.value)}
                    placeholder="Paste key (leave empty for local Ollama)"
                  />
                </Field>
                <div>
                  <Button type="submit" size="sm" variant="primary" disabled={busy}>
                    Save & test HQ connection
                  </Button>
                </div>
              </form>
            </Panel>

            {/* Alerts Quick-Connect */}
            <div className="flex flex-col gap-5">
              <Panel className="p-5 flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <Send className="h-4 w-4 text-[var(--ac)]" />
                    Telegram interactive alerts
                  </div>
                  {tgSaved ? <Badge tone="good">Connected</Badge> : null}
                </div>
                <p className="text-xs text-[var(--tx2)]">
                  Approve, reply directly to alerts, check /status, or send /kill from your phone.
                </p>
                <form onSubmit={saveTelegramQuick} className="grid grid-cols-1 sm:grid-cols-2 gap-2">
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
                  <Button type="submit" size="sm" variant="secondary" className="sm:col-span-2" disabled={busy}>
                    Connect Telegram & register webhook
                  </Button>
                </form>
              </Panel>

              <Panel className="p-5 flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <BellRing className="h-4 w-4 text-[var(--ac)]" />
                    Bark emergency push (iOS/macOS)
                  </div>
                  {barkSaved ? <Badge tone="good">Connected</Badge> : null}
                </div>
                <form onSubmit={saveBarkQuick} className="grid grid-cols-1 sm:grid-cols-2 gap-2">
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
                  <Button type="submit" size="sm" variant="secondary" className="sm:col-span-2" disabled={busy}>
                    Save Bark & send test ring
                  </Button>
                </form>
              </Panel>
            </div>
          </div>

          {/* Only show VA quick-add when user chose Lean Team or Ops Team */}
          {selectedTeamDef?.usesSpecialists ? (
            <Panel className="p-5 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Users className="h-4 w-4 text-[var(--ac)]" />
                  Add your first VA / Specialist (optional)
                </div>
                {specAddedCount > 0 ? (
                  <Badge tone="good">{specAddedCount} added</Badge>
                ) : null}
              </div>
              <form onSubmit={addQuickSpecialist} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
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
                  placeholder="Skills (captcha, google_signin)"
                  value={specSkills}
                  onChange={(e) => setSpecSkills(e.target.value)}
                />
                <Button type="submit" size="sm" variant="secondary" disabled={busy}>
                  Add specialist
                </Button>
              </form>
            </Panel>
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
      {!loading && catalog && step === 4 ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <Panel className="lg:col-span-7 p-5 flex flex-col gap-4">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Terminal className="h-4 w-4 text-[var(--ac)]" />
                1. Mint a key & paste into your agent runtime
              </h2>
              <p className="text-xs text-[var(--tx2)] mt-0.5">
                External agents only see your configured display name ({ownerName}), never internal
                tiers or policies.
              </p>
            </div>

            <form onSubmit={mintQuickKey} className="flex gap-2">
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
                Fires a real $25.00 reversible approval through your Policy Gate so you can see your
                active preset respond immediately.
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

            <div className="pt-3 border-t border-[var(--ln)] flex items-center justify-between">
              <Button variant="ghost" size="sm" onClick={() => setStep(3)}>
                <ArrowLeft className="h-3.5 w-3.5" />
                Back
              </Button>
              <Link href="/overview">
                <Button variant="secondary" size="sm">
                  <Shield className="h-3.5 w-3.5" />
                  Finish & open Overview
                </Button>
              </Link>
            </div>
          </Panel>
        </div>
      ) : null}
    </CockpitShell>
  );
}
