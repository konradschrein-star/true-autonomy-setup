'use client';

import { ArrowRight, Shield } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Button, Field, Input, Panel } from '@/components/ui';
import { apiRequest, getStoredToken, setStoredToken } from '@/lib/api';

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [ownerDisplayName, setOwnerDisplayName] = useState('Owner');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (getStoredToken()) {
      router.replace('/inbox');
    }
  }, [router]);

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
      } else {
        const res = await apiRequest<{ token: string }>('/v1/auth/login', {
          method: 'POST',
          auth: false,
          body: JSON.stringify({ email, password }),
        });
        setStoredToken(res.token);
      }
      router.replace('/inbox');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg)]">
      <Panel className="w-full max-w-md p-6">
        <div className="flex items-center gap-3 mb-6">
          <div className="h-9 w-9 rounded-md border border-[var(--ln2)] bg-[var(--s2)] flex items-center justify-center">
            <Shield className="h-4 w-4 text-[var(--ac)]" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-[-0.02em]">True Autonomy</h1>
            <p className="text-xs text-[var(--tx2)]">
              Isolated agent escalation, login broker, and human handoff control plane
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1 p-1 rounded-md border border-[var(--ln)] bg-[var(--bg)] mb-5">
          <button
            type="button"
            onClick={() => setMode('login')}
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
            onClick={() => setMode('signup')}
            className={`h-8 rounded text-xs font-medium cursor-pointer transition-colors ${
              mode === 'signup'
                ? 'bg-[var(--s2)] text-[var(--tx)] border border-[var(--ln2)]'
                : 'text-[var(--tx2)] hover:text-[var(--tx)]'
            }`}
          >
            Create workspace
          </button>
        </div>

        <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
          <Field label="Email">
            <Input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="operator@company.com"
            />
          </Field>

          <Field label="Password">
            <Input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
            />
          </Field>

          {mode === 'signup' ? (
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
            {mode === 'signup' ? 'Create isolated workspace' : 'Sign in to cockpit'}
            <ArrowRight className="h-4 w-4" />
          </Button>
        </form>
      </Panel>
    </div>
  );
}
