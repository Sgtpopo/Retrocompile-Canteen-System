import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Gateway, Menu } from '../../api';
import { useAuth } from '../../auth';
import { useLive } from '../../hooks';
import { dateTime } from '../../format';
import { Banner, ErrorNote, Loading, OpenPill } from '../../components/ui';

export default function Home() {
  const { user, refresh } = useAuth();
  const { data: vendors, error, loading } = useLive(Menu.vendors, { every: 15000 });
  const [policy, setPolicy] = useState({ strikeLimit: 3, blockDays: 7 });

  useEffect(() => {
    refresh();
    Gateway.config().then((c) => setPolicy({ strikeLimit: c.strikeLimit, blockDays: c.blockDays })).catch(() => {});
  }, [refresh]);

  const openCount = (vendors || []).filter((v) => v.isOpen).length;

  return (
    <>
      <section className="hero">
        <div className="hero-top">
          <span className="eyebrow">Pila / Campus canteen</span>
          <span className="quiet" style={{ textTransform: 'uppercase', letterSpacing: '0.04em' }}>Order ahead</span>
        </div>
        <h1>Lunch without the long line.</h1>
        <p>Pre-order here. Pay and pick up at the stall.</p>
      </section>

      {user.blocked ? (
        <Banner tone="error" title={`Ordering paused · ${user.strikes} no-show strikes`}>
          Please avoid no-shows so that nothing is wasted. You can order again after {dateTime(user.blockedUntil)}.
        </Banner>
      ) : user.strikes > 0 ? (
        <Banner tone="warn" title={`${user.strikes} no-show strike${user.strikes === 1 ? '' : 's'}`}>
          At {policy.strikeLimit} strikes ordering is paused for {policy.blockDays} days. Please claim your orders.
        </Banner>
      ) : null}

      <div className="section-head">
        <h2>Campus stalls</h2>
        {vendors && <span className="pill open">{openCount} open</span>}
      </div>

      {loading && <Loading text="Loading stalls…" />}
      <ErrorNote error={!vendors ? error : null} />
      <div className="stack">
        {(vendors || []).map((v, i) => (
          <Link key={v.id} to={`/stalls/${v.id}`} className="stall">
            <span className={`stall-no ${!v.isOpen ? 'grey' : i % 2 === 0 ? 'peach' : ''}`}>{String(i + 1).padStart(2, '0')}</span>
            <span className="stall-body">
              <b>{v.name}</b>
              <span className="muted small">{v.description}</span>
            </span>
            <OpenPill open={v.isOpen} />
          </Link>
        ))}
      </div>

      <Banner title="How pickup works">Follow your queue ticket and head to the stall once it says Ready.</Banner>
    </>
  );
}
