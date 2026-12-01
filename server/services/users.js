import { withTransaction } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { hashPassword } from '../lib/passwords.js';
import { postLedgerEntry } from './ledger.js';
import { audit } from './audit.js';

export function userView(row) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    balance: row.balance,
    isBot: row.is_bot,
    isAdmin: Boolean(row.is_admin),
    disabledAt: row.disabled_at ? row.disabled_at.getTime() : null,
    createdAt: row.created_at.getTime(),
    lastRefillAt: row.last_refill_at ? row.last_refill_at.getTime() : null,
  };
}

export function validateRegistration({ username, displayName, password }) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9_]{3,24}$/.test(username)) {
    throw new AppError('INVALID_USERNAME', 'Username must be 3–24 letters, numbers or underscores.', 400);
  }
  const name = typeof displayName === 'string' && displayName.trim() ? displayName.trim() : username;
  if (name.length > 40) throw new AppError('INVALID_DISPLAY_NAME', 'Display name is too long.', 400);
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    throw new AppError('INVALID_PASSWORD', 'Password must be at least 8 characters.', 400);
  }
  return { username, displayName: name, password };
}

export async function createUser(pool, { username, displayName, password, startingPoints, isBot = false, ip = null }) {
  const passwordHash = await hashPassword(password);
  try {
    return await withTransaction(pool, async (client) => {
      const { rows } = await client.query(
        `INSERT INTO users (username, display_name, password_hash, is_bot) VALUES ($1, $2, $3, $4) RETURNING *`,
        [username, displayName, passwordHash, isBot],
      );
      const user = rows[0];
      if (startingPoints > 0) {
        const entry = await postLedgerEntry(client, {
          userId: user.id, type: 'GRANT', amount: startingPoints, memo: 'Welcome points (simulation only)',
        });
        user.balance = entry.balance_after;
      }
      await audit(client, { action: 'USER_REGISTERED', userId: user.id, ip, details: { username, isBot, startingPoints } });
      return user;
    });
  } catch (err) {
    if (err.code === '23505' && err.constraint === 'users_username_lower_key') {
      throw new AppError('USERNAME_TAKEN', 'That username is already taken.', 409);
    }
    throw err;
  }
}

export async function getUser(pool, userId) {
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
  return rows[0] ?? null;
}

export async function getUserStats(pool, userId) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS bets,
            count(DISTINCT round_id)::int AS rounds,
            count(*) FILTER (WHERE status = 'WON')::int AS wins,
            count(*) FILTER (WHERE status = 'LOST')::int AS losses,
            coalesce(sum(amount), 0)::bigint AS wagered,
            coalesce(sum(payout), 0)::bigint AS returned,
            coalesce(max(payout), 0)::bigint AS biggest_win
     FROM bets WHERE user_id = $1`,
    [userId],
  );
  const r = rows[0];
  return {
    bets: r.bets, rounds: r.rounds, wins: r.wins, losses: r.losses,
    wagered: r.wagered, returned: r.returned, biggestWin: r.biggest_win,
    net: r.returned - r.wagered,
  };
}

// Free top-up of simulated points when a player can no longer place the
// minimum bet. Points have no cash value and cannot be redeemed.
export async function refillPoints(pool, userId, { amount, minBet, cooldownMs, ip = null }) {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const user = rows[0];
    if (!user) throw new AppError('NOT_FOUND', 'User not found.', 404);
    if (user.balance >= minBet) {
      throw new AppError('REFILL_NOT_NEEDED', `Refills are available when your balance is below ${minBet} points.`, 409);
    }
    const { rows: [{ now }] } = await client.query('SELECT clock_timestamp() AS now');
    if (user.last_refill_at && now - user.last_refill_at < cooldownMs) {
      const waitMin = Math.ceil((cooldownMs - (now - user.last_refill_at)) / 60_000);
      throw new AppError('REFILL_COOLDOWN', `Next refill available in about ${waitMin} minute(s).`, 429);
    }
    const entry = await postLedgerEntry(client, { userId, type: 'REFILL', amount, memo: 'Practice points refill' });
    await client.query('UPDATE users SET last_refill_at = clock_timestamp() WHERE id = $1', [userId]);
    await audit(client, { action: 'POINTS_REFILL', userId, ip, details: { amount, balanceAfter: entry.balance_after } });
    return entry;
  });
}
