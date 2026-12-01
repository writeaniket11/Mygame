'use client';

import { Check, Lock } from 'lucide-react';
import { numberVars } from '@/lib/numbers';
import { fmtPoints } from '@/lib/format';

export default function NumberGrid({ numbers, selected, locked, disabled, onToggle }) {
  return (
    <div className="number-grid" role="group" aria-label="Choose numbers">
      {numbers.map((n) => {
        const lockedAmount = locked.get(n);
        const isLocked = lockedAmount !== undefined;
        const isSelected = selected.has(n);
        return (
          <button
            key={n}
            type="button"
            className={`num-tile ${isSelected ? 'is-selected' : ''} ${isLocked ? 'is-locked' : ''}`}
            style={numberVars(n)}
            aria-pressed={isSelected}
            aria-label={isLocked ? `Number ${n}, bet locked at ${lockedAmount} points` : `Number ${n}`}
            disabled={disabled || isLocked}
            onClick={() => onToggle(n)}
          >
            <span className="num-digit">{n}</span>
            {isSelected && <span className="num-badge"><Check size={12} strokeWidth={3.5} /></span>}
            {isLocked && (
              <span className="num-locked">
                <Lock size={11} strokeWidth={2.5} /> {fmtPoints(lockedAmount)}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
