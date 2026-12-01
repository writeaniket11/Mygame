// Admin account bootstrap and audited admin actions.
import { withTransaction } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { hashPassword, verifyPassword } from '../lib/passwords.js';
import { postLedgerEntry } from '../services/ledger.js';
import { audit } from '../services/audit.js';
import { destroyUserSessions } from '../services/sessions.js';

const MIN_ADMIN_PASSWORD = 12;

// Creates the admin account from ADMIN_USERNAME / ADMIN_PASSWORD, or rotates
// its password (signing out existing admin sessions) when the variable
// changes. Without ADMIN_PASSWORD no admin account exists.
export async function ensureAdminFromEnv(pool, config, log = console) {
  const username = (config.adminUsername || '').trim();
  // tolerate a stray space/newline pasted into the hosting dashboard
  const password = (config.adminPassword || '').trim();
  if (!password) {
    log.info?.('admin panel disabled: set ADMIN_PASSWORD to create the admin account');
    return null;
  }
  if (password.length < MIN_ADMIN_PASSWORD) {
    log.error?.(`ADMIN_PASSWORD must be at least ${MIN_ADMIN_PASSWORD} characters – admin account not created`);
    return null;
  }
  if (!/^[A-Za-z0-9_]{3,24}$/.test(username)) {
    log.error?.('ADMIN_USERNAME must be 3–24 letters, numbers or underscores – admin account not created');
    return null;
  }
  const { rows: [existing] } = await pool.query('SELECT * FROM users WHERE lower(username) = lower($1)', [username]);
  if (existing && !existing.is_admin) {
    log.error?.(`ADMIN_USERNAME "${username}" belongs to a player account – choose another name`);
    return null;
  }
  if (!existing) {
    const { rows: [admin] } = await pool.query(
      `INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ($1, 'Administrator', $2, true) RETURNING id`,
      [username, await hashPassword(password)],
    );
    await audit(pool, { action: 'ADMIN_CREATED', userId: admin.id, details: { username } });
    log.info?.(`admin account "${username}" created`);
    return admin.id;
  }
  if (!(await verifyPassword(password, existing.password_hash))) {
    await pool.query('UPDATE users SET password_hash = $2, disabled_at = NULL WHERE id = $1', [existing.id, await hashPassword(password)]);
    await destroyUserSessions(pool, existing.id);
    await audit(pool, { action: 'ADMIN_PASSWORD_ROTATED', userId: existing.id });
    log.info?.(`admin password for "${username}" updated from ADMIN_PASSWORD; existing admin sessions signed out`);
  }
  return existing.id;
}

// Credits or debits simulated points through the ledger with a reason.
export async function adjustPoints(pool, { adminId, userId, amount, reason, idempotencyKey, ip }) {
  if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > 1_000_000) {
    throw new AppError('INVALID_AMOUNT', 'Enter a whole number of points between −1,000,000 and 1,000,000 (not 0).', 400);
  }
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (why.length < 3 || why.length > 200) throw new AppError('REASON_REQUIRED', 'Give a reason (3–200 characters).', 400);
  if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(idempotencyKey)) {
    throw new AppError('INVALID_IDEMPOTENCY_KEY', 'Invalid request id.', 400);
  }
  try {
    return await withTransaction(pool, async (client) => {
      const { rows: [user] } = await client.query('SELECT id, username, is_admin FROM users WHERE id = $1 FOR UPDATE', [userId]);
      if (!user) throw new AppError('NOT_FOUND', 'Player not found.', 404);
      if (user.is_admin) throw new AppError('NOT_ALLOWED', 'Admin accounts do not hold points.', 400);
      const { rows: [dup] } = await client.query(
        'SELECT * FROM ledger_entries WHERE user_id = $1 AND idempotency_key = $2', [userId, idempotencyKey]);
      if (dup) return { entry: dup, replayed: true };
      const entry = await postLedgerEntry(client, {
        userId, type: 'ADMIN_ADJUST', amount, actorId: adminId, idempotencyKey, memo: `Admin adjustment: ${why}`,
      });
      await audit(client, {
        action: 'ADMIN_POINTS_ADJUSTED', userId: adminId, ip,
        details: { targetUserId: userId, targetUsername: user.username, amount, reason: why, transactionId: entry.transaction_id, balanceAfter: entry.balance_after },
      });
      return { entry, replayed: false };
    });
  } catch (err) {
    if (err.code === '23514' && err.constraint === 'users_balance_check') {
      throw new AppError('INSUFFICIENT_POINTS', 'You cannot remove more points than the player has.', 422);
    }
    throw err;
  }
}

export async function setUserSuspended(pool, { adminId, userId, suspended, reason, ip }) {
  const why = typeof reason === 'string' ? reason.trim().slice(0, 200) : '';
  if (suspended && why.length < 3) throw new AppError('REASON_REQUIRED', 'Give a reason for suspending (3–200 characters).', 400);
  const { rows: [user] } = await pool.query(
    `UPDATE users SET disabled_at = CASE WHEN $2 THEN coalesce(disabled_at, clock_timestamp()) END,
                      disabled_reason = CASE WHEN $2 THEN $3 END
     WHERE id = $1 AND NOT is_admin RETURNING *`,
    [userId, suspended, why || null],
  );
  if (!user) throw new AppError('NOT_FOUND', 'Player not found.', 404);
  if (suspended) await destroyUserSessions(pool, userId);
  await audit(pool, {
    action: suspended ? 'ADMIN_USER_SUSPENDED' : 'ADMIN_USER_REACTIVATED', userId: adminId, ip,
    details: { targetUserId: userId, targetUsername: user.username, reason: why || undefined },
  });
  return user;
}
