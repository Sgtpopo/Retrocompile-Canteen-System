// TindaPOS client. Every piece of data here comes from the Pila canteen system's public APIs:
//   Auth (login) · Vendor & Menu (store, items, stock, open/closed) · Order (walk-in sales, claims,
//   today's orders) · Notification (live pre-order feed over SSE) · Reporting (daily totals) · Gateway health.
// TindaPOS stores nothing itself except the cashier's session token in this browser.
(() => {
  const KEY = 'tindapos.session';
  const S = {
    token: null, user: null, vendor: null, items: [], orders: [], tab: 'sell',
    cart: new Map(), sale: { pay: 'CASH', tendered: '', customer: '' }, receipt: null,   // counter sale
    sel: null, claimPay: 'CASH', claimReceipt: null,                                     // pickup
    feed: [], live: false, es: null, timers: [],
  };
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const peso = (n) => {
    const v = Number(n || 0);
    return `₱${v.toLocaleString('en-PH', Number.isInteger(v) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };
  const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' }) : '');
  const ref = (o) => (o.channel === 'WALKIN' ? `TP-${String(o.id).padStart(5, '0')}` : `#${o.queueNumber}`);
  const itemLine = (o) => o.items.map((i) => `${i.qty}× ${i.name}`).join(' · ');

  // ---------- API client ----------
  async function api(path, { method = 'GET', body } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (S.token) headers.Authorization = `Bearer ${S.token}`;
    let res;
    try {
      res = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw Object.assign(new Error('TindaPOS server is not responding'), { status: 0 });
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (res.status === 401 && S.token) logout('Session expired. Please sign in again.');
    if (!res.ok) throw Object.assign(new Error(data?.error || `Request failed (${res.status})`), { status: res.status });
    return data;
  }

  function toast(title, msg = '', kind = '') {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.innerHTML = `<b>${esc(title)}</b>${msg ? esc(msg) : ''}`;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), 5000);
  }

  // ---------- session ----------
  function saveSession() { try { sessionStorage.setItem(KEY, JSON.stringify({ token: S.token, user: S.user })); } catch { /* ignore */ } }
  function loadSession() { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { return null; } }
  function logout(message) {
    try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
    S.es?.close();
    S.timers.forEach(clearInterval);
    Object.assign(S, { token: null, user: null, vendor: null, cart: new Map(), orders: [], receipt: null, claimReceipt: null, sel: null, feed: [], timers: [], live: false });
    $('#appView').hidden = true;
    $('#loginView').hidden = false;
    if (message) $('#loginError').textContent = message;
    checkConnection();
  }

  async function checkConnection() {
    const el = $('#loginConn');
    try {
      const cfg = await (await fetch('/pos-config')).json();
      const health = await api('/health');
      const up = health.filter((s) => s.status === 'up').length;
      el.className = `conn ${up === health.length ? 'ok' : 'bad'}`;
      el.textContent = `Canteen system at ${cfg.canteenApiUrl}: ${up}/${health.length} services up`;
    } catch {
      el.className = 'conn bad';
      el.textContent = 'Canteen system is not reachable';
    }
  }

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#loginError').textContent = '';
    try {
      const r = await api('/auth/login', { method: 'POST', body: { email: $('#email').value, password: $('#password').value } });
      if (r.user.role !== 'vendor' || !r.user.vendorId) throw new Error('TindaPOS is for stall accounts. Sign in with a vendor account.');
      S.token = r.token;
      S.user = r.user;
      saveSession();
      start();
    } catch (err) { $('#loginError').textContent = err.message; }
  });
  document.querySelectorAll('[data-fill]').forEach((b) => b.addEventListener('click', () => {
    $('#email').value = b.dataset.fill;
    $('#password').value = 'vendor123';
  }));
  $('#logoutBtn').addEventListener('click', () => logout());

  // ---------- start ----------
  async function start() {
    $('#loginView').hidden = true;
    $('#appView').hidden = false;
    showTab('sell');
    await Promise.all([loadStore(), loadItems(), loadOrders(), loadHealth()]);
    renderAll();
    connectFeed();
    S.timers.push(setInterval(loadItems, 10000), setInterval(loadOrders, 10000), setInterval(loadHealth, 10000));
  }

  async function loadStore() {
    try {
      const vendors = await api('/menu/vendors');
      S.vendor = vendors.find((v) => v.id === S.user.vendorId);
    } catch (err) { toast('Store info unavailable', err.message, 'bad'); return; }
    if (!S.vendor) return;
    $('#storeName').textContent = S.vendor.name;
    document.title = `TindaPOS · ${S.vendor.name}`;
    const sel = $('#stallSelect');
    sel.value = S.vendor.isOpen ? 'open' : 'closed';
    sel.classList.toggle('closed', !S.vendor.isOpen);
  }

  $('#stallSelect').addEventListener('change', async (e) => {
    if (!S.vendor) return;
    const open = e.target.value === 'open';
    try {
      S.vendor = await api(`/menu/vendors/${S.vendor.id}`, { method: 'PATCH', body: { is_open: open } });
      toast(open ? 'Stall opened' : 'Stall closed', open ? 'Pre-orders and counter sales are on.' : 'Students see the stall as closed.', 'ok');
    } catch (err) { toast('Could not change', err.message, 'bad'); }
    loadStore();
  });

  const SERVICE_LABEL = { auth: 'Auth', menu: 'Menu', order: 'Order', queue: 'Queue', notify: 'Notify', report: 'Reports' };
  async function loadHealth() {
    try {
      const h = await api('/health');
      $('#svcs').innerHTML = h.map((s) => `<span class="svc ${s.status === 'up' ? '' : 'down'}" title="${esc(s.name)} :${s.port}">${s.status === 'up' ? '✓' : '✕'} ${esc(SERVICE_LABEL[s.service] || s.service)}</span>`).join('');
      $('#online').textContent = `${h.filter((s) => s.status === 'up').length} / ${h.length} online`;
    } catch {
      $('#svcs').innerHTML = '<span class="svc down">✕ Gateway</span>';
      $('#online').textContent = '0 / 6 online';
    }
  }

  // ---------- tabs & page header ----------
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));
  function showTab(name) {
    S.tab = name;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    document.querySelectorAll('.pane').forEach((p) => { p.hidden = p.dataset.pane !== name; });
    if (name === 'today') loadToday();
    if (name === 'pickup') loadOrders();
    renderHead();
  }
  function renderHead() {
    let title = 'Counter sale';
    let sub = 'Ring up a walk-in sale using the same stock students see in Pila.';
    if (S.tab === 'sell' && S.receipt) {
      const names = S.receipt.order.items;
      title = 'Sale complete';
      sub = `Payment recorded. The updated ${names.length === 1 ? `${names[0].name} ` : ''}stock is available in Pila.`;
    } else if (S.tab === 'pickup') {
      title = S.claimReceipt ? 'Payment collected' : 'Pre-order pickup';
      sub = S.claimReceipt ? 'The order is marked claimed and paid in Pila.' : 'Collect payment at the counter after confirming the student’s ticket.';
    } else if (S.tab === 'today') {
      title = 'Today’s reading';
      sub = 'Sales and transactions for this stall today.';
    }
    $('#pageTitle').textContent = title;
    $('#pageSub').textContent = sub;
  }
  function renderAll() { renderItems(); renderSalePanel(); renderReading(); renderPickup(); renderHead(); }

  // ---------- COUNTER SALE ----------
  async function loadItems() {
    if (!S.user) return;
    try { S.items = await api(`/menu/vendors/${S.user.vendorId}/items`); } catch { return; }
    renderItems();
  }

  function renderItems() {
    $('#productGrid').innerHTML = S.items.map((it) => {
      const inCart = S.cart.get(it.id)?.qty || 0;
      const disabled = it.soldOut || inCart >= it.stock;
      const stock = it.soldOut ? 'Sold out' : `${it.stock} in stock`;
      return `<button class="tile" type="button" data-item="${it.id}" ${disabled ? 'disabled' : ''} aria-label="Add ${esc(it.name)}">
        <span class="top">${inCart ? `<span class="on">${inCart} on sale</span>` : '<span></span>'}<span class="plus" aria-hidden="true">+</span></span>
        <span class="nm">${esc(it.name)}</span>
        <span class="bottom"><span class="pr">${peso(it.price)}</span><span class="st ${!it.soldOut && it.stock <= 5 ? 'low' : ''}">${stock}</span></span>
      </button>`;
    }).join('') || '<div class="empty">No items on this stall’s menu yet.</div>';
  }

  $('#productGrid').addEventListener('click', (e) => {
    const tile = e.target.closest('[data-item]');
    if (!tile) return;
    if (S.receipt) S.receipt = null;                  // starting a new sale clears the receipt view
    const item = S.items.find((i) => i.id === Number(tile.dataset.item));
    const line = S.cart.get(item.id) || { item, qty: 0 };
    line.qty += 1;
    S.cart.set(item.id, line);
    renderItems(); renderSalePanel(); renderReading(); renderHead();
  });

  const cartTotal = () => [...S.cart.values()].reduce((s, l) => s + l.item.price * l.qty, 0);

  // Today's reading numbers come from today's claimed orders (Order API).
  function renderReading() {
    const paid = S.orders.filter((o) => o.status === 'CLAIMED');
    const sum = (fn) => paid.filter(fn).reduce((s, o) => s + o.total, 0);
    $('#reading').innerHTML = [
      ['Pre-orders', sum((o) => o.channel !== 'WALKIN')],
      ['Counter sales', sum((o) => o.channel === 'WALKIN')],
      ['Cash', sum((o) => (o.paymentMethod || 'CASH') === 'CASH')],
      ['GCash', sum((o) => o.paymentMethod === 'GCASH')],
    ].map(([k, v]) => `<div><span>${k}</span><b>${peso(v)}</b></div>`).join('');
    $('#readingPill').textContent = S.receipt ? 'After this sale' : 'Before this sale';
  }

  const paySeg = (pay, attr) => `<div class="seg" role="group" aria-label="Payment method">
    <button type="button" ${attr}="CASH" class="${pay === 'CASH' ? 'on' : ''}">Cash</button>
    <button type="button" ${attr}="GCASH" class="${pay === 'GCASH' ? 'on' : ''}">GCash</button></div>`;

  function renderSalePanel() {
    const box = $('#salePanel');
    if (S.receipt) {
      const { order, tendered } = S.receipt;
      const cash = order.paymentMethod === 'CASH';
      box.innerHTML = `
        <span class="eyebrow">Walk-in / No queue ticket</span>
        <h2>Walk-in receipt</h2>
        <hr>
        <div class="lines">${order.items.map((i) => `<div class="line"><span class="nm">${i.qty}× ${esc(i.name)}</span><span class="amt">${peso(i.qty * i.price)}</span></div>`).join('')}</div>
        <hr>
        <div class="total"><span>Total paid</span><span class="amount">${peso(order.total)}</span></div>
        <hr>
        <div class="label">Paid by ${cash ? 'cash' : 'GCash'}</div>
        ${cash ? `<div class="cash-row"><span>Cash received</span><b>${peso(tendered)}</b></div>
        <div class="change"><span>Change given</span><b>${peso(tendered - order.total)}</b></div>` : ''}
        <button class="btn primary block" type="button" data-print>Print receipt</button>
        <button class="btn ghost" type="button" data-new>New sale</button>
        <p class="note">No queue ticket was issued for this sale.</p>`;
      return;
    }
    const lines = [...S.cart.values()];
    const total = cartTotal();
    const cash = S.sale.pay === 'CASH';
    box.innerHTML = `
      <span class="eyebrow">Walk-in / No queue ticket</span>
      <div class="row between"><h2>Current sale</h2>${lines.length ? '<button type="button" class="btn ghost sm" data-clear>Clear</button>' : ''}</div>
      <hr>
      <div class="lines">${lines.length ? lines.map(({ item, qty }) => `
        <div class="line"><span class="nm">${esc(item.name)}</span>
          <span class="qty"><button type="button" data-dec="${item.id}" aria-label="Remove one ${esc(item.name)}">−</button><b>${qty}</b><button type="button" data-inc="${item.id}" aria-label="Add one ${esc(item.name)}">+</button></span>
          <span class="amt">${peso(item.price * qty)}</span></div>`).join('') : '<p class="muted">Tap an item to start a sale.</p>'}</div>
      <hr>
      <div class="total"><span>Total due</span><span class="amount">${peso(total)}</span></div>
      <hr>
      <div class="label">Payment method</div>
      ${paySeg(S.sale.pay, 'data-pay')}
      ${cash ? `
        <div class="cash-row"><label for="tendered">Cash received</label><input id="tendered" type="number" min="0" step="1" inputmode="decimal" placeholder="₱0" value="${esc(S.sale.tendered)}"></div>
        <div class="chips">${['Exact', 20, 50, 100, 200, 500, 1000].map((v) => `<button type="button" data-cash="${v}">${v === 'Exact' ? v : `₱${v}`}</button>`).join('')}</div>
        <div class="change" id="changeRow"><span>Change due</span><b id="changeVal"></b></div>`
      : '<p class="note">Customer scans the stall’s GCash QR. Confirm the payment notification before completing the sale.</p>'}
      <input class="text" id="customer" type="text" maxlength="60" placeholder="Customer name (optional)" value="${esc(S.sale.customer)}" aria-label="Customer name">
      <button class="btn primary block" type="button" id="chargeBtn" data-charge disabled>Complete sale &amp; print receipt</button>`;
    updateChange();
  }

  // Recompute change + button state without re-rendering (keeps the input focused while typing).
  function updateChange() {
    const total = cartTotal();
    const cash = S.sale.pay === 'CASH';
    const change = Number(S.sale.tendered || 0) - total;
    const row = $('#changeRow');
    if (row) {
      row.classList.toggle('short', S.sale.tendered !== '' && change < 0);
      $('#changeVal').textContent = S.sale.tendered === '' ? '–' : change < 0 ? `short ${peso(-change)}` : peso(change);
    }
    const btn = $('#chargeBtn');
    if (btn) btn.disabled = !(S.cart.size && total > 0 && (!cash || (S.sale.tendered !== '' && change >= 0)));
  }

  $('#salePanel').addEventListener('click', (e) => {
    const t = e.target;
    const inc = t.closest('[data-inc]');
    const dec = t.closest('[data-dec]');
    const pay = t.closest('[data-pay]');
    const cashBtn = t.closest('[data-cash]');
    if (inc || dec) {
      const id = Number((inc || dec).dataset.inc || (dec || inc).dataset.dec);
      const line = S.cart.get(id);
      if (inc) { const stock = S.items.find((i) => i.id === id)?.stock ?? Infinity; if (line.qty < stock) line.qty += 1; }
      else { line.qty -= 1; if (line.qty <= 0) S.cart.delete(id); }
      renderItems(); renderSalePanel();
    } else if (pay) { S.sale.pay = pay.dataset.pay; renderSalePanel(); }
    else if (cashBtn) { S.sale.tendered = cashBtn.dataset.cash === 'Exact' ? String(cartTotal()) : cashBtn.dataset.cash; renderSalePanel(); }
    else if (t.closest('[data-clear]')) { S.cart.clear(); S.sale.tendered = ''; renderItems(); renderSalePanel(); }
    else if (t.closest('[data-new]')) { S.receipt = null; renderSalePanel(); renderReading(); renderHead(); }
    else if (t.closest('[data-print]')) printReceipt(S.receipt.order, S.receipt.tendered);
    else if (t.closest('[data-charge]')) charge();
  });
  $('#salePanel').addEventListener('input', (e) => {
    if (e.target.id === 'tendered') { S.sale.tendered = e.target.value; updateChange(); }
    if (e.target.id === 'customer') S.sale.customer = e.target.value;
  });

  async function charge() {
    const btn = $('#chargeBtn');
    const total = cartTotal();
    const tendered = S.sale.pay === 'CASH' ? Number(S.sale.tendered) : total;
    btn.disabled = true;
    btn.textContent = 'Recording sale…';
    try {
      const sale = await api('/orders/walk-in', {
        method: 'POST',
        body: { items: [...S.cart.values()].map((l) => ({ itemId: l.item.id, qty: l.qty })), paymentMethod: S.sale.pay, customerName: S.sale.customer },
      });
      S.receipt = { order: sale, tendered };
      S.cart.clear();
      S.sale.tendered = '';
      S.sale.customer = '';
    } catch (err) {
      toast(err.status === 409 ? 'Cannot complete sale' : 'Sale failed', err.message, 'bad');
    } finally {
      renderItems(); renderSalePanel(); renderHead();
      await Promise.all([loadItems(), loadOrders()]);
      renderReading();
    }
  }

  // ---------- receipt printing (the paper layout is only visible when printing) ----------
  function printReceipt(o, tendered) {
    const when = new Date(o.claimedAt || Date.now()).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });
    const cash = o.paymentMethod === 'CASH';
    $('#printArea').innerHTML = `<div class="paper">
      <div class="c big">${esc(o.vendorName)}</div>
      <div class="c">Campus Canteen · via TindaPOS</div><hr>
      <div class="rw"><span>Ref</span><span>${ref(o)}${o.channel === 'WALKIN' ? '' : ' (pre-order)'}</span></div>
      <div class="rw"><span>Date</span><span>${esc(when)}</span></div>
      <div class="rw"><span>Customer</span><span>${esc(o.studentName)}</span></div><hr>
      ${o.items.map((i) => `<div class="rw"><span>${i.qty} x ${esc(i.name)}</span><span>${peso(i.qty * i.price)}</span></div>`).join('')}<hr>
      <div class="rw tot"><span>TOTAL</span><span>${peso(o.total)}</span></div>
      <div class="rw"><span>Paid (${o.paymentMethod || 'CASH'})</span><span>${peso(cash && tendered != null ? tendered : o.total)}</span></div>
      ${cash && tendered != null ? `<div class="rw"><span>Change</span><span>${peso(tendered - o.total)}</span></div>` : ''}<hr>
      <div class="c">Order record #${o.id} · ${esc(o.status)}</div>
      <div class="c">Salamat po!</div></div>`;
    window.print();
  }

  // ---------- PRE-ORDER PICKUP ----------
  async function loadOrders() {
    if (!S.user) return;
    try { S.orders = await api('/orders/vendor'); } catch { return; }
    renderPickup();
    renderReading();
  }

  const readyOrders = () => S.orders.filter((o) => o.status === 'READY' && o.channel !== 'WALKIN').sort((a, b) => a.queueNumber - b.queueNumber);

  function renderPickup() {
    const ready = readyOrders();
    if (!S.claimReceipt && (!S.sel || !ready.some((o) => o.id === S.sel))) S.sel = ready[0]?.id ?? null;
    const count = $('#readyCount');
    count.textContent = ready.length;
    count.hidden = !ready.length;
    $('#readyPill').textContent = `${ready.length} ready`;
    const cooking = S.orders.filter((o) => ['PLACED', 'ACCEPTED', 'PREPARING'].includes(o.status)).length;
    $('#readyCards').innerHTML = ready.length ? ready.map((o) => `
      <button class="ticket-row ${o.id === S.sel && !S.claimReceipt ? 'sel' : ''}" type="button" data-sel="${o.id}">
        <span class="top"><span class="no">#${String(o.queueNumber).padStart(2, '0')}</span><span class="who2">${esc(o.studentName)}</span><span class="pill lime">Ready for pickup</span></span>
        <span class="bottom"><span>${esc(itemLine(o))}</span><b>${peso(o.total)} due</b></span>
      </button>`).join('') + (cooking ? `<p class="muted small">${cooking} more ${cooking === 1 ? 'order is' : 'orders are'} still in the kitchen.</p>` : '')
      : `<div class="empty">No orders are waiting at the counter.${cooking ? ` ${cooking} still in the kitchen.` : ''}</div>`;
    renderFeed();
    renderClaimPanel();
    renderHead();
  }

  function renderFeed() {
    $('#feedPill').textContent = S.live ? 'Listening' : 'Offline';
    $('#feedPill').className = `pill ${S.live ? 'mint' : 'peach'}`;
    $('#feed').innerHTML = S.feed.length ? S.feed.slice(0, 5).map((f) => `
      <div class="item"><div class="head"><b>${esc(f.title)}</b><time>${esc(f.time)}</time></div><p>${esc(f.message)}</p></div>`).join('')
      : '<div class="item"><p>Waiting for new pre-orders. Only ready tickets can be paid and claimed here.</p></div>';
  }

  function renderClaimPanel() {
    const box = $('#claimPanel');
    if (S.claimReceipt) {
      const { order } = S.claimReceipt;
      box.innerHTML = `
        <span class="eyebrow">Pre-order / Ticket #${order.queueNumber}</span>
        <h2>Order claimed</h2>
        <hr>
        <div class="lines">${order.items.map((i) => `<div class="line"><span class="nm">${i.qty}× ${esc(i.name)}</span><span class="amt">${peso(i.qty * i.price)}</span></div>`).join('')}</div>
        <hr>
        <div class="total"><span>Total paid</span><span class="amount">${peso(order.total)}</span></div>
        <div class="label">Paid by ${order.paymentMethod === 'GCASH' ? 'GCash' : 'cash'}</div>
        <button class="btn primary block" type="button" data-print>Print receipt</button>
        <button class="btn ghost" type="button" data-done>Done</button>`;
      return;
    }
    const o = S.orders.find((x) => x.id === S.sel);
    if (!o) {
      box.innerHTML = `<span class="eyebrow">Pre-order pickup</span><h2>No ticket selected</h2>
        <p class="note">Ready tickets appear on the left. Select one to collect payment.</p>`;
      return;
    }
    box.innerHTML = `
      <span class="eyebrow">Pre-order / Ticket #${o.queueNumber}</span>
      <h2>Collect payment</h2>
      <hr>
      <div class="lines">${o.items.map((i) => `<div class="line"><span class="nm">${i.qty}× ${esc(i.name)}</span><span class="amt">${peso(i.qty * i.price)}</span></div>`).join('')}</div>
      <hr>
      <div class="total"><span>Total due</span><span class="amount">${peso(o.total)}</span></div>
      <hr>
      <div class="label">Payment method</div>
      ${paySeg(S.claimPay, 'data-cpay')}
      <p class="note">Verify the ticket number before releasing food.</p>
      <button class="btn primary block" type="button" data-claim="${o.id}">Confirm paid &amp; claimed</button>`;
  }

  $('#readyCards').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sel]');
    if (!b) return;
    S.sel = Number(b.dataset.sel);
    S.claimReceipt = null;
    renderPickup();
  });

  $('#claimPanel').addEventListener('click', async (e) => {
    const t = e.target;
    const pay = t.closest('[data-cpay]');
    const claim = t.closest('[data-claim]');
    if (pay) { S.claimPay = pay.dataset.cpay; renderClaimPanel(); }
    else if (t.closest('[data-print]')) printReceipt(S.claimReceipt.order, null);
    else if (t.closest('[data-done]')) { S.claimReceipt = null; renderPickup(); }
    else if (claim) {
      claim.disabled = true;
      claim.textContent = 'Recording payment…';
      try {
        const done = await api(`/orders/${claim.dataset.claim}/status`, { method: 'PATCH', body: { status: 'CLAIMED', paymentMethod: S.claimPay } });
        S.claimReceipt = { order: done };
      } catch (err) {
        toast('Could not claim', err.message, 'bad');
      }
      await loadOrders();
    }
  });

  $('#findForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    await loadOrders();
    const n = Number($('#findNo').value);
    const o = S.orders.find((x) => x.queueNumber === n && x.channel !== 'WALKIN');
    if (!o) return toast(`No pre-order #${n} today`, '', 'bad');
    if (o.status !== 'READY') return toast(`#${n} is ${o.status.toLowerCase()}`, o.status === 'CLAIMED' ? 'Already claimed and paid.' : 'Not ready to claim yet.', 'bad');
    $('#findNo').value = '';
    S.sel = o.id;
    S.claimReceipt = null;
    renderPickup();
  });

  // ---------- TODAY (provisional) ----------
  async function loadToday() {
    let summary = null;
    try { summary = await api('/reports/summary'); } catch (err) { toast('Reporting API unavailable', err.message, 'bad'); }
    await loadOrders();
    const paid = S.orders.filter((o) => o.status === 'CLAIMED').sort((a, b) => new Date(b.claimedAt) - new Date(a.claimedAt));
    const byMethod = (m) => paid.filter((o) => (o.paymentMethod || 'CASH') === m).reduce((s, o) => s + o.total, 0);
    const s = summary?.sales;
    const mine = s?.vendors?.find((v) => v.vendorId === S.user.vendorId);
    $('#kpis').innerHTML = [
      ['Claimed sales', mine ? peso(mine.totalSales) : '–', 'hl'],
      ['Pre-orders', mine ? peso(mine.preOrderSales) : '–'],
      ['Counter sales', mine ? peso(mine.walkInSales) : '–'],
      ['Transactions', paid.length],
      ['Cash', peso(byMethod('CASH'))],
      ['GCash', peso(byMethod('GCASH'))],
    ].map(([k, v, cls]) => `<div class="kpi ${cls || ''}"><span>${k}</span><b>${v}</b></div>`).join('');
    $('#txRows').innerHTML = paid.length ? paid.map((o) => `
      <tr><td>${clock(o.claimedAt)}</td><td><b>${ref(o)}</b></td>
        <td><span class="pill ${o.channel === 'WALKIN' ? 'peach' : 'mint'}">${o.channel === 'WALKIN' ? 'Counter' : 'Pre-order'}</span></td>
        <td>${esc(o.studentName)}</td><td>${esc(itemLine(o))}</td>
        <td>${o.paymentMethod || 'CASH'}</td><td class="r">${peso(o.total)}</td></tr>`).join('')
      : '<tr><td colspan="7" class="muted">No paid transactions yet today.</td></tr>';
  }
  $('#refreshToday').addEventListener('click', loadToday);

  // ---------- live pre-order feed (Notification API, SSE) ----------
  function connectFeed() {
    S.es?.close();
    const es = new EventSource(`/api/notify/stream?token=${encodeURIComponent(S.token)}`);
    S.es = es;
    es.onopen = () => { S.live = true; renderFeed(); };
    es.onerror = () => { S.live = false; renderFeed(); };
    es.onmessage = (ev) => {
      let n;
      try { n = JSON.parse(ev.data); } catch { return; }
      if (n.title !== 'Counter sale') {
        S.feed.unshift({ title: n.title, message: n.message, time: clock(n.createdAt || new Date().toISOString()) });
        S.feed = S.feed.slice(0, 20);
      }
      loadOrders();
      loadItems();
      if (S.tab === 'today') loadToday();
    };
  }

  // ---------- boot ----------
  const saved = loadSession();
  if (saved?.token && saved.user?.role === 'vendor') {
    S.token = saved.token;
    S.user = saved.user;
    start();
  } else {
    checkConnection();
  }
})();
