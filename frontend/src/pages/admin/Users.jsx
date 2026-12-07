import { useEffect, useState } from 'react';
import { Auth, Gateway } from '../../api';
import { useLive } from '../../hooks';
import { dateTime } from '../../format';
import { Banner, ErrorNote, Loading, Modal, Pill } from '../../components/ui';

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const daysLeft = (iso) => Math.max(1, Math.ceil((new Date(iso) - Date.now()) / 86400000));

// PROVISIONAL: the form is not in the Figma yet. Built from the same tokens; replace when designed.
function randomPassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

function CreateVendorModal({ onClose, onCreated }) {
  const [f, setF] = useState({ name: '', email: '', password: '', stallName: '', stallDescription: '' });
  const [err, setErr] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const ready = f.name.trim() && f.email.trim() && f.password.length >= 6 && f.stallName.trim();

  async function save() {
    setSaving(true); setErr(null);
    try { onCreated(await Auth.createVendor(f), f.password); } catch (e) { setErr(e); setSaving(false); }
  }

  return (
    <Modal title="Create vendor account" onClose={onClose} actions={<>
      <button className="btn chip" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={saving || !ready} onClick={save}>{saving ? 'Creating…' : 'Create account'}</button>
    </>}>
      <p className="muted small">This creates the vendor’s sign-in and their stall. The stall starts closed until the vendor adds items and opens it.</p>
      <ErrorNote error={err} />
      <label className="field">Stall name<input value={f.stallName} onChange={set('stallName')} maxLength={60} placeholder="Kusina ni Aling Nena" autoFocus /></label>
      <label className="field">Stall description (optional)<input value={f.stallDescription} onChange={set('stallDescription')} maxLength={120} placeholder="Filipino meals & rice" /></label>
      <label className="field">Account holder name<input value={f.name} onChange={set('name')} placeholder="Aling Nena" autoComplete="off" /></label>
      <label className="field">Email<input type="email" value={f.email} onChange={set('email')} placeholder="nena@canteen.test" autoComplete="off" /></label>
      <label className="field">Temporary password
        <span className="row">
          <input style={{ flex: 1 }} value={f.password} onChange={set('password')} placeholder="At least 6 characters" autoComplete="off" />
          <button type="button" className="btn chip sm" onClick={() => setF({ ...f, password: randomPassword() })}>Generate</button>
        </span>
      </label>
    </Modal>
  );
}

export default function Users() {
  const { data, error, loading, reload } = useLive(Auth.users, { every: 15000 });
  const [policy, setPolicy] = useState({ strikeLimit: 3, blockDays: 7 });
  const [q, setQ] = useState('');
  const [role, setRole] = useState('all');
  const [viewing, setViewing] = useState(null);
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(null); // { user, stall, password } shown once after creation

  useEffect(() => { Gateway.config().then((c) => setPolicy({ strikeLimit: c.strikeLimit, blockDays: c.blockDays })).catch(() => {}); }, []);

  if (loading && !data) return <Loading text="Loading users…" />;
  if (!data) return <ErrorNote error={error} />;

  const shown = data.filter((u) => (role === 'all' || u.role === role) && `${u.name} ${u.email}`.toLowerCase().includes(q.trim().toLowerCase()));

  async function unblock(u) {
    setBusy(u.id); setActionError(null);
    try { await Auth.unblock(u.id); await reload(); } catch (e) { setActionError(e); } finally { setBusy(null); }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Admin workspace / Campus canteen</div>
          <h1>Users</h1>
          <p>Manage student access and create vendor accounts.</p>
        </div>
        <button className="btn primary" onClick={() => { setCreated(null); setCreating(true); }}>+ Create vendor account</button>
      </div>

      <Banner tone="warn" title="No-show policy">
        {policy.strikeLimit} strikes block ordering for {policy.blockDays} days. Students can still sign in and browse. Unblocking resets strikes.
      </Banner>
      <ErrorNote error={actionError} />
      {created && (
        <Banner title={`Vendor account created for ${created.stall.name}`}>
          Sign-in: {created.user.email} · Temporary password: {created.password}. Share it with the vendor now, as it won’t be shown again. The stall is closed until they open it from Menu &amp; stock.
        </Banner>
      )}

      <section className="table-card">
        <div className="table-head">
          <h2 style={{ fontSize: '1.2rem' }}>User directory</h2>
          <div className="row">
            <input className="search" type="search" placeholder="Search users" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search users" />
            <select className="select-pill chip" value={role} onChange={(e) => setRole(e.target.value)} aria-label="Filter by role">
              <option value="all">All roles</option>
              <option value="student">Students</option>
              <option value="vendor">Vendors</option>
              <option value="admin">Admins</option>
            </select>
          </div>
        </div>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Name</th><th>Role</th><th>Strikes</th><th>Ordering status</th><th>Action</th></tr></thead>
            <tbody>
              {shown.map((u) => (
                <tr key={u.id}>
                  <td className="strong">{u.name}</td>
                  <td>{cap(u.role)}</td>
                  <td>{u.role === 'student' ? u.strikes : '—'}</td>
                  <td>{u.role !== 'student' ? '—' : <Pill tone={u.blocked ? 'rose' : ''}>{u.blocked ? `Blocked for ${daysLeft(u.blockedUntil)} day${daysLeft(u.blockedUntil) === 1 ? '' : 's'}` : 'Active'}</Pill>}</td>
                  <td>
                    {u.blocked
                      ? <button className="btn primary sm" disabled={busy === u.id} onClick={() => unblock(u)}>Unblock</button>
                      : <button className="btn chip sm" onClick={() => setViewing(u)}>View</button>}
                  </td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={5} className="muted">No users match your search.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {creating && (
        <CreateVendorModal
          onClose={() => setCreating(false)}
          onCreated={(result, password) => { setCreating(false); setCreated({ ...result, password }); reload(); }}
        />
      )}

      {viewing && (
        <Modal title={viewing.name} onClose={() => setViewing(null)} actions={<button className="btn chip" onClick={() => setViewing(null)}>Close</button>}>
          <dl className="stack small" style={{ margin: 0, gap: 8 }}>
            <div><dt className="muted">Email</dt><dd style={{ margin: 0, fontWeight: 600 }}>{viewing.email}</dd></div>
            <div><dt className="muted">Role</dt><dd style={{ margin: 0, fontWeight: 600 }}>{cap(viewing.role)}</dd></div>
            {viewing.role === 'student' && <div><dt className="muted">No-show strikes</dt><dd style={{ margin: 0, fontWeight: 600 }}>{viewing.strikes}</dd></div>}
            {viewing.vendorId && <div><dt className="muted">Stall ID</dt><dd style={{ margin: 0, fontWeight: 600 }}>{viewing.vendorId}</dd></div>}
            <div><dt className="muted">Joined</dt><dd style={{ margin: 0, fontWeight: 600 }}>{dateTime(viewing.createdAt)}</dd></div>
          </dl>
        </Modal>
      )}
    </>
  );
}
