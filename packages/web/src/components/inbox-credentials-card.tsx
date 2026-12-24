'use client';

import clsx from 'clsx';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useToast } from '@/components/toast';
import { Badge, Button, Field, Input, Select } from '@/components/ui';
import { apiRequest } from '@/lib/api';

export interface CredentialCandidate {
  id: string;
  label: string;
  domain: string;
  folder: string;
  domainMatched: boolean;
}

export interface EscalationCredentialPayload {
  itemId: string;
  label: string;
  domain: string;
  folder: string;
  username: string;
  password: string;
  hasTotp: boolean;
  totpCode: string | null;
  totpSecondsRemaining: number | null;
  totpValidUntil: string | null;
  totpPeriod: number;
}

interface CredentialsResponse {
  candidates: CredentialCandidate[];
  credential: EscalationCredentialPayload | null;
  accountHint: string | null;
  targetDomain: string | null;
}

interface InboxCredentialsCardProps {
  escalationId: string;
  targetDomain: string | null;
  selectedVaultId: string;
  onSelectVaultId: (itemId: string) => void;
  canBlindFill: boolean;
  busy: boolean;
  onBlindFill: (field: 'username' | 'password' | 'totp' | 'email_otp') => void;
  onVaultUpdated?: () => void;
}

function formatTotpDisplay(code: string | null): string {
  if (!code) return '------';
  const clean = code.replace(/\s+/g, '');
  if (clean.length === 6) return `${clean.slice(0, 3)} ${clean.slice(3)}`;
  return clean;
}

