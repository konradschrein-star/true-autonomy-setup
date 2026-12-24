'use client';

import clsx from 'clsx';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  CreditCard,
  FileText,
  KeyRound,
  Mail,
  Moon,
  Plus,
  Scale,
  Shield,
  SlidersHorizontal,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useToast } from '@/components/toast';
import { Badge, Button, Field, Input, Panel, Select, Switch, Tabs, TextArea } from '@/components/ui';
import { apiRequest } from '@/lib/api';
import { centsToDollarsInput, dollarsInputToCents } from '@/lib/format';

export interface QuickSettingsSnapshot {
  tenant: {
    id: string;
    name: string;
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
    hqScreenSimpleHumanTasks?: boolean;
    hqSingleSpendCapCents: number;
    hqDailySpendCapCents: number;
    vaSingleSpendCapCents: number;
    vaDailySpendCapCents: number;
    allowUnmanagedLinksForVa: boolean;
    allowedRfbHosts?: string[];
    rules: {
      id: string;
      name: string;
      enabled: boolean;
      match: { kinds?: string[]; domains?: string[] };
      action: { forceMinTier?: string; hardDeny?: boolean };
    }[];
  };
  hqConfig: {
    adapterKind: 'model_api' | 'external_runner';
    provider: string;
    endpointUrl: string;
    modelName: string;
  } | null;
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
    allowHqAutologin?: boolean;
    humanOnly: boolean;
  }[];
  verificationInboxes: { id: string; inboxAddress: string }[];
  standingSops: { id: string; slug: string; title: string; bodyMarkdown: string }[];
  specialists: {
    id: string;
    displayName: string;
    email: string;
    trustTier: string;
    skills: string[];
    maxSpendCents: number;
  }[];
  channels: { id: string; kind: string; label: string; routingRole: string; enabled: boolean }[];
  apiKeys: { id: string; label: string; keyPrefix: string }[];
  agentsMdSnippet?: string;
}

export interface SopTemplateItem {
  slug: string;
  title: string;
  bodyMarkdown: string;
  tags: string[];
}

const WEEKDAYS = [
  { id: 0, label: 'Sun' },
  { id: 1, label: 'Mon' },
  { id: 2, label: 'Tue' },
  { id: 3, label: 'Wed' },
  { id: 4, label: 'Thu' },
  { id: 5, label: 'Fri' },
  { id: 6, label: 'Sat' },
];

