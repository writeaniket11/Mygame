'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BookOpen, CircleDot, Coins, History, LogOut, Ticket, UserRound } from 'lucide-react';
import Logo from '@/components/Logo';
import { useGame } from '@/components/game/GameProvider';
import { api } from '@/lib/api';
import { fmtPoints } from '@/lib/format';

const NAV = [
  { href: '/play', label: 'Play Now', icon: CircleDot },
  { href: '/bets', label: 'My Bets', icon: Ticket },
  { href: '/history', label: 'Results History', icon: History },
  { href: '/points', label: 'Points Balance', icon: Coins },
  { href: '/rules', label: 'Game Rules', icon: BookOpen },
  { href: '/profile', label: 'Account Profile', icon: UserRound },
];

export default function Sidebar() {
  const pathname = usePathname();
  const { me } = useGame();

  const logout = async () => {
    try {
      await api('/auth/logout', { method: 'POST', redirectOn401: false });
    } finally {
      window.location.assign('/login');
    }
  };

  return (
    <aside className="sidebar">
      <Link href="/play" className="sidebar-logo" aria-label="LuckySpin home">
        <Logo />
      </Link>

      <nav className="nav" aria-label="Main">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <Link key={href} href={href} className={`nav-link ${active ? 'is-active' : ''}`} aria-current={active ? 'page' : undefined}>
              <Icon size={18} strokeWidth={2} aria-hidden />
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
        <Link href="/points" className="balance-card">
          <span className="label">Points Balance</span>
          <strong>{me ? fmtPoints(me.balance) : '—'}</strong>
          <span className="balance-unit">simulated pts</span>
        </Link>
        {me && (
          <div className="user-chip">
            <span className="avatar" aria-hidden>{me.displayName.slice(0, 1).toUpperCase()}</span>
            <span className="user-name">
              <strong>{me.displayName}</strong>
              <span>@{me.username}</span>
            </span>
          </div>
        )}
        <p className="disclaimer">Points-only entertainment simulation. No real money, prizes or rewards.</p>
      </div>
    </aside>
  );
}