export function InboxCredentialsCard({
  escalationId,
  targetDomain,
  selectedVaultId,
  onSelectVaultId,
  canBlindFill,
  busy,
  onBlindFill,
  onVaultUpdated,
}: InboxCredentialsCardProps) {
  const toast = useToast();
  const [data, setData] = useState<CredentialsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Quick-add Gmail / login item inline without leaving the ticket
  const [adding, setAdding] = useState(false);
  const [savingItem, setSavingItem] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newDomain, setNewDomain] = useState(targetDomain || 'accounts.google.com');
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newTotpSeed, setNewTotpSeed] = useState('');

  const fetchCredentials = useCallback(
    async (explicitItemId?: string) => {
      try {
        const query = explicitItemId
          ? `?itemId=${encodeURIComponent(explicitItemId)}`
          : '';
        const res = await apiRequest<CredentialsResponse>(
          `/v1/cockpit/escalations/${encodeURIComponent(escalationId)}/credentials${query}`,
        );
        setData(res);
        if (res.credential?.itemId) {
          onSelectVaultId(res.credential.itemId);
        }
      } catch {
        setData(null);
      } finally {
        setLoading(false);
      }
    },
    [escalationId, onSelectVaultId],
  );

  useEffect(() => {
    setLoading(true);
    setShowPassword(false);
    setAdding(false);
    setNewDomain(targetDomain || 'accounts.google.com');
    void fetchCredentials();
  }, [escalationId, targetDomain, fetchCredentials]);

  // Live 1-second TOTP countdown & automatic rollover refresh
  const validUntilMs = data?.credential?.totpValidUntil
    ? Date.parse(data.credential.totpValidUntil)
    : null;
  const liveSecondsRemaining =
    validUntilMs !== null && Number.isFinite(validUntilMs)
      ? Math.max(0, Math.ceil((validUntilMs - nowMs) / 1000))
      : data?.credential?.totpSecondsRemaining ?? null;

  useEffect(() => {
    if (!data?.credential?.hasTotp) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (validUntilMs !== null && current >= validUntilMs) {
        void fetchCredentials(data.credential?.itemId);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [data?.credential?.hasTotp, data?.credential?.itemId, validUntilMs, fetchCredentials]);

  async function copyValue(field: string, value: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      toast.success(`Copied ${field} to clipboard`);
      window.setTimeout(() => {
        setCopiedField((prev) => (prev === field ? null : prev));
      }, 1800);
    } catch {
      toast.error('Clipboard blocked by browser');
    }
  }

  async function handleSaveVaultItem(e: FormEvent) {
    e.preventDefault();
    if (!newLabel.trim() || !newUsername.trim() || !newPassword) return;
    setSavingItem(true);
    try {
      const created = await apiRequest<{ item?: { id: string } }>('/v1/cockpit/vault-items', {
        method: 'POST',
        body: JSON.stringify({
          label: newLabel.trim(),
          domain: (newDomain.trim() || targetDomain || 'accounts.google.com').toLowerCase(),
          folder: 'default',
          username: newUsername.trim(),
          password: newPassword,
          totpSeed: newTotpSeed.trim() || undefined,
          allowHqAutologin: false,
        }),
      });
      setAdding(false);
      setNewLabel('');
      setNewUsername('');
      setNewPassword('');
      setNewTotpSeed('');
      toast.success('Saved login to True Autonomy Vault');
      onVaultUpdated?.();
      await fetchCredentials(created.item?.id);
    } catch (err) {
      toast.error('Unable to save credential', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingItem(false);
    }
  }

  const cred = data?.credential ?? null;
  const candidates = data?.candidates ?? [];
  const activeId = cred?.itemId ?? selectedVaultId;
  const period = cred?.totpPeriod ?? 30;
  const totpPct =
    liveSecondsRemaining !== null
      ? Math.max(0, Math.min(100, Math.round((liveSecondsRemaining / period) * 100)))
      : 0;

  return (
    <div className="rounded-lg border border-[var(--ln2)] bg-[var(--s2)] p-3.5 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <KeyRound className="h-4 w-4 text-[var(--ac)] shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[var(--tx)] flex items-center gap-1.5 flex-wrap">
              <span>Assigned credentials</span>
              {cred?.domain ? <Badge tone="neutral">{cred.domain}</Badge> : null}
              <Badge tone="accent">Owner vault</Badge>
            </div>
            {data?.accountHint ? (
              <div className="text-[11px] text-[var(--tx3)] truncate mt-0.5">
                Hint: {data.accountHint}
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {candidates.length > 0 ? (
            <Select
              value={activeId}
              onChange={(e) => {
                const nextId = e.target.value;
                onSelectVaultId(nextId);
                void fetchCredentials(nextId);
              }}
              aria-label="Select assigned vault credential"
              className="h-7 w-44 text-[11px]"
            >
              {candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.domainMatched ? `* ${c.label}` : c.label} ({c.domain})
                </option>
              ))}
            </Select>
          ) : null}
          {adding || cred ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setAdding((v) => !v)}
              className="h-7 px-2 text-[11px]"
            >
              {adding ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              <span>{adding ? 'Cancel' : 'Add'}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {adding ? (
        <form
          onSubmit={handleSaveVaultItem}
          className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3 flex flex-col gap-2.5"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Field label="Profile / Label">
              <Input
                required
                placeholder="WS-01 Gmail"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                className="h-8 text-xs"
              />
            </Field>
            <Field label="Domain">
              <Input
                required
                placeholder="accounts.google.com"
                value={newDomain}
                onChange={(e) => setNewDomain(e.target.value)}
                className="h-8 text-xs font-mono"
              />
            </Field>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Field label="Gmail / Username">
              <Input
                required
                placeholder="channel@gmail.com"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                className="h-8 text-xs font-mono"
              />
            </Field>
            <Field label="Password">
              <Input
                required
                type="password"
                placeholder="Account password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="h-8 text-xs font-mono"
              />
            </Field>
          </div>
          <Field
            label="2FA TOTP Secret (optional)"
            hint="Base32 seed or otpauth:// URI for live 6-digit codes"
          >
            <Input
              placeholder="JBSWY3DPEHPK3PXP"
              value={newTotpSeed}
              onChange={(e) => setNewTotpSeed(e.target.value)}
              className="h-8 text-xs font-mono"
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setAdding(false)}
              disabled={savingItem}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="primary" disabled={savingItem}>
              <ShieldCheck className="h-3.5 w-3.5" />
              {savingItem ? 'Saving...' : 'Save to encrypted vault'}
            </Button>
          </div>
        </form>
      ) : loading ? (
        <div className="text-xs text-[var(--tx3)] py-1">Loading assigned credentials...</div>
      ) : !cred ? (
        <div className="rounded-md border border-dashed border-[var(--ln2)] bg-[var(--bg)] p-3 flex flex-wrap items-center justify-between gap-2.5 text-xs">
          <span className="text-[var(--tx2)]">
            No credentials assigned to this case yet. Assign a Gmail login and optional 2FA TOTP seed here (or connect Bitwarden in Policies &amp; Vault) for 1-click Copy &amp; Type.
          </span>
          <button
            type="button"
            onClick={() => {
              if (!newLabel && data?.accountHint) {
                setNewLabel(data.accountHint);
              }
              setAdding(true);
            }}
            className="inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-md border border-[#B6E66D] bg-[#D9F99D] text-[#1A2E05] text-xs font-semibold transition-colors cursor-pointer hover:bg-[#CEF584] active:bg-[#BEF264] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A3E635] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--bg)] shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Assign new credentials</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2">
          {/* Email / Username */}
          <div className="rounded-md border border-[var(--ln)] bg-[var(--bg)] px-3 py-2 flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-[10px] uppercase tracking-wider text-[var(--tx3)] font-medium">
                Email / Username
              </div>
              <div className="font-mono text-xs text-[var(--tx)] truncate select-all mt-0.5">
                {cred.username || '(empty)'}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="h-7 px-2 text-[11px]"
                onClick={() => void copyValue('email', cred.username)}
                disabled={!cred.username}
              >
                {copiedField === 'email' ? (
                  <Check className="h-3.5 w-3.5 text-[var(--good)]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>Copy</span>
              </Button>
              {canBlindFill ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-[11px]"
                  disabled={busy || !cred.username}
                  onClick={() => onBlindFill('username')}
                  title="Type email directly into focused browser input"
                >
                  <Send className="h-3 w-3" />
                  <span>Type</span>
                </Button>
              ) : null}
            </div>
          </div>

          {/* Password */}
          <div className="rounded-md border border-[var(--ln)] bg-[var(--bg)] px-3 py-2 flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-[10px] uppercase tracking-wider text-[var(--tx3)] font-medium">
                Password
              </div>
              <div className="font-mono text-xs text-[var(--tx)] truncate mt-0.5">
                {cred.password
                  ? showPassword
                    ? cred.password
                    : '••••••••••••••••'
                  : '(empty)'}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                aria-label={showPassword ? 'Hide password' : 'Reveal password'}
                onClick={() => setShowPassword((v) => !v)}
                disabled={!cred.password}
              >
                {showPassword ? (
                  <EyeOff className="h-3.5 w-3.5" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="h-7 px-2 text-[11px]"
                onClick={() => void copyValue('password', cred.password)}
                disabled={!cred.password}
              >
                {copiedField === 'password' ? (
                  <Check className="h-3.5 w-3.5 text-[var(--good)]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>Copy</span>
              </Button>
              {canBlindFill ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-[11px]"
                  disabled={busy || !cred.password}
                  onClick={() => onBlindFill('password')}
                  title="Type password directly into focused browser input"
                >
                  <Send className="h-3 w-3" />
                  <span>Type</span>
                </Button>
              ) : null}
            </div>
          </div>

          {/* Live TOTP Token */}
          <div className="rounded-md border border-[var(--ln)] bg-[var(--bg)] px-3 py-2 flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-[10px] uppercase tracking-wider text-[var(--tx3)] font-medium flex items-center gap-2">
                  <span>Live 2FA TOTP</span>
                  {cred.hasTotp && liveSecondsRemaining !== null ? (
                    <span
                      className={clsx(
                        'tabular-nums font-semibold',
                        liveSecondsRemaining <= 5 ? 'text-[var(--warn)]' : 'text-[var(--good)]',
                      )}
                    >
                      {liveSecondsRemaining}s
                    </span>
                  ) : null}
                </div>
                <div className="font-mono text-sm font-semibold tracking-[0.14em] tabular-nums text-[var(--tx)] mt-0.5">
                  {cred.hasTotp ? formatTotpDisplay(cred.totpCode) : 'No TOTP seed saved'}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {cred.hasTotp ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 w-7 p-0"
                      aria-label="Refresh TOTP"
                      onClick={() => void fetchCredentials(cred.itemId)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="h-7 px-2 text-[11px]"
                      onClick={() => void copyValue('TOTP code', cred.totpCode ?? '')}
                      disabled={!cred.totpCode}
                    >
                      {copiedField === 'TOTP code' ? (
                        <Check className="h-3.5 w-3.5 text-[var(--good)]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>Copy</span>
                    </Button>
                    {canBlindFill ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-[11px]"
                        disabled={busy || !cred.totpCode}
                        onClick={() => onBlindFill('totp')}
                        title="Type 6-digit TOTP directly into focused browser input"
                      >
                        <Send className="h-3 w-3" />
                        <span>Type</span>
                      </Button>
                    ) : null}
                  </>
                ) : null}
              </div>
            </div>
            {cred.hasTotp ? (
              <div className="h-1 w-full rounded-full bg-[var(--s2)] overflow-hidden">
                <div
                  className={clsx(
                    'h-full transition-[width] duration-700 ease-linear',
                    liveSecondsRemaining !== null && liveSecondsRemaining <= 5
                      ? 'bg-[var(--warn)]'
                      : 'bg-[var(--good)]',
                  )}
                  style={{ width: `${totpPct}%` }}
                />
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
