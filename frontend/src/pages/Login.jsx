import { useState } from 'react';
import { useAuth } from '../auth';
import { Logo, Banner } from '../components/ui';

// PROVISIONAL: sign-in / register are not in the Figma yet. Built from the same tokens; replace when designed.
const DEMO = [
  ['Student · Juan', 'juan@canteen.test', 'student123'],
  ['Vendor · Aling Nena', 'nena@canteen.test', 'vendor123'],
  ['Admin · Canteen office', 'admin@canteen.test', 'admin123'],
];

export default function Login() {
  const { login, register } = useAuth();
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      if (mode === 'login') await login(form.email, form.password);
      else await register(form.name, form.email, form.password);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <Logo />
        <div className="hero">
          <h1 style={{ fontSize: '2rem' }}>Lunch without the long line.</h1>
          <p>Pre-order here. Pay and pick up at the stall.</p>
        </div>
        <form className="card stack" onSubmit={submit}>
          <h2>{mode === 'login' ? 'Sign in' : 'Create student account'}</h2>
          {error && <Banner tone="error" title={error} />}
          {mode === 'register' && <label className="field">Name<input value={form.name} onChange={set('name')} required autoComplete="name" /></label>}
          <label className="field">Email<input type="email" value={form.email} onChange={set('email')} required autoComplete="email" /></label>
          <label className="field">Password<input type="password" value={form.password} onChange={set('password')} required minLength={mode === 'register' ? 6 : undefined} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
          <button className="btn primary block" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
          <button type="button" className="link-btn small" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }}>
            {mode === 'login' ? 'New student? Create an account' : 'Already have an account? Sign in'}
          </button>
          {mode === 'login' && (
            <div className="demo-list">
              <span className="muted small">Demo accounts</span>
              {DEMO.map(([label, email, password]) => (
                <button type="button" key={email} onClick={() => setForm({ ...form, email, password })}>{label}</button>
              ))}
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
