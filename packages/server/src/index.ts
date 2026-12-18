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

function env(name: string, fallback = ''): string {
  return process.env[name]?.trim() || fallback;
}

async function main() {
  const port = Number(env('PORT', '7940'));
  const host = env('HOST', '127.0.0.1');
  const databaseUrl = env('DATABASE_URL');
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to start @true-autonomy/server.');
  }

  const masterKekHex = env('MASTER_KEK_HEX') || generateMasterKekHex();
  const sessionSecret = env('SESSION_SECRET', 'dev-only-change-me-in-production-32chars');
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
  });

  await scheduler.start({
    onExpire: async ({ tenantId, escalationId }) => {
      const res = await runtime.engine.expireEscalation(tenantId, escalationId);
      if (res.revokedSessionIds.length > 0) {
        runtime.noVncProxy.revokeSessions(res.revokedSessionIds, 'ttl_expired');
      }
    },
    onSpecialistSlaBreach: async ({ tenantId, escalationId }) => {
      await runtime.coordinator.handleSpecialistSlaBreach(tenantId, escalationId);
    },
    onDeliverWebhook: async (job) => {
      const result = await runtime.coordinator['deps'].channels.sendSignedWebhook(
        job.url,
        job.secret,
        job.payload,
      );
      if (!result.ok) {
        throw new Error(`Webhook delivery failed: ${result.error ?? result.status}`);
      }
    },
  });

  // Optional self-hosted convenience bootstrap when DB has zero tenants
  if (env('DEPLOYMENT_MODE', 'multi_tenant') === 'self_hosted') {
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
      console.log(`[true-autonomy] Control plane listening on http://${info.address}:${info.port}`);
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
