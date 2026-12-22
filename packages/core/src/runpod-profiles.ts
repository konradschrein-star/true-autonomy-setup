import { z } from 'zod';

export const RunPodDeploymentModeSchema = z.enum(['serverless', 'pod']);
export type RunPodDeploymentMode = z.infer<typeof RunPodDeploymentModeSchema>;

export const RunPodProfileIdSchema = z.enum([
  'qwen4_serverless_fp8',
  'qwen4_serverless_int4',
  'qwen4_pod_fp8',
  'qwen4_pod_int4',
]);
export type RunPodProfileId = z.infer<typeof RunPodProfileIdSchema>;

export interface RunPodQwenProfile {
  id: RunPodProfileId;
  mode: RunPodDeploymentMode;
  title: string;
  badge: string;
  recommended: boolean;
  tagline: string;
  modelName: string;
  dockerImage: string;
  vllmArgs: string[];
  gpuPools: string[];
  podGpuIds: string[];
  minVramGb: number;
  minHostRamGb: number;
  recommendedVolumeGb: number;
  containerDiskGb: number;
  defaultHourlyUsd: number;
  storageUsdPerGbMonth: number;
  idleTimeoutSeconds: number;
  defaultAutoStopHours: number;
  notes: string;
}

export const RUNPOD_STORAGE_STANDARD_USD_PER_GB_MONTH = 0.07;
export const RUNPOD_STORAGE_HPS_USD_PER_GB_MONTH = 0.14;

