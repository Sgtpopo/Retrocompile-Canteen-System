// Gateway (port 3000): serves the frontend, proxies /api/<service>/* and aggregates health.
const fs = require('fs');
const path = require('path');
const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
const config = require('../shared/config');
const { log } = require('../shared/service');

const SERVICES = [
  { key: 'auth', name: 'Auth API', prefix: '/api/auth' },
  { key: 'menu', name: 'Vendor & Menu API', prefix: '/api/menu' },
  { key: 'order', name: 'Order API', prefix: '/api/orders' },
  { key: 'queue', name: 'Queue API', prefix: '/api/queue' },
  { key: 'notify', name: 'Notification API', prefix: '/api/notify' },
  { key: 'report', name: 'Reporting API', prefix: '/api/reports' },
].map((s) => ({ ...s, url: config.urls[s.key], port: config.ports[s.key] }));

const app = express();
app.disable('x-powered-by');

app.get('/api/health', async (req, res) => {
  const results = await Promise.all(
    SERVICES.map(async (s) => {
      const t0 = Date.now();
      try {
        const r = await fetch(`${s.url}/health`, { signal: AbortSignal.timeout(1500) });
        return { service: s.key, name: s.name, port: s.port, status: r.ok ? 'up' : 'down', ms: Date.now() - t0 };
      } catch {
        return { service: s.key, name: s.name, port: s.port, status: 'down', ms: Date.now() - t0 };
      }
    })
  );
  res.set('Cache-Control', 'no-store').json(results);
});

app.get('/api/config', (req, res) => {
  res.json({ unclaimedAfterMinutes: config.UNCLAIMED_AFTER_MINUTES, strikeLimit: config.STRIKE_LIMIT, blockDays: config.BLOCK_DAYS, services: SERVICES.map(({ key, name, port, prefix }) => ({ key, name, port, prefix })) });
});

// External client apps (e.g. TindaPOS) identify themselves with X-Client; log their traffic.
// The query string is dropped so SSE ?token= values never reach the log.
app.use('/api', (req, res, next) => {
  const client = req.get('x-client');
  if (client && req.path !== '/health') {
    const t0 = Date.now();
    const target = SERVICES.find((s) => req.originalUrl.startsWith(s.prefix));
    res.on('finish', () => {
      log(`${client} -> ${req.method} ${req.originalUrl.split('?')[0]} => ${target ? target.name : 'gateway'} ${res.statusCode} (${Date.now() - t0} ms)`);
    });
  }
  next();
});

// Express strips the mount prefix, so /api/menu/vendors reaches http://localhost:4002/vendors.
// http-proxy streams responses as they arrive, so the SSE stream is not buffered.
for (const s of SERVICES) {
  app.use(
    s.prefix,
    createProxyMiddleware({
      target: s.url,
      changeOrigin: true,
      proxyTimeout: 0,
      on: {
        error: (err, req, res) => {
          if (typeof res.writeHead !== 'function') return; // socket, not an HTTP response
          if (!res.headersSent) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
          }
          res.end(JSON.stringify({ error: `${s.name} is unavailable right now. Please try again in a moment.` }));
        },
      },
    })
  );
}

app.use('/api', (req, res) => res.status(404).json({ error: `Unknown API route: ${req.originalUrl}` }));
// Serve the React build (frontend/dist). Client-side routes (/stalls/1, /vendor/queue, ...) all get index.html.
// Checked per request, so running `npm run build` while the gateway is up works without a restart.
const DIST = path.join(__dirname, '..', 'frontend', 'dist');
const INDEX = path.join(DIST, 'index.html');
app.use(express.static(DIST));
app.use((req, res) => {
  if (fs.existsSync(INDEX)) return res.sendFile(INDEX);
  res.status(503).type('html').send(
    '<!DOCTYPE html><meta charset="utf-8"><title>Pila: frontend not built</title>' +
      '<body style="font-family:system-ui,sans-serif;max-width:560px;margin:64px auto;padding:0 20px;line-height:1.5">' +
      '<h1>The Pila web app hasn’t been built yet</h1>' +
      '<p>The APIs are running. To build the frontend, run this in the project folder, then reload:</p>' +
      '<pre style="background:#eceee8;padding:12px 14px;border-radius:10px">npm run build</pre>' +
      '<p>Or use <code>npm run demo</code>, which builds it, resets the demo data and starts everything.</p></body>'
  );
});

app.listen(config.ports.gateway, () => {
  log(`Gateway + React frontend on http://localhost:${config.ports.gateway}`);
  if (!fs.existsSync(INDEX)) log('  !! frontend/dist not found: run `npm run build` to build the web app');
  for (const s of SERVICES) log(`  ${s.prefix.padEnd(13)} -> ${s.url}`);
});
