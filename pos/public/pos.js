// TindaPOS client. Every piece of data here comes from the Pila canteen system's public APIs:
//   Auth (login) · Vendor & Menu (store, items, stock, open/closed) · Order (walk-in sales, claims,
//   today's orders) · Notification (live pre-order feed over SSE) · Reporting (daily totals) · Gateway health.
// TindaPOS stores nothing itself except the cashier's session token in this browser.
(() => {
  const KEY = 'tindapos.session';
  const S = { token: null, user: null, vendor: null, items: [], cart: new Map(), sale: { pay: 'CASH', tendered: '' }, orders: [], calls: 0, es: null, timers: [] };
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const peso = (n) => `₱${Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' }) : '');
  const ref = (o) => (o.channel === 'WALKIN' ? `TP-${String(o.id).padStart(5, '0')}` : `#${o.queueNumber}`);
  const ACTIVE = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'];

  // ---------- API client ----------
  async function api(path, { method = 'GET', body } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (S.token) headers.Authorization = `Bearer ${S.token}`;
    S.calls += 1;
    const cc = $('#callCount');
    if (cc) cc.textContent = S.calls;
    let res;
    try {
      res = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw Object.assign(new Error('TindaPOS server is not responding'), { status: 0 });
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (res.status === 401 && S.token) { logout('Session expired. Please log in again.'); }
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
  function saveSession() {
    try { sessionStorage.setItem(KEY, JSON.stringify({ token: S.token, user: S.user })); } catch { /* ignore */ }
  }
  function loadSession() {
    try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { return null; }
  }
  function logout(message) {
    try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
    S.es?.close();
    S.timers.forEach(clearInterval);
    S.timers = [];
    Object.assign(S, { token: null, user: null, vendor: null, cart: new Map(), orders: [] });
    $('#appView').hidden = true;
    $('#loginView').hidden = false;
    if (message) $('#loginError').textContent = message;
    checkConnection();
  }

  async function checkConnection() {
    const el = $('#loginConn');
    try {
      const cfg = await (await fetch('/pos-config')).json();
      $('#apiUrl').textContent = cfg.canteenApiUrl;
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
      if (r.user.role !== 'vendor' || !r.user.vendorId) throw new Error('TindaPOS is for stall accounts. Log in with a vendor account.');
      S.token = r.token;
      S.user = r.user;
      saveSession();
      start();
    } catch (err) {
      $('#loginError').textContent = err.message;
    }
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
    $('#cashier').textContent = `Cashier: ${S.user.name}`;
    await Promise.all([loadStore(), loadItems(), loadOrders(), loadHealth()]);
    renderCart();
    connectFeed();
    tickClock();
    S.timers.push(setInterval(loadItems, 10000), setInterval(loadOrders, 10000), setInterval(loadHealth, 10000), setInterval(tickClock, 15000));
  }

  function tickClock() {
    $('#clock').textContent = new Date().toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' });
  }

  async function loadStore() {
    try {
      const vendors = await api('/menu/vendors');
      S.vendor = vendors.find((v) => v.id === S.user.vendorId);
    } catch (err) { toast('Store info unavailable', err.message, 'bad'); return; }
    if (!S.vendor) return;
    $('#storeName').textContent = S.vendor.name;
    $('#storeEmoji').textContent = S.vendor.emoji || '🏪';
    document.title = `TindaPOS · ${S.vendor.name}`;
    const pill = $('#openPill');
    pill.className = `pill ${S.vendor.isOpen ? 'open' : 'closed'}`;
    pill.textContent = S.vendor.isOpen ? 'Open' : 'Closed';
  }

  $('#openPill').addEventListener('click', async () => {
    if (!S.vendor) return;
    try {
      S.vendor = await api(`/menu/vendors/${S.vendor.id}`, { method: 'PATCH', body: { is_open: !S.vendor.isOpen } });
      toast(S.vendor.isOpen ? 'Stall opened' : 'Stall closed', S.vendor.isOpen ? 'Pre-orders and counter sales are on.' : 'Students see the stall as closed.', 'ok');
    } catch (err) { toast('Could not change', err.message, 'bad'); }
    loadStore();
  });

  async function loadHealth() {
    try {
      const h = await api('/health');
      $('#svcs').innerHTML = h.map((s) => `<span class="svc ${s.status === 'up' ? 'up' : ''}" title="${esc(s.name)} :${s.port}">${esc(s.service)}</span>`).join('');
    } catch { $('#svcs').innerHTML = '<span class="svc">gateway</span>'; }
  }

  // ---------- tabs ----------
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));
  function showTab(name) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    document.querySelectorAll('.tab-pane').forEach((p) => { p.hidden = p.dataset.pane !== name; });
    if (name === 'today') loadToday();
    if (name === 'pickup') loadOrders();
  }

  // ---------- SELL ----------
  async function loadItems() {
    if (!S.user) return;
    try { S.items = await api(`/menu/vendors/${S.user.vendorId}/items`); } catch (err) {
      $('#itemsNote').textContent = `Menu API: ${err.message}`;
      return;
    }
    $('#itemsNote').textContent = `${S.items.filter((i) => !i.soldOut).length} available · live stock from Menu API`;
    renderItems();
  }

  function renderItems() {
    $('#productGrid').innerHTML = S.items.map((it) => {
      const inCart = S.cart.get(it.id)?.qty || 0;
      const disabled = it.soldOut || inCart >= it.stock;
      const stock = it.soldOut ? 'Sold out' : `${it.stock} in stock`;
      return `<button class="tile" type="button" data-item="${it.id}" ${disabled ? 'disabled' : ''}>
        ${inCart ? `<span class="in">${inCart} on sale</span>` : ''}
        <span class="nm">${esc(it.name)}</span>
        <span class="st ${!it.soldOut && it.stock <= 5 ? 'low' : ''}">${stock}</span>
        <span class="pr">${peso(it.price)}</span>
      </button>`;
    }).join('') || '<div class="empty">No items on this stall\'s menu.</div>';
  }

  $('#productGrid').addEventListener('click', (e) => {
    const tile = e.target.closest('[data-item]');
    if (!tile) return;
    const item = S.items.find((i) => i.id === Number(tile.dataset.item));
    const line = S.cart.get(item.id) || { item, qty: 0 };
    line.qty += 1;
    S.cart.set(item.id, line);
    renderCart();
    renderItems();
  });

  const cartTotal = () => [...S.cart.values()].reduce((s, l) => s + l.item.price * l.qty, 0);

  function renderCart() {
    const lines = [...S.cart.values()];
    $('#cartLines').innerHTML = lines.length ? lines.map(({ item, qty }) => `
      <div class="line"><span>${esc(item.name)}<br><span class="muted small">${peso(item.price)}</span></span>
        <span class="q"><button type="button" data-dec="${item.id}">−</button><b>${qty}</b><button type="button" data-inc="${item.id}">+</button></span>
        <span class="amt">${peso(item.price * qty)}</span></div>`).join('')
      : '<div class="empty">Tap items to start a sale.</div>';
    $('#cartTotal').textContent = peso(cartTotal());
    renderPay($('#payBox'), cartTotal(), (ready) => { $('#chargeBtn').disabled = !lines.length || !ready; }, S.sale);
  }

  $('#cartLines').addEventListener('click', (e) => {
    const b = e.target.closest('[data-inc],[data-dec]');
    if (!b) return;
    const id = Number(b.dataset.inc || b.dataset.dec);
    const line = S.cart.get(id);
    if (b.dataset.inc) {
      const stock = S.items.find((i) => i.id === id)?.stock ?? Infinity;
      if (line.qty < stock) line.qty += 1;
    } else {
      line.qty -= 1;
      if (line.qty <= 0) S.cart.delete(id);
    }
    renderCart();
    renderItems();
  });
  $('#clearCart').addEventListener('click', () => { S.cart.clear(); S.sale.tendered = ''; renderCart(); renderItems(); });

  // Payment widget used by counter sales and pickup claims; each caller passes its own state { pay, tendered }.
  function renderPay(box, total, onValid, st) {
    const cash = st.pay === 'CASH';
    const change = Number(st.tendered || 0) - total;
    box.innerHTML = `
      <div class="seg"><button type="button" data-pay="CASH" class="${cash ? 'on' : ''}">Cash</button><button type="button" data-pay="GCASH" class="${cash ? '' : 'on'}">GCash</button></div>
      ${cash ? `
        <input type="number" min="0" step="1" placeholder="Cash received" value="${esc(st.tendered)}" data-tendered>
        <div class="cash-quick">${['Exact', 20, 50, 100, 200, 500, 1000].map((v) => `<button type="button" data-cash="${v}">${v === 'Exact' ? v : `₱${v}`}</button>`).join('')}</div>
        <div class="change ${st.tendered === '' ? '' : change < 0 ? 'short' : 'ok'}"><span>Change</span><b>${st.tendered === '' ? '–' : change < 0 ? `short ${peso(-change)}` : peso(change)}</b></div>`
      : '<div class="gcash-note">Customer scans the stall\'s GCash QR. Confirm the payment notification before charging.</div>'}`;
    const valid = !cash || (st.tendered !== '' && change >= 0);
    onValid(valid && total > 0);

    box.onclick = (e) => {
      const p = e.target.closest('[data-pay]');
      const c = e.target.closest('[data-cash]');
      if (p) { st.pay = p.dataset.pay; renderPay(box, total, onValid, st); }
      if (c) { st.tendered = c.dataset.cash === 'Exact' ? String(total) : c.dataset.cash; renderPay(box, total, onValid, st); }
    };
    const input = box.querySelector('[data-tendered]');
    if (input) {
      input.oninput = () => {
        st.tendered = input.value;
        const ch = Number(st.tendered || 0) - total;
        const out = box.querySelector('.change');
        out.className = `change ${st.tendered === '' ? '' : ch < 0 ? 'short' : 'ok'}`;
        out.querySelector('b').textContent = st.tendered === '' ? '–' : ch < 0 ? `short ${peso(-ch)}` : peso(ch);
        onValid(st.tendered !== '' && ch >= 0 && total > 0);
      };
    }
  }

  $('#chargeBtn').addEventListener('click', async () => {
    const btn = $('#chargeBtn');
    const total = cartTotal();
    const tendered = S.sale.pay === 'CASH' ? Number(S.sale.tendered) : total;
    btn.disabled = true;
    btn.textContent = 'Charging…';
    try {
      const sale = await api('/orders/walk-in', {
        method: 'POST',
        body: {
          items: [...S.cart.values()].map((l) => ({ itemId: l.item.id, qty: l.qty })),
          paymentMethod: S.sale.pay,
          customerName: $('#customer').value,
        },
      });
      showReceipt(sale, tendered);
      S.cart.clear();
      S.sale.tendered = '';
      $('#customer').value = '';
    } catch (err) {
      toast(err.status === 409 ? 'Cannot complete sale' : 'Sale failed', err.message, 'bad');
    } finally {
      btn.textContent = 'Charge';
      renderCart();
      loadItems();
      loadOrders();
    }
  });

  // ---------- receipt / modal ----------
  function openModal(html) {
    $('#modalBox').innerHTML = html;
    $('#modal').hidden = false;
  }
  function closeModal() { $('#modal').hidden = true; }
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.closest('[data-close]')) closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  function showReceipt(o, tendered) {
    const when = new Date(o.claimedAt || Date.now()).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });
    const cash = o.paymentMethod === 'CASH';
    openModal(`
      <h2>${o.channel === 'WALKIN' ? 'Sale complete' : `Pre-order ${ref(o)} claimed`}</h2>
      <div class="receipt">
        <div class="c big">${esc(o.vendorName)}</div>
        <div class="c">Campus Canteen · via TindaPOS</div>
        <hr>
        <div class="row"><span>Ref</span><span>${ref(o)}${o.channel === 'WALKIN' ? '' : ' (pre-order)'}</span></div>
        <div class="row"><span>Date</span><span>${when}</span></div>
        <div class="row"><span>Customer</span><span>${esc(o.studentName)}</span></div>
        <hr>
        ${o.items.map((i) => `<div class="row"><span>${i.qty} x ${esc(i.name)}</span><span>${peso(i.qty * i.price)}</span></div>`).join('')}
        <hr>
        <div class="row tot"><span>TOTAL</span><span>${peso(o.total)}</span></div>
        <div class="row"><span>Paid (${o.paymentMethod || 'CASH'})</span><span>${peso(cash ? tendered : o.total)}</span></div>
        ${cash ? `<div class="row"><span>Change</span><span>${peso(tendered - o.total)}</span></div>` : ''}
        <hr>
        <div class="c">Order API record #${o.id} · ${o.status}</div>
        <div class="c">Salamat po!</div>
      </div>
      <button class="btn primary big" type="button" data-close>${o.channel === 'WALKIN' ? 'New sale' : 'Done'}</button>`);
  }

  // ---------- PICKUP ----------
  async function loadOrders() {
    if (!S.user) return;
    try { S.orders = await api('/orders/vendor'); } catch { return; }
    renderPickup();
  }

  function renderPickup() {
    const ready = S.orders.filter((o) => o.status === 'READY');
    const kitchen = S.orders.filter((o) => ['PLACED', 'ACCEPTED', 'PREPARING'].includes(o.status));
    const count = $('#readyCount');
    count.textContent = ready.length;
    count.hidden = !ready.length;
    $('#readyCards').innerHTML = ready.length ? ready.map((o) => `
      <div class="card" data-card="${o.id}">
        <div class="top"><span class="no">#${o.queueNumber}</span><span class="amt">${peso(o.total)}</span></div>
        <b>${esc(o.studentName)}</b>
        <ul>${o.items.map((i) => `<li>${i.qty}× ${esc(i.name)}</li>`).join('')}</ul>
        <span class="muted small">Ready since ${hhmm(o.readyAt)}</span>
        <button class="btn ok" type="button" data-claim="${o.id}">Collect payment</button>
      </div>`).join('') : '<div class="empty">No orders waiting at the counter.</div>';
    $('#kitchenList').innerHTML = kitchen.length
      ? kitchen.map((o) => `<span class="chip"><b>#${o.queueNumber}</b>${esc(o.studentName)} · ${o.status.toLowerCase()}</span>`).join('')
      : '<span class="muted small">Nothing cooking right now.</span>';
  }

  $('#readyCards').addEventListener('click', (e) => {
    const b = e.target.closest('[data-claim]');
    if (b) openClaim(S.orders.find((o) => o.id === Number(b.dataset.claim)));
  });

  $('#findForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    await loadOrders();
    const n = Number($('#findNo').value);
    const o = S.orders.find((x) => x.queueNumber === n && x.channel !== 'WALKIN');
    if (!o) return toast(`No pre-order #${n} today`, '', 'bad');
    if (o.status !== 'READY') return toast(`#${n} is ${o.status}`, o.status === 'CLAIMED' ? 'Already claimed and paid.' : 'Not ready to claim yet.', 'bad');
    $('#findNo').value = '';
    openClaim(o);
  });

  function openClaim(o) {
    if (!o) return;
    const st = { pay: 'CASH', tendered: '' };
    openModal(`
      <h2>Collect payment · #${o.queueNumber}</h2>
      <div class="muted">${esc(o.studentName)} · ${o.items.map((i) => `${i.qty}× ${esc(i.name)}`).join(', ')}</div>
      <div class="total-row"><span>Amount due</span><span class="amount">${peso(o.total)}</span></div>
      <div class="pay" id="claimPay"></div>
      <button class="btn primary big" id="claimBtn" type="button" disabled>Mark claimed &amp; paid</button>
      <button class="link" type="button" data-close>Cancel</button>`);
    renderPay($('#claimPay'), o.total, (ok) => { $('#claimBtn').disabled = !ok; }, st);
    $('#claimBtn').addEventListener('click', async () => {
      const tendered = st.pay === 'CASH' ? Number(st.tendered) : o.total;
      $('#claimBtn').disabled = true;
      try {
        const done = await api(`/orders/${o.id}/status`, { method: 'PATCH', body: { status: 'CLAIMED', paymentMethod: st.pay } });
        showReceipt(done, tendered);
      } catch (err) {
        toast('Could not claim', err.message, 'bad');
        closeModal();
      }
      loadOrders();
    });
  }

  // ---------- TODAY ----------
  async function loadToday() {
    let summary = null;
    try { summary = await api('/reports/summary'); } catch (err) { toast('Reporting API unavailable', err.message, 'bad'); }
    await loadOrders();
    const paid = S.orders.filter((o) => o.status === 'CLAIMED').sort((a, b) => new Date(b.claimedAt) - new Date(a.claimedAt));
    const byMethod = (m) => paid.filter((o) => (o.paymentMethod || 'CASH') === m).reduce((s, o) => s + o.total, 0);
    const s = summary?.sales;
    $('#kpis').innerHTML = [
      ['Total sales', s ? peso(s.totalSales) : '–', 'hl'],
      ['Pre-order sales', s ? peso(s.preOrderSales) : '–'],
      ['Counter (POS) sales', s ? peso(s.walkInSales) : '–'],
      ['Transactions', paid.length],
      ['Cash', peso(byMethod('CASH'))],
      ['GCash', peso(byMethod('GCASH'))],
    ].map(([k, v, cls]) => `<div class="kpi ${cls || ''}"><div class="k">${k}</div><div class="v">${v}</div></div>`).join('');
    $('#txRows').innerHTML = paid.length ? paid.map((o) => `
      <tr><td>${hhmm(o.claimedAt)}</td><td><b>${ref(o)}</b></td>
        <td><span class="tag ${o.channel === 'WALKIN' ? 'walk' : 'pre'}">${o.channel === 'WALKIN' ? 'Counter' : 'Pre-order'}</span></td>
        <td>${esc(o.studentName)}</td><td>${o.items.map((i) => `${i.qty}× ${esc(i.name)}`).join(', ')}</td>
        <td>${o.paymentMethod || 'CASH'}</td><td class="r">${peso(o.total)}</td></tr>`).join('')
      : '<tr><td colspan="7" class="muted">No paid transactions yet today.</td></tr>';
  }
  $('#refreshToday').addEventListener('click', loadToday);

  // ---------- live pre-order feed (Notification API, SSE) ----------
  function connectFeed() {
    S.es?.close();
    const es = new EventSource(`/api/notify/stream?token=${encodeURIComponent(S.token)}`);
    S.es = es;
    es.onopen = () => $('#liveDot').classList.add('on');
    es.onerror = () => $('#liveDot').classList.remove('on');
    es.onmessage = (ev) => {
      let n;
      try { n = JSON.parse(ev.data); } catch { return; }
      if (n.title !== 'Counter sale') toast(n.title, n.message);
      loadOrders();
      loadItems();
      if (!$('[data-pane="today"]').hidden) loadToday();
    };
  }

  // ---------- boot ----------
  const saved = loadSession();
  if (saved?.token && saved.user?.role === 'vendor') {
    S.token = saved.token;
    S.user = saved.user;
    fetch('/pos-config').then((r) => r.json()).then((c) => { $('#apiUrl').textContent = c.canteenApiUrl; }).catch(() => {});
    start();
  } else {
    checkConnection();
  }
})();
