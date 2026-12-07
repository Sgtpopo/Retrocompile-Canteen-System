import { NavLink, Outlet, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { useNotifications } from '../notifications';
import { Logo } from './ui';
import { useEffect, useState } from 'react';
import { Menu } from '../api';

export function StudentLayout() {
  const { unread } = useNotifications();
  const { logout } = useAuth();
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  const tab = ({ isActive }) => (isActive ? 'active' : '');
  return (
    <div className="student">
      <header className="student-top">
        <Link to="/" aria-label="Pila home"><Logo size="1.6rem" /></Link>
        <span className="row" style={{ gap: 8 }}>
          <Link to="/alerts" className={`pill ${unread ? 'lime' : ''}`}>
            {unread ? `${unread} new alert${unread === 1 ? '' : 's'}` : 'Notifications'}
          </Link>
          <button type="button" className="pill" onClick={logout}>Sign out</button>
        </span>
      </header>
      <main className="student-main"><Outlet /></main>
      <nav className="tabbar" aria-label="Primary">
        <NavLink to="/" end className={() => (pathname === '/' || pathname.startsWith('/stalls') ? 'active' : '')}>Browse</NavLink>
        <NavLink to="/orders" className={tab}>My orders</NavLink>
        <NavLink to="/alerts" className={tab}>Alerts</NavLink>
      </nav>
    </div>
  );
}

export function StaffLayout({ kind, links }) {
  const { user, logout } = useAuth();
  const [stallName, setStallName] = useState('');
  useEffect(() => {
    if (kind !== 'vendor' || !user?.vendorId) return;
    Menu.vendors().then((v) => setStallName(v.find((x) => x.id === user.vendorId)?.name || '')).catch(() => {});
  }, [kind, user]);

  return (
    <>
      <header className="staff-nav">
        <span className="brand"><span className="logo-mark">P.</span>pila <span className="slash">/ {kind}</span></span>
        <nav aria-label="Primary">
          {links.map(([to, label]) => <NavLink key={to} to={to} className={({ isActive }) => (isActive ? 'active' : '')}>{label}</NavLink>)}
        </nav>
        <div className="who">
          <span>{kind === 'admin' ? user.name : user.name}</span>
          <button type="button" onClick={logout}>Sign out</button>
        </div>
      </header>
      <main className="staff-main" data-stall={stallName}><Outlet context={{ stallName }} /></main>
    </>
  );
}
