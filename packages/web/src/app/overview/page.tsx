'use client';

import {
  Activity,
  ArrowRight,
  Bot,
  CheckCircle2,
  Circle,
  Clock,
  Inbox,
  Monitor,
  Play,
  ScrollText,
  Settings,
  Shield,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { CockpitShell } from '@/components/cockpit-shell';
import { useToast } from '@/components/toast';
import { Badge, Button, EmptyState, Panel, ProgressBar, Skeleton } from '@/components/ui';
import { apiRequest } from '@/lib/api';
import {
  formatAutonomyPresetLabel,
  formatCentsUsd,
  formatKindLabel,
  formatRelativeTime,
  formatStatusLabel,
  formatTeamProfileLabel,
  formatTierLabel,
} from '@/lib/format';

interface ScenarioPreviewRow {
  id: string;
  scenario: string;
  outcomeLabel: string;
  tone: 'good' | 'accent' | 'warn' | 'bad' | 'neutral';
  detail: string;
}

interface AnalyticsPayload {
  posture?: {
    teamProfile: string;
    autonomyPreset: string;
    hasHqConfigured: boolean;
    hasSpecialists: boolean;
  };
  behaviorPreview?: ScenarioPreviewRow[];
  summary: {
    totalEscalations: number;
    openEscalations: number;
    awaitingOwner: number;
    awaitingSpecialist: number;
    resolvedEscalations: number;
    hqAutoResolutionPct: number;
    medianResponseSeconds: number | null;
    activeRemoteSessions: number;
    killSwitchActive: boolean;
    offHoursActive: boolean;
  };
  tiers: {
    hqAgent: number;
    specialist: number;
    owner: number;
  };
  spend24h: {
    hqSpentCents: number;
    hqCapCents: number;
    vaSpentCents: number;
    vaCapCents: number;
  };
  dailyVolume: {
    date: string;
    label: string;
    total: number;
    hqAuto: number;
    human: number;
  }[];
  recentEscalations: {
    id: string;
    kind: string;
    urgency: string;
    status: string;
    summary: string;
    assignedTier: string;
    resolvedByTier: string | null;
    createdAt: string;
  }[];
  onboarding: {
    hasApiKey: boolean;
    hasAlertChannel: boolean;
    hasHqConfigured: boolean;
    hasVaultConfigured: boolean;
    hasFirstEscalation: boolean;
    hasResolvedEscalation: boolean;
  };
}

function formatDuration(sec: number | null): string {
  if (sec === null) return 'N/A';
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  if (mins < 60) return `${mins}m ${rem}s`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

function statusTone(status: string): 'good' | 'warn' | 'bad' | 'accent' | 'neutral' {
  if (status === 'resolved_for_agent') return 'good';
  if (status === 'awaiting_owner') return 'warn';
  if (status === 'halted_by_kill_switch' || status === 'upheld_refusal') return 'bad';
  if (status === 'awaiting_specialist' || status === 'hq_acting') return 'accent';
  return 'neutral';
}

export default function OverviewPage() {
  const toast = useToast();
  const [data, setData] = useState<AnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyPreset, setBusyPreset] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [hideCompletedChecklist, setHideCompletedChecklist] = useState(false);

  const loadAnalytics = useCallback(async () => {
    try {
      const res = await apiRequest<AnalyticsPayload>('/v1/cockpit/analytics');
      setData(res);
    } catch {
      // Handled by shell if unauthorized
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAnalytics();
    const tick = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(tick);
  }, [loadAnalytics]);

  async function applyOneClickPreset(
    autonomyPreset: 'full_autonomy' | 'delegated' | 'guided' | 'copilot',
    label: string,
  ) {
    setBusyPreset(true);
    try {
      const tz =
        typeof Intl !== 'undefined'
          ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
          : 'UTC';
      await apiRequest('/v1/cockpit/presets/apply', {
        method: 'POST',
        body: JSON.stringify({
          autonomyPreset,
          installStarterSops: true,
          timezone: tz,
        }),
      });
      toast.success(`Switched to ${label}`, 'Policy Gate, Vault rules, and SOPs updated live.');
      await loadAnalytics();
    } catch (err) {
      toast.error('Unable to apply preset', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyPreset(false);
    }
  }

  const checklistSteps = data
    ? [
        {
          id: 'api_key',
          done: data.onboarding.hasApiKey,
          label: 'Mint an Agent API key and connect MCP',
          hint: 'Generate a scoped key and copy the config for Claude Code, Codex, Cursor, or Antigravity.',
          href: '/setup?tab=agents',
          cta: 'Connect agent',
        },
        {
          id: 'channel',
          done: data.onboarding.hasAlertChannel,
          label: 'Connect an Owner alert channel',
          hint: 'Add Telegram interactive replies, Bark critical override push, or Resend email.',
          href: '/setup?tab=channels',
          cta: 'Add channel',
        },
        {
          id: 'hq',
          done: data.onboarding.hasHqConfigured || data.posture?.autonomyPreset === 'full_autonomy',
          label: 'Configure Tier 1 HQ Supervisor (or Just Act)',
          hint: 'Attach OpenAI/Anthropic/Ollama or use Just Act for instant policy-backed unblocks.',
          href: '/setup?tab=hq',
          cta: 'Configure HQ',
        },
        {
          id: 'vault',
          done: data.onboarding.hasVaultConfigured,
          label: 'Enable Credential Vault or add a login item',
          hint: 'Connect live Bitwarden or store encrypted logins for zero-knowledge Blind-Fill.',
          href: '/policies?tab=vault',
          cta: 'Open vault',
        },
        {
          id: 'simulate',
          done: data.onboarding.hasFirstEscalation,
          label: 'Run your first escalation or simulation',
          hint: 'Verify policy routing, alerts, and handoff links with the dry-run simulator.',
          href: '/inbox?simulate=1',
          cta: 'Simulate',
        },
        {
          id: 'resolve',
          done: data.onboarding.hasResolvedEscalation,
          label: 'Resolve an escalation end-to-end',
          hint: 'Verify a directive returns cleanly to the waiting agent and logs to the audit chain.',
          href: '/inbox',
          cta: 'Open inbox',
        },
      ]
    : [];

  const completedSteps = checklistSteps.filter((s) => s.done).length;
  const maxDailyTotal = Math.max(1, ...(data?.dailyVolume.map((d) => d.total) ?? [1]));
  const isJustAct = data?.posture?.autonomyPreset === 'full_autonomy';

  return (
    <CockpitShell
      title="Overview"
      subtitle="Live operational health, one-click autonomy posture, spend guardrails, and readiness"
      onKillSwitchChanged={() => void loadAnalytics()}
      onLiveEvent={() => void loadAnalytics()}
      headerActions={
        <div className="flex items-center gap-2">
          <Link href="/get-started">
            <Button variant="secondary" size="sm">
              <Sparkles className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Quick setup</span>
            </Button>
          </Link>
          <Link href="/inbox?simulate=1">
            <Button variant="primary" size="sm">
              <Play className="h-3.5 w-3.5" />
              Simulate
            </Button>
          </Link>
        </div>
      }
    >
      {loading || !data ? (
        <div className="flex flex-col gap-5">
          <Skeleton className="h-28" />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
          <Skeleton className="h-56" />
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          {/* Ergonomic Autonomy Posture & One-Click "Just Act" Bar */}
          <Panel className="p-5 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold">Autonomy posture</h2>
                  <Badge tone={isJustAct ? 'good' : 'accent'}>
                    {formatAutonomyPresetLabel(data.posture?.autonomyPreset)}
                  </Badge>
                  <Badge tone="neutral">
                    {formatTeamProfileLabel(data.posture?.teamProfile)}
                  </Badge>
                </div>
                <p className="text-xs text-[var(--tx2)] mt-1 max-w-2xl">
                  {isJustAct
                    ? 'Full Autonomy ("Just Act") is active: reversible approvals and routine blockers resolve automatically within your policy caps. Payment cards, irreversible actions, and Kill Switch remain strictly enforced.'
                    : 'Switch presets in one click to control how freely your agents act without hand-editing dozens of rules.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {!isJustAct ? (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busyPreset}
                    onClick={() =>
                      void applyOneClickPreset('full_autonomy', 'Just Act (Full Autonomy)')
                    }
                  >
                    <Zap className="h-3.5 w-3.5" />
                    Enable Just Act
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busyPreset}
                    onClick={() => void applyOneClickPreset('guided', 'Guided Autonomy')}
                  >
                    Switch to Guided
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busyPreset}
                  onClick={() => void applyOneClickPreset('copilot', 'Ask Me First')}
                >
                  Ask First
                </Button>
                <Link href="/get-started">
                  <Button variant="secondary" size="sm">
                    <Sparkles className="h-3.5 w-3.5" />
                    60s Setup Wizard
                  </Button>
                </Link>
              </div>
            </div>

            {data.behaviorPreview && data.behaviorPreview.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-3 border-t border-[var(--ln)]">
                {data.behaviorPreview.slice(0, 4).map((row) => (
                  <div
                    key={row.id}
                    className="rounded-md border border-[var(--ln)] bg-[var(--bg)] px-3 py-2 flex flex-col gap-1"
                  >
                    <div className="text-[11px] text-[var(--tx3)] truncate">{row.scenario}</div>
                    <div>
                      <Badge tone={row.tone}>{row.outcomeLabel}</Badge>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </Panel>

          {/* KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Panel className="p-4 flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs text-[var(--tx2)]">
                <span>Open queue</span>
                <Inbox className="h-4 w-4 text-[var(--ac)]" />
              </div>
              <div className="text-2xl font-semibold tabular-nums tracking-[-0.02em]">
                {data.summary.openEscalations}
              </div>
              <div className="text-[11px] text-[var(--tx3)] tabular-nums">
                {data.summary.awaitingOwner} awaiting owner, {data.summary.awaitingSpecialist} with
                specialists
              </div>
            </Panel>

            <Panel className="p-4 flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs text-[var(--tx2)]">
                <span>HQ auto-resolution</span>
                <Bot className="h-4 w-4 text-[var(--ac)]" />
              </div>
              <div className="text-2xl font-semibold tabular-nums tracking-[-0.02em]">
                {data.summary.hqAutoResolutionPct}%
              </div>
              <div className="text-[11px] text-[var(--tx3)] tabular-nums">
                {data.tiers.hqAgent} HQ, {data.tiers.specialist} VA, {data.tiers.owner} owner
              </div>
            </Panel>

            <Panel className="p-4 flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs text-[var(--tx2)]">
                <span>Median response time</span>
                <Clock className="h-4 w-4 text-[var(--ac)]" />
              </div>
              <div className="text-2xl font-semibold tabular-nums tracking-[-0.02em]">
                {formatDuration(data.summary.medianResponseSeconds)}
              </div>
              <div className="text-[11px] text-[var(--tx3)] tabular-nums">
                Across {data.summary.resolvedEscalations} resolved escalation(s)
              </div>
            </Panel>

            <Panel className="p-4 flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs text-[var(--tx2)]">
                <span>Active remote screens</span>
                <Monitor className="h-4 w-4 text-[var(--ac)]" />
              </div>
              <div className="text-2xl font-semibold tabular-nums tracking-[-0.02em]">
                {data.summary.activeRemoteSessions}
              </div>
              <div className="text-[11px] text-[var(--tx3)]">
                {data.summary.offHoursActive ? 'Off-hours guard active' : 'Normal operating hours'}
              </div>
            </Panel>
          </div>

          {/* Interactive Getting Started Checklist */}
          {!(completedSteps === checklistSteps.length && hideCompletedChecklist) ? (
            <Panel className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold">Workspace readiness checklist</h2>
                    <Badge tone={completedSteps === checklistSteps.length ? 'good' : 'accent'}>
                      {completedSteps} / {checklistSteps.length} ready
                    </Badge>
                  </div>
                  <p className="text-xs text-[var(--tx2)] mt-0.5">
                    Prefer a guided flow? Launch the 60-second Quick Setup Wizard above.
                  </p>
                </div>
                {completedSteps === checklistSteps.length ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setHideCompletedChecklist(true)}
                  >
                    Dismiss checklist
                  </Button>
                ) : null}
              </div>

              <ProgressBar value={completedSteps} max={checklistSteps.length} className="mb-4" />

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {checklistSteps.map((stepItem) => (
                  <div
                    key={stepItem.id}
                    className="rounded-md border border-[var(--ln)] bg-[var(--bg)] px-3.5 py-3 flex items-start justify-between gap-3"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      {stepItem.done ? (
                        <CheckCircle2 className="h-4 w-4 text-[var(--good)] shrink-0 mt-0.5" />
                      ) : (
                        <Circle className="h-4 w-4 text-[var(--tx3)] shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[var(--tx)]">{stepItem.label}</div>
                        <div className="text-[11px] text-[var(--tx3)] mt-0.5 leading-snug">
                          {stepItem.hint}
                        </div>
                      </div>
                    </div>
                    {!stepItem.done ? (
                      <Link href={stepItem.href} className="shrink-0">
                        <Button variant="secondary" size="sm">
                          {stepItem.cta}
                        </Button>
                      </Link>
                    ) : (
                      <Badge tone="good">Done</Badge>
                    )}
                  </div>
                ))}
              </div>
            </Panel>
          ) : null}

          {/* Volume Chart + Spend Guardrails */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <Panel className="lg:col-span-7 p-5 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold">7-day escalation volume</h2>
                  <p className="text-xs text-[var(--tx2)]">
                    Total requests per day, comparing Tier 1 HQ auto-resolution against human triage
                  </p>
                </div>
                <Badge tone="neutral" className="tabular-nums">
                  {data.summary.totalEscalations} total
                </Badge>
              </div>

              <div className="grid grid-cols-7 gap-2 items-end h-40 pt-4">
                {data.dailyVolume.map((day) => {
                  const totalPct = Math.round((day.total / maxDailyTotal) * 100);
                  const hqPct = day.total > 0 ? Math.round((day.hqAuto / day.total) * 100) : 0;
                  return (
                    <div key={day.date} className="flex flex-col items-center gap-1.5 h-full">
                      <div className="text-[11px] font-medium tabular-nums text-[var(--tx2)]">
                        {day.total}
                      </div>
                      <div className="flex-1 w-full flex items-end justify-center">
                        <div
                          className="w-full max-w-[36px] rounded-t-sm bg-[var(--s3)] border border-[var(--ln2)] overflow-hidden flex flex-col justify-end transition-all"
                          style={{ height: `${Math.max(day.total > 0 ? 12 : 4, totalPct)}%` }}
                          title={`${day.date}: ${day.total} total (${day.hqAuto} HQ auto, ${day.human} human)`}
                        >
                          {day.hqAuto > 0 ? (
                            <div
                              className="w-full bg-[var(--good)]"
                              style={{ height: `${hqPct}%` }}
                            />
                          ) : null}
                          {day.total - day.hqAuto > 0 ? (
                            <div
                              className="w-full bg-[var(--ac)]"
                              style={{ height: `${100 - hqPct}%` }}
                            />
                          ) : null}
                        </div>
                      </div>
                      <div className="text-[11px] text-[var(--tx3)]">{day.label}</div>
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-4 text-[11px] text-[var(--tx2)] pt-2 border-t border-[var(--ln)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-xs bg-[var(--good)]" />
                  Tier 1 HQ / Just Act auto-resolved
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-xs bg-[var(--ac)]" />
                  Human specialist / Owner / Open
                </span>
              </div>
            </Panel>

            <div className="lg:col-span-5 flex flex-col gap-5">
              <Panel className="p-5 flex flex-col gap-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold">24-hour spend guardrails</h2>
                    <p className="text-xs text-[var(--tx2)]">
                      Deterministic rolling caps enforced before any tier executes
                    </p>
                  </div>
                  <Link href="/policies">
                    <Button variant="ghost" size="sm">
                      Fine-tune
                    </Button>
                  </Link>
                </div>

                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-xs tabular-nums">
                      <span className="text-[var(--tx2)]">Tier 1 HQ daily spend</span>
                      <span className="font-medium">
                        {formatCentsUsd(data.spend24h.hqSpentCents)} /{' '}
                        {formatCentsUsd(data.spend24h.hqCapCents)}
                      </span>
                    </div>
                    <ProgressBar
                      value={data.spend24h.hqSpentCents}
                      max={data.spend24h.hqCapCents}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-xs tabular-nums">
                      <span className="text-[var(--tx2)]">Tier 2 Specialist daily spend</span>
                      <span className="font-medium">
                        {formatCentsUsd(data.spend24h.vaSpentCents)} /{' '}
                        {formatCentsUsd(data.spend24h.vaCapCents)}
                      </span>
                    </div>
                    <ProgressBar
                      value={data.spend24h.vaSpentCents}
                      max={data.spend24h.vaCapCents}
                    />
                  </div>
                </div>
              </Panel>

              <Panel className="p-5 flex flex-col gap-3">
                <h2 className="text-sm font-semibold">Quick operations</h2>
                <div className="grid grid-cols-2 gap-2">
                  <Link href="/inbox">
                    <Button variant="secondary" size="sm" className="w-full justify-start">
                      <Inbox className="h-3.5 w-3.5 text-[var(--ac)]" />
                      Open inbox
                    </Button>
                  </Link>
                  <Link href="/setup?tab=diagnostics">
                    <Button variant="secondary" size="sm" className="w-full justify-start">
                      <Activity className="h-3.5 w-3.5 text-[var(--ac)]" />
                      Diagnostics
                    </Button>
                  </Link>
                  <Link href="/policies?tab=vault">
                    <Button variant="secondary" size="sm" className="w-full justify-start">
                      <Shield className="h-3.5 w-3.5 text-[var(--ac)]" />
                      Vault rules
                    </Button>
                  </Link>
                  <Link href="/audit">
                    <Button variant="secondary" size="sm" className="w-full justify-start">
                      <ScrollText className="h-3.5 w-3.5 text-[var(--ac)]" />
                      Verify ledger
                    </Button>
                  </Link>
                </div>
              </Panel>
            </div>
          </div>

          {/* Recent Escalations */}
          <Panel className="p-5">
            <div className="flex items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-sm font-semibold">Recent escalations</h2>
                <p className="text-xs text-[var(--tx2)]">
                  Latest agent requests across all three resolution tiers
                </p>
              </div>
              <Link href="/inbox">
                <Button variant="ghost" size="sm">
                  View all
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </Link>
            </div>

            {data.recentEscalations.length === 0 ? (
              <EmptyState
                icon={<ShieldCheck className="h-5 w-5" />}
                title="No escalations yet"
                description="Run the 60-second setup wizard or trigger a dry-run simulation to see your active posture in action."
                action={
                  <div className="flex items-center gap-2">
                    <Link href="/get-started">
                      <Button variant="primary" size="sm">
                        <Sparkles className="h-3.5 w-3.5" />
                        Launch Quick Setup
                      </Button>
                    </Link>
                    <Link href="/setup?tab=agents">
                      <Button variant="secondary" size="sm">
                        <Settings className="h-3.5 w-3.5" />
                        Connect MCP
                      </Button>
                    </Link>
                  </div>
                }
              />
            ) : (
              <div className="divide-y divide-[var(--ln)] border border-[var(--ln)] rounded-md overflow-hidden">
                {data.recentEscalations.map((esc) => (
                  <Link
                    key={esc.id}
                    href={`/inbox?id=${encodeURIComponent(esc.id)}`}
                    className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 px-4 py-3 bg-[var(--bg)] hover:bg-[var(--s2)] transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 mb-1">
                        <Badge tone={statusTone(esc.status)}>{formatStatusLabel(esc.status)}</Badge>
                        <Badge tone="neutral">{formatKindLabel(esc.kind)}</Badge>
                        <span className="text-[11px] text-[var(--tx3)]">
                          {formatTierLabel(esc.resolvedByTier ?? esc.assignedTier)}
                        </span>
                      </div>
                      <div className="text-xs font-medium text-[var(--tx)] truncate">
                        {esc.summary}
                      </div>
                    </div>
                    <div className="text-[11px] text-[var(--tx3)] tabular-nums shrink-0">
                      {formatRelativeTime(esc.createdAt, nowMs)}
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </Panel>
        </div>
      )}
    </CockpitShell>
  );
}
