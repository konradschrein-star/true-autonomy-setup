import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import {
  bootstrapDatabase,
  createPostgresDb,
  generateMasterKekHex,
  hashPassword,
  tenantMemberships,
  tenants,
  users,
} from '@true-autonomy/core';
import { createServerRuntime } from './app.js';
import { InMemoryScheduler, PgBossScheduler } from './jobs/scheduler.js';

function loadRootEnvIfPresent(): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), '.env'),
    resolve(here, '../../../.env'),
    resolve(here, '../../../../.env'),
  ];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    const raw = readFileSync(file, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
    break;
  }
}

function env(name: string, fallback = ''): string {
  return process.env[name]?.trim() || fallback;
}

const DEV_SESSION_SECRET = 'dev-only-change-me-in-production-32chars';

async function main() {
  loadRootEnvIfPresent();

  const isProd = env('NODE_ENV') === 'production';
  const port = Number(env('PORT', '7940'));
  const host = env('HOST', '127.0.0.1');
  const databaseUrl = env('DATABASE_URL');
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to start @true-autonomy/server.');
  }

  const rawKek = env('MASTER_KEK_HEX');
  if (isProd) {
    if (!/^[0-9a-fA-F]{64}$/.test(rawKek) || /^0{64}$/.test(rawKek)) {
      throw new Error(
        'MASTER_KEK_HEX must be set to a non-zero 64-character hex string in production.',
      );
    }
  } else if (rawKek && !/^[0-9a-fA-F]{64}$/.test(rawKek)) {
    throw new Error('MASTER_KEK_HEX must be a valid 64-character hex string.');
  }
  const masterKekHex = rawKek || generateMasterKekHex();
  if (!rawKek) {
    console.warn('[true-autonomy] WARNING: MASTER_KEK_HEX not set; using ephemeral dev key.');
  }

  const rawSessionSecret = env('SESSION_SECRET');
  if (isProd) {
    if (
      !rawSessionSecret ||
      rawSessionSecret.length < 32 ||
      rawSessionSecret === DEV_SESSION_SECRET ||
      rawSessionSecret.startsWith('replace-with-')
    ) {
      throw new Error(
        'SESSION_SECRET must be set to a random string of at least 32 characters in production.',
      );
    }
  }
  const sessionSecret = rawSessionSecret || DEV_SESSION_SECRET;

  const deploymentMode =
    env('DEPLOYMENT_MODE', 'multi_tenant') === 'self_hosted' ? 'self_hosted' : 'multi_tenant';
  const allowLocalVaultBridge =
    env('ALLOW_LOCAL_VAULT_BRIDGE', deploymentMode === 'self_hosted' ? 'true' : 'false') === 'true';

  const publicBaseUrl = env('PUBLIC_BASE_URL', 'http://localhost:7941');
  const publicApiUrl = env('PUBLIC_API_URL', `http://localhost:${port}`);
  const noVncAssetsDir = env('NOVNC_ASSETS_DIR', '/usr/share/novnc');
  const allowedOrigins = env('NOVNC_ALLOWED_ORIGINS')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const enableJobs = env('ENABLE_JOB_WORKERS', 'true') !== 'false';

  const { db, sqlClient } = createPostgresDb(databaseUrl);
  await bootstrapDatabase(sqlClient);

  const scheduler = enableJobs ? new PgBossScheduler(databaseUrl) : new InMemoryScheduler();

  const runtime = createServerRuntime({
    db,
    masterKekHex,
    sessionSecret,
    publicBaseUrl,
    publicApiUrl,
    allowedOrigins,
    noVncAssetsDir,
    scheduler,
    deploymentMode,
    allowLocalVaultBridge,
  });

  // Multi-replica SSE pub/sub bridge over PostgreSQL LISTEN/NOTIFY (zero extra infra)
  const instanceId = `${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  let pgListenHandle: { unlisten: () => Promise<void> } | null = null;
  try {
    pgListenHandle = await sqlClient.listen('ta_tenant_events', (rawPayload) => {
      try {
        const msg = JSON.parse(rawPayload) as {
          source?: string;
          tenantId?: string;
          event?: Record<string, unknown>;
        };
        if (msg.source === instanceId || !msg.tenantId || !msg.event) return;
        runtime.coordinator.receiveExternalTenantEvent(msg.tenantId, msg.event);
      } catch {
        // Ignore malformed notify payloads
      }
    });
    runtime.coordinator.attachExternalEventPublisher((tenantId, event) => {
      const encoded = JSON.stringify({ source: instanceId, tenantId, event });
      if (encoded.length <= 7500) {
        void sqlClient.notify('ta_tenant_events', encoded).catch(() => undefined);
      }
    });
  } catch (err) {
    console.warn(
      '[true-autonomy] PostgreSQL LISTEN/NOTIFY unavailable; using single-instance SSE:',
      err instanceof Error ? err.message : String(err),
    );
  }

  await scheduler.start({
    onExpire: async ({ tenantId, escalationId }) => {
      const res = await runtime.engine.expireEscalation(tenantId, escalationId);
      if (res.revokedSessionIds.length > 0) {
        runtime.noVncProxy.revokeSessions(res.revokedSessionIds, 'ttl_expired');
      }
      if (res.expired) {
        runtime.coordinator.notifyStateChanged(escalationId);
      }
    },
    onSpecialistSlaBreach: async ({ tenantId, escalationId }) => {
      await runtime.coordinator.handleSpecialistSlaBreach(tenantId, escalationId);
    },
    onDeliverWebhook: async (job) => {
      await runtime.coordinator.deliverWebhookJob(job);
    },
  });

  // Optional self-hosted convenience bootstrap when DB has zero tenants
  if (deploymentMode === 'self_hosted') {
    const existing = await db.select().from(tenants).limit(1);
    const adminEmail = env('BOOTSTRAP_OWNER_EMAIL');
    const adminPassword = env('BOOTSTRAP_OWNER_PASSWORD');
    if (existing.length === 0 && adminEmail && adminPassword) {
      const tenant = await runtime.engine.createTenant({
        slug: 'primary',
        name: env('BOOTSTRAP_WORKSPACE_NAME', 'Primary Operations'),
        ownerDisplayName: env('BOOTSTRAP_OWNER_NAME', 'Owner'),
        planTier: 'self_hosted',
      });
      const [user] = await db
        .insert(users)
        .values({
          email: adminEmail.toLowerCase(),
          displayName: env('BOOTSTRAP_OWNER_NAME', 'Owner'),
          passwordHash: hashPassword(adminPassword),
        })
        .returning();
      await db.insert(tenantMemberships).values({
        tenantId: tenant.id,
        userId: user!.id,
        role: 'owner',
      });
      console.log(`[true-autonomy] Bootstrapped self_hosted tenant "${tenant.slug}" for ${adminEmail}`);
    }
  }

  const httpServer = serve(
    {
      fetch: runtime.app.fetch,
      hostname: host,
      port,
    },
    (info) => {
      console.log(`[true-autonomy] Control plane listening on http://${info.address}:${info.port} (mode=${deploymentMode})`);
    },
  );

  // Attach managed noVNC WebSocket-to-RFB proxy onto the exact same HTTP server
  httpServer.on('upgrade', (req, socket, head) => {
    const handled = runtime.noVncProxy.handleUpgrade(req, socket, head);
    if (!handled) {
      socket.destroy();
    }
  });

  const shutdown = async () => {
    console.log('[true-autonomy] Shutting down...');
    if (pgListenHandle) {
      await pgListenHandle.unlisten().catch(() => undefined);
    }
    await scheduler.stop();
    httpServer.close();
    await sqlClient.end();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[true-autonomy] Fatal startup error:', err);
  process.exit(1);
});
