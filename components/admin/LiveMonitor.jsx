'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Bot } from 'lucide-react';
import PageHeader from '@/components/ui/PageHeader';
import NumberBall from '@/components/game/NumberBall';
import NumberBars from './NumberBars';
import { PhasePill, PlayersFilter, StatTile, pct, usePlayersFilter } from './ui';
import { api } from '@/lib/api';
import { derivePhase } from '@/lib/phase';
import { fmtCountdown, fmtPoints, fmtRound, fmtSigned, fmtTime, plural } from '@/lib/format';

const POLL_MS = 1_500;

function useLive(players) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const offset = useRef(0);
  useEffect(() => {
    let stopped = false;
    let timer;
    const tick = async () => {
      const t0 = Date.now();
      try {
        const d = await api(`/admin/live?players=${players}`);
        const t1 = Date.now();
        offset.current = d.serverNow + (t1 - t0) / 2 - t1;
        if (!stopped) { setData(d); setError(null); }
      } catch (err) {
        if (!stopped) setError(err.message);
      }
      if (!stopped) timer = setTimeout(tick, document.visibilityState === 'hidden' ? 10_000 : POLL_MS);
    };
    tick();
    return () => { stopped = true; clearTimeout(timer); };
  }, [players]);
  return { data, error, offset };
}

function useNow(offset) {
  const [now, setNow] = useState(() => Date.now() + offset.current);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() + offset.current), 250);
    return () => clearInterval(id);
  }, [offset]);
  return now;
}