const TIMEZONES = [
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

export function QuickGuardrailsAdvanced({
  settings,
  sopTemplates,
  onSaved,
}: {
  settings: QuickSettingsSnapshot;
  sopTemplates: SopTemplateItem[];
  onSaved: () => Promise<void>;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [subTab, setSubTab] = useState<'caps' | 'offhours' | 'rules'>('caps');
  const [busy, setBusy] = useState(false);

  const [hqEnabled, setHqEnabled] = useState(settings.policy.hqEnabled);
  const [hqCanActOnScreen, setHqCanActOnScreen] = useState(settings.policy.hqCanActOnScreen);
  const [hqCanBlindFillVault, setHqCanBlindFillVault] = useState(
    settings.policy.hqCanBlindFillVault,
  );
  const [hqScreenSimpleHumanTasks, setHqScreenSimpleHumanTasks] = useState(
    Boolean(settings.policy.hqScreenSimpleHumanTasks),
  );
  const [allowUnmanagedVa, setAllowUnmanagedVa] = useState(
    settings.policy.allowUnmanagedLinksForVa,
  );
  const [hqSingleDollars, setHqSingleDollars] = useState(
    centsToDollarsInput(settings.policy.hqSingleSpendCapCents),
  );
  const [hqDailyDollars, setHqDailyDollars] = useState(
    centsToDollarsInput(settings.policy.hqDailySpendCapCents),
  );
  const [vaSingleDollars, setVaSingleDollars] = useState(
    centsToDollarsInput(settings.policy.vaSingleSpendCapCents),
  );
  const [vaDailyDollars, setVaDailyDollars] = useState(
    centsToDollarsInput(settings.policy.vaDailySpendCapCents),
  );
  const [allowedRfbHosts, setAllowedRfbHosts] = useState(
    (settings.policy.allowedRfbHosts ?? []).join(', '),
  );

  const oh = settings.tenant.offHoursConfig;
  const [offHoursEnabled, setOffHoursEnabled] = useState(Boolean(oh.enabled));
  const [offHoursTz, setOffHoursTz] = useState(oh.timezone || 'Europe/Berlin');
  const [offHoursDays, setOffHoursDays] = useState<number[]>(
    oh.windows[0]?.days && oh.windows[0].days.length > 0
      ? oh.windows[0].days
      : [0, 1, 2, 3, 4, 5, 6],
  );
  const [offHoursStart, setOffHoursStart] = useState(oh.windows[0]?.startHHMM ?? '22:00');
  const [offHoursEnd, setOffHoursEnd] = useState(oh.windows[0]?.endHHMM ?? '08:00');
  const [strictSleep, setStrictSleep] = useState(Boolean(oh.strictSleep));

  const [ruleName, setRuleName] = useState('');
  const [ruleKind, setRuleKind] = useState('');
  const [ruleDomain, setRuleDomain] = useState('');
  const [ruleEffect, setRuleEffect] = useState<'force_owner' | 'force_specialist' | 'deny'>(
    'force_owner',
  );

  const [sopTitle, setSopTitle] = useState('');
  const [sopBody, setSopBody] = useState('');

  useEffect(() => {
    setHqEnabled(settings.policy.hqEnabled);
    setHqCanActOnScreen(settings.policy.hqCanActOnScreen);
    setHqCanBlindFillVault(settings.policy.hqCanBlindFillVault);
    setHqScreenSimpleHumanTasks(Boolean(settings.policy.hqScreenSimpleHumanTasks));
    setAllowUnmanagedVa(settings.policy.allowUnmanagedLinksForVa);
    setHqSingleDollars(centsToDollarsInput(settings.policy.hqSingleSpendCapCents));
    setHqDailyDollars(centsToDollarsInput(settings.policy.hqDailySpendCapCents));
    setVaSingleDollars(centsToDollarsInput(settings.policy.vaSingleSpendCapCents));
    setVaDailyDollars(centsToDollarsInput(settings.policy.vaDailySpendCapCents));
    setAllowedRfbHosts((settings.policy.allowedRfbHosts ?? []).join(', '));

    const nextOh = settings.tenant.offHoursConfig;
    setOffHoursEnabled(Boolean(nextOh.enabled));
    setOffHoursTz(nextOh.timezone || 'Europe/Berlin');
    setOffHoursDays(
      nextOh.windows[0]?.days && nextOh.windows[0].days.length > 0
        ? nextOh.windows[0].days
        : [0, 1, 2, 3, 4, 5, 6],
    );
    setOffHoursStart(nextOh.windows[0]?.startHHMM ?? '22:00');
    setOffHoursEnd(nextOh.windows[0]?.endHHMM ?? '08:00');
    setStrictSleep(Boolean(nextOh.strictSleep));
  }, [settings]);

  function toggleDay(day: number) {
    setOffHoursDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort((a, b) => a - b),
    );
  }

  async function savePolicyAndOffHours(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const extraWindows = (settings.tenant.offHoursConfig.windows ?? []).slice(1);
      const activeDays = offHoursDays.length > 0 ? offHoursDays : [0, 1, 2, 3, 4, 5, 6];
      await apiRequest('/v1/cockpit/policy', {
        method: 'PATCH',
        body: JSON.stringify({
          ownerDisplayName: settings.tenant.ownerDisplayName,
          hqEnabled,
          hqCanActOnScreen,
          hqCanBlindFillVault,
          hqScreenSimpleHumanTasks,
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
      toast.success('Guardrails & schedule updated', 'Deterministic Policy Gate updated live.');
      await onSaved();
    } catch (err) {
      toast.error('Failed to save guardrails', err instanceof Error ? err.message : undefined);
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
      await onSaved();
    } catch (err) {
      toast.error('Failed to add policy rule', err instanceof Error ? err.message : undefined);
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
          title: sopTitle.trim(),
          bodyMarkdown: sopBody.trim(),
        }),
      });
      setSopTitle('');
      setSopBody('');
      toast.success('Standing SOP saved for Tier 1 HQ.');
      await onSaved();
    } catch (err) {
      toast.error('Failed to save SOP', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function installTemplate(tpl: SopTemplateItem) {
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
      await onSaved();
    } catch (err) {
      toast.error('Unable to install SOP', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel className="overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--s2)] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <SlidersHorizontal className="h-4 w-4 text-[var(--ac)] shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[var(--tx)]">
              Customize guardrails, off-hours, rules & SOPs
            </div>
            <div className="text-[11px] text-[var(--tx3)] truncate">
              Fine-tune spend caps, VA Cost-Shield, sleep hours, custom routing rules, and standing
              SOPs right here
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Badge tone="neutral" className="tabular-nums hidden sm:inline-flex">
            {settings.policy.rules.length} rules | {settings.standingSops.length} SOPs
          </Badge>
          {open ? (
            <ChevronUp className="h-4 w-4 text-[var(--tx3)]" />
          ) : (
            <ChevronDown className="h-4 w-4 text-[var(--tx3)]" />
          )}
        </div>
      </button>

      {open ? (
        <div className="px-5 pb-5 pt-2 border-t border-[var(--ln)] flex flex-col gap-4">
          <Tabs<'caps' | 'offhours' | 'rules'>
            value={subTab}
            onChange={setSubTab}
            tabs={[
              { id: 'caps', label: 'Spend caps & toggles' },
              { id: 'offhours', label: 'Off-hours & sleep' },
              {
                id: 'rules',
                label: 'Rules & SOPs',
                count: settings.policy.rules.length + settings.standingSops.length,
              },
            ]}
          />

          {subTab === 'caps' ? (
            <form onSubmit={savePolicyAndOffHours} className="flex flex-col gap-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <Field label="HQ single action cap ($)">
                  <Input
                    value={hqSingleDollars}
                    onChange={(e) => setHqSingleDollars(e.target.value)}
                    className="tabular-nums"
                  />
                </Field>
                <Field label="HQ 24h rolling cap ($)">
                  <Input
                    value={hqDailyDollars}
                    onChange={(e) => setHqDailyDollars(e.target.value)}
                    className="tabular-nums"
                  />
                </Field>
                <Field label="VA single action cap ($)">
                  <Input
                    value={vaSingleDollars}
                    onChange={(e) => setVaSingleDollars(e.target.value)}
                    className="tabular-nums"
                  />
                </Field>
                <Field label="VA 24h rolling cap ($)">
                  <Input
                    value={vaDailyDollars}
                    onChange={(e) => setVaDailyDollars(e.target.value)}
                    className="tabular-nums"
                  />
                </Field>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3.5">
                <Switch
                  checked={hqEnabled}
                  onChange={setHqEnabled}
                  label="Enable Tier 1 HQ Supervisor"
                  description="Allow HQ AI or Just Act fast-path to resolve routine escalations."
                />
                <Switch
                  checked={hqScreenSimpleHumanTasks}
                  onChange={setHqScreenSimpleHumanTasks}
                  label="VA Cost-Shield (screen simple tasks with HQ first)"
                  description="Let small models handle simple tasks while keeping CAPTCHAs strictly human-only."
                />
                <Switch
                  checked={hqCanActOnScreen}
                  onChange={setHqCanActOnScreen}
                  label="Allow HQ to act on shared screen"
                  description="Permits HQ computer-use on isolated noVNC sessions."
                />
                <Switch
                  checked={hqCanBlindFillVault}
                  onChange={setHqCanBlindFillVault}
                  label="Allow HQ scoped Vault Blind-Fill"
                  description="Server-side login injection for non-human-only domains; payment cards stay blocked."
                />
                <Switch
                  checked={allowUnmanagedVa}
                  onChange={setAllowUnmanagedVa}
                  label="Allow external/unmanaged remote links for VAs"
                  description="Allow Tailscale/NoMachine/RustDesk URLs in addition to managed noVNC."
                />
              </div>

              <Field
                label="Allowed noVNC RFB hosts (comma-separated)"
                hint="Optional SSRF allowlist for remote browser hosts (e.g. 127.0.0.1, 100.74.9.78)."
              >
                <Input
                  value={allowedRfbHosts}
                  onChange={(e) => setAllowedRfbHosts(e.target.value)}
                  placeholder="127.0.0.1, localhost"
                />
              </Field>

              <div>
                <Button type="submit" size="sm" variant="primary" disabled={busy}>
                  <Shield className="h-3.5 w-3.5" />
                  Save guardrails
                </Button>
              </div>
            </form>
          ) : null}

          {subTab === 'offhours' ? (
            <form onSubmit={savePolicyAndOffHours} className="flex flex-col gap-4">
              <div className="flex flex-col gap-3 rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3.5">
                <Switch
                  checked={offHoursEnabled}
                  onChange={setOffHoursEnabled}
                  label="Enable Owner off-hours schedule"
                  description="Pause non-critical Owner interruptions while you are away or sleeping."
                />
                <Switch
                  checked={strictSleep}
                  onChange={setStrictSleep}
                  label="Strict sleep mode"
                  description="Queue even high-urgency notifications until your window ends (critical Kill Switch / emergencies still route)."
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Field label="Timezone">
                  <Select value={offHoursTz} onChange={(e) => setOffHoursTz(e.target.value)}>
                    {TIMEZONES.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Start time (HH:MM)">
                  <Input
                    value={offHoursStart}
                    onChange={(e) => setOffHoursStart(e.target.value)}
                    placeholder="22:00"
                    className="tabular-nums"
                  />
                </Field>
                <Field label="End time (HH:MM)">
                  <Input
                    value={offHoursEnd}
                    onChange={(e) => setOffHoursEnd(e.target.value)}
                    placeholder="08:00"
                    className="tabular-nums"
                  />
                </Field>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {WEEKDAYS.map((d) => {
                  const active = offHoursDays.includes(d.id);
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => toggleDay(d.id)}
                      className={clsx(
                        'h-8 px-3 rounded-md border text-xs font-medium cursor-pointer transition-colors',
                        active
                          ? 'border-[var(--ac)] bg-[var(--s2)] text-[var(--tx)]'
                          : 'border-[var(--ln)] bg-[var(--bg)] text-[var(--tx3)] hover:text-[var(--tx)]',
                      )}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>

              <div>
                <Button type="submit" size="sm" variant="primary" disabled={busy}>
                  <Moon className="h-3.5 w-3.5" />
                  Save off-hours schedule
                </Button>
              </div>
            </form>
          ) : null}

          {subTab === 'rules' ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Custom Routing Rules */}
              <div className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-4 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold flex items-center gap-1.5">
                    <Scale className="h-3.5 w-3.5 text-[var(--ac)]" />
                    Deterministic routing rules
                  </span>
                  <Badge tone="neutral" className="tabular-nums">
                    {settings.policy.rules.length} active
                  </Badge>
                </div>
                <form onSubmit={addRule} className="flex flex-col gap-2">
                  <Input
                    required
                    placeholder="Rule name (e.g. Force Owner on Stripe billing)"
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <Select value={ruleKind} onChange={(e) => setRuleKind(e.target.value)}>
                      <option value="">Any kind</option>
                      <option value="approval">Approval</option>
                      <option value="login_required">Login required</option>
                      <option value="human_task">Human task</option>
                      <option value="blocker">Blocker</option>
                      <option value="refusal">Refusal</option>
                    </Select>
                    <Input
                      placeholder="Domains (stripe.com)"
                      value={ruleDomain}
                      onChange={(e) => setRuleDomain(e.target.value)}
                    />
                    <Select
                      value={ruleEffect}
                      onChange={(e) =>
                        setRuleEffect(e.target.value as 'force_owner' | 'force_specialist' | 'deny')
                      }
                    >
                      <option value="force_owner">Force Owner</option>
                      <option value="force_specialist">Force Specialist</option>
                      <option value="deny">Hard Deny</option>
                    </Select>
                  </div>
                  <div>
                    <Button type="submit" size="sm" variant="secondary" disabled={busy}>
                      <Plus className="h-3.5 w-3.5" />
                      Add rule
                    </Button>
                  </div>
                </form>

                {settings.policy.rules.length > 0 ? (
                  <div className="flex flex-col gap-1.5 pt-2 border-t border-[var(--ln)]">
                    {settings.policy.rules.map((r) => (
                      <div
                        key={r.id}
                        className="text-[11px] flex items-center justify-between gap-2 text-[var(--tx2)]"
                      >
                        <span className="truncate font-medium text-[var(--tx)]">{r.name}</span>
                        <Badge tone={r.action.hardDeny ? 'bad' : 'accent'}>
                          {r.action.hardDeny ? 'Hard deny' : r.action.forceMinTier ?? 'Rule'}
                        </Badge>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>

              {/* Standing SOPs */}
              <div className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-4 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold flex items-center gap-1.5">
                    <FileText className="h-3.5 w-3.5 text-[var(--ac)]" />
                    Standing SOPs for Tier 1 HQ
                  </span>
                  <Badge tone="neutral" className="tabular-nums">
                    {settings.standingSops.length} saved
                  </Badge>
                </div>

                {sopTemplates.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {sopTemplates.slice(0, 4).map((tpl) => {
                      const exists = settings.standingSops.some((s) => s.slug === tpl.slug);
                      return (
                        <button
                          key={tpl.slug}
                          type="button"
                          disabled={busy || exists}
                          onClick={() => void installTemplate(tpl)}
                          className={clsx(
                            'inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] cursor-pointer transition-colors',
                            exists
                              ? 'border-[var(--good)] text-[var(--good)] opacity-80 cursor-default'
                              : 'border-[var(--ln2)] bg-[var(--s1)] text-[var(--tx2)] hover:text-[var(--tx)]',
                          )}
                        >
                          {exists ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
                          {tpl.title}
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                <form onSubmit={addSop} className="flex flex-col gap-2">
                  <Input
                    required
                    placeholder="SOP title (e.g. Deploy & staging approvals)"
                    value={sopTitle}
                    onChange={(e) => setSopTitle(e.target.value)}
                  />
                  <TextArea
                    required
                    rows={3}
                    placeholder="Instructions Tier 1 HQ follows when triaging matching escalations..."
                    value={sopBody}
                    onChange={(e) => setSopBody(e.target.value)}
                  />
                  <div>
                    <Button type="submit" size="sm" variant="secondary" disabled={busy}>
                      <Plus className="h-3.5 w-3.5" />
                      Save SOP
                    </Button>
                  </div>
                </form>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </Panel>
  );
}

export function QuickVaultPanel({
  settings,
  onSaved,
}: {
  settings: QuickSettingsSnapshot;
  onSaved: () => Promise<void>;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const [vaultAdapter, setVaultAdapter] = useState<'bitwarden_serve' | 'builtin_vault'>(
    settings.vaultConfig?.adapterKind ?? 'builtin_vault',
  );
  const [bwEndpoint, setBwEndpoint] = useState(
    settings.vaultConfig?.endpointUrl ?? 'http://127.0.0.1:8087',
  );
  const [bwSession, setBwSession] = useState('');
  const [vaultAccessMode, setVaultAccessMode] = useState<'allowlist' | 'all_except_excluded'>(
    settings.vaultConfig?.accessMode ?? 'all_except_excluded',
  );
  const [allowedDomains, setAllowedDomains] = useState(
    (settings.vaultConfig?.allowedDomains ?? []).join(', '),
  );
  const [excludedDomains, setExcludedDomains] = useState(
    (settings.vaultConfig?.excludedDomains ?? []).join(', '),
  );
  const [humanOnlyDomains, setHumanOnlyDomains] = useState(
    (settings.vaultConfig?.humanOnlyDomains ?? ['accounts.google.com']).join(', '),
  );

  const [itemLabel, setItemLabel] = useState('');
  const [itemDomain, setItemDomain] = useState('');
  const [itemUsername, setItemUsername] = useState('');
  const [itemPassword, setItemPassword] = useState('');
  const [itemTotp, setItemTotp] = useState('');

  const [inboxEmail, setInboxEmail] = useState('');
  const [createdWebhookUrl, setCreatedWebhookUrl] = useState<string | null>(null);

  useEffect(() => {
    if (settings.vaultConfig) {
      setVaultAdapter(settings.vaultConfig.adapterKind);
      setBwEndpoint(settings.vaultConfig.endpointUrl);
      setVaultAccessMode(settings.vaultConfig.accessMode);
      setAllowedDomains((settings.vaultConfig.allowedDomains ?? []).join(', '));
      setExcludedDomains((settings.vaultConfig.excludedDomains ?? []).join(', '));
      setHumanOnlyDomains((settings.vaultConfig.humanOnlyDomains ?? []).join(', '));
    }
  }, [settings.vaultConfig]);

  async function saveVault(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/v1/cockpit/vault-config', {
        method: 'PUT',
        body: JSON.stringify({
          adapterKind: vaultAdapter,
          endpointUrl: bwEndpoint.trim(),
          ...(bwSession.trim() ? { sessionSecret: bwSession.trim() } : {}),
          accessMode: vaultAccessMode,
          allowedDomains: splitCsv(allowedDomains),
          excludedDomains: splitCsv(excludedDomains),
          humanOnlyDomains: splitCsv(humanOnlyDomains),
        }),
      });
      setBwSession('');
      toast.success('Vault policy saved', 'Payment cards remain unconditionally hard-blocked.');
      await onSaved();
    } catch (err) {
      toast.error('Failed to save vault config', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function testVault() {
    setBusy(true);
    try {
      const res = await apiRequest<{
        latencyMs: number;
        totalItems: number;
        blockedCards: number;
        permittedForHq: number;
      }>('/v1/cockpit/vault-config/test', { method: 'POST' });
      toast.success(
        `Vault verified (${res.latencyMs}ms)`,
        `${res.totalItems} items, ${res.blockedCards} cards blocked, ${res.permittedForHq} HQ-ready.`,
      );
    } catch (err) {
      toast.error('Vault connection failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function addBuiltInLogin(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/v1/cockpit/vault-items', {
        method: 'POST',
        body: JSON.stringify({
          label: itemLabel.trim(),
          domain: itemDomain.trim(),
          username: itemUsername.trim(),
          password: itemPassword,
          totpSeed: itemTotp.trim() || undefined,
        }),
      });
      setItemLabel('');
      setItemDomain('');
      setItemUsername('');
      setItemPassword('');
      setItemTotp('');
      toast.success('Encrypted login stored in Built-In Vault.');
      await onSaved();
    } catch (err) {
      toast.error('Failed to store login', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function addVerificationInbox(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<{ inboundWebhookUrl: string }>(
        '/v1/cockpit/verification-inboxes',
        {
          method: 'POST',
          body: JSON.stringify({ inboxAddress: inboxEmail.trim() }),
        },
      );
      setCreatedWebhookUrl(res.inboundWebhookUrl);
      setInboxEmail('');
      toast.success('Verification email OTP inbox created.');
      await onSaved();
    } catch (err) {
      toast.error('Failed to create inbox', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function copyWebhook(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Copied inbound OTP webhook URL');
    } catch {
      toast.info('Copy the webhook URL manually.');
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      {/* Vault Adapter & Access Policy */}
      <Panel className="p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <KeyRound className="h-4 w-4 text-[var(--ac)]" />
            Zero-Knowledge Credential Vault
          </div>
          <Badge tone="good" className="inline-flex items-center gap-1">
            <CreditCard className="h-3 w-3" />
            Cards hard-blocked
          </Badge>
        </div>

        <form onSubmit={saveVault} className="flex flex-col gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Field label="Vault backend">
              <Select
                value={vaultAdapter}
                onChange={(e) =>
                  setVaultAdapter(e.target.value as 'bitwarden_serve' | 'builtin_vault')
                }
              >
                <option value="builtin_vault">Built-In Encrypted Vault</option>
                <option value="bitwarden_serve">Live Bitwarden (bw serve)</option>
              </Select>
            </Field>
            <Field label="Access mode">
              <Select
                value={vaultAccessMode}
                onChange={(e) =>
                  setVaultAccessMode(e.target.value as 'allowlist' | 'all_except_excluded')
                }
              >
                <option value="all_except_excluded">All logins except excluded</option>
                <option value="allowlist">Strict domain allowlist only</option>
              </Select>
            </Field>
          </div>

          {vaultAdapter === 'bitwarden_serve' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Field label="Bitwarden bw serve URL">
                <Input
                  required
                  value={bwEndpoint}
                  onChange={(e) => setBwEndpoint(e.target.value)}
                  placeholder="http://127.0.0.1:8087"
                />
              </Field>
              <Field label="BW_SESSION secret (encrypted)">
                <Input
                  type="password"
                  value={bwSession}
                  onChange={(e) => setBwSession(e.target.value)}
                  placeholder={
                    settings.vaultConfig?.hasSessionSecret ? 'Saved (leave blank to keep)' : 'Paste BW_SESSION'
                  }
                />
              </Field>
            </div>
          ) : null}

          <Field label="Human-only login domains (never HQ Blind-Fill)">
            <Input
              value={humanOnlyDomains}
              onChange={(e) => setHumanOnlyDomains(e.target.value)}
              placeholder="accounts.google.com, bank.example.com"
            />
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Field label="Excluded domains (never accessible)">
              <Input
                value={excludedDomains}
                onChange={(e) => setExcludedDomains(e.target.value)}
                placeholder="paypal.com, chase.com"
              />
            </Field>
            {vaultAccessMode === 'allowlist' ? (
              <Field label="Allowed domains">
                <Input
                  value={allowedDomains}
                  onChange={(e) => setAllowedDomains(e.target.value)}
                  placeholder="github.com, linear.app"
                />
              </Field>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" variant="primary" disabled={busy}>
              Save Vault policy
            </Button>
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void testVault()}>
              Test Vault connection
            </Button>
          </div>
        </form>
      </Panel>

      {/* Add Built-In Login + Verification Email OTP Inbox */}
      <div className="flex flex-col gap-5">
        <Panel className="p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-semibold">Add encrypted login item</div>
            <Badge tone="neutral" className="tabular-nums">
              {settings.builtInVaultItems.length} stored
            </Badge>
          </div>
          <form onSubmit={addBuiltInLogin} className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Input
              required
              placeholder="Label (e.g. GitHub Ops)"
              value={itemLabel}
              onChange={(e) => setItemLabel(e.target.value)}
            />
            <Input
              required
              placeholder="Domain (e.g. github.com)"
              value={itemDomain}
              onChange={(e) => setItemDomain(e.target.value)}
            />
            <Input
              required
              placeholder="Username / email"
              value={itemUsername}
              onChange={(e) => setItemUsername(e.target.value)}
            />
            <Input
              required
              type="password"
              placeholder="Password (AES-256-GCM)"
              value={itemPassword}
              onChange={(e) => setItemPassword(e.target.value)}
            />
            <Input
              placeholder="Optional TOTP secret / otpauth:// URI"
              value={itemTotp}
              onChange={(e) => setItemTotp(e.target.value)}
              className="sm:col-span-2"
            />
            <div className="sm:col-span-2">
              <Button type="submit" size="sm" variant="secondary" disabled={busy}>
                <Plus className="h-3.5 w-3.5" />
                Save login to Vault
              </Button>
            </div>
          </form>
        </Panel>

        <Panel className="p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Mail className="h-4 w-4 text-[var(--ac)]" />
              Verification Email OTP inbox
            </div>
            <Badge tone="neutral" className="tabular-nums">
              {settings.verificationInboxes.length} active
            </Badge>
          </div>
          <p className="text-xs text-[var(--tx2)]">
            Forward login code emails to this webhook so Blind-Fill can auto-type fresh 6-digit OTPs.
          </p>
          <form onSubmit={addVerificationInbox} className="flex gap-2">
            <Input
              required
              type="email"
              placeholder="verify@yourdomain.com"
              value={inboxEmail}
              onChange={(e) => setInboxEmail(e.target.value)}
            />
            <Button type="submit" size="sm" variant="secondary" disabled={busy}>
              Create inbox
            </Button>
          </form>
          {createdWebhookUrl ? (
            <div className="rounded-md border border-[var(--good)] bg-[var(--bg)] p-2.5 text-xs flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] break-all">{createdWebhookUrl}</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => void copyWebhook(createdWebhookUrl)}
              >
                <Copy className="h-3.5 w-3.5" />
              </Button>
            </div>
          ) : null}
        </Panel>
      </div>
    </div>
  );
}
