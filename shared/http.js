// Service-to-service HTTP client: 3 s timeout, X-Service-Key header, errors become HttpError.
const config = require('./config');
const { HttpError } = require('./errors');

async function callService(baseUrl, path, { method = 'GET', body, timeout = 3000, service = 'Downstream' } = {}) {
  let res;
  try {
    res = await fetch(baseUrl + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Service-Key': config.SERVICE_KEY },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (err) {
    const e = new HttpError(503, `${service} service is unavailable. Please try again in a moment.`);
    e.unavailable = true;
    e.cause = err;
    throw e;
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const e = new HttpError(res.status, data?.error || `${service} service returned ${res.status}`);
    e.downstream = service;
    throw e;
  }
  return data;
}

module.exports = { callService };
