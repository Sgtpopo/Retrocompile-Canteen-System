import { useCallback, useEffect, useRef, useState } from 'react';
import { useNotifications } from './notifications';

// Load data, then refresh on a timer and whenever a live notification arrives.
// Keeps the UI correct even when the Notification service is down.
export function useLive(fetcher, { every = 10000, deps = [] } = {}) {
  const { tick } = useNotifications();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const fn = useRef(fetcher);
  fn.current = fetcher;

  const reload = useCallback(async () => {
    try { setData(await fn.current()); setError(null); } catch (e) { setError(e); } finally { setLoading(false); }
  }, []);

  useEffect(() => { setLoading(true); reload(); }, [reload, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (tick) reload(); }, [tick, reload]);
  useEffect(() => {
    if (!every) return undefined;
    const t = setInterval(reload, every);
    return () => clearInterval(t);
  }, [every, reload]);

  return { data, setData, error, loading, reload };
}
