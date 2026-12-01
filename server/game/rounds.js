// Round repository: creation, forward-only status transitions and settlement.
// Every transition is a conditional UPDATE (expected status + database-clock
// time check) and is additionally validated by the rounds_guard trigger, so a
// transition can never run twice or early, even with concurrent callers.
import { withTransaction } from '../db/pool.js';
import { postLedgerEntry } from '../services/ledger.js';
import { audit } from '../services/audit.js';

const ms = (d) => (d ? d.getTime() : null);

export function roundView(row) {
  if (!row) return null;
  return {
    id: row.id,
    publicId: row.public_id,
    status: row.status,
    startsAt: ms(row.starts_at),
    bettingClosesAt: ms(row.betting_closes_at),
    endsAt: ms(row.ends_at),
    spinStartedAt: ms(row.spin_started_at),
    spinEndsAt: ms(row.spin_ends_at),
    resultDeclaredAt: ms(row.result_declared_at),
    settledAt: ms(row.settled_at),
    // only ever non-null once the wheel is spinning (betting closed 10s earlier)
    winningNumber: row.winning_number,
    payoutMultiplier: row.payout_multiplier,
    totals: row.status === 'SETTLED'
      ? { players: row.total_players, bets: row.total_bets, wagered: row.total_wagered, payout: row.total_payout }
      : null,
  };
}

export async function getActiveRound(db) {
  const { rows } = await db.query(`SELECT * FROM rounds WHERE status <> 'SETTLED' ORDER BY id DESC LIMIT 1`);
  return rows[0] ?? null;
}

export async function getRound(db, id) {
  const { rows } = await db.query('SELECT * FROM rounds WHERE id = $1', [id]);
  return rows[0] ?? null;
}

export async function getLastSettledRound(db) {
  const { rows } = await db.query(`SELECT * FROM rounds WHERE status = 'SETTLED' ORDER BY id DESC LIMIT 1`);
  return rows[0] ?? null;
}

export async function listSettledRounds(db, { limit = 20, before = null } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM rounds WHERE status = 'SETTLED' AND ($1::bigint IS NULL OR id < $1)
     ORDER BY id DESC LIMIT $2`,
    [before, limit],
  );
  return rows;
}

// Timestamps come from the database clock: it is the single time authority
// shared by the scheduler and the bet-acceptance trigger.
export async function createRound(db, game) {
  try {
    const { rows } = await db.query(
      `INSERT INTO rounds (starts_at, betting_closes_at, ends_at, payout_multiplier)
       SELECT t, t + $1 * interval '1 millisecond', t + $2 * interval '1 millisecond', $3
       FROM (SELECT date_trunc('milliseconds', clock_timestamp()) AS t) c
       RETURNING *`,
      [game.roundDurationMs - game.lockWindowMs, game.roundDurationMs, game.payoutMultiplier],
    );
    await audit(db, { action: 'ROUND_OPENED', roundId: rows[0].id, details: { publicId: rows[0].public_id } });
    return rows[0];
  } catch (err) {
    if (err.code === '23505' && err.constraint === 'rounds_single_active') return null; // someone else created it
    throw err;
  }
}

export async function lockRound(db, id) {
  const { rows } = await db.query(
    `UPDATE rounds SET status = 'LOCKED'
     WHERE id = $1 AND status = 'OPEN' AND clock_timestamp() >= betting_closes_at RETURNING *`,
    [id],
  );
  if (rows[0]) await audit(db, { action: 'ROUND_BETTING_LOCKED', roundId: id });
  return rows[0] ?? null;
}

// The winning number is drawn by the caller with a CSPRNG and written exactly
// once, in the same statement that starts the spin.
export async function startSpin(db, id, winningNumber, spinDurationMs) {
  const { rows } = await db.query(
    `UPDATE rounds r SET status = 'SPINNING', winning_number = $2,
            spin_started_at = c.t, spin_ends_at = c.t + $3 * interval '1 millisecond'
     FROM (SELECT date_trunc('milliseconds', clock_timestamp()) AS t) c
     WHERE r.id = $1 AND r.status = 'LOCKED' AND r.winning_number IS NULL
       AND clock_timestamp() >= r.ends_at
     RETURNING r.*`,
    [id, winningNumber, spinDurationMs],
  );
  if (rows[0]) {
    await audit(db, { action: 'ROUND_SPIN_STARTED', roundId: id, details: { winningNumber, rng: 'crypto.randomInt' } });
  }
  return rows[0] ?? null;
}

export async function declareResult(db, id) {
  const { rows } = await db.query(
    `UPDATE rounds SET status = 'RESULT_DECLARED', result_declared_at = clock_timestamp()
     WHERE id = $1 AND status = 'SPINNING' AND clock_timestamp() >= spin_ends_at RETURNING *`,
    [id],
  );
  if (rows[0]) await audit(db, { action: 'ROUND_RESULT_DECLARED', roundId: id, details: { winningNumber: rows[0].winning_number } });
  return rows[0] ?? null;
}

// Settles every pending bet of a declared round in one transaction:
// marks bets WON/LOST, credits each winning bet exactly once through the
// ledger, closes tickets and records the round totals. Idempotent.
export async function settleRound(pool, id) {
  return withTransaction(pool, async (client) => {
    const { rows: [round] } = await client.query('SELECT * FROM rounds WHERE id = $1 FOR UPDATE', [id]);
    if (!round) throw new Error(`round ${id} not found`);
    if (round.status === 'SETTLED') return { round, results: [], alreadySettled: true };
    if (round.status !== 'RESULT_DECLARED') throw new Error(`round ${id} is ${round.status}, cannot settle`);

    const w = round.winning_number;
    const mult = round.payout_multiplier;
    const { rows: settled } = await client.query(
      `UPDATE bets SET status = CASE WHEN number = $2 THEN 'WON' ELSE 'LOST' END,
                       payout = CASE WHEN number = $2 THEN amount * $3 ELSE 0 END,
                       settled_at = clock_timestamp()
       WHERE round_id = $1 AND status = 'PENDING'
       RETURNING id, ticket_id, user_id, number, amount, status, payout`,
      [id, w, mult],
    );

    const perUser = new Map();
    for (const bet of settled) {
      const u = perUser.get(bet.user_id) ?? { userId: bet.user_id, wagered: 0, payout: 0, numbers: [], balance: null };
      u.wagered += bet.amount;
      u.payout += bet.payout;
      u.numbers.push(bet.number);
      perUser.set(bet.user_id, u);
    }
    // deterministic lock order (by user id) to avoid deadlocks with bettors
    const winners = settled.filter((b) => b.status === 'WON').sort((a, b) => a.user_id - b.user_id);
    for (const bet of winners) {
      const entry = await postLedgerEntry(client, {
        userId: bet.user_id, type: 'WIN_CREDIT', amount: bet.payout, roundId: id,
        ticketId: bet.ticket_id, betId: bet.id, memo: `Round #${id}: number ${w} × ${mult}`,
      });
      perUser.get(bet.user_id).balance = entry.balance_after;
    }

    await client.query(
      `UPDATE bet_tickets t SET status = 'SETTLED', settled_at = clock_timestamp(),
              payout = (SELECT coalesce(sum(b.payout), 0) FROM bets b WHERE b.ticket_id = t.id)
       WHERE t.round_id = $1 AND t.status = 'LOCKED'`,
      [id],
    );

    const { rows: [totals] } = await client.query(
      `SELECT count(DISTINCT user_id)::int AS players, count(*)::int AS bets,
              coalesce(sum(amount), 0)::bigint AS wagered, coalesce(sum(payout), 0)::bigint AS payout
       FROM bets WHERE round_id = $1`,
      [id],
    );
    const { rows: [done] } = await client.query(
      `UPDATE rounds SET status = 'SETTLED', settled_at = clock_timestamp(),
              total_players = $2, total_bets = $3, total_wagered = $4, total_payout = $5
       WHERE id = $1 RETURNING *`,
      [id, totals.players, totals.bets, totals.wagered, totals.payout],
    );
    await audit(client, {
      action: 'ROUND_SETTLED', roundId: id,
      details: { winningNumber: w, players: totals.players, bets: totals.bets, wagered: totals.wagered, payout: totals.payout },
    });

    // balances for users who lost everything (no ledger entry this round)
    const losersNeedingBalance = [...perUser.values()].filter((u) => u.balance === null).map((u) => u.userId);
    if (losersNeedingBalance.length) {
      const { rows } = await client.query('SELECT id, balance FROM users WHERE id = ANY($1)', [losersNeedingBalance]);
      for (const r of rows) perUser.get(r.id).balance = r.balance;
    }
    return { round: done, results: [...perUser.values()], alreadySettled: false };
  });
}

