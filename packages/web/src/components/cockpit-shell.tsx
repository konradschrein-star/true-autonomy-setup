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
import { apiRequest, clearStoredToken, getStoredToken } from '@/lib/api';
import { Badge, Button } from './ui';

interface TenantHeaderInfo {
  id: string;
  slug: string;
  name: string;
  ownerDisplayName: string;
  killSwitchActive: boolean;
  killSwitchReason: string | null;
}

const NAV_ITEMS = [
  { href: '/inbox', label: 'Inbox', icon: Inbox },
  { href: '/policies', label: 'Policies and vault', icon: Shield },
  { href: '/setup', label: 'Setup and agents', icon: Settings },
  { href: '/audit', label: 'Audit log', icon: ScrollText },
];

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
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [busyKill, setBusyKill] = useState(false);

  async function loadMe() {
    if (!getStoredToken()) {
      router.replace('/');
      return;
    }
    try {
      const data = await apiRequest<{ tenant: TenantHeaderInfo }>('/v1/auth/me');
      setTenant(data.tenant);
    } catch {
      clearStoredToken();
      router.replace('/');
    }
  }

  useEffect(() => {
    void loadMe();
  }, [pathname]);

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
  }

  async function toggleKillSwitch() {
    if (!tenant) return;
    setBusyKill(true);
    try {
      if (tenant.killSwitchActive) {
        await apiRequest('/v1/cockpit/kill-switch/disarm', { method: 'POST' });
      } else {
        await apiRequest('/v1/cockpit/kill-switch/arm', {
          method: 'POST',
          body: JSON.stringify({ reason: 'Owner triggered emergency stop from cockpit' }),
        });
      }
      await loadMe();
      onKillSwitchChanged?.();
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
            {tenant ? (
              <Badge tone="accent" className="hidden sm:inline-flex">
                Facade: {tenant.ownerDisplayName}
              </Badge>
            ) : null}

            <Button
              variant={tenant?.killSwitchActive ? 'secondary' : 'danger'}
              size="sm"
              onClick={toggleKillSwitch}
              disabled={busyKill || !tenant}
            >
              <OctagonAlert className="h-3.5 w-3.5" />
              {tenant?.killSwitchActive ? 'Disarm stop' : 'Stop all operations'}
            </Button>

            <Button variant="ghost" size="sm" onClick={toggleTheme} aria-label="Toggle theme">
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>

            <Button variant="ghost" size="sm" onClick={signOut} aria-label="Sign out">
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">{children}</main>
    </div>
  );
}
