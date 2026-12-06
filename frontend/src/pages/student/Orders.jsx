import { Link } from 'react-router-dom';
import { Orders as OrdersApi } from '../../api';
import { useLive } from '../../hooks';
import { ago, itemSummary, money } from '../../format';
import { ErrorNote, Loading, StatusPill } from '../../components/ui';

// PROVISIONAL: the My orders list is not in the Figma yet (only the detail view is).
export default function Orders() {
  const { data, error, loading } = useLive(OrdersApi.mine, { every: 10000 });
  return (
    <>
      <h1>My orders</h1>
      {loading && !data && <Loading />}
      <ErrorNote error={!data ? error : null} />
      {data && !data.length && (
        <div className="card empty">
          <p>You haven’t ordered yet.</p>
          <Link to="/" className="btn primary" style={{ marginTop: 12 }}>Browse stalls</Link>
        </div>
      )}
      <div className="stack" style={{ gap: 12 }}>
        {(data || []).map((o) => (
          <Link key={o.id} to={`/orders/${o.id}`} className="order-card">
            <div className="row between">
              <span style={{ fontSize: '1.6rem', fontWeight: 800, letterSpacing: '-0.02em' }}>#{o.queueNumber ?? '–'}</span>
              <StatusPill status={o.status} />
            </div>
            <b style={{ display: 'block', marginTop: 4 }}>{o.vendorName}</b>
            <p className="muted small" style={{ marginTop: 2 }}>{itemSummary(o.items)}</p>
            <div className="row between small" style={{ marginTop: 8 }}>
              <span className="muted">{ago(o.placedAt)}</span>
              <b>{money(o.total)}</b>
            </div>
          </Link>
        ))}
      </div>
    </>
  );
}
