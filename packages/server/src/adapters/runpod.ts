import {
  estimateRunPodMonthlyCost,
  getRunPodQwenProfile,
  RUNPOD_QWEN4_PROFILES,
  type RunPodCostBreakdown,
  type RunPodProfileId,
  type RunPodQwenProfile,
} from '@true-autonomy/core';

const RUNPOD_V2_BASE = 'https://api.runpod.io/v2';

export interface RunPodBalance {
  balanceAmount: number;
  billingMode: string;
}

export interface RunPodCatalogGpu {
  id: string;
  name: string;
  memory: number;
  pool: string | null;
  availability: string;
  price: {
    community?: number | null;
    secure?: number | null;
    serverless?: number | null;
  };
}

export interface RunPodCatalogDatacenter {
  id: string;
  name: string;
  storage: string[];
  gpuAvailability: { gpuId: string; availability: string }[];
}

export interface RunPodNetworkVolume {
  id: string;
  name: string;
  size: number;
  dataCenter: string;
  type: string;
}

export interface RunPodServerlessEndpoint {
  id: string;
  name: string;
  type?: string;
  image?: string;
  workers: { min: number; max: number; idleTimeout?: number };
  dataCenterIds?: string[];
  requestUrls?: { base?: string; health?: string };
  gpu?: { pools?: string[]; count?: number } | null;
  mounts?: { network?: { volumeId: string }[] };
}

export interface RunPodPod {
  id: string;
  name: string;
  status: string;
  actions: string[];
  cost: number;
  dataCenterId: string | null;
  stopAt: string | null;
  gpu?: { id?: string; count?: number };
  mounts?: { network?: { volumeId: string; path: string }[] };
}

export interface RunPodProfileQuote {
  profile: RunPodQwenProfile;
  liveHourlyUsd: number;
  liveAvailability: string;
  matchedGpuName: string;
  cost: RunPodCostBreakdown;
}

export interface RunPodCatalogSnapshot {
  balance: RunPodBalance;
  profiles: RunPodProfileQuote[];
  storageDatacenters: { id: string; storage: string[] }[];
  existingVolumes: RunPodNetworkVolume[];
  existingEndpoints: { id: string; name: string; type?: string; minWorkers: number; maxWorkers: number }[];
  existingPods: { id: string; name: string; status: string; cost: number; dataCenterId: string | null }[];
}

export interface RunPodAdapter {
  getBalance(apiKey: string): Promise<RunPodBalance>;
  getCatalog(apiKey: string): Promise<RunPodCatalogSnapshot>;
  createNetworkVolume(
    apiKey: string,
    params: { name: string; sizeGb: number; dataCenterId: string; type?: 'STANDARD' | 'HIGH_PERFORMANCE' },
  ): Promise<RunPodNetworkVolume>;
  deleteNetworkVolume(apiKey: string, volumeId: string): Promise<void>;
  createQwenServerlessEndpoint(
    apiKey: string,
    params: {
      name: string;
      profileId: RunPodProfileId;
      modelNameOverride?: string;
      volumeId?: string;
      dataCenterId?: string;
      minWorkers?: number;
      maxWorkers?: number;
      idleTimeoutSeconds?: number;
      hfToken?: string;
    },
  ): Promise<{ endpoint: RunPodServerlessEndpoint; openAiBaseUrl: string; gpuTarget: string }>;
  getEndpoint(apiKey: string, endpointId: string): Promise<{
    endpoint: RunPodServerlessEndpoint;
    health?: { workers?: { idle?: number; ready?: number; running?: number; initializing?: number } };
  }>;
  updateEndpointWorkers(
    apiKey: string,
    endpointId: string,
    workers: { min?: number; max?: number; idleTimeout?: number },
  ): Promise<RunPodServerlessEndpoint>;
  deleteEndpoint(apiKey: string, endpointId: string): Promise<void>;
  createQwenPod(
    apiKey: string,
    params: {
      name: string;
      profileId: RunPodProfileId;
      modelNameOverride?: string;
      gpuId?: string;
      cloud?: 'SECURE' | 'COMMUNITY';
      volumeId?: string;
      volumeSizeGb?: number;
      dataCenterId?: string;
      autoStopHours?: number;
      vllmApiKey: string;
      hfToken?: string;
    },
  ): Promise<{ pod: RunPodPod; openAiBaseUrl: string; gpuTarget: string }>;
  getPod(apiKey: string, podId: string): Promise<RunPodPod>;
  podAction(
    apiKey: string,
    podId: string,
    action: 'start' | 'stop' | 'restart',
    stopAtIso?: string,
  ): Promise<RunPodPod>;
  deletePod(apiKey: string, podId: string): Promise<void>;
}

