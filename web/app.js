// Shared frontend helpers: API wrapper, session, SSE notifications, toasts, formatting.
const App = (() => {
  const TOKEN_KEY = 'pila.token';
  const USER_KEY = 'pila.user';
  const TZ = 'Asia/Manila';

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
  };

  const getToken = () => store.get(TOKEN_KEY);
  function getUser() {
    try { return JSON.parse(store.get(USER_KEY) || 'null'); } catch { return null; }
  }
  function setSession(token, user) {
    store.set(TOKEN_KEY, token);
    store.set(USER_KEY, JSON.stringify(user));
  }
  function updateUser(user) { store.set(USER_KEY, JSON.stringify(user)); }
  function logout() {
    store.del(TOKEN_KEY);
    store.del(USER_KEY);
    location.href = 'index.html';
  }
  const pageFor = (role) => ({ student: 'student.html', vendor: 'vendor.html', admin: 'admin.html' }[role] || 'index.html');

  function requireRole(role) {
    const user = getUser();
    if (!user || !getToken()) { location.replace('index.html'); throw new Error('not logged in'); }
    if (user.role !== role) { location.replace(pageFor(user.role)); throw new Error('wrong role'); }
    return user;
  }

  async function api(path, { method = 'GET', body } = {}) {
    const token = getToken();
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    let res;
    try {
      res = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      const e = new Error('Cannot reach the server. Is it running?');
      e.status = 0;
      throw e;
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (res.status === 401 && token) { logout(); }
    if (!res.ok) {
      const e = new Error(data?.error || `Request failed (${res.status})`);
      e.status = res.status;
      throw e;
    }
    return data;
  }

  // ---------- formatting ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => `₱${Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const time = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-PH', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }) : '');
  const dateTime = (iso) => (iso ? new Date(iso).toLocaleString('en-PH', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' }) : '');
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  function ago(iso) {
    const s = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000));
    if (s < 60) return 'just now';
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min ago`;
    return `${Math.floor(m / 60)} h ${m % 60} min ago`;
  }

  // ---------- toasts ----------
  function toast(title, message = '', kind = '') {
    let box = document.querySelector('.toasts');
    if (!box) {
      box = document.createElement('div');
      box.className = 'toasts';
      box.setAttribute('aria-live', 'polite');
      document.body.appendChild(box);
    }
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.innerHTML = `<b>${esc(title)}</b>${message ? `<div>${esc(message)}</div>` : ''}`;
    box.appendChild(el);
    setTimeout(() => el.remove(), kind === 'error' ? 7000 : 5500);
  }

  // ---------- header ----------
  function initHeader(user, subtitle) {
    const who = document.querySelector('[data-who]');
    if (who) who.innerHTML = `${esc(user.name)}<small>${esc(subtitle || user.role)}</small>`;
    document.querySelectorAll('[data-logout]').forEach((b) => b.addEventListener('click', logout));
  }

  // ---------- live notifications (SSE) + bell ----------
  function mountBell(container, { onNotification } = {}) {
    container.classList.add('bell');
    container.innerHTML = `
      <button class="bell-btn" type="button" aria-label="Notifications">🔔<span class="bell-count" hidden>0</span></button>
      <div class="bell-panel" hidden>
        <header><b>Notifications</b><span class="small"><span class="live-dot" title="live connection"></span> live</span></header>
        <div class="bell-list"><div class="notif muted">Loading…</div></div>
      </div>`;
    const btn = container.querySelector('.bell-btn');
    const count = container.querySelector('.bell-count');
    const panel = container.querySelector('.bell-panel');
    const list = container.querySelector('.bell-list');
    const dot = container.querySelector('.live-dot');
    let items = [];

    function render() {
      const unread = items.filter((n) => !n.isRead).length;
      count.textContent = unread > 99 ? '99+' : unread;
      count.hidden = unread === 0;
      list.innerHTML = items.length
        ? items.map((n) => `<div class="notif ${n.isRead ? '' : 'unread'}"><b>${esc(n.title)}</b>${esc(n.message)}<br><time>${dateTime(n.createdAt)}</time></div>`).join('')
        : '<div class="notif muted">No notifications yet.</div>';
    }

    async function load() {
      try { items = await api('/notify/'); } catch { items = items || []; }
      render();
    }

    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      panel.hidden = !panel.hidden;
      if (!panel.hidden && items.some((n) => !n.isRead)) {
        try { await api('/notify/read-all', { method: 'POST' }); } catch { /* non-critical */ }
        setTimeout(() => { items.forEach((n) => { n.isRead = true; }); render(); }, 1500);
      }
    });
    document.addEventListener('click', (e) => { if (!container.contains(e.target)) panel.hidden = true; });

    let es;
    function connect() {
      es = new EventSource(`/api/notify/stream?token=${encodeURIComponent(getToken())}`);
      es.onopen = () => { dot.classList.add('on'); load(); };
      es.onerror = () => { dot.classList.remove('on'); };
      es.onmessage = (ev) => {
        let n;
        try { n = JSON.parse(ev.data); } catch { return; }
        items = [n, ...items.filter((x) => x.id !== n.id)].slice(0, 50);
        render();
        toast(n.title, n.message, /READY|Enjoy/i.test(n.title) ? 'success' : /reject|blocked|strike|unclaimed|cancel/i.test(n.title) ? 'error' : '');
        onNotification?.(n);
      };
    }
    load();
    connect();
    return { reload: load };
  }

  return { api, getUser, getToken, setSession, updateUser, logout, requireRole, pageFor, esc, money, time, dateTime, today, ago, toast, initHeader, mountBell };
})();
