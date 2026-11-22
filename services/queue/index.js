// Queue API (port 4004): daily per-vendor queue numbers, positions and ETAs. Owns schema "queue".
const path = require('path');
const config = require('../../shared/config');
const { createPool, withTransaction } = require('../../shared/db');
const { HttpError, toId } = require('../../shared/errors');
const { requireAuth, requireServiceKey } = require('../../shared/auth');
const { createService, startService, log } = require('../../shared/service');

const NAME = 'queue';
const db = createPool();
const app = createService(NAME, path.join(__dirname, 'openapi.yaml'));

const TODAY = `(now() AT TIME ZONE 'Asia/Manila')::date`;
const ACTIVE = ['WAITING', 'PREPARING'];
const STATUS_MAP = {
  PLACED: 'WAITING',
  ACCEPTED: 'WAITING',
  PREPARING: 'PREPARING',
  READY: 'READY',
  CLAIMED: 'DONE',
  UNCLAIMED: 'DONE',
  CANCELLED: 'DONE',
};

// Position and ETA are recomputed on every read from the tickets ahead of this one.
async function ticketInfo(q, t) {
  const { rows } = await q.query(
    `SELECT count(*)::int AS ahead, coalesce(sum(prep_minutes), 0)::int AS minutes
       FROM queue.tickets
      WHERE vendor_id = $1 AND service_date = $2 AND queue_number < $3 AND status IN ('WAITING', 'PREPARING')`,
    [t.vendor_id, t.service_date, t.queue_number]
  );
  const active = ACTIVE.includes(t.status);
  return {
    orderId: t.order_id,
    vendorId: t.vendor_id,
    queueNumber: t.queue_number,
    serviceDate: t.service_date,
    status: t.status,
    position: active ? rows[0].ahead : 0,
    etaMinutes: active ? rows[0].minutes + t.prep_minutes : 0,
  };
}

// ---------- public ----------

app.get('/vendor/:vendorId', requireAuth(), async (req, res) => {
  const vendorId = toId(req.params.vendorId, 'vendorId');
  const { rows } = await db.query(
    `SELECT queue_number, status FROM queue.tickets
      WHERE vendor_id = $1 AND service_date = ${TODAY} ORDER BY queue_number`,
    [vendorId]
  );
  const by = (s) => rows.filter((r) => r.status === s).map((r) => r.queue_number);
  const waiting = by('WAITING');
  res.json({
    vendorId,
    nowServing: by('READY'),
    preparing: by('PREPARING'),
    waiting,
    waitingCount: waiting.length,
    servedToday: by('DONE').length,
  });
});

app.get('/order/:orderId', requireAuth(), async (req, res) => {
  const orderId = toId(req.params.orderId, 'orderId');
  const { rows } = await db.query('SELECT * FROM queue.tickets WHERE order_id = $1', [orderId]);
  if (!rows.length) throw new HttpError(404, 'No queue ticket for that order');
  res.json(await ticketInfo(db, rows[0]));
});

// ---------- internal (service-to-service) ----------

app.use('/internal', requireServiceKey);

app.post('/internal/tickets', async (req, res) => {
  const orderId = toId(req.body.orderId, 'orderId');
  const vendorId = toId(req.body.vendorId, 'vendorId');
  const prepMinutes = Math.max(0, Math.round(Number(req.body.prepMinutes) || 0));

  const info = await withTransaction(db, async (c) => {
    const existing = await c.query('SELECT * FROM queue.tickets WHERE order_id = $1', [orderId]);
    if (existing.rows.length) return ticketInfo(c, existing.rows[0]); // idempotent retry

    // Atomic upsert: two concurrent orders can never receive the same number.
    const { rows: counter } = await c.query(
      `INSERT INTO queue.counters (vendor_id, service_date, last_number) VALUES ($1, ${TODAY}, 1)
       ON CONFLICT (vendor_id, service_date) DO UPDATE SET last_number = queue.counters.last_number + 1
       RETURNING last_number, service_date`,
      [vendorId]
    );
    const { rows } = await c.query(
      `INSERT INTO queue.tickets (order_id, vendor_id, service_date, queue_number, prep_minutes, status)
       VALUES ($1, $2, $3, $4, $5, 'WAITING') RETURNING *`,
      [orderId, vendorId, counter[0].service_date, counter[0].last_number, prepMinutes]
    );
    return ticketInfo(c, rows[0]);
  });

  log(`ticket #${info.queueNumber} for order ${orderId} (vendor ${vendorId}), position ${info.position}, ETA ${info.etaMinutes} min`);
  res.status(201).json(info);
});

app.patch('/internal/tickets/:orderId', async (req, res) => {
  const orderId = toId(req.params.orderId, 'orderId');
  const ticketStatus = STATUS_MAP[req.body.orderStatus];
  if (!ticketStatus) throw new HttpError(400, `orderStatus must be one of ${Object.keys(STATUS_MAP).join(', ')}`);
  const { rows } = await db.query('UPDATE queue.tickets SET status = $2 WHERE order_id = $1 RETURNING *', [orderId, ticketStatus]);
  if (!rows.length) throw new HttpError(404, 'No queue ticket for that order');
  log(`ticket #${rows[0].queue_number} (order ${orderId}) -> ${ticketStatus}`);
  res.json(await ticketInfo(db, rows[0]));
});

startService(app, NAME, config.ports.queue);
