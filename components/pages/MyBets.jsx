'use client';

import { useState } from 'react';
import { Lock } from 'lucide-react';
import PageHeader from '@/components/ui/PageHeader';
import NumberBall from '@/components/game/NumberBall';
import { useGame } from '@/components/game/GameProvider';
import { usePaged } from '@/lib/usePaged';
import { fmtDateTime, fmtPoints, fmtRound, fmtSigned, plural } from '@/lib/format';

const FILTERS = [
  { key: '', label: 'All' },
  { key: 'PENDING', label: 'Locked' },
  { key: 'WON', label: 'Won' },
  { key: 'LOST', label: 'Lost' },
];

function StatusTag({ bet }) {
  if (bet.status === 'PENDING') return <span className="tag tag-locked"><Lock size={11} /> Locked · awaiting result</span>;
  if (bet.status === 'WON') return <span className="tag tag-won">Won</span>;
  return <span className="tag tag-lost">Lost</span>;
}

export default function MyBets() {
  const [filter, setFilter] = useState('');
  const { recent, roundBets } = useGame();
  // refresh when a round settles or a new bet is placed
  const refreshKey = `${recent[0]?.id ?? 0}:${roundBets.length}`;
  const { items, extra, hasMore, loading, error, loadMore } = usePaged('/bets', 'bets', {
    limit: 30, params: filter ? { status: filter } : {}, refreshKey,
  });
  const stats = extra?.stats;

  return (
    <div className="page">
      <PageHeader title="My Bets" subtitle="Every submitted bet is permanently recorded and cannot be modified or cancelled." />

      {stats && (
        <div className="stat-grid">
          <div className="card stat"><span className="label">Bets placed</span><strong>{fmtPoints(stats.bets)}</strong><span className="muted">{plural(stats.rounds, 'round')}</span></div>
          <div className="card stat"><span className="label">Points wagered</span><strong>{fmtPoints(stats.wagered)}</strong></div>
          <div className="card stat"><span className="label">Points returned</span><strong className="gold">{fmtPoints(stats.returned)}</strong></div>
          <div className="card stat"><span className="label">Net result</span><strong className={stats.net >= 0 ? 'pos' : 'neg'}>{fmtSigned(stats.net)}</strong>
            <span className="muted">{plural(stats.wins, 'win')} · {plural(stats.losses, 'loss', 'losses')}</span></div>
        </div>
      )}

      <section className="card table-card">
        <div className="tabs" role="tablist">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} className={filter === f.key ? 'on' : ''}
              onClick={() => setFilter(f.key)}>{f.label}</button>
          ))}
        </div>
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr><th>Round</th><th>Number</th><th className="num">Points</th><th>Submitted</th><th>Transaction ID</th><th>Status</th><th className="num">Outcome</th></tr>
            </thead>
            <tbody>
              {items.map((b) => (
                <tr key={b.id}>
                  <td className="mono">{fmtRound(b.roundId)}</td>
                  <td><NumberBall n={b.number} size="sm" />{b.winningNumber !== null && b.winningNumber !== undefined && b.status !== 'PENDING' && (
                    <span className="muted small"> · drew {b.winningNumber}</span>)}</td>
                  <td className="num">{fmtPoints(b.amount)}</td>
                  <td>{fmtDateTime(b.placedAt)}</td>
                  <td className="mono small">{b.transactionId}</td>
                  <td><StatusTag bet={b} /></td>
                  <td className={`num ${b.status === 'WON' ? 'pos' : b.status === 'LOST' ? 'neg' : 'muted'}`}>
                    {b.status === 'PENDING' ? '—' : b.status === 'WON' ? `+${fmtPoints(b.payout)}` : `−${fmtPoints(b.amount)}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && items.length === 0 && <p className="empty">No bets yet. Head to <a href="/play">Play Now</a> to place your first one.</p>}
          {error && <p className="form-error">{error}</p>}
        </div>
        {hasMore && <button type="button" className="btn btn-ghost load-more" disabled={loading} onClick={loadMore}>{loading ? 'Loading…' : 'Load more'}</button>}
      </section>
    </div>
  );
}
