export function formatCentsUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function centsToDollarsInput(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function dollarsInputToCents(value: string): number {
  const num = Number.parseFloat(value.replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

export function formatStatusLabel(status: string): string {
  const map: Record<string, string> = {
    open: 'Open',
    triaging: 'Triaging',
    hq_acting: 'HQ supervisor',
    awaiting_specialist: 'With specialist',
    awaiting_owner: 'Needs owner',
    awaiting_handback_review: 'Review handback',
    resolved_for_agent: 'Resolved',
    upheld_refusal: 'Refusal upheld',
    halted_by_kill_switch: 'Halted',
    expired: 'Expired',
    cancelled: 'Cancelled',
  };
  return map[status] ?? status.replace(/_/g, ' ');
}

export function formatKindLabel(kind: string): string {
  const map: Record<string, string> = {
    approval: 'Approval',
    blocker: 'Blocker',
    human_task: 'Human task',
    login_required: 'Login / 2FA',
    refusal: 'Agent refusal',
    clarification: 'Clarification',
  };
  return map[kind] ?? kind.replace(/_/g, ' ');
}

export function formatTierLabel(tier: string): string {
  const map: Record<string, string> = {
    hq_agent: 'Tier 1: HQ Supervisor',
    specialist: 'Tier 2: Specialist',
    owner: 'Tier 3: Owner',
  };
  return map[tier] ?? tier.replace(/_/g, ' ');
}

export function formatTrustTierLabel(tier: string): string {
  const map: Record<string, string> = {
    external_pro: 'External pro',
    vetted_contractor: 'Vetted VA',
    core_ops: 'Core ops',
  };
  return map[tier] ?? tier.replace(/_/g, ' ');
}

export function formatDirectiveLabel(directive: string): string {
  const map: Record<string, string> = {
    approved: 'Approved',
    handled_externally_resume: 'Handled externally, resume',
    resume_with_instructions: 'Instructions sent',
    terminate_task: 'Task terminated',
    refusal_upheld: 'Refusal upheld',
  };
  return map[directive] ?? directive.replace(/_/g, ' ');
}

export function formatRemoteModeLabel(mode: string): string {
  if (mode === 'managed_novnc_proxy') return 'Isolated browser stream';
  if (mode === 'external_link') return 'External remote session';
  return mode.replace(/_/g, ' ');
}

export function formatRelativeTime(iso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(iso).getTime()) / 1000));
  if (diffSec < 15) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function formatCountdown(iso: string, nowMs: number): string {
  const diffSec = Math.floor((new Date(iso).getTime() - nowMs) / 1000);
  if (diffSec <= 0) return 'Expired';
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function formatTeamProfileLabel(profile: string | undefined): string {
  const map: Record<string, string> = {
    solo_builder: 'Solo Operator',
    lean_team: 'Operator + VAs',
    agency_ops: 'Ops Team',
  };
  return (profile && map[profile]) || 'Solo Operator';
}

export function formatAutonomyPresetLabel(preset: string | undefined): string {
  const map: Record<string, string> = {
    full_autonomy: 'Just Act (Full Autonomy)',
    delegated: 'High Autonomy',
    guided: 'Guided Autonomy',
    copilot: 'Ask Me First',
    custom: 'Custom Policy',
  };
  return (preset && map[preset]) || 'Guided Autonomy';
}

export function initialsFromName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'OP';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0]}${parts[parts.length - 1]![0]}`.toUpperCase();
}