export const RUNPOD_QWEN4_PROFILES: readonly RunPodQwenProfile[] = [
  {
    id: 'qwen4_serverless_fp8',
    mode: 'serverless',
    title: 'Qwen4-35B-A3B FP8 (Serverless Scale-to-Zero)',
    badge: 'Recommended',
    recommended: true,
    tagline: '$0/hr while idle. Wakes on demand for simple triage & pre-VA screening.',
    modelName: 'Qwen/Qwen4-35B-A3B-FP8',
    dockerImage: 'vllm/vllm-openai:qwen4',
    vllmArgs: [
      '--model',
      'Qwen/Qwen4-35B-A3B-FP8',
      '--host',
      '0.0.0.0',
      '--port',
      '8000',
      '--trust-remote-code',
      '--enable-prefix-caching',
      '--max-model-len',
      '32768',
      '--disable-flashinfer-autotune',
      '--enable-auto-tool-choice',
      '--tool-call-parser',
      'qwen4',
      '--reasoning-parser',
      'qwen4',
    ],
    gpuPools: ['ADA_48_PRO', 'BLACKWELL_96'],
    podGpuIds: ['NVIDIA L40S', 'NVIDIA RTX PRO 6000 Blackwell Server Edition'],
    minVramGb: 48,
    minHostRamGb: 48,
    recommendedVolumeGb: 80,
    containerDiskGb: 30,
    defaultHourlyUsd: 1.89, // Live RunPod ADA_48_PRO serverless rate
    storageUsdPerGbMonth: RUNPOD_STORAGE_STANDARD_USD_PER_GB_MONTH,
    idleTimeoutSeconds: 60,
    defaultAutoStopHours: 0,
    notes:
      'Official Apache 2.0 FP8 MoE checkpoint (35B total / 3.8B active params, natively multimodal). 20.5 GB N-gram table offloads to host RAM; GPU weights fit in ~40 GB VRAM on L40S / RTX 6000 Ada / PRO 6000.',
  },
  {
    id: 'qwen4_serverless_int4',
    mode: 'serverless',
    title: 'Qwen4-35B-A3B AWQ-INT4 (Lowest Active Cost Serverless)',
    badge: 'Budget Serverless',
    recommended: false,
    tagline: '4-bit quantized weights (~22 GB) on high-availability A40 48GB / RTX 4090 pools.',
    modelName: 'Brian6145/Qwen4-35B-A3B-AWQ-INT4',
    dockerImage: 'vllm/vllm-openai:qwen4',
    vllmArgs: [
      '--model',
      'Brian6145/Qwen4-35B-A3B-AWQ-INT4',
      '--host',
      '0.0.0.0',
      '--port',
      '8000',
      '--trust-remote-code',
      '--enable-prefix-caching',
      '--max-model-len',
      '32768',
      '--enable-auto-tool-choice',
      '--tool-call-parser',
      'qwen4',
      '--reasoning-parser',
      'qwen4',
    ],
    gpuPools: ['AMPERE_48', 'ADA_24'],
    podGpuIds: ['NVIDIA A40', 'NVIDIA GeForce RTX 4090'],
    minVramGb: 24,
    minHostRamGb: 48,
    recommendedVolumeGb: 50,
    containerDiskGb: 25,
    defaultHourlyUsd: 1.22, // Live RunPod AMPERE_48 (A40) serverless rate
    storageUsdPerGbMonth: RUNPOD_STORAGE_STANDARD_USD_PER_GB_MONTH,
    idleTimeoutSeconds: 60,
    defaultAutoStopHours: 0,
    notes:
      'Lowest serverless active rate ($1.22/hr active on A40 48GB HIGH-availability pool, $0/hr idle) with 50 GB Network Volume ($3.50/mo).',
  },
  {
    id: 'qwen4_pod_fp8',
    mode: 'pod',
    title: 'Qwen4-35B-A3B FP8 (Dedicated On-Demand Pod)',
    badge: 'Zero Cold Start',
    recommended: false,
    tagline: 'Instant sub-second responses during heavy work sessions; stop when done.',
    modelName: 'Qwen/Qwen4-35B-A3B-FP8',
    dockerImage: 'vllm/vllm-openai:qwen4',
    vllmArgs: [
      '--model',
      'Qwen/Qwen4-35B-A3B-FP8',
      '--host',
      '0.0.0.0',
      '--port',
      '8000',
      '--trust-remote-code',
      '--enable-prefix-caching',
      '--max-model-len',
      '32768',
      '--disable-flashinfer-autotune',
      '--enable-auto-tool-choice',
      '--tool-call-parser',
      'qwen4',
      '--reasoning-parser',
      'qwen4',
    ],
    gpuPools: ['ADA_48_PRO', 'BLACKWELL_96'],
    podGpuIds: [
      'NVIDIA L40S',
      'NVIDIA RTX 6000 Ada Generation',
      'NVIDIA RTX PRO 6000 Blackwell Server Edition',
    ],
    minVramGb: 48,
    minHostRamGb: 48,
    recommendedVolumeGb: 80,
    containerDiskGb: 30,
    defaultHourlyUsd: 1.09, // Live RunPod Secure Cloud L40S pod rate
    storageUsdPerGbMonth: RUNPOD_STORAGE_STANDARD_USD_PER_GB_MONTH,
    idleTimeoutSeconds: 0,
    defaultAutoStopHours: 4,
    notes:
      'Protected by an auto-generated VLLM_API_KEY and automatic stopAt cost guard (default 4h). Start before heavy agent runs, stop when idle ($0/hr GPU, $5.60/mo volume only).',
  },
  {
    id: 'qwen4_pod_int4',
    mode: 'pod',
    title: 'Qwen4-35B-A3B AWQ-INT4 (Budget Dedicated Pod)',
    badge: 'Cheapest Pod',
    recommended: false,
    tagline: 'Lowest hourly dedicated GPU rate ($0.59/hr Secure A40) for continuous batches.',
    modelName: 'Brian6145/Qwen4-35B-A3B-AWQ-INT4',
    dockerImage: 'vllm/vllm-openai:qwen4',
    vllmArgs: [
      '--model',
      'Brian6145/Qwen4-35B-A3B-AWQ-INT4',
      '--host',
      '0.0.0.0',
      '--port',
      '8000',
      '--trust-remote-code',
      '--enable-prefix-caching',
      '--max-model-len',
      '32768',
      '--enable-auto-tool-choice',
      '--tool-call-parser',
      'qwen4',
      '--reasoning-parser',
      'qwen4',
    ],
    gpuPools: ['AMPERE_48', 'ADA_24'],
    podGpuIds: ['NVIDIA A40', 'NVIDIA GeForce RTX 4090'],
    minVramGb: 24,
    minHostRamGb: 48,
    recommendedVolumeGb: 50,
    containerDiskGb: 25,
    defaultHourlyUsd: 0.59, // Live RunPod Secure Cloud A40 pod rate
    storageUsdPerGbMonth: RUNPOD_STORAGE_STANDARD_USD_PER_GB_MONTH,
    idleTimeoutSeconds: 0,
    defaultAutoStopHours: 4,
    notes:
      'Best dedicated GPU price when running continuous overnight agent sprints on Secure Cloud A40 48GB ($0.59/hr + $3.50/mo Network Volume).',
  },
] as const;

