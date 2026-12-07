// Thin wrapper over the gateway. Everything is a relative /api/... call.
const TOKEN_KEY = 'pila.token';
const USER_KEY = 'pila.user';

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
};

export const session = {
  token: () => store.get(TOKEN_KEY),
  user: () => { try { return JSON.parse(store.get(USER_KEY) || 'null'); } catch { return null; } },
  save(token, user) { store.set(TOKEN_KEY, token); store.set(USER_KEY, JSON.stringify(user)); },
  saveUser(user) { store.set(USER_KEY, JSON.stringify(user)); },
  clear() { store.del(TOKEN_KEY); store.del(USER_KEY); },
};

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

export async function api(path, { method = 'GET', body } = {}) {
  const token = session.token();
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    const e = new Error('Cannot reach the server. Check that Pila is running.');
    e.status = 0;
    throw e;
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (res.status === 401 && token) onUnauthorized();
  if (!res.ok) {
    const e = new Error(data?.error || `Request failed (${res.status})`);
    e.status = res.status;
    throw e;
  }
  return data;
}

// ---- endpoints, grouped by service ----
export const Auth = {
  login: (email, password) => api('/auth/login', { method: 'POST', body: { email, password } }),
  register: (name, email, password) => api('/auth/register', { method: 'POST', body: { name, email, password } }),
  me: () => api('/auth/me'),
  users: () => api('/auth/users'),
  unblock: (id) => api(`/auth/users/${id}/unblock`, { method: 'POST' }),
  createVendor: (body) => api('/auth/users', { method: 'POST', body }),
};

export const Menu = {
  vendors: () => api('/menu/vendors'),
  items: (vendorId) => api(`/menu/vendors/${vendorId}/items`),
  setOpen: (vendorId, isOpen) => api(`/menu/vendors/${vendorId}`, { method: 'PATCH', body: { isOpen } }),
  addItem: (vendorId, item) => api(`/menu/vendors/${vendorId}/items`, { method: 'POST', body: item }),
  updateItem: (id, patch) => api(`/menu/items/${id}`, { method: 'PATCH', body: patch }),
};

export const Orders = {
  place: (vendorId, items, note) => api('/orders', { method: 'POST', body: { vendorId, items, note } }),
  mine: () => api('/orders/mine'),
  one: (id) => api(`/orders/${id}`),
  vendor: () => api('/orders/vendor'),
  setStatus: (id, status, extra = {}) => api(`/orders/${id}/status`, { method: 'PATCH', body: { status, ...extra } }),
  cancel: (id) => api(`/orders/${id}/cancel`, { method: 'POST' }),
};

export const Queue = {
  ticket: (orderId) => api(`/queue/order/${orderId}`),
  vendor: (vendorId) => api(`/queue/vendor/${vendorId}`),
};

export const Notify = {
  list: () => api('/notify/'),
  readAll: () => api('/notify/read-all', { method: 'POST' }),
  streamUrl: () => `/api/notify/stream?token=${encodeURIComponent(session.token() || '')}`,
};

export const Reports = {
  summary: (date) => api(`/reports/summary${date ? `?date=${date}` : ''}`),
};

export const Gateway = {
  health: () => api('/health'),
  config: () => api('/config'),
};
