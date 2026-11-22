// Date helpers pinned to Asia/Manila (UTC+8, no DST).
const TZ = 'Asia/Manila';

function manilaDate(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

function manilaHour(d) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(new Date(d))) % 24;
}

function isValidDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00+08:00`));
}

// [from, to) ISO range covering one Manila calendar day.
function dayRange(date) {
  const from = new Date(`${date}T00:00:00+08:00`);
  const to = new Date(from.getTime() + 24 * 3600 * 1000);
  return { from: from.toISOString(), to: to.toISOString() };
}

function formatManila(d) {
  return new Date(d).toLocaleString('en-PH', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' });
}

module.exports = { TZ, manilaDate, manilaHour, isValidDate, dayRange, formatManila };
