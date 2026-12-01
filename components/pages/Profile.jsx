'use client';

import { useEffect, useState } from 'react';
import PageHeader from '@/components/ui/PageHeader';
import { useGame } from '@/components/game/GameProvider';
import { api } from '@/lib/api';
import { fmtDate, fmtPoints, fmtSigned } from '@/lib/format';

export default function Profile() {
  const { me, recent } = useGame();
  const [data, setData] = useState(null);
  useEffect(() => { api('/me').then(setData).catch(() => {}); }, [recent[0]?.id]);
  const user = data?.user ?? me;
  const stats = data?.stats;
  if (!user) return null;
  const winRate = stats && stats.bets ? Math.round((stats.wins / stats.bets) * 100) : 0;

  return (
    <div className="page">
      <PageHeader title="Account Profile" />
      <section className="card profile-card">
        <span className="avatar avatar-lg" aria-hidden>{user.displayName.slice(0, 1).toUpperCase()}</span>
        <div>
          <h2>{user.displayName}</h2>
          <p className="muted">@{user.username} · member since {fmtDate(user.createdAt)}</p>
        </div>
        <div className="profile-balance">
          <span className="label">Balance</span>
          <strong className="gold">{fmtPoints(me?.balance ?? user.balance)} pts</strong>
        </div>
      </section>

      {stats && (
        <div className="stat-grid">
          <div className="card stat"><span className="label">Rounds played</span><strong>{fmtPoints(stats.rounds)}</strong></div>
          <div className="card stat"><span className="label">Bets placed</span><strong>{fmtPoints(stats.bets)}</strong></div>
          <div className="card stat"><span className="label">Winning bets</span><strong>{fmtPoints(stats.wins)}</strong><span className="muted">{winRate}% of bets</span></div>
          <div className="card stat"><span className="label">Biggest win</span><strong className="gold">{fmtPoints(stats.biggestWin)}</strong></div>
          <div className="card stat"><span className="label">Total wagered</span><strong>{fmtPoints(stats.wagered)}</strong></div>
          <div className="card stat"><span className="label">Net result</span><strong className={stats.net >= 0 ? 'pos' : 'neg'}>{fmtSigned(stats.net)}</strong></div>
        </div>
      )}

      <section className="card note-card">
        <h2>About your account</h2>
        <p className="muted">LuckySpin is a points-only simulation for entertainment. Your points cannot be bought, sold, withdrawn or exchanged for anything of value.
          Sessions are secured with an HTTP-only cookie; signing out ends this session on the server immediately.</p>
      </section>
    </div>
  );
}