export default function LiveMonitor() {
  const [players, setPlayers] = usePlayersFilter();
  const { data, error, offset } = useLive(players);
  const now = useNow(offset);

  if (!data) {
    return <div className="loading-stage">{error ? <span className="form-error">{error}</span> : <><div className="spinner" /> Loading live data…</>}</div>;
  }
  if (!data.round) return <div className="page"><PageHeader title="Live Monitor" /><p className="empty">No rounds yet.</p></div>;

  const { round, numbers, totals, participation, topNumber, maxPayout, worstCaseHouseNet, bestCaseHouseNet, recentBets, previousRound } = data;
  const phase = derivePhase(round, now);
  const showWinner = phase === 'RESULT' ? round.winningNumber : null;
  const counting = phase === 'OPEN' || phase === 'LOCKED';
  const mult = round.payoutMultiplier;

  return (
    <div className="page admin-page">
      <PageHeader title="Live Monitor" subtitle="The round in progress, updated every 1.5 seconds.">
        <PlayersFilter value={players} onChange={setPlayers} />
      </PageHeader>
      {error && <p className="form-error">Live updates interrupted: {error}</p>}

      <div className="admin-tiles">
        <StatTile label={`Round ${fmtRound(round.id)}`} value={counting ? fmtCountdown(round.endsAt - now) : phase === 'SPINNING' ? 'Spinning' : 'Result'}
          sub={phase === 'OPEN' ? `Betting closes in ${fmtCountdown(round.bettingClosesAt - now)}` : phase === 'LOCKED' ? 'Betting closed' : `Winning number ${showWinner ?? '…'}`}>
          <PhasePill round={round} now={now} />
        </StatTile>
        <StatTile label="Points in play" value={fmtPoints(totals.points)} sub={plural(totals.bets, 'bet')} tone="gold" />
        <StatTile label="Players this round" value={fmtPoints(totals.players)}
          sub={players === 'all' ? `${participation.realPlayers} real · ${participation.simulatedPlayers} simulated` : 'real players only'} />
        <StatTile label="Highest bet number" value={topNumber ? <span className="tile-ball"><NumberBall n={topNumber.number} size="md" /> {fmtPoints(topNumber.points)}</span> : '—'}
          sub={topNumber ? `${pct(topNumber.share)} of points · ${plural(topNumber.players, 'player')}` : 'No bets yet'} />
        <StatTile label="Biggest possible payout" value={maxPayout ? fmtPoints(maxPayout.payout) : '—'}
          sub={maxPayout ? `if ${maxPayout.number} wins · house net ${fmtSigned(maxPayout.houseNet)}` : 'No exposure yet'}
          tone={maxPayout && maxPayout.houseNet < 0 ? 'neg' : ''} />
      </div>

      <section className="card admin-card">
        <header className="card-head">
          <h2>Points by number · Round {fmtRound(round.id)}</h2>
          <span className="muted small">Winning number pays {mult}× · house result ranges from {fmtSigned(worstCaseHouseNet)} to {fmtSigned(bestCaseHouseNet)}</span>
        </header>
        <NumberBars
          numbers={numbers}
          highlight={topNumber?.number ?? null}
          winning={showWinner}
          tip={(n) => [
            `${fmtPoints(n.points)} pts · ${pct(n.share)}`,
            `${plural(n.bets, 'bet')} · ${plural(n.players, 'player')}`,
            `Pays ${fmtPoints(n.payoutIfWins)} if it wins`,
            `House net ${fmtSigned(n.houseNetIfWins)}`,
          ]}
        />
      </section>

      <section className="card table-card">
          <header className="card-head"><h2>Breakdown by number</h2></header>
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr><th>Number</th><th className="num">Points</th><th className="num">Share</th><th className="num">Bets</th><th className="num">Players</th>
                  <th className="num">Pays if wins</th><th className="num">House net if wins</th></tr>
              </thead>
              <tbody>
                {numbers.map((n) => (
                  <tr key={n.number} className={topNumber?.number === n.number ? 'row-top' : ''}>
                    <td><NumberBall n={n.number} size="sm" />{topNumber?.number === n.number && <span className="tag tag-locked">Highest</span>}</td>
                    <td className="num">{fmtPoints(n.points)}</td>
                    <td className="num">{pct(n.share)}</td>
                    <td className="num">{n.bets}</td>
                    <td className="num">{n.players}</td>
                    <td className="num">{fmtPoints(n.payoutIfWins)}</td>
                    <td className={`num ${n.houseNetIfWins < 0 ? 'neg' : 'pos'}`}>{fmtSigned(n.houseNetIfWins)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr><td>Total</td><td className="num">{fmtPoints(totals.points)}</td><td className="num">100%</td><td className="num">{totals.bets}</td><td className="num">{totals.players}</td><td /><td /></tr>
              </tfoot>
            </table>
          </div>
      </section>

      <section className="card table-card">
          <header className="card-head"><h2>Latest bets</h2><span className="muted small">this round</span></header>
          {recentBets.length === 0 ? <p className="empty">No bets yet this round.</p> : (
            <ul className="feed">
              {recentBets.map((b) => (
                <li key={b.id}>
                  <span className="mono muted small">{fmtTime(b.placedAt)}</span>
                  <Link href={`/admin/players/${b.user.id}`} className="feed-user">
                    {b.user.displayName}{b.user.isBot && <span className="tag tag-bot"><Bot size={11} /> sim</span>}
                  </Link>
                  <NumberBall n={b.number} size="xs" />
                  <strong className="num">{fmtPoints(b.amount)}</strong>
                </li>
              ))}
            </ul>
          )}
      </section>

      {previousRound && (
        <section className="card admin-card prev-summary">
          <span className="label">Previous round</span>
          <Link href={`/admin/rounds/${previousRound.id}`} className="mono">{fmtRound(previousRound.id)}</Link>
          <span>Winning number <NumberBall n={previousRound.winningNumber} size="xs" /></span>
          <span>{plural(previousRound.totals?.players ?? 0, 'player')}</span>
          <span>{fmtPoints(previousRound.totals?.wagered ?? 0)} pts wagered</span>
          <span>{fmtPoints(previousRound.totals?.payout ?? 0)} pts paid</span>
          <span className={previousRound.houseNet >= 0 ? 'pos' : 'neg'}>House net {fmtSigned(previousRound.houseNet)}</span>
          <span className="muted small">(all players)</span>
        </section>
      )}
    </div>
  );
}
