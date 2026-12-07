import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../auth';
import { useNotifications } from '../../notifications';
import { ago } from '../../format';
import { Banner } from '../../components/ui';

// PROVISIONAL: the Alerts tab is not in the Figma yet. Sign out is also in the header (provisional until the design has an account menu).
export default function Alerts() {
  const { user, logout } = useAuth();
  const { items, unread, connected, markAllRead } = useNotifications();

  useEffect(() => {
    if (!unread) return undefined;
    const t = setTimeout(markAllRead, 2500); // leave them highlighted briefly so new ones are noticed
    return () => clearTimeout(t);
  }, [unread, markAllRead]);

  return (
    <>
      <h1>Alerts</h1>
      {!connected && <Banner tone="warn" title="Live alerts are offline">You can still check status from <Link to="/orders" style={{ textDecoration: 'underline' }}>My orders</Link>.</Banner>}
      <div className="stack" style={{ gap: 10 }}>
        {items.map((n) => (
          <div key={n.id} className={`notif ${n.isRead ? '' : 'unread'}`}>
            <b>{n.title}</b>
            <p className="small" style={{ marginTop: 2 }}>{n.message}</p>
            <time>{ago(n.createdAt)}</time>
          </div>
        ))}
        {!items.length && <div className="card empty">No alerts yet. We’ll tell you here when your order is ready.</div>}
      </div>
      <div className="card row between">
        <span className="small"><b>{user.name}</b><br /><span className="muted">{user.email}</span></span>
        <button type="button" className="btn chip sm" onClick={logout}>Sign out</button>
      </div>
    </>
  );
}
