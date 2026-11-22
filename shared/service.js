// Common Express bootstrap for the six services: JSON body, /health, /docs, error handling.
const express = require('express');
const config = require('./config');
const { mountDocs } = require('./docs');
const { notFound, errorHandler } = require('./errors');

function log(...args) {
  const t = new Date().toLocaleTimeString('en-GB', { hour12: false, timeZone: config.TIMEZONE });
  console.log(t, ...args);
}

// Docs are mounted first so routes like GET /:id never swallow /docs.
function createService(name, yamlPath) {
  const app = express();
  mountDocs(app, yamlPath);
  app.use(express.json({ limit: '100kb' }));
  app.use((req, res, next) => {
    if (req.body === undefined) req.body = {};
    next();
  });
  app.get('/health', (req, res) => res.json({ service: name, status: 'ok', time: new Date().toISOString() }));
  return app;
}

function startService(app, name, port) {
  app.use(notFound);
  app.use(errorHandler);
  const server = app.listen(port, () => log(`${name} API listening on http://localhost:${port}  (docs: /docs)`));
  server.on('error', (err) => {
    console.error(`${name} API failed to start on port ${port}: ${err.message}`);
    process.exit(1);
  });
  return server;
}

module.exports = { createService, startService, log };
