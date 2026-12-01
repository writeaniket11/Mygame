'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Activity, BarChart3, LogOut, ScrollText, ShieldCheck, Target, Users } from 'lucide-react';
import Logo from '@/components/Logo';
import { ToastProvider } from '@/components/ui/Toasts';
import { api } from '@/lib/api';

const NAV = [
  { href: '/admin', label: 'Live Monitor', icon: Activity, exact: true },
  { href: '/admin/reports', label: 'Reports', icon: BarChart3 },
  { href: '/admin/rounds', label: 'Rounds', icon: Target },
  { href: '/admin/players', label: 'Players', icon: Users },
  { href: '/admin/audit', label: 'Audit Log', icon: ScrollText },
];

export default function AdminShell({ children }) {
  const pathname = usePathname();
  const [me, setMe] = useState(null);
  useEffect(() => { api('/admin/me').then((d) => setMe(d.user)).catch(() => {}); }, []);

  const logout = async () => {
    try { await api('/auth/logout', { method: 'POST', redirectOn401: false }); } finally { window.location.assign('/admin/login'); }
  };

  return (
    <ToastProvider>
      <div className="shell admin-shell">
        <aside className="sidebar">
          <Link href="/admin" className="sidebar-logo" aria-label="Admin home">
            <Logo />
          </Link>
          <span className="admin-badge"><ShieldCheck size={14} /> Admin Console</span>
          <nav className="nav" aria-label="Admin">
            {NAV.map(({ href, label, icon: Icon, exact }) => {
              const active = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
              return (
                <Link key={href} href={href} className={`nav-link ${active ? 'is-active' : ''}`} aria-current={active ? 'page' : undefined}>
                  <Icon size={18} aria-hidden />
                  <span>{label}</span>
                </Link>
              );
            })}
            <button type="button" className="nav-link nav-logout" onClick={logout}>
              <LogOut size={18} aria-hidden />
              <span>Logout</span>
            </button>
          </nav>
          <div className="sidebar-foot">
            {me && (
              <div className="user-chip">
                <span className="avatar" aria-hidden><ShieldCheck size={18} /></span>
                <span className="user-name"><strong>{me.displayName}</strong><span>@{me.username}</span></span>
              </div>
            )}
            <p className="disclaimer">Points-only simulation. Admin actions are recorded in the audit log.</p>
          </div>
        </aside>
        <main className="main" id="main">{children}</main>
      </div>
    </ToastProvider>
  );
}
