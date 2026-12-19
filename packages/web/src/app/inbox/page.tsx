'use client';

import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FlaskConical,
  KeyRound,
  Monitor,
  RefreshCw,
  ShieldAlert,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CockpitShell } from '@/components/cockpit-shell';
import { Badge, Button, Field, Panel, Select, TextArea } from '@/components/ui';
import { ApiError, apiRequest, formatCents } from '@/lib/api';

interface EscalationItem {
  id: string;
  kind: string;
  urgency: 'normal' | 'high' | 'critical';
  status: string;
  summary: string;
  requestedSpendCents: number;
  irreversible: boolean;
  targetDomain: string | null;
  loginProvider: string | null;
  refusalReason: string | null;
  assignedTier: string;
  directiveType: string | null;
  directiveMessage: string | null;
  contextJson: {
    details?: string;
    options?: { id: string; label: string; description?: string }[];
  };
  policyEnvelopeJson: {
    allowedTiers: string[];
    maxSpendCents: number;
    reasons: string[];
    offHoursActive: boolean;
  };
  remoteSession: {
    id: string;
    mode: string;
    status: string;
    label: string | null;
    expiresAt: string;
  } | null;
  expiresAt: string;
  createdAt: string;
}

const ACTIVE_STATUSES = new Set([
  'open',
  'triaging',
  'hq_acting',
  'awaiting_specialist',
  'awaiting_owner',
  'awaiting_handback_review',
]);

function urgencyTone(u: string): 'neutral' | 'warn' | 'bad' {
  if (u === 'critical') return 'bad';
  if (u === 'high') return 'warn';
  return 'neutral';
}

function statusTone(s: string): 'neutral' | 'accent' | 'good' | 'warn' | 'bad' {
  if (s === 'resolved_for_agent') return 'good';
  if (s === 'halted_by_kill_switch' || s === 'upheld_refusal') return 'bad';
  if (s === 'awaiting_owner') return 'warn';
  if (ACTIVE_STATUSES.has(s)) return 'accent';
  return 'neutral';
}

