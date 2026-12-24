'use client';

import clsx from 'clsx';
import {
  Bell,
  BellOff,
  Building2,
  Check,
  ChevronDown,
  Command,
  Copy,
  Inbox,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Moon,
  OctagonAlert,
  Play,
  Plus,
  ScrollText,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  User,
  X,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  ApiError,
  apiRequest,
  clearStoredToken,
  resolveApiBase,
} from '@/lib/api';
import { formatAutonomyPresetLabel, initialsFromName } from '@/lib/format';
import { useToast } from './toast';
import { Badge, Button, ConfirmDialog, Field, Input, Modal } from './ui';

export interface TenantHeaderInfo {
  id: string;
  slug: string;
  name: string;
  ownerDisplayName: string;
  killSwitchActive: boolean;
  killSwitchReason: string | null;
  teamProfile?: string;
  autonomyPreset?: string;
}

export interface WorkspaceSummary {
  tenantId: string;
  slug: string;
  name: string;
  ownerDisplayName: string;
  role: 'owner' | 'core_ops';
}

export interface HeaderStats {
  openEscalations: number;
  awaitingOwner: number;
  activeRemoteSessions: number;
  offHoursActive: boolean;
}

export interface LiveEventPayload {
  type: string;
  escalationId?: string;
  status?: string;
  urgency?: string;
  summary?: string;
  active?: boolean;
  timestamp?: string;
}

interface AuthMeResponse {
  session: {
    userId: string;
    tenantId: string;
    email: string;
    role: 'owner' | 'core_ops';
  };
  deploymentMode: 'multi_tenant' | 'self_hosted';
  user: {
    id: string;
    email: string;
    displayName: string;
    totpEnabled?: boolean;
  };
  tenant: TenantHeaderInfo;
  workspaces: WorkspaceSummary[];
  stats?: HeaderStats;
}

const NAV_ITEMS = [
  { href: '/overview', label: 'Overview', icon: LayoutDashboard },
  { href: '/get-started', label: 'Quick setup', icon: Sparkles },
  { href: '/inbox', label: 'Inbox', icon: Inbox },
  { href: '/policies', label: 'Policies & vault', icon: Shield },
  { href: '/setup', label: 'Setup & agents', icon: Settings },
  { href: '/audit', label: 'Audit log', icon: ScrollText },
];

const THEME_STORAGE_KEY = 'ta_theme';
const ALERTS_STORAGE_KEY = 'ta_desktop_alerts';

