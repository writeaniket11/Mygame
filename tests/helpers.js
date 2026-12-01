import { loadConfig } from '../server/config.js';
import { createPool } from '../server/db/pool.js';
import { migrate } from '../server/db/migrate.js';
import { createUser } from '../server/services/users.js';

process.env.LOG_LEVEL ??= 'warn';

export const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://luckyspin:luckyspin@localhost:5432/luckyspin_test';

export function testConfig(game = {}) {
  return loadConfig({
    databaseUrl: TEST_DB,
    simBots: 0,
    port: 0,
    game: {
      roundDurationMs: 60_000, lockWindowMs: 10_000, spinDurationMs: 8_000, resultDisplayMs: 5_000,
      minBet: 10, maxBet: 1000, payoutMultiplier: 9,
      quickAmounts: [10, 50, 100, 200, 500, 1000], numbers: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      ...game,
    },
  });
}

export async function freshDb() {
  const pool = createPool(TEST_DB, { max: 30 });
  await migrate(pool, { reset: true, log: {} });
  return pool;
}

export async function makeUser(pool, username, points = 10_000) {
  return createUser(pool, { username, displayName: username, password: 'password123', startingPoints: points });
}

// Insert an OPEN round with explicit offsets (ms relative to the DB clock now).
export async function insertRound(pool, { startOffset = -1000, closeOffset = 50_000, endOffset = 60_000, multiplier = 9 } = {}) {
  const { rows } = await pool.query(
    `INSERT INTO rounds (starts_at, betting_closes_at, ends_at, payout_multiplier)
     SELECT t + $1 * interval '1 ms', t + $2 * interval '1 ms', t + $3 * interval '1 ms', $4
     FROM (SELECT clock_timestamp() AS t) c RETURNING *`,
    [startOffset, closeOffset, endOffset, multiplier],
  );
  return rows[0];
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function balanceOf(pool, userId) {
  const { rows } = await pool.query('SELECT balance FROM users WHERE id = $1', [userId]);
  return rows[0].balance;
}

export async function expectCode(promise, code) {
  try {
    await promise;
  } catch (err) {
    if (err.code === code) return err;
    throw new Error(`expected error ${code}, got ${err.code}: ${err.message}`);
  }
  throw new Error(`expected error ${code}, but the call succeeded`);
}
