// Reporting API (port 4006): owns no tables. Pulls data from Order + Menu over HTTP and aggregates.
const path = require('path');
const config = require('../../shared/config');
const { HttpError, toId } = require('../../shared/errors');
const { requireAuth } = require('../../shared/auth');
const { callService } = require('../../shared/http');
const { manilaDate, manilaHour, isValidDate, dayRange } = require('../../shared/time');
const { createService, startService, log } = require('../../shared/service');

const NAME = 'report';
const app = createService(NAME, path.join(__dirname, 'openapi.yaml'));

const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

async function loadData(req) {
  const date = req.query.date ? String(req.query.date) : manilaDate();
  if (!isValidDate(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
  let vendorId = null;
  if (req.user.role === 'vendor') {
    vendorId = req.user.vendorId;
    if (!vendorId) throw new HttpError(403, 'Your account is not linked to a stall');
  } else if (req.query.vendorId) {
    vendorId = toId(req.query.vendorId, 'vendorId');
  }

  const { from, to } = dayRange(date);
  const qs = new URLSearchParams({ from, to });
  if (vendorId) qs.set('vendorId', String(vendorId));

  const [orders, items] = await Promise.all([
    callService(config.urls.order, `/internal/orders?${qs}`, { service: 'Order' }),
    callService(config.urls.menu, '/internal/items', { service: 'Menu' }),
  ]);
  log(`${req.path} for ${req.user.name} (${vendorId ? `vendor ${vendorId}` : 'all vendors'}, ${date}): ${orders.length} orders, ${items.length} items via Order + Menu APIs`);

  // Vendor list comes from Menu (so stalls with zero sales still show), plus any names seen on orders.
  const vendors = new Map();
  for (const it of items) if (!vendorId || it.vendorId === vendorId) vendors.set(it.vendorId, it.vendorName);
  for (const o of orders) if (!vendors.has(o.vendorId)) vendors.set(o.vendorId, o.vendorName);

  return { date, vendorId, orders, items, vendors };
}

function perVendor(d, fn) {
  return [...d.vendors.entries()].map(([vendorId, vendorName]) => ({
    vendorId,
    vendorName,
    ...fn(d.orders.filter((o) => o.vendorId === vendorId)),
  }));
}

function sales(d) {
  const calc = (orders) => {
    const claimed = orders.filter((o) => o.status === 'CLAIMED');
    const sum = (list) => round(list.reduce((s, o) => s + o.total, 0));
    const walkIns = claimed.filter((o) => o.channel === 'WALKIN');
    return {
      totalSales: sum(claimed),
      claimedOrders: claimed.length,
      totalOrders: orders.filter((o) => o.status !== 'CANCELLED').length,
      preOrderSales: sum(claimed.filter((o) => o.channel !== 'WALKIN')),
      walkInSales: sum(walkIns),
      walkInOrders: walkIns.length,
    };
  };
  const vendors = perVendor(d, calc).sort((a, b) => b.totalSales - a.totalSales);
  return { vendors, ...calc(d.orders) };
}

function topItems(d) {
  const menu = new Map(d.items.map((i) => [i.id, i]));
  const agg = new Map();
  for (const o of d.orders.filter((x) => x.status === 'CLAIMED')) {
    for (const it of o.items) {
      const cur = agg.get(it.itemId) || {
        itemId: it.itemId,
        name: menu.get(it.itemId)?.name || it.name,
        vendorId: o.vendorId,
        vendorName: menu.get(it.itemId)?.vendorName || o.vendorName,
        qty: 0,
        revenue: 0,
      };
      cur.qty += it.qty;
      cur.revenue = round(cur.revenue + it.qty * it.price);
      agg.set(it.itemId, cur);
    }
  }
  return [...agg.values()].sort((a, b) => b.qty - a.qty || b.revenue - a.revenue).slice(0, 5);
}

function waitTimes(d) {
  const calc = (orders) => {
    const waits = orders.filter((o) => o.readyAt).map((o) => (new Date(o.readyAt) - new Date(o.placedAt)) / 60000);
    return { avgWaitMinutes: waits.length ? round(waits.reduce((a, b) => a + b, 0) / waits.length, 1) : null, orders: waits.length };
  };
  return { vendors: perVendor(d, calc), overall: calc(d.orders) };
}

function peakHours(d) {
  const counts = new Map();
  for (const o of d.orders.filter((x) => x.status !== 'CANCELLED')) {
    const h = manilaHour(o.placedAt);
    counts.set(h, (counts.get(h) || 0) + 1);
  }
  const seen = [...counts.keys()];
  const start = Math.min(7, ...seen);
  const end = Math.max(19, ...seen);
  const hours = [];
  for (let h = start; h <= end; h++) {
    const label = `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}`;
    hours.push({ hour: h, label, orders: counts.get(h) || 0 });
  }
  const peak = hours.reduce((best, h) => (h.orders > (best?.orders || 0) ? h : best), null);
  return { hours, peakHour: peak ? peak.label : null };
}

function unclaimedRate(d) {
  // No-show rate is about pre-orders only; counter sales are always paid on the spot.
  const calc = (all) => {
    const orders = all.filter((o) => o.channel !== 'WALKIN');
    const claimed = orders.filter((o) => o.status === 'CLAIMED').length;
    const unclaimed = orders.filter((o) => o.status === 'UNCLAIMED').length;
    return { claimed, unclaimed, rate: claimed + unclaimed ? round(unclaimed / (claimed + unclaimed), 4) : 0 };
  };
  return { vendors: perVendor(d, calc), overall: calc(d.orders) };
}

const auth = requireAuth('vendor', 'admin');
const meta = (d) => ({ date: d.date, scope: d.vendorId ? { vendorId: d.vendorId, vendorName: d.vendors.get(d.vendorId) } : 'all' });

app.get('/sales', auth, async (req, res) => {
  const d = await loadData(req);
  res.json({ ...meta(d), ...sales(d) });
});
app.get('/top-items', auth, async (req, res) => {
  const d = await loadData(req);
  res.json({ ...meta(d), items: topItems(d) });
});
app.get('/wait-times', auth, async (req, res) => {
  const d = await loadData(req);
  res.json({ ...meta(d), ...waitTimes(d) });
});
app.get('/peak-hours', auth, async (req, res) => {
  const d = await loadData(req);
  res.json({ ...meta(d), ...peakHours(d) });
});
app.get('/unclaimed-rate', auth, async (req, res) => {
  const d = await loadData(req);
  res.json({ ...meta(d), ...unclaimedRate(d) });
});
app.get('/summary', auth, async (req, res) => {
  const d = await loadData(req);
  res.json({
    ...meta(d),
    sales: sales(d),
    topItems: topItems(d),
    waitTimes: waitTimes(d),
    peakHours: peakHours(d),
    unclaimedRate: unclaimedRate(d),
  });
});

startService(app, NAME, config.ports.report);
