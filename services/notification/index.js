// Notification API (port 4005): stored in-app notifications + live Server-Sent Events. Owns schema "notify".
const path = require('path');
const config = require('../../shared/config');
const { createPool } = require('../../shared/db');
const { HttpError, toId } = require('../../shared/errors');
const { requireAuth, requireServiceKey } = require('../../shared/auth');
const { createService, startService, log } = require('../../shared/service');

const NAME = 'notify';
const db = createPool();
const app = createService(NAME, path.join(__dirname, 'openapi.yaml'));

/** Open SSE connections: { res, userId, vendorId, name } */
const clients = new Set();

function toNotification(r) {
  return {
    id: r.id,
    userId: r.user_id,
    vendorId: r.vendor_id,
    title: r.title,
    message: r.message,
    orderId: r.order_id,
    isRead: r.is_read,
    createdAt: r.created_at,
  };
}

function push(n) {
  const payload = `data: ${JSON.stringify(n)}\n\n`;
  let delivered = 0;
  for (const c of clients) {
    const match = (n.userId && c.userId === n.userId) || (n.vendorId && c.vendorId === n.vendorId);
    if (match) {
      c.res.write(payload);
      delivered += 1;
    }
  }
  return delivered;
}

// Vendors see notifications addressed to them and to their stall.
const OWN = '(user_id = $1 OR ($2::int IS NOT NULL AND vendor_id = $2::int))';

// ---------- public ----------

app.get('/stream', requireAuth(), (req, res) => {
  const client = { res, userId: req.user.id, vendorId: req.user.role === 'vendor' ? req.user.vendorId : null, name: req.user.name };
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n: connected\n\n');
  clients.add(client);
  log(`SSE connected: ${client.name} (user ${client.userId}${client.vendorId ? `, vendor ${client.vendorId}` : ''}), ${clients.size} open`);

  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => {
    clearInterval(ping);
    clients.delete(client);
    log(`SSE closed: ${client.name}, ${clients.size} open`);
  });
});

app.get('/', requireAuth(), async (req, res) => {
  const { rows } = await db.query(
    `SELECT * FROM notify.notifications WHERE ${OWN} ORDER BY created_at DESC, id DESC LIMIT 50`,
    [req.user.id, req.user.role === 'vendor' ? req.user.vendorId : null]
  );
  res.json(rows.map(toNotification));
});

app.post('/read-all', requireAuth(), async (req, res) => {
  const { rowCount } = await db.query(
    `UPDATE notify.notifications SET is_read = true WHERE is_read = false AND ${OWN}`,
    [req.user.id, req.user.role === 'vendor' ? req.user.vendorId : null]
  );
  res.json({ updated: rowCount });
});

app.patch('/:id/read', requireAuth(), async (req, res) => {
  const id = toId(req.params.id);
  const { rows } = await db.query(
    `UPDATE notify.notifications SET is_read = true WHERE id = $3 AND ${OWN} RETURNING *`,
    [req.user.id, req.user.role === 'vendor' ? req.user.vendorId : null, id]
  );
  if (!rows.length) throw new HttpError(404, 'Notification not found');
  res.json(toNotification(rows[0]));
});

// ---------- internal (service-to-service) ----------

app.use('/internal', requireServiceKey);

app.post('/internal/notify', async (req, res) => {
  const { title, message } = req.body;
  const userId = req.body.userId ? toId(req.body.userId, 'userId') : null;
  const vendorId = req.body.vendorId ? toId(req.body.vendorId, 'vendorId') : null;
  const orderId = req.body.orderId ? toId(req.body.orderId, 'orderId') : null;
  if (!userId && !vendorId) throw new HttpError(400, 'userId or vendorId is required');
  if (!String(title || '').trim() || !String(message || '').trim()) throw new HttpError(400, 'title and message are required');

  const { rows } = await db.query(
    `INSERT INTO notify.notifications (user_id, vendor_id, title, message, order_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [userId, vendorId, String(title).trim(), String(message).trim(), orderId]
  );
  const n = toNotification(rows[0]);
  const delivered = push(n);
  log(`notify ${userId ? `user ${userId}` : `vendor ${vendorId}`}: "${n.message}" (pushed to ${delivered} live connection${delivered === 1 ? '' : 's'})`);
  res.status(201).json({ notification: n, delivered });
});

startService(app, NAME, config.ports.notify);
