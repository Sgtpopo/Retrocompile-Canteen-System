// Order API (port 4003): orders + the main integration flow. Owns schema "orders".
// Never touches another schema: Auth, Menu, Queue and Notification are reached over HTTP only.
const path = require('path');
const config = require('../../shared/config');
const { createPool, withTransaction } = require('../../shared/db');
const { HttpError, toId } = require('../../shared/errors');
const { requireAuth, requireServiceKey } = require('../../shared/auth');
const { callService } = require('../../shared/http');
const { formatManila } = require('../../shared/time');
const { createService, startService, log } = require('../../shared/service');

const NAME = 'order';
const db = createPool();
const app = createService(NAME, path.join(__dirname, 'openapi.yaml'));

const SERVICE_LABEL = { auth: 'Auth', menu: 'Menu', queue: 'Queue', notify: 'Notification' };

// Calls another service and logs the hop so the terminal shows the integration flow.
async function call(service, method, p, body) {
  log(`  -> ${service.toUpperCase().padEnd(6)} ${method} ${p}`);
  return callService(config.urls[service], p, { method, body, service: SERVICE_LABEL[service] });
}

async function notifySoft(payload) {
  try {
    await call('notify', 'POST', '/internal/notify', payload);
  } catch (err) {
    log(`  !! NOTIFY failed (${err.message}); continuing, notifications are non-critical`);
  }
}

async function syncTicket(orderId, orderStatus) {
  try {
    await call('queue', 'PATCH', `/internal/tickets/${orderId}`, { orderStatus });
  } catch (err) {
    log(`  !! QUEUE ticket sync failed for order ${orderId}: ${err.message}`);
  }
}

async function releaseStock(items) {
  try {
    await call('menu', 'POST', '/internal/release', { items: items.map((i) => ({ itemId: i.itemId, qty: i.qty })) });
  } catch (err) {
    log(`  !! MENU release failed (${err.message}); stock must be corrected manually`);
  }
}

// ---------- data access (own schema only) ----------

function toOrder(r, items = []) {
  return {
    id: r.id,
    studentId: r.student_id,
    studentName: r.student_name,
    vendorId: r.vendor_id,
    vendorName: r.vendor_name,
    status: r.status,
    total: r.total,
    queueNumber: r.queue_number,
    prepMinutes: r.prep_minutes,
    note: r.note,
    cancelReason: r.cancel_reason,
    placedAt: r.placed_at,
    acceptedAt: r.accepted_at,
    preparingAt: r.preparing_at,
    readyAt: r.ready_at,
    claimedAt: r.claimed_at,
    cancelledAt: r.cancelled_at,
    unclaimedAt: r.unclaimed_at,
    channel: r.channel,
    paymentMethod: r.payment_method,
    items,
  };
}

async function findOrders(where, params, orderBy = 'placed_at DESC, id DESC') {
  const { rows } = await db.query(`SELECT * FROM orders.orders WHERE ${where} ORDER BY ${orderBy}`, params);
  if (!rows.length) return [];
  const { rows: items } = await db.query(
    'SELECT order_id, item_id, name, price, qty FROM orders.order_items WHERE order_id = ANY($1) ORDER BY id',
    [rows.map((r) => r.id)]
  );
  const byOrder = new Map();
  for (const it of items) {
    if (!byOrder.has(it.order_id)) byOrder.set(it.order_id, []);
    byOrder.get(it.order_id).push({ itemId: it.item_id, name: it.name, price: it.price, qty: it.qty });
  }
  return rows.map((r) => toOrder(r, byOrder.get(r.id) || []));
}

async function getOrder(id) {
  const [order] = await findOrders('id = $1', [id]);
  if (!order) throw new HttpError(404, 'Order not found');
  return order;
}

const label = (o) => `#${o.queueNumber ?? o.id}`;
const itemSummary = (items) => items.map((i) => `${i.qty}x ${i.name}`).join(', ');

// ---------- place order (main integration flow) ----------

