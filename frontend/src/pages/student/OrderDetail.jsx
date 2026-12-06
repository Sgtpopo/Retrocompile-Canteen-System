import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Orders, Queue } from '../../api';
import { useLive } from '../../hooks';
import { itemSummary, money, STATUS_LABEL, dateTime } from '../../format';
import { Banner, ErrorNote, Loading, StatusPill } from '../../components/ui';

const FLOW = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'CLAIMED'];
const TITLE = { READY: 'Ready for pickup', CLAIMED: 'Order claimed', CANCELLED: 'Order cancelled', UNCLAIMED: 'Order unclaimed' };

export default function OrderDetail() {
  const { id } = useParams();
  const { data, error, loading, reload } = useLive(async () => {
    const order = await Orders.one(id);
    let ticket = null;
    try { ticket = await Queue.ticket(id); } catch { /* walk-ins and failures have no ticket */ }
    return { order, ticket };
  }, { every: 8000, deps: [id] });
  const [busy, setBusy] = useState(false);
  const [cancelError, setCancelError] = useState(null);

  if (loading && !data) return <Loading text="Loading your order…" />;
  if (!data) return <><Link to="/orders" className="back">← My orders</Link><ErrorNote error={error} /></>;

  const { order, ticket } = data;
  const s = order.status;
  const idx = FLOW.indexOf(s);
  const dead = s === 'CANCELLED' || s === 'UNCLAIMED';
  const eta = ticket?.etaMinutes ?? order.prepMinutes;

  async function cancel() {
    setBusy(true); setCancelError(null);
    try { await Orders.cancel(order.id); await reload(); } catch (e) { setCancelError(e); } finally { setBusy(false); }
  }

  return (
    <>
      <Link to="/orders" className="back">← My orders</Link>
      <div>
        <h1>{TITLE[s] || 'Track your order'}</h1>
        <p className="muted" style={{ marginTop: 6 }}>{order.vendorName}</p>
      </div>

      <section className="ticket" aria-label="Queue ticket">
        <div className="row between">
          <span className="eyebrow">Your queue ticket</span>
          <StatusPill status={s} />
        </div>
        <div className="ticket-main">
          <span className="ticket-no">#{order.queueNumber ?? '–'}</span>
          <span className="ticket-side">
            {s === 'READY' ? <><b>Pick up now</b><span>Show this ticket</span></>
              : s === 'CLAIMED' ? <><b>Enjoy!</b><span>Paid at the counter</span></>
              : dead ? <><b>{STATUS_LABEL[s]}</b><span>{dateTime(order.cancelledAt || order.unclaimedAt)}</span></>
              : <><b>~{eta} min</b><span>Estimated wait</span></>}
          </span>
        </div>
      </section>

      {s === 'READY' && <Banner title={`New alert · Order #${order.queueNumber} is ready`}>Head to {order.vendorName} to claim it.</Banner>}
      {s === 'CANCELLED' && <Banner tone="error" title="This order was cancelled">{order.cancelReason || 'No reason was given.'} Your stock was released.</Banner>}
      {s === 'UNCLAIMED' && <Banner tone="error" title="This order wasn’t picked up">It was ready but not claimed in time, so it counts as a no-show strike.</Banner>}

      {!dead && (
        <section className="card">
          <h3>Order progress</h3>
          <ol className="steps">
            {FLOW.map((step, i) => {
              const done = i < idx || s === 'CLAIMED';
              const now = i === idx && s !== 'CLAIMED';
              return (
                <li key={step} className={done ? 'done' : now ? 'now' : ''} aria-current={now ? 'step' : undefined}>
                  <span className="dot">{done ? '✓' : i + 1}</span>
                  {now ? <b>{STATUS_LABEL[step]}</b> : <span>{STATUS_LABEL[step]}</span>}
                  {now && <span className="now-tag">NOW</span>}
                </li>
              );
            })}
          </ol>
        </section>
      )}

      <section className="card">
        <div className="row between">
          <h3>{s === 'CLAIMED' ? 'Paid at the counter' : 'At the counter'}</h3>
          <b style={{ fontSize: '1.35rem' }}>{money(order.total)}{s === 'CLAIMED' || dead ? '' : ' due'}</b>
        </div>
        <p style={{ marginTop: 6 }}>{itemSummary(order.items)}</p>
        {!dead && s !== 'CLAIMED' && (
          <p className="muted small" style={{ marginTop: 6 }}>
            {s === 'READY' ? `Show #${order.queueNumber} to the vendor and pay when you claim.` : 'You’ll get an in-app alert when your food is ready.'}
          </p>
        )}
      </section>

      {/* PROVISIONAL: cancelling is supported by the API but not drawn in the Figma yet. */}
      {s === 'PLACED' && (
        <>
          <ErrorNote error={cancelError} />
          <button type="button" className="btn rose block" onClick={cancel} disabled={busy}>{busy ? 'Cancelling…' : 'Cancel order'}</button>
        </>
      )}
    </>
  );
}