export function getRunPodQwenProfile(id: RunPodProfileId): RunPodQwenProfile {
  return RUNPOD_QWEN4_PROFILES.find((p) => p.id === id) ?? RUNPOD_QWEN4_PROFILES[0]!;
}

export interface RunPodCostBreakdown {
  profileId: RunPodProfileId;
  mode: RunPodDeploymentMode;
  hourlyComputeUsd: number;
  perSecondComputeUsd: number;
  volumeSizeGb: number;
  storageMonthlyUsd: number;
  /** Serverless scenarios (includes fixed storage + active billed seconds incl. cold/idle amortization) */
  serverlessLight100ReqMonthlyUsd: number;
  serverlessMedium500ReqMonthlyUsd: number;
  serverlessHeavy2000ReqMonthlyUsd: number;
  estimatedCentsPerTask: number;
  /** Dedicated Pod scenarios (includes fixed storage + compute hours) */
  podTwoHoursDayMonthlyUsd: number;
  podEightHoursDayMonthlyUsd: number;
  podAlwaysOnMonthlyUsd: number;
  /** Human VA benchmark ($10/hr VA taking 3 min per simple escalation = $0.50/task) */
  humanVa500TasksMonthlyUsd: number;
  estimatedMonthlySavingsAt500TasksUsd: number;
}

export function estimateRunPodMonthlyCost(params: {
  profileId: RunPodProfileId;
  hourlyComputeUsd?: number;
  volumeSizeGb?: number;
  storageUsdPerGbMonth?: number;
}): RunPodCostBreakdown {
  const profile = getRunPodQwenProfile(params.profileId);
  const hourly = Math.max(0, params.hourlyComputeUsd ?? profile.defaultHourlyUsd);
  const perSecond = hourly / 3600;
  const volGb = Math.max(10, params.volumeSizeGb ?? profile.recommendedVolumeGb);
  const storageRate = params.storageUsdPerGbMonth ?? profile.storageUsdPerGbMonth;
  const storageMonthlyUsd = Number((volGb * storageRate).toFixed(2));

  // Serverless billed seconds per escalation (amortizes 60s idle window + occasional ~35s warm/cold boot):
  // Light sporadic bursts: ~35s/req; Medium bursts: ~15s/req; Heavy steady bursts: ~10s/req
  const sls100 = Number((storageMonthlyUsd + 100 * 35 * perSecond).toFixed(2));
  const sls500 = Number((storageMonthlyUsd + 500 * 15 * perSecond).toFixed(2));
  const sls2000 = Number((storageMonthlyUsd + 2000 * 10 * perSecond).toFixed(2));
  const estimatedCentsPerTask = Number(((15 * perSecond) * 100).toFixed(2));

  const pod2h = Number((storageMonthlyUsd + hourly * 2 * 30).toFixed(2));
  const pod8h = Number((storageMonthlyUsd + hourly * 8 * 22).toFixed(2));
  const pod24x7 = Number((storageMonthlyUsd + hourly * 730).toFixed(2));

  // Human VA baseline: $10/hr * 3 min = $0.50 per simple escalation => $250/mo for 500 simple tasks
  const humanVa500 = 250;
  const baselineMonthly = profile.mode === 'serverless' ? sls500 : pod2h;
  const savings = Number(Math.max(0, humanVa500 - baselineMonthly).toFixed(2));

  return {
    profileId: profile.id,
    mode: profile.mode,
    hourlyComputeUsd: Number(hourly.toFixed(4)),
    perSecondComputeUsd: Number(perSecond.toFixed(6)),
    volumeSizeGb: volGb,
    storageMonthlyUsd,
    serverlessLight100ReqMonthlyUsd: sls100,
    serverlessMedium500ReqMonthlyUsd: sls500,
    serverlessHeavy2000ReqMonthlyUsd: sls2000,
    estimatedCentsPerTask,
    podTwoHoursDayMonthlyUsd: pod2h,
    podEightHoursDayMonthlyUsd: pod8h,
    podAlwaysOnMonthlyUsd: pod24x7,
    humanVa500TasksMonthlyUsd: humanVa500,
    estimatedMonthlySavingsAt500TasksUsd: savings,
  };
}
