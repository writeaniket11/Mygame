'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import PageHeader from '@/components/ui/PageHeader';
import NumberBall from '@/components/game/NumberBall';
import { PlayersFilter, usePlayersFilter } from './ui';
import { api } from '@/lib/api';
import { fmtDateTime, fmtPoints, fmtRound, fmtSigned } from '@/lib/format';

const STATUS = { OPEN: 'Betting open', LOCKED: 'Betting closed', SPINNING: 'Spinning', RESULT_DECLARED: 'Settling', SETTLED: 'Settled' };

export default function Rounds() {
  const [players, setPlayers] = usePlayersFilter();
  const [rows, setRows] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async (before) => {
    setLoading(true);
    try {
      const d = await api(`/admin/rounds?limit=30&players=${players}${before ? `&before=${before}` : ''}`);
      setRows((prev) => (before ? [...prev, ...d.rounds] : d.rounds));
      setHasMore(d.hasMore);
      setError(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [players]);
  useEffect(() => { load(null); }, [load]);

  return (
    <div className="page admin-page">
      <PageHeader title="Rounds" subtitle="Every round with its result, participation and most-backed number.">
        <PlayersFilter value={players} onChange={setPlayers} />
      </PageHeader>
      <section className="card table-card">
        <div className="table-scroll">
          <table className="table">
            <thead><tr><th>Round</th><th>Status</th><th>Winning</th><th>Started</th><th className="num">Players</th><th className="num">Bets</th>
              <th className="num">Wagered</th><th className="num">Paid</th><th className="num">House net</th><th>Most bet</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/admin/rounds/${r.id}`} className="mono">{fmtRound(r.id)}</Link></td>
                  <td><span className={`tag ${r.status === 'SETTLED' ? 'tag-grant' : 'tag-locked'}`}>{STATUS[r.status]}</span></td>
                  <td>{r.status === 'SETTLED' ? <NumberBall n={r.winningNumber} size="sm" /> : <span className="muted">—</span>}</td>
                  <td>{fmtDateTime(r.startsAt)}</td>
                  <td className="num">{r.players}</td><td className="num">{r.bets}</td>
                  <td className="num">{fmtPoints(r.points)}</td><td className="num">{r.status === 'SETTLED' ? fmtPoints(r.paid) : '—'}</td>
                  <td className={`num ${r.houseNet === null ? 'muted' : r.houseNet >= 0 ? 'pos' : 'neg'}`}>{r.houseNet === null ? '—' : fmtSigned(r.houseNet)}</td>
                  <td>{r.topNumber !== null ? <><NumberBall n={r.topNumber} size="xs" /> <span className="muted small">{fmtPoints(r.topPoints)}</span></> : <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && rows.length === 0 && <p className="empty">No rounds yet.</p>}
          {error && <p className="form-error">{error}</p>}
        </div>
        {hasMore && <button type="button" className="btn btn-ghost load-more" disabled={loading} onClick={() => load(rows.at(-1).id)}>{loading ? 'Loading…' : 'Load more'}</button>}
      </section>
    </div>
  );
}
