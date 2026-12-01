import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { placeBet } from '../server/game/bets.js';
import { verifyLedger } from '../server/services/ledger.js';
import { lockRound } from '../server/game/rounds.js';
import { balanceOf, expectCode, freshDb, insertRound, makeUser, sleep, testConfig } from './helpers.js';

let pool;
let ctx;
let user;
let round = null;
const config = testConfig();

beforeEach(async () => {
  pool = await freshDb();
  ctx = { pool, config, log: {} };
  user = await makeUser(pool, 'player', 10_000);
});
afterEach(async () => {
  await pool.end();
});

const body = (bets, key = `key-${Math.random().toString(36).slice(2)}`, roundId = round?.id) => ({ roundId, idempotencyKey: key, bets });
const openDefaultRound = async () => { round = await insertRound(pool); };

test('accepts a multi-number bet, deducts the total exactly once and returns a transaction id', async () => {
  await openDefaultRound();
  const res = await placeBet(ctx, {
    userId: user.id,
    body: body([{ number: 2, amount: 100 }, { number: 5, amount: 200 }, { number: 7, amount: 500 }]),
  });
  assert.equal(res.replayed, false);
  assert.equal(res.ticket.totalAmount, 800);
  assert.match(res.ticket.transactionId, /^TXN-\d{8}-[0-9A-Z]{12}$/);
  assert.deepEqual(res.ticket.bets.map((b) => [b.number, b.amount, b.status]), [[2, 100, 'PENDING'], [5, 200, 'PENDING'], [7, 500, 'PENDING']]);
  assert.equal(res.balance, 9_200);
  assert.equal(await balanceOf(pool, user.id), 9_200);
  const { rows } = await pool.query(`SELECT amount FROM ledger_entries WHERE user_id = $1 AND type = 'BET_DEBIT'`, [user.id]);
  assert.deepEqual(rows.map((r) => r.amount), [-800]);
  const { rows: audit } = await pool.query(`SELECT details FROM audit_log WHERE action = 'BET_PLACED'`);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].details.transactionId, res.ticket.transactionId);
});

test('validates per-number limits, numbers and payload shape', async () => {
  await openDefaultRound();
  await expectCode(placeBet(ctx, { userId: user.id, body: body([{ number: 1, amount: 9 }]) }), 'BET_TOO_SMALL');
  await expectCode(placeBet(ctx, { userId: user.id, body: body([{ number: 1, amount: 1001 }]) }), 'BET_TOO_LARGE');
  await expectCode(placeBet(ctx, { userId: user.id, body: body([{ number: 1, amount: 10.5 }]) }), 'INVALID_AMOUNT');
  await expectCode(placeBet(ctx, { userId: user.id, body: body([{ number: 10, amount: 10 }]) }), 'INVALID_NUMBER');
  await expectCode(placeBet(ctx, { userId: user.id, body: body([{ number: 3, amount: 10 }, { number: 3, amount: 20 }]) }), 'DUPLICATE_NUMBER');
  await expectCode(placeBet(ctx, { userId: user.id, body: body([]) }), 'NO_NUMBERS');
  await expectCode(placeBet(ctx, { userId: user.id, body: { ...body([{ number: 1, amount: 10 }]), idempotencyKey: 'x' } }), 'INVALID_IDEMPOTENCY_KEY');
  // boundaries are accepted
  const ok = await placeBet(ctx, { userId: user.id, body: body([{ number: 0, amount: 10 }, { number: 9, amount: 1000 }]) });
  assert.equal(ok.ticket.totalAmount, 1010);
  assert.equal(await balanceOf(pool, user.id), 10_000 - 1010);
});

test('rejects bets the player cannot afford', async () => {
  await openDefaultRound();
  const poor = await makeUser(pool, 'poor', 250);
  const err = await expectCode(placeBet(ctx, {
    userId: poor.id, body: body([{ number: 1, amount: 200 }, { number: 2, amount: 100 }]),
  }), 'INSUFFICIENT_POINTS');
  assert.equal(err.details.available, 250);
  assert.equal(await balanceOf(pool, poor.id), 250);
});

test('a submitted number cannot be bet again (no edits / top-ups) in the same round', async () => {
  await openDefaultRound();
  await placeBet(ctx, { userId: user.id, body: body([{ number: 4, amount: 100 }]) });
  await expectCode(placeBet(ctx, { userId: user.id, body: body([{ number: 4, amount: 50 }, { number: 6, amount: 50 }]) }), 'NUMBER_ALREADY_BET');
  // other numbers are still allowed while betting is open
  const second = await placeBet(ctx, { userId: user.id, body: body([{ number: 6, amount: 50 }]) });
  assert.equal(second.ticket.totalAmount, 50);
  assert.equal(await balanceOf(pool, user.id), 10_000 - 150);
});

test('repeated submission with the same idempotency key debits once and returns the original ticket', async () => {
  await openDefaultRound();
  const b = body([{ number: 3, amount: 300 }], 'same-key-123');
  const first = await placeBet(ctx, { userId: user.id, body: b });
  const second = await placeBet(ctx, { userId: user.id, body: b });
  assert.equal(second.replayed, true);
  assert.equal(second.ticket.transactionId, first.ticket.transactionId);
  assert.equal(await balanceOf(pool, user.id), 9_700);
  // reusing the key for a different bet is refused
  await expectCode(placeBet(ctx, { userId: user.id, body: body([{ number: 4, amount: 300 }], 'same-key-123') }), 'IDEMPOTENCY_CONFLICT');
});

