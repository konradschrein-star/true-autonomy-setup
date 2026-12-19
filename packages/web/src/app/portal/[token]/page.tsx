'use client';

import clsx from 'clsx';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  KeyRound,
  Lock,
  Mail,
  Maximize2,
  Minimize2,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Shield,
  Smartphone,
  Sun,
  Trash2,
} from 'lucide-react';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useToast } from '@/components/toast';
import {
  Badge,
  Button,
  ConfirmDialog,
  Field,
  Input,
  Panel,
  Select,
  TextArea,
} from '@/components/ui';
import { apiRequest } from '@/lib/api';
import {
  dollarsInputToCents,
  formatCentsUsd,
  formatCountdown,
  formatKindLabel,
  formatRemoteModeLabel,
  formatTrustTierLabel,
} from '@/lib/format';

interface PortalPayload {
  sessionId: string;
  escalationId: string;
  workspaceName?: string;
  ownerDisplayName?: string;
  kind: string;
  urgency: string;
  summary: string;
  details: string | null;
  options?: { id: string; label: string; description?: string }[];
  loginProvider: string | null;
  targetDomain: string | null;
  trustTier?: string | null;
  maxSpendCents: number;
  expiresAt: string;
  remoteMode: 'managed_novnc_proxy' | 'external_link';
  externalUrl: string | null;
  canUseVaultBlindFill?: boolean;
  permittedVaultItems: { id: string; label: string; domain: string }[];
}

const THEME_STORAGE_KEY = 'ta_theme';

