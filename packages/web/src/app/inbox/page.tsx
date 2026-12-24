'use client';

import clsx from 'clsx';
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FlaskConical,
  GripVertical,
  History,
  Inbox as InboxIcon,
  KeyRound,
  Maximize2,
  Minimize2,
  Monitor,
  PanelLeft,
  PanelRightClose,
  RefreshCw,
  Search,
  ShieldAlert,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { CockpitShell } from '@/components/cockpit-shell';
import { InboxCredentialsCard } from '@/components/inbox-credentials-card';
import { useToast } from '@/components/toast';
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Modal,
  Panel,
  Select,
  Skeleton,
  Switch,
  TextArea,
} from '@/components/ui';
import { ApiError, apiRequest } from '@/lib/api';
import {
  dollarsInputToCents,
  formatCentsUsd,
  formatCountdown,
  formatDirectiveLabel,
  formatKindLabel,
  formatRelativeTime,
  formatRemoteModeLabel,
  formatStatusLabel,
  formatTierLabel,
  formatTrustTierLabel,
} from '@/lib/format';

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

interface TimelineEvent {
  seq: number;
  eventType: string;
  actorKind: string;
  actorId: string | null;
  payloadJson: Record<string, unknown>;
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

const URGENCY_RANK: Record<string, number> = {
  critical: 3,
  high: 2,
  normal: 1,
};

const QUICK_REPLIES = [
  'CAPTCHA solved. Continue with the remaining steps.',
  'Signed in to the requested account. Resume your workflow.',
  'Approved within budget. Proceed cleanly.',
  'Stop here and roll back any pending changes.',
];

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

export default function InboxPage() {
  const toast = useToast();

  const [items, setItems] = useState<EscalationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'active' | 'owner' | 'specialist' | 'refusals' | 'all'>('active');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'urgency' | 'oldest' | 'newest'>('urgency');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  const [message, setMessage] = useState('');
  const [chosenOption, setChosenOption] = useState<string>('');
  const [attachInfo, setAttachInfo] = useState<{
    mode: string;
    wsUrl?: string;
    embedUrl?: string;
    externalUrl?: string;
  } | null>(null);
  const [fullscreenScreen, setFullscreenScreen] = useState(false);
  const [splitPct, setSplitPct] = useState<number>(() => {
    if (typeof window === 'undefined') return 42;
    const saved = Number(window.localStorage.getItem('ta_inbox_split_pct'));
    return Number.isFinite(saved) && saved >= 26 && saved <= 72 ? saved : 42;
  });
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [showQueueDrawer, setShowQueueDrawer] = useState(false);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const [portalLink, setPortalLink] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<TimelineEvent[]>([]);

  const [vaultItems, setVaultItems] = useState<{ id: string; label: string; domain: string }[]>([]);
  const [selectedVaultId, setSelectedVaultId] = useState('');
  const [specialists, setSpecialists] = useState<
    { id: string; displayName: string; trustTier: string }[]
  >([]);
  const [selectedSpecialistId, setSelectedSpecialistId] = useState('');

  // Custom Dry-Run Simulator Modal state
  const [simOpen, setSimOpen] = useState(false);
  const [simKind, setSimKind] = useState<
    'approval' | 'blocker' | 'human_task' | 'login_required' | 'refusal' | 'clarification'
  >('login_required');
  const [simUrgency, setSimUrgency] = useState<'normal' | 'high' | 'critical'>('high');
  const [simSummary, setSimSummary] = useState(
    'Test Google Sign-In handoff from cockpit simulator',
  );
  const [simSpendDollars, setSimSpendDollars] = useState('0.00');
  const [simIrreversible, setSimIrreversible] = useState(false);
  const [simIncludeSession, setSimIncludeSession] = useState(true);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [pollError, setPollError] = useState<string | null>(null);
  const deepLinkHandled = useRef(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const idParam = params.get('id');
    if (idParam) {
      setSelectedId(idParam);
      setMobileShowDetail(true);
    }
    if (params.get('simulate') === '1') {
      setSimOpen(true);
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
      setSelectedVaultId((prev) =>
        prev && vItems.some((v) => v.id === prev) ? prev : vItems[0]?.id || '',
      );
      const specList = settingsData.specialists ?? [];
      setSpecialists(specList);
      setSelectedSpecialistId((prev) =>
        prev && specList.some((s) => s.id === prev) ? prev : specList[0]?.id || '',
      );
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return;
      setPollError(err instanceof Error ? err.message : 'Unable to refresh inbox');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEscalations();
    const pollTimer = setInterval(() => void loadEscalations(), 12000);
    const tickTimer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      clearInterval(pollTimer);
      clearInterval(tickTimer);
    };
  }, [loadEscalations]);

