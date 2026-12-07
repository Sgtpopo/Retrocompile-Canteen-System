import { useState } from 'react';
import { Reports as ReportsApi } from '../../api';
import { useLive } from '../../hooks';
import { money, today } from '../../format';
import { ErrorNote, Loading, Pill, Stat } from '../../components/ui';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export default function Reports() {
  const [date, setDate] = useState(today());
  const { data, error, loading } = useLive(() => ReportsApi.summary(date), { every: 30000, deps: [date] });

  const sales = data?.sales;
  const walk = sales?.walkInOrders || 0;
  const pre = sales ? sales.totalOrders - walk : 0;
  const avg = data?.waitTimes?.overall?.avgWaitMinutes;
  const rate = data?.unclaimedRate?.overall?.rate;

  // Show the span of hours that actually had orders, like the design does.
  const hours = data?.peakHours?.hours || [];
  const active = hours.filter((h) => h.orders > 0);
  const from = active.length ? hours.indexOf(active[0]) : 0;
  const to = active.length ? hours.indexOf(active[active.length - 1]) : -1;
  const shown = hours.slice(from, to + 1);
  const max = Math.max(1, ...shown.map((h) => h.orders));

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Admin workspace / Campus canteen</div>
          <h1>Canteen reports</h1>
          <p>Follow sales, wait times, and pickup performance across campus stalls.</p>
        </div>
        <label className="date-pill">
          {date === today() ? 'Today' : new Date(`${date}T00:00:00+08:00`).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric' })} ▾
          <input type="date" value={date} max={today()} onClick={(e) => e.currentTarget.showPicker?.()} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Report date" />
        </label>
      </div>

      {loading && !data && <Loading text="Building the report…" />}
      <ErrorNote error={!data ? error : null} />

      {data && (
        <>
          <div className="stats">
            <Stat label="Claimed sales" value={money(sales.totalSales)} note={`${money(sales.preOrderSales)} pre-order · ${money(sales.walkInSales)} counter`} />
            <Stat label="Orders recorded" value={sales.totalOrders} note={`${plural(pre, 'pre-order', 'pre-orders')} · ${plural(walk, 'counter sale', 'counter sales')}`} />
            <Stat label="Average wait" value={avg == null ? '–' : `${avg} min`} note="From placed to ready" />
            <Stat label="Unclaimed rate" value={rate == null ? '–' : `${(rate * 100).toFixed(1)}%`} note="Pre-orders only" />
          </div>

          <div className="two-col">
            <section className="panel">
              <div className="panel-head"><h3>Orders by hour</h3><Pill>Asia/Manila</Pill></div>
              <p className="muted small">Non-cancelled orders</p>
              {shown.length ? (
                <div className="bars" role="img" aria-label={`Orders by hour. Peak: ${data.peakHours.peakHour}`}>
                  {shown.map((h) => (
                    <div key={h.hour} className={`bar ${h.label === data.peakHours.peakHour ? 'peak' : ''}`}>
                      <span>{h.orders}</span>
                      <i style={{ height: Math.max(8, (h.orders / max) * 130) }} />
                      <span className="lbl">{h.label}</span>
                    </div>
                  ))}
                </div>
              ) : <div className="empty">No orders on this day.</div>}
            </section>

            <section className="panel">
              <div className="panel-head"><h3>Top items</h3><Pill>Claimed only</Pill></div>
              {data.topItems.length ? (
                <ol className="rank">
                  {data.topItems.map((t, i) => (
                    <li key={t.itemId}><span className="n">{String(i + 1).padStart(2, '0')}</span><b>{t.name}</b><span className="v">{t.qty} sold</span></li>
                  ))}
                </ol>
              ) : <div className="empty">Nothing has been claimed yet.</div>}
            </section>
          </div>

          <section className="panel">
            <div className="panel-head"><h3>Sales by stall</h3><Pill>Claimed sales</Pill></div>
            <ul className="rank ruled">
              {sales.vendors.map((v) => <li key={v.vendorId}><b>{v.vendorName}</b><span className="v">{money(v.totalSales)}</span></li>)}
            </ul>
          </section>
        </>
      )}
    </>
  );
}
