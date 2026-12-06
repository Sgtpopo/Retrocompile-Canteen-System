// TindaPOS server: a separate app. Serves the POS screen and forwards /api/* to the canteen
// system's gateway. It has no database and imports nothing from the canteen system: the only
// thing it knows about it is a URL. Zero npm dependencies (Node built-ins only).
//
//   node server.js                      (defaults below)
//   POS_PORT=5050 CANTEEN_API_URL=http://localhost:3000 node server.js
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.POS_PORT || 5050);
const CANTEEN_API_URL = process.env.CANTEEN_API_URL || 'http://localhost:3000';
const CLIENT_ID = 'TindaPOS/1.0';
const PUBLIC = path.join(__dirname, 'public');
const upstream = new URL(CANTEEN_API_URL);
const transport = upstream.protocol === 'https:' ? https : http;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

const time = () => new Date().toLocaleTimeString('en-GB', { hour12: false });

// Forward /api/* to the canteen gateway, streaming both ways (so the SSE notification stream works).
function forward(req, res) {
  const headers = { ...req.headers, host: upstream.host, 'x-client': CLIENT_ID };
  const out = transport.request(
    { protocol: upstream.protocol, hostname: upstream.hostname, port: upstream.port, path: req.url, method: req.method, headers },
    (up) => {
      res.writeHead(up.statusCode, up.headers);
      up.pipe(res);
      if (!req.url.startsWith('/api/health') && !req.url.includes('/stream')) {
        console.log(`${time()} ${req.method} ${req.url.split('?')[0]} -> canteen ${up.statusCode}`);
      }
    }
  );
  out.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `Cannot reach the canteen system at ${CANTEEN_API_URL}. Is it running?` }));
  });
  res.on('close', () => out.destroy());
  req.pipe(out);
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  const file = path.normalize(path.join(PUBLIC, urlPath === '/' ? 'index.html' : urlPath));
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  if (req.url === '/pos-config') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ canteenApiUrl: CANTEEN_API_URL, clientId: CLIENT_ID }));
  }
  if (req.url.startsWith('/api/')) return forward(req, res);
  return serveStatic(req, res);
});

server.on('error', (err) => {
  console.error(`TindaPOS could not start on port ${PORT}: ${err.message}`);
  process.exit(1);
});
server.listen(PORT, () => {
  console.log(`${time()} TindaPOS running on http://localhost:${PORT}`);
  console.log(`${time()} Using the canteen system at ${CANTEEN_API_URL} (all data comes from its APIs)`);
});
