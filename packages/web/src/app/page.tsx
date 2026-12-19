'use client';

import {
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Lock,
  Moon,
  Shield,
  Sun,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Badge, Button, Field, Input, Panel } from '@/components/ui';
import { apiRequest, getStoredToken, setStoredToken } from '@/lib/api';

const THEME_STORAGE_KEY = 'ta_theme';

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [deploymentMode, setDeploymentMode] = useState<'multi_tenant' | 'self_hosted' | null>(null);
  const [signupEnabled, setSignupEnabled] = useState(true);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [ownerDisplayName, setOwnerDisplayName] = useState('Owner');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    const current =
      stored === 'light' || stored === 'dark'
        ? stored
        : (document.documentElement.getAttribute('data-theme') as 'dark' | 'light') || 'dark';
    setTheme(current);
    document.documentElement.setAttribute('data-theme', current);

    if (getStoredToken()) {
      router.replace('/overview');
      return;
    }

    apiRequest<{ deploymentMode: 'multi_tenant' | 'self_hosted'; signupEnabled: boolean }>(
      '/v1/auth/mode',
      { auth: false },
    )
      .then((res) => {
        setDeploymentMode(res.deploymentMode);
        setSignupEnabled(res.signupEnabled);
        if (!res.signupEnabled) {
          setMode('login');
        }
      })
      .catch(() => {
        // Default to standard login/signup if server probe fails
      });
  }, [router]);

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'signup') {
        const res = await apiRequest<{ token: string }>('/v1/auth/signup', {
          method: 'POST',
          auth: false,
          body: JSON.stringify({
            email,
            password,
            displayName: displayName || ownerDisplayName || 'Owner',
            workspaceName: workspaceName || 'Primary Operations',
            ownerDisplayName: ownerDisplayName || 'Owner',
          }),
        });
        setStoredToken(res.token);
        router.replace('/get-started');
        return;
      } else {
        const res = await apiRequest<{ token: string }>('/v1/auth/login', {
          method: 'POST',
          auth: false,
          body: JSON.stringify({ email, password }),
        });
        setStoredToken(res.token);
      }
      router.replace('/overview');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--tx)] flex flex-col">
      {/* Top Bar */}
      <header className="h-14 border-b border-[var(--ln)] px-4 sm:px-8 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="h-7 w-7 rounded-md border border-[var(--ln2)] bg-[var(--s1)] flex items-center justify-center">
            <Shield className="h-4 w-4 text-[var(--ac)]" />
          </div>
          <span className="text-sm font-semibold tracking-[-0.02em]">True Autonomy</span>
          {deploymentMode ? (
            <Badge tone="neutral" className="hidden sm:inline-flex">
              {deploymentMode === 'self_hosted' ? 'Self-hosted' : 'Multi-tenant'}
            </Badge>
          ) : null}
        </div>
        <Button variant="ghost" size="sm" onClick={toggleTheme} aria-label="Toggle theme">
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </Button>
      </header>

      {/* Split Commercial Auth & Value Column */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 max-w-6xl w-full mx-auto items-center gap-8 px-4 sm:px-8 py-8 sm:py-10">
        <div className="lg:col-span-6 order-2 lg:order-1 flex flex-col gap-6">
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <Badge tone="accent">Control plane</Badge>
              <Badge tone="neutral">MIT open source</Badge>
            </div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] leading-tight">
              Keep autonomous agents moving without weakening your guardrails.
            </h1>
            <p className="text-sm text-[var(--tx2)] leading-relaxed max-w-lg">
              When Claude Code, Codex, Antigravity, or any MCP agent hits a login wall, spend cap,
              CAPTCHA, or refusal, it calls one isolated endpoint and pauses cleanly until resolved.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3">
            <div className="rounded-lg border border-[var(--ln)] bg-[var(--s1)] p-4 flex items-start gap-3">
              <div className="h-8 w-8 rounded-md border border-[var(--ln2)] bg-[var(--s2)] flex items-center justify-center shrink-0">
                <Lock className="h-4 w-4 text-[var(--ac)]" />
              </div>
              <div>
                <div className="text-xs font-semibold">Opaque Owner Facade</div>
                <p className="text-xs text-[var(--tx2)] mt-0.5 leading-relaxed">
                  Worker agents believe they are contacting your chosen display name directly.
                  Internal tiers, SOPs, and specialist identities stay strictly behind the boundary.
                </p>
              </div>
            </div>

            <div className="rounded-lg border border-[var(--ln)] bg-[var(--s1)] p-4 flex items-start gap-3">
              <div className="h-8 w-8 rounded-md border border-[var(--ln2)] bg-[var(--s2)] flex items-center justify-center shrink-0">
                <Layers className="h-4 w-4 text-[var(--ac)]" />
              </div>
              <div>
                <div className="text-xs font-semibold">Deterministic Policy Gate & 3-Tier Ladder</div>
                <p className="text-xs text-[var(--tx2)] mt-0.5 leading-relaxed">
                  Hard spend ceilings, off-hours rules, and refusal policies evaluate in code before
                  routing to Tier 1 HQ Supervisor, Tier 2 Vetted Specialists, or Tier 3 Owner alerts.
                </p>
              </div>
            </div>

            <div className="rounded-lg border border-[var(--ln)] bg-[var(--s1)] p-4 flex items-start gap-3">
              <div className="h-8 w-8 rounded-md border border-[var(--ln2)] bg-[var(--s2)] flex items-center justify-center shrink-0">
                <KeyRound className="h-4 w-4 text-[var(--ac)]" />
              </div>
              <div>
                <div className="text-xs font-semibold">Zero-Knowledge Login & noVNC Broker</div>
                <p className="text-xs text-[var(--tx2)] mt-0.5 leading-relaxed">
                  Hand off isolated browser streams with one-click Bitwarden or Built-in Vault
                  Blind-Fill and Email OTP injection. Payment cards are unconditionally blocked.
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-6 order-1 lg:order-2 flex justify-center lg:justify-end">
          <Panel className="w-full max-w-md p-6">
            <div className="mb-5">
              <h2 className="text-base font-semibold tracking-[-0.02em]">
                {mode === 'signup' ? 'Create isolated workspace' : 'Sign in to cockpit'}
              </h2>
              <p className="text-xs text-[var(--tx2)] mt-0.5">
                {mode === 'signup'
                  ? 'Initialize your operator account, encryption keys, and policy defaults.'
                  : 'Access your live escalation queue, vault policies, and audit ledger.'}
              </p>
            </div>

            {signupEnabled ? (
              <div className="grid grid-cols-2 gap-1 p-1 rounded-md border border-[var(--ln)] bg-[var(--bg)] mb-5">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                  }}
                  className={`h-8 rounded text-xs font-medium cursor-pointer transition-colors ${
                    mode === 'login'
                      ? 'bg-[var(--s2)] text-[var(--tx)] border border-[var(--ln2)]'
                      : 'text-[var(--tx2)] hover:text-[var(--tx)]'
                  }`}
                >
                  Sign in
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('signup');
                    setError(null);
                  }}
                  className={`h-8 rounded text-xs font-medium cursor-pointer transition-colors ${
                    mode === 'signup'
                      ? 'bg-[var(--s2)] text-[var(--tx)] border border-[var(--ln2)]'
                      : 'text-[var(--tx2)] hover:text-[var(--tx)]'
                  }`}
                >
                  Create workspace
                </button>
              </div>
            ) : (
              <div className="mb-4 rounded-md border border-[var(--ln2)] bg-[var(--bg)] px-3 py-2 text-[11px] text-[var(--tx2)]">
                Self-hosted mode active: public registration is locked to your operator workspace.
              </div>
            )}

            <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
              <Field label="Email">
                <Input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="operator@company.com"
                />
              </Field>

              <Field label="Password">
                <div className="relative">
                  <Input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={mode === 'signup' ? 8 : 1}
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === 'signup' ? 'At least 8 characters' : 'Enter your password'}
                    className="pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--tx3)] hover:text-[var(--tx)] cursor-pointer p-1"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </Field>

              {mode === 'signup' && signupEnabled ? (
                <>
                  <Field label="Workspace name">
                    <Input
                      required
                      minLength={2}
                      value={workspaceName}
                      onChange={(e) => setWorkspaceName(e.target.value)}
                      placeholder="Acme Operations"
                    />
                  </Field>
                  <Field
                    label="Owner display name for agents"
                    hint="External agents believe they are contacting this name directly (for example Alex or Owner)."
                  >
                    <Input
                      required
                      value={ownerDisplayName}
                      onChange={(e) => setOwnerDisplayName(e.target.value)}
                      placeholder="Owner"
                    />
                  </Field>
                  <Field label="Your name">
                    <Input
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Optional"
                    />
                  </Field>
                </>
              ) : null}

              {error ? (
                <div className="rounded-md border border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_12%,transparent)] px-3 py-2 text-xs text-[var(--bad)]">
                  {error}
                </div>
              ) : null}

              <Button type="submit" variant="primary" disabled={busy} className="mt-1">
                {busy
                  ? 'Authenticating...'
                  : mode === 'signup'
                    ? 'Create isolated workspace'
                    : 'Sign in to cockpit'}
                <ArrowRight className="h-4 w-4" />
              </Button>
            </form>
          </Panel>
        </div>
      </div>
    </div>
  );
}
