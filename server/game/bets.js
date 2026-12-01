// Bet placement. The whole submission is one database transaction:
//   lock round (shared) -> verify OPEN and before betting_closes_at (DB clock)
//   -> lock user row -> idempotency re-check -> validate numbers & balance
//   -> insert ticket + bet lines -> single ledger debit -> audit -> commit.
// Lock order is always round -> user (settlement uses the same order), which
// rules out deadlocks. Duplicate requests (same idempotency key) return the
// original ticket and never debit twice.
import { createHash } from 'node:crypto';
import { withTransaction } from '../db/pool.js';
import { AppError, fromDbError } from '../lib/errors.js';
import { transactionId } from '../lib/ids.js';
import { postLedgerEntry } from '../services/ledger.js';
import { audit, auditAsync } from '../services/audit.js';

const IDEMPOTENCY_RE = /^[A-Za-z0-9_-]{8,100}$/;

export function validateBetRequest(body, game) {
  if (!body || typeof body !== 'object') throw new AppError('INVALID_REQUEST', 'Invalid request body.', 400);
  const roundId = Number(body.roundId);
  if (!Number.isSafeInteger(roundId) || roundId <= 0) {
    throw new AppError('INVALID_ROUND', 'A valid round id is required.', 400);
  }
  if (typeof body.idempotencyKey !== 'string' || !IDEMPOTENCY_RE.test(body.idempotencyKey)) {
    throw new AppError('INVALID_IDEMPOTENCY_KEY', 'A valid idempotency key is required.', 400);
  }
  if (!Array.isArray(body.bets) || body.bets.length === 0) {
    throw new AppError('NO_NUMBERS', 'Select at least one number.', 400);
  }
  if (body.bets.length > game.numbers.length) {
    throw new AppError('TOO_MANY_NUMBERS', 'Too many numbers in one submission.', 400);
  }
  const seen = new Set();
  const bets = body.bets.map((b) => {
    const number = Number(b?.number);
    const amount = Number(b?.amount);
    if (!Number.isInteger(number) || !game.numbers.includes(number)) {
      throw new AppError('INVALID_NUMBER', 'Numbers must be between 0 and 9.', 400);
    }
    if (seen.has(number)) throw new AppError('DUPLICATE_NUMBER', `Number ${number} appears more than once.`, 400);
    seen.add(number);
    if (!Number.isInteger(amount)) {
      throw new AppError('INVALID_AMOUNT', `Points for number ${number} must be a whole number.`, 400);
    }
    if (amount < game.minBet) {
      throw new AppError('BET_TOO_SMALL', `Minimum bet is ${game.minBet} points per number (number ${number}).`, 400);
    }
    if (amount > game.maxBet) {
      throw new AppError('BET_TOO_LARGE', `Maximum bet is ${game.maxBet.toLocaleString('en-US')} points per number (number ${number}).`, 400);
    }
    return { number, amount };
  }).sort((a, b) => a.number - b.number);
  const total = bets.reduce((s, b) => s + b.amount, 0);
  const requestHash = createHash('sha256')
    .update(JSON.stringify({ roundId, bets }))
    .digest('hex');
  return { roundId, idempotencyKey: body.idempotencyKey, bets, total, requestHash };
}

function ticketView(ticket, lines) {
  return {
    id: ticket.id,
    transactionId: ticket.transaction_id,
    roundId: ticket.round_id,
    totalAmount: ticket.total_amount,
    status: ticket.status,
    payout: ticket.payout,
    createdAt: ticket.created_at.getTime(),
    bets: lines.map(betLineView),
  };
}

export function betLineView(b) {
  return {
    id: b.id,
    ticketId: b.ticket_id,
    roundId: b.round_id,
    number: b.number,
    amount: b.amount,
    status: b.status,
    payout: b.payout,
    placedAt: b.placed_at.getTime(),
    transactionId: b.transaction_id,
  };
}

async function loadTicket(db, userId, idempotencyKey) {
  const { rows: [ticket] } = await db.query(
    'SELECT * FROM bet_tickets WHERE user_id = $1 AND idempotency_key = $2',
    [userId, idempotencyKey],
  );
  if (!ticket) return null;
  const { rows: lines } = await db.query(
    `SELECT b.*, t.transaction_id FROM bets b JOIN bet_tickets t ON t.id = b.ticket_id
     WHERE b.ticket_id = $1 ORDER BY b.number`,
    [ticket.id],
  );
  return { ticket, lines };
}

async function replayResult(db, userId, found, requestHash) {
  if (found.ticket.request_hash !== requestHash) {
    throw new AppError('IDEMPOTENCY_CONFLICT', 'This submission id was already used for a different bet.', 409);
  }
  const { rows: [u] } = await db.query('SELECT balance FROM users WHERE id = $1', [userId]);
  return { ticket: ticketView(found.ticket, found.lines), balance: u.balance, replayed: true };
}

