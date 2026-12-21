'use client';

import { ArrowRight, CheckCircle2, KeyRound, Shield } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { Button, Field, Input, Panel } from '@/components/ui';
import { apiRequest } from '@/lib/api';

export default function ResetPasswordPage() {
  const [token, setToken] = useState('');
  const [isInvite, setIsInvite] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setToken(params.get('token') ?? '');
    setIsInvite(params.get('invite') === '1');
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await apiRequest('/v1/auth/reset-password', {
        method: 'POST',
        auth: false,
        body: JSON.stringify({ token: token.trim(), newPassword: password }),
      });
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update password');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--tx)] flex items-center justify-center p-4">
      <Panel className="w-full max-w-md p-6">
        <div className="flex items-center gap-2.5 mb-5">
          <div className="h-8 w-8 rounded-md border border-[var(--ln2)] bg-[var(--s2)] flex items-center justify-center">
            <Shield className="h-4 w-4 text-[var(--ac)]" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-[-0.02em]">
              {isInvite ? 'Accept workspace invitation' : 'Set a new password'}
            </h1>
            <p className="text-xs text-[var(--tx2)]">
              {isInvite
                ? 'Choose a strong password to activate your True Autonomy operator account.'
                : 'Choose a new password (all existing sessions will be signed out).'}
            </p>
          </div>
        </div>

        {done ? (
          <div className="flex flex-col gap-4">
            <div className="rounded-md border border-[var(--good)] bg-[color-mix(in_srgb,var(--good)_10%,transparent)] p-3.5 text-xs flex items-start gap-2.5">
              <CheckCircle2 className="h-4 w-4 text-[var(--good)] shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-[var(--tx)]">Password saved</div>
                <div className="text-[var(--tx2)] mt-0.5">
                  You can now sign in to the Cockpit with your email and new password.
                </div>
              </div>
            </div>
            <Link href="/">
              <Button variant="primary" className="w-full">
                Continue to sign in
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
            {!token ? (
              <Field label="Recovery or invite token">
                <Input
                  required
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="Paste single-use token"
                  className="font-mono text-xs"
                />
              </Field>
            ) : null}

            <Field label="New password" hint="Minimum 8 characters">
              <Input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>

            <Field label="Confirm password">
              <Input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </Field>

            {error ? (
              <div className="rounded-md border border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_12%,transparent)] px-3 py-2 text-xs text-[var(--bad)]">
                {error}
              </div>
            ) : null}

            <Button type="submit" variant="primary" disabled={busy}>
              <KeyRound className="h-4 w-4" />
              {busy ? 'Saving...' : isInvite ? 'Activate account' : 'Update password'}
            </Button>
          </form>
        )}
      </Panel>
    </div>
  );
}
