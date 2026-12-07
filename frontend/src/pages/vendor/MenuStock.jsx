import { useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { Menu } from '../../api';
import { useAuth } from '../../auth';
import { useLive } from '../../hooks';
import { isFewLeft, money } from '../../format';
import { Banner, ErrorNote, Loading, Modal, Pill } from '../../components/ui';

const blank = { name: '', price: '', stock: '', prepMinutes: '5', isAvailable: true };

function ItemModal({ item, onClose, onSave }) {
  const [f, setF] = useState(item ? { name: item.name, price: String(item.price), stock: String(item.stock), prepMinutes: String(item.prepMinutes), isAvailable: item.isAvailable } : blank);
  const [err, setErr] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  async function save() {
    setSaving(true); setErr(null);
    try {
      await onSave({ name: f.name, price: Number(f.price), stock: Number(f.stock), prepMinutes: Number(f.prepMinutes), isAvailable: f.isAvailable });
    } catch (e) { setErr(e); setSaving(false); }
  }

  return (
    <Modal title={item ? `Edit ${item.name}` : 'Add item'} onClose={onClose} actions={<>
      <button className="btn chip" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={saving || !f.name.trim() || f.price === '' || f.stock === ''} onClick={save}>{saving ? 'Saving…' : item ? 'Save changes' : 'Add item'}</button>
    </>}>
      <ErrorNote error={err} />
      <label className="field">Name<input value={f.name} onChange={set('name')} autoFocus /></label>
      <div className="row">
        <label className="field" style={{ flex: 1 }}>Price (₱)<input type="number" min="0" step="0.5" value={f.price} onChange={set('price')} /></label>
        <label className="field" style={{ flex: 1 }}>Stock<input type="number" min="0" step="1" value={f.stock} onChange={set('stock')} /></label>
        <label className="field" style={{ flex: 1 }}>Prep (min)<input type="number" min="0" step="1" value={f.prepMinutes} onChange={set('prepMinutes')} /></label>
      </div>
      <label className="row small"><input type="checkbox" checked={f.isAvailable} onChange={set('isAvailable')} /> Available to order</label>
    </Modal>
  );
}

export default function MenuStock() {
  const { user } = useAuth();
  const { stallName } = useOutletContext();
  const [filter, setFilter] = useState('all');
  const [editing, setEditing] = useState(undefined); // undefined = closed, null = new item, object = edit
  const [openError, setOpenError] = useState(null);

  const { data, error, loading, reload } = useLive(async () => {
    const [vendors, items] = await Promise.all([Menu.vendors(), Menu.items(user.vendorId)]);
    return { stall: vendors.find((v) => v.id === user.vendorId), items };
  }, { every: 10000 });

  if (loading && !data) return <Loading text="Loading menu…" />;
  if (!data) return <ErrorNote error={error} />;
  const { stall, items } = data;
  const shown = items.filter((i) => (filter === 'all' ? true : filter === 'sold' ? i.soldOut : !i.soldOut));
  const low = items.filter(isFewLeft).sort((a, b) => a.stock - b.stock);

  async function toggleOpen(e) {
    setOpenError(null);
    try { await Menu.setOpen(user.vendorId, e.target.value === 'open'); await reload(); } catch (err) { setOpenError(err); }
  }
  async function save(payload) {
    if (editing) await Menu.updateItem(editing.id, payload); else await Menu.addItem(user.vendorId, payload);
    setEditing(undefined);
    await reload();
  }

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Vendor workspace / {stall?.name || stallName}</div>
          <h1>Menu &amp; stock</h1>
          <p>Update stock, pricing, and availability for this stall.</p>
        </div>
        <button className="btn primary" onClick={() => setEditing(null)}>+ Add item</button>
      </div>

      <ErrorNote error={openError} />
      <div className={`banner row between`} style={stall?.isOpen ? undefined : { background: 'var(--rose)' }}>
        <div>
          <b>{stall?.isOpen ? 'Accepting pre-orders' : 'Not accepting pre-orders'}</b>
          <p>Closing the stall stops new orders. Existing tickets stay in the queue.</p>
        </div>
        <select className="select-pill" style={{ background: 'var(--lime)' }} value={stall?.isOpen ? 'open' : 'closed'} onChange={toggleOpen} aria-label="Stall status">
          <option value="open">Open</option>
          <option value="closed">Closed</option>
        </select>
      </div>

      <section className="table-card">
        <div className="table-head">
          <h2 style={{ fontSize: '1.2rem' }}>Today’s menu</h2>
          <select className="select-pill chip" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter items">
            <option value="all">All items</option>
            <option value="available">Available</option>
            <option value="sold">Sold out</option>
          </select>
        </div>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Item</th><th>Price</th><th>Stock</th><th>Prep time</th><th>Availability</th><th>Action</th></tr></thead>
            <tbody>
              {shown.map((i) => (
                <tr key={i.id}>
                  <td className="strong">{i.name}</td>
                  <td>{money(i.price)}</td>
                  <td>{i.stock}</td>
                  <td>{i.prepMinutes} min</td>
                  <td>
                    {!i.isAvailable ? <Pill tone="closed">Unavailable</Pill>
                      : i.stock <= 0 ? <Pill tone="out">Out of stock</Pill>
                      : isFewLeft(i) ? <Pill tone="few">Few orders left</Pill>
                      : <Pill tone="open">Available</Pill>}
                  </td>
                  <td><button className="link-btn" onClick={() => setEditing(i)}>Edit →</button></td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={6} className="muted">No items match this filter.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {low.length > 0 && (
        <Banner tone="few" title={`Few orders left · ${low.map((i) => i.name).join(', ')}`}>
          {low.length === 1 ? `${low[0].stock} serving${low[0].stock === 1 ? '' : 's'} left. ` : ''}Stock is reserved automatically when a pre-order goes through.
        </Banner>
      )}

      {editing !== undefined && <ItemModal item={editing} onClose={() => setEditing(undefined)} onSave={save} />}
    </>
  );
}