function formatCountdown(iso: string, nowMs: number): string {
  const diffSec = Math.floor((new Date(iso).getTime() - nowMs) / 1000);
  if (diffSec <= 0) return 'expired';
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export default function InboxPage() {
  const [items, setItems] = useState<EscalationItem[]>([]);
  const [filter, setFilter] = useState<'active' | 'owner' | 'specialist' | 'refusals' | 'all'>('active');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [chosenOption, setChosenOption] = useState<string>('');
  const [attachInfo, setAttachInfo] = useState<{
    mode: string;
    wsUrl?: string;
    embedUrl?: string;
    externalUrl?: string;
  } | null>(null);
  const [portalLink, setPortalLink] = useState<string | null>(null);
  const [vaultItems, setVaultItems] = useState<{ id: string; label: string; domain: string }[]>([]);
  const [selectedVaultId, setSelectedVaultId] = useState('');
  const [specialists, setSpecialists] = useState<
    { id: string; displayName: string; trustTier: string }[]
  >([]);
  const [selectedSpecialistId, setSelectedSpecialistId] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; tone: 'good' | 'bad' } | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const deepLinkHandled = useRef(false);

  useEffect(() => {
    const idParam = new URLSearchParams(window.location.search).get('id');
    if (idParam) {
      setSelectedId(idParam);
    }
  }, []);

  const loadEscalations = useCallback(async () => {
    try {
      const [escData, settingsData] = await Promise.all([
        apiRequest<{ escalations: EscalationItem[] }>('/v1/cockpit/escalations'),
        apiRequest<{
          vaultItems?: { id: string; label: string; domain: string }[];
          builtInVaultItems?: { id: string; label: string; domain: string }[];
          specialists?: { id: string; displayName: string; trustTier: string }[];
        }>('/v1/cockpit/settings'),
      ]);
      setItems(escData.escalations);
      setPollError(null);

      // Honor ?id=<escalationId> deep link from Telegram / Bark alerts
      if (!deepLinkHandled.current) {
        const idParam = new URLSearchParams(window.location.search).get('id');
        if (idParam) {
          deepLinkHandled.current = true;
          const target = escData.escalations.find((e) => e.id === idParam);
          if (target) {
            setSelectedId(target.id);
            if (!ACTIVE_STATUSES.has(target.status)) {
              setFilter('all');
            }
          }
        }
      }

      setSelectedId((prev) => prev ?? escData.escalations[0]?.id ?? null);
      const vItems = settingsData.vaultItems ?? settingsData.builtInVaultItems ?? [];
      setVaultItems(vItems);
      setSelectedVaultId((prev) => (prev && vItems.some((v) => v.id === prev) ? prev : vItems[0]?.id || ''));
      const specList = settingsData.specialists ?? [];
      setSpecialists(specList);
      setSelectedSpecialistId((prev) =>
        prev && specList.some((s) => s.id === prev) ? prev : specList[0]?.id || '',
      );
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return;
      setPollError(err instanceof Error ? err.message : 'Unable to refresh inbox');
    }
  }, []);

  useEffect(() => {
    void loadEscalations();
    const pollTimer = setInterval(() => void loadEscalations(), 5000);
    const tickTimer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      clearInterval(pollTimer);
      clearInterval(tickTimer);
    };
  }, [loadEscalations]);

  const filtered = items.filter((item) => {
    if (filter === 'active') return ACTIVE_STATUSES.has(item.status);
    if (filter === 'owner') return item.status === 'awaiting_owner';
    if (filter === 'specialist') return item.status === 'awaiting_specialist';
    if (filter === 'refusals') return item.kind === 'refusal';
    return true;
  });

  const selected = filtered.find((i) => i.id === selectedId) ?? filtered[0] ?? null;

  useEffect(() => {
    setAttachInfo(null);
    setPortalLink(null);
    setMessage('');
    setChosenOption('');
    setFeedback(null);
  }, [selected?.id]);

  async function resolve(
    directiveType:
      | 'approved'
      | 'resume_with_instructions'
      | 'handled_externally_resume'
      | 'terminate_task'
      | 'refusal_upheld',
    defaultMsg: string,
  ) {
    if (!selected) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiRequest(`/v1/cockpit/escalations/${selected.id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({
          directiveType,
          message: message.trim() || defaultMsg,
          chosenOption: chosenOption || undefined,
        }),
      });
      setMessage('');
      setChosenOption('');
      setAttachInfo(null);
      setPortalLink(null);
      setFeedback({ text: `Issued directive: ${directiveType}`, tone: 'good' });
      await loadEscalations();
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Failed to resolve', tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }

  async function attachRemote() {
    if (!selected) return;
    setBusy(true);
    setFeedback(null);
    try {
      const info = await apiRequest<{
        mode: string;
        wsUrl?: string;
        embedUrl?: string;
        externalUrl?: string;
      }>(`/v1/cockpit/escalations/${selected.id}/attach`, { method: 'POST' });
      setAttachInfo(info);
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Unable to attach session', tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }

  async function mintPortalLink() {
    if (!selected) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ portalUrl: string }>(
        `/v1/cockpit/escalations/${selected.id}/portal-link`,
        { method: 'POST' },
      );
      setPortalLink(res.portalUrl);
      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(res.portalUrl);
          copied = true;
        }
      } catch {
        copied = false;
      }
      setFeedback({
        text: copied
          ? 'Copied single-use Specialist Portal link to clipboard.'
          : 'Generated Specialist Portal link below (copy manually).',
        tone: 'good',
      });
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Unable to generate portal link',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function ownerBlindFill(field: 'username' | 'password' | 'totp' | 'email_otp') {
    if (!selected) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiRequest(`/v1/cockpit/escalations/${selected.id}/blind-fill`, {
        method: 'POST',
        body: JSON.stringify({
          itemId: field === 'email_otp' ? undefined : selectedVaultId,
          field,
        }),
      });
      setFeedback({
        text: `Injected ${field} server-side into active noVNC session.`,
        tone: 'good',
      });
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Blind-Fill failed', tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }

  async function assignToSpecialist() {
    if (!selected || !selectedSpecialistId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        specialist: { displayName: string };
        portalUrl: string | null;
      }>(`/v1/cockpit/escalations/${selected.id}/assign`, {
        method: 'POST',
        body: JSON.stringify({ specialistId: selectedSpecialistId }),
      });
      if (res.portalUrl) setPortalLink(res.portalUrl);
      setFeedback({
        text: `Dispatched to ${res.specialist.displayName}.`,
        tone: 'good',
      });
      await loadEscalations();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Unable to assign specialist',
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  }

  async function simulateEscalation() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ escalationId: string; portalUrl: string | null }>(
        '/v1/cockpit/simulate',
        {
          method: 'POST',
          body: JSON.stringify({
            kind: 'login_required',
            urgency: 'high',
            summary: 'Test Google Sign-In handoff from cockpit simulator',
            includeMockSession: true,
          }),
        },
      );
      setSelectedId(res.escalationId);
      setPortalLink(res.portalUrl);
      setFeedback({
        text: 'Created simulated escalation and dispatched configured channels.',
        tone: 'good',
      });
      await loadEscalations();
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Simulation failed', tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <CockpitShell onKillSwitchChanged={loadEscalations}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h1 className="text-lg font-semibold tracking-[-0.02em]">Escalation inbox</h1>
          <p className="text-xs text-[var(--tx2)]">
            Review agent blockers, login handoffs, spend approvals, and recorded agent refusals
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md border border-[var(--ln)] bg-[var(--s1)] p-0.5 flex-wrap">
            {(
              [
                ['active', 'Needs action'],
                ['owner', 'Needs owner'],
                ['specialist', 'With VA'],
                ['refusals', 'Refusals'],
                ['all', 'All'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-2.5 h-7 rounded text-xs font-medium cursor-pointer ${
                  filter === key
                    ? 'bg-[var(--s2)] text-[var(--tx)] border border-[var(--ln2)]'
                    : 'text-[var(--tx2)] hover:text-[var(--tx)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <Button size="sm" variant="secondary" onClick={simulateEscalation} disabled={busy}>
            <FlaskConical className="h-3.5 w-3.5" />
            Simulate escalation
          </Button>
          <Button size="sm" onClick={() => void loadEscalations()}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>
      </div>

      {pollError ? (
        <div className="mb-3 rounded-md border border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_10%,transparent)] px-3 py-2 text-xs text-[var(--bad)]">
          Unable to refresh escalations: {pollError}
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Panel className="lg:col-span-5 divide-y divide-[var(--ln)] overflow-hidden">
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--tx3)]">
              No escalations in this queue. Connected agents will appear here when they request help.
            </div>
          ) : (
            filtered.map((item) => {
              const isSelected = selected?.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(item.id);
                    setAttachInfo(null);
                    setFeedback(null);
                  }}
                  className={`w-full text-left p-3.5 transition-colors cursor-pointer ${
                    isSelected ? 'bg-[var(--s2)]' : 'hover:bg-[var(--s3)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Badge tone={urgencyTone(item.urgency)}>{item.urgency}</Badge>
                      <Badge tone={statusTone(item.status)}>{item.status}</Badge>
                      {item.kind === 'refusal' ? (
                        <Badge tone="bad">refusal</Badge>
                      ) : (
                        <Badge tone="neutral">{item.kind}</Badge>
                      )}
                    </div>
                    <span className="text-[11px] text-[var(--tx3)] tabular-nums">
                      {formatCents(item.requestedSpendCents)}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-[var(--tx)] line-clamp-2">{item.summary}</p>
                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-[var(--tx3)] tabular-nums">
                    <span>Tier: {item.assignedTier}</span>
                    <span>{new Date(item.createdAt).toLocaleTimeString()}</span>
                  </div>
                </button>
              );
            })
          )}
        </Panel>

        <Panel className="lg:col-span-7 p-5">
          {!selected ? (
            <div className="py-16 text-center text-xs text-[var(--tx3)]">
              Select an escalation from the left queue to inspect its Policy Envelope and respond.
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-[var(--ln)]">
                <div>
                  <div className="flex items-center gap-2 flex-wrap mb-1">
                    <Badge tone={urgencyTone(selected.urgency)}>{selected.urgency}</Badge>
                    <Badge tone={statusTone(selected.status)}>{selected.status}</Badge>
                    <Badge tone="neutral">Tier: {selected.assignedTier}</Badge>
                    {selected.irreversible ? <Badge tone="bad">irreversible</Badge> : null}
                  </div>
                  <h2 className="text-base font-semibold">{selected.summary}</h2>
                </div>
                <div className="text-right text-xs text-[var(--tx2)] tabular-nums">
                  <div>Spend estimate: {formatCents(selected.requestedSpendCents)}</div>
                  <div className="text-[11px] text-[var(--tx3)] flex items-center justify-end gap-1 mt-0.5">
                    <Clock className="h-3 w-3" />
                    {ACTIVE_STATUSES.has(selected.status)
                      ? `TTL ${formatCountdown(selected.expiresAt, nowMs)}`
                      : `Expired ${new Date(selected.expiresAt).toLocaleTimeString()}`}
                  </div>
                </div>
              </div>

              {selected.refusalReason ? (
                <div className="rounded-md border border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_10%,transparent)] p-3 text-xs">
                  <div className="font-semibold text-[var(--bad)] flex items-center gap-1.5 mb-1">
                    <ShieldAlert className="h-4 w-4" />
                    Agent refusal recorded
                  </div>
                  <p className="text-[var(--tx)]">{selected.refusalReason}</p>
                </div>
              ) : null}

              {selected.contextJson?.details ? (
                <div className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3 text-xs text-[var(--tx2)] whitespace-pre-wrap">
                  {selected.contextJson.details}
                </div>
              ) : null}

              {selected.contextJson?.options && selected.contextJson.options.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium">Structured options</span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {selected.contextJson.options.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setChosenOption(opt.id)}
                        className={`p-2.5 rounded-md border text-left text-xs cursor-pointer ${
                          chosenOption === opt.id
                            ? 'border-[var(--ac)] bg-[var(--s2)]'
                            : 'border-[var(--ln)] bg-[var(--bg)] hover:bg-[var(--s2)]'
                        }`}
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

              {selected.remoteSession ? (
                <div className="rounded-md border border-[var(--ln2)] bg-[var(--s2)] p-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs">
                    <div className="font-medium flex items-center gap-1.5">
                      <Monitor className="h-3.5 w-3.5 text-[var(--ac)]" />
                      Remote session attached ({selected.remoteSession.mode})
                    </div>
                    <div className="text-[var(--tx3)] tabular-nums mt-0.5">
                      Status: {selected.remoteSession.status}
                      {selected.targetDomain ? ` | Domain: ${selected.targetDomain}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="secondary" onClick={mintPortalLink} disabled={busy}>
                      <Copy className="h-3.5 w-3.5" />
                      Copy VA portal link
                    </Button>
                    <Button size="sm" variant="primary" onClick={attachRemote} disabled={busy}>
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open live screen
                    </Button>
                  </div>
                </div>
              ) : null}

              {portalLink ? (
                <div className="rounded-md border border-[var(--ln2)] bg-[var(--bg)] p-2.5 text-xs flex items-center justify-between gap-2">
                  <a
                    href={portalLink}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-[11px] text-[var(--ac)] underline truncate"
                  >
                    {portalLink}
                  </a>
                  <Badge tone="neutral">Zero-login portal</Badge>
                </div>
              ) : null}

              {attachInfo ? (
                <div className="rounded-md border border-[var(--ac)] bg-[var(--bg)] overflow-hidden">
                  {attachInfo.externalUrl ? (
                    <div className="p-3 text-xs font-mono break-all">
                      <a
                        href={attachInfo.externalUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[var(--ac)] underline"
                      >
                        Open external link: {attachInfo.externalUrl}
                      </a>
                    </div>
                  ) : attachInfo.embedUrl ? (
                    <div className="flex flex-col">
                      <iframe
                        key={attachInfo.embedUrl}
                        src={attachInfo.embedUrl}
                        title="Owner live remote screen"
                        className="w-full h-[360px] border-0 bg-[var(--bg)]"
                        allow="clipboard-write"
                      />
                      <div className="p-2.5 border-t border-[var(--ln)] bg-[var(--s1)] flex flex-wrap items-center gap-2">
                        <KeyRound className="h-3.5 w-3.5 text-[var(--ac)]" />
                        {vaultItems.length > 0 ? (
                          <Select
                            value={selectedVaultId}
                            onChange={(e) => setSelectedVaultId(e.target.value)}
                            className="h-8 w-44 text-xs"
                          >
                            {vaultItems.map((v) => (
                              <option key={v.id} value={v.id}>
                                {v.label}
                              </option>
                            ))}
                          </Select>
                        ) : null}
                        <Button
                          size="sm"
                          disabled={busy || !selectedVaultId}
                          onClick={() => ownerBlindFill('username')}
                        >
                          Inject user
                        </Button>
                        <Button
                          size="sm"
                          disabled={busy || !selectedVaultId}
                          onClick={() => ownerBlindFill('password')}
                        >
                          Inject pass
                        </Button>
                        <Button
                          size="sm"
                          disabled={busy || !selectedVaultId}
                          onClick={() => ownerBlindFill('totp')}
                        >
                          Inject TOTP
                        </Button>
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => ownerBlindFill('email_otp')}
                        >
                          Inject email OTP
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3 text-xs">
                <div className="font-medium text-[var(--tx2)] mb-1 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 text-[var(--ac)]" />
                  Deterministic Policy Gate trace
                </div>
                <ul className="space-y-0.5 text-[var(--tx3)] list-disc pl-4">
                  {(selected.policyEnvelopeJson?.reasons ?? []).length === 0 ? (
                    <li>Passed all deterministic checks within Policy Envelope.</li>
                  ) : (
                    selected.policyEnvelopeJson.reasons.map((r, idx) => <li key={idx}>{r}</li>)
                  )}
                </ul>
              </div>

              {ACTIVE_STATUSES.has(selected.status) && specialists.length > 0 ? (
                <div className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 font-medium text-[var(--tx2)]">
                    <UserPlus className="h-3.5 w-3.5 text-[var(--ac)]" />
                    Delegate to specialist
                  </div>
                  <div className="flex items-center gap-2">
                    <Select
                      value={selectedSpecialistId}
                      onChange={(e) => setSelectedSpecialistId(e.target.value)}
                      className="h-8 w-52 text-xs"
                    >
                      {specialists.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.displayName} ({s.trustTier})
                        </option>
                      ))}
                    </Select>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy || !selectedSpecialistId}
                      onClick={() => void assignToSpecialist()}
                    >
                      Dispatch
                    </Button>
                  </div>
                </div>
              ) : null}

              {ACTIVE_STATUSES.has(selected.status) ? (
                <div className="flex flex-col gap-3 pt-2 border-t border-[var(--ln)]">
                  <Field
                    label="Owner directive reply"
                    hint="Delivered directly to the waiting agent under your configured Owner Display Name."
                  >
                    <TextArea
                      rows={3}
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                      placeholder="Example: Solved the CAPTCHA and logged in. Continue with the export."
                    />
                  </Field>

                  <div className="flex flex-wrap gap-2">
                    {selected.kind !== 'refusal' ? (
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={busy}
                        onClick={() => resolve('approved', 'Approved. Go ahead.')}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Approve
                      </Button>
                    ) : null}
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        resolve(
                          'handled_externally_resume',
                          'Handled externally. Continue with the remaining work.',
                        )
                      }
                    >
                      Handled externally, resume
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        resolve('resume_with_instructions', 'Follow the clarified instructions above.')
                      }
                    >
                      Clarify and resume
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={busy}
                      onClick={() => resolve('terminate_task', 'Stop here and wrap up cleanly.')}
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Terminate task
                    </Button>
                    {selected.kind === 'refusal' ? (
                      <Button
                        variant="danger"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          resolve('refusal_upheld', 'Good catch. Refusal upheld, abort action.')
                        }
                      >
                        Uphold refusal
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className="rounded-md border border-[var(--ln)] bg-[var(--s2)] p-3 text-xs">
                  <div className="font-medium">Final directive: {selected.directiveType ?? selected.status}</div>
                  {selected.directiveMessage ? (
                    <div className="text-[var(--tx2)] mt-1">{selected.directiveMessage}</div>
                  ) : null}
                </div>
              )}

              {feedback ? (
                <div
                  className={`text-xs ${
                    feedback.tone === 'bad' ? 'text-[var(--bad)]' : 'text-[var(--good)]'
                  }`}
                >
                  {feedback.text}
                </div>
              ) : null}
            </div>
          )}
        </Panel>
      </div>
    </CockpitShell>
  );
}
