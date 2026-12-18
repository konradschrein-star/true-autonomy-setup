'use client';

import {
  CheckCircle2,
  Clock,
  ExternalLink,
  KeyRound,
  Lock,
  Mail,
  Monitor,
  Shield,
  Smartphone,
} from 'lucide-react';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Badge, Button, Field, Panel, Select, TextArea } from '@/components/ui';
import { apiRequest, formatCents } from '@/lib/api';

interface PortalPayload {
  sessionId: string;
  escalationId: string;
  kind: string;
  urgency: string;
  summary: string;
  details: string | null;
  loginProvider: string | null;
  targetDomain: string | null;
  maxSpendCents: number;
  expiresAt: string;
  remoteMode: 'managed_novnc_proxy' | 'external_link';
  externalUrl: string | null;
  permittedVaultItems: { id: string; label: string; domain: string }[];
}

export default function SpecialistPortalPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token ?? '';

  const [portal, setPortal] = useState<PortalPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [embedUrl, setEmbedUrl] = useState<string | null>(null);
  const [selectedVaultItem, setSelectedVaultItem] = useState<string>('');
  const [note, setNote] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    apiRequest<PortalPayload>(`/v1/portal/${encodeURIComponent(token)}`, { auth: false })
      .then((res) => {
        setPortal(res);
        setSelectedVaultItem(res.permittedVaultItems[0]?.id ?? '');
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Portal link unavailable'));
  }, [token]);

  async function attachManagedSession() {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{ wsUrl: string; embedUrl: string }>(
        `/v1/portal/${encodeURIComponent(token)}/attach`,
        { method: 'POST', auth: false },
      );
      setEmbedUrl(res.embedUrl);
      setStatusMsg('Single-use noVNC stream attached. Click an input field in the remote browser before using Blind-Fill.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Attach failed');
    } finally {
      setBusy(false);
    }
  }

  async function blindFill(field: 'username' | 'password' | 'totp' | 'email_otp') {
    setBusy(true);
    setStatusMsg(null);
    try {
      await apiRequest(`/v1/portal/${encodeURIComponent(token)}/blind-fill`, {
        method: 'POST',
        auth: false,
        body: JSON.stringify({
          itemId: field === 'email_otp' ? undefined : selectedVaultItem,
          field,
        }),
      });
      setStatusMsg(`Injected ${field} directly into the remote session without revealing the secret.`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Blind-Fill failed');
    } finally {
      setBusy(false);
    }
  }

  async function handBackToAi() {
    setBusy(true);
    setStatusMsg(null);
    try {
      await apiRequest(`/v1/portal/${encodeURIComponent(token)}/handback`, {
        method: 'POST',
        auth: false,
        body: JSON.stringify({
          directiveType: 'handled_externally_resume',
          message: note.trim() || 'Completed the manual step on the shared session. Ready to resume.',
          reportedSpendCents: 0,
        }),
      });
      setDone(true);
      setEmbedUrl(null);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Handback failed');
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg)]">
        <Panel className="max-w-md w-full p-6 text-center">
          <Lock className="h-6 w-6 text-[var(--bad)] mx-auto mb-2" />
          <h1 className="text-base font-semibold">Handoff link closed</h1>
          <p className="text-xs text-[var(--tx2)] mt-1">{error}</p>
        </Panel>
      </div>
    );
  }

  if (done) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg)]">
        <Panel className="max-w-md w-full p-6 text-center">
          <CheckCircle2 className="h-6 w-6 text-[var(--good)] mx-auto mb-2" />
          <h1 className="text-base font-semibold">Handed back cleanly</h1>
          <p className="text-xs text-[var(--tx2)] mt-1">
            Your remote session link has been revoked and the waiting workflow has been notified.
            You may close this tab.
          </p>
        </Panel>
      </div>
    );
  }

  if (!portal) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-xs text-[var(--tx3)]">
        Loading scoped handoff session...
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg)] text-[var(--tx)]">
      <header className="border-b border-[var(--ln)] bg-[var(--s1)] px-4 py-3">
        <div className="mx-auto max-w-7xl flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-8 w-8 rounded-md border border-[var(--ln2)] bg-[var(--s2)] flex items-center justify-center shrink-0">
              <Shield className="h-4 w-4 text-[var(--ac)]" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold truncate">{portal.summary}</div>
              <div className="flex items-center gap-2 text-[11px] text-[var(--tx3)] tabular-nums">
                <span>Spend cap: {formatCents(portal.maxSpendCents)}</span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3 w-3" />
                  Expires {new Date(portal.expiresAt).toLocaleTimeString()}
                </span>
              </div>
            </div>
          </div>

          <Button variant="primary" size="sm" onClick={handBackToAi} disabled={busy}>
            <CheckCircle2 className="h-4 w-4" />
            Hand back to AI
          </Button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 p-4 grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Panel className="lg:col-span-8 p-4 flex flex-col gap-3 min-h-[480px]">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-medium">
              <Monitor className="h-4 w-4 text-[var(--ac)]" />
              Isolated remote screen ({portal.remoteMode})
            </div>
            {portal.remoteMode === 'managed_novnc_proxy' && !embedUrl ? (
              <Button size="sm" variant="primary" onClick={attachManagedSession} disabled={busy}>
                Connect to noVNC session
              </Button>
            ) : null}
          </div>

          {portal.details ? (
            <div className="rounded border border-[var(--ln)] bg-[var(--bg)] p-3 text-xs text-[var(--tx2)]">
              {portal.details}
            </div>
          ) : null}

          {portal.remoteMode === 'external_link' && portal.externalUrl ? (
            <div className="flex-1 flex flex-col items-center justify-center rounded border border-[var(--ln)] bg-[var(--bg)] p-8 text-center gap-3">
              <p className="text-xs text-[var(--tx2)] max-w-md">
                This task uses an operator-configured external remote connection. Open it below,
                complete the step, then click Hand back to AI above.
              </p>
              <a
                href={portal.externalUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--ac)] bg-[var(--ac)] px-4 py-2 text-xs font-medium text-[var(--ac-fg)]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open external remote session
              </a>
            </div>
          ) : embedUrl ? (
            <div className="flex-1 flex flex-col rounded border border-[var(--ln2)] bg-[var(--bg)] overflow-hidden min-h-[440px]">
              <iframe
                src={embedUrl}
                title="Isolated noVNC screen"
                className="w-full flex-1 min-h-[440px] border-0 bg-[var(--bg)]"
                allow="clipboard-write"
              />
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center rounded border border-dashed border-[var(--ln2)] bg-[var(--bg)] text-xs text-[var(--tx3)]">
              Click Connect to noVNC session above to open the scoped browser viewport.
            </div>
          )}
        </Panel>

        <Panel className="lg:col-span-4 p-4 flex flex-col gap-4">
          {portal.loginProvider === 'google' ? (
            <div className="rounded-md border border-[var(--ac)] bg-[var(--bg)] p-3 text-xs">
              <div className="font-semibold text-[var(--tx)] mb-1">Guided Google Sign-In</div>
              <ol className="list-decimal pl-4 space-y-1 text-[var(--tx2)]">
                <li>Focus the Google email input and click Inject username.</li>
                <li>Click Next, focus password, and click Inject password.</li>
                <li>If 2FA appears, click Inject live TOTP or Inject email OTP.</li>
                <li>Confirm session is signed in, then click Hand back to AI.</li>
              </ol>
            </div>
          ) : null}

          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold flex items-center gap-1.5">
                <KeyRound className="h-3.5 w-3.5 text-[var(--ac)]" />
                Zero-knowledge Blind-Fill
              </span>
              <Badge tone="neutral">Secrets stay on server</Badge>
            </div>

            {portal.permittedVaultItems.length > 0 ? (
              <>
                <Field label="Account">
                  <Select
                    value={selectedVaultItem}
                    onChange={(e) => setSelectedVaultItem(e.target.value)}
                  >
                    {portal.permittedVaultItems.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label} ({item.domain})
                      </option>
                    ))}
                  </Select>
                </Field>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    size="sm"
                    disabled={busy || !selectedVaultItem}
                    onClick={() => blindFill('username')}
                  >
                    Inject username
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy || !selectedVaultItem}
                    onClick={() => blindFill('password')}
                  >
                    Inject password
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy || !selectedVaultItem}
                    onClick={() => blindFill('totp')}
                  >
                    <Smartphone className="h-3.5 w-3.5" />
                    Inject live TOTP
                  </Button>
                  <Button size="sm" disabled={busy} onClick={() => blindFill('email_otp')}>
                    <Mail className="h-3.5 w-3.5" />
                    Inject email OTP
                  </Button>
                </div>
              </>
            ) : (
              <div className="text-xs text-[var(--tx3)]">
                No scoped vault accounts attached for this domain. You can still pull a verification
                email OTP if needed.
                <Button
                  size="sm"
                  className="mt-2 w-full"
                  disabled={busy}
                  onClick={() => blindFill('email_otp')}
                >
                  <Mail className="h-3.5 w-3.5" />
                  Fetch and inject email OTP
                </Button>
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-[var(--ln)] flex flex-col gap-2">
            <Field label="Handback note">
              <TextArea
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Describe what you completed so the waiting workflow can continue smoothly."
              />
            </Field>
            <Button variant="primary" onClick={handBackToAi} disabled={busy}>
              <CheckCircle2 className="h-4 w-4" />
              Hand back to AI
            </Button>
          </div>

          {statusMsg ? (
            <div className="rounded border border-[var(--ln2)] bg-[var(--bg)] p-2.5 text-xs text-[var(--tx2)]">
              {statusMsg}
            </div>
          ) : null}
        </Panel>
      </main>
    </div>
  );
}
