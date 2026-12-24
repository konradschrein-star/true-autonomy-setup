'use client';

import {
  ArrowRight,
  BellRing,
  Bot,
  CheckCircle2,
  Cpu,
  Inbox,
  KeyRound,
  LayoutDashboard,
  Pencil,
  Play,
  Settings2,
  Shield,
  ShieldCheck,
  Terminal,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { Badge, Button, Panel } from '@/components/ui';
import {
  formatAutonomyPresetLabel,
  formatCentsUsd,
  formatTeamProfileLabel,
} from '@/lib/format';

export type Step3SectionTab = 'hq' | 'alerts' | 'vault' | 'team';

export interface ReadySummaryProps {
  workspaceName: string;
  ownerDisplayName: string;
  teamProfile: string;
  autonomyPreset: string;
  hqSingleSpendCapCents: number;
  vaSingleSpendCapCents: number;
  hqScreenSimpleHumanTasks: boolean;
  offHoursEnabled: boolean;
  hqConfig: {
    provider: string;
    modelName: string;
    endpointUrl: string;
  } | null;
  runpodStatus: {
    status: string;
    mode: string;
    modelName: string;
  } | null;
  channels: { id: string; kind: string; label: string; enabled: boolean }[];
  vaultAdapterKind: 'bitwarden_serve' | 'builtin_vault' | null;
  vaultItemsCount: number;
  verificationInboxesCount: number;
  specialistsCount: number;
  membersCount: number;
  sopsCount: number;
  rulesCount: number;
  apiKeysCount: number;
  busyTest: boolean;
  liveTestResult: {
    escalationId: string;
    status: string;
    assignedTier: string;
  } | null;
  onRunLiveTest: () => void;
  onReconfigure: (step?: number, step3Tab?: Step3SectionTab) => void;
}

export function QuickSetupReady({
  workspaceName,
  ownerDisplayName,
  teamProfile,
  autonomyPreset,
  hqSingleSpendCapCents,
  vaSingleSpendCapCents,
  hqScreenSimpleHumanTasks,
  offHoursEnabled,
  hqConfig,
  runpodStatus,
  channels,
  vaultAdapterKind,
  vaultItemsCount,
  verificationInboxesCount,
  specialistsCount,
  membersCount,
  sopsCount,
  rulesCount,
  apiKeysCount,
  busyTest,
  liveTestResult,
  onRunLiveTest,
  onReconfigure,
}: ReadySummaryProps) {
  const isJustAct = autonomyPreset === 'full_autonomy';
  const activeChannelKinds = Array.from(
    new Set(channels.filter((c) => c.enabled).map((c) => c.kind)),
  );

  return (
    <div className="flex flex-col gap-5">
      {/* Hero Ready Banner */}
      <Panel className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5 max-w-2xl">
            <div className="h-11 w-11 rounded-lg border border-[var(--good)] bg-[color-mix(in_srgb,var(--good)_12%,transparent)] flex items-center justify-center shrink-0">
              <CheckCircle2 className="h-5 w-5 text-[var(--good)]" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold tracking-[-0.02em] text-[var(--tx)]">
                  You are ready to go
                </h2>
                <Badge tone="good">Configured</Badge>
                <Badge tone={isJustAct ? 'good' : 'accent'}>
                  {formatAutonomyPresetLabel(autonomyPreset)}
                </Badge>
                <Badge tone="neutral">{formatTeamProfileLabel(teamProfile)}</Badge>
              </div>
              <p className="text-xs text-[var(--tx2)] mt-1.5 leading-relaxed">
                <span className="font-medium text-[var(--tx)]">{workspaceName}</span> is live and
                ready to handle agent escalations under the opaque facade{' '}
                <span className="font-medium text-[var(--tx)]">{ownerDisplayName}</span>. No further
                setup is required unless you want to customize a module below.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link href="/overview">
              <Button variant="primary" size="sm">
                <LayoutDashboard className="h-3.5 w-3.5" />
                Open Overview
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </Link>
            <Link href="/inbox">
              <Button variant="secondary" size="sm">
                <Inbox className="h-3.5 w-3.5" />
                Open Inbox
              </Button>
            </Link>
            <Button variant="secondary" size="sm" disabled={busyTest} onClick={onRunLiveTest}>
              <Play className="h-3.5 w-3.5" />
              {busyTest ? 'Testing...' : 'Run $25 live test'}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => onReconfigure(1)}>
              <Settings2 className="h-3.5 w-3.5" />
              Reconfigure setup
            </Button>
          </div>
        </div>

        {liveTestResult ? (
          <div className="mt-4 rounded-md border border-[var(--ln2)] bg-[var(--bg)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="flex items-center gap-2 text-[var(--tx)]">
              <ShieldCheck className="h-4 w-4 text-[var(--good)] shrink-0" />
              <span>
                Live test completed:{' '}
                <span className="font-medium">
                  {liveTestResult.status === 'resolved_for_agent'
                    ? 'Auto-resolved cleanly within policy bounds'
                    : `Routed (${liveTestResult.status})`}
                </span>
              </span>
            </span>
            <Link
              href={`/inbox?id=${encodeURIComponent(liveTestResult.escalationId)}`}
              className="text-[var(--ac)] underline font-medium"
            >
              Inspect in Inbox
            </Link>
          </div>
        ) : null}
      </Panel>

      {/* 6-Module Live Configuration Matrix (Jump straight to edit any part of the software) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {/* 1. Workspace & Policy Posture */}
        <Panel className="p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--tx)]">
              <Shield className="h-4 w-4 text-[var(--ac)]" />
              Posture, caps & schedule
            </div>
            <Badge tone="good">Active</Badge>
          </div>
          <div className="flex flex-col gap-1 text-[11px] text-[var(--tx2)] tabular-nums flex-1">
            <div>
              Facade: <span className="text-[var(--tx)] font-medium">{ownerDisplayName}</span>
            </div>
            <div>
              Caps: HQ {formatCentsUsd(hqSingleSpendCapCents)} | VA{' '}
              {formatCentsUsd(vaSingleSpendCapCents)}
            </div>
            <div>
              VA Cost-Shield:{' '}
              <span className="text-[var(--tx)]">{hqScreenSimpleHumanTasks ? 'ON' : 'OFF'}</span> |
              Off-hours: <span className="text-[var(--tx)]">{offHoursEnabled ? 'ON' : 'OFF'}</span>
            </div>
          </div>
          <div className="pt-2 border-t border-[var(--ln)] flex items-center justify-between">
            <button
              type="button"
              onClick={() => onReconfigure(2)}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ac)] hover:underline cursor-pointer"
            >
              <Pencil className="h-3 w-3" />
              Edit posture & rules
            </button>
            <Link href="/policies" className="text-[11px] text-[var(--tx3)] hover:text-[var(--tx)]">
              Full policies
            </Link>
          </div>
        </Panel>

        {/* 2. HQ Supervisor & RunPod Qwen4 */}
        <Panel className="p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--tx)]">
              <Bot className="h-4 w-4 text-[var(--ac)]" />
              HQ Brain & RunPod GPU
            </div>
            <Badge tone={hqConfig?.endpointUrl || isJustAct ? 'good' : 'neutral'}>
              {hqConfig?.endpointUrl ? 'Connected' : isJustAct ? 'Just Act fast-path' : 'Optional'}
            </Badge>
          </div>
          <div className="flex flex-col gap-1 text-[11px] text-[var(--tx2)] flex-1">
            <div className="truncate">
              {hqConfig?.endpointUrl
                ? `${hqConfig.provider}: ${hqConfig.modelName || hqConfig.endpointUrl}`
                : isJustAct
                  ? 'Policy-backed instant approvals active without an external LLM key.'
                  : 'No external HQ model connected yet.'}
            </div>
            <div className="flex items-center gap-1.5 text-[var(--tx3)]">
              <Cpu className="h-3 w-3 shrink-0" />
              <span className="truncate">
                RunPod Qwen4:{' '}
                {runpodStatus
                  ? `${runpodStatus.status} (${runpodStatus.mode})`
                  : 'Not provisioned'}
              </span>
            </div>
          </div>
          <div className="pt-2 border-t border-[var(--ln)] flex items-center justify-between">
            <button
              type="button"
              onClick={() => onReconfigure(3, 'hq')}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ac)] hover:underline cursor-pointer"
            >
              <Pencil className="h-3 w-3" />
              Configure HQ / RunPod
            </button>
            <Link
              href="/setup?tab=hq"
              className="text-[11px] text-[var(--tx3)] hover:text-[var(--tx)]"
            >
              HQ settings
            </Link>
          </div>
        </Panel>

        {/* 3. Alerts & Channels */}
        <Panel className="p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--tx)]">
              <BellRing className="h-4 w-4 text-[var(--ac)]" />
              Alerts & channels
            </div>
            <Badge tone={activeChannelKinds.length > 0 ? 'good' : 'neutral'} className="tabular-nums">
              {activeChannelKinds.length > 0
                ? `${activeChannelKinds.length} connected`
                : 'Optional'}
            </Badge>
          </div>
          <div className="flex flex-wrap gap-1.5 flex-1 items-start content-start">
            {activeChannelKinds.length > 0 ? (
              activeChannelKinds.map((kind) => (
                <Badge key={kind} tone="neutral">
                  {kind}
                </Badge>
              ))
            ) : (
              <p className="text-[11px] text-[var(--tx2)]">
                Add Telegram, Bark, Slack, Discord, Resend email, or a signed webhook anytime.
              </p>
            )}
          </div>
          <div className="pt-2 border-t border-[var(--ln)] flex items-center justify-between">
            <button
              type="button"
              onClick={() => onReconfigure(3, 'alerts')}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ac)] hover:underline cursor-pointer"
            >
              <Pencil className="h-3 w-3" />
              Configure channels
            </button>
            <Link
              href="/setup?tab=channels"
              className="text-[11px] text-[var(--tx3)] hover:text-[var(--tx)]"
            >
              Channel tools
            </Link>
          </div>
        </Panel>

        {/* 4. Credential Vault & Verification OTP */}
        <Panel className="p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--tx)]">
              <KeyRound className="h-4 w-4 text-[var(--ac)]" />
              Vault & Email OTP
            </div>
            <Badge
              tone={vaultItemsCount > 0 || vaultAdapterKind === 'bitwarden_serve' ? 'good' : 'neutral'}
            >
              {vaultAdapterKind === 'bitwarden_serve'
                ? 'Bitwarden'
                : vaultItemsCount > 0
                  ? 'Built-in Vault'
                  : 'Optional'}
            </Badge>
          </div>
          <div className="flex flex-col gap-1 text-[11px] text-[var(--tx2)] tabular-nums flex-1">
            <div>
              Saved logins: <span className="text-[var(--tx)] font-medium">{vaultItemsCount}</span>{' '}
              | OTP inboxes:{' '}
              <span className="text-[var(--tx)] font-medium">{verificationInboxesCount}</span>
            </div>
            <div className="text-[var(--tx3)]">Payment cards unconditionally hard-blocked.</div>
          </div>
          <div className="pt-2 border-t border-[var(--ln)] flex items-center justify-between">
            <button
              type="button"
              onClick={() => onReconfigure(3, 'vault')}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ac)] hover:underline cursor-pointer"
            >
              <Pencil className="h-3 w-3" />
              Configure Vault & OTP
            </button>
            <Link
              href="/policies?tab=vault"
              className="text-[11px] text-[var(--tx3)] hover:text-[var(--tx)]"
            >
              Vault console
            </Link>
          </div>
        </Panel>

        {/* 5. VAs, Team & Standing SOPs */}
        <Panel className="p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--tx)]">
              <Users className="h-4 w-4 text-[var(--ac)]" />
              VAs, Team & SOPs
            </div>
            <Badge tone={specialistsCount > 0 || sopsCount > 0 ? 'good' : 'neutral'} className="tabular-nums">
              {specialistsCount} VA | {sopsCount} SOP
            </Badge>
          </div>
          <div className="flex flex-col gap-1 text-[11px] text-[var(--tx2)] tabular-nums flex-1">
            <div>
              Specialists / VAs:{' '}
              <span className="text-[var(--tx)] font-medium">{specialistsCount}</span> | Operators:{' '}
              <span className="text-[var(--tx)] font-medium">{membersCount}</span>
            </div>
            <div>
              Standing SOPs: <span className="text-[var(--tx)] font-medium">{sopsCount}</span> |
              Custom rules: <span className="text-[var(--tx)] font-medium">{rulesCount}</span>
            </div>
          </div>
          <div className="pt-2 border-t border-[var(--ln)] flex items-center justify-between">
            <button
              type="button"
              onClick={() => onReconfigure(3, 'team')}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ac)] hover:underline cursor-pointer"
            >
              <Pencil className="h-3 w-3" />
              Manage VAs & team
            </button>
            <Link
              href="/setup?tab=team"
              className="text-[11px] text-[var(--tx3)] hover:text-[var(--tx)]"
            >
              Team roster
            </Link>
          </div>
        </Panel>

        {/* 6. Connected Agents & MCP */}
        <Panel className="p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--tx)]">
              <Terminal className="h-4 w-4 text-[var(--ac)]" />
              Connected agents & MCP
            </div>
            <Badge tone={apiKeysCount > 0 ? 'good' : 'warn'} className="tabular-nums">
              {apiKeysCount} active {apiKeysCount === 1 ? 'key' : 'keys'}
            </Badge>
          </div>
          <p className="text-[11px] text-[var(--tx2)] leading-relaxed flex-1">
            Mint additional scoped agent keys with spend/rate quotas or grab copy-paste configs for
            Claude Code, Codex CLI, Cursor, and Antigravity.
          </p>
          <div className="pt-2 border-t border-[var(--ln)] flex items-center justify-between">
            <button
              type="button"
              onClick={() => onReconfigure(4)}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ac)] hover:underline cursor-pointer"
            >
              <Pencil className="h-3 w-3" />
              Keys & MCP snippets
            </button>
            <Link
              href="/setup?tab=agents"
              className="text-[11px] text-[var(--tx3)] hover:text-[var(--tx)]"
            >
              Agent fleet
            </Link>
          </div>
        </Panel>
      </div>
    </div>
  );
}
