'use client';

import { CheckCircle2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { CockpitShell } from '@/components/cockpit-shell';
import { Badge, Button, Panel } from '@/components/ui';
import { apiRequest } from '@/lib/api';

interface AuditEntry {
  seq: number;
  escalationId: string | null;
  eventType: string;
  actorKind: string;
  actorId: string;
  payloadJson: Record<string, unknown>;
  entryHash: string;
  createdAt: string;
}

export default function AuditPage() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [chainStatus, setChainStatus] = useState<{
    valid: boolean;
    checkedEntries: number;
    reason?: string;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<{ entries: AuditEntry[] }>('/v1/cockpit/audit');
      setEntries(res.entries);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load audit entries');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function verifyChain() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{ valid: boolean; checkedEntries: number; reason?: string }>(
        '/v1/cockpit/audit/verify',
        { method: 'POST' },
      );
      setChainStatus(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify audit chain');
    } finally {
      setBusy(false);
    }
  }

  return (
    <CockpitShell>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-[-0.02em]">Hash-chained audit log</h1>
          <p className="text-xs text-[var(--tx2)]">
            Append-only SHA-256 chained ledger of every policy decision, blind-fill, handback, and kill switch event
          </p>
        </div>
        <div className="flex items-center gap-2">
          {error ? <Badge tone="bad">{error}</Badge> : null}
          {chainStatus ? (
            <Badge tone={chainStatus.valid ? 'good' : 'bad'}>
              {chainStatus.valid ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Chain intact ({chainStatus.checkedEntries} entries)
                </>
              ) : (
                <>
                  <ShieldAlert className="h-3.5 w-3.5" />
                  Chain broken: {chainStatus.reason}
                </>
              )}
            </Badge>
          ) : null}
          <Button variant="primary" size="sm" onClick={verifyChain} disabled={busy}>
            <ShieldCheck className="h-3.5 w-3.5" />
            Verify hash chain
          </Button>
        </div>
      </div>

      <Panel className="overflow-x-auto">
        <table className="w-full text-left text-xs border-collapse">
          <thead>
            <tr className="border-b border-[var(--ln)] text-[var(--tx3)] bg-[var(--s2)]">
              <th className="py-2.5 px-3 font-medium">Seq</th>
              <th className="py-2.5 px-3 font-medium">Time</th>
              <th className="py-2.5 px-3 font-medium">Event</th>
              <th className="py-2.5 px-3 font-medium">Actor</th>
              <th className="py-2.5 px-3 font-medium">Payload</th>
              <th className="py-2.5 px-3 font-medium">Entry hash</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--ln)]">
            {entries.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-10 text-center text-[var(--tx3)]">
                  No audit entries recorded yet.
                </td>
              </tr>
            ) : (
              entries.map((row) => (
                <tr key={row.seq} className="hover:bg-[var(--s2)]">
                  <td className="py-2 px-3 font-mono tabular-nums text-[var(--tx2)]">#{row.seq}</td>
                  <td className="py-2 px-3 tabular-nums text-[var(--tx3)] whitespace-nowrap">
                    {new Date(row.createdAt).toLocaleString()}
                  </td>
                  <td className="py-2 px-3">
                    <Badge tone={row.eventType.includes('kill') ? 'bad' : 'accent'}>
                      {row.eventType}
                    </Badge>
                  </td>
                  <td className="py-2 px-3 text-[var(--tx2)]">
                    {row.actorKind}:{row.actorId.slice(0, 12)}
                  </td>
                  <td className="py-2 px-3 font-mono text-[11px] text-[var(--tx3)] max-w-md truncate">
                    {JSON.stringify(row.payloadJson)}
                  </td>
                  <td className="py-2 px-3 font-mono text-[11px] text-[var(--tx3)] tabular-nums">
                    {row.entryHash.slice(0, 16)}...
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </Panel>
    </CockpitShell>
  );
}
