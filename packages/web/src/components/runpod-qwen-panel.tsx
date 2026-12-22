'use client';

import clsx from 'clsx';
import {
  Activity,
  Check,
  Copy,
  Cpu,
  HardDrive,
  Play,
  RefreshCw,
  Square,
  Trash2,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useToast } from '@/components/toast';
import {
  Badge,
  Button,
  ConfirmDialog,
  Field,
  Input,
  Panel,
  Select,
  Switch,
} from '@/components/ui';
import { apiRequest } from '@/lib/api';

type RunPodProfileId =
  | 'qwen4_serverless_fp8'
  | 'qwen4_serverless_int4'
  | 'qwen4_pod_fp8'
  | 'qwen4_pod_int4';

interface RunPodProfileQuote {
  profile: {
    id: RunPodProfileId;
    mode: 'serverless' | 'pod';
    title: string;
    badge: string;
    recommended: boolean;
    tagline: string;
    modelName: string;
    dockerImage: string;
    recommendedVolumeGb: number;
    idleTimeoutSeconds: number;
    defaultAutoStopHours: number;
    notes: string;
  };
  liveHourlyUsd: number;
  liveAvailability: string;
  matchedGpuName: string;
  cost: {
    hourlyComputeUsd: number;
    perSecondComputeUsd: number;
    volumeSizeGb: number;
    storageMonthlyUsd: number;
    serverlessLight100ReqMonthlyUsd: number;
    serverlessMedium500ReqMonthlyUsd: number;
    serverlessHeavy2000ReqMonthlyUsd: number;
    estimatedCentsPerTask: number;
    podTwoHoursDayMonthlyUsd: number;
    podEightHoursDayMonthlyUsd: number;
    podAlwaysOnMonthlyUsd: number;
    humanVa500TasksMonthlyUsd: number;
    estimatedMonthlySavingsAt500TasksUsd: number;
  };
}

interface RunPodDeploymentInfo {
  hasApiKey: boolean;
  mode: 'serverless' | 'pod';
  profileId: RunPodProfileId;
  modelName: string;
  dockerImage: string;
  gpuTarget: string;
  dataCenterId: string | null;
  networkVolumeId: string | null;
  networkVolumeSizeGb: number;
  resourceId: string | null;
  endpointUrl: string | null;
  status: string;
  estimatedHourlyCents: number;
  estimatedMonthlyStorageCents: number;
  autoStopHours: number;
  autoWiredToHq: boolean;
  lastError: string | null;
  lastSyncedAt: string | null;
}

interface RunPodStatusResponse {
  profiles: RunPodProfileQuote[];
  balance: { balanceAmount: number; billingMode: string } | null;
  liveStatus: Record<string, unknown> | null;
  deployment: RunPodDeploymentInfo | null;
}

interface RunPodCatalogResponse {
  balance: { balanceAmount: number; billingMode: string };
  profiles: RunPodProfileQuote[];
  storageDatacenters: { id: string; storage: string[] }[];
  existingVolumes: { id: string; name: string; size: number; dataCenter: string }[];
}

