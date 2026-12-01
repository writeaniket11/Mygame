'use client';

import { useEffect, useState } from 'react';
import PageHeader from '@/components/ui/PageHeader';
import NumberBall from '@/components/game/NumberBall';
import { useGame } from '@/components/game/GameProvider';
import { usePaged } from '@/lib/usePaged';
import { api } from '@/lib/api';
import { NUMBER_COLORS } from '@/lib/numbers';
import { fmtDateTime, fmtPoints, fmtRound, fmtSigned } from '@/lib/format';

function Frequency({ refreshKey }) {
  const [data, setData] = useState(null);
  useEffect(() => { api('/rounds/stats?sample=100').then(setData).catch(() => {}); }, [refreshKey]);
  if (!data) return null;
  const max = Math.max(1, ...data.counts);
  return (
    <section className="card freq-card">
      <header className="card-head"><h2>Number frequency</h2><span className="muted">last {data.sample} rounds</span></header>
      <div className="freq" role="img" aria-label="How often each number won">
        {data.counts.map((c, n) => (
          <div key={n} className="freq-col">
            <span className="freq-val">{c}</span>
            <div className="freq-bar"><span style={{ height: `${(c / max) * 100}%`, background: NUMBER_COLORS[n] }} /></div>
            <NumberBall n={n} size="xs" />
          </div>
        ))}
      </div>
      <p className="muted small">Every draw is independent and uniformly random – past results do not influence future rounds.</p>
    </section>
  );
}

export default function ResultsHistory() {
  const { recent } = useGame();
  const refreshKey = recent[0]?.id ?? 0;
  const { items, hasMore, loading, error, loadMore } = usePaged('/rounds', 'rounds', { limit: 25, refreshKey });

  return (
    <div className="page">
      <PageHeader title="Results History" subtitle="Every declared round result, with simulated participation and your own outcome." />
      <Frequency refreshKey={refreshKey} />
      <section className="card table-card">
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr><th>Round</th><th>Winning number</th><th>Declared</th><th className="num">Players</th><th className="num">Bets</th>
                <th className="num">Points wagered</th><th className="num">Points paid</th><th className="num">You</th></tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <td className="mono">{fmtRound(r.id)}</td>
                  <td><NumberBall n={r.winningNumber} size="sm" /></td>
                  <td>{fmtDateTime(r.resultDeclaredAt)}</td>
                  <td className="num">{r.totals?.players ?? 0}</td>
                  <td className="num">{r.totals?.bets ?? 0}</td>
                  <td className="num">{fmtPoints(r.totals?.wagered ?? 0)}</td>
                  <td className="num">{fmtPoints(r.totals?.payout ?? 0)}</td>
                  <td className={`num ${r.mine ? (r.mine.net >= 0 ? 'pos' : 'neg') : 'muted'}`}>{r.mine ? fmtSigned(r.mine.net) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && items.length === 0 && <p className="empty">No rounds have finished yet – the first result appears after the wheel stops.</p>}
          {error && <p className="form-error">{error}</p>}
        </div>
        {hasMore && <button type="button" className="btn btn-ghost load-more" disabled={loading} onClick={loadMore}>{loading ? 'Loading…' : 'Load more'}</button>}
      </section>
    </div>
  );
}
