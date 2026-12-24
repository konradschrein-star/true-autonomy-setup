import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { serve } from '@hono/node-server';
import { bootstrapDatabase, createPgliteDb, generateMasterKekHex } from '@true-autonomy/core';
import { chromium } from 'playwright-core';
import { createServerRuntime } from '../src/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..', '..');

const API_PORT = Number(process.env.E2E_API_PORT ?? '7940');
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? '7941');
const API_URL = `http://localhost:${API_PORT}`;
const WEB_URL = `http://localhost:${WEB_PORT}`;
const CAPTURE_SCREENSHOTS = process.argv.includes('--screenshots');
const ASSETS_DIR = path.join(ROOT_DIR, 'docs', 'assets');

function findBrowserExecutable(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_PATH && fs.existsSync(process.env.PLAYWRIGHT_CHROMIUM_PATH)) {
    return process.env.PLAYWRIGHT_CHROMIUM_PATH;
  }
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  return candidates.find((p) => fs.existsSync(p));
}

async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function startNextWebServer(): ChildProcess {
  const nextBin = path.join(ROOT_DIR, 'packages', 'web', 'node_modules', 'next', 'dist', 'bin', 'next');
  const child = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(WEB_PORT)], {
    cwd: path.join(ROOT_DIR, 'packages', 'web'),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_PUBLIC_API_URL: API_URL,
      API_INTERNAL_URL: `http://127.0.0.1:${API_PORT}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr?.on('data', (chunk) => {
    const txt = String(chunk).trim();
    if (txt) console.error(`[e2e-web] ${txt}`);
  });
  return child;
}

async function main() {
  const executablePath = findBrowserExecutable();
  console.log(`[e2e] Using browser executable: ${executablePath ?? 'playwright default'}`);

  // 1. Start isolated PGlite-backed True Autonomy API server
  const pgClient = new PGlite();
  const db = createPgliteDb(pgClient);
  await bootstrapDatabase(pgClient);

  const runtime = createServerRuntime({
    db,
    masterKekHex: generateMasterKekHex(),
    sessionSecret: 'playwright-e2e-session-secret-min-32-chars!!',
    publicBaseUrl: WEB_URL,
    publicApiUrl: API_URL,
    deploymentMode: 'multi_tenant',
    allowPrivateOutbound: true,
    allowLocalVaultBridge: true,
  });

  const apiServer = serve({
    fetch: runtime.app.fetch,
    port: API_PORT,
    hostname: '127.0.0.1',
  });
  await waitForHttp(`${API_URL}/health`);
  console.log(`[e2e] API server ready at ${API_URL}`);

  // 2. Start production Next.js web cockpit
  const webProc = startNextWebServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  try {
    await waitForHttp(`${WEB_URL}/`);
    console.log(`[e2e] Web Cockpit ready at ${WEB_URL}`);

    if (CAPTURE_SCREENSHOTS) {
      fs.mkdirSync(ASSETS_DIR, { recursive: true });
    }

    browser = await chromium.launch({
      headless: true,
      executablePath,
      args: ['--no-sandbox', '--disable-gpu'],
    });

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Ignore expected unauthenticated 401 probe on initial '/' landing screen
        if (text.includes('401') && page.url().replace(/\/$/, '') === WEB_URL) return;
        consoleErrors.push(`[${page.url()}] ${text}`);
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(`[${page.url()}] ${err.message}`);
    });

    // STEP A: Landing Auth Page -> Sign Up (routes to /get-started)
    await page.goto(WEB_URL, { waitUntil: 'networkidle' });
    await page.waitForSelector('h1');
    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: path.join(ASSETS_DIR, 'cockpit-auth.png') });
    }

    await page.getByRole('button', { name: 'Create workspace' }).click();
    await page.getByPlaceholder('operator@company.com').fill('founder@acme-ops.test');
    await page.getByPlaceholder('At least 8 characters').fill('VeryStrongE2EPassword!9');
    await page.getByPlaceholder('Acme Operations').fill('Acme Autonomous Ops');
    await page.getByPlaceholder('Owner').fill('Alex');
    await page.getByPlaceholder('Optional').fill('Alex');
    await page.getByRole('button', { name: /Create isolated workspace/i }).click();

    await page.waitForURL('**/get-started', { timeout: 15_000 });
    await page.waitForSelector('text=Who is in your loop?');
    console.log('[e2e] PASS: Signed up via HttpOnly cookie and landed on /get-started');

    // Verify localStorage has NO auth token (HttpOnly cookie security guarantee!)
    const storedToken = await page.evaluate(() => window.localStorage.getItem('ta_cockpit_token'));
    if (storedToken !== null) {
      throw new Error('Expected ta_cockpit_token in localStorage to be null (HttpOnly cookie mode).');
    }

    // STEP B: Quick Setup Wizard -> Choose autonomy level -> Enable Just Act -> Mint Key -> Run $25 Live Test
    await page.getByRole('button', { name: /Choose autonomy level/i }).click();
    await page.waitForSelector('text=Live preview: what happens under this preset');
    await page.getByText('Full Autonomy: Just Act').click();
    await page.waitForTimeout(300);
    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: path.join(ASSETS_DIR, 'cockpit-wizard-just-act.png') });
    }

    await page.getByRole('button', { name: 'Enable Just Act', exact: true }).click();
    await page.waitForSelector('text=Connect your HQ brain & alerts');
    await page.getByRole('button', { name: /Connect agents & test/i }).click();
    await page.waitForSelector('text=Mint a key & paste into your agent runtime');

    await page.getByRole('button', { name: /Mint key/i }).click();
    await page.waitForSelector('text=ta_live_');
    await page.getByRole('button', { name: /Run \$25 approval test/i }).click();
    await page.waitForSelector('text=Auto-resolved', { timeout: 15_000 });
    console.log('[e2e] PASS: 1-click Just Act wizard verified $25 auto-approval live');

    // STEP B2: Re-visiting /get-started on an already-configured workspace shows "You are ready to go" (not another setup!)
    await page.goto(`${WEB_URL}/get-started`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=You are ready to go');
    const setupHeadingVisible = await page.getByText('Who is in your loop?').isVisible();
    if (setupHeadingVisible) {
      throw new Error('Expected Ready-to-Go screen instead of re-starting Step 1 setup.');
    }
    // Verify whole-software configurability right inside Quick Setup via direct jump
    await page.getByRole('button', { name: /Configure Vault & OTP/i }).click();
    await page.waitForSelector('text=Zero-Knowledge Credential Vault');
    await page.getByRole('tab', { name: /HQ Brain & RunPod/i }).click();
    await page.waitForSelector('text=RunPod Qwen4 GPU Worker (VA Cost-Shield)');
    await page.getByRole('tab', { name: /^Alerts/i }).click();
    await page.waitForSelector('text=Slack (Block Kit buttons or Webhook)');
    await page.getByRole('tab', { name: /VAs & Team/i }).click();
    await page.waitForSelector('text=Generate magic invite link');
    await page.getByRole('button', { name: /Autonomy & rules/i }).click();
    await page.getByRole('button', { name: /Customize guardrails, off-hours, rules & SOPs/i }).click();
    await page.waitForSelector('text=VA Cost-Shield (screen simple tasks with HQ first)');
    console.log('[e2e] PASS: /get-started shows Ready-to-Go when configured and exposes full software configurator on demand');

    // STEP C: Overview Command Center (live analytics + Just Act active)
    await page.goto(`${WEB_URL}/overview`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Workspace readiness');
    await page.waitForSelector('text=Just Act (Full Autonomy)');
    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: path.join(ASSETS_DIR, 'cockpit-overview.png') });
    }
    console.log('[e2e] PASS: /overview analytics and Just Act badge rendered');

    // STEP D: Inbox & Escalation details (switch to All tab because Just Act already auto-resolved it!)
    await page.goto(`${WEB_URL}/inbox`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /^All\b/i }).click();
    await page.waitForSelector('text=Verify setup: approve $25.00 reversible cloud compute step');
    console.log('[e2e] PASS: /inbox shows verified auto-resolved escalation');

    // STEP E: Policies -> Rules & SOPs -> Interactive Policy Gate Dry-Run Sandbox
    await page.goto(`${WEB_URL}/policies?tab=rules`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Policy Gate dry-run sandbox');
    await page.getByPlaceholder('stripe.com', { exact: true }).fill('accounts.google.com');
    await page.getByRole('button', { name: /^Evaluate$/i }).click();
    await page.waitForSelector('text=Starting tier:');
    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: path.join(ASSETS_DIR, 'cockpit-policies-sandbox.png') });
    }
    console.log('[e2e] PASS: /policies Policy Gate Dry-Run Sandbox evaluated live');

    // STEP F: Setup & Agents -> Clear Incoming Worker Agents hierarchy + HQ RunPod Qwen4 + Channels (Slack & Discord) + Team Magic Invite Link
    await page.goto(`${WEB_URL}/setup?tab=agents`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Incoming worker agents');
    await page.waitForSelector('text=Connected worker agents');
    await page.waitForSelector('text=npx');
    await page.goto(`${WEB_URL}/setup?tab=hq`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=RunPod Qwen4 GPU Worker (VA Cost-Shield)');
    await page.waitForSelector('text=Qwen4-35B-A3B FP8 (Serverless Scale-to-Zero)');
    await page.goto(`${WEB_URL}/setup?tab=channels`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Slack (Block Kit buttons or Webhook)');
    await page.waitForSelector('text=Discord rich embed alerts');
    await page.goto(`${WEB_URL}/setup?tab=team`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Generate magic invite link');
    console.log('[e2e] PASS: /setup agents, Slack/Discord channels, and magic invite rendered');

    // STEP G: Audit Log + Cryptographic Chain Verify
    await page.goto(`${WEB_URL}/audit`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /Verify chain/i }).click();
    await page.waitForSelector('text=Chain intact');
    console.log('[e2e] PASS: /audit hash chain verified cleanly');

    // STEP H: Account & Security Modal (TOTP 2FA setup visible)
    await page.getByRole('button', { name: /Alex\s*Owner/i }).click();
    await page.waitForSelector('text=Two-factor authentication (TOTP)');
    await page.waitForSelector('text=Sign out all devices');
    await page.getByRole('button', { name: /Set up authenticator app/i }).click();
    await page.waitForSelector('text=otpauth://totp/');
    console.log('[e2e] PASS: Account & Security modal TOTP 2FA setup works live');

    if (pageErrors.length > 0) {
      throw new Error(`Uncaught browser page errors:\n${pageErrors.join('\n')}`);
    }
    if (consoleErrors.length > 0) {
      throw new Error(`Browser console errors:\n${consoleErrors.join('\n')}`);
    }

    console.log('[e2e] ALL REAL-BROWSER PLAYWRIGHT E2E CHECKS PASSED (0 console/page errors)!');
  } finally {
    await browser?.close().catch(() => null);
    webProc.kill();
    apiServer.close();
    await pgClient.close().catch(() => null);
  }
}

main().catch((err) => {
  console.error('[e2e] FAILED:', err);
  process.exit(1);
});
