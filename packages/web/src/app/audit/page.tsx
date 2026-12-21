'use client';

import {
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  ScrollText,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { CockpitShell } from '@/components/cockpit-shell';
import { useToast } from '@/components/toast';
import {
  Badge,
  Button,
  EmptyState,
  Input,
  Modal,
  Panel,
  Select,
  Skeleton,
} from '@/components/ui';
import { apiRequest, getStoredToken, resolveApiBase } from '@/lib/api';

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
  const toast = useToast();

  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [eventFilter, setEventFilter] = useState('');
  const [selectedEntry, setSelectedEntry] = useState<AuditEntry | null>(null);

  const [chainStatus, setChainStatus] = useState<{
    valid: boolean;
    checkedEntries: number;
    reason?: string;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());
      if (actorFilter) qs.set('actorKind', actorFilter);
      if (eventFilter) qs.set('eventType', eventFilter);
      qs.set('limit', '250');

      const res = await apiRequest<{ entries: AuditEntry[] }>(
        `/v1/cockpit/audit?${qs.toString()}`,
      );
      setEntries(res.entries);
    } catch (err) {
      toast.error('Unable to load audit log', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [actorFilter, eventFilter, searchQuery, toast]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
    }, 150);
    return () => clearTimeout(timer);
  }, [load]);

  async function verifyChain() {
    setBusy(true);
    try {
      const res = await apiRequest<{ valid: boolean; checkedEntries: number; reason?: string }>(
        '/v1/cockpit/audit/verify',
        { method: 'POST' },
      );
      setChainStatus(res);
      if (res.valid) {
        toast.success(`Hash chain verified (${res.checkedEntries} entries intact).`);
      } else {
        toast.error('Hash chain verification failed', res.reason);
      }
    } catch (err) {
      toast.error('Unable to verify hash chain', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  const exportAudit = async (format: 'csv' | 'json') => {
    setBusy(true);
    try {
      const legacyToken = getStoredToken();
      const res = await fetch(
        `${resolveApiBase().replace(/\/$/, '')}/v1/cockpit/audit/export?format=${format}`,
        {
          credentials: 'include',
          headers: legacyToken ? { Authorization: `Bearer ${legacyToken}` } : {},
        },
      );
      if (!res.ok) {
        throw new Error(`Export failed with HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `true-autonomy-audit.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(`Exported audit log as ${format.toUpperCase()}.`);
    } catch (err) {
      toast.error('Export failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  return (
    <CockpitShell
      title="Audit log"
      subtitle="Append-only SHA-256 hash-chained ledger of every policy decision, blind-fill, handback, and kill switch event"
      headerActions={
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void exportAudit('csv')}
            disabled={busy}
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">CSV</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void exportAudit('json')}
            disabled={busy}
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">JSON</span>
          </Button>
          <Button variant="primary" size="sm" onClick={verifyChain} disabled={busy}>
            <ShieldCheck className="h-3.5 w-3.5" />
            Verify chain
          </Button>
        </div>
      }
    >
      {/* Search, Filter & Integrity Bar */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="h-3.5 w-3.5 text-[var(--tx3)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search event, actor, escalation ID, payload..."
              className="h-8 pl-8 text-xs"
            />
          </div>
          <Select
            value={actorFilter}
            onChange={(e) => setActorFilter(e.target.value)}
            className="h-8 w-40 text-xs"
          >
            <option value="">All actors</option>
            <option value="policy_gate">Policy Gate</option>
            <option value="hq_agent">Tier 1 HQ</option>
            <option value="specialist">Tier 2 Specialist</option>
            <option value="owner">Tier 3 Owner</option>
            <option value="vault_broker">Vault Broker</option>
            <option value="system">System</option>
          </Select>
          <Select
            value={eventFilter}
            onChange={(e) => setEventFilter(e.target.value)}
            className="h-8 w-48 text-xs"
          >
            <option value="">All event types</option>
            <option value="escalation.created">escalation.created</option>
            <option value="agent_refusal.logged">agent_refusal.logged</option>
            <option value="hq.resolved">hq.resolved</option>
            <option value="handback.released">handback.released</option>
            <option value="handback.held_for_owner">handback.held_for_owner</option>
            <option value="owner.resolved">owner.resolved</option>
            <option value="vault.blind_fill">vault.blind_fill</option>
            <option value="kill_switch.armed">kill_switch.armed</option>
            <option value="kill_switch.disarmed">kill_switch.disarmed</option>
          </Select>
          <Button size="sm" variant="ghost" onClick={() => void load()} aria-label="Refresh audit log">
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        </div>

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
      </div>

      <Panel className="overflow-x-auto">
        {loading ? (
          <div className="p-4 flex flex-col gap-2.5">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        ) : entries.length === 0 ? (
          <EmptyState
            icon={<ScrollText className="h-5 w-5" />}
            title="No audit entries found"
            description="Adjust your filters or run a simulated escalation to inspect hash-chained audit records."
          />
        ) : (
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[var(--ln)] text-[var(--tx3)] bg-[var(--s2)]">
                <th className="py-2.5 px-3 font-medium">Seq</th>
                <th className="py-2.5 px-3 font-medium">Timestamp</th>
                <th className="py-2.5 px-3 font-medium">Event</th>
                <th className="py-2.5 px-3 font-medium">Actor</th>
                <th className="py-2.5 px-3 font-medium">Payload preview</th>
                <th className="py-2.5 px-3 font-medium">SHA-256 hash</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--ln)]">
              {entries.map((row) => (
                <tr
                  key={row.seq}
                  onClick={() => setSelectedEntry(row)}
                  className="hover:bg-[var(--s2)] cursor-pointer transition-colors"
                >
                  <td className="py-2.5 px-3 font-mono tabular-nums text-[var(--tx2)]">
                    #{row.seq}
                  </td>
                  <td className="py-2.5 px-3 tabular-nums text-[var(--tx3)] whitespace-nowrap">
                    {new Date(row.createdAt).toLocaleString()}
                  </td>
                  <td className="py-2.5 px-3">
                    <Badge
                      tone={
                        row.eventType.includes('kill') || row.eventType.includes('refusal')
                          ? 'bad'
                          : row.eventType.includes('resolved') || row.eventType.includes('released')
                            ? 'good'
                            : 'accent'
                      }
                    >
                      {row.eventType}
                    </Badge>
                  </td>
                  <td className="py-2.5 px-3 text-[var(--tx2)] whitespace-nowrap">
                    {row.actorKind}:{row.actorId.slice(0, 14)}
                  </td>
                  <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--tx3)] max-w-md truncate">
                    {JSON.stringify(row.payloadJson)}
                  </td>
                  <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--tx3)] tabular-nums">
                    {row.entryHash.slice(0, 16)}...
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      {/* Audit Entry Payload Inspector Modal */}
      <Modal
        open={Boolean(selectedEntry)}
        onClose={() => setSelectedEntry(null)}
        title={selectedEntry ? `Audit entry #${selectedEntry.seq}: ${selectedEntry.eventType}` : ''}
        subtitle={
          selectedEntry ? new Date(selectedEntry.createdAt).toLocaleString() : undefined
        }
        maxWidth="max-w-xl"
      >
        {selectedEntry ? (
          <div className="flex flex-col gap-3.5 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3">
              <div>
                <div className="text-[11px] text-[var(--tx3)]">Actor</div>
                <div className="font-mono text-[var(--tx)] mt-0.5 break-all">
                  {selectedEntry.actorKind}:{selectedEntry.actorId}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--tx3)]">Escalation</div>
                <div className="mt-0.5">
                  {selectedEntry.escalationId ? (
                    <Link
                      href={`/inbox?id=${encodeURIComponent(selectedEntry.escalationId)}`}
                      className="inline-flex items-center gap-1 font-mono text-[var(--ac)] underline"
                    >
                      {selectedEntry.escalationId.slice(0, 12)}...
                      <ExternalLink className="h-3 w-3" />
                    </Link>
                  ) : (
                    <span className="text-[var(--tx3)]">Workspace-level event</span>
                  )}
                </div>
              </div>
              <div className="col-span-2">
                <div className="text-[11px] text-[var(--tx3)]">SHA-256 entry hash</div>
                <div className="font-mono text-[11px] text-[var(--tx2)] break-all mt-0.5">
                  {selectedEntry.entryHash}
                </div>
              </div>
            </div>

            <div>
              <div className="text-[11px] font-medium text-[var(--tx2)] mb-1">
                Signed JSON payload
              </div>
              <pre className="rounded-md border border-[var(--ln)] bg-[var(--bg)] p-3 font-mono text-[11px] text-[var(--tx2)] overflow-x-auto whitespace-pre-wrap">
                {JSON.stringify(selectedEntry.payloadJson, null, 2)}
              </pre>
            </div>
          </div>
        ) : null}
      </Modal>
    </CockpitShell>
  );
}
