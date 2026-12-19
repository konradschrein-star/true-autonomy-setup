'use client';

import {
  Check,
  CreditCard,
  KeyRound,
  Mail,
  Moon,
  Plus,
  Scale,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CockpitShell } from '@/components/cockpit-shell';
import { Badge, Button, Field, Input, Panel, Select, TextArea } from '@/components/ui';
import { apiRequest } from '@/lib/api';

interface PolicyRuleItem {
  id: string;
  name: string;
  priority: number;
  enabled: boolean;
  match: {
    kinds?: string[];
    domainContains?: string;
  };
  action: {
    forceTier?: 'hq_agent' | 'specialist' | 'owner';
    deny?: boolean;
  };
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

const WEEKDAYS = [
  { id: 0, label: 'Sun' },
  { id: 1, label: 'Mon' },
  { id: 2, label: 'Tue' },
  { id: 3, label: 'Wed' },
  { id: 4, label: 'Thu' },
  { id: 5, label: 'Fri' },
  { id: 6, label: 'Sat' },
];

function splitCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function PoliciesPage() {
  const [data, setData] = useState<SettingsPayload | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ text: string; tone: 'good' | 'bad' } | null>(null);
  const [busy, setBusy] = useState(false);

  // Policy & Off-Hours state
  const [ownerDisplayName, setOwnerDisplayName] = useState('Owner');
  const [hqEnabled, setHqEnabled] = useState(true);
  const [hqCanActOnScreen, setHqCanActOnScreen] = useState(false);
  const [hqCanBlindFillVault, setHqCanBlindFillVault] = useState(false);
  const [hqSingleCap, setHqSingleCap] = useState('0');
  const [hqDailyCap, setHqDailyCap] = useState('0');
  const [vaSingleCap, setVaSingleCap] = useState('5000');
  const [vaDailyCap, setVaDailyCap] = useState('20000');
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

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<SettingsPayload>('/v1/cockpit/settings');
      setData(res);
      setOwnerDisplayName(res.tenant.ownerDisplayName);
      setHqEnabled(res.policy.hqEnabled);
      setHqCanActOnScreen(res.policy.hqCanActOnScreen);
      setHqCanBlindFillVault(res.policy.hqCanBlindFillVault);
      setHqSingleCap(String(res.policy.hqSingleSpendCapCents));
      setHqDailyCap(String(res.policy.hqDailySpendCapCents));
      setVaSingleCap(String(res.policy.vaSingleSpendCapCents));
      setVaDailyCap(String(res.policy.vaDailySpendCapCents));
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
      setStatusMsg({
        text: err instanceof Error ? err.message : 'Unable to load settings',
        tone: 'bad',
      });
    }
  }, []);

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
    setStatusMsg(null);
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
          hqSingleSpendCapCents: Math.max(0, Number(hqSingleCap) || 0),
          hqDailySpendCapCents: Math.max(0, Number(hqDailyCap) || 0),
          vaSingleSpendCapCents: Math.max(0, Number(vaSingleCap) || 0),
          vaDailySpendCapCents: Math.max(0, Number(vaDailyCap) || 0),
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
      setStatusMsg({ text: 'Saved deterministic Policy Gate and Off-Hours settings.', tone: 'good' });
      await load();
    } catch (err) {
      setStatusMsg({
        text: err instanceof Error ? err.message : 'Failed to save policy settings',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function saveVault(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatusMsg(null);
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
      setStatusMsg({
        text: 'Saved live Vault configuration. Payment cards remain permanently blocked.',
        tone: 'good',
      });
      await load();
    } catch (err) {
      setStatusMsg({
        text: err instanceof Error ? err.message : 'Failed to save vault config',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function testVaultConnection() {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{
        adapterKind: string;
        latencyMs: number;
        totalItems: number;
        blockedCards: number;
        permittedForOwner: number;
        permittedForHq: number;
      }>('/v1/cockpit/vault-config/test', { method: 'POST' });
      setStatusMsg({
        text: `Vault ok (${res.adapterKind}, ${res.latencyMs}ms): ${res.totalItems} items, ${res.blockedCards} cards blocked, ${res.permittedForHq} HQ-ready.`,
        tone: 'good',
      });
    } catch (err) {
      setStatusMsg({
        text: err instanceof Error ? err.message : 'Vault connection test failed',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function addBuiltInVaultItem(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatusMsg(null);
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
      setStatusMsg({ text: 'Added encrypted login item to built-in Vault.', tone: 'good' });
      await load();
    } catch (err) {
      setStatusMsg({
        text: err instanceof Error ? err.message : 'Failed to add vault item',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function createInbox(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatusMsg(null);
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
      setStatusMsg({ text: 'Created inbound verification email webhook.', tone: 'good' });
      await load();
    } catch (err) {
      setStatusMsg({
        text: err instanceof Error ? err.message : 'Failed to create inbox',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function addSop(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatusMsg(null);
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
      setStatusMsg({ text: 'Saved Standing SOP for HQ Supervisor.', tone: 'good' });
      await load();
    } catch (err) {
      setStatusMsg({
        text: err instanceof Error ? err.message : 'Failed to save SOP',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function addRule(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatusMsg(null);
    try {
      const action =
        ruleEffect === 'deny'
          ? { deny: true }
          : ruleEffect === 'force_specialist'
            ? { forceTier: 'specialist' as const }
            : { forceTier: 'owner' as const };
      await apiRequest('/v1/cockpit/rules', {
        method: 'POST',
        body: JSON.stringify({
          name: ruleName.trim(),
          priority: 100,
          match: {
            ...(ruleKind ? { kinds: [ruleKind] } : {}),
            ...(ruleDomain.trim() ? { domainContains: ruleDomain.trim() } : {}),
          },
          action,
        }),
      });
      setRuleName('');
      setRuleKind('');
      setRuleDomain('');
      setStatusMsg({ text: 'Added deterministic policy rule.', tone: 'good' });
      await load();
    } catch (err) {
      setStatusMsg({
        text: err instanceof Error ? err.message : 'Failed to add policy rule',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function deleteResource(path: string, successText: string) {
    setBusy(true);
    setStatusMsg(null);
    try {
      await apiRequest(path, { method: 'DELETE' });
      setStatusMsg({ text: successText, tone: 'good' });
      await load();
    } catch (err) {
      setStatusMsg({
        text: err instanceof Error ? err.message : 'Delete failed',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <CockpitShell>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold tracking-[-0.02em]">Policies, vault, and off-hours</h1>
          <p className="text-xs text-[var(--tx2)]">
            Deterministic rules evaluated before any AI acts, live Bitwarden login broker, and verification OTPs
          </p>
        </div>
        {statusMsg ? <Badge tone={statusMsg.tone}>{statusMsg.text}</Badge> : null}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Panel className="p-5">
          <h2 className="text-sm font-semibold mb-3 flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[var(--ac)]" />
            Owner facade, spend ceilings, and off-hours
          </h2>
          <form onSubmit={savePolicy} className="flex flex-col gap-3">
            <Field
              label="Owner display name"
              hint="Shown to all external worker agents on MCP tools and replies."
            >
              <Input value={ownerDisplayName} onChange={(e) => setOwnerDisplayName(e.target.value)} />
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field label="HQ single cap (cents)">
                <Input
                  type="number"
                  min={0}
                  className="tabular-nums"
                  value={hqSingleCap}
                  onChange={(e) => setHqSingleCap(e.target.value)}
                />
              </Field>
              <Field label="HQ 24h rolling cap (cents)">
                <Input
                  type="number"
                  min={0}
                  className="tabular-nums"
                  value={hqDailyCap}
                  onChange={(e) => setHqDailyCap(e.target.value)}
                />
              </Field>
              <Field label="VA single cap (cents)">
                <Input
                  type="number"
                  min={0}
                  className="tabular-nums"
                  value={vaSingleCap}
                  onChange={(e) => setVaSingleCap(e.target.value)}
                />
              </Field>
              <Field label="VA 24h rolling cap (cents)">
                <Input
                  type="number"
                  min={0}
                  className="tabular-nums"
                  value={vaDailyCap}
                  onChange={(e) => setVaDailyCap(e.target.value)}
                />
              </Field>
            </div>

            <div className="flex flex-col gap-2 text-xs pt-1">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={hqEnabled}
                  onChange={(e) => setHqEnabled(e.target.checked)}
                />
                Enable Tier 1 HQ Supervisor
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={hqCanActOnScreen}
                  onChange={(e) => setHqCanActOnScreen(e.target.checked)}
                />
                Allow HQ Supervisor to act directly on shared remote screens (non-CAPTCHA)
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={hqCanBlindFillVault}
                  onChange={(e) => setHqCanBlindFillVault(e.target.checked)}
                />
                Allow privileged HQ Supervisor scoped Blind-Fill logins
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowUnmanagedVa}
                  onChange={(e) => setAllowUnmanagedVa(e.target.checked)}
                />
                Allow unmanaged external remote links (NoMachine) for Vetted Contractors
              </label>
            </div>

            <Field
              label="Allowed noVNC RFB hosts or CIDRs (comma separated)"
              hint="SSRF allowlist for managed noVNC proxy targets (e.g. 127.0.0.1, ::1, 100.64.0.0/10)."
            >
              <Input
                value={allowedRfbHosts}
                onChange={(e) => setAllowedRfbHosts(e.target.value)}
                placeholder="127.0.0.1, ::1, 100.64.0.0/10"
                className="font-mono text-xs"
              />
            </Field>

            <div className="pt-3 border-t border-[var(--ln)] flex flex-col gap-2.5">
              <div className="text-xs font-medium flex items-center gap-1.5">
                <Moon className="h-3.5 w-3.5 text-[var(--ac)]" />
                Owner off-hours window
              </div>
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={offHoursEnabled}
                  onChange={(e) => setOffHoursEnabled(e.target.checked)}
                />
                Enable off-hours schedule (non-critical interrupts queue silently)
              </label>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAYS.map((day) => {
                  const active = offHoursDays.includes(day.id);
                  return (
                    <button
                      key={day.id}
                      type="button"
                      onClick={() => toggleOffHoursDay(day.id)}
                      className={`px-2 py-1 rounded text-[11px] border cursor-pointer ${
                        active
                          ? 'border-[var(--ac)] bg-[var(--s2)] text-[var(--tx)]'
                          : 'border-[var(--ln)] bg-[var(--bg)] text-[var(--tx3)]'
                      }`}
                    >
                      {day.label}
                    </button>
                  );
                })}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Field label="Timezone">
                  <Input value={offHoursTz} onChange={(e) => setOffHoursTz(e.target.value)} />
                </Field>
                <Field label="Start (HH:MM)">
                  <Input
                    className="tabular-nums"
                    value={offHoursStart}
                    onChange={(e) => setOffHoursStart(e.target.value)}
                  />
                </Field>
                <Field label="End (HH:MM)">
                  <Input
                    className="tabular-nums"
                    value={offHoursEnd}
                    onChange={(e) => setOffHoursEnd(e.target.value)}
                  />
                </Field>
              </div>
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={strictSleep}
                  onChange={(e) => setStrictSleep(e.target.checked)}
                />
                Strict sleep (block even critical Bark rings during off-hours)
              </label>
            </div>

            <Button type="submit" variant="primary" size="sm" className="self-start" disabled={busy}>
              <Check className="h-3.5 w-3.5" />
              Save policy settings
            </Button>
          </form>
        </Panel>

        <Panel className="p-5 flex flex-col gap-5">
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-[var(--ac)]" />
                Login broker and Bitwarden vault
              </h2>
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
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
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
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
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

              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" variant="primary" size="sm" disabled={busy}>
                  Save vault config
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => void testVaultConnection()}
                >
                  Test vault connection
                </Button>
              </div>
            </form>
          </div>

          <div className="pt-4 border-t border-[var(--ln)]">
            <h3 className="text-xs font-semibold mb-2">Add login to built-in Vault</h3>
            <form onSubmit={addBuiltInVaultItem} className="grid grid-cols-2 gap-2">
              <Input
                required
                placeholder="Label (e.g. Google Work)"
                value={itemLabel}
                onChange={(e) => setItemLabel(e.target.value)}
              />
              <Input
                required
                placeholder="Domain (e.g. accounts.google.com)"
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
              <Button type="submit" size="sm" className="col-span-2" disabled={busy}>
                <Plus className="h-3.5 w-3.5" />
                Store encrypted login
              </Button>
            </form>
            {(data?.builtInVaultItems.length ?? 0) > 0 ? (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {data?.builtInVaultItems.map((it) => (
                  <Badge key={it.id} tone="neutral">
                    {it.label} ({it.domain})
                    <button
                      type="button"
                      aria-label={`Delete ${it.label}`}
                      disabled={busy}
                      onClick={() =>
                        void deleteResource(
                          `/v1/cockpit/vault-items/${it.id}`,
                          `Deleted vault item ${it.label}.`,
                        )
                      }
                      className="ml-1 text-[var(--tx3)] hover:text-[var(--bad)] cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>
        </Panel>

        <Panel className="p-5 flex flex-col gap-4">
          <div>
            <h2 className="text-sm font-semibold mb-3 flex items-center gap-2">
              <Mail className="h-4 w-4 text-[var(--ac)]" />
              Verification code inbox (email OTPs)
            </h2>
            <form onSubmit={createInbox} className="flex gap-2 mb-3">
              <Input
                type="email"
                required
                placeholder="verify@yourdomain.com"
                value={inboxEmail}
                onChange={(e) => setInboxEmail(e.target.value)}
              />
              <Button type="submit" size="sm" variant="primary" disabled={busy}>
                Create webhook
              </Button>
            </form>
            {createdWebhookUrl ? (
              <div className="rounded-md border border-[var(--ac)] bg-[var(--bg)] p-2.5 text-[11px] font-mono break-all mb-3">
                Forward verification emails to: {createdWebhookUrl}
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
                        void deleteResource(
                          `/v1/cockpit/verification-inboxes/${inbox.id}`,
                          `Removed inbox ${inbox.inboxAddress}.`,
                        )
                      }
                      className="ml-1 text-[var(--tx3)] hover:text-[var(--bad)] cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </Badge>
                ))
              )}
            </div>
          </div>

          <div className="pt-4 border-t border-[var(--ln)]">
            <h2 className="text-sm font-semibold mb-3 flex items-center gap-2">
              <Scale className="h-4 w-4 text-[var(--ac)]" />
              Custom deterministic policy rules
            </h2>
            <form onSubmit={addRule} className="grid grid-cols-2 gap-2 mb-3">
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
                <option value="approval">approval</option>
                <option value="login_required">login_required</option>
                <option value="human_task">human_task</option>
                <option value="blocker">blocker</option>
                <option value="clarification">clarification</option>
                <option value="refusal">refusal</option>
              </Select>
              <Input
                placeholder="Domain contains (optional)"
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
                <option value="deny">Hard deny (refusal_upheld)</option>
              </Select>
              <Button type="submit" size="sm" variant="secondary" className="col-span-2" disabled={busy}>
                <Plus className="h-3.5 w-3.5" />
                Add policy rule
              </Button>
            </form>
            <div className="space-y-1.5">
              {(data?.policy.rules.length ?? 0) === 0 ? (
                <div className="text-xs text-[var(--tx3)]">No custom rules configured.</div>
              ) : (
                data?.policy.rules.map((r) => (
                  <div
                    key={r.id}
                    className="rounded border border-[var(--ln)] bg-[var(--bg)] px-2.5 py-2 text-xs flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="font-medium">{r.name}</span>{' '}
                      <span className="text-[var(--tx3)]">
                        ({r.action.deny ? 'deny' : r.action.forceTier ? `min: ${r.action.forceTier}` : 'custom'})
                      </span>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Delete ${r.name}`}
                      disabled={busy}
                      onClick={() =>
                        void deleteResource(`/v1/cockpit/rules/${r.id}`, `Deleted rule ${r.name}.`)
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))
              )}
            </div>
          </div>
        </Panel>

        <Panel className="p-5">
          <h2 className="text-sm font-semibold mb-3">Standing SOPs (Tier 1 HQ Supervisor)</h2>
          <form onSubmit={addSop} className="flex flex-col gap-2.5 mb-3">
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
              rows={3}
              placeholder="Rules and context the HQ Supervisor may use to unblock workers automatically."
              value={sopBody}
              onChange={(e) => setSopBody(e.target.value)}
            />
            <Button type="submit" size="sm" variant="secondary" className="self-start" disabled={busy}>
              <Plus className="h-3.5 w-3.5" />
              Add SOP
            </Button>
          </form>
          <div className="space-y-2">
            {data?.standingSops.map((s) => (
              <div
                key={s.id}
                className="rounded border border-[var(--ln)] bg-[var(--bg)] p-2.5 text-xs flex items-start justify-between gap-2"
              >
                <div>
                  <div className="font-medium">{s.title}</div>
                  <div className="text-[var(--tx2)] mt-0.5 line-clamp-2">{s.bodyMarkdown}</div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Delete ${s.title}`}
                  disabled={busy}
                  onClick={() =>
                    void deleteResource(`/v1/cockpit/sops/${s.id}`, `Deleted SOP ${s.title}.`)
                  }
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </CockpitShell>
  );
}
