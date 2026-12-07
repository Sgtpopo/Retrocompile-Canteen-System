// End-to-end acceptance test with real HTTP calls through the gateway.
//
//   npm run smoke
//
// - If the system is NOT running, this script starts all 7 processes itself, runs every check
//   (including the fault-tolerance checks that stop/restart Notification and Queue), then stops them.
// - If `npm start` is already running, it runs every check except the fault-tolerance ones.
//
// Test fixtures (Maria's strikes, Pancit Canton stock, the "time travel" for the unclaimed job)
// are set directly in Postgres; everything under test goes through the public HTTP APIs.
const path = require('path');
const { spawn } = require('child_process');
const { Client } = require('pg');
const config = require('../shared/config');

const ROOT = path.join(__dirname, '..');
const BASE = `http://localhost:${config.ports.gateway}`;
const PROCS = {
  gateway: 'gateway/index.js',
  auth: 'services/auth/index.js',
  menu: 'services/menu/index.js',
  order: 'services/order/index.js',
  queue: 'services/queue/index.js',
  notify: 'services/notification/index.js',
  report: 'services/reporting/index.js',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const children = {};
const logs = {};

// ---------- tiny test harness ----------
async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true });
    console.log(`  \x1b[32mPASS\x1b[0m ${name}${detail ? `  \x1b[90m(${detail})\x1b[0m` : ''}`);
  } catch (err) {
    results.push({ name, ok: false, error: err.message });
    console.log(`  \x1b[31mFAIL\x1b[0m ${name}\n       ${err.message}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function section(title) {
  console.log(`\n\x1b[1m${title}\x1b[0m`);
}

async function http(method, p, { token, body, raw, base = BASE } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(raw ? p : `${base}/api${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
async function ok(method, p, opts) {
  const r = await http(method, p, opts);
  if (r.status >= 400) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}

async function login(email, password) {
  return (await ok('POST', '/auth/login', { body: { email, password } }));
}

// SSE client built on fetch streaming (works in Node without extra packages).
function openStream(token, base = BASE) {
  const ac = new AbortController();
  const events = [];
  const ready = (async () => {
    const res = await fetch(`${base}/api/notify/stream?token=${encodeURIComponent(token)}`, { signal: ac.signal });
    if (!res.ok) throw new Error(`stream -> ${res.status}`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = chunk.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
            if (data) events.push(JSON.parse(data));
          }
        }
      } catch { /* aborted */ }
    })();
  })();
  return {
    events,
    ready,
    close: () => ac.abort(),
    async waitFor(pred, ms = 5000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const hit = events.find(pred);
        if (hit) return hit;
        await sleep(100);
      }
      throw new Error(`no matching SSE event within ${ms} ms (got: ${events.map((e) => e.title).join(', ') || 'none'})`);
    },
  };
}

// ---------- process control (self-hosted mode) ----------
function startProc(key) {
  logs[key] = logs[key] || '';
  const child = spawn(process.execPath, [PROCS[key]], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { logs[key] += d; });
  child.stderr.on('data', (d) => { logs[key] += d; });
  children[key] = child;
}
function stopProc(key) {
  children[key]?.kill();
  delete children[key];
}
async function health() {
  try {
    return await ok('GET', '/health');
  } catch {
    return null;
  }
}
async function waitHealth(pred, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const h = await health();
    if (h && pred(h)) return h;
    await sleep(300);
  }
  throw new Error('timed out waiting for service health');
}
const statusOf = (h, key) => h.find((s) => s.service === key)?.status;

