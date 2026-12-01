'use client';

import Link from 'next/link';
import { Lock } from 'lucide-react';
import { useGame, usePhase, useServerNow } from '@/components/game/GameProvider';
import NumberBall from '@/components/game/NumberBall';
import StatusPill from '@/components/game/StatusPill';
import { fmtCountdown, fmtPoints, fmtRound, fmtSigned } from '@/lib/format';

const STEPS = [
  { key: 'OPEN', label: 'Open' },
  { key: 'LOCKED', label: 'Locked' },
  { key: 'SPINNING', label: 'Spin' },
  { key: 'RESULT', label: 'Result' },
];

function StatusCard() {
  const { round } = useGame();
  const phase = usePhase();
  const now = useServerNow(250);
  const idx = STEPS.findIndex((s) => s.key === phase);
  let line = '';
  if (round && phase === 'OPEN') line = `Closes in ${fmtCountdown(round.bettingClosesAt - now)}`;
  else if (round && phase === 'LOCKED') line = `Spin in ${fmtCountdown(round.endsAt - now)}`;
  else if (phase === 'SPINNING') line = 'Wheel spinning…';
  else if (phase === 'RESULT') line = 'Next round opening shortly';
  return (
    <section className="card side-card">
      <header className="side-head"><h3>Betting Status</h3><span className="muted">{round ? fmtRound(round.id) : ''}</span></header>
      <div className="status-row"><StatusPill compact /><span className="muted mono">{line}</span></div>
      <ol className="phase-steps">
        {STEPS.map((s, i) => (
          <li key={s.key} className={i < idx ? 'done' : i === idx ? 'current' : ''}>{s.label}</li>
        ))}
      </ol>
    </section>
  );
}

function MyRoundBets() {
  const { roundBets, round } = useGame();
  const phase = usePhase();
  const total = roundBets.reduce((s, b) => s + b.amount, 0);
  // The winning number reaches the client when the spin starts (to animate
  // the landing) – only reveal outcomes once the result is declared.
  const win = phase === 'RESULT' ? round?.winningNumber : null;
  return (
    <section className="card side-card">
      <header className="side-head"><h3>My Bets · This Round</h3><span className="muted">{fmtPoints(total)} pts</span></header>
      {roundBets.length === 0 ? (
        <p className="muted small">No bets placed this round.</p>
      ) : (
        <ul className="mini-bets">
          {roundBets.map((b) => (
            <li key={b.id} className={win !== null && win !== undefined ? (b.number === win ? 'won' : 'lost') : ''}>
              <NumberBall n={b.number} size="sm" />
              <strong>{fmtPoints(b.amount)}</strong>
              <span className="mini-status"><Lock size={11} /> {win !== null && win !== undefined ? (b.number === win ? 'Winner' : 'Lost') : 'Locked'}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RecentNumbers() {
  const { recent } = useGame();
  return (
    <section className="card side-card">
      <header className="side-head"><h3>Recent Winning Numbers</h3><Link href="/history" className="text-link">All</Link></header>
      {recent.length === 0 ? <p className="muted small">Results appear after the first spin.</p> : (
        <div className="recent-balls">
          {recent.slice(0, 15).map((r, i) => (
            <NumberBall key={r.id} n={r.winningNumber} size="sm" className={i === 0 ? 'is-latest' : ''} title={`Round ${fmtRound(r.id)}: ${r.winningNumber}`} />
          ))}
        </div>
      )}
    </section>
  );
}

function PreviousRounds() {
  const { history } = useGame();
  return (
    <section className="card side-card">
      <header className="side-head"><h3>Previous Rounds</h3><Link href="/bets" className="text-link">My bets</Link></header>
      {history.length === 0 ? <p className="muted small">No completed rounds yet.</p> : (
        <ul className="prev-list">
          {history.slice(0, 6).map((h) => (
            <li key={h.id}>
              <span className="mono muted">{fmtRound(h.id)}</span>
              <NumberBall n={h.winningNumber} size="xs" />
              {h.mine ? (
                <strong className={h.mine.net > 0 ? 'pos' : 'neg'}>{fmtSigned(h.mine.net)}</strong>
              ) : <span className="muted small">no bet</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RulesCard() {
  const { config } = useGame();
  if (!config) return null;
  return (
    <section className="card side-card rules-card">
      <header className="side-head"><h3>Game Rules</h3><Link href="/rules" className="text-link">Full rules</Link></header>
      <ul>
        <li>Pick any numbers 0–9, {config.minBet}–{fmtPoints(config.maxBet)} pts each.</li>
        <li>Betting closes when <strong>{config.lockWindowMs / 1000}s</strong> remain.</li>
        <li>Submitted bets are final – no edits or cancellations.</li>
        <li>Winning number pays <strong>{config.payoutMultiplier}×</strong> the points on it.</li>
      </ul>
    </section>
  );
}

export default function RightPanel() {
  return (
    <aside className="rightbar" aria-label="Round information">
      <StatusCard />
      <MyRoundBets />
      <RecentNumbers />
      <PreviousRounds />
      <RulesCard />
    </aside>
  );
}