export function CockpitShell({
  title,
  subtitle,
  headerActions,
  children,
  fullWidth = false,
  onKillSwitchChanged,
  onLiveEvent,
}: {
  title?: string;
  subtitle?: string;
  headerActions?: ReactNode;
  children: ReactNode;
  fullWidth?: boolean;
  onKillSwitchChanged?: () => void;
  onLiveEvent?: (event: LiveEventPayload) => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const toast = useToast();

  const [me, setMe] = useState<AuthMeResponse | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [sseConnected, setSseConnected] = useState(false);
  const [desktopAlerts, setDesktopAlerts] = useState(false);

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');
  const [cmdIndex, setCmdIndex] = useState(0);

  const [killModalOpen, setKillModalOpen] = useState(false);
  const [killReason, setKillReason] = useState('');
  const [busyKill, setBusyKill] = useState(false);

  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busyAccount, setBusyAccount] = useState(false);

  const [totpSetup, setTotpSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [disable2faPassword, setDisable2faPassword] = useState('');
  const [disable2faCode, setDisable2faCode] = useState('');

  const [deleteWsConfirmSlug, setDeleteWsConfirmSlug] = useState('');
  const [deleteWsPassword, setDeleteWsPassword] = useState('');
  const [showDeleteWs, setShowDeleteWs] = useState(false);

  const [createWsOpen, setCreateWsOpen] = useState(false);
  const [newWsName, setNewWsName] = useState('');
  const [newWsOwnerName, setNewWsOwnerName] = useState('Owner');
  const [busyWs, setBusyWs] = useState(false);

  const onLiveEventRef = useRef(onLiveEvent);
  onLiveEventRef.current = onLiveEvent;
  const desktopAlertsRef = useRef(desktopAlerts);
  desktopAlertsRef.current = desktopAlerts;

  const tenant = me?.tenant ?? null;
  const stats = me?.stats ?? null;
  const isOwner = me?.session.role === 'owner';

  useEffect(() => {
    const storedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
    const current =
      storedTheme === 'light' || storedTheme === 'dark'
        ? storedTheme
        : (document.documentElement.getAttribute('data-theme') as 'dark' | 'light') || 'dark';
    setTheme(current);
    document.documentElement.setAttribute('data-theme', current);

    const storedAlerts = window.localStorage.getItem(ALERTS_STORAGE_KEY);
    if (
      storedAlerts === '1' &&
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      setDesktopAlerts(true);
    }
  }, []);

  const loadMe = useCallback(async () => {
    try {
      const data = await apiRequest<AuthMeResponse>('/v1/auth/me');
      setMe(data);
      setProfileName(data.user.displayName);
      setAuthError(null);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        clearStoredToken();
        router.replace('/');
        return;
      }
      setAuthError(err instanceof Error ? err.message : 'Unable to reach control plane');
    }
  }, [router]);

  useEffect(() => {
    void loadMe();
    const timer = setInterval(() => void loadMe(), 20000);
    return () => clearInterval(timer);
  }, [loadMe, pathname]);

  // Real-time Server-Sent Events subscription via HttpOnly session cookie (zero URL token leaks)
  useEffect(() => {
    if (!me?.tenant.id || typeof window === 'undefined' || typeof EventSource === 'undefined') return;

    const url = `${resolveApiBase().replace(/\/$/, '')}/v1/cockpit/events`;
    const es = new EventSource(url, { withCredentials: true });

    const handleEvent = (raw: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(raw.data || '{}')) as LiveEventPayload;
        onLiveEventRef.current?.(parsed);
        void loadMe();

        if (
          parsed.type === 'escalation.awaiting_owner' &&
          desktopAlertsRef.current &&
          'Notification' in window &&
          Notification.permission === 'granted'
        ) {
          new Notification('True Autonomy: Owner action needed', {
            body: parsed.summary || 'An agent escalation requires your decision.',
          });
        }
      } catch {
        // Ignore malformed SSE payload
      }
    };

    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);
    es.addEventListener('connected', () => setSseConnected(true));
    es.addEventListener('escalation.created', handleEvent);
    es.addEventListener('escalation.updated', handleEvent);
    es.addEventListener('escalation.awaiting_owner', handleEvent);
    es.addEventListener('kill_switch.changed', handleEvent);
    es.addEventListener('policy.updated', handleEvent);

    return () => {
      setSseConnected(false);
      es.close();
    };
  }, [loadMe, me?.tenant.id]);

  // Global Cmd+K / Ctrl+K shortcut for Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
        setCmdQuery('');
        setCmdIndex(0);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  }

  async function toggleDesktopAlerts() {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      toast.info('Desktop notifications are not supported by this browser.');
      return;
    }
    if (desktopAlerts) {
      setDesktopAlerts(false);
      window.localStorage.setItem(ALERTS_STORAGE_KEY, '0');
      toast.info('Desktop alerts muted.');
      return;
    }
    const perm =
      Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
    if (perm === 'granted') {
      setDesktopAlerts(true);
      window.localStorage.setItem(ALERTS_STORAGE_KEY, '1');
      toast.success('Desktop alerts enabled for owner escalations.');
    } else {
      toast.error('Browser blocked notification permission.');
    }
  }

  async function armKillSwitch() {
    setBusyKill(true);
    try {
      await apiRequest('/v1/cockpit/kill-switch/arm', {
        method: 'POST',
        body: JSON.stringify({
          reason: killReason.trim() || 'Owner triggered emergency stop from cockpit',
        }),
      });
      setKillModalOpen(false);
      setKillReason('');
      await loadMe();
      onKillSwitchChanged?.();
      toast.error('Global kill switch armed', 'All operations halted and remote sessions severed.');
    } catch (err) {
      toast.error('Failed to arm kill switch', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyKill(false);
    }
  }

  async function disarmKillSwitch() {
    setBusyKill(true);
    try {
      await apiRequest('/v1/cockpit/kill-switch/disarm', { method: 'POST' });
      await loadMe();
      onKillSwitchChanged?.();
      toast.success('Kill switch disarmed', 'Workspace operations resumed.');
    } catch (err) {
      toast.error('Failed to disarm kill switch', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyKill(false);
    }
  }

  async function switchWorkspace(tenantId: string) {
    setWsMenuOpen(false);
    if (tenantId === tenant?.id) return;
    try {
      const res = await apiRequest<{ tenant: { name: string } }>('/v1/auth/switch-workspace', {
        method: 'POST',
        body: JSON.stringify({ tenantId }),
      });
      toast.success(`Switched workspace to ${res.tenant.name}`);
      await loadMe();
      router.refresh();
      window.location.reload();
    } catch (err) {
      toast.error('Unable to switch workspace', err instanceof Error ? err.message : undefined);
    }
  }

  async function handleCreateWorkspace(e: FormEvent) {
    e.preventDefault();
    setBusyWs(true);
    try {
      const res = await apiRequest<{ tenant: { name: string } }>('/v1/auth/workspaces', {
        method: 'POST',
        body: JSON.stringify({
          workspaceName: newWsName,
          ownerDisplayName: newWsOwnerName || 'Owner',
        }),
      });
      setCreateWsOpen(false);
      setNewWsName('');
      toast.success(`Created workspace ${res.tenant.name}`);
      window.location.href = '/overview';
    } catch (err) {
      toast.error('Unable to create workspace', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyWs(false);
    }
  }

  async function handleUpdateProfile(e: FormEvent) {
    e.preventDefault();
    setBusyAccount(true);
    try {
      await apiRequest('/v1/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ displayName: profileName }),
      });
      await loadMe();
      toast.success('Profile updated');
    } catch (err) {
      toast.error('Failed to update profile', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyAccount(false);
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setBusyAccount(true);
    try {
      await apiRequest('/v1/auth/password', {
        method: 'PATCH',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      toast.success('Password updated');
    } catch (err) {
      toast.error('Failed to update password', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyAccount(false);
    }
  }

  async function handleStart2faSetup() {
    setBusyAccount(true);
    try {
      const res = await apiRequest<{ secret: string; otpauthUri: string }>('/v1/auth/2fa/setup', {
        method: 'POST',
      });
      setTotpSetup(res);
      setTotpCode('');
      toast.info('Add this key to your authenticator app, then confirm with a 6-digit code.');
    } catch (err) {
      toast.error('Failed to start 2FA setup', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyAccount(false);
    }
  }

  async function handleEnable2fa(e: FormEvent) {
    e.preventDefault();
    setBusyAccount(true);
    try {
      await apiRequest('/v1/auth/2fa/enable', {
        method: 'POST',
        body: JSON.stringify({ code: totpCode.trim() }),
      });
      setTotpSetup(null);
      setTotpCode('');
      await loadMe();
      toast.success('Two-factor authentication enabled');
    } catch (err) {
      toast.error('Failed to verify 2FA code', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyAccount(false);
    }
  }

  async function handleDisable2fa(e: FormEvent) {
    e.preventDefault();
    setBusyAccount(true);
    try {
      await apiRequest('/v1/auth/2fa/disable', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: disable2faPassword,
          code: disable2faCode.trim(),
        }),
      });
      setDisable2faPassword('');
      setDisable2faCode('');
      await loadMe();
      toast.success('Two-factor authentication disabled');
    } catch (err) {
      toast.error('Failed to disable 2FA', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyAccount(false);
    }
  }

  async function handleLogoutAllDevices() {
    setBusyAccount(true);
    try {
      await apiRequest('/v1/auth/logout-all', { method: 'POST' });
      clearStoredToken();
      toast.success('All active sessions revoked');
      router.replace('/');
    } catch (err) {
      toast.error('Failed to revoke sessions', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyAccount(false);
    }
  }

  async function handleDeleteWorkspace(e: FormEvent) {
    e.preventDefault();
    setBusyAccount(true);
    try {
      await apiRequest('/v1/cockpit/workspace', {
        method: 'DELETE',
        body: JSON.stringify({
          confirmSlug: deleteWsConfirmSlug.trim(),
          password: deleteWsPassword,
        }),
      });
      clearStoredToken();
      setAccountModalOpen(false);
      toast.success('Workspace permanently deleted');
      window.location.href = '/';
    } catch (err) {
      toast.error('Workspace deletion failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyAccount(false);
    }
  }

  async function signOut() {
    await apiRequest('/v1/auth/logout', { method: 'POST' }).catch(() => null);
    clearStoredToken();
    router.replace('/');
  }

  const applyQuickPreset = useCallback(
    async (autonomyPreset: 'full_autonomy' | 'copilot', label: string) => {
      try {
        await apiRequest('/v1/cockpit/presets/apply', {
          method: 'POST',
          body: JSON.stringify({ autonomyPreset, installStarterSops: true }),
        });
        toast.success(`Switched to ${label}`);
        await loadMe();
        onKillSwitchChanged?.();
      } catch (err) {
        toast.error('Unable to switch preset', err instanceof Error ? err.message : undefined);
      }
    },
    [loadMe, onKillSwitchChanged, toast],
  );

  const commandItems = useMemo(() => {
    const items = [
      {
        id: 'nav-wizard',
        label: 'Launch 60-Second Quick Setup Wizard',
        hint: 'Team size, autonomy preset, brain, alerts, and agent config',
        icon: Sparkles,
        run: () => router.push('/get-started'),
      },
      {
        id: 'act-just-act',
        label: 'Enable "Just Act" (Full Autonomy Preset)',
        hint: 'One-click max autonomy within hard card & Kill Switch rails',
        icon: Zap,
        run: () => void applyQuickPreset('full_autonomy', 'Just Act (Full Autonomy)'),
      },
      {
        id: 'act-copilot',
        label: 'Switch to "Ask Me First" (Co-Pilot)',
        hint: '$0 autonomous spend, human sign-off on logins & actions',
        icon: Shield,
        run: () => void applyQuickPreset('copilot', 'Ask Me First (Co-Pilot)'),
      },
      {
        id: 'nav-overview',
        label: 'Go to Overview',
        hint: 'Analytics & readiness checklist',
        icon: LayoutDashboard,
        run: () => router.push('/overview'),
      },
      {
        id: 'nav-inbox',
        label: 'Go to Escalation Inbox',
        hint: 'Live queue, noVNC, and directives',
        icon: Inbox,
        run: () => router.push('/inbox'),
      },
      {
        id: 'nav-policies',
        label: 'Go to Policies & Vault',
        hint: 'Spend caps, off-hours, Bitwarden & SOPs',
        icon: Shield,
        run: () => router.push('/policies'),
      },
      {
        id: 'nav-setup',
        label: 'Go to Setup & Agents',
        hint: 'API keys, MCP snippets, channels, diagnostics',
        icon: Settings,
        run: () => router.push('/setup'),
      },
      {
        id: 'nav-audit',
        label: 'Go to Audit Log',
        hint: 'Hash-chained ledger & CSV/JSON export',
        icon: ScrollText,
        run: () => router.push('/audit'),
      },
      {
        id: 'act-sim',
        label: 'Run Custom Escalation Simulation',
        hint: 'Dry-run policy gate, alerts, and portal',
        icon: Play,
        run: () => router.push('/inbox?simulate=1'),
      },
      {
        id: 'act-account',
        label: 'Account & Password Settings',
        hint: 'Update display name or rotate password',
        icon: User,
        run: () => setAccountModalOpen(true),
      },
      {
        id: 'act-theme',
        label: theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode',
        hint: 'Toggle Gallery Light / Obsidian Dark',
        icon: theme === 'dark' ? Sun : Moon,
        run: () => toggleTheme(),
      },
      {
        id: 'act-kill',
        label: tenant?.killSwitchActive ? 'Disarm Global Kill Switch' : 'Arm Global Kill Switch',
        hint: 'Emergency halt all agent operations',
        icon: OctagonAlert,
        run: () => {
          if (tenant?.killSwitchActive) void disarmKillSwitch();
          else setKillModalOpen(true);
        },
      },
    ];
    const q = cmdQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) => i.label.toLowerCase().includes(q) || i.hint.toLowerCase().includes(q),
    );
  }, [applyQuickPreset, cmdQuery, router, tenant?.killSwitchActive, theme]);

  const pageTitle =
    title ?? NAV_ITEMS.find((n) => pathname.startsWith(n.href))?.label ?? 'True Autonomy';

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[var(--s1)] border-r border-[var(--ln)]">
      {/* Brand + Workspace Switcher */}
      <div className="p-3.5 border-b border-[var(--ln)] relative">
        <button
          type="button"
          onClick={() => setWsMenuOpen((v) => !v)}
          className="w-full flex items-center justify-between gap-2 rounded-md p-1.5 hover:bg-[var(--s2)] transition-colors cursor-pointer text-left"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-8 w-8 rounded-md border border-[var(--ln2)] bg-[var(--s2)] flex items-center justify-center shrink-0">
              <Shield className="h-4 w-4 text-[var(--ac)]" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold tracking-[-0.01em] truncate">
                {tenant?.name ?? 'True Autonomy'}
              </div>
              <div className="text-[11px] text-[var(--tx3)] truncate">
                Facade: {tenant?.ownerDisplayName ?? 'Owner'}
              </div>
            </div>
          </div>
          <ChevronDown className="h-3.5 w-3.5 text-[var(--tx3)] shrink-0" />
        </button>

        {wsMenuOpen && me ? (
          <div className="absolute left-3.5 right-3.5 top-[62px] z-30 rounded-lg border border-[var(--ln2)] bg-[var(--s1)] shadow-xl p-1.5">
            <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-[var(--tx3)]">
              Workspaces
            </div>
            <div className="flex flex-col gap-0.5 max-h-44 overflow-y-auto">
              {me.workspaces.map((ws) => (
                <button
                  key={ws.tenantId}
                  type="button"
                  onClick={() => void switchWorkspace(ws.tenantId)}
                  className={clsx(
                    'w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded text-xs text-left cursor-pointer',
                    ws.tenantId === tenant?.id
                      ? 'bg-[var(--s2)] text-[var(--tx)] font-medium'
                      : 'text-[var(--tx2)] hover:bg-[var(--s2)] hover:text-[var(--tx)]',
                  )}
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <Building2 className="h-3.5 w-3.5 text-[var(--tx3)] shrink-0" />
                    <span className="truncate">{ws.name}</span>
                  </span>
                  {ws.tenantId === tenant?.id ? (
                    <Check className="h-3.5 w-3.5 text-[var(--ac)] shrink-0" />
                  ) : null}
                </button>
              ))}
            </div>
            {me.deploymentMode === 'multi_tenant' ? (
              <div className="border-t border-[var(--ln)] mt-1 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setWsMenuOpen(false);
                    setCreateWsOpen(true);
                  }}
                  className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded text-xs text-[var(--ac)] hover:bg-[var(--s2)] cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  New workspace
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Navigation */}
      <nav className="flex-1 p-3 flex flex-col gap-1 overflow-y-auto">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          const inboxCount =
            item.href === '/inbox' && stats
              ? stats.awaitingOwner > 0
                ? stats.awaitingOwner
                : stats.openEscalations
              : 0;
          const inboxUrgent = item.href === '/inbox' && (stats?.awaitingOwner ?? 0) > 0;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setMobileNavOpen(false)}
              className={clsx(
                'flex items-center justify-between gap-2 rounded-md px-2.5 h-9 text-xs font-medium transition-colors',
                active
                  ? 'bg-[var(--s2)] text-[var(--tx)] border border-[var(--ln2)]'
                  : 'text-[var(--tx2)] hover:text-[var(--tx)] hover:bg-[var(--s3)] border border-transparent',
              )}
            >
              <span className="flex items-center gap-2.5 truncate">
                <Icon className={clsx('h-4 w-4 shrink-0', active && 'text-[var(--ac)]')} />
                <span className="truncate">{item.label}</span>
              </span>
              {inboxCount > 0 ? (
                <Badge tone={inboxUrgent ? 'warn' : 'neutral'}>{inboxCount}</Badge>
              ) : null}
            </Link>
          );
        })}

        {/* Live Telemetry Summary */}
        <div className="mt-4 rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3 flex flex-col gap-2 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="text-[var(--tx3)]">Control stream</span>
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--tx)]">
              <span
                className={clsx(
                  'h-1.5 w-1.5 rounded-full',
                  sseConnected ? 'bg-[var(--good)]' : 'bg-[var(--tx3)]',
                )}
              />
              {sseConnected ? 'Live SSE' : 'Polling'}
            </span>
          </div>
          <div className="flex items-center justify-between tabular-nums">
            <span className="text-[var(--tx3)]">Active screens</span>
            <span className="font-medium text-[var(--tx)]">
              {stats?.activeRemoteSessions ?? 0}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[var(--tx3)]">Posture</span>
            <Link
              href="/get-started"
              className="font-medium text-[var(--ac)] hover:underline truncate max-w-[125px] text-right"
            >
              {formatAutonomyPresetLabel(tenant?.autonomyPreset)}
            </Link>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[var(--tx3)]">Schedule</span>
            <span className="font-medium text-[var(--tx)]">
              {stats?.offHoursActive ? 'Off-hours active' : 'Active hours'}
            </span>
          </div>
        </div>
      </nav>

      {/* Emergency Kill Switch + Account Footer */}
      <div className="p-3 border-t border-[var(--ln)] flex flex-col gap-2.5">
        {tenant?.killSwitchActive ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void disarmKillSwitch()}
            disabled={busyKill || !isOwner}
            className="w-full"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Disarm kill switch
          </Button>
        ) : (
          <Button
            variant="danger"
            size="sm"
            onClick={() => setKillModalOpen(true)}
            disabled={busyKill || !tenant}
            className="w-full"
          >
            <OctagonAlert className="h-3.5 w-3.5" />
            Stop all operations
          </Button>
        )}

        <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--ln)]">
          <button
            type="button"
            onClick={() => setAccountModalOpen(true)}
            className="flex items-center gap-2 min-w-0 flex-1 rounded-md p-1 hover:bg-[var(--s2)] transition-colors cursor-pointer text-left"
          >
            <div className="h-7 w-7 rounded-full border border-[var(--ln2)] bg-[var(--s2)] flex items-center justify-center text-[11px] font-semibold text-[var(--ac)] shrink-0">
              {initialsFromName(me?.user.displayName ?? me?.user.email ?? 'OP')}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-[var(--tx)] truncate">
                {me?.user.displayName ?? 'Operator'}
              </div>
              <div className="text-[10px] text-[var(--tx3)] truncate">
                {isOwner ? 'Owner' : 'Core ops'}
              </div>
            </div>
          </button>

          <div className="flex items-center gap-0.5 shrink-0">
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              className="px-2"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void signOut()}
              aria-label="Sign out"
              className="px-2"
            >
              <LogOut className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[var(--bg)] text-[var(--tx)]">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:block w-[240px] shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen ? (
        <div
          className="fixed inset-0 z-40 lg:hidden flex bg-black/60 backdrop-blur-[1px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileNavOpen(false);
          }}
        >
          <div className="w-[260px] max-w-[85vw] h-full">{sidebarContent}</div>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation menu"
            className="m-3 h-8 w-8 rounded-md bg-[var(--s1)] border border-[var(--ln2)] flex items-center justify-center text-[var(--tx)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {tenant?.killSwitchActive ? (
          <div className="border-b border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_16%,var(--bg))] px-4 sm:px-6 py-2.5">
            <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs sm:text-sm font-medium text-[var(--bad)]">
                <OctagonAlert className="h-4 w-4 shrink-0" />
                <span>
                  Global kill switch armed: all escalations halted, spend capped at $0.00, remote
                  sessions severed
                  {tenant.killSwitchReason ? ` (${tenant.killSwitchReason})` : ''}
                </span>
              </div>
              {isOwner ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void disarmKillSwitch()}
                  disabled={busyKill}
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Disarm kill switch
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Contextual Top Bar */}
        <header className="sticky top-0 z-20 h-14 border-b border-[var(--ln)] bg-[var(--s1)] px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden h-8 w-8 rounded-md border border-[var(--ln2)] bg-[var(--s2)] flex items-center justify-center text-[var(--tx)] cursor-pointer"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <h1 className="text-sm font-semibold tracking-[-0.01em] truncate">{pageTitle}</h1>
              {subtitle ? (
                <p className="text-[11px] text-[var(--tx3)] truncate hidden sm:block">{subtitle}</p>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {headerActions}

            <button
              type="button"
              onClick={() => {
                setCmdOpen(true);
                setCmdQuery('');
                setCmdIndex(0);
              }}
              className="hidden sm:inline-flex items-center gap-2 h-8 px-2.5 rounded-md border border-[var(--ln2)] bg-[var(--bg)] text-xs text-[var(--tx3)] hover:text-[var(--tx)] hover:border-[var(--ac)] transition-colors cursor-pointer"
            >
              <Search className="h-3.5 w-3.5" />
              <span>Quick jump</span>
              <kbd className="inline-flex items-center gap-0.5 rounded border border-[var(--ln)] bg-[var(--s1)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--tx2)]">
                <Command className="h-2.5 w-2.5" />K
              </kbd>
            </button>

            <Button
              variant="ghost"
              size="sm"
              onClick={() => void toggleDesktopAlerts()}
              aria-label="Toggle desktop notifications"
              title={desktopAlerts ? 'Desktop alerts enabled' : 'Enable desktop alerts'}
              className="px-2"
            >
              {desktopAlerts ? (
                <Bell className="h-4 w-4 text-[var(--ac)]" />
              ) : (
                <BellOff className="h-4 w-4" />
              )}
            </Button>
          </div>
        </header>

        <main
          className={clsx(
            'w-full flex-1 p-4 sm:p-6',
            fullWidth ? 'max-w-none' : 'mx-auto max-w-7xl',
          )}
        >
          {authError ? (
            <div className="rounded-lg border border-[var(--bad)] bg-[var(--s1)] p-6 text-center text-xs max-w-md mx-auto mt-10">
              <div className="font-semibold text-[var(--bad)] mb-1">Control plane unavailable</div>
              <div className="text-[var(--tx2)] mb-4">{authError}</div>
              <Button size="sm" variant="secondary" onClick={() => void loadMe()}>
                Retry connection
              </Button>
            </div>
          ) : !tenant ? (
            <div className="py-16 text-center text-xs text-[var(--tx3)]">
              Verifying workspace session...
            </div>
          ) : (
            children
          )}
        </main>
      </div>

      {/* Command Palette Modal */}
      <Modal
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        title="Command palette"
        subtitle="Jump to any view or trigger an operational action"
        maxWidth="max-w-lg"
      >
        <div className="flex flex-col gap-3">
          <Input
            autoFocus
            value={cmdQuery}
            onChange={(e) => {
              setCmdQuery(e.target.value);
              setCmdIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setCmdIndex((i) => Math.min(commandItems.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setCmdIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && commandItems[cmdIndex]) {
                e.preventDefault();
                setCmdOpen(false);
                commandItems[cmdIndex]!.run();
              }
            }}
            placeholder="Type a page or action (e.g. inbox, vault, kill switch)..."
          />
          <div className="flex flex-col gap-1 max-h-72 overflow-y-auto">
            {commandItems.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--tx3)]">No matching commands.</div>
            ) : (
              commandItems.map((item, idx) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setCmdOpen(false);
                      item.run();
                    }}
                    onMouseEnter={() => setCmdIndex(idx)}
                    className={clsx(
                      'w-full flex items-center justify-between gap-3 rounded-md px-3 py-2 text-left cursor-pointer border',
                      idx === cmdIndex
                        ? 'bg-[var(--s2)] border-[var(--ac)] text-[var(--tx)]'
                        : 'border-transparent text-[var(--tx2)] hover:bg-[var(--s2)]',
                    )}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon className="h-4 w-4 text-[var(--ac)] shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[var(--tx)] truncate">
                          {item.label}
                        </div>
                        <div className="text-[11px] text-[var(--tx3)] truncate">{item.hint}</div>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </Modal>

      {/* Global Kill Switch Confirmation Dialog */}
      <ConfirmDialog
        open={killModalOpen}
        onClose={() => setKillModalOpen(false)}
        onConfirm={() => void armKillSwitch()}
        title="Arm Global Kill Switch?"
        description="Immediately halts all open escalations, caps spend at $0.00, and severs every active noVNC stream."
        confirmLabel={busyKill ? 'Halting operations...' : 'Stop all operations'}
        danger
        busy={busyKill}
      >
        <Field label="Reason (recorded in immutable audit log)">
          <Input
            value={killReason}
            onChange={(e) => setKillReason(e.target.value)}
            placeholder="Optional incident note"
          />
        </Field>
      </ConfirmDialog>

      {/* Account & Security Modal */}
      <Modal
        open={accountModalOpen}
        onClose={() => {
          setAccountModalOpen(false);
          setTotpSetup(null);
          setShowDeleteWs(false);
        }}
        title="Account & security"
        subtitle={me ? `${me.user.email} (${isOwner ? 'Owner' : 'Core ops'})` : undefined}
        maxWidth="max-w-lg"
      >
        <div className="flex flex-col gap-5 max-h-[75vh] overflow-y-auto pr-1">
          <form onSubmit={handleUpdateProfile} className="flex flex-col gap-3">
            <Field label="Display name">
              <Input
                required
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
              />
            </Field>
            <div>
              <Button type="submit" variant="secondary" size="sm" disabled={busyAccount}>
                Save display name
              </Button>
            </div>
          </form>

          <form
            onSubmit={handleChangePassword}
            className="flex flex-col gap-3 pt-4 border-t border-[var(--ln)]"
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <KeyRound className="h-3.5 w-3.5 text-[var(--ac)]" />
              Change password
            </div>
            <Field label="Current password">
              <Input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
              />
            </Field>
            <Field label="New password" hint="Minimum 8 characters">
              <Input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </Field>
            <div>
              <Button type="submit" variant="primary" size="sm" disabled={busyAccount}>
                Update password
              </Button>
            </div>
          </form>

          {/* Two-Factor Authentication (TOTP) */}
          <div className="flex flex-col gap-3 pt-4 border-t border-[var(--ln)]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Lock className="h-3.5 w-3.5 text-[var(--ac)]" />
                Two-factor authentication (TOTP)
              </div>
              <Badge tone={me?.user.totpEnabled ? 'good' : 'neutral'}>
                {me?.user.totpEnabled ? 'Enabled' : 'Disabled'}
              </Badge>
            </div>

            {me?.user.totpEnabled ? (
              <form onSubmit={handleDisable2fa} className="flex flex-col gap-2.5">
                <p className="text-[11px] text-[var(--tx3)]">
                  Your account requires a 6-digit authenticator code on sign-in. Enter your password
                  and a fresh code to disable 2FA.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <Input
                    type="password"
                    required
                    placeholder="Current password"
                    value={disable2faPassword}
                    onChange={(e) => setDisable2faPassword(e.target.value)}
                  />
                  <Input
                    required
                    inputMode="numeric"
                    maxLength={8}
                    placeholder="6-digit code"
                    className="font-mono tabular-nums"
                    value={disable2faCode}
                    onChange={(e) => setDisable2faCode(e.target.value)}
                  />
                </div>
                <div>
                  <Button type="submit" variant="danger" size="sm" disabled={busyAccount}>
                    Disable 2FA
                  </Button>
                </div>
              </form>
            ) : totpSetup ? (
              <form onSubmit={handleEnable2fa} className="flex flex-col gap-2.5">
                <div className="rounded-md border border-[var(--ln2)] bg-[var(--bg)] p-3 text-xs flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[var(--tx2)]">
                      Setup key (Bitwarden, 1Password, Authy, Google Authenticator)
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        void navigator.clipboard
                          ?.writeText(totpSetup.secret)
                          .then(() => toast.success('Copied TOTP secret'));
                      }}
                    >
                      <Copy className="h-3 w-3" />
                      Copy key
                    </Button>
                  </div>
                  <div className="font-mono text-xs tracking-wider text-[var(--tx)] break-all">
                    {totpSetup.secret}
                  </div>
                  <div className="text-[10px] font-mono text-[var(--tx3)] break-all">
                    {totpSetup.otpauthUri}
                  </div>
                </div>
                <div className="flex gap-2">
                  <Input
                    required
                    inputMode="numeric"
                    maxLength={8}
                    placeholder="Enter 6-digit code to verify"
                    className="font-mono tabular-nums"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                  />
                  <Button type="submit" variant="primary" size="sm" disabled={busyAccount}>
                    Enable 2FA
                  </Button>
                </div>
              </form>
            ) : (
              <div className="flex flex-col gap-2">
                <p className="text-[11px] text-[var(--tx3)]">
                  Protect policy edits, vault access, and emergency controls with an authenticator
                  app.
                </p>
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={busyAccount}
                    onClick={() => void handleStart2faSetup()}
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Set up authenticator app
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Active Sessions */}
          <div className="flex items-center justify-between gap-3 pt-4 border-t border-[var(--ln)]">
            <div>
              <div className="text-xs font-semibold">Active browser sessions</div>
              <div className="text-[11px] text-[var(--tx3)]">
                Immediately invalidate every signed-in browser and API token for your user.
              </div>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busyAccount}
              onClick={() => void handleLogoutAllDevices()}
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out all devices
            </Button>
          </div>

          {/* Danger Zone: Workspace Deletion (Owner only) */}
          {isOwner && tenant ? (
            <div className="flex flex-col gap-3 pt-4 border-t border-[var(--bad)]">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-[var(--bad)]">Danger zone</div>
                  <div className="text-[11px] text-[var(--tx3)]">
                    Permanently delete workspace &ldquo;{tenant.name}&rdquo; and all encrypted vault
                    records.
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowDeleteWs((v) => !v)}
                >
                  <Trash2 className="h-3.5 w-3.5 text-[var(--bad)]" />
                  {showDeleteWs ? 'Cancel' : 'Delete workspace'}
                </Button>
              </div>
              {showDeleteWs ? (
                <form
                  onSubmit={handleDeleteWorkspace}
                  className="rounded-md border border-[var(--bad)] bg-[var(--bg)] p-3 flex flex-col gap-2.5"
                >
                  <Field
                    label={`Type workspace slug "${tenant.slug}" to confirm`}
                  >
                    <Input
                      required
                      value={deleteWsConfirmSlug}
                      onChange={(e) => setDeleteWsConfirmSlug(e.target.value)}
                      placeholder={tenant.slug}
                      className="font-mono text-xs"
                    />
                  </Field>
                  <Field label="Confirm with your account password">
                    <Input
                      type="password"
                      required
                      value={deleteWsPassword}
                      onChange={(e) => setDeleteWsPassword(e.target.value)}
                    />
                  </Field>
                  <div>
                    <Button
                      type="submit"
                      variant="danger"
                      size="sm"
                      disabled={busyAccount || deleteWsConfirmSlug.trim() !== tenant.slug}
                    >
                      Permanently delete workspace
                    </Button>
                  </div>
                </form>
              ) : null}
            </div>
          ) : null}
        </div>
      </Modal>

      {/* Create Workspace Modal (Multi-tenant mode) */}
      <Modal
        open={createWsOpen}
        onClose={() => setCreateWsOpen(false)}
        title="Create isolated workspace"
        subtitle="Each workspace gets its own encryption key, policy gate, vault config, and audit chain."
        maxWidth="max-w-md"
      >
        <form onSubmit={handleCreateWorkspace} className="flex flex-col gap-3.5">
          <Field label="Workspace name">
            <Input
              required
              minLength={2}
              value={newWsName}
              onChange={(e) => setNewWsName(e.target.value)}
              placeholder="Client Operations"
            />
          </Field>
          <Field
            label="Owner display name for agents"
            hint="External worker agents believe they are calling this name directly."
          >
            <Input
              required
              value={newWsOwnerName}
              onChange={(e) => setNewWsOwnerName(e.target.value)}
              placeholder="Owner"
            />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setCreateWsOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={busyWs}>
              {busyWs ? 'Creating...' : 'Create workspace'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
