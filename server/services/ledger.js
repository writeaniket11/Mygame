import { transactionId } from '../lib/ids.js';

// Insert a ledger entry. The database trigger applies it to users.balance
// atomically and fills balance_after; an overdraft violates the balance
// CHECK and aborts the surrounding transaction.
export async function postLedgerEntry(client, {
  userId, type, amount, roundId = null, ticketId = null, betId = null, memo = null, txnId, actorId = null, idempotencyKey = null,
}) {
  const prefix = { GRANT: 'GRT', BET_DEBIT: 'BET', WIN_CREDIT: 'WIN', REFILL: 'RFL', ADMIN_ADJUST: 'ADJ' }[type];
  const { rows } = await client.query(
    `INSERT INTO ledger_entries (transaction_id, user_id, type, amount, balance_after, round_id, ticket_id, bet_id, memo, actor_id, idempotency_key)
     VALUES ($1, $2, $3, $4, 0, $5, $6, $7, $8, $9, $10)
     RETURNING id, transaction_id, user_id, type, amount, balance_after, round_id, ticket_id, bet_id, memo, actor_id, created_at`,
    [txnId ?? transactionId(prefix), userId, type, amount, roundId, ticketId, betId, memo, actorId, idempotencyKey],
  );
  return rows[0];
}

export function ledgerView(row) {
  return {
    id: row.id,
    transactionId: row.transaction_id,
    type: row.type,
    amount: row.amount,
    balanceAfter: row.balance_after,
    roundId: row.round_id,
    memo: row.memo,
    createdAt: row.created_at.getTime(),
  };
}

export async function listLedger(pool, userId, { limit = 50, before = null } = {}) {
  const { rows } = await pool.query(
    `SELECT * FROM ledger_entries WHERE user_id = $1 AND ($2::bigint IS NULL OR id < $2)
     ORDER BY id DESC LIMIT $3`,
    [userId, before, limit],
  );
  return rows.map(ledgerView);
}

// Verifies ledger invariants for every user: cached balance equals the sum
// of ledger amounts, and the newest balance_after equals the balance.
export async function verifyLedger(pool) {
  const { rows } = await pool.query(`
    SELECT u.id, u.username, u.balance,
           coalesce(sum(l.amount), 0)::bigint AS ledger_sum,
           (SELECT balance_after FROM ledger_entries x WHERE x.user_id = u.id ORDER BY id DESC LIMIT 1) AS last_after
    FROM users u LEFT JOIN ledger_entries l ON l.user_id = u.id
    GROUP BY u.id ORDER BY u.id`);
  const problems = rows.filter((r) => r.balance !== r.ledger_sum || (r.last_after !== null && r.last_after !== r.balance));
  const { rows: tickets } = await pool.query(`
    SELECT t.id, t.transaction_id, t.total_amount, coalesce(sum(b.amount), 0)::bigint AS lines,
           (SELECT -amount FROM ledger_entries l WHERE l.ticket_id = t.id AND l.type = 'BET_DEBIT') AS debited
    FROM bet_tickets t LEFT JOIN bets b ON b.ticket_id = t.id
    GROUP BY t.id HAVING t.total_amount <> coalesce(sum(b.amount), 0)
        OR t.total_amount IS DISTINCT FROM (SELECT -amount FROM ledger_entries l WHERE l.ticket_id = t.id AND l.type = 'BET_DEBIT')`);
  const { rows: payouts } = await pool.query(`
    SELECT b.id, b.payout, l.amount FROM bets b
    LEFT JOIN ledger_entries l ON l.bet_id = b.id AND l.type = 'WIN_CREDIT'
    WHERE (b.status = 'WON' AND (l.amount IS NULL OR l.amount <> b.payout))
       OR (b.status <> 'WON' AND l.id IS NOT NULL)`);
  return { users: rows.length, problems, ticketProblems: tickets, payoutProblems: payouts,
           ok: problems.length === 0 && tickets.length === 0 && payouts.length === 0 };
}
