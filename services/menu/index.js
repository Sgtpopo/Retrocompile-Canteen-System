// Vendor & Menu API (port 4002): stalls, menu items, stock. Owns schema "menu".
const path = require('path');
const config = require('../../shared/config');
const { createPool, withTransaction } = require('../../shared/db');
const { HttpError, toId } = require('../../shared/errors');
const { requireAuth, requireServiceKey } = require('../../shared/auth');
const { createService, startService, log } = require('../../shared/service');

const NAME = 'menu';
const db = createPool();
const app = createService(NAME, path.join(__dirname, 'openapi.yaml'));

const ITEM_COLS = 'id, vendor_id, name, price, prep_minutes, stock, is_available';

function toVendor(r) {
  return { id: r.id, name: r.name, description: r.description, emoji: r.emoji, isOpen: r.is_open, itemCount: r.item_count ?? undefined };
}

function toItem(r) {
  return {
    id: r.id,
    vendorId: r.vendor_id,
    name: r.name,
    price: r.price,
    prepMinutes: r.prep_minutes,
    stock: r.stock,
    isAvailable: r.is_available,
    soldOut: !r.is_available || r.stock <= 0,
  };
}

function assertCanManage(user, vendorId) {
  if (user.role === 'admin') return;
  if (user.role === 'vendor' && user.vendorId === vendorId) return;
  throw new HttpError(403, 'You can only manage your own stall');
}

async function getVendor(id) {
  const { rows } = await db.query('SELECT * FROM menu.vendors WHERE id = $1', [id]);
  if (!rows.length) throw new HttpError(404, 'Vendor not found');
  return rows[0];
}

// Accepts snake_case (spec) or camelCase (frontend) field names.
function pick(body, snake, camel) {
  if (body[snake] !== undefined) return body[snake];
  return body[camel];
}

function readItemFields(body, { partial }) {
  const out = {};
  const name = body.name;
  const price = body.price;
  const prep = pick(body, 'prep_minutes', 'prepMinutes');
  const stock = body.stock;
  const avail = pick(body, 'is_available', 'isAvailable');

  if (name !== undefined || !partial) {
    if (!String(name || '').trim()) throw new HttpError(400, 'name is required');
    out.name = String(name).trim();
  }
  if (price !== undefined || !partial) {
    const n = Number(price);
    if (!Number.isFinite(n) || n < 0 || n > 999999) throw new HttpError(400, 'price must be a number >= 0');
    out.price = Math.round(n * 100) / 100;
  }
  if (prep !== undefined || !partial) {
    const n = Number(prep ?? 5);
    if (!Number.isInteger(n) || n < 0 || n > 240) throw new HttpError(400, 'prep_minutes must be a whole number of minutes');
    out.prep_minutes = n;
  }
  if (stock !== undefined || !partial) {
    const n = Number(stock ?? 0);
    if (!Number.isInteger(n) || n < 0) throw new HttpError(400, 'stock must be a whole number >= 0');
    out.stock = n;
  }
  if (avail !== undefined) {
    if (typeof avail !== 'boolean') throw new HttpError(400, 'is_available must be true or false');
    out.is_available = avail;
  }
  return out;
}

// ---------- public ----------

app.get('/vendors', requireAuth(), async (req, res) => {
  const { rows } = await db.query(
    `SELECT v.*, (SELECT count(*)::int FROM menu.items i WHERE i.vendor_id = v.id) AS item_count
       FROM menu.vendors v ORDER BY v.id`
  );
  res.json(rows.map(toVendor));
});

app.get('/vendors/:id/items', requireAuth(), async (req, res) => {
  const id = toId(req.params.id);
  await getVendor(id);
  const { rows } = await db.query(`SELECT ${ITEM_COLS} FROM menu.items WHERE vendor_id = $1 ORDER BY id`, [id]);
  res.json(rows.map(toItem));
});

app.patch('/vendors/:id', requireAuth('vendor', 'admin'), async (req, res) => {
  const id = toId(req.params.id);
  assertCanManage(req.user, id);
  const isOpen = pick(req.body, 'is_open', 'isOpen');
  if (typeof isOpen !== 'boolean') throw new HttpError(400, 'is_open must be true or false');
  const { rows } = await db.query('UPDATE menu.vendors SET is_open = $2 WHERE id = $1 RETURNING *', [id, isOpen]);
  if (!rows.length) throw new HttpError(404, 'Vendor not found');
  log(`vendor ${id} (${rows[0].name}) is now ${isOpen ? 'OPEN' : 'CLOSED'}`);
  res.json(toVendor(rows[0]));
});

app.post('/vendors/:id/items', requireAuth('vendor', 'admin'), async (req, res) => {
  const vendorId = toId(req.params.id);
  assertCanManage(req.user, vendorId);
  await getVendor(vendorId);
  const f = readItemFields(req.body, { partial: false });
  const { rows } = await db.query(
    `INSERT INTO menu.items (vendor_id, name, price, prep_minutes, stock, is_available)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${ITEM_COLS}`,
    [vendorId, f.name, f.price, f.prep_minutes, f.stock, f.is_available ?? true]
  );
  log(`vendor ${vendorId} added item "${f.name}"`);
  res.status(201).json(toItem(rows[0]));
});