export class RunPodApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'RunPodApiError';
  }
}

function buildVllmCmd(profile: RunPodQwenProfile, modelNameOverride?: string, vllmApiKey?: string): string[] {
  const args = [...profile.vllmArgs];
  if (modelNameOverride?.trim()) {
    const idx = args.indexOf('--model');
    if (idx !== -1 && idx + 1 < args.length) {
      args[idx + 1] = modelNameOverride.trim();
    }
  }
  if (vllmApiKey) {
    args.push('--api-key', vllmApiKey);
  }
  return args;
}

export function createLiveRunPodAdapter(fetchImpl: typeof fetch = fetch): RunPodAdapter {
  async function v2Fetch<T>(
    apiKey: string,
    path: string,
    init: RequestInit = {},
    timeoutMs = 25_000,
  ): Promise<T> {
    const res = await fetchImpl(`${RUNPOD_V2_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiKey.trim()}`,
        'Content-Type': 'application/json',
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text };
    }

    if (!res.ok) {
      const obj = parsed as { error?: string; message?: string; detail?: string } | null;
      const msg =
        obj?.error || obj?.message || obj?.detail || `RunPod API returned HTTP ${res.status}`;
      throw new RunPodApiError(msg, res.status);
    }

    return parsed as T;
  }

  return {
    async getBalance(apiKey) {
      const res = await v2Fetch<{ balanceAmount?: number; billingMode?: string }>(
        apiKey,
        '/billing/balance',
      );
      return {
        balanceAmount: Number(res.balanceAmount ?? 0),
        billingMode: res.billingMode ?? 'PREPAID',
      };
    },

    async getCatalog(apiKey) {
      const [balance, podGpusRes, slsGpusRes, dcsRes, volumesRes, slsRes, podsRes] =
        await Promise.all([
          this.getBalance(apiKey),
          v2Fetch<{ gpus?: RunPodCatalogGpu[] }>(
            apiKey,
            '/catalog/gpus?include=AVAILABILITY&product=POD',
          ).catch(() => ({ gpus: [] })),
          v2Fetch<{ gpus?: RunPodCatalogGpu[] }>(
            apiKey,
            '/catalog/gpus?include=AVAILABILITY&product=SERVERLESS',
          ).catch(() => ({ gpus: [] })),
          v2Fetch<{ datacenters?: RunPodCatalogDatacenter[]; dataCenters?: RunPodCatalogDatacenter[] }>(
            apiKey,
            '/catalog/datacenters?include=GPU_AVAILABILITY',
          ).catch((): { datacenters?: RunPodCatalogDatacenter[]; dataCenters?: RunPodCatalogDatacenter[] } => ({
            datacenters: [],
          })),
          v2Fetch<{ networkVolumes?: RunPodNetworkVolume[]; volumes?: RunPodNetworkVolume[] }>(
            apiKey,
            '/network-volumes',
          ).catch((): { networkVolumes?: RunPodNetworkVolume[]; volumes?: RunPodNetworkVolume[] } => ({
            networkVolumes: [],
          })),
          v2Fetch<{ endpoints?: RunPodServerlessEndpoint[]; serverless?: RunPodServerlessEndpoint[] }>(
            apiKey,
            '/serverless',
          ).catch((): { endpoints?: RunPodServerlessEndpoint[]; serverless?: RunPodServerlessEndpoint[] } => ({
            endpoints: [],
          })),
          v2Fetch<{ pods?: RunPodPod[] }>(apiKey, '/pods').catch(() => ({ pods: [] })),
        ]);

      const podGpus = podGpusRes.gpus ?? [];
      const slsGpus = slsGpusRes.gpus ?? [];
      const dcs = dcsRes.datacenters ?? dcsRes.dataCenters ?? [];

      const rankAvail = (a: string): number => {
        const up = (a || '').toUpperCase();
        if (up === 'HIGH') return 3;
        if (up === 'MEDIUM') return 2;
        if (up === 'LOW') return 1;
        return 0;
      };

      const profiles: RunPodProfileQuote[] = RUNPOD_QWEN4_PROFILES.map((profile) => {
        if (profile.mode === 'serverless') {
          const candidates = slsGpus.filter(
            (g) => g.pool && profile.gpuPools.includes(g.pool) && typeof g.price?.serverless === 'number',
          );
          const primaryPool = profile.gpuPools[0];
          const primaryMatches = candidates.filter((g) => g.pool === primaryPool);
          const bestList = (primaryMatches.length > 0 ? primaryMatches : candidates).sort(
            (a, b) => rankAvail(b.availability) - rankAvail(a.availability),
          );
          const chosen = bestList[0];
          const liveHourly = chosen?.price?.serverless ?? profile.defaultHourlyUsd;
          const liveAvailability = chosen?.availability ?? 'UNKNOWN';
          return {
            profile,
            liveHourlyUsd: liveHourly,
            liveAvailability,
            matchedGpuName: chosen ? `${chosen.name} (${chosen.pool})` : profile.gpuPools.join(' / '),
            cost: estimateRunPodMonthlyCost({
              profileId: profile.id,
              hourlyComputeUsd: liveHourly,
              volumeSizeGb: profile.recommendedVolumeGb,
            }),
          };
        }

        const candidates = podGpus.filter((g) => profile.podGpuIds.includes(g.id));
        const availableFirst = [...candidates].sort((a, b) => {
          const avDiff = rankAvail(b.availability) - rankAvail(a.availability);
          if (avDiff !== 0) return avDiff;
          return (a.price?.secure ?? 99) - (b.price?.secure ?? 99);
        });
        const chosen = availableFirst[0];
        const liveHourly =
          chosen?.price?.secure && chosen.price.secure > 0
            ? chosen.price.secure
            : profile.defaultHourlyUsd;
        return {
          profile,
          liveHourlyUsd: liveHourly,
          liveAvailability: chosen?.availability ?? 'UNKNOWN',
          matchedGpuName: chosen?.name ?? profile.podGpuIds[0]!,
          cost: estimateRunPodMonthlyCost({
            profileId: profile.id,
            hourlyComputeUsd: liveHourly,
            volumeSizeGb: profile.recommendedVolumeGb,
          }),
        };
      });

      const storageDatacenters = dcs
        .filter((d) => Array.isArray(d.storage) && d.storage.length > 0)
        .map((d) => ({ id: d.id, storage: d.storage }));

      const existingVolumes = volumesRes.networkVolumes ?? volumesRes.volumes ?? [];
      const existingEndpoints = (slsRes.endpoints ?? slsRes.serverless ?? []).map((e) => ({
        id: e.id,
        name: e.name,
        type: e.type,
        minWorkers: e.workers?.min ?? 0,
        maxWorkers: e.workers?.max ?? 0,
      }));
      const existingPods = (podsRes.pods ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        status: p.status,
        cost: p.cost,
        dataCenterId: p.dataCenterId,
      }));

      return {
        balance,
        profiles,
        storageDatacenters,
        existingVolumes,
        existingEndpoints,
        existingPods,
      };
    },

    async createNetworkVolume(apiKey, params) {
      return v2Fetch<RunPodNetworkVolume>(apiKey, '/network-volumes', {
        method: 'POST',
        body: JSON.stringify({
          name: params.name,
          size: params.sizeGb,
          dataCenter: params.dataCenterId,
          ...(params.type ? { type: params.type } : {}),
        }),
      });
    },

    async deleteNetworkVolume(apiKey, volumeId) {
      await v2Fetch(apiKey, `/network-volumes/${encodeURIComponent(volumeId)}`, {
        method: 'DELETE',
      });
    },

    async createQwenServerlessEndpoint(apiKey, params) {
      const profile = getRunPodQwenProfile(params.profileId);
      const cmd = buildVllmCmd(profile, params.modelNameOverride);
      const env: Record<string, string> = {
        PORT: '8000',
        PORT_HEALTH: '8000',
        HEALTH_CHECK_PATH: '/health',
        HF_HOME: '/runpod-volume/huggingface',
        VLLM_USE_RUST_FRONTEND: '1',
      };
      if (params.hfToken?.trim()) {
        env.HF_TOKEN = params.hfToken.trim();
      }

      const body: Record<string, unknown> = {
        name: params.name,
        type: 'LOAD_BALANCER',
        image: profile.dockerImage,
        cmd,
        disk: profile.containerDiskGb,
        ports: ['8000/http'],
        env,
        gpu: {
          pools: [...profile.gpuPools],
          count: 1,
        },
        workers: {
          min: params.minWorkers ?? 0,
          max: params.maxWorkers ?? 1,
          idleTimeout: params.idleTimeoutSeconds ?? profile.idleTimeoutSeconds,
        },
        scaling: {
          type: 'REQUEST_COUNT',
          requestCount: 4,
        },
        flashboot: 'FLASHBOOT',
        timeout: 300_000,
      };

      if (params.volumeId) {
        body.mounts = { network: [{ volumeId: params.volumeId }] };
      }
      if (params.dataCenterId) {
        body.dataCenterIds = [params.dataCenterId];
      }

      const endpoint = await v2Fetch<RunPodServerlessEndpoint>(apiKey, '/serverless', {
        method: 'POST',
        body: JSON.stringify(body),
      });

      const base = (endpoint.requestUrls?.base || `https://${endpoint.id}.api.runpod.ai`).replace(
        /\/$/,
        '',
      );
      return {
        endpoint,
        openAiBaseUrl: `${base}/v1`,
        gpuTarget: profile.gpuPools.join(','),
      };
    },

    async getEndpoint(apiKey, endpointId) {
      const endpoint = await v2Fetch<RunPodServerlessEndpoint>(
        apiKey,
        `/serverless/${encodeURIComponent(endpointId)}`,
      );
      let health:
        | { workers?: { idle?: number; ready?: number; running?: number; initializing?: number } }
        | undefined;
      try {
        const hRes = await fetchImpl(
          `https://api.runpod.ai/v2/${encodeURIComponent(endpointId)}/health`,
          {
            headers: { Authorization: `Bearer ${apiKey.trim()}` },
            signal: AbortSignal.timeout(8000),
          },
        );
        if (hRes.ok) {
          health = (await hRes.json()) as typeof health;
        }
      } catch {
        // Optional live worker health poll
      }
      return { endpoint, health };
    },

    async updateEndpointWorkers(apiKey, endpointId, workers) {
      return v2Fetch<RunPodServerlessEndpoint>(
        apiKey,
        `/serverless/${encodeURIComponent(endpointId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ workers }),
        },
      );
    },

    async deleteEndpoint(apiKey, endpointId) {
      // Scale workers to 0 before deleting per RunPod best practice
      await v2Fetch(apiKey, `/serverless/${encodeURIComponent(endpointId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ workers: { min: 0, max: 0 } }),
      }).catch(() => null);
      await v2Fetch(apiKey, `/serverless/${encodeURIComponent(endpointId)}`, {
        method: 'DELETE',
      });
    },

    async createQwenPod(apiKey, params) {
      const profile = getRunPodQwenProfile(params.profileId);
      const gpuId = params.gpuId?.trim() || profile.podGpuIds[0]!;
      const cmd = buildVllmCmd(profile, params.modelNameOverride, params.vllmApiKey);
      const env: Record<string, string> = {
        HF_HOME: '/runpod-volume/huggingface',
        VLLM_USE_RUST_FRONTEND: '1',
      };
      if (params.hfToken?.trim()) {
        env.HF_TOKEN = params.hfToken.trim();
      }

      const mounts = params.volumeId
        ? { network: [{ volumeId: params.volumeId, path: '/runpod-volume' }] }
        : { persistent: { size: params.volumeSizeGb ?? profile.recommendedVolumeGb, path: '/runpod-volume' } };

      const autoStopHours = params.autoStopHours ?? profile.defaultAutoStopHours;
      const stopAt =
        autoStopHours > 0
          ? new Date(Date.now() + autoStopHours * 60 * 60 * 1000).toISOString()
          : undefined;

      const body: Record<string, unknown> = {
        name: params.name,
        cloud: params.cloud ?? 'SECURE',
        image: profile.dockerImage,
        cmd,
        disk: profile.containerDiskGb,
        ports: ['8000/http'],
        env,
        gpu: {
          id: gpuId,
          count: 1,
          minRamPerGpu: profile.minHostRamGb,
        },
        mounts,
        ...(params.dataCenterId ? { dataCenterIds: [params.dataCenterId] } : {}),
        ...(stopAt ? { stopAt } : {}),
      };

      const pod = await v2Fetch<RunPodPod>(apiKey, '/pods', {
        method: 'POST',
        body: JSON.stringify(body),
      });

      return {
        pod,
        openAiBaseUrl: `https://${pod.id}-8000.proxy.runpod.net/v1`,
        gpuTarget: gpuId,
      };
    },

    async getPod(apiKey, podId) {
      return v2Fetch<RunPodPod>(apiKey, `/pods/${encodeURIComponent(podId)}`);
    },

    async podAction(apiKey, podId, action, stopAtIso) {
      return v2Fetch<RunPodPod>(apiKey, `/pods/${encodeURIComponent(podId)}/action`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          ...(action === 'start' && stopAtIso ? { stopAt: stopAtIso } : {}),
        }),
      });
    },

    async deletePod(apiKey, podId) {
      await v2Fetch(apiKey, `/pods/${encodeURIComponent(podId)}`, {
        method: 'DELETE',
      });
    },
  };
}
