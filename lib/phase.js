// UI phase derived from the authoritative round plus the synced server clock.
// The client only uses this for display; the server enforces every rule.
export function derivePhase(round, now) {
  if (!round) return 'WAITING';
  switch (round.status) {
    case 'OPEN':
      return now < round.bettingClosesAt ? 'OPEN' : 'LOCKED';
    case 'LOCKED':
      return 'LOCKED';
    case 'SPINNING':
      return now < round.spinEndsAt ? 'SPINNING' : 'RESULT';
    case 'RESULT_DECLARED':
    case 'SETTLED':
      return 'RESULT';
    default:
      return 'WAITING';
  }
}

export const PHASE_LABEL = {
  WAITING: 'Connecting…',
  OPEN: 'Betting Open',
  LOCKED: 'Betting Closed',
  SPINNING: 'Spinning',
  RESULT: 'Result Declared',
};
