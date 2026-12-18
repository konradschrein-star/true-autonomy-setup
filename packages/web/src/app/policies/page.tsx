'use client';

import { Check, CreditCard, KeyRound, Mail, Moon, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CockpitShell } from '@/components/cockpit-shell';
import { Badge, Button, Field, Input, Panel, Select, TextArea } from '@/components/ui';
import { apiRequest } from '@/lib/api';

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
  };
  vaultConfig: {
    adapterKind: 'bitwarden_serve' | 'builtin_vault';
    endpointUrl: string;
    hasSessionSecret: boolean;
    accessMode: 'allowlist' | 'all_except_excluded';
    excludedFolders: string[];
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

export default function PoliciesPage() {
  const [data, setData] = useState<SettingsPayload | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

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
  const [offHoursEnabled, setOffHoursEnabled] = useState(false);
  const [offHoursTz, setOffHoursTz] = useState('Europe/Berlin');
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

  const load = useCallback(async () => {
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

    const oh = res.tenant.offHoursConfig;
    setOffHoursEnabled(Boolean(oh.enabled));
    setOffHoursTz(oh.timezone || 'Europe/Berlin');
    setOffHoursStart(oh.windows[0]?.startHHMM ?? '22:00');
    setOffHoursEnd(oh.windows[0]?.endHHMM ?? '08:00');
    setStrictSleep(Boolean(oh.strictSleep));

    if (res.vaultConfig) {
      setVaultAdapter(res.vaultConfig.adapterKind);
      setBwEndpoint(res.vaultConfig.endpointUrl);
      setVaultAccessMode(res.vaultConfig.accessMode);
      setHumanOnlyDomains(res.vaultConfig.humanOnlyDomains.join(', '));
      setExcludedDomains(res.vaultConfig.excludedDomains.join(', '));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function savePolicy(e: FormEvent) {
    e.preventDefault();
    await apiRequest('/v1/cockpit/policy', {
      method: 'PATCH',
      body: JSON.stringify({
        ownerDisplayName,
        hqEnabled,
        hqCanActOnScreen,
        hqCanBlindFillVault,
        hqSingleSpendCapCents: Number(hqSingleCap) || 0,
        hqDailySpendCapCents: Number(hqDailyCap) || 0,
        vaSingleSpendCapCents: Number(vaSingleCap) || 0,
        vaDailySpendCapCents: Number(vaDailyCap) || 0,
        allowUnmanagedLinksForVa: allowUnmanagedVa,
        offHoursConfig: {
          enabled: offHoursEnabled,
          timezone: offHoursTz,
          windows: [{ days: [0, 1, 2, 3, 4, 5, 6], startHHMM: offHoursStart, endHHMM: offHoursEnd }],
          strictSleep,
        },
      }),
    });
    setStatusMsg('Saved deterministic Policy Gate and Off-Hours settings.');
    await load();
  }

  async function saveVault(e: FormEvent) {
    e.preventDefault();
    await apiRequest('/v1/cockpit/vault-config', {
      method: 'PUT',
      body: JSON.stringify({
        adapterKind: vaultAdapter,
        endpointUrl: bwEndpoint,
        ...(bwSession.trim() ? { sessionSecret: bwSession.trim() } : {}),
        accessMode: vaultAccessMode,
        humanOnlyDomains: humanOnlyDomains
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        excludedDomains: excludedDomains
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    });
    setBwSession('');
    setStatusMsg('Saved live Vault configuration. Payment cards remain permanently blocked.');
    await load();
  }

  async function addBuiltInVaultItem(e: FormEvent) {
    e.preventDefault();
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
    setStatusMsg('Added encrypted login item to built-in Vault.');
    await load();
  }

  async function createInbox(e: FormEvent) {
    e.preventDefault();
    const res = await apiRequest<{ inboundWebhookUrl: string }>(
      '/v1/cockpit/verification-inboxes',
      {
        method: 'POST',
        body: JSON.stringify({ inboxAddress: inboxEmail }),
      },
    );
    setCreatedWebhookUrl(res.inboundWebhookUrl);
    setInboxEmail('');
    await load();
  }

  async function addSop(e: FormEvent) {
    e.preventDefault();
    const slug = sopTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48);
    await apiRequest('/v1/cockpit/sops', {
      method: 'POST',
      body: JSON.stringify({ slug, title: sopTitle, bodyMarkdown: sopBody }),
    });
    setSopTitle('');
    setSopBody('');
    setStatusMsg('Saved Standing SOP for HQ Supervisor.');
    await load();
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
        {statusMsg ? <Badge tone="good">{statusMsg}</Badge> : null}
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
                  className="tabular-nums"
                  value={hqSingleCap}
                  onChange={(e) => setHqSingleCap(e.target.value)}
                />
              </Field>
              <Field label="HQ 24h rolling cap (cents)">
                <Input
                  type="number"
                  className="tabular-nums"
                  value={hqDailyCap}
                  onChange={(e) => setHqDailyCap(e.target.value)}
                />
              </Field>
              <Field label="VA single cap (cents)">
                <Input
                  type="number"
                  className="tabular-nums"
                  value={vaSingleCap}
                  onChange={(e) => setVaSingleCap(e.target.value)}
                />
              </Field>
              <Field label="VA 24h rolling cap (cents)">
                <Input
                  type="number"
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

            <Button type="submit" variant="primary" size="sm" className="self-start">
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

              <Field label="Human-only domains (comma separated)">
                <Input
                  value={humanOnlyDomains}
                  onChange={(e) => setHumanOnlyDomains(e.target.value)}
                  placeholder="accounts.google.com, chase.com"
                />
              </Field>

              <Field label="Excluded domains (comma separated)">
                <Input
                  value={excludedDomains}
                  onChange={(e) => setExcludedDomains(e.target.value)}
                  placeholder="paypal.com, wise.com"
                />
              </Field>

              <Button type="submit" variant="primary" size="sm" className="self-start">
                Save vault config
              </Button>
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
                placeholder="Optional TOTP Base32 seed"
                value={itemTotp}
                onChange={(e) => setItemTotp(e.target.value)}
                className="col-span-2 font-mono text-xs"
              />
              <Button type="submit" size="sm" className="col-span-2">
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
                      onClick={async () => {
                        await apiRequest(`/v1/cockpit/vault-items/${it.id}`, { method: 'DELETE' });
                        await load();
                      }}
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

        <Panel className="p-5">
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
            <Button type="submit" size="sm" variant="primary">
              Create webhook
            </Button>
          </form>
          {createdWebhookUrl ? (
            <div className="rounded-md border border-[var(--ac)] bg-[var(--bg)] p-2.5 text-[11px] font-mono break-all mb-3">
              Forward verification emails to: {createdWebhookUrl}
            </div>
          ) : null}
          <div className="text-xs text-[var(--tx3)]">
            Configured inboxes: {data?.verificationInboxes.map((i) => i.inboxAddress).join(', ') || 'None yet'}
          </div>
        </Panel>

        <Panel className="p-5">
          <h2 className="text-sm font-semibold mb-3">Standing SOPs (Tier 1 HQ Supervisor)</h2>
          <form onSubmit={addSop} className="flex flex-col gap-2.5 mb-3">
            <Input
              required
              placeholder="SOP title (e.g. Routine analytics exports)"
              value={sopTitle}
              onChange={(e) => setSopTitle(e.target.value)}
            />
            <TextArea
              required
              rows={3}
              placeholder="Rules and context the HQ Supervisor may use to unblock workers automatically."
              value={sopBody}
              onChange={(e) => setSopBody(e.target.value)}
            />
            <Button type="submit" size="sm" variant="secondary" className="self-start">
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
                  onClick={async () => {
                    await apiRequest(`/v1/cockpit/sops/${s.id}`, { method: 'DELETE' });
                    await load();
                  }}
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