app.patch('/items/:id', requireAuth('vendor', 'admin'), async (req, res) => {
  const id = toId(req.params.id);
  const { rows: found } = await db.query('SELECT vendor_id FROM menu.items WHERE id = $1', [id]);
  if (!found.length) throw new HttpError(404, 'Item not found');
  assertCanManage(req.user, found[0].vendor_id);

  const f = readItemFields(req.body, { partial: true });
  const keys = Object.keys(f);
  if (!keys.length) throw new HttpError(400, 'Nothing to update');
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  const { rows } = await db.query(
    `UPDATE menu.items SET ${sets} WHERE id = $1 RETURNING ${ITEM_COLS}`,
    [id, ...keys.map((k) => f[k])]
  );
  log(`item ${id} updated: ${keys.map((k) => `${k}=${f[k]}`).join(', ')}`);
  res.json(toItem(rows[0]));
});

// ---------- internal (service-to-service) ----------

app.use('/internal', requireServiceKey);

// Called by Auth when an admin creates a vendor account. The new stall starts CLOSED so students
// never see an empty open stall; the vendor opens it from "Menu & stock" once items are added.
app.post('/internal/vendors', async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const description = String(req.body?.description || '').trim();
  if (!name) throw new HttpError(400, 'Stall name is required');
  if (name.length > 60) throw new HttpError(400, 'Stall name must be 60 characters or fewer');
  if (description.length > 120) throw new HttpError(400, 'Stall description must be 120 characters or fewer');
  const { rows } = await db.query(
    'INSERT INTO menu.vendors (name, description, is_open) VALUES ($1, $2, false) RETURNING *',
    [name, description || null]
  );
  log(`stall created: "${name}" (id ${rows[0].id}), closed until the vendor opens it`);
  res.status(201).json(toVendor(rows[0]));
});

// Undo for a stall that was created a moment ago but whose vendor account could not be saved.
// Refuses to delete a stall that already has menu items.
app.delete('/internal/vendors/:id', async (req, res) => {
  const id = toId(req.params.id);
  const { rowCount } = await db.query(
    'DELETE FROM menu.vendors v WHERE v.id = $1 AND NOT EXISTS (SELECT 1 FROM menu.items i WHERE i.vendor_id = v.id)',
    [id]
  );
  if (!rowCount) throw new HttpError(409, 'Stall not found, or it already has menu items');
  log(`stall ${id} removed (vendor account creation was rolled back)`);
  res.json({ deleted: true });
});

function readQtyList(items) {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'items must be a non-empty array');
  const merged = new Map();
  for (const it of items) {
    const itemId = toId(it?.itemId, 'itemId');
    const qty = Number(it?.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) throw new HttpError(400, 'qty must be a whole number from 1 to 50');
    merged.set(itemId, (merged.get(itemId) || 0) + qty);
  }
  // Sorted ids = consistent row-lock order, so concurrent reservations cannot deadlock.
  return [...merged.entries()].sort((a, b) => a[0] - b[0]).map(([itemId, qty]) => ({ itemId, qty }));
}

app.post('/internal/reserve', async (req, res) => {
  const vendorId = toId(req.body.vendorId, 'vendorId');
  const items = readQtyList(req.body.items);

  const result = await withTransaction(db, async (c) => {
    const { rows: vrows } = await c.query('SELECT id, name, is_open FROM menu.vendors WHERE id = $1 FOR SHARE', [vendorId]);
    if (!vrows.length) throw new HttpError(404, 'Vendor not found');
    if (!vrows[0].is_open) throw new HttpError(409, 'Vendor is closed');

    const reserved = [];
    for (const { itemId, qty } of items) {
      const { rows } = await c.query(
        `UPDATE menu.items SET stock = stock - $2
          WHERE id = $1 AND vendor_id = $3 AND stock >= $2 AND is_available
          RETURNING id, name, price, prep_minutes, stock`,
        [itemId, qty, vendorId]
      );
      if (!rows.length) {
        const { rows: info } = await c.query('SELECT name, vendor_id, stock, is_available FROM menu.items WHERE id = $1', [itemId]);
        if (!info.length || info[0].vendor_id !== vendorId) throw new HttpError(400, `Item ${itemId} is not on this vendor's menu`);
        const it = info[0];
        if (!it.is_available || it.stock <= 0) throw new HttpError(409, `${it.name} is out of stock`);
        throw new HttpError(409, `Not enough ${it.name} left (only ${it.stock} remaining)`);
      }
      const r = rows[0];
      reserved.push({ itemId: r.id, name: r.name, price: r.price, qty, prepMinutes: r.prep_minutes, stockLeft: r.stock });
    }
    return { vendor: { id: vrows[0].id, name: vrows[0].name }, items: reserved };
  });

  log(`reserved for vendor ${vendorId}: ${result.items.map((i) => `${i.qty}x ${i.name} (left ${i.stockLeft})`).join(', ')}`);
  res.json(result);
});

app.post('/internal/release', async (req, res) => {
  const items = readQtyList(req.body.items);
  await withTransaction(db, async (c) => {
    for (const { itemId, qty } of items) {
      await c.query('UPDATE menu.items SET stock = stock + $2 WHERE id = $1', [itemId, qty]);
    }
  });
  log(`released stock: ${items.map((i) => `${i.qty}x item ${i.itemId}`).join(', ')}`);
  res.json({ released: items.length });
});

app.get('/internal/items', async (req, res) => {
  const { rows } = await db.query(
    `SELECT i.id, i.vendor_id, i.name, i.price, i.prep_minutes, i.stock, i.is_available, v.name AS vendor_name
       FROM menu.items i JOIN menu.vendors v ON v.id = i.vendor_id ORDER BY i.id`
  );
  res.json(rows.map((r) => ({ ...toItem(r), vendorName: r.vendor_name })));
});

startService(app, NAME, config.ports.menu);
