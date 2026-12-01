'use client';

// Points per number as one-hue vertical bars. Number identity comes from the
// coloured number labels; the highest bar is emphasised and directly
// labelled, the declared winner is marked with an icon + label, and every
// bar has a hover/focus tooltip. The per-number table beside it is the
// accessible table view.
import { Trophy } from 'lucide-react';
import NumberBall from '@/components/game/NumberBall';
import { fmtPoints } from '@/lib/format';

export default function NumberBars({ numbers, highlight = null, winning = null, tip, unit = 'pts', height = 220 }) {
  const max = Math.max(1, ...numbers.map((n) => n.points));
  const summary = numbers.map((n) => `${n.number}: ${fmtPoints(n.points)} ${unit}`).join(', ');
  return (
    <div className="bars" style={{ '--bars-h': `${height}px` }} role="img" aria-label={`Points by number – ${summary}`}>
      {numbers.map((n) => {
        const h = n.points > 0 ? Math.max(2, (n.points / max) * 100) : 0;
        const isTop = highlight === n.number && n.points > 0;
        const isWin = winning === n.number;
        return (
          <div key={n.number} className={`bar-col ${isTop ? 'is-top' : ''} ${isWin ? 'is-win' : ''}`} tabIndex={0}>
            <div className="bar-track">
              {(isTop || isWin) && (
                <span className="bar-value" style={{ bottom: `calc(${h}% + 6px)` }}>
                  {fmtPoints(n.points)}
                </span>
              )}
              <span className="bar-fill" style={{ height: `${h}%` }} />
            </div>
            <NumberBall n={n.number} size="sm" />
            <span className="bar-tag">{isWin ? <><Trophy size={11} /> Winner</> : isTop ? 'Highest' : ' '}</span>
            <div className="bar-tip" role="tooltip">
              <strong>Number {n.number}</strong>
              {(tip ? tip(n) : [`${fmtPoints(n.points)} ${unit}`]).map((line) => <span key={line}>{line}</span>)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
