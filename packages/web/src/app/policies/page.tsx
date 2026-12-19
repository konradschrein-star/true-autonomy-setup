'use client';

import {
  Activity,
  Check,
  Copy,
  CreditCard,
  FileText,
  KeyRound,
  Mail,
  Moon,
  Plus,
  Scale,
  ShieldCheck,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CockpitShell } from '@/components/cockpit-shell';
import { useToast } from '@/components/toast';
import {
  Badge,
  Button,
  ConfirmDialog,
  Field,
  Input,
  Panel,
  Select,
  Skeleton,
  Switch,
  Tabs,
  TextArea,
} from '@/components/ui';
import { apiRequest } from '@/lib/api';
import {
  centsToDollarsInput,
  dollarsInputToCents,
  formatAutonomyPresetLabel,
  formatKindLabel,
  formatTeamProfileLabel,
  formatTierLabel,
} from '@/lib/format';

interface PolicyRuleItem {
  id: string;
  name: string;
  priority: number;
  enabled: boolean;
  match: {
    kinds?: string[];
    domains?: string[];
  };
  action: {
    forceMinTier?: 'hq_agent' | 'specialist' | 'owner';
    hardDeny?: boolean;
  };
}

interface SopStarterTemplate {
  slug: string;
  title: string;
  bodyMarkdown: string;
  tags: string[];
}

interface SettingsPayload {
  tenant: {
    ownerDisplayName: string;
    offHoursConfig: {
      enabled: boolean;
      timezone: string;
      windows: { days: number[]; startHHMM: string; endHHMM: string }[];
      strictSleep: boolean;
    };
  };
  policy: {
    teamProfile?: string;
    autonomyPreset?: string;
    hqEnabled: boolean;
    hqCanActOnScreen: boolean;
    hqCanBlindFillVault: boolean;
    hqSingleSpendCapCents: number;
    hqDailySpendCapCents: number;
    vaSingleSpendCapCents: number;
    vaDailySpendCapCents: number;
    allowUnmanagedLinksForVa: boolean;
    defaultTtlSeconds: number;
    allowedRfbHosts?: string[];
    rules: PolicyRuleItem[];
  };
  vaultConfig: {
    adapterKind: 'bitwarden_serve' | 'builtin_vault';
    endpointUrl: string;
    hasSessionSecret: boolean;
    accessMode: 'allowlist' | 'all_except_excluded';
    allowedFolders: string[];
    excludedFolders: string[];
    allowedDomains: string[];
    excludedDomains: string[];
    humanOnlyDomains: string[];
    hardBlockPaymentCards: boolean;
  } | null;
  builtInVaultItems: {
    id: string;
    label: string;
    domain: string;
    folder: string;
    humanOnly: boolean;
  }[];
  verificationInboxes: { id: string; inboxAddress: string }[];
  standingSops: { id: string; slug: string; title: string; bodyMarkdown: string }[];
}

type PolicyTab = 'guardrails' | 'offhours' | 'vault' | 'rules';

const WEEKDAYS = [
  { id: 0, label: 'Sun' },
  { id: 1, label: 'Mon' },
  { id: 2, label: 'Tue' },
  { id: 3, label: 'Wed' },
  { id: 4, label: 'Thu' },
  { id: 5, label: 'Fri' },
  { id: 6, label: 'Sat' },
];

const TIMEZONE_PRESETS = [
  'Europe/Berlin',
  'Europe/London',
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Asia/Dubai',
  'Asia/Singapore',
  'Asia/Tokyo',
];

function splitCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function PoliciesPage() {
  const toast = useToast();

  const [tab, setTab] = useState<PolicyTab>('guardrails');
  const [data, setData] = useState<SettingsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Confirm Delete state
  const [pendingDelete, setPendingDelete] = useState<{
    path: string;
    title: string;
    successText: string;
  } | null>(null);

  // Presets & Starter SOP templates
  const [sopTemplates, setSopTemplates] = useState<SopStarterTemplate[]>([]);
  const [activeTeamProfile, setActiveTeamProfile] = useState<'solo_builder' | 'lean_team' | 'agency_ops'>('solo_builder');
  const [activeAutonomyPreset, setActiveAutonomyPreset] = useState<string>('guided');

  // Policy & Off-Hours state (USD dollars in UI!)
  const [ownerDisplayName, setOwnerDisplayName] = useState('Owner');
  const [hqEnabled, setHqEnabled] = useState(true);
  const [hqCanActOnScreen, setHqCanActOnScreen] = useState(false);
  const [hqCanBlindFillVault, setHqCanBlindFillVault] = useState(false);
  const [hqSingleDollars, setHqSingleDollars] = useState('0.00');
  const [hqDailyDollars, setHqDailyDollars] = useState('0.00');
  const [vaSingleDollars, setVaSingleDollars] = useState('50.00');
  const [vaDailyDollars, setVaDailyDollars] = useState('200.00');
  const [allowUnmanagedVa, setAllowUnmanagedVa] = useState(false);
  const [allowedRfbHosts, setAllowedRfbHosts] = useState('');

  const [offHoursEnabled, setOffHoursEnabled] = useState(false);
  const [offHoursTz, setOffHoursTz] = useState('Europe/Berlin');
  const [offHoursDays, setOffHoursDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [offHoursStart, setOffHoursStart] = useState('22:00');
  const [offHoursEnd, setOffHoursEnd] = useState('08:00');
  const [strictSleep, setStrictSleep] = useState(false);

  // Vault state
  const [vaultAdapter, setVaultAdapter] = useState<'bitwarden_serve' | 'builtin_vault'>('builtin_vault');
  const [bwEndpoint, setBwEndpoint] = useState('http://127.0.0.1:8087');
  const [bwSession, setBwSession] = useState('');
  const [vaultAccessMode, setVaultAccessMode] = useState<'allowlist' | 'all_except_excluded'>(
    'all_except_excluded',
  );
  const [allowedDomains, setAllowedDomains] = useState('');
  const [allowedFolders, setAllowedFolders] = useState('');
  const [excludedFolders, setExcludedFolders] = useState('');
  const [humanOnlyDomains, setHumanOnlyDomains] = useState('accounts.google.com');
  const [excludedDomains, setExcludedDomains] = useState('');

  // New built-in vault item
  const [itemLabel, setItemLabel] = useState('');
  const [itemDomain, setItemDomain] = useState('');
  const [itemUsername, setItemUsername] = useState('');
  const [itemPassword, setItemPassword] = useState('');
  const [itemTotp, setItemTotp] = useState('');

  // New verification inbox
  const [inboxEmail, setInboxEmail] = useState('');
  const [createdWebhookUrl, setCreatedWebhookUrl] = useState<string | null>(null);

  // New SOP
  const [sopTitle, setSopTitle] = useState('');
  const [sopBody, setSopBody] = useState('');

  // New Custom Policy Rule
  const [ruleName, setRuleName] = useState('');
  const [ruleKind, setRuleKind] = useState('');
  const [ruleDomain, setRuleDomain] = useState('');
  const [ruleEffect, setRuleEffect] = useState<'force_owner' | 'force_specialist' | 'deny'>('force_owner');

  useEffect(() => {
    const qTab = new URLSearchParams(window.location.search).get('tab');
    if (qTab === 'guardrails' || qTab === 'offhours' || qTab === 'vault' || qTab === 'rules') {
      setTab(qTab);
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const [res, presetsRes] = await Promise.all([
        apiRequest<SettingsPayload>('/v1/cockpit/settings'),
        apiRequest<{ sopTemplates?: SopStarterTemplate[] }>('/v1/cockpit/presets').catch(() => ({
          sopTemplates: [],
        })),
      ]);
      setData(res);
      setSopTemplates(presetsRes.sopTemplates ?? []);
      setActiveTeamProfile(
        (res.policy.teamProfile as 'solo_builder' | 'lean_team' | 'agency_ops') ?? 'solo_builder',
      );
      setActiveAutonomyPreset(res.policy.autonomyPreset ?? 'guided');
      setOwnerDisplayName(res.tenant.ownerDisplayName);
      setHqEnabled(res.policy.hqEnabled);
      setHqCanActOnScreen(res.policy.hqCanActOnScreen);
      setHqCanBlindFillVault(res.policy.hqCanBlindFillVault);
      setHqSingleDollars(centsToDollarsInput(res.policy.hqSingleSpendCapCents));
      setHqDailyDollars(centsToDollarsInput(res.policy.hqDailySpendCapCents));
      setVaSingleDollars(centsToDollarsInput(res.policy.vaSingleSpendCapCents));
      setVaDailyDollars(centsToDollarsInput(res.policy.vaDailySpendCapCents));
      setAllowUnmanagedVa(res.policy.allowUnmanagedLinksForVa);
      setAllowedRfbHosts((res.policy.allowedRfbHosts ?? []).join(', '));

      const oh = res.tenant.offHoursConfig;
      setOffHoursEnabled(Boolean(oh.enabled));
      setOffHoursTz(oh.timezone || 'Europe/Berlin');
      setOffHoursDays(
        oh.windows[0]?.days && oh.windows[0].days.length > 0
          ? oh.windows[0].days
          : [0, 1, 2, 3, 4, 5, 6],
      );
      setOffHoursStart(oh.windows[0]?.startHHMM ?? '22:00');
      setOffHoursEnd(oh.windows[0]?.endHHMM ?? '08:00');
      setStrictSleep(Boolean(oh.strictSleep));

      if (res.vaultConfig) {
        setVaultAdapter(res.vaultConfig.adapterKind);
        setBwEndpoint(res.vaultConfig.endpointUrl);
        setVaultAccessMode(res.vaultConfig.accessMode);
        setAllowedDomains((res.vaultConfig.allowedDomains ?? []).join(', '));
        setAllowedFolders((res.vaultConfig.allowedFolders ?? []).join(', '));
        setExcludedFolders((res.vaultConfig.excludedFolders ?? []).join(', '));
        setHumanOnlyDomains((res.vaultConfig.humanOnlyDomains ?? []).join(', '));
        setExcludedDomains((res.vaultConfig.excludedDomains ?? []).join(', '));
      }
    } catch (err) {
      toast.error('Unable to load settings', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  function toggleOffHoursDay(day: number) {
    setOffHoursDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort((a, b) => a - b),
    );
  }

  async function savePolicy(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const extraWindows = (data?.tenant.offHoursConfig.windows ?? []).slice(1);
      const activeDays = offHoursDays.length > 0 ? offHoursDays : [0, 1, 2, 3, 4, 5, 6];
      await apiRequest('/v1/cockpit/policy', {
        method: 'PATCH',
        body: JSON.stringify({
          ownerDisplayName,
          hqEnabled,
          hqCanActOnScreen,
          hqCanBlindFillVault,
          hqSingleSpendCapCents: dollarsInputToCents(hqSingleDollars),
          hqDailySpendCapCents: dollarsInputToCents(hqDailyDollars),
          vaSingleSpendCapCents: dollarsInputToCents(vaSingleDollars),
          vaDailySpendCapCents: dollarsInputToCents(vaDailyDollars),
          allowUnmanagedLinksForVa: allowUnmanagedVa,
          allowedRfbHosts: splitCsv(allowedRfbHosts),
          offHoursConfig: {
            enabled: offHoursEnabled,
            timezone: offHoursTz,
            windows: [
              { days: activeDays, startHHMM: offHoursStart, endHHMM: offHoursEnd },
              ...extraWindows,
            ],
            strictSleep,
          },
        }),
      });
      toast.success('Policy settings saved', 'Deterministic Policy Gate updated immediately.');
      await load();
    } catch (err) {
      toast.error('Failed to save policy', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function saveVault(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/v1/cockpit/vault-config', {
        method: 'PUT',
        body: JSON.stringify({
          adapterKind: vaultAdapter,
          endpointUrl: bwEndpoint,
          ...(bwSession.trim() ? { sessionSecret: bwSession.trim() } : {}),
          accessMode: vaultAccessMode,
          allowedDomains: splitCsv(allowedDomains),
          allowedFolders: splitCsv(allowedFolders),
          excludedFolders: splitCsv(excludedFolders),
          humanOnlyDomains: splitCsv(humanOnlyDomains),
          excludedDomains: splitCsv(excludedDomains),
        }),
      });
      setBwSession('');
      toast.success('Vault configuration saved', 'Payment cards remain unconditionally blocked.');
      await load();
    } catch (err) {
      toast.error('Failed to save vault config', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function testVaultConnection() {
    setBusy(true);
    try {
      const res = await apiRequest<{
        adapterKind: string;
        latencyMs: number;
        totalItems: number;
        blockedCards: number;
        permittedForOwner: number;
        permittedForHq: number;
      }>('/v1/cockpit/vault-config/test', { method: 'POST' });
      toast.success(
        `Vault verified in ${res.latencyMs}ms`,
        `${res.totalItems} items, ${res.blockedCards} cards blocked, ${res.permittedForHq} HQ-ready.`,
      );
    } catch (err) {
      toast.error('Vault connection failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function addBuiltInVaultItem(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/v1/cockpit/vault-items', {
        method: 'POST',
        body: JSON.stringify({
          label: itemLabel,
          domain: itemDomain,
          username: itemUsername,
          password: itemPassword,
          totpSeed: itemTotp.trim() || undefined,
        }),
      });
      setItemLabel('');
      setItemDomain('');
      setItemUsername('');
      setItemPassword('');
      setItemTotp('');
      toast.success('Encrypted login stored in built-in Vault.');
      await load();
    } catch (err) {
      toast.error('Failed to add vault item', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function createInbox(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<{ inboundWebhookUrl: string }>(
        '/v1/cockpit/verification-inboxes',
        {
          method: 'POST',
          body: JSON.stringify({ inboxAddress: inboxEmail }),
        },
      );
      setCreatedWebhookUrl(res.inboundWebhookUrl);
      setInboxEmail('');
      toast.success('Verification inbox webhook created.');
      await load();
    } catch (err) {
      toast.error('Failed to create inbox', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function addSop(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const slug = sopTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '')
        .slice(0, 48);
      await apiRequest('/v1/cockpit/sops', {
        method: 'POST',
        body: JSON.stringify({
          slug: slug.length >= 2 ? slug : `sop-${Date.now().toString(36)}`,
          title: sopTitle,
          bodyMarkdown: sopBody,
        }),
      });
      setSopTitle('');
      setSopBody('');
      toast.success('Saved Standing SOP for Tier 1 HQ Supervisor.');
      await load();
    } catch (err) {
      toast.error('Failed to save SOP', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function applyPresetFromPolicies(
    autonomyPreset: 'full_autonomy' | 'delegated' | 'guided' | 'copilot',
    nextTeamProfile?: 'solo_builder' | 'lean_team' | 'agency_ops',
  ) {
    setBusy(true);
    try {
      const tz =
        typeof Intl !== 'undefined'
          ? Intl.DateTimeFormat().resolvedOptions().timeZone || offHoursTz || 'UTC'
          : offHoursTz || 'UTC';
      await apiRequest('/v1/cockpit/presets/apply', {
        method: 'POST',
        body: JSON.stringify({
          teamProfile: nextTeamProfile ?? activeTeamProfile,
          autonomyPreset,
          installStarterSops: true,
          timezone: tz,
        }),
      });
      toast.success(
        `Applied ${formatAutonomyPresetLabel(autonomyPreset)}`,
        'Updated spend caps, capability toggles, Vault mode, and starter SOPs.',
      );
      await load();
    } catch (err) {
      toast.error('Unable to apply preset', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function installSopTemplate(tpl: SopStarterTemplate) {
    setBusy(true);
    try {
      await apiRequest('/v1/cockpit/sops', {
        method: 'POST',
        body: JSON.stringify({
          slug: tpl.slug,
          title: tpl.title,
          bodyMarkdown: tpl.bodyMarkdown,
          tags: tpl.tags,
        }),
      });
      toast.success(`Installed SOP: ${tpl.title}`);
      await load();
    } catch (err) {
      toast.error('Unable to install template', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function addRule(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const action =
        ruleEffect === 'deny'
          ? { hardDeny: true }
          : ruleEffect === 'force_specialist'
            ? { forceMinTier: 'specialist' as const }
            : { forceMinTier: 'owner' as const };
      await apiRequest('/v1/cockpit/rules', {
        method: 'POST',
        body: JSON.stringify({
          name: ruleName.trim(),
          priority: 100,
          match: {
            ...(ruleKind ? { kinds: [ruleKind] } : {}),
            ...(ruleDomain.trim() ? { domains: splitCsv(ruleDomain) } : {}),
          },
          action,
        }),
      });
      setRuleName('');
      setRuleKind('');
      setRuleDomain('');
      toast.success('Deterministic policy rule added.');
      await load();
    } catch (err) {
      toast.error('Failed to add policy rule', err instanceof Error ? err.message : undefined);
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

  async function copyWebhook() {
    if (!createdWebhookUrl) return;
    try {
      await navigator.clipboard.writeText(createdWebhookUrl);
      toast.success('Copied inbound email webhook URL.');
    } catch {
      toast.info('Copy the URL manually from the highlight box.');
    }
  }

  return (
    <CockpitShell
      title="Policies & vault"
      subtitle="Deterministic spend ceilings, off-hours schedule, zero-knowledge login broker, rules, and SOPs"
    >
      <div className="mb-5">
        <Tabs<PolicyTab>
          value={tab}
          onChange={setTab}
          tabs={[
            {
              id: 'guardrails',
              label: 'Guardrails & spend',
              icon: <ShieldCheck className="h-3.5 w-3.5" />,
            },
            {
              id: 'offhours',
              label: 'Off-hours',
              icon: <Moon className="h-3.5 w-3.5" />,
            },
            {
              id: 'vault',
              label: 'Vault & email OTP',
              count: (data?.builtInVaultItems.length ?? 0) + (data?.verificationInboxes.length ?? 0),
              icon: <KeyRound className="h-3.5 w-3.5" />,
            },
            {
              id: 'rules',
              label: 'Rules & SOPs',
              count: (data?.policy.rules.length ?? 0) + (data?.standingSops.length ?? 0),
              icon: <Scale className="h-3.5 w-3.5" />,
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

      {/* TAB 1: GUARDRAILS & SPEND */}
      {!loading && tab === 'guardrails' ? (
        <div className="flex flex-col gap-5">
          {/* One-Click Autonomy & Team Preset Bar */}
          <Panel className="p-5 flex flex-col gap-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold">One-click autonomy presets</h2>
                  <Badge tone={activeAutonomyPreset === 'full_autonomy' ? 'good' : 'accent'}>
                    {formatAutonomyPresetLabel(activeAutonomyPreset)}
                  </Badge>
                  <Badge tone="neutral">{formatTeamProfileLabel(activeTeamProfile)}</Badge>
                </div>
                <p className="text-xs text-[var(--tx2)] mt-0.5">
                  Pick a preset to configure spend caps, screen actions, Vault access, and starter
                  SOPs instantly, or fine-tune individual numbers below.
                </p>
              </div>
              <Link href="/get-started">
                <Button variant="ghost" size="sm">
                  <Sparkles className="h-3.5 w-3.5" />
                  Open guided wizard
                </Button>
              </Link>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {(
                [
                  ['full_autonomy', 'Just Act (Full Autonomy)', 'Max speed, $250 HQ cap, Vault ON'],
                  ['delegated', 'High Autonomy', '$100 HQ cap, Google human-only'],
                  ['guided', 'Guided Autonomy', '$20 HQ cap, logins to human'],
                  ['copilot', 'Ask Me First', '$0 HQ cap, strict allowlist'],
                ] as const
              ).map(([id, title, sub]) => {
                const isSelected = activeAutonomyPreset === id;
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={busy}
                    onClick={() => void applyPresetFromPolicies(id)}
                    className={`rounded-md border p-3 text-left cursor-pointer transition-colors ${
                      isSelected
                        ? 'border-[var(--ac)] bg-[var(--s2)]'
                        : 'border-[var(--ln)] bg-[var(--bg)] hover:border-[var(--ln2)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5 text-xs font-semibold text-[var(--tx)]">
                      <span className="flex items-center gap-1.5">
                        {id === 'full_autonomy' ? (
                          <Zap className="h-3.5 w-3.5 text-[var(--ac)]" />
                        ) : null}
                        {title}
                      </span>
                      {isSelected ? <Check className="h-3.5 w-3.5 text-[var(--good)]" /> : null}
                    </div>
                    <div className="text-[11px] text-[var(--tx3)] mt-1">{sub}</div>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--ln)] text-xs">
              <span className="text-[var(--tx3)]">Team shape:</span>
              {(
                [
                  ['solo_builder', 'Solo Operator'],
                  ['lean_team', 'Operator + VAs'],
                  ['agency_ops', 'Ops Team'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setActiveTeamProfile(id);
                    const safePreset =
                      activeAutonomyPreset === 'custom'
                        ? 'guided'
                        : (activeAutonomyPreset as
                            | 'full_autonomy'
                            | 'delegated'
                            | 'guided'
                            | 'copilot');
                    void applyPresetFromPolicies(safePreset, id);
                  }}
                  className={`px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer transition-colors ${
                    activeTeamProfile === id
                      ? 'border-[var(--ac)] bg-[var(--s2)] text-[var(--tx)]'
                      : 'border-[var(--ln)] bg-[var(--bg)] text-[var(--tx3)] hover:text-[var(--tx)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </Panel>

          <form onSubmit={savePolicy} className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <Panel className="lg:col-span-7 p-5 flex flex-col gap-4">
            <div>
              <h2 className="text-sm font-semibold">Opaque Owner Facade & USD spend ceilings</h2>
              <p className="text-xs text-[var(--tx2)] mt-0.5">
                Evaluated deterministically in code before any AI model or specialist sees a request.
              </p>
            </div>

            <Field
              label="Owner display name"
              hint="Shown to all external worker agents on MCP tool definitions and replies."
            >
              <Input
                required
                value={ownerDisplayName}
                onChange={(e) => setOwnerDisplayName(e.target.value)}
              />
            </Field>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <Field label="Tier 1 HQ single cap (USD)" hint="Default $0.00 keeps HQ spend-free.">
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  className="tabular-nums"
                  value={hqSingleDollars}
                  onChange={(e) => setHqSingleDollars(e.target.value)}
                />
              </Field>
              <Field label="Tier 1 HQ 24h rolling cap (USD)">
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  className="tabular-nums"
                  value={hqDailyDollars}
                  onChange={(e) => setHqDailyDollars(e.target.value)}
                />
              </Field>
              <Field label="Tier 2 Specialist single cap (USD)">
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  className="tabular-nums"
                  value={vaSingleDollars}
                  onChange={(e) => setVaSingleDollars(e.target.value)}
                />
              </Field>
              <Field label="Tier 2 Specialist 24h rolling cap (USD)">
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  className="tabular-nums"
                  value={vaDailyDollars}
                  onChange={(e) => setVaDailyDollars(e.target.value)}
                />
              </Field>
            </div>

            <Field
              label="Allowed noVNC RFB hosts or CIDRs (comma separated)"
              hint="Strict SSRF allowlist for managed noVNC proxy targets (e.g. 127.0.0.1, ::1, 100.64.0.0/10)."
            >
              <Input
                value={allowedRfbHosts}
                onChange={(e) => setAllowedRfbHosts(e.target.value)}
                placeholder="127.0.0.1, ::1, 100.64.0.0/10"
                className="font-mono text-xs"
              />
            </Field>

            <div>
              <Button type="submit" variant="primary" size="sm" disabled={busy}>
                <Check className="h-3.5 w-3.5" />
                Save guardrails
              </Button>
            </div>
          </Panel>

          <Panel className="lg:col-span-5 p-5 flex flex-col gap-3 self-start">
            <div>
              <h2 className="text-sm font-semibold">Tier capability toggles</h2>
              <p className="text-xs text-[var(--tx2)] mt-0.5">
                Control what Tier 1 HQ Supervisor and Tier 2 VAs are permitted to execute.
              </p>
            </div>

            <div className="divide-y divide-[var(--ln)]">
              <Switch
                checked={hqEnabled}
                onChange={setHqEnabled}
                label="Enable Tier 1 HQ Supervisor"
                description="Let your configured model or self-hosted runner handle routine blocks first."
              />
              <Switch
                checked={hqCanActOnScreen}
                onChange={setHqCanActOnScreen}
                label="Allow HQ screen actions (non-CAPTCHA)"
                description="Permits self-hosted HQ runners to attach to isolated browser sessions."
              />
              <Switch
                checked={hqCanBlindFillVault}
                onChange={setHqCanBlindFillVault}
                label="Allow scoped HQ Vault Blind-Fill"
                description="HQ can inject domain-scoped logins without ever reading plaintext secrets."
              />
              <Switch
                checked={allowUnmanagedVa}
                onChange={setAllowUnmanagedVa}
                label="Allow unmanaged links for Vetted VAs"
                description="Permits sharing external remote links (e.g. NoMachine) with Tier 2 contractors."
              />
            </div>
          </Panel>
        </form>
        </div>
      ) : null}

      {/* TAB 2: OFF-HOURS */}
      {!loading && tab === 'offhours' ? (
        <form onSubmit={savePolicy} className="max-w-2xl">
          <Panel className="p-5 flex flex-col gap-4">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Moon className="h-4 w-4 text-[var(--ac)]" />
                Owner off-hours & quiet window
              </h2>
              <p className="text-xs text-[var(--tx2)] mt-0.5">
                During off-hours, non-critical interrupts queue silently in the Cockpit while Tier 1
                HQ and Tier 2 Specialists continue within policy caps.
              </p>
            </div>

            <Switch
              checked={offHoursEnabled}
              onChange={setOffHoursEnabled}
              label="Enable off-hours schedule"
              description="Silences routine Telegram alerts inside the active quiet window."
            />

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium">Active days</span>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAYS.map((day) => {
                  const active = offHoursDays.includes(day.id);
                  return (
                    <button
                      key={day.id}
                      type="button"
                      onClick={() => toggleOffHoursDay(day.id)}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium border cursor-pointer transition-colors ${
                        active
                          ? 'border-[var(--ac)] bg-[var(--s2)] text-[var(--tx)]'
                          : 'border-[var(--ln)] bg-[var(--bg)] text-[var(--tx3)] hover:text-[var(--tx)]'
                      }`}
                    >
                      {day.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Field label="Timezone (IANA)">
                <Select
                  value={TIMEZONE_PRESETS.includes(offHoursTz) ? offHoursTz : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') setOffHoursTz(e.target.value);
                  }}
                >
                  {TIMEZONE_PRESETS.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                  {!TIMEZONE_PRESETS.includes(offHoursTz) ? (
                    <option value="__custom__">{offHoursTz}</option>
                  ) : null}
                </Select>
              </Field>
              <Field label="Start (HH:MM)">
                <Input
                  type="time"
                  className="tabular-nums"
                  value={offHoursStart}
                  onChange={(e) => setOffHoursStart(e.target.value)}
                />
              </Field>
              <Field label="End (HH:MM)">
                <Input
                  type="time"
                  className="tabular-nums"
                  value={offHoursEnd}
                  onChange={(e) => setOffHoursEnd(e.target.value)}
                />
              </Field>
            </div>

            <Field label="Custom IANA timezone override (optional)">
              <Input
                value={offHoursTz}
                onChange={(e) => setOffHoursTz(e.target.value)}
                placeholder="Europe/Berlin"
                className="font-mono text-xs"
              />
            </Field>

            <div className="pt-2 border-t border-[var(--ln)]">
              <Switch
                checked={strictSleep}
                onChange={setStrictSleep}
                label="Strict sleep mode"
                description="Suppresses even critical Bark emergency rings until the off-hours window ends."
              />
            </div>

            <div>
              <Button type="submit" variant="primary" size="sm" disabled={busy}>
                <Check className="h-3.5 w-3.5" />
                Save off-hours schedule
              </Button>
            </div>
          </Panel>
        </form>
      ) : null}

      {/* TAB 3: VAULT & EMAIL OTP */}
      {!loading && tab === 'vault' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <Panel className="lg:col-span-7 p-5 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-[var(--ac)]" />
                  Live credential vault & Bitwarden broker
                </h2>
                <p className="text-xs text-[var(--tx2)] mt-0.5">
                  Server-side Blind-Fill types secrets directly into isolated noVNC streams.
                </p>
              </div>
              <Badge tone="bad">
                <CreditCard className="h-3 w-3" />
                Payment cards: always blocked
              </Badge>
            </div>

            <form onSubmit={saveVault} className="flex flex-col gap-3">
              <Field label="Vault provider (live lookup, zero two-way sync)">
                <Select
                  value={vaultAdapter}
                  onChange={(e) =>
                    setVaultAdapter(e.target.value as 'bitwarden_serve' | 'builtin_vault')
                  }
                >
                  <option value="builtin_vault">Built-in envelope-encrypted Vault (AES-256-GCM)</option>
                  <option value="bitwarden_serve">Live Bitwarden / Vaultwarden (bw serve)</option>
                </Select>
              </Field>

              {vaultAdapter === 'bitwarden_serve' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="bw serve URL">
                    <Input value={bwEndpoint} onChange={(e) => setBwEndpoint(e.target.value)} />
                  </Field>
                  <Field label="BW_SESSION token (stored encrypted)">
                    <Input
                      type="password"
                      value={bwSession}
                      onChange={(e) => setBwSession(e.target.value)}
                      placeholder={data?.vaultConfig?.hasSessionSecret ? 'Configured' : 'Paste token'}
                    />
                  </Field>
                </div>
              ) : null}

              <Field label="Agent vault access mode">
                <Select
                  value={vaultAccessMode}
                  onChange={(e) =>
                    setVaultAccessMode(e.target.value as 'allowlist' | 'all_except_excluded')
                  }
                >
                  <option value="all_except_excluded">
                    Everything except payment cards and excluded domains
                  </option>
                  <option value="allowlist">Strict domain and folder allowlist only</option>
                </Select>
              </Field>

              {vaultAccessMode === 'allowlist' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="Allowed domains (comma separated)">
                    <Input
                      value={allowedDomains}
                      onChange={(e) => setAllowedDomains(e.target.value)}
                      placeholder="linear.app, github.com"
                    />
                  </Field>
                  <Field label="Allowed folders (comma separated)">
                    <Input
                      value={allowedFolders}
                      onChange={(e) => setAllowedFolders(e.target.value)}
                      placeholder="Agent-Safe, Ops"
                    />
                  </Field>
                </div>
              ) : null}

              <Field label="Human-only domains (comma separated)">
                <Input
                  value={humanOnlyDomains}
                  onChange={(e) => setHumanOnlyDomains(e.target.value)}
                  placeholder="accounts.google.com, chase.com"
                />
              </Field>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Excluded domains (comma separated)">
                  <Input
                    value={excludedDomains}
                    onChange={(e) => setExcludedDomains(e.target.value)}
                    placeholder="paypal.com, wise.com"
                  />
                </Field>
                <Field label="Excluded folders (comma separated)">
                  <Input
                    value={excludedFolders}
                    onChange={(e) => setExcludedFolders(e.target.value)}
                    placeholder="Personal, Banking"
                  />
                </Field>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button type="submit" variant="primary" size="sm" disabled={busy}>
                  <Check className="h-3.5 w-3.5" />
                  Save vault config
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => void testVaultConnection()}
                >
                  <Activity className="h-3.5 w-3.5" />
                  Test vault connection
                </Button>
              </div>
            </form>
          </Panel>

          <div className="lg:col-span-5 flex flex-col gap-5">
            <Panel className="p-5 flex flex-col gap-3">
              <h3 className="text-sm font-semibold">Built-in encrypted logins</h3>
              <form onSubmit={addBuiltInVaultItem} className="grid grid-cols-2 gap-2">
                <Input
                  required
                  placeholder="Label (e.g. Google Work)"
                  value={itemLabel}
                  onChange={(e) => setItemLabel(e.target.value)}
                />
                <Input
                  required
                  placeholder="Domain (accounts.google.com)"
                  value={itemDomain}
                  onChange={(e) => setItemDomain(e.target.value)}
                />
                <Input
                  required
                  placeholder="Username or email"
                  value={itemUsername}
                  onChange={(e) => setItemUsername(e.target.value)}
                />
                <Input
                  required
                  type="password"
                  placeholder="Password"
                  value={itemPassword}
                  onChange={(e) => setItemPassword(e.target.value)}
                />
                <Input
                  placeholder="Optional TOTP Base32 seed or otpauth:// URI"
                  value={itemTotp}
                  onChange={(e) => setItemTotp(e.target.value)}
                  className="col-span-2 font-mono text-xs"
                />
                <Button type="submit" size="sm" variant="secondary" className="col-span-2" disabled={busy}>
                  <Plus className="h-3.5 w-3.5" />
                  Store encrypted login
                </Button>
              </form>

              <div className="flex flex-wrap gap-1.5 pt-1">
                {(data?.builtInVaultItems.length ?? 0) === 0 ? (
                  <span className="text-xs text-[var(--tx3)]">No built-in login items yet.</span>
                ) : (
                  data?.builtInVaultItems.map((it) => (
                    <Badge key={it.id} tone="neutral">
                      {it.label} ({it.domain})
                      <button
                        type="button"
                        aria-label={`Delete ${it.label}`}
                        disabled={busy}
                        onClick={() =>
                          setPendingDelete({
                            path: `/v1/cockpit/vault-items/${it.id}`,
                            title: `Delete login "${it.label}"?`,
                            successText: `Deleted vault item ${it.label}.`,
                          })
                        }
                        className="ml-1 text-[var(--tx3)] hover:text-[var(--bad)] cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </Badge>
                  ))
                )}
              </div>
            </Panel>

            <Panel className="p-5 flex flex-col gap-3">
              <h3 className="text-sm font-semibold flex items-center gap-2">
                <Mail className="h-4 w-4 text-[var(--ac)]" />
                Verification code inbox (Email OTP)
              </h3>
              <form onSubmit={createInbox} className="flex gap-2">
                <Input
                  type="email"
                  required
                  placeholder="verify@yourdomain.com"
                  value={inboxEmail}
                  onChange={(e) => setInboxEmail(e.target.value)}
                />
                <Button type="submit" size="sm" variant="primary" disabled={busy}>
                  Create
                </Button>
              </form>
              {createdWebhookUrl ? (
                <div className="rounded-md border border-[var(--ac)] bg-[var(--bg)] p-2.5 text-[11px] flex items-center justify-between gap-2">
                  <span className="font-mono break-all text-[var(--tx)]">{createdWebhookUrl}</span>
                  <Button size="sm" variant="ghost" onClick={() => void copyWebhook()}>
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ) : null}
              <div className="flex flex-wrap gap-1.5">
                {(data?.verificationInboxes.length ?? 0) === 0 ? (
                  <span className="text-xs text-[var(--tx3)]">No verification inboxes yet.</span>
                ) : (
                  data?.verificationInboxes.map((inbox) => (
                    <Badge key={inbox.id} tone="neutral">
                      {inbox.inboxAddress}
                      <button
                        type="button"
                        aria-label={`Delete ${inbox.inboxAddress}`}
                        disabled={busy}
                        onClick={() =>
                          setPendingDelete({
                            path: `/v1/cockpit/verification-inboxes/${inbox.id}`,
                            title: `Remove verification inbox "${inbox.inboxAddress}"?`,
                            successText: `Removed inbox ${inbox.inboxAddress}.`,
                          })
                        }
                        className="ml-1 text-[var(--tx3)] hover:text-[var(--bad)] cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </Badge>
                  ))
                )}
              </div>
            </Panel>
          </div>
        </div>
      ) : null}

      {/* TAB 4: RULES & SOPS */}
      {!loading && tab === 'rules' ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <Panel className="p-5 flex flex-col gap-4 self-start">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Scale className="h-4 w-4 text-[var(--ac)]" />
                Custom deterministic policy rules
              </h2>
              <p className="text-xs text-[var(--tx2)] mt-0.5">
                Force specific request kinds or domains to Owner, Specialist, or hard-deny.
              </p>
            </div>
            <form onSubmit={addRule} className="grid grid-cols-2 gap-2.5">
              <Input
                required
                minLength={2}
                placeholder="Rule name (e.g. Stripe always Owner)"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                className="col-span-2"
              />
              <Select value={ruleKind} onChange={(e) => setRuleKind(e.target.value)}>
                <option value="">Any request kind</option>
                <option value="approval">Approval</option>
                <option value="login_required">Login / 2FA</option>
                <option value="human_task">Human task</option>
                <option value="blocker">Blocker</option>
                <option value="clarification">Clarification</option>
                <option value="refusal">Agent refusal</option>
              </Select>
              <Input
                placeholder="Domains (comma separated, e.g. stripe.com)"
                value={ruleDomain}
                onChange={(e) => setRuleDomain(e.target.value)}
              />
              <Select
                value={ruleEffect}
                onChange={(e) =>
                  setRuleEffect(e.target.value as 'force_owner' | 'force_specialist' | 'deny')
                }
                className="col-span-2"
              >
                <option value="force_owner">Require Owner approval</option>
                <option value="force_specialist">Require Human Specialist or Owner</option>
                <option value="deny">Hard deny (uphold refusal immediately)</option>
              </Select>
              <Button type="submit" size="sm" variant="primary" className="col-span-2" disabled={busy}>
                <Plus className="h-3.5 w-3.5" />
                Add policy rule
              </Button>
            </form>

            <div className="space-y-2 pt-2 border-t border-[var(--ln)]">
              {(data?.policy.rules.length ?? 0) === 0 ? (
                <div className="text-xs text-[var(--tx3)]">No custom rules configured yet.</div>
              ) : (
                data?.policy.rules.map((r) => (
                  <div
                    key={r.id}
                    className="rounded-md border border-[var(--ln)] bg-[var(--bg)] px-3 py-2.5 text-xs flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-[var(--tx)]">{r.name}</div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1">
                        <Badge tone={r.action.hardDeny ? 'bad' : 'accent'}>
                          {r.action.hardDeny
                            ? 'Hard deny'
                            : r.action.forceMinTier
                              ? formatTierLabel(r.action.forceMinTier)
                              : 'Custom'}
                        </Badge>
                        {r.match.kinds?.map((k) => (
                          <Badge key={k} tone="neutral">
                            {formatKindLabel(k)}
                          </Badge>
                        ))}
                        {r.match.domains?.map((dom) => (
                          <Badge key={dom} tone="neutral">
                            {dom}
                          </Badge>
                        ))}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Delete ${r.name}`}
                      disabled={busy}
                      onClick={() =>
                        setPendingDelete({
                          path: `/v1/cockpit/rules/${r.id}`,
                          title: `Delete policy rule "${r.name}"?`,
                          successText: `Deleted rule ${r.name}.`,
                        })
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))
              )}
            </div>
          </Panel>

          <Panel className="p-5 flex flex-col gap-4 self-start">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <FileText className="h-4 w-4 text-[var(--ac)]" />
                Standing SOPs (Tier 1 HQ Supervisor)
              </h2>
              <p className="text-xs text-[var(--tx2)] mt-0.5">
                Pre-approved guidance and preferences the HQ Supervisor uses to unblock agents fast.
              </p>
            </div>
            <form onSubmit={addSop} className="flex flex-col gap-2.5">
              {sopTemplates.length > 0 ? (
                <div className="flex flex-col gap-1.5 pb-2 border-b border-[var(--ln)]">
                  <span className="text-[11px] font-medium text-[var(--tx3)]">
                    One-click starter SOP templates
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {sopTemplates.map((tpl) => {
                      const alreadyAdded = data?.standingSops.some((s) => s.slug === tpl.slug);
                      return (
                        <button
                          key={tpl.slug}
                          type="button"
                          disabled={busy || alreadyAdded}
                          onClick={() => void installSopTemplate(tpl)}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--ln2)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--tx2)] hover:text-[var(--tx)] hover:border-[var(--ac)] disabled:opacity-45 cursor-pointer"
                        >
                          <Plus className="h-3 w-3 text-[var(--ac)]" />
                          {tpl.title}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
              <Input
                required
                minLength={2}
                placeholder="SOP title (e.g. Routine analytics exports)"
                value={sopTitle}
                onChange={(e) => setSopTitle(e.target.value)}
              />
              <TextArea
                required
                minLength={5}
                rows={4}
                placeholder="Rules and context the HQ Supervisor may use to unblock workers automatically."
                value={sopBody}
                onChange={(e) => setSopBody(e.target.value)}
              />
              <Button type="submit" size="sm" variant="primary" className="self-start" disabled={busy}>
                <Plus className="h-3.5 w-3.5" />
                Add standing SOP
              </Button>
            </form>

            <div className="space-y-2 pt-2 border-t border-[var(--ln)]">
              {(data?.standingSops.length ?? 0) === 0 ? (
                <div className="text-xs text-[var(--tx3)]">No standing SOPs configured yet.</div>
              ) : (
                data?.standingSops.map((s) => (
                  <div
                    key={s.id}
                    className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3 text-xs flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-[var(--tx)]">{s.title}</div>
                      <div className="text-[var(--tx2)] mt-1 whitespace-pre-wrap line-clamp-3">
                        {s.bodyMarkdown}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Delete ${s.title}`}
                      disabled={busy}
                      onClick={() =>
                        setPendingDelete({
                          path: `/v1/cockpit/sops/${s.id}`,
                          title: `Delete SOP "${s.title}"?`,
                          successText: `Deleted SOP ${s.title}.`,
                        })
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))
              )}
            </div>
          </Panel>
        </div>
      ) : null}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        onConfirm={() => void executePendingDelete()}
        title={pendingDelete?.title ?? 'Confirm delete'}
        description="This configuration will be removed immediately."
        confirmLabel="Delete"
        danger
        busy={busy}
      />
    </CockpitShell>
  );
}
