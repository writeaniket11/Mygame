'use client';

import { useEffect, useState } from 'react';
import { Lock, Radio, RotateCw, Trophy } from 'lucide-react';
import { PHASE_LABEL, derivePhase } from '@/lib/phase';

// "All players" vs "Real players only" (excludes simulated bots). The choice
// is remembered per browser.
export function usePlayersFilter() {
  const [value, setValue] = useState('all');
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem('ls-admin-players');
      if (saved === 'real' || saved === 'all') setValue(saved);
    } catch { /* storage unavailable */ }
  }, []);
  const set = (v) => {
    setValue(v);
    try { window.localStorage.setItem('ls-admin-players', v); } catch { /* ignore */ }
  };
  return [value, set];
}

export function PlayersFilter({ value, onChange }) {
  return (
    <div className="segmented" role="radiogroup" aria-label="Which players to include">
      <button type="button" role="radio" aria-checked={value === 'all'} className={value === 'all' ? 'on' : ''} onClick={() => onChange('all')}>
        All players
      </button>
      <button type="button" role="radio" aria-checked={value === 'real'} className={value === 'real' ? 'on' : ''} onClick={() => onChange('real')}>
        Real players only
      </button>
    </div>
  );
}

export function StatTile({ label, value, sub, tone, children }) {
  return (
    <div className="card stat admin-stat">
      <span className="label">{label}</span>
      <strong className={tone ?? ''}>{value}</strong>
      {sub && <span className="muted">{sub}</span>}
      {children}
    </div>
  );
}

const PHASE_ICONS = { OPEN: Radio, LOCKED: Lock, SPINNING: RotateCw, RESULT: Trophy, WAITING: Radio };

export function PhasePill({ round, now }) {
  const phase = derivePhase(round, now);
  const Icon = PHASE_ICONS[phase];
  return (
    <span className={`status-pill is-compact status-${phase.toLowerCase()}`}>
      <span className="status-dot" />
      <Icon size={13} strokeWidth={2.5} aria-hidden />
      {PHASE_LABEL[phase]}
    </span>
  );
}

export function newKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export const pct = (x) => `${(x * 100).toFixed(x > 0 && x < 0.1 ? 1 : 0)}%`;
