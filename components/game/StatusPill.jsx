'use client';

import { Lock, Radio, RotateCw, Trophy } from 'lucide-react';
import { usePhase } from './GameProvider';
import { PHASE_LABEL } from '@/lib/phase';

const ICONS = { OPEN: Radio, LOCKED: Lock, SPINNING: RotateCw, RESULT: Trophy, WAITING: Radio };

export default function StatusPill({ compact = false }) {
  const phase = usePhase();
  const Icon = ICONS[phase];
  return (
    <span className={`status-pill status-${phase.toLowerCase()} ${compact ? 'is-compact' : ''}`} role="status" aria-live="polite">
      <span className="status-dot" />
      <Icon size={14} strokeWidth={2.5} aria-hidden />
      {PHASE_LABEL[phase]}
    </span>
  );
}
