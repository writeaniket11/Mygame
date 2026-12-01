// Full game state for one player, read from the database. Sent as the
// WebSocket "hello" message and returned by GET /api/game/state (polling).
import { getActiveRound, getRoundPool, listRoundsWithUser, listSettledRounds, roundView } from './rounds.js';
import { listRoundBetsForUser } from './bets.js';
import { getUser, userView } from '../services/users.js';
import { dbNow } from './advance.js';

export function publicGameConfig(game) {
  return {
    roundDurationMs: game.roundDurationMs,
    lockWindowMs: game.lockWindowMs,
    spinDurationMs: game.spinDurationMs,
    resultDisplayMs: game.resultDisplayMs,
    minBet: game.minBet,
    maxBet: game.maxBet,
    payoutMultiplier: game.payoutMultiplier,
    quickAmounts: game.quickAmounts,
    numbers: game.numbers,
  };
}

export async function buildSnapshot(pool, config, userId) {
  const [active, recentRows, user, history] = await Promise.all([
    getActiveRound(pool),
    listSettledRounds(pool, { limit: 20 }),
    getUser(pool, userId),
    listRoundsWithUser(pool, userId, { limit: 8 }),
  ]);
  const roundRow = active ?? recentRows[0] ?? null;
  const [roundBets, poolStats, serverNow] = await Promise.all([
    roundRow ? listRoundBetsForUser(pool, userId, roundRow.id) : [],
    roundRow ? getRoundPool(pool, roundRow.id) : null,
    dbNow(pool),
  ]);
  return {
    type: 'hello',
    serverNow,
    config: publicGameConfig(config.game),
    round: roundView(roundRow),
    recent: recentRows.map(roundView),
    history,
    me: { ...userView(user), roundBets },
    pool: poolStats,
  };
}
