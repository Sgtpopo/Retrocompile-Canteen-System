import { useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { Menu, Orders, Queue as QueueApi } from '../../api';
import { useAuth } from '../../auth';
import { useLive } from '../../hooks';
import { useNotifications } from '../../notifications';
import { ago, money, time } from '../../format';
import { ErrorNote, Loading, Modal, Pill, Stat } from '../../components/ui';

const COLUMNS = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'];
const LABEL = { PLACED: 'Placed', ACCEPTED: 'Accepted', PREPARING: 'Preparing', READY: 'Ready' };
const byNumber = (a, b) => (a.queueNumber ?? 0) - (b.queueNumber ?? 0);

export default function Queue() {
  const { user } = useAuth();
  const { stallName } = useOutletContext();
  const { connected } = useNotifications();
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [rejecting, setRejecting] = useState(null);
  const [reason, setReason] = useState('');
  const [claiming, setClaiming] = useState(null); // order being collected
  const [pay, setPay] = useState('CASH');

  const { data, error, loading, reload } = useLive(async () => {
    const [orders, vendors] = await Promise.all([Orders.vendor(), Menu.vendors()]);
    const stall = vendors.find((v) => v.id === user.vendorId);
    const next = orders.filter((o) => o.status === 'PREPARING').sort(byNumber)[0] || orders.filter((o) => o.status === 'ACCEPTED').sort(byNumber)[0];
    let eta = null;
    if (next) { try { eta = { number: next.queueNumber, minutes: (await QueueApi.ticket(next.id)).etaMinutes }; } catch { /* estimate is optional */ } }
    return { orders, stall, eta };
  }, { every: 6000 });

  if (loading && !data) return <Loading text="Loading today’s tickets…" />;
  if (!data) return <ErrorNote error={error} />;
  const { orders, stall, eta } = data;

  const inCol = (s) => orders.filter((o) => o.status === s).sort(byNumber);
  const active = COLUMNS.reduce((n, s) => n + inCol(s).length, 0);
  const claimed = orders.filter((o) => o.status === 'CLAIMED');
  const lastPickup = [...claimed].sort((a, b) => new Date(b.claimedAt) - new Date(a.claimedAt))[0];

  async function move(order, status, extra) {
    setBusy(order.id); setActionError(null);
    try { await Orders.setStatus(order.id, status, extra); await reload(); } catch (e) { setActionError(e); await reload(); } finally { setBusy(null); }
  }
  async function toggleOpen(e) {
    try { await Menu.setOpen(user.vendorId, e.target.value === 'open'); await reload(); } catch (err) { setActionError(err); }
  }
  async function confirmClaim() {
    await move(claiming, 'CLAIMED', { paymentMethod: pay });
    setClaiming(null);
  }
  async function confirmReject() {
    await move(rejecting, 'CANCELLED', { reason: reason.trim() });
    setRejecting(null); setReason('');
  }

  const actions = (o) => {
    const dis = busy === o.id;
    switch (o.status) {
      case 'PLACED': return (<>
        <button className="btn" disabled={dis} onClick={() => move(o, 'ACCEPTED')}>Accept</button>
        <button className="btn rose" disabled={dis} onClick={() => { setRejecting(o); setReason(''); }}>Reject with reason</button>
      </>);
      case 'ACCEPTED': return <button className="btn" disabled={dis} onClick={() => move(o, 'PREPARING')}>Start preparing</button>;
      case 'PREPARING': return <button className="btn peach" disabled={dis} onClick={() => move(o, 'READY')}>Mark ready</button>;
      case 'READY': return <button className="btn primary" disabled={dis} onClick={() => { setClaiming(o); setPay('CASH'); }}>Claimed &amp; paid</button>;
      default: return null;
    }
  };
  const hint = (o) => (o.status === 'PLACED' ? ago(o.placedAt) : o.status === 'ACCEPTED' ? 'Waiting to start' : `${money(o.total)} due at pickup`);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Vendor workspace / {stall?.name || stallName}</div>
          <h1>Live order queue</h1>
          <p>Process pre-orders in ticket order and confirm payment at pickup.</p>
        </div>
        <select className="select-pill" value={stall?.isOpen ? 'open' : 'closed'} onChange={toggleOpen} aria-label="Stall status">
          <option value="open">Open for orders</option>
          <option value="closed">Closed</option>
        </select>
      </div>

      <ErrorNote error={actionError} />

      <div className="stats">
        <Stat value={active} label2="Active orders" />
        <Stat value={inCol('READY').length} label2="Ready for pickup" />
        <Stat value={eta ? `~${eta.minutes} min` : '–'} label2={eta ? `Ticket #${eta.number} estimate` : 'No ticket in progress'} />
        <Stat value={claimed.length} label2="Claimed today" />
      </div>

      <div className="row between">
        <h2>Today’s tickets</h2>
        <Pill tone={connected ? 'open' : 'peach'}>{connected ? 'Live updates on' : 'Live updates off · refreshing every few seconds'}</Pill>
      </div>

      <div className="board">
        {COLUMNS.map((s) => (
          <section className="col" key={s} aria-label={LABEL[s]}>
            <div className="col-head"><span>{LABEL[s]}</span><span className="count">{inCol(s).length}</span></div>
            {inCol(s).map((o) => (
              <article className="ticket-card" key={o.id}>
                <div className="head"><span className="no">#{o.queueNumber}</span><span className="name">{(o.studentName || '').split(' ')[0]}</span></div>
                <div>{o.items.map((i) => <div key={i.itemId}>{i.qty}× {i.name}</div>)}</div>
                {o.note && <p className="note">“{o.note}”</p>}
                <p className="note">{hint(o)}</p>
                {actions(o)}
              </article>
            ))}
            {!inCol(s).length && <p className="muted small" style={{ padding: '6px 4px' }}>Nothing here.</p>}
          </section>
        ))}
      </div>

      <section className="panel">
        <h3 style={{ marginBottom: 10 }}>Most recent pickup</h3>
        {lastPickup ? (
          <div className="row between pickup-row">
            <span><b>{lastPickup.channel === 'WALKIN' ? 'Counter sale' : `#${lastPickup.queueNumber}`}</b> · {lastPickup.items.map((i) => `${i.qty}× ${i.name}`).join(', ')}</span>
            <span className="muted">{money(lastPickup.total)} paid at the counter · {time(lastPickup.claimedAt)}</span>
            <Pill tone="open">Claimed &amp; paid</Pill>
          </div>
        ) : <p className="muted">No pickups yet today.</p>}
      </section>

      {claiming && (
        <Modal
          title={`Collect payment · #${claiming.queueNumber}`}
          onClose={() => setClaiming(null)}
          actions={<>
            <button className="btn chip" onClick={() => setClaiming(null)}>Cancel</button>
            <button className="btn primary" disabled={busy === claiming.id} onClick={confirmClaim}>{busy === claiming.id ? 'Saving…' : 'Confirm paid & claimed'}</button>
          </>}
        >
          <div className="row between" style={{ alignItems: 'baseline' }}>
            <span className="muted small">{claiming.studentName} · {claiming.items.map((i) => `${i.qty}× ${i.name}`).join(', ')}</span>
            <b style={{ fontSize: '1.8rem', letterSpacing: '-0.02em' }}>{money(claiming.total)}</b>
          </div>
          <div className="field">Payment method
            <div className="pay-seg" role="group" aria-label="Payment method">
              <button type="button" className={pay === 'CASH' ? 'on' : ''} onClick={() => setPay('CASH')}>Cash</button>
              <button type="button" className={pay === 'GCASH' ? 'on' : ''} onClick={() => setPay('GCASH')}>GCash</button>
            </div>
          </div>
          <p className="muted small">Verify the ticket number before releasing the food.</p>
        </Modal>
      )}

      {rejecting && (
        <Modal
          title={`Reject #${rejecting.queueNumber}?`}
          onClose={() => setRejecting(null)}
          actions={<>
            <button className="btn chip" onClick={() => setRejecting(null)}>Keep order</button>
            <button className="btn rose" disabled={!reason.trim()} onClick={confirmReject}>Reject order</button>
          </>}
        >
          <p className="muted small">{rejecting.studentName} will see this reason, and the stock goes back on the menu.</p>
          <label className="field">Reason
            <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="For example: we ran out of rice" autoFocus />
          </label>
        </Modal>
      )}
    </>
  );
}