  const counts = useMemo(
    () => ({
      active: items.filter((i) => ACTIVE_STATUSES.has(i.status)).length,
      owner: items.filter((i) => i.status === 'awaiting_owner').length,
      specialist: items.filter((i) => i.status === 'awaiting_specialist').length,
      refusals: items.filter((i) => i.kind === 'refusal').length,
      all: items.length,
    }),
    [items],
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const base = items.filter((item) => {
      if (filter === 'active' && !ACTIVE_STATUSES.has(item.status)) return false;
      if (filter === 'owner' && item.status !== 'awaiting_owner') return false;
      if (filter === 'specialist' && item.status !== 'awaiting_specialist') return false;
      if (filter === 'refusals' && item.kind !== 'refusal') return false;
      if (!q) return true;
      const hay = `${item.summary} ${item.kind} ${item.status} ${item.targetDomain ?? ''} ${item.contextJson?.details ?? ''} ${item.id}`.toLowerCase();
      return hay.includes(q);
    });

    return [...base].sort((a, b) => {
      if (sortBy === 'oldest') {
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      }
      if (sortBy === 'newest') {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
      const urgDiff = (URGENCY_RANK[b.urgency] ?? 0) - (URGENCY_RANK[a.urgency] ?? 0);
      if (urgDiff !== 0) return urgDiff;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [filter, items, searchQuery, sortBy]);

  const selected = filtered.find((i) => i.id === selectedId) ?? filtered[0] ?? null;

  // Load timeline for selected escalation
  const loadTimeline = useCallback(async (escalationId: string) => {
    try {
      const res = await apiRequest<{ events: TimelineEvent[] }>(
        `/v1/cockpit/escalations/${escalationId}/timeline`,
      );
      setTimeline(res.events);
    } catch {
      setTimeline([]);
    }
  }, []);

  useEffect(() => {
    setAttachInfo(null);
    setFullscreenScreen(false);
    setShowQueueDrawer(false);
    setPortalLink(null);
    setMessage('');
    setChosenOption('');
    if (selected?.id) {
      void loadTimeline(selected.id);
    } else {
      setTimeline([]);
    }
  }, [selected?.id, loadTimeline]);

  // Draggable T3-Code / Antigravity split-screen divider handler
  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: PointerEvent) => {
      const box = splitContainerRef.current?.getBoundingClientRect();
      if (!box || box.width <= 0) return;
      const rawPct = ((e.clientX - box.left) / box.width) * 100;
      const clamped = Math.max(26, Math.min(72, Math.round(rawPct * 10) / 10));
      setSplitPct(clamped);
    };
    const onUp = () => {
      setDraggingSplit(false);
      try {
        window.localStorage.setItem('ta_inbox_split_pct', String(splitPct));
      } catch {
        // ignore storage restrictions
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [draggingSplit, splitPct]);

  // Keyboard navigation (`j` / `k`) when not typing
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || simOpen) return;
      if (filtered.length === 0) return;
      const idx = filtered.findIndex((i) => i.id === selected?.id);
      if (e.key === 'j') {
        e.preventDefault();
        const next = filtered[Math.min(filtered.length - 1, idx + 1)];
        if (next) setSelectedId(next.id);
      } else if (e.key === 'k') {
        e.preventDefault();
        const prev = filtered[Math.max(0, idx - 1)];
        if (prev) setSelectedId(prev.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filtered, selected?.id, simOpen]);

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
      setFullscreenScreen(false);
      setPortalLink(null);
      toast.success(`Directive sent: ${formatDirectiveLabel(directiveType)}`);
      await loadEscalations();
      await loadTimeline(selected.id);
    } catch (err) {
      toast.error('Failed to send directive', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function attachRemote() {
    if (!selected) return;
    setBusy(true);
    try {
      const info = await apiRequest<{
        mode: string;
        wsUrl?: string;
        embedUrl?: string;
        externalUrl?: string;
      }>(`/v1/cockpit/escalations/${selected.id}/attach`, { method: 'POST' });
      setAttachInfo(info);
      toast.info('Connected to live remote session.');
    } catch (err) {
      toast.error('Unable to attach session', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function mintPortalLink() {
    if (!selected) return;
    setBusy(true);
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
      toast.success(
        copied ? 'Copied specialist portal link' : 'Generated specialist portal link',
        copied ? 'Single-use link is ready to share.' : 'Copy the URL shown in the detail panel.',
      );
    } catch (err) {
      toast.error('Unable to generate portal link', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function ownerBlindFill(field: 'username' | 'password' | 'totp' | 'email_otp') {
    if (!selected) return;
    setBusy(true);
    try {
      await apiRequest(`/v1/cockpit/escalations/${selected.id}/blind-fill`, {
        method: 'POST',
        body: JSON.stringify({
          itemId: field === 'email_otp' ? undefined : selectedVaultId,
          field,
        }),
      });
      toast.success(`Injected ${field.replace('_', ' ')} into live screen.`);
      await loadTimeline(selected.id);
    } catch (err) {
      toast.error('Blind-Fill failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function assignToSpecialist() {
    if (!selected || !selectedSpecialistId) return;
    setBusy(true);
    try {
      const res = await apiRequest<{
        specialist: { displayName: string };
        portalUrl: string | null;
      }>(`/v1/cockpit/escalations/${selected.id}/assign`, {
        method: 'POST',
        body: JSON.stringify({ specialistId: selectedSpecialistId }),
      });
      if (res.portalUrl) setPortalLink(res.portalUrl);
      toast.success(`Dispatched to ${res.specialist.displayName}`);
      await loadEscalations();
      await loadTimeline(selected.id);
    } catch (err) {
      toast.error('Unable to assign specialist', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function submitCustomSimulation(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<{ escalationId: string; portalUrl: string | null }>(
        '/v1/cockpit/simulate',
        {
          method: 'POST',
          body: JSON.stringify({
            kind: simKind,
            urgency: simUrgency,
            summary: simSummary.trim() || 'Simulated escalation from cockpit',
            spendEstimateCents: dollarsInputToCents(simSpendDollars),
            irreversible: simIrreversible,
            includeMockSession: simIncludeSession,
          }),
        },
      );
      setSimOpen(false);
      setFilter('active');
      setSelectedId(res.escalationId);
      setMobileShowDetail(true);
      setPortalLink(res.portalUrl);
      toast.success(
        'Simulation dispatched',
        'Policy Gate evaluated and configured alert channels notified.',
      );
      await loadEscalations();
    } catch (err) {
      toast.error('Simulation failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  const isSplitBrowserOpen = Boolean(attachInfo && (attachInfo.embedUrl || attachInfo.externalUrl));

  return (
    <CockpitShell
      title="Escalation inbox"
      subtitle="Live agent blockers, login handoffs, spend approvals, and recorded refusals (j/k to navigate)"
      fullWidth={isSplitBrowserOpen}
      onKillSwitchChanged={() => void loadEscalations()}
      onLiveEvent={() => {
        void loadEscalations();
        if (selected?.id) void loadTimeline(selected.id);
      }}
      headerActions={
        <div className="flex items-center gap-2">
          {isSplitBrowserOpen ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setShowQueueDrawer((v) => !v)}
            >
              <PanelLeft className="h-3.5 w-3.5" />
              <span>{showQueueDrawer ? 'Hide queue' : `Queue (${filtered.length})`}</span>
            </Button>
          ) : null}
          <Button size="sm" variant="secondary" onClick={() => setSimOpen(true)} disabled={busy}>
            <FlaskConical className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Simulate</span>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void loadEscalations()} aria-label="Refresh inbox">
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        </div>
      }
    >
      {/* Queue Controls: Filter Tabs + Search + Sort */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="inline-flex rounded-lg border border-[var(--ln)] bg-[var(--s1)] p-1 flex-wrap gap-0.5">
          {(
            [
              ['active', 'Needs action', counts.active],
              ['owner', 'Needs owner', counts.owner],
              ['specialist', 'With specialist', counts.specialist],
              ['refusals', 'Refusals', counts.refusals],
              ['all', 'All', counts.all],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={clsx(
                'inline-flex items-center gap-1.5 px-2.5 h-7 rounded-md text-xs font-medium cursor-pointer transition-colors',
                filter === key
                  ? 'bg-[var(--s2)] text-[var(--tx)] border border-[var(--ln2)]'
                  : 'text-[var(--tx2)] hover:text-[var(--tx)] border border-transparent',
              )}
            >
              <span>{label}</span>
              <span className="text-[10px] tabular-nums text-[var(--tx3)]">{count}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
          <div className="relative flex-1 sm:w-56">
            <Search className="h-3.5 w-3.5 text-[var(--tx3)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search summary, domain..."
              className="h-8 pl-8 text-xs"
            />
          </div>
          <Select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'urgency' | 'oldest' | 'newest')}
            className="h-8 w-36 text-xs"
          >
            <option value="urgency">Urgency first</option>
            <option value="oldest">Oldest waiting</option>
            <option value="newest">Newest first</option>
          </Select>
        </div>
      </div>

      {pollError ? (
        <div className="mb-3 rounded-md border border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_10%,transparent)] px-3 py-2 text-xs text-[var(--bad)]">
          Unable to refresh escalations: {pollError}
        </div>
      ) : null}

      {isSplitBrowserOpen && showQueueDrawer ? (
        <Panel className="mb-4 divide-y divide-[var(--ln)] overflow-hidden max-h-56 overflow-y-auto">
          {filtered.map((item) => {
            const isSelected = selected?.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSelectedId(item.id);
                  setShowQueueDrawer(false);
                }}
                className={clsx(
                  'w-full text-left px-3.5 py-2.5 transition-colors cursor-pointer border-l-2 flex items-center justify-between gap-3',
                  isSelected
                    ? 'bg-[var(--s2)] border-l-[var(--ac)]'
                    : 'border-l-transparent hover:bg-[var(--s3)]',
                )}
              >
                <span className="text-xs font-medium text-[var(--tx)] truncate">{item.summary}</span>
                <span className="text-[11px] text-[var(--tx3)] tabular-nums shrink-0">
                  {formatRelativeTime(item.createdAt, nowMs)}
                </span>
              </button>
            );
          })}
        </Panel>
      ) : null}

      <div
        ref={splitContainerRef}
        className={clsx(
          isSplitBrowserOpen
            ? 'flex flex-col lg:flex-row items-stretch gap-3 lg:gap-0'
            : 'grid grid-cols-1 lg:grid-cols-12 gap-4',
          draggingSplit && 'select-none cursor-col-resize',
        )}
      >
        {/* Queue List (hidden while split browser workspace is active unless drawer toggled) */}
        {!isSplitBrowserOpen ? (
          <Panel
            className={clsx(
              'lg:col-span-5 divide-y divide-[var(--ln)] overflow-hidden self-start',
              mobileShowDetail && selected ? 'hidden lg:block' : 'block',
            )}
          >
            {loading ? (
              <div className="p-4 flex flex-col gap-3">
                <Skeleton className="h-20" />
                <Skeleton className="h-20" />
                <Skeleton className="h-20" />
              </div>
            ) : filtered.length === 0 ? (
              <EmptyState
                icon={<InboxIcon className="h-5 w-5" />}
                title="Queue is clear"
                description="No escalations match this filter. Connected agents will appear here automatically when they call contact_owner."
                action={
                  <Button size="sm" variant="secondary" onClick={() => setSimOpen(true)}>
                    <FlaskConical className="h-3.5 w-3.5" />
                    Run dry-run simulation
                  </Button>
                }
              />
            ) : (
              filtered.map((item) => {
                const isSelected = selected?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(item.id);
                      setMobileShowDetail(true);
                    }}
                    className={clsx(
                      'w-full text-left p-3.5 transition-colors cursor-pointer border-l-2',
                      isSelected
                        ? 'bg-[var(--s2)] border-l-[var(--ac)]'
                        : 'border-l-transparent hover:bg-[var(--s3)]',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Badge tone={urgencyTone(item.urgency)}>{item.urgency}</Badge>
                        <Badge tone={statusTone(item.status)}>{formatStatusLabel(item.status)}</Badge>
                        <Badge tone={item.kind === 'refusal' ? 'bad' : 'neutral'}>
                          {formatKindLabel(item.kind)}
                        </Badge>
                      </div>
                      {item.requestedSpendCents > 0 ? (
                        <span className="text-[11px] font-medium text-[var(--tx)] tabular-nums">
                          {formatCentsUsd(item.requestedSpendCents)}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-sm font-medium text-[var(--tx)] line-clamp-2 leading-snug">
                      {item.summary}
                    </p>
                    <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--tx3)] tabular-nums">
                      <span className="truncate">{formatTierLabel(item.assignedTier)}</span>
                      <span className="shrink-0">{formatRelativeTime(item.createdAt, nowMs)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </Panel>
        ) : null}

        {/* Detail Pane (becomes left resizable IDE pane when browser split is open) */}
        <div
          style={isSplitBrowserOpen ? { flexBasis: `${splitPct}%` } : undefined}
          className={clsx(
            'min-w-0',
            isSplitBrowserOpen
              ? 'w-full lg:shrink-0 lg:grow-0'
              : 'lg:col-span-7',
            !isSplitBrowserOpen && !mobileShowDetail && selected ? 'hidden lg:block' : 'block',
          )}
        >
        <Panel
          className={clsx(
            'p-5 self-start',
            isSplitBrowserOpen && 'lg:max-h-[calc(100vh-145px)] lg:overflow-y-auto',
          )}
        >
          {!selected ? (
            <EmptyState
              icon={<InboxIcon className="h-5 w-5" />}
              title="Select an escalation"
              description="Choose an item from the queue to inspect its deterministic Policy Envelope, remote session, timeline, and issue a directive."
            />
          ) : (
            <div className="flex flex-col gap-4">
              <div className="lg:hidden">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setMobileShowDetail(false)}
                  className="-ml-2"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back to queue
                </Button>
              </div>

              <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[var(--ln)]">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap mb-1.5">
                    <Badge tone={urgencyTone(selected.urgency)}>{selected.urgency}</Badge>
                    <Badge tone={statusTone(selected.status)}>
                      {formatStatusLabel(selected.status)}
                    </Badge>
                    <Badge tone="neutral">{formatKindLabel(selected.kind)}</Badge>
                    <Badge tone="neutral">{formatTierLabel(selected.assignedTier)}</Badge>
                    {selected.irreversible ? <Badge tone="bad">Irreversible</Badge> : null}
                  </div>
                  <h2 className="text-base font-semibold leading-snug">{selected.summary}</h2>
                </div>
                <div className="text-right text-xs text-[var(--tx2)] tabular-nums shrink-0">
                  <div>Spend: {formatCentsUsd(selected.requestedSpendCents)}</div>
                  <div className="text-[11px] text-[var(--tx3)] flex items-center justify-end gap-1 mt-0.5">
                    <Clock className="h-3 w-3" />
                    {ACTIVE_STATUSES.has(selected.status)
                      ? `TTL ${formatCountdown(selected.expiresAt, nowMs)}`
                      : `Closed ${formatRelativeTime(selected.createdAt, nowMs)}`}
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
                <div className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3 text-xs text-[var(--tx2)] whitespace-pre-wrap leading-relaxed">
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

              {/* Primary 1-Click Browser Window + Hand Off to Agent Bar */}
              {ACTIVE_STATUSES.has(selected.status) ? (
                <div className="rounded-lg border border-[var(--ln2)] bg-[var(--s2)] p-3 flex flex-wrap items-center justify-between gap-2.5">
                  <div className="text-xs min-w-0">
                    <div className="font-semibold text-[var(--tx)] flex items-center gap-1.5">
                      <Monitor className="h-3.5 w-3.5 text-[var(--ac)] shrink-0" />
                      <span className="truncate">
                        {selected.remoteSession
                          ? selected.remoteSession.label ||
                            formatRemoteModeLabel(selected.remoteSession.mode)
                          : 'Browser window control'}
                      </span>
                    </div>
                    <div className="text-[11px] text-[var(--tx3)] tabular-nums mt-0.5">
                      {selected.remoteSession ? (
                        <>
                          Status: {selected.remoteSession.status}
                          {selected.targetDomain ? ` | Domain: ${selected.targetDomain}` : ''}
                        </>
                      ) : (
                        'No live remote browser session attached to this ticket.'
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {selected.remoteSession ? (
                      <>
                        <Button
                          size="sm"
                          variant={isSplitBrowserOpen ? 'secondary' : 'primary'}
                          onClick={() => {
                            if (isSplitBrowserOpen) {
                              setAttachInfo(null);
                              setFullscreenScreen(false);
                            } else {
                              void attachRemote();
                            }
                          }}
                          disabled={busy}
                        >
                          {isSplitBrowserOpen ? (
                            <>
                              <PanelRightClose className="h-3.5 w-3.5" />
                              Close browser window
                            </>
                          ) : (
                            <>
                              <Monitor className="h-3.5 w-3.5" />
                              Open browser window
                            </>
                          )}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={mintPortalLink}
                          disabled={busy}
                          title="Copy single-use specialist link"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          <span className="hidden sm:inline">VA link</span>
                        </Button>
                      </>
                    ) : null}
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() =>
                        void resolve(
                          'handled_externally_resume',
                          'Signed in and verified. Handing browser control back to agent.',
                        )
                      }
                    >
                      <Bot className="h-3.5 w-3.5 text-[var(--good)]" />
                      Hand off to agent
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

              {/* Assigned Gmail / Account Credentials + Live TOTP (Owner-only) */}
              {selected.kind === 'login_required' ||
              selected.loginProvider ||
              selected.remoteSession ||
              isSplitBrowserOpen ? (
                <InboxCredentialsCard
                  escalationId={selected.id}
                  targetDomain={selected.targetDomain}
                  selectedVaultId={selectedVaultId}
                  onSelectVaultId={setSelectedVaultId}
                  canBlindFill={Boolean(attachInfo?.embedUrl)}
                  busy={busy}
                  onBlindFill={(field) => void ownerBlindFill(field)}
                  onVaultUpdated={() => void loadEscalations()}
                />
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
                          {s.displayName} ({formatTrustTierLabel(s.trustTier)})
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
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_REPLIES.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setMessage(preset)}
                        className="rounded-full border border-[var(--ln2)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--tx2)] hover:text-[var(--tx)] hover:border-[var(--ac)] transition-colors cursor-pointer"
                      >
                        {preset.length > 42 ? `${preset.slice(0, 42)}...` : preset}
                      </button>
                    ))}
                  </div>

                  <Field
                    label="Owner directive reply"
                    hint="Delivered directly under your configured Owner Display Name. Press Ctrl+Enter to send."
                  >
                    <TextArea
                      rows={3}
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !busy) {
                          e.preventDefault();
                          if (message.trim()) {
                            void resolve('resume_with_instructions', message.trim());
                          } else if (selected.kind !== 'refusal') {
                            void resolve('approved', 'Approved. Go ahead.');
                          }
                        }
                      }}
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
                        resolve(
                          'resume_with_instructions',
                          'Follow the clarified instructions above.',
                        )
                      }
                    >
                      Clarify & resume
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
                  <div className="font-medium">
                    Final directive:{' '}
                    {selected.directiveType
                      ? formatDirectiveLabel(selected.directiveType)
                      : formatStatusLabel(selected.status)}
                  </div>
                  {selected.directiveMessage ? (
                    <div className="text-[var(--tx2)] mt-1">{selected.directiveMessage}</div>
                  ) : null}
                </div>
              )}

              {/* Escalation Lifecycle Timeline */}
              {timeline.length > 0 ? (
                <div className="pt-3 border-t border-[var(--ln)]">
                  <div className="text-xs font-medium text-[var(--tx2)] mb-2.5 flex items-center gap-1.5">
                    <History className="h-3.5 w-3.5 text-[var(--ac)]" />
                    Lifecycle timeline ({timeline.length})
                  </div>
                  <ol className="flex flex-col gap-2 border-l border-[var(--ln2)] pl-3.5 ml-1.5">
                    {timeline.map((ev) => (
                      <li key={ev.seq} className="relative text-xs">
                        <span className="h-2 w-2 rounded-full bg-[var(--ac)] absolute -left-[18.5px] top-1.5" />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-[11px] font-medium text-[var(--tx)]">
                            {ev.eventType}
                          </span>
                          <span className="text-[11px] text-[var(--tx3)] tabular-nums">
                            {new Date(ev.createdAt).toLocaleTimeString()}
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--tx3)]">
                          Actor: {ev.actorKind}
                          {ev.actorId ? ` (${ev.actorId})` : ''}
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              ) : null}
            </div>
          )}
        </Panel>
        </div>

        {/* Draggable IDE-Style Resizing Divider (T3 Code / Antigravity Split Screen) */}
        {isSplitBrowserOpen && attachInfo ? (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize ticket and browser split"
              title="Drag to resize split (double-click to reset)"
              onPointerDown={(e) => {
                e.preventDefault();
                setDraggingSplit(true);
              }}
              onDoubleClick={() => {
                setSplitPct(42);
                try {
                  window.localStorage.setItem('ta_inbox_split_pct', '42');
                } catch {}
              }}
              className="hidden lg:flex w-3 shrink-0 items-center justify-center cursor-col-resize group select-none"
            >
              <div
                className={clsx(
                  'w-1 h-16 rounded-full transition-colors flex items-center justify-center',
                  draggingSplit
                    ? 'bg-[var(--ac)]'
                    : 'bg-[var(--ln2)] group-hover:bg-[var(--ac)]',
                )}
              >
                <GripVertical className="h-3.5 w-3.5 text-[var(--tx3)] opacity-0 group-hover:opacity-100" />
              </div>
            </div>

            {/* Right Integrated Browser Pane */}
            <div
              className={clsx(
                'flex-1 min-w-0 rounded-lg border border-[var(--ac)] bg-[var(--s1)] overflow-hidden flex flex-col',
                fullscreenScreen
                  ? 'fixed inset-3 z-50 shadow-2xl'
                  : 'h-[580px] lg:h-[calc(100vh-145px)] lg:sticky lg:top-20',
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[var(--ln)] bg-[var(--s1)] text-xs shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <Monitor className="h-3.5 w-3.5 text-[var(--ac)] shrink-0" />
                  <span className="font-semibold text-[var(--tx)] truncate">
                    {selected?.remoteSession?.label || 'Live isolated browser window'}
                  </span>
                  <Badge tone="good">Interactive</Badge>
                </div>
                <div className="flex items-center gap-1.5">
                  {selected && ACTIVE_STATUSES.has(selected.status) ? (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      className="h-7 px-2.5 text-[11px]"
                      onClick={() =>
                        void resolve(
                          'handled_externally_resume',
                          'Signed in and verified. Handing browser control back to agent.',
                        )
                      }
                    >
                      <Bot className="h-3.5 w-3.5" />
                      Hand off to agent
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setFullscreenScreen((v) => !v)}
                    className="h-7 px-2 text-[11px]"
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
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setAttachInfo(null);
                      setFullscreenScreen(false);
                    }}
                    className="h-7 px-2 text-[11px]"
                    title="Close split browser pane"
                  >
                    <PanelRightClose className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              {attachInfo.externalUrl ? (
                <div className="p-4 text-xs font-mono break-all flex-1">
                  <a
                    href={attachInfo.externalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[var(--ac)] underline inline-flex items-center gap-1.5"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open external browser link: {attachInfo.externalUrl}
                  </a>
                </div>
              ) : attachInfo.embedUrl ? (
                <div className="relative flex-1 min-h-0 flex flex-col">
                  {/* Prevent iframe from swallowing pointer events while dragging the split divider */}
                  {draggingSplit ? (
                    <div className="absolute inset-0 z-20 cursor-col-resize bg-transparent" />
                  ) : null}
                  <iframe
                    key={attachInfo.embedUrl}
                    src={attachInfo.embedUrl}
                    title="Owner live isolated browser window"
                    className="w-full flex-1 border-0 bg-[#08090a]"
                    allow="clipboard-write"
                  />
                  <div className="px-3 py-2 border-t border-[var(--ln)] bg-[var(--s1)] flex flex-wrap items-center gap-2 shrink-0">
                    <KeyRound className="h-3.5 w-3.5 text-[var(--ac)] shrink-0" />
                    <span className="text-[11px] text-[var(--tx3)] mr-1">Blind-Fill into focus:</span>
                    {vaultItems.length > 0 ? (
                      <Select
                        value={selectedVaultId}
                        onChange={(e) => setSelectedVaultId(e.target.value)}
                        className="h-7 w-40 text-[11px]"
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
                      variant="secondary"
                      className="h-7 px-2.5 text-[11px]"
                      disabled={busy || !selectedVaultId}
                      onClick={() => void ownerBlindFill('username')}
                    >
                      Type email
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-7 px-2.5 text-[11px]"
                      disabled={busy || !selectedVaultId}
                      onClick={() => void ownerBlindFill('password')}
                    >
                      Type password
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-7 px-2.5 text-[11px]"
                      disabled={busy || !selectedVaultId}
                      onClick={() => void ownerBlindFill('totp')}
                    >
                      Type TOTP
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2.5 text-[11px]"
                      disabled={busy}
                      onClick={() => void ownerBlindFill('email_otp')}
                    >
                      Type email OTP
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </div>

      {/* Custom Dry-Run Simulator Modal */}
      <Modal
        open={simOpen}
        onClose={() => setSimOpen(false)}
        title="Dry-run escalation simulator"
        subtitle="Test your Policy Gate rules, spend ceilings, HQ Supervisor, Telegram/Bark alerts, and Specialist Portal."
        maxWidth="max-w-lg"
      >
        <form onSubmit={submitCustomSimulation} className="flex flex-col gap-3.5">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Request kind">
              <Select
                value={simKind}
                onChange={(e) =>
                  setSimKind(
                    e.target.value as
                      | 'approval'
                      | 'blocker'
                      | 'human_task'
                      | 'login_required'
                      | 'refusal'
                      | 'clarification',
                  )
                }
              >
                <option value="login_required">Login / 2FA</option>
                <option value="human_task">Human task (CAPTCHA)</option>
                <option value="approval">Spend / action approval</option>
                <option value="blocker">General blocker</option>
                <option value="clarification">Clarification</option>
                <option value="refusal">Agent safety refusal</option>
              </Select>
            </Field>
            <Field label="Urgency">
              <Select
                value={simUrgency}
                onChange={(e) =>
                  setSimUrgency(e.target.value as 'normal' | 'high' | 'critical')
                }
              >
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="critical">Critical (triggers Bark)</option>
              </Select>
            </Field>
          </div>

          <Field label="Summary">
            <Input
              required
              minLength={5}
              value={simSummary}
              onChange={(e) => setSimSummary(e.target.value)}
            />
          </Field>

          <Field label="Estimated spend (USD)" hint="Test how your single & 24h spend ceilings route.">
            <Input
              type="number"
              step="0.01"
              min="0"
              className="tabular-nums"
              value={simSpendDollars}
              onChange={(e) => setSimSpendDollars(e.target.value)}
            />
          </Field>

          <Switch
            checked={simIrreversible}
            onChange={setSimIrreversible}
            label="Irreversible action"
            description="Forces Owner tier regardless of spend ceiling."
          />

          <Switch
            checked={simIncludeSession}
            onChange={setSimIncludeSession}
            label="Attach mock noVNC browser session"
            description="Generates a zero-login Specialist Portal link for testing handoff."
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setSimOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={busy}>
              <FlaskConical className="h-3.5 w-3.5" />
              {busy ? 'Dispatching...' : 'Dispatch simulation'}
            </Button>
          </div>
        </form>
      </Modal>
    </CockpitShell>
  );
}
