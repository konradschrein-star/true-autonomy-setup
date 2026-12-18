import { existsSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import type { Hono } from 'hono';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

/**
 * Self-contained Obsidian-styled HTML5 noVNC embed page.
 * Reads the single-use signed WebSocket URL strictly from `window.location.hash`
 * (`#ws=...`) and immediately scrubs browser history so the attach token never
 * hits Referer headers, server access logs, or browser history.
 */
const EMBED_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>True Autonomy Remote Screen</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: 100%; height: 100%; background: #08090a; color: #f4f5f7; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; overflow: hidden; }
    #bar { height: 34px; display: flex; align-items: center; justify-content: space-between; padding: 0 12px; background: #0e1014; border-bottom: 1px solid rgba(255,255,255,0.08); font-size: 12px; }
    #status { color: #9ba1ae; font-variant-numeric: tabular-nums; }
    #status.ok { color: #93c2a6; }
    #status.bad { color: #e0877d; }
    #screen { width: 100%; height: calc(100% - 34px); background: #08090a; display: flex; align-items: center; justify-content: center; }
    button { background: #14171d; color: #f4f5f7; border: 1px solid rgba(255,255,255,0.14); border-radius: 5px; padding: 3px 10px; font-size: 11px; cursor: pointer; }
    button:hover { background: #1c2028; }
  </style>
</head>
<body>
  <div id="bar">
    <span id="status">Connecting to isolated screen...</span>
    <button id="fitBtn" type="button">Toggle scale</button>
  </div>
  <div id="screen"></div>
  <script type="module">
    const statusEl = document.getElementById('status');
    const screenEl = document.getElementById('screen');
    const fitBtn = document.getElementById('fitBtn');
    let activeRfb = null;

    function setStatus(text, cls) {
      statusEl.textContent = text;
      statusEl.className = cls || '';
    }

    fitBtn.addEventListener('click', () => {
      if (activeRfb) {
        activeRfb.scaleViewport = !activeRfb.scaleViewport;
      }
    });

    function connectFromHash() {
      const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
      const params = new URLSearchParams(hash);
      const wsUrl = params.get('ws');

      // Immediately scrub single-use attach token from address bar & history
      if (window.location.hash) {
        window.history.replaceState(null, '', window.location.pathname);
      }

      let parsedWs = null;
      try {
        if (wsUrl) parsedWs = new URL(wsUrl);
      } catch {}

      if (
        !parsedWs ||
        (parsedWs.protocol !== 'ws:' && parsedWs.protocol !== 'wss:') ||
        parsedWs.host !== window.location.host
      ) {
        setStatus('Missing or invalid remote session URL.', 'bad');
        return;
      }

      if (activeRfb) {
        try { activeRfb.disconnect(); } catch {}
        activeRfb = null;
      }
      screenEl.innerHTML = '';
      setStatus('Connecting to isolated screen...', '');

      import('./core/rfb.js')
        .then(({ default: RFB }) => {
          const rfb = new RFB(screenEl, parsedWs.toString());
          activeRfb = rfb;
          rfb.scaleViewport = true;
          rfb.resizeSession = false;
          rfb.clipViewport = false;
          rfb.background = '#08090a';

          rfb.addEventListener('connect', () => {
            setStatus('Connected (single-use session active)', 'ok');
            rfb.focus();
          });

          rfb.addEventListener('disconnect', (e) => {
            const clean = e.detail && e.detail.clean;
            setStatus(
              clean ? 'Session closed or handed back.' : 'Session severed or revoked.',
              'bad',
            );
          });
        })
        .catch((err) => {
          setStatus('noVNC client unavailable on host: ' + (err && err.message ? err.message : String(err)), 'bad');
        });
    }

    connectFromHash();
    window.addEventListener('hashchange', connectFromHash);
  </script>
</body>
</html>`;

export function mountNoVncAssets(app: Hono, assetsDir = '/usr/share/novnc'): void {
  app.get('/novnc-assets/embed.html', (c) => {
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.html(EMBED_HTML);
  });

  app.get('/novnc-assets/*', async (c) => {
    const relPath = c.req.path.replace(/^\/novnc-assets\/?/, '');
    if (!relPath || relPath.includes('\0') || relPath.includes('..')) {
      return c.text('Forbidden', 403);
    }

    if (!existsSync(assetsDir)) {
      return c.text('noVNC assets directory not installed on host', 404);
    }

    try {
      const rootReal = realpathSync(assetsDir);
      const candidate = resolve(join(rootReal, relPath));
      if (!existsSync(candidate)) {
        return c.text('Not found', 404);
      }
      const targetReal = realpathSync(candidate);
      if (targetReal !== rootReal && !targetReal.startsWith(`${rootReal}/`) && !targetReal.startsWith(`${rootReal}\\`)) {
        return c.text('Forbidden', 403);
      }

      const buf = await readFile(targetReal);
      const mime = MIME_TYPES[extname(targetReal).toLowerCase()] ?? 'application/octet-stream';
      return new Response(buf, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch {
      return c.text('Not found', 404);
    }
  });
}
