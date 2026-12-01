// One step of the round state machine, shared by the long-running scheduler
// (timer driven) and the serverless deployment (driven by incoming requests).
//
// Every transition is a conditional, time-gated UPDATE (also enforced by the
// rounds_guard trigger), so any number of concurrent callers can run this
// safely: a transition is applied exactly once and never early, and only
// one winning-number draw can ever be stored.
import { randomInt } from 'node:crypto';
import {
  createRound, declareResult, getActiveRound, getLastSettledRound, lockRound, settleRound, startSpin,
} from './rounds.js';
import { purgeExpiredSessions } from '../services/sessions.js';
import { purgeRateLimits } from '../http/rateLimit.js';

export const secureRng = (n) => randomInt(0, n);

export async function dbNow(pool) {
  const { rows } = await pool.query(`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS now`);
  return rows[0].now;
}

// Returns { event?: { type, row, results? }, waitMs, round } where waitMs is
// the time until the next transition could be due.
export async function advanceOnce(pool, game, { rng = secureRng, now } = {}) {
  const t = now ?? (await dbNow(pool));
  const round = await getActiveRound(pool);

  if (!round) {
    const last = await getLastSettledRound(pool);
    if (last?.settled_at) {
      const wait = last.settled_at.getTime() + game.resultDisplayMs - t;
      if (wait > 5) return { waitMs: wait, round: last };
    }
    const created = await createRound(pool, game);
    if (!created) return { waitMs: 50, round: null }; // a concurrent caller created it
    // cheap housekeeping once per round
    purgeExpiredSessions(pool).catch(() => {});
    purgeRateLimits(pool).catch(() => {});
    return { event: { type: 'OPEN', row: created }, waitMs: created.betting_closes_at.getTime() - t, round: created };
  }

  switch (round.status) {
    case 'OPEN': {
      const wait = round.betting_closes_at.getTime() - t;
      if (wait > 0) return { waitMs: wait + 2, round };
      const locked = await lockRound(pool, round.id);
      if (!locked) return { waitMs: 20, round };
      return { event: { type: 'LOCKED', row: locked }, waitMs: locked.ends_at.getTime() - t, round: locked };
    }
    case 'LOCKED': {
      const wait = round.ends_at.getTime() - t;
      if (wait > 0) return { waitMs: wait + 2, round };
      const spinning = await startSpin(pool, round.id, rng(10), game.spinDurationMs);
      if (!spinning) return { waitMs: 20, round };
      return { event: { type: 'SPINNING', row: spinning }, waitMs: spinning.spin_ends_at.getTime() - t, round: spinning };
    }
    case 'SPINNING': {
      const wait = round.spin_ends_at.getTime() - t;
      if (wait > 0) return { waitMs: wait + 2, round };
      const declared = await declareResult(pool, round.id);
      if (!declared) return { waitMs: 20, round };
      return { event: { type: 'RESULT_DECLARED', row: declared }, waitMs: 0, round: declared };
    }
    case 'RESULT_DECLARED': {
      const { round: settled, results, alreadySettled } = await settleRound(pool, round.id);
      if (alreadySettled) return { waitMs: 0, round: settled };
      return { event: { type: 'SETTLED', row: settled, results }, waitMs: game.resultDisplayMs, round: settled };
    }
    default:
      return { waitMs: 1_000, round };
  }
}

// Applies every transition that is currently due (serverless mode).
export async function advanceDue(pool, game, opts = {}) {
  let result = { waitMs: 0, round: null };
  for (let i = 0; i < 8; i++) {
    result = await advanceOnce(pool, game, opts);
    if (!result.event || result.waitMs > 5) break;
  }
  return result;
}
