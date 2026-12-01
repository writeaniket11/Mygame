'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Bot } from 'lucide-react';
import PageHeader from '@/components/ui/PageHeader';
import NumberBall from '@/components/game/NumberBall';
import NumberBars from './NumberBars';
import { PlayersFilter, StatTile, pct, usePlayersFilter } from './ui';
import { api } from '@/lib/api';
import { fmtDateTime, fmtPoints, fmtRound, fmtSigned, fmtTime, plural } from '@/lib/format';

export default function RoundDetail({ id }) {
  const [players, setPlayers] = usePlayersFilter();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    api(`/admin/rounds/${id}?players=${players}`).then(setData).catch((e) => setError(e.message));
  }, [id, players]);

  if (error) return <div className="page"><p className="form-error">{error}</p></div>;
  if (!data) return <div className="loading-stage"><div className="spinner" /> Loading round…</div>;
  const { round, totals, participation, numbers, topNumber, bets } = data;
  const settled = round.status === 'SETTLED';

  return (
    <div className="page admin-page">
      <Link href="/admin/rounds" className="back-link"><ArrowLeft size={15} /> All rounds</Link>
      <PageHeader title={`Round ${fmtRound(round.id)}`} subtitle={`${fmtDateTime(round.startsAt)} · ${round.status.replace('_', ' ').toLowerCase()} · public id ${round.publicId}`}>
        <PlayersFilter value={players} onChange={setPlayers} />
      </PageHeader>

      <div className="admin-tiles">
        <StatTile label="Winning number" value={round.winningNumber !== null && settled ? <NumberBall n={round.winningNumber} size="md" /> : '—'}
          sub={round.resultDeclaredAt ? `declared ${fmtTime(round.resultDeclaredAt)}` : 'not declared yet'} />
        <StatTile label="Points wagered" value={fmtPoints(totals.points)} tone="gold" sub={plural(totals.bets, 'bet')} />
        <StatTile label="Points paid out" value={settled ? fmtPoints(totals.paid) : '—'} sub={`pays ${round.payoutMultiplier}× on the winning number`} />
        <StatTile label="House net" value={totals.houseNet === null ? '—' : fmtSigned(totals.houseNet)} tone={totals.houseNet === null ? '' : totals.houseNet >= 0 ? 'pos' : 'neg'} />
        <StatTile label="Players" value={players === 'all' ? participation.players : participation.realPlayers}
          sub={`${participation.realPlayers} real · ${participation.simulatedPlayers} simulated`} />
      </div>

      <section className="card admin-card">
        <header className="card-head"><h2>Points by number</h2>{topNumber && <span className="muted small">Most bet: {topNumber.number} ({pct(topNumber.share)})</span>}</header>
        <NumberBars numbers={numbers} highlight={topNumber?.number ?? null} winning={settled ? round.winningNumber : null}
          tip={(n) => [`${fmtPoints(n.points)} pts · ${pct(n.share)}`, `${plural(n.bets, 'bet')} · ${plural(n.players, 'player')}`, `Pays ${fmtPoints(n.payoutIfWins)} if it wins`]} />
      </section>

      <section className="card table-card">
        <header className="card-head"><h2>All bets in this round</h2><span className="muted small">{plural(bets.length, 'bet')}</span></header>
        <div className="table-scroll">
          <table className="table">
            <thead><tr><th>Time</th><th>Player</th><th>Number</th><th className="num">Points</th><th>Status</th><th className="num">Payout</th><th>Transaction ID</th></tr></thead>
            <tbody>
              {bets.map((b) => (
                <tr key={b.id}>
                  <td className="mono small">{fmtTime(b.placedAt)}</td>
                  <td><Link href={`/admin/players/${b.user.id}`}>{b.user.displayName}</Link>{b.user.isBot && <span className="tag tag-bot"><Bot size={11} /> sim</span>}</td>
                  <td><NumberBall n={b.number} size="sm" /></td>
                  <td className="num">{fmtPoints(b.amount)}</td>
                  <td><span className={`tag ${b.status === 'WON' ? 'tag-won' : b.status === 'LOST' ? 'tag-lost' : 'tag-locked'}`}>{b.status === 'PENDING' ? 'Locked' : b.status === 'WON' ? 'Won' : 'Lost'}</span></td>
                  <td className="num">{b.status === 'WON' ? `+${fmtPoints(b.payout)}` : '—'}</td>
                  <td className="mono small">{b.transactionId}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {bets.length === 0 && <p className="empty">No bets in this round.</p>}
        </div>
      </section>
    </div>
  );
}
