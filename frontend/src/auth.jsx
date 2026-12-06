import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Auth, session, setUnauthorizedHandler } from './api';

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);

export const homeFor = (role) => ({ student: '/', vendor: '/vendor/queue', admin: '/admin/health' }[role] || '/login');

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => (session.token() ? session.user() : null));

  const logout = useCallback(() => { session.clear(); setUser(null); }, []);
  useEffect(() => { setUnauthorizedHandler(logout); }, [logout]);

  const login = useCallback(async (email, password) => {
    const { token, user: u } = await Auth.login(email, password);
    session.save(token, u);
    setUser(u);
    return u;
  }, []);

  const register = useCallback(async (name, email, password) => {
    await Auth.register(name, email, password);
    return login(email, password);
  }, [login]);

  // Refresh strikes / blocked state from the server.
  const refresh = useCallback(async () => {
    try { const u = await Auth.me(); session.saveUser(u); setUser(u); return u; } catch { return null; }
  }, []);

  const value = useMemo(() => ({ user, login, register, logout, refresh }), [user, login, register, logout, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
