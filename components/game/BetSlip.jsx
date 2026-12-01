'use client';

import { Lock, Minus, Plus, Sparkles, Trash2, X } from 'lucide-react';
import NumberBall from './NumberBall';
import { fmtPoints } from '@/lib/format';

export function validateAmount(raw, { minBet, maxBet }) {
  if (raw === '' || raw === undefined) return 'Enter points';
  if (!/^\d+$/.test(String(raw))) return 'Whole points only';
  const v = Number(raw);
  if (v < minBet) return `Min ${fmtPoints(minBet)}`;
  if (v > maxBet) return `Max ${fmtPoints(maxBet)}`;
  return null;
}

export default function BetSlip({
  config, entries, active, applyAll, closed, balance, total, invalidCount, submitting,
  onAmount, onStep, onRemove, onActivate, onQuick, onApplyAll, onClear, onSubmit,
}) {
  const remaining = balance - total;
  const insufficient = total > balance;
  const canSubmit = !closed && entries.length > 0 && invalidCount === 0 && !insufficient && !submitting;

  let hint = null;
  if (closed) hint = 'Betting Closed – Please wait for the next round.';
  else if (!entries.length) hint = 'Select one or more numbers to build your bet.';
  else if (invalidCount) hint = `Fix ${invalidCount} amount${invalidCount > 1 ? 's' : ''} to continue.`;
  else if (insufficient) hint = 'Not enough points for this bet.';

  return (
    <section className={`card slip ${closed ? 'is-closed' : ''}`} aria-labelledby="slip-title">
      <header className="card-head">
        <h2 id="slip-title">Bet Slip</h2>
        {entries.length > 0 && !closed && (
          <button type="button" className="text-btn" onClick={onClear}>
            <Trash2 size={14} /> Clear
          </button>
        )}
      </header>

      <div className="quick-row">
        <div className="quick-amounts" role="group" aria-label="Quick amounts">
          {config.quickAmounts.map((a) => (
            <button key={a} type="button" className="chip" disabled={closed || !entries.length} onClick={() => onQuick(a)}>
              {fmtPoints(a)}
            </button>
          ))}
        </div>
        <div className="segmented" role="radiogroup" aria-label="Quick amount applies to">
          <button type="button" role="radio" aria-checked={applyAll} className={applyAll ? 'on' : ''} onClick={() => onApplyAll(true)}>
            All selected
          </button>
          <button type="button" role="radio" aria-checked={!applyAll} className={!applyAll ? 'on' : ''} onClick={() => onApplyAll(false)}
            disabled={active === null}>
            {active === null ? 'Active number' : `Number ${active}`}
          </button>
        </div>
      </div>

      {entries.length === 0 ? (
        <div className="slip-empty">
          <Sparkles size={18} aria-hidden />
          <span>{closed ? 'Betting is closed for this round.' : 'Pick numbers above – each gets its own points amount.'}</span>
        </div>
      ) : (
        <ul className="slip-lines">
          {entries.map(({ number, raw, error }) => (
            <li key={number} className={`slip-line ${active === number ? 'is-active' : ''} ${error ? 'has-error' : ''}`}
              onMouseDown={() => onActivate(number)}>
              <NumberBall n={number} size="md" />
              <div className="slip-input">
                <button type="button" className="step-btn" aria-label={`Decrease points on ${number}`}
                  disabled={closed} onClick={() => onStep(number, -1)}><Minus size={14} /></button>
                <input
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={raw}
                  disabled={closed}
                  aria-label={`Points on number ${number}`}
                  aria-invalid={Boolean(error)}
                  onFocus={() => onActivate(number)}
                  onChange={(e) => onAmount(number, e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
                />
                <button type="button" className="step-btn" aria-label={`Increase points on ${number}`}
                  disabled={closed} onClick={() => onStep(number, 1)}><Plus size={14} /></button>
              </div>
              <span className={`slip-msg ${error ? 'is-error' : ''}`}>{error ?? 'pts'}</span>
              <button type="button" className="icon-btn" aria-label={`Remove number ${number}`} disabled={closed}
                onClick={() => onRemove(number)}><X size={15} /></button>
            </li>
          ))}
        </ul>
      )}

      <div className="slip-summary">
        <div>
          <span className="label">Total points</span>
          <strong className="gold">{fmtPoints(total)}</strong>
        </div>
        <div>
          <span className="label">Available</span>
          <strong>{fmtPoints(balance)}</strong>
        </div>
        <div>
          <span className="label">After bet</span>
          <strong className={insufficient ? 'neg' : ''}>{fmtPoints(remaining)}</strong>
        </div>
      </div>

      {hint && <p className={`slip-hint ${closed ? 'is-closed' : ''}`}>{closed && <Lock size={14} />} {hint}</p>}

      <button type="button" className="btn btn-gold btn-xl" disabled={!canSubmit} onClick={onSubmit}>
        {closed ? <><Lock size={18} /> Betting Closed</> : submitting ? 'Placing bet…' : <>Place Bet · {fmtPoints(total)} pts</>}
      </button>
    </section>
  );
}