export async function getRoundPool(db, roundId) {
  const { rows: [r] } = await db.query(
    `SELECT count(DISTINCT user_id)::int AS players, count(*)::int AS bets, coalesce(sum(amount), 0)::bigint AS points
     FROM bets WHERE round_id = $1`,
    [roundId],
  );
  return { roundId, players: r.players, bets: r.bets, points: r.points };
}

// Recent settled rounds with the given user's participation in each.
export async function listRoundsWithUser(db, userId, { limit = 20, before = null } = {}) {
  const { rows } = await db.query(
    `SELECT r.*, coalesce(m.wagered, 0)::bigint AS my_wagered, coalesce(m.payout, 0)::bigint AS my_payout,
            coalesce(m.numbers, '{}') AS my_numbers
     FROM rounds r
     LEFT JOIN LATERAL (
       SELECT sum(b.amount) AS wagered, sum(b.payout) AS payout, array_agg(b.number ORDER BY b.number) AS numbers
       FROM bets b WHERE b.round_id = r.id AND b.user_id = $1
     ) m ON true
     WHERE r.status = 'SETTLED' AND ($2::bigint IS NULL OR r.id < $2)
     ORDER BY r.id DESC LIMIT $3`,
    [userId, before, limit],
  );
  return rows.map((row) => ({
    ...roundView(row),
    mine: row.my_numbers.length
      ? { wagered: row.my_wagered, payout: row.my_payout, net: row.my_payout - row.my_wagered, numbers: row.my_numbers }
      : null,
  }));
}

// How often each number has won across the most recent N settled rounds.
export async function numberFrequency(db, sample = 100) {
  const { rows } = await db.query(
    `SELECT winning_number AS n, count(*)::int AS c FROM (
       SELECT winning_number FROM rounds WHERE status = 'SETTLED' ORDER BY id DESC LIMIT $1) s
     GROUP BY winning_number`,
    [sample],
  );
  const counts = Array(10).fill(0);
  let total = 0;
  for (const r of rows) { counts[r.n] = r.c; total += r.c; }
  return { sample: total, counts };
}
