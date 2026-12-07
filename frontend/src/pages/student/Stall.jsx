import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Menu, Orders } from '../../api';
import { useCart } from '../../cart';
import { useLive } from '../../hooks';
import { isFewLeft, money } from '../../format';
import { Banner, ErrorNote, Loading, Pill } from '../../components/ui';

export default function Stall() {
  const { id } = useParams();
  const vendorId = Number(id);
  const nav = useNavigate();
  const cart = useCart();
  const { data, error, loading, reload } = useLive(
    async () => {
      const [vendors, items] = await Promise.all([Menu.vendors(), Menu.items(vendorId)]);
      return { vendor: vendors.find((v) => v.id === vendorId), items };
    },
    { every: 10000, deps: [vendorId] }
  );
  const [placing, setPlacing] = useState(false);
  const [problem, setProblem] = useState(null);

  if (loading && !data) return <Loading text="Loading menu…" />;
  if (!data?.vendor) return <><Link to="/" className="back">← All stalls</Link><ErrorNote error={error || new Error('Stall not found')} /></>;

  const { vendor, items } = data;
  const mine = cart.vendorId === vendorId ? cart.lines : [];
  const trayCount = mine.reduce((s, l) => s + l.qty, 0);
  const trayTotal = mine.reduce((s, l) => s + Number(l.item.price) * l.qty, 0);

  const change = (item, delta) => { setProblem(null); cart.setQty(vendorId, item, cart.qtyOf(item.id) + delta); };

  async function place() {
    setPlacing(true); setProblem(null);
    try {
      const order = await Orders.place(vendorId, mine.map((l) => ({ itemId: l.item.id, qty: l.qty })));
      cart.clear();
      nav(`/orders/${order.id}`);
    } catch (e) {
      const msg = e.message || 'Order not placed';
      if (/out of stock/i.test(msg)) setProblem({ title: msg, body: 'Someone ordered the last servings. Remove this item to continue.', action: 'Update tray', kind: 'stock' });
      else if (/closed/i.test(msg)) setProblem({ title: 'Vendor is closed', body: `${vendor.name} isn’t taking orders right now.`, action: 'Browse other stalls', kind: 'closed' });
      else setProblem({ title: msg, body: '', action: 'Try again', kind: 'other' });
      reload();
    } finally { setPlacing(false); }
  }

  function resolveProblem() {
    if (problem.kind === 'closed') { nav('/'); return; }
    if (problem.kind === 'stock') {
      mine.forEach((l) => {
        const fresh = items.find((i) => i.id === l.item.id);
        if (!fresh || fresh.soldOut || l.qty > fresh.stock) cart.remove(l.item.id);
      });
    }
    setProblem(null);
  }

  return (
    <>
      <Link to="/" className="back">← All stalls</Link>
      <section className="hero compact">
        <span className="eyebrow">{vendor.isOpen ? 'Open' : 'Closed'} / {vendor.description}</span>
        <h1>{vendor.name}</h1>
        <p>{vendor.isOpen ? 'Order ahead and pay at the counter.' : 'Browse the menu, or order from an open stall.'}</p>
      </section>

      <h2>Today’s menu</h2>
      <div className="stack" style={{ gap: 12 }}>
        {items.map((it, i) => {
          const qty = cart.vendorId === vendorId ? cart.qtyOf(it.id) : 0;
          // 1-3 left: exact number (it changes what a student can order). 4-5: "Few orders left". Both light red.
          const few = isFewLeft(it) ? (it.stock <= 3 ? `Only ${it.stock} left` : 'Few orders left') : null;
          return (
            <div className="menu-item" key={it.id}>
              <span className="menu-no">{String(i + 1).padStart(2, '0')}</span>
              <div className="grow">
                <b>{it.name}</b>
                <span className="muted small">
                  {money(it.price)} · {it.prepMinutes} min prep
                  {few && <> <Pill tone="few tag">{few}</Pill></>}
                </span>
              </div>
              {it.soldOut ? (
                <Pill tone="out">Out of stock</Pill>
              ) : qty > 0 ? (
                <span className="stepper" role="group" aria-label={`Quantity of ${it.name}`}>
                  <button type="button" onClick={() => change(it, -1)} aria-label={`Remove one ${it.name}`}>−</button>
                  <span aria-live="polite">{qty}</span>
                  <button type="button" onClick={() => change(it, 1)} disabled={qty >= it.stock || qty >= 20} aria-label={`Add one ${it.name}`}>+</button>
                </span>
              ) : (
                <span className="stepper single"><button type="button" onClick={() => change(it, 1)} aria-label={`Add ${it.name}`}>+</button></span>
              )}
            </div>
          );
        })}
        {!items.length && <div className="empty">This stall hasn’t added any items yet.</div>}
      </div>

      {trayCount > 0 && (
        <section className="card tray" aria-label="Your tray">
          <div className="row between">
            <h3>Your tray · {trayCount} item{trayCount === 1 ? '' : 's'}</h3>
            <span className="total">{money(trayTotal)}</span>
          </div>
          <p className="muted small" style={{ marginTop: 4 }}>
            {problem ? `${mine.map((l) => `${l.qty}× ${l.item.name}`).join(' + ')} · Order not placed` : `${mine.map((l) => l.item.name).join(' + ')} · Pay at pickup`}
          </p>
          {problem ? (
            <>
              <Banner tone="error" title={problem.title}>{problem.body}</Banner>
              <button type="button" className="btn block" onClick={resolveProblem}>{problem.action}</button>
            </>
          ) : (
            <button type="button" className="btn primary block" style={{ marginTop: 14 }} onClick={place} disabled={placing}>
              {placing ? 'Placing order…' : 'Place order →'}
            </button>
          )}
        </section>
      )}
    </>
  );
}