export function RunPodQwenPanel({ onWired }: { onWired?: () => void }) {
  const toast = useToast();

  const [profiles, setProfiles] = useState<RunPodProfileQuote[]>([]);
  const [deployment, setDeployment] = useState<RunPodDeploymentInfo | null>(null);
  const [balance, setBalance] = useState<{ balanceAmount: number; billingMode: string } | null>(
    null,
  );
  const [storageDcs, setStorageDcs] = useState<{ id: string; storage: string[] }[]>([]);
  const [existingVolumes, setExistingVolumes] = useState<
    { id: string; name: string; size: number; dataCenter: string }[]
  >([]);

  const [apiKey, setApiKey] = useState('');
  const [selectedProfileId, setSelectedProfileId] =
    useState<RunPodProfileId>('qwen4_serverless_fp8');
  const [dataCenterId, setDataCenterId] = useState('EU-RO-1');
  const [existingVolumeId, setExistingVolumeId] = useState('');
  const [createVolume, setCreateVolume] = useState(true);
  const [autoStopHours, setAutoStopHours] = useState('4');
  const [idleTimeoutSeconds, setIdleTimeoutSeconds] = useState('60');
  const [autoWireToHq, setAutoWireToHq] = useState(true);
  const [enableVaCostShield, setEnableVaCostShield] = useState(true);
  const [cloud, setCloud] = useState<'SECURE' | 'COMMUNITY'>('SECURE');

  const [busy, setBusy] = useState(false);
  const [confirmProvisionOpen, setConfirmProvisionOpen] = useState(false);
  const [confirmTeardownOpen, setConfirmTeardownOpen] = useState(false);
  const [deleteVolumeOnTeardown, setDeleteVolumeOnTeardown] = useState(false);

  const loadStatus = useCallback(
    async (refresh = false) => {
      try {
        const res = await apiRequest<RunPodStatusResponse>(
          `/v1/cockpit/runpod/status${refresh ? '?refresh=1' : ''}`,
        );
        setProfiles(res.profiles);
        setDeployment(res.deployment);
        if (res.balance) setBalance(res.balance);
      } catch {
        // Ignore if user does not have RunPod initialized yet
      }
    },
    [],
  );

  useEffect(() => {
    void loadStatus(false);
  }, [loadStatus]);

  async function inspectLiveCatalog() {
    setBusy(true);
    try {
      const res = await apiRequest<RunPodCatalogResponse>('/v1/cockpit/runpod/catalog', {
        method: 'POST',
        body: JSON.stringify(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setProfiles(res.profiles);
      setBalance(res.balance);
      setStorageDcs(res.storageDatacenters);
      setExistingVolumes(res.existingVolumes);
      if (res.storageDatacenters.length > 0) {
        const eu = res.storageDatacenters.find((d) => /^EU/i.test(d.id));
        setDataCenterId(eu?.id ?? res.storageDatacenters[0]!.id);
      }
      toast.success(
        `RunPod connected ($${res.balance.balanceAmount.toFixed(2)} ${res.balance.billingMode})`,
        `Loaded live pricing across ${res.profiles.length} Qwen4 GPU profiles.`,
      );
    } catch (err) {
      toast.error('RunPod catalog check failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function provisionQwen4() {
    setBusy(true);
    try {
      const res = await apiRequest<{
        mode: string;
        resourceId: string;
        endpointUrl: string;
        autoWiredToHq: boolean;
      }>('/v1/cockpit/runpod/provision', {
        method: 'POST',
        body: JSON.stringify({
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          profileId: selectedProfileId,
          dataCenterId: dataCenterId || undefined,
          existingVolumeId: existingVolumeId || undefined,
          createVolume: !existingVolumeId && createVolume,
          cloud,
          minWorkers: 0,
          maxWorkers: 1,
          idleTimeoutSeconds: Math.max(5, Number.parseInt(idleTimeoutSeconds, 10) || 60),
          autoStopHours: Math.max(0, Number.parseInt(autoStopHours, 10) || 4),
          autoWireToHq,
          enableVaCostShield,
        }),
      });
      setApiKey('');
      setConfirmProvisionOpen(false);
      toast.success(
        `Provisioned RunPod Qwen4 (${res.mode})`,
        res.autoWiredToHq
          ? 'Auto-wired to Tier 1 HQ Supervisor with VA Cost-Shield enabled.'
          : `Resource ID: ${res.resourceId}`,
      );
      await loadStatus(true);
      onWired?.();
    } catch (err) {
      toast.error('RunPod provisioning failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function runLifecycleAction(
    action: 'start' | 'stop' | 'restart' | 'scale_to_zero' | 'warm_worker' | 'wire_hq',
  ) {
    setBusy(true);
    try {
      await apiRequest('/v1/cockpit/runpod/action', {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      toast.success(`RunPod action applied: ${action.replace(/_/g, ' ')}`);
      await loadStatus(true);
      onWired?.();
    } catch (err) {
      toast.error('RunPod action failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  async function teardownDeployment() {
    setBusy(true);
    try {
      await apiRequest(`/v1/cockpit/runpod?deleteVolume=${deleteVolumeOnTeardown ? '1' : '0'}`, {
        method: 'DELETE',
      });
      setConfirmTeardownOpen(false);
      setDeleteVolumeOnTeardown(false);
      toast.success(
        deleteVolumeOnTeardown
          ? 'Terminated RunPod GPU and deleted Network Volume'
          : 'Terminated RunPod GPU (Network Volume preserved)',
      );
      await loadStatus(false);
      onWired?.();
    } catch (err) {
      toast.error('Teardown failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  const activeQuote =
    profiles.find((p) => p.profile.id === selectedProfileId) ?? profiles[0] ?? null;

  return (
    <Panel className="p-5 flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Cpu className="h-4 w-4 text-[var(--ac)]" />
              RunPod Qwen4 GPU Worker (VA Cost-Shield)
            </h2>
            <Badge tone="accent">RunPod REST v2</Badge>
            {balance ? (
              <Badge tone="neutral" className="tabular-nums">
                Balance: ${balance.balanceAmount.toFixed(2)}
              </Badge>
            ) : null}
          </div>
          <p className="text-xs text-[var(--tx2)] mt-1 max-w-2xl leading-relaxed">
            Spin up self-hosted <span className="font-mono text-[var(--tx)]">Qwen4-35B-A3B</span>{' '}
            on RunPod with persistent Network Volume storage to absorb simple tasks before paging a
            human VA. Serverless scales to $0/hr while idle; Pods give zero cold-start during heavy
            sessions.
          </p>
        </div>
        {deployment ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void loadStatus(true)}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Sync status
          </Button>
        ) : null}
      </div>

      {/* Active Managed Deployment Card */}
      {deployment ? (
        <div className="rounded-lg border border-[var(--ac)] bg-[var(--bg)] p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                tone={
                  deployment.status === 'running'
                    ? 'good'
                    : deployment.status === 'idle_zero' || deployment.status === 'exited'
                      ? 'accent'
                      : 'warn'
                }
              >
                {deployment.status === 'idle_zero' ? 'Scaled to zero ($0/hr)' : deployment.status}
              </Badge>
              <span className="text-xs font-semibold text-[var(--tx)]">{deployment.modelName}</span>
              <span className="text-[11px] font-mono text-[var(--tx3)]">
                ({deployment.mode} | {deployment.gpuTarget})
              </span>
            </div>
            <div className="text-[11px] text-[var(--tx2)] tabular-nums">
              Compute: ${(deployment.estimatedHourlyCents / 100).toFixed(2)}/hr | Storage: $
              {(deployment.estimatedMonthlyStorageCents / 100).toFixed(2)}/mo (
              {deployment.networkVolumeSizeGb} GB)
            </div>
          </div>

          {deployment.endpointUrl ? (
            <div className="flex items-center justify-between gap-2 rounded border border-[var(--ln)] bg-[var(--s1)] px-3 py-1.5 text-[11px]">
              <span className="font-mono text-[var(--tx2)] truncate">{deployment.endpointUrl}</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(deployment.endpointUrl ?? '')
                    .then(() => toast.success('Copied RunPod OpenAI URL'));
                }}
              >
                <Copy className="h-3 w-3" />
              </Button>
            </div>
          ) : null}

          {deployment.lastError ? (
            <div className="text-[11px] text-[var(--bad)]">{deployment.lastError}</div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {deployment.mode === 'serverless' ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void runLifecycleAction('scale_to_zero')}
                >
                  <Square className="h-3.5 w-3.5" />
                  Scale to zero ($0/hr)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void runLifecycleAction('warm_worker')}
                >
                  <Play className="h-3.5 w-3.5" />
                  Keep 1 warm worker
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void runLifecycleAction('start')}
                >
                  <Play className="h-3.5 w-3.5" />
                  Start pod
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void runLifecycleAction('stop')}
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop pod ($0/hr GPU)
                </Button>
              </>
            )}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => void runLifecycleAction('wire_hq')}
            >
              <Zap className="h-3.5 w-3.5" />
              Re-wire to HQ
            </Button>
            <Button
              type="button"
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => setConfirmTeardownOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Terminate
            </Button>
          </div>
        </div>
      ) : null}

      {/* Step 1: RunPod API Key + Live Stock & Pricing Check */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className="md:col-span-8">
          <Field
            label="RunPod API key (encrypted at rest)"
            hint="Used exclusively for RunPod REST v2 provisioning and Serverless edge auth."
          >
            <Input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                deployment?.hasApiKey
                  ? 'Saved encrypted (paste new key to rotate)'
                  : 'rpa_... (from console.runpod.io/user/settings)'
              }
            />
          </Field>
        </div>
        <div className="md:col-span-4">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="w-full"
            disabled={busy || (!apiKey.trim() && !deployment?.hasApiKey)}
            onClick={() => void inspectLiveCatalog()}
          >
            <Activity className="h-3.5 w-3.5" />
            Check live GPU pricing
          </Button>
        </div>
      </div>

      {/* Step 2: Select Profile & Transparent Cost Breakdown */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {profiles.map((q) => {
          const selected = q.profile.id === selectedProfileId;
          return (
            <button
              key={q.profile.id}
              type="button"
              onClick={() => {
                setSelectedProfileId(q.profile.id);
                setIdleTimeoutSeconds(String(q.profile.idleTimeoutSeconds || 60));
                setAutoStopHours(String(q.profile.defaultAutoStopHours || 4));
              }}
              className={clsx(
                'rounded-lg border p-3.5 text-left cursor-pointer transition-colors flex flex-col gap-2',
                selected
                  ? 'border-[var(--ac)] bg-[var(--s2)]'
                  : 'border-[var(--ln)] bg-[var(--bg)] hover:border-[var(--ln2)]',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--tx)]">{q.profile.title}</span>
                <div className="flex items-center gap-1 shrink-0">
                  <Badge tone={q.profile.recommended ? 'good' : 'neutral'}>{q.profile.badge}</Badge>
                  {selected ? <Check className="h-3.5 w-3.5 text-[var(--ac)]" /> : null}
                </div>
              </div>
              <p className="text-[11px] text-[var(--tx2)] leading-relaxed">{q.profile.tagline}</p>
              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--ln)] text-[11px] tabular-nums">
                <div>
                  <div className="text-[var(--tx3)]">Compute rate</div>
                  <div className="font-semibold text-[var(--tx)]">
                    ${q.liveHourlyUsd.toFixed(2)}/hr{' '}
                    <span className="font-normal text-[var(--tx3)]">
                      ({q.profile.mode === 'serverless' ? '$0 idle' : 'while running'})
                    </span>
                  </div>
                </div>
                <div>
                  <div className="text-[var(--tx3)]">Network Volume</div>
                  <div className="font-semibold text-[var(--tx)]">
                    ${q.cost.storageMonthlyUsd.toFixed(2)}/mo{' '}
                    <span className="font-normal text-[var(--tx3)]">
                      ({q.cost.volumeSizeGb} GB)
                    </span>
                  </div>
                </div>
              </div>
              <div className="text-[11px] text-[var(--tx3)] tabular-nums">
                {q.profile.mode === 'serverless'
                  ? `Est. 500 tasks/mo: $${q.cost.serverlessMedium500ReqMonthlyUsd.toFixed(2)}/mo (~${q.cost.estimatedCentsPerTask}c/task) | Saves ~$${q.cost.estimatedMonthlySavingsAt500TasksUsd.toFixed(0)}/mo vs VA`
                  : `Est. 2h/day: $${q.cost.podTwoHoursDayMonthlyUsd.toFixed(2)}/mo | 24/7: $${q.cost.podAlwaysOnMonthlyUsd.toFixed(2)}/mo`}
              </div>
            </button>
          );
        })}
      </div>

      {/* Step 3: Storage, Region, & Wiring Options */}
      {activeQuote ? (
        <div className="rounded-lg border border-[var(--ln)] bg-[var(--bg)] p-4 flex flex-col gap-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Field label="Data center (co-locates volume + GPU)">
              <Select value={dataCenterId} onChange={(e) => setDataCenterId(e.target.value)}>
                {storageDcs.length > 0 ? (
                  storageDcs.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id} ({d.storage.join(', ')})
                    </option>
                  ))
                ) : (
                  <>
                    <option value="EU-RO-1">EU-RO-1 (Romania - Standard)</option>
                    <option value="EUR-IS-1">EUR-IS-1 (Iceland - Standard)</option>
                    <option value="EU-CZ-1">EU-CZ-1 (Czechia - Standard)</option>
                    <option value="EU-NL-1">EU-NL-1 (Netherlands - Standard)</option>
                    <option value="US-CA-2">US-CA-2 (California - Standard)</option>
                    <option value="US-TX-3">US-TX-3 (Texas - Standard)</option>
                  </>
                )}
              </Select>
            </Field>

            {existingVolumes.length > 0 ? (
              <Field label="Reuse existing Network Volume">
                <Select
                  value={existingVolumeId}
                  onChange={(e) => setExistingVolumeId(e.target.value)}
                >
                  <option value="">Create new ({activeQuote.cost.volumeSizeGb} GB)</option>
                  {existingVolumes.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} ({v.size} GB, {v.dataCenter})
                    </option>
                  ))}
                </Select>
              </Field>
            ) : activeQuote.profile.mode === 'serverless' ? (
              <Field label="Idle scale-down timeout (sec)">
                <Input
                  type="number"
                  min={5}
                  max={1800}
                  className="tabular-nums"
                  value={idleTimeoutSeconds}
                  onChange={(e) => setIdleTimeoutSeconds(e.target.value)}
                />
              </Field>
            ) : (
              <Field label="Auto-stop safety guard (hours)">
                <Input
                  type="number"
                  min={0}
                  max={72}
                  className="tabular-nums"
                  value={autoStopHours}
                  onChange={(e) => setAutoStopHours(e.target.value)}
                />
              </Field>
            )}

            {activeQuote.profile.mode === 'pod' ? (
              <Field label="Cloud tier">
                <Select
                  value={cloud}
                  onChange={(e) => setCloud(e.target.value as 'SECURE' | 'COMMUNITY')}
                >
                  <option value="SECURE">Secure Cloud (recommended)</option>
                  <option value="COMMUNITY">Community Cloud (lower rate)</option>
                </Select>
              </Field>
            ) : (
              <Field label="Worker scaling">
                <Input
                  disabled
                  value="Min 0 (scale-to-zero) / Max 1"
                  className="text-xs text-[var(--tx3)]"
                />
              </Field>
            )}
          </div>

          <div className="divide-y divide-[var(--ln)]">
            {!existingVolumeId ? (
              <Switch
                checked={createVolume}
                onChange={setCreateVolume}
                label={`Rent ${activeQuote.cost.volumeSizeGb} GB persistent Network Volume ($${activeQuote.cost.storageMonthlyUsd.toFixed(2)}/mo)`}
                description="Downloads Qwen4 weights once onto NVMe so cold starts stay fast and survive restarts."
              />
            ) : null}
            <Switch
              checked={autoWireToHq}
              onChange={setAutoWireToHq}
              label="Auto-wire to Tier 1 HQ Supervisor"
              description="Saves the RunPod OpenAI endpoint URL, Qwen4 model ID, and encrypted bearer key directly into HQ Supervisor."
            />
            <Switch
              checked={enableVaCostShield}
              onChange={setEnableVaCostShield}
              label="Enable VA Cost-Shield (pre-screen simple tasks)"
              description="Routes non-CAPTCHA simple human_task items to Qwen4 first so VAs are only paged for real human work."
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="text-[11px] text-[var(--tx3)] flex items-center gap-1.5">
              <HardDrive className="h-3.5 w-3.5 text-[var(--ac)] shrink-0" />
              <span>
                Image: <span className="font-mono">{activeQuote.profile.dockerImage}</span> | Model:{' '}
                <span className="font-mono">{activeQuote.profile.modelName}</span>
              </span>
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={busy || (!apiKey.trim() && !deployment?.hasApiKey)}
              onClick={() => setConfirmProvisionOpen(true)}
            >
              <Zap className="h-3.5 w-3.5" />
              Spin up Qwen4 on RunPod
            </Button>
          </div>
        </div>
      ) : null}

      {/* Confirm Provision Modal (Explicit Cost Disclosure!) */}
      <ConfirmDialog
        open={confirmProvisionOpen}
        onClose={() => setConfirmProvisionOpen(false)}
        onConfirm={() => void provisionQwen4()}
        title="Provision billable RunPod GPU & Storage?"
        description={
          activeQuote
            ? `Creates ${activeQuote.profile.title} (${activeQuote.profile.modelName}) at ~$${activeQuote.liveHourlyUsd.toFixed(2)}/hr active${!existingVolumeId && createVolume ? ` plus a ${activeQuote.cost.volumeSizeGb} GB Network Volume ($${activeQuote.cost.storageMonthlyUsd.toFixed(2)}/mo until deleted)` : ''}.`
            : 'Provisions a billable RunPod GPU worker.'
        }
        confirmLabel={busy ? 'Provisioning...' : 'Confirm & provision'}
        busy={busy}
      />

      {/* Confirm Teardown Modal */}
      <ConfirmDialog
        open={confirmTeardownOpen}
        onClose={() => setConfirmTeardownOpen(false)}
        onConfirm={() => void teardownDeployment()}
        title="Terminate RunPod Qwen4 deployment?"
        description="Immediately stops GPU billing by deleting the RunPod endpoint/pod and un-wiring it from HQ Supervisor."
        confirmLabel={busy ? 'Terminating...' : 'Terminate resource'}
        danger
        busy={busy}
      >
        {deployment?.networkVolumeId ? (
          <label className="flex items-start gap-2 text-xs text-[var(--tx2)] cursor-pointer">
            <input
              type="checkbox"
              checked={deleteVolumeOnTeardown}
              onChange={(e) => setDeleteVolumeOnTeardown(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              Also permanently delete Network Volume{' '}
              <span className="font-mono">{deployment.networkVolumeId}</span> (stops $
              {(deployment.estimatedMonthlyStorageCents / 100).toFixed(2)}/mo storage billing).
            </span>
          </label>
        ) : null}
      </ConfirmDialog>
    </Panel>
  );
}