function readOrderItems(items) {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Add at least one item to your order');
  if (items.length > 20) throw new HttpError(400, 'Too many different items in one order');
  return items.map((it) => {
    const qty = Number(it?.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) throw new HttpError(400, 'qty must be a whole number from 1 to 20');
    return { itemId: toId(it?.itemId, 'itemId'), qty };
  });
}

app.post('/', requireAuth('student'), async (req, res) => {
  const u = req.user;
  const vendorId = toId(req.body.vendorId, 'vendorId');
  const items = readOrderItems(req.body.items);
  const note = req.body.note ? String(req.body.note).trim().slice(0, 200) || null : null;

  log(`[place order] ${u.name} (user ${u.id}) -> vendor ${vendorId}: ${items.map((i) => `${i.qty}x item ${i.itemId}`).join(', ')}`);

  // 1-2. JWT already verified locally; ask Auth whether the student is blocked.
  log('  1. JWT verified locally (role student)');
  log('  2. Check block status with Auth');
  const status = await call('auth', 'GET', `/internal/users/${u.id}/status`);
  if (status.blocked) {
    log(`  x  blocked until ${status.blockedUntil}; rejecting with 403`);
    throw new HttpError(403, `Ordering blocked until ${formatManila(status.blockedUntil)} due to unclaimed orders`);
  }
  log(`  <- AUTH   ok (${status.strikes} strike${status.strikes === 1 ? '' : 's'})`);

  // 3. Reserve stock atomically in Menu (409 passes straight through).
  log('  3. Reserve stock with Menu');
  let reserved;
  try {
    reserved = await call('menu', 'POST', '/internal/reserve', { vendorId, items });
  } catch (err) {
    log(`  x  MENU   ${err.status}: ${err.message}`);
    throw err;
  }
  log(`  <- MENU   reserved ${itemSummary(reserved.items)} at ${reserved.vendor.name}`);

  // 4. Save the order in our own schema.
  const total = Math.round(reserved.items.reduce((s, i) => s + i.price * i.qty, 0) * 100) / 100;
  const prepMinutes = Math.max(...reserved.items.map((i) => i.prepMinutes)); // items cook in parallel
  log(`  4. Save order (total PHP ${total.toFixed(2)}, prep ${prepMinutes} min)`);
  let orderId;
  try {
    orderId = await withTransaction(db, async (c) => {
      const { rows } = await c.query(
        `INSERT INTO orders.orders (student_id, student_name, vendor_id, vendor_name, status, total, prep_minutes, note)
         VALUES ($1, $2, $3, $4, 'PLACED', $5, $6, $7) RETURNING id`,
        [u.id, u.name, vendorId, reserved.vendor.name, total, prepMinutes, note]
      );
      for (const it of reserved.items) {
        await c.query(
          'INSERT INTO orders.order_items (order_id, item_id, name, price, qty) VALUES ($1, $2, $3, $4, $5)',
          [rows[0].id, it.itemId, it.name, it.price, it.qty]
        );
      }
      return rows[0].id;
    });
  } catch (err) {
    log(`  x  saving order failed (${err.message}); releasing stock`);
    await releaseStock(reserved.items);
    throw err;
  }

  // 5. Get a queue number. If Queue is down, undo everything so no stock is lost.
  log('  5. Request queue number from Queue');
  let ticket;
  try {
    ticket = await call('queue', 'POST', '/internal/tickets', { orderId, vendorId, prepMinutes });
  } catch (err) {
    log(`  x  QUEUE  failed (${err.message}); deleting order ${orderId} and releasing stock`);
    await db.query('DELETE FROM orders.orders WHERE id = $1', [orderId]);
    await releaseStock(reserved.items);
    throw new HttpError(503, 'Queue service is unavailable, so your order was not placed. No stock was used; please try again in a moment.');
  }
  await db.query('UPDATE orders.orders SET queue_number = $2 WHERE id = $1', [orderId, ticket.queueNumber]);
  log(`  <- QUEUE  #${ticket.queueNumber}, position ${ticket.position}, ETA ${ticket.etaMinutes} min`);

  // 6. Tell the vendor. Failure here is only logged.
  log('  6. Notify vendor via Notification');
  await notifySoft({
    vendorId,
    title: 'New order',
    message: `New order #Q-${ticket.queueNumber} from ${u.name}: ${itemSummary(reserved.items)}`,
    orderId,
  });

  // 7. Done.
  const order = await getOrder(orderId);
  log(`  7. Order ${orderId} PLACED as #${ticket.queueNumber}`);
  res.status(201).json({ ...order, etaMinutes: ticket.etaMinutes, position: ticket.position });
});