export async function placeBet({ pool, config, log }, { userId, ip = null, body }) {
  let req;
  try {
    req = validateBetRequest(body, config.game);
  } catch (err) {
    auditAsync(pool, { action: 'BET_REJECTED', userId, ip, details: { code: err.code, reason: err.message } }, log);
    throw err;
  }

  // Fast path for retried submissions: return the original result even if
  // betting has since closed.
  const existing = await loadTicket(pool, userId, req.idempotencyKey);
  if (existing) return replayResult(pool, userId, existing, req.requestHash);

  try {
    return await withTransaction(pool, async (client) => {
      const { rows: [round] } = await client.query(
        'SELECT id, status, betting_closes_at, clock_timestamp() AS db_now FROM rounds WHERE id = $1 FOR SHARE',
        [req.roundId],
      );
      if (!round) throw new AppError('ROUND_NOT_FOUND', 'That round does not exist.', 404);
      if (round.status !== 'OPEN' || round.db_now >= round.betting_closes_at) {
        throw new AppError('BETTING_CLOSED', 'Betting Closed – Please wait for the next round.', 409, {
          roundId: round.id, status: round.status,
        });
      }

      const { rows: [user] } = await client.query(
        'SELECT id, balance, is_admin, disabled_at FROM users WHERE id = $1 FOR UPDATE',
        [userId],
      );
      if (!user) throw new AppError('UNAUTHORIZED', 'Please sign in again.', 401);
      if (user.is_admin || user.disabled_at) throw new AppError('ACCOUNT_CANNOT_BET', 'This account cannot place bets.', 403);

      // A concurrent request with the same key may have committed while we
      // waited for the user lock.
      const dup = await loadTicket(client, userId, req.idempotencyKey);
      if (dup) return replayResult(client, userId, dup, req.requestHash);

      const numbers = req.bets.map((b) => b.number);
      const { rows: taken } = await client.query(
        'SELECT number FROM bets WHERE round_id = $1 AND user_id = $2 AND number = ANY($3::smallint[]) ORDER BY number',
        [req.roundId, userId, numbers],
      );
      if (taken.length) {
        const list = taken.map((t) => t.number).join(', ');
        throw new AppError('NUMBER_ALREADY_BET',
          `Your bet on ${taken.length > 1 ? 'numbers' : 'number'} ${list} is already locked for this round and cannot be changed.`,
          409, { numbers: taken.map((t) => t.number) });
      }
      if (user.balance < req.total) {
        throw new AppError('INSUFFICIENT_POINTS',
          `Not enough points: this bet needs ${req.total.toLocaleString('en-US')} but you have ${user.balance.toLocaleString('en-US')}.`,
          422, { required: req.total, available: user.balance });
      }

      const txn = transactionId('TXN');
      const { rows: [ticket] } = await client.query(
        `INSERT INTO bet_tickets (transaction_id, user_id, round_id, idempotency_key, request_hash, total_amount)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [txn, userId, req.roundId, req.idempotencyKey, req.requestHash, req.total],
      );
      const { rows: lines } = await client.query(
        `INSERT INTO bets (ticket_id, user_id, round_id, number, amount)
         SELECT $1, $2, $3, x.number, x.amount
         FROM unnest($4::smallint[], $5::bigint[]) AS x(number, amount)
         RETURNING *, $6::text AS transaction_id`,
        [ticket.id, userId, req.roundId, numbers, req.bets.map((b) => b.amount), txn],
      );
      lines.sort((a, b) => a.number - b.number);
      const entry = await postLedgerEntry(client, {
        userId, type: 'BET_DEBIT', amount: -req.total, roundId: req.roundId, ticketId: ticket.id, txnId: txn,
        memo: `Round #${req.roundId}: ${req.bets.map((b) => `${b.number}×${b.amount}`).join(', ')}`,
      });
      await audit(client, {
        action: 'BET_PLACED', userId, roundId: req.roundId, ip,
        details: { transactionId: txn, bets: req.bets, total: req.total, balanceAfter: entry.balance_after },
      });
      return { ticket: ticketView(ticket, lines), balance: entry.balance_after, replayed: false };
    });
  } catch (err) {
    // Lost a race against an identical concurrent submission.
    if (err.code === '23505' && err.constraint === 'bet_tickets_user_id_idempotency_key_key') {
      const found = await loadTicket(pool, userId, req.idempotencyKey);
      if (found) return replayResult(pool, userId, found, req.requestHash);
    }
    const mapped = err instanceof AppError ? err : fromDbError(err);
    if (mapped) {
      auditAsync(pool, {
        action: 'BET_REJECTED', userId, roundId: req.roundId, ip,
        details: { code: mapped.code, reason: mapped.message, bets: req.bets, total: req.total },
      }, log);
      throw mapped;
    }
    throw err;
  }
}

export async function listRoundBetsForUser(db, userId, roundId) {
  const { rows } = await db.query(
    `SELECT b.*, t.transaction_id FROM bets b JOIN bet_tickets t ON t.id = b.ticket_id
     WHERE b.user_id = $1 AND b.round_id = $2 ORDER BY b.placed_at, b.number`,
    [userId, roundId],
  );
  return rows.map(betLineView);
}

export async function listUserBets(db, userId, { limit = 50, before = null, status = null } = {}) {
  const { rows } = await db.query(
    `SELECT b.*, t.transaction_id, r.winning_number, r.status AS round_status
     FROM bets b
     JOIN bet_tickets t ON t.id = b.ticket_id
     JOIN rounds r ON r.id = b.round_id
     WHERE b.user_id = $1 AND ($2::bigint IS NULL OR b.id < $2) AND ($3::text IS NULL OR b.status = $3)
     ORDER BY b.id DESC LIMIT $4`,
    [userId, before, status, limit],
  );
  return rows.map((r) => ({
    ...betLineView(r),
    settledAt: r.settled_at ? r.settled_at.getTime() : null,
    winningNumber: r.winning_number,
    roundStatus: r.round_status,
  }));
}
