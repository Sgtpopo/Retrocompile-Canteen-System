// Auth API (port 4001): accounts, JWTs, strikes and blocks. Owns schema "auth".
const path = require('path');
const bcrypt = require('bcryptjs');
const config = require('../../shared/config');
const { createPool } = require('../../shared/db');
const { HttpError, toId } = require('../../shared/errors');
const { requireAuth, requireServiceKey, signToken } = require('../../shared/auth');
const { createService, startService, log } = require('../../shared/service');
const { callService } = require('../../shared/http');

const NAME = 'auth';
const db = createPool();
const app = createService(NAME, path.join(__dirname, 'openapi.yaml'));

const COLS = 'id, name, email, role, vendor_id, strikes, blocked_until, created_at';

function isBlocked(row) {
  return Boolean(row.blocked_until && new Date(row.blocked_until) > new Date());
}

function toUser(r) {
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    role: r.role,
    vendorId: r.vendor_id,
    strikes: r.strikes,
    blockedUntil: isBlocked(r) ? r.blocked_until : null,
    blocked: isBlocked(r),
    createdAt: r.created_at,
  };
}

function toStatus(r) {
  return { id: r.id, name: r.name, blocked: isBlocked(r), blockedUntil: isBlocked(r) ? r.blocked_until : null, strikes: r.strikes };
}

async function findUser(id) {
  const { rows } = await db.query(`SELECT ${COLS} FROM auth.users WHERE id = $1`, [id]);
  if (!rows.length) throw new HttpError(404, 'User not found');
  return rows[0];
}

// ---------- public ----------

app.post('/register', async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!name || !email || !password) throw new HttpError(400, 'name, email and password are required');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'Please enter a valid email address');
  if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters');

  const hash = await bcrypt.hash(password, 10);
  let rows;
  try {
    ({ rows } = await db.query(
      `INSERT INTO auth.users (name, email, password_hash, role) VALUES ($1, $2, $3, 'student') RETURNING ${COLS}`,
      [name, email, hash]
    ));
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, 'That email is already registered');
    throw err;
  }
  const user = toUser(rows[0]);
  log(`registered student ${user.email} (id ${user.id})`);
  res.status(201).json({ token: signToken(user), user });
});

app.post('/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const { rows } = await db.query(`SELECT ${COLS}, password_hash FROM auth.users WHERE email = $1`, [email]);
  if (!rows.length || !(await bcrypt.compare(password, rows[0].password_hash))) {
    throw new HttpError(401, 'Invalid email or password');
  }
  const user = toUser(rows[0]);
  log(`login ${user.email} (${user.role})`);
  res.json({ token: signToken(user), user });
});

app.get('/me', requireAuth(), async (req, res) => {
  res.json(toUser(await findUser(req.user.id)));
});

// ---------- admin ----------

app.get('/users', requireAuth('admin'), async (req, res) => {
  const { rows } = await db.query(
    `SELECT ${COLS} FROM auth.users
     ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'vendor' THEN 1 ELSE 2 END, id`
  );
  res.json(rows.map(toUser));
});

app.post('/users/:id/unblock', requireAuth('admin'), async (req, res) => {
  const id = toId(req.params.id);
  const { rows } = await db.query(
    `UPDATE auth.users SET strikes = 0, blocked_until = NULL WHERE id = $1 RETURNING ${COLS}`,
    [id]
  );
  if (!rows.length) throw new HttpError(404, 'User not found');
  log(`admin ${req.user.name} unblocked user ${id} (${rows[0].email}), strikes reset`);
  res.json(toUser(rows[0]));
});

// Creates a vendor account AND its stall. Auth owns users, Menu owns stalls, so this is two steps:
//   1. Menu creates the stall (closed), 2. Auth saves the vendor user pointing at it.
// If step 2 fails, the stall is removed again so no orphan stall is left behind.
app.post('/users', requireAuth('admin'), async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const stallName = String(req.body.stallName || '').trim();
  const stallDescription = String(req.body.stallDescription || '').trim();
  if (!name || !email || !password || !stallName) throw new HttpError(400, 'name, email, password and stallName are required');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'Please enter a valid email address');
  if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters');

  // Fail fast on a duplicate email before anything is created in Menu.
  const dup = await db.query('SELECT 1 FROM auth.users WHERE email = $1', [email]);
  if (dup.rowCount) throw new HttpError(409, 'That email is already registered');

  const stall = await callService(config.urls.menu, '/internal/vendors', {
    method: 'POST', body: { name: stallName, description: stallDescription }, service: 'Menu',
  });

  try {
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await db.query(
      `INSERT INTO auth.users (name, email, password_hash, role, vendor_id) VALUES ($1, $2, $3, 'vendor', $4) RETURNING ${COLS}`,
      [name, email, hash, stall.id]
    );
    const user = toUser(rows[0]);
    log(`admin ${req.user.name} created vendor account ${user.email} (id ${user.id}) for stall "${stall.name}" (id ${stall.id})`);
    res.status(201).json({ user, stall });
  } catch (err) {
    try {
      await callService(config.urls.menu, `/internal/vendors/${stall.id}`, { method: 'DELETE', service: 'Menu' });
    } catch (undoErr) {
      log(`WARNING: could not remove stall ${stall.id} after a failed account save: ${undoErr.message}`);
    }
    if (err.code === '23505') throw new HttpError(409, 'That email is already registered');
    throw err;
  }
});

// ---------- internal (service-to-service) ----------

app.use('/internal', requireServiceKey);

app.get('/internal/users/:id/status', async (req, res) => {
  res.json(toStatus(await findUser(toId(req.params.id))));
});

app.post('/internal/users/:id/strike', async (req, res) => {
  const id = toId(req.params.id);
  const { rows } = await db.query(
    `UPDATE auth.users
        SET strikes = strikes + 1,
            blocked_until = CASE WHEN strikes + 1 >= $2 THEN now() + ($3 * interval '1 day') ELSE blocked_until END
      WHERE id = $1
      RETURNING ${COLS}`,
    [id, config.STRIKE_LIMIT, config.BLOCK_DAYS]
  );
  if (!rows.length) throw new HttpError(404, 'User not found');
  const status = toStatus(rows[0]);
  log(`strike for user ${id}: now ${status.strikes}/${config.STRIKE_LIMIT}${status.blocked ? ' -> BLOCKED' : ''}`);
  res.json(status);
});

startService(app, NAME, config.ports.auth);
