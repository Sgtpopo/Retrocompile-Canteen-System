import { STATUS_LABEL } from '../format';

export function Logo({ size }) {
  return (
    <span className="logo" style={size ? { fontSize: size } : undefined}>
      <span className="logo-mark">P.</span>pila
    </span>
  );
}

export const Pill = ({ tone = '', children }) => <span className={`pill ${tone}`}>{children}</span>;

export function OpenPill({ open }) {
  return <Pill tone={open ? 'open' : 'closed'}>{open ? 'Open' : 'Closed'}</Pill>;
}

const STATUS_TONE = { PLACED: 'mint', ACCEPTED: 'mint', PREPARING: 'peach', READY: 'lime', CLAIMED: 'open', CANCELLED: 'rose', UNCLAIMED: 'rose' };
export const StatusPill = ({ status }) => <Pill tone={STATUS_TONE[status] || ''}>{STATUS_LABEL[status] || status}</Pill>;

export function Banner({ tone = '', title, children }) {
  return (
    <div className={`banner ${tone}`} role={tone === 'error' ? 'alert' : undefined}>
      {title && <b>{title}</b>}
      {children && <p>{children}</p>}
    </div>
  );
}

export function Stat({ label, value, note, label2 }) {
  return (
    <div className="stat">
      {label && <span className="label">{label}</span>}
      <b>{value}</b>
      <span>{note || label2}</span>
    </div>
  );
}

export function Modal({ title, onClose, children, actions }) {
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
        <div className="actions">{actions}</div>
      </div>
    </div>
  );
}

export const Loading = ({ text = 'Loading…' }) => <div className="empty" aria-busy="true">{text}</div>;
export const ErrorNote = ({ error }) => (error ? <Banner tone="error" title="Something went wrong">{error.message}</Banner> : null);
