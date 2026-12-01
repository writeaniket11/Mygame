'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Eye, EyeOff, LogIn, UserPlus } from 'lucide-react';
import Logo from '@/components/Logo';
import { api } from '@/lib/api';
import { NUMBER_COLORS } from '@/lib/numbers';

const DEMO_ACCOUNTS = [
  { username: 'demo', password: 'demo1234', note: '10,000 pts' },
  { username: 'alice', password: 'alice1234', note: '25,000 pts' },
  { username: 'bob', password: 'bob12345', note: '5,000 pts' },
  { username: 'lowbalance', password: 'lowbal1234', note: '120 pts' },
];

function safeNext(value) {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '/play';
}

export default function AuthForm({ mode }) {
  const params = useSearchParams();
  const isLogin = mode === 'login';
  const [form, setForm] = useState({ username: '', password: '', displayName: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);

  const submit = async (e, override) => {
    e?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const body = override ?? form;
    try {
      await api(isLogin ? '/auth/login' : '/auth/register', {
        method: 'POST',
        redirectOn401: false,
        body: isLogin ? { username: body.username.trim(), password: body.password } : { ...body, username: body.username.trim() },
      });
      window.location.assign(safeNext(params.get('next')));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="auth-card">
      <div className="auth-balls" aria-hidden>
        {NUMBER_COLORS.map((c, i) => <span key={i} style={{ '--c': c }}>{i}</span>)}
      </div>
      <Logo size={44} />
      <h1>{isLogin ? 'Welcome back' : 'Create your account'}</h1>
      <p className="muted">Predict the number. Watch the wheel. Points-only fun – no real money involved.</p>

      <form onSubmit={submit} className="auth-form" noValidate>
        <label>
          <span>Username</span>
          <input autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={form.username} onChange={set('username')} required minLength={3} maxLength={24} />
        </label>
        {!isLogin && (
          <label>
            <span>Display name <em>(optional)</em></span>
            <input autoComplete="nickname" value={form.displayName} onChange={set('displayName')} maxLength={40} />
          </label>
        )}
        <label>
          <span>Password</span>
          <span className="password-field">
            <input type={show ? 'text' : 'password'} autoComplete={isLogin ? 'current-password' : 'new-password'} autoCapitalize="none" autoCorrect="off"
              spellCheck={false} value={form.password} onChange={set('password')} required minLength={isLogin ? 1 : 8} />
            <button type="button" className="icon-btn" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}>
              {show ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </span>
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button type="submit" className="btn btn-gold btn-xl" disabled={busy}>
          {isLogin ? <><LogIn size={18} /> {busy ? 'Signing in…' : 'Sign in'}</> : <><UserPlus size={18} /> {busy ? 'Creating…' : 'Create account'}</>}
        </button>
      </form>

      {isLogin ? (
        <>
          <p className="auth-switch">New here? <Link href="/register">Create an account</Link> and get 10,000 practice points.</p>
          <div className="demo-accounts">
            <span className="label">Development sample accounts</span>
            <div className="demo-grid">
              {DEMO_ACCOUNTS.map((a) => (
                <button key={a.username} type="button" className="demo-btn" disabled={busy}
                  onClick={() => { setForm((f) => ({ ...f, ...a })); submit(null, a); }}>
                  <strong>{a.username}</strong>
                  <span className="mono">{a.password}</span>
                  <span className="muted">{a.note}</span>
                </button>
              ))}
            </div>
          </div>
        </>
      ) : (
        <p className="auth-switch">Already have an account? <Link href="/login">Sign in</Link></p>
      )}
    </div>
  );
}
