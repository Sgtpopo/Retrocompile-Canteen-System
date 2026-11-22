// Every service verifies the JWT locally with the shared secret; no call to Auth per request.
const jwt = require('jsonwebtoken');
const config = require('./config');
const { HttpError } = require('./errors');

function signToken(user) {
  return jwt.sign(
    { sub: String(user.id), role: user.role, name: user.name, vendorId: user.vendorId ?? null },
    config.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '8h' }
  );
}

function readToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  // EventSource cannot send headers, so the SSE stream passes ?token=
  if (typeof req.query?.token === 'string') return req.query.token;
  return null;
}

function verifyToken(token) {
  if (!token) throw new HttpError(401, 'Missing bearer token');
  try {
    const p = jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'] });
    return { id: Number(p.sub), role: p.role, name: p.name, vendorId: p.vendorId ?? null };
  } catch {
    throw new HttpError(401, 'Invalid or expired token');
  }
}

// requireAuth() = any logged-in user; requireAuth('vendor', 'admin') = only those roles.
function requireAuth(...roles) {
  return (req, res, next) => {
    req.user = verifyToken(readToken(req));
    if (roles.length && !roles.includes(req.user.role)) {
      throw new HttpError(403, `This action requires role: ${roles.join(' or ')}`);
    }
    next();
  };
}

function requireServiceKey(req, res, next) {
  if (req.headers['x-service-key'] !== config.SERVICE_KEY) {
    throw new HttpError(401, 'Internal endpoint: valid X-Service-Key header required');
  }
  next();
}

module.exports = { signToken, verifyToken, requireAuth, requireServiceKey };
