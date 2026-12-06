import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Notify } from './api';
import { useAuth } from './auth';

const Ctx = createContext({ items: [], unread: 0, connected: false, tick: 0, markAllRead: () => {} });
export const useNotifications = () => useContext(Ctx);

// One EventSource per signed-in session. `tick` bumps on every live event so pages can refetch.
export function NotificationsProvider({ children }) {
  const { user } = useAuth();
  const [items, setItems] = useState([]);
  const [connected, setConnected] = useState(false);
  const [tick, setTick] = useState(0);
  const esRef = useRef(null);

  const load = useCallback(async () => {
    try { setItems(await Notify.list()); } catch { /* alerts are non-critical */ }
  }, []);

  useEffect(() => {
    if (!user) { setItems([]); setConnected(false); return undefined; }
    load();
    const es = new EventSource(Notify.streamUrl());
    esRef.current = es;
    es.onopen = () => { setConnected(true); load(); };
    es.onerror = () => setConnected(false); // EventSource retries on its own
    es.onmessage = (ev) => {
      let n;
      try { n = JSON.parse(ev.data); } catch { return; }
      setItems((prev) => [n, ...prev.filter((x) => x.id !== n.id)].slice(0, 50));
      setTick((t) => t + 1);
    };
    return () => { es.close(); esRef.current = null; };
  }, [user, load]);

  const markAllRead = useCallback(async () => {
    setItems((prev) => prev.map((n) => ({ ...n, isRead: true })));
    try { await Notify.readAll(); } catch { /* non-critical */ }
  }, []);

  const value = useMemo(
    () => ({ items, unread: items.filter((n) => !n.isRead).length, connected, tick, markAllRead }),
    [items, connected, tick, markAllRead]
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
