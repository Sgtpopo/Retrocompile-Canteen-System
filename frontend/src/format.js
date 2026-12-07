const TZ = 'Asia/Manila';

export function money(n) {
  const v = Number(n || 0);
  return `₱${Number.isInteger(v) ? v.toLocaleString('en-PH') : v.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
export const time = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-PH', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }) : '');
export const timeSeconds = (d = new Date()) => d.toLocaleTimeString('en-PH', { timeZone: TZ, hour: 'numeric', minute: '2-digit', second: '2-digit' });
export const dateTime = (iso) => (iso ? new Date(iso).toLocaleString('en-PH', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' }) : '');
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export function ago(iso) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000));
  if (s < 60) return 'Just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ago` : dateTime(iso);
}

// At or below this many servings, an item shows "Few orders left".
export const FEW_LEFT = 5;
export const isFewLeft = (item) => !item.soldOut && item.stock <= FEW_LEFT;

export const itemSummary = (items = []) => items.map((i) => `${i.qty}× ${i.name}`).join(' · ');

export const STATUS_LABEL = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  READY: 'Ready',
  CLAIMED: 'Claimed & paid',
  CANCELLED: 'Cancelled',
  UNCLAIMED: 'Unclaimed',
};