test('20 concurrent identical requests produce one ticket and one deduction', async () => {
  await openDefaultRound();
  const b = body([{ number: 8, amount: 500 }, { number: 1, amount: 250 }], 'double-click-key');
  const results = await Promise.all(Array.from({ length: 20 }, () => placeBet(ctx, { userId: user.id, body: b })));
  const txns = new Set(results.map((r) => r.ticket.transactionId));
  assert.equal(txns.size, 1);
  assert.equal(results.filter((r) => !r.replayed).length, 1);
  assert.equal(await balanceOf(pool, user.id), 9_250);
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM bet_tickets');
  assert.equal(rows[0].n, 1);
});

test('concurrent requests with different keys on the same number: exactly one wins the race', async () => {
  await openDefaultRound();
  const attempts = await Promise.allSettled(Array.from({ length: 12 }, (_, i) =>
    placeBet(ctx, { userId: user.id, body: body([{ number: 5, amount: 100 }], `race-key-${i}`) })));
  const ok = attempts.filter((a) => a.status === 'fulfilled');
  const rejected = attempts.filter((a) => a.status === 'rejected');
  assert.equal(ok.length, 1);
  assert.ok(rejected.every((r) => r.reason.code === 'NUMBER_ALREADY_BET'), rejected.map((r) => r.reason.code).join(','));
  assert.equal(await balanceOf(pool, user.id), 9_900);
});

test('concurrent bets never overdraw the balance', async () => {
  await openDefaultRound();
  const p = await makeUser(pool, 'tight', 300);
  const attempts = await Promise.allSettled(Array.from({ length: 10 }, (_, n) =>
    placeBet(ctx, { userId: p.id, body: body([{ number: n, amount: 100 }], `tight-key-${n}`) })));
  const ok = attempts.filter((a) => a.status === 'fulfilled').length;
  assert.equal(ok, 3);
  assert.ok(attempts.filter((a) => a.status === 'rejected').every((a) => a.reason.code === 'INSUFFICIENT_POINTS'));
  assert.equal(await balanceOf(pool, p.id), 0);
  assert.equal((await verifyLedger(pool)).ok, true);
});

test('10-second lock: bets after betting_closes_at are rejected even if the scheduler has not locked the round yet', async () => {
  // a lagging scheduler: status is still OPEN but the closing timestamp has passed
  const late = await insertRound(pool, { startOffset: -55_000, closeOffset: -5_000, endOffset: 5_000 });
  const err = await expectCode(placeBet(ctx, { userId: user.id, body: body([{ number: 1, amount: 100 }], 'late-key-1', late.id) }), 'BETTING_CLOSED');
  assert.equal(err.message, 'Betting Closed – Please wait for the next round.');
  assert.equal(await balanceOf(pool, user.id), 10_000);
  const { rows } = await pool.query(`SELECT details FROM audit_log WHERE action = 'BET_REJECTED'`);
  assert.equal(rows.at(-1).details.code, 'BETTING_CLOSED');
});

test('the database itself refuses ticket and bet rows for a closed round (defence in depth)', async () => {
  const late = await insertRound(pool, { startOffset: -55_000, closeOffset: -5_000, endOffset: 5_000 });
  await assert.rejects(
    pool.query(`INSERT INTO bet_tickets (transaction_id, user_id, round_id, idempotency_key, request_hash, total_amount)
                VALUES ('TXN-Y', $1, $2, 'direct-insert-key', 'h', 10)`, [user.id, late.id]),
    (e) => e.code === 'LS031',
  );
  await assert.rejects(
    pool.query(`INSERT INTO bets (ticket_id, user_id, round_id, number, amount) VALUES (1, $1, $2, 3, 10)`, [user.id, late.id]),
    (e) => e.code === 'LS031',
  );
});

test('bets are rejected once the round status is LOCKED', async () => {
  const r = await insertRound(pool, { startOffset: -60_000, closeOffset: -1, endOffset: 9_000 });
  await pool.query(`UPDATE rounds SET status = 'LOCKED' WHERE id = $1`, [r.id]);
  await expectCode(placeBet(ctx, { userId: user.id, body: body([{ number: 2, amount: 10 }], 'locked-key-1', r.id) }), 'BETTING_CLOSED');
});

test('a retried submission after betting closed returns the original successful ticket', async () => {
  const r = await insertRound(pool, { closeOffset: 300, endOffset: 5_000 });
  const b = body([{ number: 7, amount: 70 }], 'retry-after-close', r.id);
  const first = await placeBet(ctx, { userId: user.id, body: b });
  await sleep(350);
  assert.ok(await lockRound(pool, r.id), 'round should lock after its closing time');
  const again = await placeBet(ctx, { userId: user.id, body: b });
  assert.equal(again.replayed, true);
  assert.equal(again.ticket.transactionId, first.ticket.transactionId);
  assert.equal(await balanceOf(pool, user.id), 9_930);
  await expectCode(placeBet(ctx, { userId: user.id, body: body([{ number: 1, amount: 70 }], 'new-after-close', r.id) }), 'BETTING_CLOSED');
});
