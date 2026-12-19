'use client';

import clsx from 'clsx';
import {
  Inbox,
  LogOut,
  Moon,
  OctagonAlert,
  ScrollText,
  Settings,
  Shield,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { ApiError, apiRequest, clearStoredToken, getStoredToken } from '@/lib/api';
import { Badge, Button } from './ui';

interface TenantHeaderInfo {
  id: string;
  slug: string;
  name: string;
  ownerDisplayName: string;
  killSwitchActive: boolean;
  killSwitchReason: string | null;
}

interface HeaderStats {
  openEscalations: number;
  awaitingOwner: number;
  activeRemoteSessions: number;
  offHoursActive: boolean;
}

const NAV_ITEMS = [
  { href: '/inbox', label: 'Inbox', icon: Inbox },
  { href: '/policies', label: 'Policies and vault', icon: Shield },
  { href: '/setup', label: 'Setup and agents', icon: Settings },
  { href: '/audit', label: 'Audit log', icon: ScrollText },
];

const THEME_STORAGE_KEY = 'ta_theme';

export function CockpitShell({
  children,
  onKillSwitchChanged,
}: {
  children: ReactNode;
  onKillSwitchChanged?: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [tenant, setTenant] = useState<TenantHeaderInfo | null>(null);
  const [stats, setStats] = useState<HeaderStats | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [killError, setKillError] = useState<string | null>(null);
  const [confirmArmKill, setConfirmArmKill] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [busyKill, setBusyKill] = useState(false);

  useEffect(() => {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    const current =
      stored === 'light' || stored === 'dark'
        ? stored
        : (document.documentElement.getAttribute('data-theme') as 'dark' | 'light') || 'dark';
    setTheme(current);
    document.documentElement.setAttribute('data-theme', current);
  }, []);

  async function loadMe() {
    if (!getStoredToken()) {
      router.replace('/');
      return;
    }
    try {
      const data = await apiRequest<{ tenant: TenantHeaderInfo; stats?: HeaderStats }>('/v1/auth/me');
      setTenant(data.tenant);
      setStats(data.stats ?? null);
      setAuthError(null);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        clearStoredToken();
        router.replace('/');
        return;
      }
      setAuthError(err instanceof Error ? err.message : 'Unable to reach control plane');
    }
  }

  useEffect(() => {
    void loadMe();
    const timer = setInterval(() => void loadMe(), 15000);
    return () => clearInterval(timer);
  }, [pathname]);

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  }

  async function toggleKillSwitch() {
    if (!tenant) return;
    if (!tenant.killSwitchActive && !confirmArmKill) {
      setConfirmArmKill(true);
      return;
    }
    setBusyKill(true);
    setKillError(null);
    try {
      if (tenant.killSwitchActive) {
        await apiRequest('/v1/cockpit/kill-switch/disarm', { method: 'POST' });
      } else {
        await apiRequest('/v1/cockpit/kill-switch/arm', {
          method: 'POST',
          body: JSON.stringify({ reason: 'Owner triggered emergency stop from cockpit' }),
        });
      }
      setConfirmArmKill(false);
      await loadMe();
      onKillSwitchChanged?.();
    } catch (err) {
      setKillError(err instanceof Error ? err.message : 'Unable to update kill switch');
    } finally {
      setBusyKill(false);
    }
  }

  function signOut() {
    clearStoredToken();
    router.replace('/');
  }

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg)] text-[var(--tx)]">
      {tenant?.killSwitchActive ? (
        <div className="border-b border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_16%,var(--bg))] px-4 py-2.5">
          <div className="mx-auto max-w-7xl flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-medium text-[var(--bad)]">
              <OctagonAlert className="h-4 w-4 shrink-0" />
              <span>
                Global kill switch armed: all escalations halted, spend capped at $0.00, remote
                sessions severed
              </span>
            </div>
            <Button variant="secondary" size="sm" onClick={toggleKillSwitch} disabled={busyKill}>
              <ShieldCheck className="h-3.5 w-3.5" />
              Disarm kill switch
            </Button>
          </div>
        </div>
      ) : null}

      {killError ? (
        <div className="border-b border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_10%,var(--bg))] px-4 py-2 text-xs text-[var(--bad)]">
          <div className="mx-auto max-w-7xl flex items-center justify-between gap-2">
            <span>{killError}</span>
            <button
              type="button"
              onClick={() => setKillError(null)}
              className="underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      <header className="sticky top-0 z-20 border-b border-[var(--ln)] bg-[var(--s1)]">
        <div className="mx-auto max-w-7xl h-14 px-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-5 min-w-0">
            <Link href="/inbox" className="flex items-center gap-2.5 shrink-0">
              <div className="h-7 w-7 rounded-md border border-[var(--ln2)] bg-[var(--s2)] flex items-center justify-center">
                <Shield className="h-4 w-4 text-[var(--ac)]" />
              </div>
              <span className="text-sm font-semibold tracking-[-0.02em]">True Autonomy</span>
            </Link>

            <nav className="flex items-center gap-1 overflow-x-auto">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = pathname === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={clsx(
                      'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap',
                      active
                        ? 'bg-[var(--s2)] text-[var(--tx)] border border-[var(--ln2)]'
                        : 'text-[var(--tx2)] hover:text-[var(--tx)] hover:bg-[var(--s3)] border border-transparent',
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {stats ? (
              <div className="hidden md:flex items-center gap-1.5 text-[11px] tabular-nums">
                <Badge tone={stats.awaitingOwner > 0 ? 'warn' : 'neutral'}>
                  Open: {stats.openEscalations}
                </Badge>
                <Badge tone={stats.activeRemoteSessions > 0 ? 'accent' : 'neutral'}>
                  Sessions: {stats.activeRemoteSessions}
                </Badge>
                {stats.offHoursActive ? <Badge tone="neutral">Off-hours</Badge> : null}
              </div>
            ) : null}

            {tenant ? (
              <Badge tone="accent" className="hidden sm:inline-flex">
                Facade: {tenant.ownerDisplayName}
              </Badge>
            ) : null}

            {confirmArmKill && !tenant?.killSwitchActive ? (
              <div className="flex items-center gap-1.5">
                <Button
                  variant="danger"
                  size="sm"
                  onClick={toggleKillSwitch}
                  disabled={busyKill || !tenant}
                >
                  <OctagonAlert className="h-3.5 w-3.5" />
                  Confirm stop all
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setConfirmArmKill(false)}
                  disabled={busyKill}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <Button
                variant={tenant?.killSwitchActive ? 'secondary' : 'danger'}
                size="sm"
                onClick={toggleKillSwitch}
                disabled={busyKill || !tenant}
              >
                <OctagonAlert className="h-3.5 w-3.5" />
                {tenant?.killSwitchActive ? 'Disarm stop' : 'Stop all operations'}
              </Button>
            )}

            <Button variant="ghost" size="sm" onClick={toggleTheme} aria-label="Toggle theme">
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>

            <Button variant="ghost" size="sm" onClick={signOut} aria-label="Sign out">
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">
        {authError ? (
          <div className="rounded-md border border-[var(--bad)] bg-[var(--s1)] p-6 text-center text-xs">
            <div className="font-semibold text-[var(--bad)] mb-1">Control plane unavailable</div>
            <div className="text-[var(--tx2)] mb-3">{authError}</div>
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
  );
}
