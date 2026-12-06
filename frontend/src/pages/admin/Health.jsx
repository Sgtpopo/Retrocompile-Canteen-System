import { useEffect, useState } from 'react';
import { Gateway } from '../../api';
import { useLive } from '../../hooks';
import { timeSeconds } from '../../format';
import { Banner, ErrorNote, Loading, Pill } from '../../components/ui';

const META = {
  auth: { name: 'Authentication', desc: 'Sign-in and role permissions', off: 'Sign-in is unavailable' },
  menu: { name: 'Vendor & Menu', desc: 'Stall settings, menus, and stock', off: 'Menus and stock are unavailable' },
  order: { name: 'Order', desc: 'Pre-orders and counter sales', off: 'Ordering is unavailable' },
  queue: { name: 'Queue', desc: 'Daily tickets and wait estimates', off: 'Queue numbers are unavailable' },
  notify: { name: 'Notification', desc: 'In-app alerts and live updates', off: 'In-app alerts and live updates unavailable' },
  report: { name: 'Reporting', desc: 'Sales and pickup performance', off: 'Reports are unavailable' },
};

// What the outage means for people, using the fault-tolerance rules in the README.
function describe(down) {
  const has = (k) => down.includes(k);
  if (!down.length) return { head: 'All systems operational', tone: 'lime', title: 'If a service goes offline', body: 'Orders can still go through if notifications are down. If Menu or Queue is down, new orders pause.' };
  if (has('auth')) return { head: 'Sign-in is unavailable', tone: 'rose', title: 'People can’t sign in', body: 'Signed-in users may keep working until their session expires. Bring the Authentication service back first.' };
  if (has('order') || has('menu') || has('queue')) return { head: 'New orders are paused', tone: 'rose', title: 'Ordering is paused', body: 'Students can still browse and check their orders. Nothing is lost: stock is released if an order can’t be completed.' };
  if (has('report')) return { head: 'Reports are unavailable', tone: 'peach', title: 'Ordering is still available', body: 'Pre-orders and counter sales continue. Reports return when the service is back.' };
  return { head: 'Notifications are offline', tone: 'peach', title: 'Ordering is still available', body: 'Pre-orders still go through. Students can check status from My orders while alerts are offline.' };
}

export default function Health() {
  const { data, error, loading, reload } = useLive(Gateway.health, { every: 5000 });
  const [checked, setChecked] = useState(new Date());
  useEffect(() => { if (data) setChecked(new Date()); }, [data]);

  if (loading && !data) return <Loading text="Checking services…" />;
  if (!data) return <ErrorNote error={error} />;

  const down = data.filter((s) => s.status !== 'up').map((s) => s.service);
  const up = data.length - down.length;
  const d = describe(down);
  const host = `${window.location.protocol}//${window.location.hostname}`;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Admin workspace / Campus canteen</div>
          <h1>System health</h1>
          <p>Monitor the six APIs that power student ordering, stall operations, and reporting.</p>
        </div>
        <button className="btn" onClick={reload}>Refresh status</button>
      </div>

      <section className="health-hero" aria-live="polite">
        <div>
          <span className="eyebrow">Gateway status</span>
          <h2>{d.head}</h2>
          <p>Last checked at {timeSeconds(checked)} · Asia/Manila</p>
        </div>
        <Pill tone={down.length ? 'peach' : 'lime'}>{up} / {data.length} services online</Pill>
      </section>

      <div className="services">
        {data.map((s, i) => {
          const m = META[s.service] || { name: s.name, desc: '', off: 'Not responding' };
          const on = s.status === 'up';
          return (
            <article className="svc" key={s.service}>
              <div className="top">
                <span className="eyebrow">Service {String(i + 1).padStart(2, '0')}</span>
                <Pill tone={on ? 'open' : 'rose'}>{on ? 'Online' : 'Offline'}</Pill>
              </div>
              <h3>{m.name}</h3>
              <p className="muted small">{on ? m.desc : m.off}</p>
              <a href={`${host}:${s.port}/docs`} target="_blank" rel="noreferrer">API documentation ↗</a>
            </article>
          );
        })}
      </div>

      <Banner tone={down.length && d.tone === 'rose' ? 'error' : down.length ? 'warn' : ''} title={d.title}>{d.body}</Banner>
    </>
  );
}
