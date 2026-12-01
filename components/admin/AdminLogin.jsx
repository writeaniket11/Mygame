'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Eye, EyeOff, ShieldCheck } from 'lucide-react';
import Logo from '@/components/Logo';
import { api } from '@/lib/api';

export default function AdminLogin() {
  const params = useSearchParams();
  const [form, setForm] = useState({ username: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api('/admin/login', { method: 'POST', body: { username: form.username.trim(), password: form.password.trim() }, redirectOn401: false });
      const next = params.get('next');
      window.location.assign(next && next.startsWith('/admin') && !next.startsWith('//') ? next : '/admin');
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="auth-card admin-login">
      <Logo size={44} />
      <h1><ShieldCheck size={24} /> Admin Console</h1>
      <p className="muted">Sign in with the administrator account. Players sign in on the regular login page.</p>
      <form className="auth-form" onSubmit={submit} noValidate>
        <label><span>Admin username</span>
          <input autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={form.username}
            onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))} /></label>
        <label><span>Password</span>
          <span className="password-field">
            <input type={show ? 'text' : 'password'} autoComplete="current-password" autoCapitalize="none" autoCorrect="off" spellCheck={false}
              value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} />
            <button type="button" className="icon-btn" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}>
              {show ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </span></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button type="submit" className="btn btn-gold btn-xl" disabled={busy || !form.username || !form.password}>
          <ShieldCheck size={18} /> {busy ? 'Signing in…' : 'Sign in to admin'}
        </button>
      </form>
      <p className="muted small">The admin account is configured with the ADMIN_USERNAME and ADMIN_PASSWORD environment variables on the server.</p>
    </div>
  );
}