// ---------- reads ----------

// ---------- walk-in counter sale (used by POS clients) ----------
// Same stock reservation as a pre-order, but paid on the spot: no queue ticket, recorded as CLAIMED.

const PAYMENT_METHODS = ['CASH', 'GCASH'];

function readPaymentMethod(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const pm = String(value).toUpperCase();
  if (!PAYMENT_METHODS.includes(pm)) throw new HttpError(400, `paymentMethod must be one of ${PAYMENT_METHODS.join(', ')}`);
  return pm;
}

app.post('/walk-in', requireAuth('vendor'), async (req, res) => {
  const vendorId = req.user.vendorId;
  if (!vendorId) throw new HttpError(403, 'Your account is not linked to a stall');
  const items = readOrderItems(req.body.items);
  const paymentMethod = readPaymentMethod(req.body.paymentMethod, 'CASH');
  const customer = String(req.body.customerName || '').trim().slice(0, 60) || 'Walk-in customer';
  const client = req.get('x-client') || 'unknown client';

  log(`[counter sale] ${req.user.name} via ${client} -> vendor ${vendorId}: ${items.map((i) => `${i.qty}x item ${i.itemId}`).join(', ')}`);
  log('  1. Reserve stock with Menu');
  const reserved = await call('menu', 'POST', '/internal/reserve', { vendorId, items });
  log(`  <- MENU   reserved ${itemSummary(reserved.items)}`);

  const total = Math.round(reserved.items.reduce((s, i) => s + i.price * i.qty, 0) * 100) / 100;
  log(`  2. Save sale (total PHP ${total.toFixed(2)}, ${paymentMethod})`);
  let orderId;
  try {
    orderId = await withTransaction(db, async (c) => {
      const { rows } = await c.query(
        `INSERT INTO orders.orders (student_id, student_name, vendor_id, vendor_name, status, total, prep_minutes,
            channel, payment_method, accepted_at, claimed_at)
         VALUES (NULL, $1, $2, $3, 'CLAIMED', $4, 0, 'WALKIN', $5, now(), now()) RETURNING id`,
        [customer, vendorId, reserved.vendor.name, total, paymentMethod]
      );
      for (const it of reserved.items) {
        await c.query(
          'INSERT INTO orders.order_items (order_id, item_id, name, price, qty) VALUES ($1, $2, $3, $4, $5)',
          [rows[0].id, it.itemId, it.name, it.price, it.qty]
        );
      }
      return rows[0].id;
    });
  } catch (err) {
    log(`  x  saving sale failed (${err.message}); releasing stock`);
    await releaseStock(reserved.items);
    throw err;
  }

  log('  3. Notify stall via Notification');
  await notifySoft({
    vendorId,
    title: 'Counter sale',
    message: `Counter sale ${paymentMethod === 'GCASH' ? 'via GCash' : 'in cash'}: PHP ${total.toFixed(2)} (${itemSummary(reserved.items)})`,
    orderId,
  });
  log(`  4. Sale ${orderId} recorded`);
  res.status(201).json(await getOrder(orderId));
});

app.get('/mine', requireAuth('student'), async (req, res) => {
  res.json(await findOrders('student_id = $1', [req.user.id]));
});

const ACTIVE = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'];

