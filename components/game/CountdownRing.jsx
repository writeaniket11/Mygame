'use client';

import { useGame, useServerNow } from './GameProvider';
import { derivePhase } from '@/lib/phase';
import { fmtCountdown } from '@/lib/format';

const R = 54;
const C = 2 * Math.PI * R;

export default function CountdownRing() {
  const { round, config } = useGame();
  const now = useServerNow(100);
  const phase = derivePhase(round, now);
  const duration = config?.roundDurationMs ?? 60_000;
  const lockMs = config?.lockWindowMs ?? 10_000;
  const remaining = round ? Math.max(0, round.endsAt - now) : duration;
  const counting = phase === 'OPEN' || phase === 'LOCKED';
  const progress = counting ? remaining / duration : phase === 'SPINNING' ? 0 : 1;
  const lockMark = lockMs / duration; // position of the betting-close tick on the ring

  let big = fmtCountdown(remaining);
  let small = phase === 'OPEN' ? `closes in ${fmtCountdown(Math.max(0, round.bettingClosesAt - now))}` : 'bets locked';
  if (phase === 'SPINNING') { big = 'SPIN'; small = 'wheel in motion'; }
  if (phase === 'RESULT') { big = 'DONE'; small = 'next round soon'; }
  if (phase === 'WAITING') { big = '--:--'; small = 'syncing'; }

  const [mx, my] = [60 + R * Math.sin(2 * Math.PI * lockMark), 60 - R * Math.cos(2 * Math.PI * lockMark)];

  return (
    <div className={`countdown countdown-${phase.toLowerCase()}`} aria-label={`Round countdown ${big}`}>
      <svg viewBox="0 0 120 120">
        <circle cx="60" cy="60" r={R} className="countdown-track" />
        <circle
          cx="60" cy="60" r={R}
          className="countdown-bar"
          strokeDasharray={C}
          strokeDashoffset={C * (1 - progress)}
          transform="rotate(-90 60 60)"
        />
        <circle cx={mx} cy={my} r="3.2" className="countdown-lockmark" />
      </svg>
      <div className="countdown-text">
        <span className="countdown-big">{big}</span>
        <span className="countdown-small">{small}</span>
      </div>
    </div>
  );
}