// ---------- main ----------
async function main() {
  const db = new Client({ connectionString: config.DATABASE_URL });
  await db.connect();

  let selfHosted = false;
  if (!(await health())) {
    selfHosted = true;
    console.log('System not running: starting all 7 processes for the test…');
    for (const key of Object.keys(PROCS)) startProc(key);
    await waitHealth((h) => h.every((s) => s.status === 'up'));
  } else {
    console.log('Using the already running system (fault-tolerance checks need a self-started system and will be skipped).');
  }

  // Fixtures: make the run repeatable.
  await db.query(`UPDATE auth.users SET strikes = 2, blocked_until = NULL WHERE email = 'maria@canteen.test'`);
  await db.query(`UPDATE auth.users SET strikes = 0, blocked_until = NULL WHERE email = 'juan@canteen.test'`);
  await db.query(`UPDATE menu.items SET stock = 2, is_available = true WHERE name = 'Pancit Canton'`);
  await db.query(`UPDATE menu.vendors SET is_open = (name <> 'Café Kape')`);

  const streams = [];
  try {
    section('Startup and docs');
    await check('/api/health shows six services up', async () => {
      const h = await ok('GET', '/health');
      assert(h.length === 6, `expected 6 services, got ${h.length}`);
      const down = h.filter((s) => s.status !== 'up');
      assert(!down.length, `down: ${down.map((s) => s.service).join(', ')}`);
      return h.map((s) => `${s.service} ${s.ms}ms`).join(', ');
    });
    await check('All six /docs pages load and list their endpoints', async () => {
      const counts = [];
      for (const key of ['auth', 'menu', 'order', 'queue', 'notify', 'report']) {
        const base = config.urls[key];
        const page = await fetch(`${base}/docs/`);
        assert(page.ok && (await page.text()).includes('swagger-ui'), `${key} /docs did not load`);
        const spec = await (await fetch(`${base}/openapi.json`)).json();
        const n = Object.keys(spec.paths).length;
        assert(n >= 5, `${key} lists only ${n} paths`);
        counts.push(`${key}:${n}`);
      }
      return counts.join(' ');
    });
    await check('Internal endpoints reject calls without X-Service-Key', async () => {
      const r = await fetch(`${config.urls.auth}/internal/users/1/status`);
      assert(r.status === 401, `expected 401, got ${r.status}`);
    });

    const admin = await login('admin@canteen.test', 'admin123');
    const nena = await login('nena@canteen.test', 'vendor123');
    const juan = await login('juan@canteen.test', 'student123');
    const maria = await login('maria@canteen.test', 'student123');
    const items = await ok('GET', '/menu/vendors/1/items', { token: juan.token });
    const item = (name) => items.find((i) => i.name === name);

    const nenaStream = openStream(nena.token);
    const juanStream = openStream(juan.token);
    const mariaStream = openStream(maria.token);
    streams.push(nenaStream, juanStream, mariaStream);
    await Promise.all(streams.map((s) => s.ready));

    section('Happy path');
    let order;
    await check('Juan orders Adobo + Extra Rice and gets a queue number and ETA', async () => {
      order = await ok('POST', '/orders', {
        token: juan.token,
        body: { vendorId: 1, items: [{ itemId: item('Chicken Adobo Rice Meal').id, qty: 1 }, { itemId: item('Extra Rice').id, qty: 1 }], note: 'Smoke test' },
      });
      assert(order.status === 'PLACED', `status ${order.status}`);
      assert(Number.isInteger(order.queueNumber), 'no queue number');
      assert(Number.isInteger(order.etaMinutes) && order.etaMinutes >= 5, `bad ETA ${order.etaMinutes}`);
      assert(order.total === 80, `total ${order.total}`);
      return `#${order.queueNumber}, ETA ${order.etaMinutes} min, ₱${order.total}`;
    });
    await check('Vendor receives the new order live over SSE (no refresh)', async () => {
      const ev = await nenaStream.waitFor((e) => e.orderId === order.id && /New order/.test(e.title));
      const board = await ok('GET', '/orders/vendor', { token: nena.token });
      assert(board.some((o) => o.id === order.id && o.status === 'PLACED'), 'order not on vendor board');
      return ev.message;
    });
    await check('Queue API reports position and ETA for the order', async () => {
      const q = await ok('GET', `/queue/order/${order.id}`, { token: juan.token });
      assert(q.queueNumber === order.queueNumber && q.status === 'WAITING', JSON.stringify(q));
      return `position ${q.position}, ETA ${q.etaMinutes} min`;
    });
    await check('Vendor moves it ACCEPTED -> PREPARING -> READY; student gets a live READY toast', async () => {
      for (const status of ['ACCEPTED', 'PREPARING', 'READY']) {
        const o = await ok('PATCH', `/orders/${order.id}/status`, { token: nena.token, body: { status } });
        assert(o.status === status, `expected ${status}, got ${o.status}`);
      }
      const ev = await juanStream.waitFor((e) => e.orderId === order.id && /READY/.test(e.message));
      const mine = await ok('GET', '/orders/mine', { token: juan.token });
      assert(mine.find((o) => o.id === order.id).status === 'READY', 'student does not see READY');
      const q = await ok('GET', `/queue/vendor/1`, { token: juan.token });
      assert(q.nowServing.includes(order.queueNumber), 'not in nowServing');
      return ev.message;
    });
    await check('Invalid transition returns 409', async () => {
      const r = await http('PATCH', `/orders/${order.id}/status`, { token: nena.token, body: { status: 'ACCEPTED' } });
      assert(r.status === 409, `expected 409, got ${r.status}`);
      return r.data.error;
    });
    await check('Vendor marks CLAIMED and it shows in today\'s sales', async () => {
      const before = await ok('GET', '/reports/sales', { token: nena.token });
      const o = await ok('PATCH', `/orders/${order.id}/status`, { token: nena.token, body: { status: 'CLAIMED' } });
      assert(o.status === 'CLAIMED', o.status);
      const after = await ok('GET', '/reports/sales', { token: nena.token });
      assert(after.claimedOrders === before.claimedOrders + 1, 'claimed count did not go up');
      assert(Math.abs(after.totalSales - before.totalSales - 80) < 0.001, `sales ${before.totalSales} -> ${after.totalSales}`);
      const summary = await ok('GET', '/reports/summary', { token: admin.token });
      assert(summary.sales.vendors.length >= 2 && summary.topItems.length && summary.peakHours.hours.length, 'summary incomplete');
      return `₱${before.totalSales} -> ₱${after.totalSales}`;
    });
    await check('Vendors cannot manage another stall (403)', async () => {
      const r = await http('PATCH', '/menu/vendors/2', { token: nena.token, body: { is_open: false } });
      assert(r.status === 403, `expected 403, got ${r.status}`);
    });

    section('Edge cases');
    await check('Race: two students order the last 2 Pancit Canton at once, one gets 409', async () => {
      const body = { vendorId: 1, items: [{ itemId: item('Pancit Canton').id, qty: 2 }] };
      const [a, b] = await Promise.all([
        http('POST', '/orders', { token: juan.token, body }),
        http('POST', '/orders', { token: maria.token, body }),
      ]);
      const statuses = [a.status, b.status].sort();
      assert(statuses[0] === 201 && statuses[1] === 409, `got ${a.status} and ${b.status}`);
      const loser = a.status === 409 ? a : b;
      const winner = a.status === 201 ? a : b;
      assert(loser.data.error === 'Pancit Canton is out of stock', `message: ${loser.data.error}`);
      // Cancelling releases the stock back to the menu.
      const winnerToken = winner === a ? juan.token : maria.token;
      await ok('POST', `/orders/${winner.data.id}/cancel`, { token: winnerToken });
      const after = await ok('GET', '/menu/vendors/1/items', { token: juan.token });
      assert(after.find((i) => i.name === 'Pancit Canton').stock === 2, 'stock not released after cancel');
      return `"${loser.data.error}"; winner cancelled, stock back to 2`;
    });
    await check('Student cannot cancel an order that is no longer PLACED (409)', async () => {
      const r = await http('POST', `/orders/${order.id}/cancel`, { token: juan.token });
      assert(r.status === 409, `expected 409, got ${r.status}`);
    });
    await check('Ordering from Café Kape fails with "Vendor is closed"', async () => {
      const r = await http('POST', '/orders', { token: juan.token, body: { vendorId: 3, items: [{ itemId: 11, qty: 1 }] } });
      assert(r.status === 409 && r.data.error === 'Vendor is closed', `${r.status} ${JSON.stringify(r.data)}`);
      return r.data.error;
    });
    await check('Sold out mid-rush: is_available=false makes new orders 409', async () => {
      const it = item('Tapsilog');
      await ok('PATCH', `/menu/items/${it.id}`, { token: nena.token, body: { is_available: false } });
      const r = await http('POST', '/orders', { token: juan.token, body: { vendorId: 1, items: [{ itemId: it.id, qty: 1 }] } });
      await ok('PATCH', `/menu/items/${it.id}`, { token: nena.token, body: { is_available: true } });
      assert(r.status === 409, `expected 409, got ${r.status}`);
      return r.data.error;
    });

    section('No-show policy');
    let mOrder;
    await check('Maria\'s READY order becomes UNCLAIMED, she gets a strike notification and is blocked', async () => {
      mOrder = await ok('POST', '/orders', { token: maria.token, body: { vendorId: 2, items: [{ itemId: 9, qty: 1 }] } });
      const kuya = await login('kuya@canteen.test', 'vendor123');
      for (const status of ['ACCEPTED', 'PREPARING', 'READY']) {
        await ok('PATCH', `/orders/${mOrder.id}/status`, { token: kuya.token, body: { status } });
      }
      // Fixture: pretend the order has been READY for longer than UNCLAIMED_AFTER_MINUTES.
      await db.query(`UPDATE orders.orders SET ready_at = now() - interval '10 minutes' WHERE id = $1`, [mOrder.id]);
      const ev = await mariaStream.waitFor((e) => e.orderId === mOrder.id && /strike/i.test(e.message), 40000);
      const o = await ok('GET', `/orders/${mOrder.id}`, { token: maria.token });
      assert(o.status === 'UNCLAIMED', `status ${o.status}`);
      const me = await ok('GET', '/auth/me', { token: maria.token });
      assert(me.strikes === 3 && me.blocked, `strikes ${me.strikes}, blocked ${me.blocked}`);
      return ev.message;
    });
    await check('Maria\'s next order attempt is blocked with 403', async () => {
      const r = await http('POST', '/orders', { token: maria.token, body: { vendorId: 2, items: [{ itemId: 9, qty: 1 }] } });
      assert(r.status === 403 && /blocked/i.test(r.data.error), `${r.status} ${JSON.stringify(r.data)}`);
      return r.data.error;
    });
    await check('Admin unblocks Maria and she can order again', async () => {
      const users = await ok('GET', '/auth/users', { token: admin.token });
      const m = users.find((u) => u.email === 'maria@canteen.test');
      assert(m.blocked, 'admin list does not show Maria as blocked');
      const u = await ok('POST', `/auth/users/${m.id}/unblock`, { token: admin.token });
      assert(!u.blocked && u.strikes === 0, 'not unblocked');
      const o = await ok('POST', '/orders', { token: maria.token, body: { vendorId: 2, items: [{ itemId: 9, qty: 1 }] } });
      const kuya = await login('kuya@canteen.test', 'vendor123');
      const rej = await ok('PATCH', `/orders/${o.id}/status`, { token: kuya.token, body: { status: 'CANCELLED', reason: 'Smoke test cleanup' } });
      assert(rej.status === 'CANCELLED' && rej.cancelReason === 'Smoke test cleanup', 'vendor reject failed');
      return `order #${o.queueNumber} placed, then rejected by vendor for cleanup`;
    });

    section('Admin creates vendor accounts (Auth + Menu working together)');
    const stamp = Date.now();
    const newEmail = `smoke.vendor.${stamp}@canteen.test`;
    const stallCount = async () => (await ok('GET', '/menu/vendors', { token: admin.token })).length;
    let newVendor = null;
    await check('Admin creates a vendor account and its own stall, which starts closed', async () => {
      const r = await ok('POST', '/auth/users', {
        token: admin.token,
        body: { name: 'Smoke Vendor', email: newEmail, password: 'vendor123', stallName: `Smoke Test Stall ${stamp}`, stallDescription: 'Created by the smoke test' },
      });
      assert(r.user.role === 'vendor' && r.user.vendorId === r.stall.id, 'vendor user is not linked to the new stall');
      assert(r.stall.isOpen === false, 'new stall should start closed');
      newVendor = r;
      return `stall id ${r.stall.id}, user id ${r.user.id}`;
    });
    await check('The new vendor can sign in, add an item to their own stall, and open it', async () => {
      const v = await login(newEmail, 'vendor123');
      assert(v.user.vendorId === newVendor.stall.id, 'login did not return the new stall id');
      const item = await ok('POST', `/menu/vendors/${v.user.vendorId}/items`, { token: v.token, body: { name: 'Test Item', price: 10, stock: 5, prep_minutes: 1 } });
      const opened = await ok('PATCH', `/menu/vendors/${v.user.vendorId}`, { token: v.token, body: { is_open: true } });
      assert(item.vendorId === v.user.vendorId && opened.isOpen === true, 'vendor could not manage their stall');
      const other = await http('PATCH', '/menu/vendors/1', { token: v.token, body: { is_open: false } });
      assert(other.status === 403, `new vendor changed another stall: ${other.status}`);
    });
    await check('A duplicate email is rejected with 409 and creates no extra stall', async () => {
      const before = await stallCount();
      const r = await http('POST', '/auth/users', { token: admin.token, body: { name: 'Dup', email: newEmail, password: 'vendor123', stallName: 'Should Not Exist' } });
      assert(r.status === 409, `expected 409, got ${r.status}`);
      assert((await stallCount()) === before, 'a stall was left behind after the rejected request');
    });
    await check('Bad input is rejected with 400 and creates nothing', async () => {
      const before = await stallCount();
      const base = { name: 'Bad', email: `smoke.bad.${stamp}@canteen.test`, password: 'vendor123', stallName: 'Bad Stall' };
      for (const [label, patch] of [['short password', { password: '123' }], ['no stall name', { stallName: '' }], ['bad email', { email: 'nope' }]]) {
        const r = await http('POST', '/auth/users', { token: admin.token, body: { ...base, ...patch } });
        assert(r.status === 400, `${label}: expected 400, got ${r.status}`);
      }
      assert((await stallCount()) === before, 'a stall was created for invalid input');
    });
    await check('Only admins can create vendor accounts (students and vendors get 403)', async () => {
      const kuya = await login('kuya@canteen.test', 'vendor123');
      const body = { name: 'X', email: `smoke.x.${stamp}@canteen.test`, password: 'vendor123', stallName: 'X Stall' };
      for (const [who, token] of [['student', juan.token], ['vendor', kuya.token]]) {
        const r = await http('POST', '/auth/users', { token, body });
        assert(r.status === 403, `${who}: expected 403, got ${r.status}`);
      }
      const anon = await http('POST', '/auth/users', { body });
      assert(anon.status === 401, `no token: expected 401, got ${anon.status}`);
    });
    await check('The internal stall endpoints refuse calls without the service key', async () => {
      const direct = await fetch(`${config.urls.menu}/internal/vendors`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Nope' }) });
      assert(direct.status === 401, `expected 401, got ${direct.status}`);
    });

    section('External client: TindaPOS (separate app, talks to the system only over HTTP)');
    const POS_PORT = 5059;
    const POS = `http://localhost:${POS_PORT}`;
    let pos = null;
    let posLog = '';
    try {
      pos = spawn(process.execPath, ['pos/server.js'], {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, POS_PORT: String(POS_PORT), CANTEEN_API_URL: BASE },
      });
      pos.stdout.on('data', (d) => { posLog += d; });
      pos.stderr.on('data', (d) => { posLog += d; });
      for (let i = 0; i < 40 && !posLog.includes('running on'); i++) await sleep(100);

      await check('TindaPOS shares no code or database with the system', async () => {
        const fs = require('fs');
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'pos/package.json'), 'utf8'));
        assert(!pkg.dependencies || !Object.keys(pkg.dependencies).length, 'pos has npm dependencies');
        const files = ['pos/server.js', 'pos/public/pos.js'].map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8'));
        const requires = [...files[0].matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]);
        assert(requires.every((r) => ['http', 'https', 'fs', 'path'].includes(r)), `unexpected requires: ${requires}`);
        assert(!files.join('').match(/shared\/|services\/|DATABASE_URL|\bpg\b/), 'pos references system internals');
        const cfg = await (await fetch(`${POS}/pos-config`)).json();
        return `only Node built-ins; only knows ${cfg.canteenApiUrl}`;
      });

      const kuyaPos = await ok('POST', '/auth/login', { base: POS, body: { email: 'kuya@canteen.test', password: 'vendor123' } });
      const posFeed = openStream(kuyaPos.token, POS);
      streams.push(posFeed);
      await posFeed.ready;
      const kuyaItems = () => ok('GET', '/menu/vendors/2/items', { token: juan.token }); // read via Pila's own client path
      const turonId = (await kuyaItems()).find((i) => i.name === 'Turon').id;

      await check('POS counter sale reserves stock in Menu API and records a WALKIN sale in Order API', async () => {
        const before = (await kuyaItems()).find((i) => i.id === turonId).stock;
        const sale = await ok('POST', '/orders/walk-in', { base: POS, token: kuyaPos.token, body: { items: [{ itemId: turonId, qty: 2 }], paymentMethod: 'CASH' } });
        assert(sale.status === 'CLAIMED' && sale.channel === 'WALKIN' && sale.total === 40, JSON.stringify(sale));
        const after = (await kuyaItems()).find((i) => i.id === turonId).stock;
        assert(after === before - 2, `stock ${before} -> ${after}`);
        await posFeed.waitFor((e) => e.orderId === sale.id && e.title === 'Counter sale');
        return `sale #${sale.id} ₱${sale.total}; Turon stock ${before} -> ${after} as seen by the student app; POS got the SSE event`;
      });
      await check('POS sales appear in the Reporting API and on the admin dashboard data', async () => {
        const s = await ok('GET', '/reports/sales', { token: admin.token });
        assert(s.walkInOrders >= 1 && s.walkInSales >= 40, JSON.stringify(s));
        return `walk-in ₱${s.walkInSales} (${s.walkInOrders}) of ₱${s.totalSales} total`;
      });
      await check('POS gets the same 409 rules as the student app (no overselling)', async () => {
        const halo = (await kuyaItems()).find((i) => i.name === 'Halo-Halo');
        const r = await http('POST', '/orders/walk-in', { base: POS, token: kuyaPos.token, body: { items: [{ itemId: halo.id, qty: halo.stock + 1 }] } });
        assert(r.status === 409, `expected 409, got ${r.status}`);
        return r.data.error;
      });
      await check('Only stall accounts may record counter sales (student token -> 403)', async () => {
        const r = await http('POST', '/orders/walk-in', { base: POS, token: juan.token, body: { items: [{ itemId: turonId, qty: 1 }] } });
        assert(r.status === 403, `expected 403, got ${r.status}`);
      });
      await check('Student pre-order is claimed and paid at the POS (GCash)', async () => {
        const o = await ok('POST', '/orders', { token: juan.token, body: { vendorId: 2, items: [{ itemId: turonId, qty: 1 }] } });
        await posFeed.waitFor((e) => e.orderId === o.id && /New order/.test(e.title));
        for (const status of ['ACCEPTED', 'PREPARING', 'READY']) {
          await ok('PATCH', `/orders/${o.id}/status`, { base: POS, token: kuyaPos.token, body: { status } });
        }
        const claimed = await ok('PATCH', `/orders/${o.id}/status`, { base: POS, token: kuyaPos.token, body: { status: 'CLAIMED', paymentMethod: 'GCASH' } });
        assert(claimed.status === 'CLAIMED' && claimed.paymentMethod === 'GCASH', JSON.stringify(claimed));
        await juanStream.waitFor((e) => e.orderId === o.id && /claimed/i.test(e.message));
        return `#${o.queueNumber}: POS saw it live, claimed it; Juan's app got the notification`;
      });
      if (selfHosted) {
        await check('Gateway log shows the POS as a named external client', async () => {
          assert((logs.gateway || '').includes('TindaPOS/1.0 -> POST /api/orders/walk-in'), 'gateway did not log the POS client');
          return 'TindaPOS/1.0 -> POST /api/orders/walk-in => Order API 201';
        });
      }
    } finally {
      pos?.kill();
    }

    section('Fault tolerance');
    if (!selfHosted) {
      console.log('  \x1b[33mSKIP\x1b[0m stop `npm start` and run `npm run smoke` again to include these checks');
    } else {
      await check('Notification down: health shows it red and ordering still works', async () => {
        stopProc('notify');
        await waitHealth((h) => statusOf(h, 'notify') === 'down');
        const o = await ok('POST', '/orders', { token: juan.token, body: { vendorId: 2, items: [{ itemId: 6, qty: 1 }] } });
        assert(o.status === 'PLACED' && o.queueNumber, 'order failed');
        await ok('POST', `/orders/${o.id}/cancel`, { token: juan.token });
        startProc('notify');
        await waitHealth((h) => statusOf(h, 'notify') === 'up');
        return `order #${o.queueNumber} placed while notify was down; notify restarted`;
      });
      await check('Queue down: ordering returns a clear 503 and no stock is lost', async () => {
        const before = (await ok('GET', '/menu/vendors/1/items', { token: juan.token })).find((i) => i.name === 'Chicken Adobo Rice Meal').stock;
        stopProc('queue');
        await waitHealth((h) => statusOf(h, 'queue') === 'down');
        const r = await http('POST', '/orders', { token: juan.token, body: { vendorId: 1, items: [{ itemId: item('Chicken Adobo Rice Meal').id, qty: 2 }] } });
        const after = (await ok('GET', '/menu/vendors/1/items', { token: juan.token })).find((i) => i.name === 'Chicken Adobo Rice Meal').stock;
        startProc('queue');
        await waitHealth((h) => statusOf(h, 'queue') === 'up');
        assert(r.status === 503, `expected 503, got ${r.status}`);
        assert(before === after, `stock changed ${before} -> ${after}`);
        const orphan = await db.query(`SELECT count(*)::int AS n FROM orders.orders WHERE queue_number IS NULL AND channel = 'PREORDER'`);
        assert(orphan.rows[0].n === 0, 'an order without a queue number was left behind');
        return `"${r.data.error}" stock stayed at ${after}`;
      });
      await check('Order service logs show each integration step with service names', async () => {
        const log = logs.order || '';
        for (const s of ['-> AUTH', '-> MENU', '-> QUEUE', '-> NOTIFY', '!! NOTIFY failed', 'x  QUEUE']) {
          assert(log.includes(s), `log is missing "${s}"`);
        }
        return 'AUTH, MENU, QUEUE, NOTIFY hops and both failure paths logged';
      });
    }
  } finally {
    for (const s of streams) s.close();
    // Restore demo fixtures.
    await db.query(`UPDATE auth.users SET strikes = 2, blocked_until = NULL WHERE email = 'maria@canteen.test'`);
    await db.query(`UPDATE menu.items SET stock = 2 WHERE name = 'Pancit Canton'`);
    await db.query(`DELETE FROM auth.users WHERE email LIKE 'smoke.%@canteen.test'`);
    await db.query(`DELETE FROM menu.vendors WHERE name LIKE 'Smoke Test Stall %'`);
    await db.end();
    if (selfHosted) for (const key of Object.keys(children)) stopProc(key);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length && selfHosted) {
    console.log('\n--- order service log (tail) ---\n' + (logs.order || '').split('\n').slice(-40).join('\n'));
  }
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error('Smoke test crashed:', err);
  for (const key of Object.keys(children)) stopProc(key);
  process.exit(1);
});