export default function SpecialistPortalPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token ?? '';
  const toast = useToast();

  const [portal, setPortal] = useState<PortalPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');

  const [embedUrl, setEmbedUrl] = useState<string | null>(null);
  const [fullscreenScreen, setFullscreenScreen] = useState(false);
  const [selectedVaultItem, setSelectedVaultItem] = useState<string>('');
  const [chosenOption, setChosenOption] = useState<string>('');
  const [directiveType, setDirectiveType] = useState<
    'handled_externally_resume' | 'resume_with_instructions' | 'terminate_task'
  >('handled_externally_resume');
  const [reportedSpendDollars, setReportedSpendDollars] = useState('0.00');
  const [note, setNote] = useState('');
  const [deliverables, setDeliverables] = useState<{ key: string; value: string }[]>([]);
  const [confirmEscalateOpen, setConfirmEscalateOpen] = useState(false);

  const [doneStatus, setDoneStatus] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    const current =
      stored === 'light' || stored === 'dark'
        ? stored
        : (document.documentElement.getAttribute('data-theme') as 'dark' | 'light') || 'dark';
    setTheme(current);
    document.documentElement.setAttribute('data-theme', current);

    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!token) return;
    apiRequest<PortalPayload>(`/v1/portal/${encodeURIComponent(token)}`, { auth: false })
      .then((res) => {
        setPortal(res);
        setSelectedVaultItem(res.permittedVaultItems[0]?.id ?? '');
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Portal link unavailable'));
  }, [token]);

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  }

  async function attachManagedSession() {
    setBusy(true);
    try {
      const res = await apiRequest<{ wsUrl: string; embedUrl: string }>(
        `/v1/portal/${encodeURIComponent(token)}/attach`,
        { method: 'POST', auth: false },
      );
      setEmbedUrl(res.embedUrl);
      toast.success(
        'Connected to isolated screen',
        'Focus an input field in the remote browser before clicking Blind-Fill.',
      );
    } catch (err) {
      toast.error('Attach failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function blindFill(field: 'username' | 'password' | 'totp' | 'email_otp') {
    setBusy(true);
    try {
      await apiRequest(`/v1/portal/${encodeURIComponent(token)}/blind-fill`, {
        method: 'POST',
        auth: false,
        body: JSON.stringify({
          itemId: field === 'email_otp' ? undefined : selectedVaultItem,
          field,
        }),
      });
      toast.success(
        `Injected ${field.replace('_', ' ')}`,
        'Typed server-side into the active session without exposing the secret.',
      );
    } catch (err) {
      toast.error('Blind-Fill failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function handBackToAi() {
    setBusy(true);
    try {
      const defaultMsg =
        directiveType === 'terminate_task'
          ? 'Unable to complete this step cleanly. Stop and wait for operator instructions.'
          : 'Completed the manual step on the shared session. Ready to resume.';

      const structuredData: Record<string, string> = {};
      for (const pair of deliverables) {
        const k = pair.key.trim();
        const v = pair.value.trim();
        if (k && v) structuredData[k] = v;
      }

      const res = await apiRequest<{ ok: true; status: string }>(
        `/v1/portal/${encodeURIComponent(token)}/handback`,
        {
          method: 'POST',
          auth: false,
          body: JSON.stringify({
            directiveType,
            message: note.trim() || defaultMsg,
            chosenOption: chosenOption || undefined,
            reportedSpendCents: dollarsInputToCents(reportedSpendDollars),
            ...(Object.keys(structuredData).length > 0 ? { data: structuredData } : {}),
          }),
        },
      );
      setDoneStatus(res.status);
      setEmbedUrl(null);
      setFullscreenScreen(false);
    } catch (err) {
      toast.error('Handback failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function escalateToOwner() {
    setBusy(true);
    try {
      const res = await apiRequest<{ ok: true; status: string }>(
        `/v1/portal/${encodeURIComponent(token)}/escalate-to-owner`,
        {
          method: 'POST',
          auth: false,
          body: JSON.stringify({
            reason:
              note.trim() ||
              'Hit a wall requiring direct workspace owner intervention from the handoff portal.',
          }),
        },
      );
      setConfirmEscalateOpen(false);
      setDoneStatus(res.status);
      setEmbedUrl(null);
      setFullscreenScreen(false);
    } catch (err) {
      toast.error('Unable to escalate to owner', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg)]">
        <Panel className="max-w-md w-full p-6 text-center">
          <Lock className="h-6 w-6 text-[var(--bad)] mx-auto mb-2" />
          <h1 className="text-base font-semibold">Handoff link closed</h1>
          <p className="text-xs text-[var(--tx2)] mt-1 leading-relaxed">{error}</p>
        </Panel>
      </div>
    );
  }

  if (doneStatus) {
    const heldForOwner = doneStatus === 'awaiting_owner';
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg)]">
        <Panel className="max-w-md w-full p-6 text-center">
          <CheckCircle2 className="h-6 w-6 text-[var(--good)] mx-auto mb-2" />
          <h1 className="text-base font-semibold">
            {heldForOwner ? 'Submitted for owner review' : 'Handed back cleanly'}
          </h1>
          <p className="text-xs text-[var(--tx2)] mt-1.5 leading-relaxed">
            {heldForOwner
              ? 'Your remote session link has been revoked and your handback note was routed to the workspace owner for final confirmation. You may close this tab.'
              : 'Your remote session link has been revoked and the waiting workflow has been notified. You may close this tab.'}
          </p>
        </Panel>
      </div>
    );
  }

  if (!portal) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-xs text-[var(--tx3)]">
        Loading scoped handoff session...
      </div>
    );
  }

  const blindFillEnabled =
    portal.remoteMode === 'managed_novnc_proxy' &&
    Boolean(embedUrl) &&
    portal.canUseVaultBlindFill !== false;

  const totpCycleRemaining = 30 - (Math.floor(nowMs / 1000) % 30);
  const currentStep = embedUrl ? 2 : 1;

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg)] text-[var(--tx)]">
      {/* Branded Workspace Header */}
      <header className="border-b border-[var(--ln)] bg-[var(--s1)] px-4 sm:px-6 py-3">
        <div className="mx-auto max-w-7xl flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-md border border-[var(--ln2)] bg-[var(--s2)] flex items-center justify-center shrink-0">
              <Shield className="h-4 w-4 text-[var(--ac)]" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-[var(--tx2)]">
                  {portal.workspaceName || 'Secure Handoff Portal'}
                </span>
                <Badge tone="neutral">{formatKindLabel(portal.kind)}</Badge>
                {portal.trustTier ? (
                  <Badge tone="accent">{formatTrustTierLabel(portal.trustTier)}</Badge>
                ) : null}
              </div>
              <div className="text-sm font-semibold truncate mt-0.5">{portal.summary}</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="hidden sm:flex items-center gap-2 text-[11px] text-[var(--tx2)] tabular-nums mr-1">
              <Badge tone="neutral">Cap: {formatCentsUsd(portal.maxSpendCents)}</Badge>
              <Badge tone="neutral">
                <Clock className="h-3 w-3" />
                {formatCountdown(portal.expiresAt, nowMs)}
              </Badge>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setConfirmEscalateOpen(true)}
              disabled={busy}
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              Escalate to {portal.ownerDisplayName || 'owner'}
            </Button>
            <Button variant="primary" size="sm" onClick={handBackToAi} disabled={busy}>
              <CheckCircle2 className="h-4 w-4" />
              Hand back to AI
            </Button>
            <Button variant="ghost" size="sm" onClick={toggleTheme} aria-label="Toggle theme" className="px-2">
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>
          </div>
        </div>
      </header>

      {/* 3-Step Visual Progress Rail */}
      <div className="border-b border-[var(--ln)] bg-[var(--bg)] px-4 sm:px-6 py-2.5">
        <div className="mx-auto max-w-7xl flex flex-wrap items-center gap-4 text-xs">
          {[
            { step: 1, label: '1. Review brief' },
            { step: 2, label: '2. Connect isolated screen' },
            { step: 3, label: '3. Hand back to AI' },
          ].map((item) => (
            <div
              key={item.step}
              className={clsx(
                'inline-flex items-center gap-1.5 font-medium',
                item.step <= currentStep ? 'text-[var(--tx)]' : 'text-[var(--tx3)]',
              )}
            >
              <span
                className={clsx(
                  'h-2 w-2 rounded-full',
                  item.step < currentStep
                    ? 'bg-[var(--good)]'
                    : item.step === currentStep
                      ? 'bg-[var(--ac)]'
                      : 'bg-[var(--ln2)]',
                )}
              />
              {item.label}
            </div>
          ))}
        </div>
      </div>

      <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Panel
          className={clsx(
            'lg:col-span-8 p-4 flex flex-col gap-3 min-h-[480px]',
            fullscreenScreen && 'fixed inset-4 z-50 lg:col-span-12 shadow-2xl',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium">
              <Monitor className="h-4 w-4 text-[var(--ac)]" />
              <span>{formatRemoteModeLabel(portal.remoteMode)}</span>
              {portal.targetDomain ? <Badge tone="neutral">{portal.targetDomain}</Badge> : null}
            </div>
            <div className="flex items-center gap-2">
              {embedUrl ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setFullscreenScreen((v) => !v)}
                >
                  {fullscreenScreen ? (
                    <>
                      <Minimize2 className="h-3.5 w-3.5" />
                      Exit fullscreen
                    </>
                  ) : (
                    <>
                      <Maximize2 className="h-3.5 w-3.5" />
                      Fullscreen
                    </>
                  )}
                </Button>
              ) : null}
              {portal.remoteMode === 'managed_novnc_proxy' ? (
                <Button
                  size="sm"
                  variant={embedUrl ? 'secondary' : 'primary'}
                  onClick={attachManagedSession}
                  disabled={busy}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {embedUrl ? 'Reconnect screen' : 'Connect to screen'}
                </Button>
              ) : null}
            </div>
          </div>

          {portal.details && !fullscreenScreen ? (
            <div className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3 text-xs text-[var(--tx2)] whitespace-pre-wrap leading-relaxed">
              {portal.details}
            </div>
          ) : null}

          {portal.remoteMode === 'external_link' ? (
            portal.externalUrl ? (
              <div className="flex-1 flex flex-col items-center justify-center rounded-md border border-[var(--ln)] bg-[var(--bg)] p-8 text-center gap-3">
                <p className="text-xs text-[var(--tx2)] max-w-md leading-relaxed">
                  This task uses an operator-configured external remote connection. Open it below,
                  complete the step, then click Hand back to AI.
                </p>
                <a
                  href={portal.externalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--ac)] bg-[var(--ac)] px-4 py-2 text-xs font-medium text-[var(--ac-fg)]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Open external remote session
                </a>
              </div>
            ) : (
              <div className="flex-1 flex items-center justify-center rounded-md border border-dashed border-[var(--ln2)] bg-[var(--bg)] p-8 text-center text-xs text-[var(--tx3)]">
                Unmanaged external remote links are restricted by workspace policy for this trust
                tier.
              </div>
            )
          ) : embedUrl ? (
            <div className="flex-1 flex flex-col rounded-md border border-[var(--ln2)] bg-[var(--bg)] overflow-hidden min-h-[440px]">
              <iframe
                key={embedUrl}
                src={embedUrl}
                title="Isolated browser stream"
                className="w-full flex-1 min-h-[440px] border-0 bg-[var(--bg)]"
                allow="clipboard-write"
              />
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center rounded-md border border-dashed border-[var(--ln2)] bg-[var(--bg)] p-8 text-center gap-3">
              <Monitor className="h-6 w-6 text-[var(--tx3)]" />
              <div className="text-xs text-[var(--tx2)] max-w-sm leading-relaxed">
                Click Connect to screen above to open the scoped, revocable browser viewport. Your
                session ends automatically on handback.
              </div>
              <Button size="sm" variant="primary" onClick={attachManagedSession} disabled={busy}>
                Connect to screen
              </Button>
            </div>
          )}
        </Panel>

        <Panel className="lg:col-span-4 p-4 flex flex-col gap-4 self-start">
          {portal.loginProvider === 'google' ? (
            <div className="rounded-md border border-[var(--ac)] bg-[var(--bg)] p-3 text-xs">
              <div className="font-semibold text-[var(--tx)] mb-1">Guided Google Sign-In</div>
              <ol className="list-decimal pl-4 space-y-1 text-[var(--tx2)]">
                <li>Connect to the screen and focus the Google email field.</li>
                <li>Click Inject username, press Next, focus password, and click Inject password.</li>
                <li>If 2FA appears, click Inject TOTP or Inject email OTP.</li>
                <li>Confirm sign-in succeeded, then click Hand back to AI.</li>
              </ol>
            </div>
          ) : null}

          {portal.remoteMode === 'managed_novnc_proxy' && portal.canUseVaultBlindFill !== false ? (
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold flex items-center gap-1.5">
                  <KeyRound className="h-3.5 w-3.5 text-[var(--ac)]" />
                  Zero-knowledge Blind-Fill
                </span>
                <Badge tone="neutral">Secrets stay on server</Badge>
              </div>

              {!embedUrl ? (
                <div className="text-[11px] text-[var(--tx3)]">
                  Connect to the screen first to enable server-side Blind-Fill typing.
                </div>
              ) : null}

              {portal.permittedVaultItems.length > 0 ? (
                <>
                  <Field label="Scoped account">
                    <Select
                      value={selectedVaultItem}
                      onChange={(e) => setSelectedVaultItem(e.target.value)}
                    >
                      {portal.permittedVaultItems.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label} ({item.domain})
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      size="sm"
                      disabled={busy || !blindFillEnabled || !selectedVaultItem}
                      onClick={() => blindFill('username')}
                    >
                      Inject username
                    </Button>
                    <Button
                      size="sm"
                      disabled={busy || !blindFillEnabled || !selectedVaultItem}
                      onClick={() => blindFill('password')}
                    >
                      Inject password
                    </Button>
                    <Button
                      size="sm"
                      disabled={busy || !blindFillEnabled || !selectedVaultItem}
                      onClick={() => blindFill('totp')}
                    >
                      <Smartphone className="h-3.5 w-3.5" />
                      <span className="tabular-nums">TOTP ({totpCycleRemaining}s)</span>
                    </Button>
                    <Button
                      size="sm"
                      disabled={busy || !blindFillEnabled}
                      onClick={() => blindFill('email_otp')}
                    >
                      <Mail className="h-3.5 w-3.5" />
                      Email OTP
                    </Button>
                  </div>
                </>
              ) : (
                <div className="text-xs text-[var(--tx3)]">
                  No scoped vault accounts attached for this domain. You can still pull a
                  verification email OTP if needed.
                  <Button
                    size="sm"
                    className="mt-2 w-full"
                    disabled={busy || !blindFillEnabled}
                    onClick={() => blindFill('email_otp')}
                  >
                    <Mail className="h-3.5 w-3.5" />
                    Fetch & inject email OTP
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3 text-xs text-[var(--tx3)]">
              Vault Blind-Fill is disabled for this session or trust tier.
            </div>
          )}

          {portal.options && portal.options.length > 0 ? (
            <div className="pt-3 border-t border-[var(--ln)] flex flex-col gap-1.5">
              <span className="text-xs font-medium">Select option</span>
              <div className="flex flex-col gap-1.5">
                {portal.options.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setChosenOption(opt.id)}
                    className={clsx(
                      'p-2.5 rounded-md border text-left text-xs cursor-pointer transition-colors',
                      chosenOption === opt.id
                        ? 'border-[var(--ac)] bg-[var(--s2)]'
                        : 'border-[var(--ln)] bg-[var(--bg)] hover:bg-[var(--s2)]',
                    )}
                  >
                    <div className="font-medium text-[var(--tx)]">{opt.label}</div>
                    {opt.description ? (
                      <div className="text-[var(--tx2)] mt-0.5">{opt.description}</div>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="pt-3 border-t border-[var(--ln)] flex flex-col gap-3">
            <Field label="Outcome">
              <Select
                value={directiveType}
                onChange={(e) =>
                  setDirectiveType(
                    e.target.value as
                      | 'handled_externally_resume'
                      | 'resume_with_instructions'
                      | 'terminate_task',
                  )
                }
              >
                <option value="handled_externally_resume">Completed step, resume AI</option>
                <option value="resume_with_instructions">Provide instructions, resume AI</option>
                <option value="terminate_task">Cannot complete, stop task</option>
              </Select>
            </Field>

            {portal.maxSpendCents > 0 ? (
              <Field
                label="Reported spend (USD)"
                hint={`Within authorized limit of ${formatCentsUsd(portal.maxSpendCents)}.`}
              >
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  className="tabular-nums"
                  value={reportedSpendDollars}
                  onChange={(e) => setReportedSpendDollars(e.target.value)}
                />
              </Field>
            ) : null}

            <Field label="Handback note">
              <TextArea
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Describe what you completed so the waiting workflow can continue smoothly."
              />
            </Field>

            {/* Optional Structured Deliverables */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[var(--tx2)]">
                  Structured outputs (optional)
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setDeliverables((prev) => [...prev, { key: '', value: '' }])}
                  className="h-7 px-2"
                >
                  <Plus className="h-3 w-3" />
                  Add field
                </Button>
              </div>
              {deliverables.map((pair, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-1.5 items-center">
                  <Input
                    placeholder="Key (e.g. order_id)"
                    value={pair.key}
                    onChange={(e) =>
                      setDeliverables((prev) =>
                        prev.map((p, i) => (i === idx ? { ...p, key: e.target.value } : p)),
                      )
                    }
                    className="col-span-5 h-8 text-xs"
                  />
                  <Input
                    placeholder="Value"
                    value={pair.value}
                    onChange={(e) =>
                      setDeliverables((prev) =>
                        prev.map((p, i) => (i === idx ? { ...p, value: e.target.value } : p)),
                      )
                    }
                    className="col-span-6 h-8 text-xs"
                  />
                  <button
                    type="button"
                    aria-label="Remove output field"
                    onClick={() => setDeliverables((prev) => prev.filter((_, i) => i !== idx))}
                    className="col-span-1 flex justify-center text-[var(--tx3)] hover:text-[var(--bad)] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <Button variant="primary" onClick={handBackToAi} disabled={busy}>
              <CheckCircle2 className="h-4 w-4" />
              Hand back to AI
            </Button>
          </div>
        </Panel>
      </main>

      <ConfirmDialog
        open={confirmEscalateOpen}
        onClose={() => setConfirmEscalateOpen(false)}
        onConfirm={() => void escalateToOwner()}
        title={`Escalate task to ${portal.ownerDisplayName || 'owner'}?`}
        description="This immediately closes your remote screen link and alerts the workspace owner to take over."
        confirmLabel="Escalate now"
        danger={false}
        busy={busy}
      />
    </div>
  );
}