app.get('/vendor', requireAuth('vendor', 'admin'), async (req, res) => {
  const vendorId = req.user.role === 'vendor' ? req.user.vendorId : toId(req.query.vendorId, 'vendorId');
  if (!vendorId) throw new HttpError(403, 'Your account is not linked to a stall');
  const orders = await findOrders(
    `vendor_id = $1 AND (placed_at AT TIME ZONE 'Asia/Manila')::date = (now() AT TIME ZONE 'Asia/Manila')::date`,
    [vendorId],
    'placed_at ASC, id ASC'
  );
  const active = orders.filter((o) => ACTIVE.includes(o.status));
  const done = orders.filter((o) => !ACTIVE.includes(o.status)).reverse();
  res.json([...active, ...done]);
});

// ---------- internal (service-to-service) ----------
// Registered before /:id so "internal" is never parsed as an order id.

app.use('/internal', requireServiceKey);

app.get('/internal/orders', async (req, res) => {
  const where = ['true'];
  const params = [];
  const add = (sql, v) => {
    params.push(v);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (req.query.from) add('placed_at >= ?', new Date(String(req.query.from)).toISOString());
  if (req.query.to) add('placed_at < ?', new Date(String(req.query.to)).toISOString());
  if (req.query.vendorId) add('vendor_id = ?', toId(req.query.vendorId, 'vendorId'));
  res.json(await findOrders(where.join(' AND '), params, 'placed_at ASC, id ASC'));
});

app.get('/:id', requireAuth(), async (req, res) => {
  const order = await getOrder(toId(req.params.id));
  const u = req.user;
  const allowed =
    u.role === 'admin' ||
    (u.role === 'student' && order.studentId === u.id) ||
    (u.role === 'vendor' && order.vendorId === u.vendorId);
  if (!allowed) throw new HttpError(403, 'You cannot view this order');
  res.json(order);
});

// ---------- status changes ----------

// target status -> statuses it may come from
const TRANSITIONS = {
  ACCEPTED: ['PLACED'],
  PREPARING: ['ACCEPTED'],
  READY: ['PREPARING'],
  CLAIMED: ['READY'],
  CANCELLED: ['PLACED'],
};
const TS_COL = {
  ACCEPTED: 'accepted_at',
  PREPARING: 'preparing_at',
  READY: 'ready_at',
  CLAIMED: 'claimed_at',
  CANCELLED: 'cancelled_at',
};

// Conditional UPDATE: succeeds only if the row is still in an allowed "from" status.
async function transition(order, to, reason) {
  const { rowCount } = await db.query(
    `UPDATE orders.orders
        SET status = $2::text, ${TS_COL[to]} = now(),
            cancel_reason = CASE WHEN $2::text = 'CANCELLED' THEN $3 ELSE cancel_reason END
      WHERE id = $1 AND status = ANY($4::text[])`,
    [order.id, to, reason || null, TRANSITIONS[to]]
  );
  if (!rowCount) throw new HttpError(409, `Order ${label(order)} changed in the meantime; refresh and try again`);
}

const STUDENT_MESSAGES = {
  ACCEPTED: (o) => [`Order accepted`, `${o.vendorName} accepted your order #${o.queueNumber}.`],
  PREPARING: (o) => [`Being prepared`, `Your order #${o.queueNumber} is being prepared.`],
  READY: (o) => [`Order READY`, `Your order #${o.queueNumber} is READY, please pay and claim at the counter of ${o.vendorName}.`],
  CLAIMED: (o) => [`Enjoy your meal!`, `Order #${o.queueNumber} claimed and paid (PHP ${o.total.toFixed(2)}). Salamat!`],
  CANCELLED: (o, reason) => [`Order rejected`, `${o.vendorName} could not take order #${o.queueNumber}${reason ? `: ${reason}` : '.'}`],
};

app.patch('/:id/status', requireAuth('vendor'), async (req, res) => {
  const id = toId(req.params.id);
  const to = String(req.body.status || '').toUpperCase();
  const reason = req.body.reason ? String(req.body.reason).trim().slice(0, 200) : null;
  if (!TRANSITIONS[to]) throw new HttpError(400, `status must be one of ${Object.keys(TRANSITIONS).join(', ')}`);
  const paymentMethod = to === 'CLAIMED' ? readPaymentMethod(req.body.paymentMethod, null) : null;

  const order = await getOrder(id);
  if (order.vendorId !== req.user.vendorId) throw new HttpError(403, 'This order belongs to another stall');
  if (!TRANSITIONS[to].includes(order.status)) {
    throw new HttpError(409, `Cannot change order ${label(order)} from ${order.status} to ${to}`);
  }

  log(`[status] order ${id} (${label(order)}) ${order.status} -> ${to}${reason ? ` (reason: ${reason})` : ''}`);
  await transition(order, to, reason);
  if (paymentMethod) await db.query('UPDATE orders.orders SET payment_method = $2 WHERE id = $1', [id, paymentMethod]);
  await syncTicket(id, to);
  if (to === 'CANCELLED') await releaseStock(order.items);
  const [title, message] = STUDENT_MESSAGES[to](order, reason);
  await notifySoft({ userId: order.studentId, title, message, orderId: id });

  res.json(await getOrder(id));
});

app.post('/:id/cancel', requireAuth('student'), async (req, res) => {
  const id = toId(req.params.id);
  const order = await getOrder(id);
  if (order.studentId !== req.user.id) throw new HttpError(403, 'You can only cancel your own orders');
  if (order.status !== 'PLACED') {
    throw new HttpError(409, `Order ${label(order)} is already ${order.status}; only PLACED orders can be cancelled`);
  }

  log(`[cancel] student ${req.user.name} cancels order ${id} (${label(order)})`);
  await transition(order, 'CANCELLED', 'Cancelled by student');
  await syncTicket(id, 'CANCELLED');
  await releaseStock(order.items);
  await notifySoft({
    vendorId: order.vendorId,
    title: 'Order cancelled',
    message: `${order.studentName} cancelled order #Q-${order.queueNumber}.`,
    orderId: id,
  });
  res.json(await getOrder(id));
});

// ---------- unclaimed job ----------

let sweeping = false;
async function sweepUnclaimed() {
  if (sweeping) return;
  sweeping = true;
  try {
    // Atomic: the WHERE status='READY' guard means each order is struck at most once.
    const { rows } = await db.query(
      `UPDATE orders.orders SET status = 'UNCLAIMED', unclaimed_at = now()
        WHERE status = 'READY' AND ready_at < now() - ($1 * interval '1 minute')
        RETURNING *`,
      [config.UNCLAIMED_AFTER_MINUTES]
    );
    for (const r of rows) {
      const o = toOrder(r);
      log(`[unclaimed job] order ${o.id} (#${o.queueNumber}) READY for over ${config.UNCLAIMED_AFTER_MINUTES} min -> UNCLAIMED`);
      await syncTicket(o.id, 'UNCLAIMED');
      let st = null;
      try {
        st = await call('auth', 'POST', `/internal/users/${o.studentId}/strike`);
        log(`  <- AUTH   ${o.studentName} now has ${st.strikes} strike(s)${st.blocked ? ', BLOCKED' : ''}`);
      } catch (err) {
        log(`  !! AUTH strike failed for user ${o.studentId}: ${err.message}`);
      }
      let message = `Order #${o.queueNumber} at ${o.vendorName} was not claimed and is now UNCLAIMED.`;
      if (st) {
        message += ` You now have ${st.strikes} strike${st.strikes === 1 ? '' : 's'} (limit ${config.STRIKE_LIMIT}).`;
        if (st.blocked) message += ` Ordering is blocked until ${formatManila(st.blockedUntil)}.`;
      }
      await notifySoft({ userId: o.studentId, title: st?.blocked ? 'No-show: ordering blocked' : 'No-show strike', message, orderId: o.id });
      await notifySoft({ vendorId: o.vendorId, title: 'Order unclaimed', message: `Order #Q-${o.queueNumber} (${o.studentName}) was marked UNCLAIMED.`, orderId: o.id });
    }
  } catch (err) {
    log(`[unclaimed job] error: ${err.message}`);
  } finally {
    sweeping = false;
  }
}

setInterval(sweepUnclaimed, 30 * 1000);
setTimeout(sweepUnclaimed, 3000);

startService(app, NAME, config.ports.order);
