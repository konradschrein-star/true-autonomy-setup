import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateToken, getRunPodQwenProfile, type RunPodProfileId } from '@true-autonomy/core';
import { createLiveRunPodAdapter } from '../src/adapters/runpod.js';

function resolveRunPodKey(): string {
  if (process.env.RUNPOD_API_KEY?.trim()) return process.env.RUNPOD_API_KEY.trim();
  try {
    const tomlPath = path.join(os.homedir(), '.runpod', 'config.toml');
    const raw = fs.readFileSync(tomlPath, 'utf8');
    const match = raw.match(/apikey\s*=\s*"([^"]+)"/i) || raw.match(/api_key\s*=\s*"([^"]+)"/i);
    if (match?.[1]) return match[1].trim();
  } catch {
    // ignore
  }
  throw new Error(
    'No RunPod API key found. Export RUNPOD_API_KEY or configure ~/.runpod/config.toml.',
  );
}

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? 'costs';
  const apiKey = resolveRunPodKey();
  const rp = createLiveRunPodAdapter();

  if (cmd === 'costs' || cmd === 'catalog') {
    const cat = await rp.getCatalog(apiKey);
    console.log(
      `\nRunPod Balance: $${cat.balance.balanceAmount.toFixed(2)} (${cat.balance.billingMode})`,
    );
    console.log(
      `Existing Resources: ${cat.existingEndpoints.length} serverless endpoints, ${cat.existingPods.length} pods, ${cat.existingVolumes.length} network volumes\n`,
    );
    for (const q of cat.profiles) {
      console.log(`=== ${q.profile.id}: ${q.profile.title} ===`);
      console.log(`  Model:    ${q.profile.modelName} (${q.profile.dockerImage})`);
      console.log(`  GPU:      ${q.matchedGpuName} | Stock: ${q.liveAvailability}`);
      console.log(
        `  Compute:  $${q.liveHourlyUsd.toFixed(2)}/hr ($${q.cost.perSecondComputeUsd.toFixed(6)}/sec)`,
      );
      console.log(
        `  Storage:  ${q.cost.volumeSizeGb} GB Network Volume = $${q.cost.storageMonthlyUsd.toFixed(2)}/mo`,
      );
      if (q.profile.mode === 'serverless') {
        console.log(
          `  Monthly:  100 tasks=$${q.cost.serverlessLight100ReqMonthlyUsd} | 500 tasks=$${q.cost.serverlessMedium500ReqMonthlyUsd} | 2,000 tasks=$${q.cost.serverlessHeavy2000ReqMonthlyUsd} (~${q.cost.estimatedCentsPerTask}c/task)`,
        );
      } else {
        console.log(
          `  Monthly:  2h/day=$${q.cost.podTwoHoursDayMonthlyUsd} | 8h/day=$${q.cost.podEightHoursDayMonthlyUsd} | 24/7=$${q.cost.podAlwaysOnMonthlyUsd}`,
        );
      }
      console.log(
        `  vs Human VA ($10/hr, 3m/task = $250/mo @ 500 tasks): saves ~$${q.cost.estimatedMonthlySavingsAt500TasksUsd}/mo\n`,
      );
    }
    return;
  }

  if (cmd === 'provision') {
    const profileId = (getFlag(args, '--profile') ?? 'qwen4_serverless_fp8') as RunPodProfileId;
    const profile = getRunPodQwenProfile(profileId);
    const dc = getFlag(args, '--dc') ?? 'EU-RO-1';
    const existingVol = getFlag(args, '--volume-id');
    const name = getFlag(args, '--name') ?? `ta-qwen4-${Date.now().toString(36)}`;
    const skipVol = args.includes('--no-volume');

    let volumeId = existingVol;
    if (!volumeId && !skipVol) {
      console.log(`Creating ${profile.recommendedVolumeGb} GB Network Volume in ${dc}...`);
      const vol = await rp.createNetworkVolume(apiKey, {
        name: `${name}-vol`,
        sizeGb: profile.recommendedVolumeGb,
        dataCenterId: dc,
        type: 'STANDARD',
      });
      volumeId = vol.id;
      console.log(`Created Network Volume: ${vol.id} (${vol.size} GB in ${vol.dataCenter})`);
    }

    if (profile.mode === 'serverless') {
      const created = await rp.createQwenServerlessEndpoint(apiKey, {
        name,
        profileId,
        volumeId,
        dataCenterId: volumeId ? dc : undefined,
        minWorkers: 0,
        maxWorkers: 1,
        idleTimeoutSeconds: profile.idleTimeoutSeconds,
      });
      console.log('\nProvisioned RunPod Qwen4 Serverless Endpoint (Scale-to-Zero):');
      console.log(`  Endpoint ID:   ${created.endpoint.id}`);
      console.log(`  OpenAI URL:    ${created.openAiBaseUrl}`);
      console.log(`  Model Name:    ${profile.modelName}`);
      console.log(`  Auth Header:   Authorization: Bearer $RUNPOD_API_KEY`);
      console.log(`  Network Vol:   ${volumeId ?? 'none'}`);
    } else {
      const vllmKey = `ta_vllm_${generateToken(24)}`;
      const created = await rp.createQwenPod(apiKey, {
        name,
        profileId,
        volumeId,
        dataCenterId: volumeId ? dc : undefined,
        autoStopHours: 4,
        vllmApiKey: vllmKey,
      });
      console.log('\nProvisioned RunPod Qwen4 Dedicated GPU Pod (4h auto-stop guard):');
      console.log(`  Pod ID:        ${created.pod.id}`);
      console.log(`  OpenAI URL:    ${created.openAiBaseUrl}`);
      console.log(`  Model Name:    ${profile.modelName}`);
      console.log(`  VLLM API Key:  ${vllmKey}`);
      console.log(`  Network Vol:   ${volumeId ?? 'pod-persistent'}`);
    }
    return;
  }

  if (cmd === 'teardown') {
    const mode = getFlag(args, '--mode') ?? 'serverless';
    const id = getFlag(args, '--id');
    const volId = getFlag(args, '--volume-id');
    if (id) {
      if (mode === 'pod') await rp.deletePod(apiKey, id);
      else await rp.deleteEndpoint(apiKey, id);
      console.log(`Deleted RunPod ${mode} resource: ${id}`);
    }
    if (volId) {
      await rp.deleteNetworkVolume(apiKey, volId);
      console.log(`Deleted RunPod Network Volume: ${volId}`);
    }
    return;
  }

  console.log(
    'Usage:\n  pnpm runpod:qwen4 costs\n  pnpm runpod:qwen4 provision --profile qwen4_serverless_fp8|qwen4_serverless_int4|qwen4_pod_fp8|qwen4_pod_int4 [--dc EU-RO-1] [--volume-id <id>]\n  pnpm runpod:qwen4 teardown --mode serverless|pod --id <id> [--volume-id <id>]',
  );
}

main().catch((err) => {
  console.error('[runpod:qwen4] ERROR:', err instanceof Error ? err.message : err);
  process.exit(1);
});
