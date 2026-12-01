import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { placeBet } from '../server/game/bets.js';
import { declareResult, lockRound, settleRound, startSpin } from '../server/game/rounds.js';
import { verifyLedger } from '../server/services/ledger.js';
import { balanceOf, freshDb, insertRound, makeUser, sleep, testConfig } from './helpers.js';

let pool;
let ctx;
const config = testConfig();

beforeEach(async () => {
  pool = await freshDb();
  ctx = { pool, config, log: {} };
});
afterEach(async () => {
  await pool.end();
});

const code = (c) => (e) => e.code === c;

// Runs a round through lock -> spin -> declare with a fixed winning number.
async function finishRound(roundId, winningNumber) {
  await sleep(320);
  assert.ok(await lockRound(pool, roundId));
  await sleep(120);
  assert.ok(await startSpin(pool, roundId, winningNumber, 1));
  await sleep(5);
  assert.ok(await declareResult(pool, roundId));
}

test('settlement pays 9x on the winning number exactly once and is idempotent', async () => {
  const a = await makeUser(pool, 'alice', 10_000);
  const b = await makeUser(pool, 'bob', 10_000);
  const r = await insertRound(pool, { closeOffset: 300, endOffset: 400 });
  await placeBet(ctx, { userId: a.id, body: { roundId: r.id, idempotencyKey: 'alice-key-1', bets: [{ number: 2, amount: 100 }, { number: 5, amount: 200 }, { number: 7, amount: 500 }] } });
  await placeBet(ctx, { userId: b.id, body: { roundId: r.id, idempotencyKey: 'bob-key-001', bets: [{ number: 1, amount: 300 }] } });
  await finishRound(r.id, 7);

  const first = await settleRound(pool, r.id);
  assert.equal(first.alreadySettled, false);
  assert.equal(first.round.status, 'SETTLED');
  assert.equal(first.round.total_players, 2);
  assert.equal(first.round.total_wagered, 1100);
  assert.equal(first.round.total_payout, 4500);
  const alice = first.results.find((x) => x.userId === a.id);
  assert.deepEqual([alice.wagered, alice.payout, alice.balance], [800, 4500, 10_000 - 800 + 4500]);
  assert.equal(first.results.find((x) => x.userId === b.id).balance, 9_700);

  const again = await settleRound(pool, r.id);
  assert.equal(again.alreadySettled, true);
  assert.equal(await balanceOf(pool, a.id), 13_700);
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM ledger_entries WHERE type = 'WIN_CREDIT'`);
  assert.equal(rows[0].n, 1);
  const { rows: bets } = await pool.query('SELECT number, status, payout FROM bets WHERE user_id = $1 ORDER BY number', [a.id]);
  assert.deepEqual(bets.map((x) => [x.number, x.status, x.payout]), [[2, 'LOST', 0], [5, 'LOST', 0], [7, 'WON', 4500]]);
  assert.equal((await verifyLedger(pool)).ok, true);
});

test('ledger and audit records are append-only', async () => {
  const u = await makeUser(pool, 'carol', 1_000);
  await assert.rejects(pool.query('UPDATE ledger_entries SET amount = 999999 WHERE user_id = $1', [u.id]), code('LS001'));
  await assert.rejects(pool.query('DELETE FROM ledger_entries WHERE user_id = $1', [u.id]), code('LS001'));
  await assert.rejects(pool.query('TRUNCATE ledger_entries CASCADE'), code('LS001'));
  await assert.rejects(pool.query('UPDATE audit_log SET action = $1', ['X']), code('LS001'));
  await assert.rejects(pool.query('DELETE FROM audit_log'), code('LS001'));
});

test('balances can only change through the ledger', async () => {
  const u = await makeUser(pool, 'dave', 1_000);
  await assert.rejects(pool.query('UPDATE users SET balance = 1000000 WHERE id = $1', [u.id]), code('LS010'));
  await assert.rejects(pool.query(`INSERT INTO users (username, display_name, password_hash, balance) VALUES ('rich', 'r', 'x', 500)`), code('LS010'));
  await assert.rejects(
    pool.query(`INSERT INTO ledger_entries (transaction_id, user_id, type, amount, balance_after) VALUES ('X1', $1, 'REFILL', -5000, 0)`, [u.id]),
    (e) => e.code === '23514', // overdraft / type sign check
  );
  assert.equal(await balanceOf(pool, u.id), 1_000);
});

test('submitted bets cannot be edited or deleted', async () => {
  const u = await makeUser(pool, 'erin', 5_000);
  const r = await insertRound(pool);
  await placeBet(ctx, { userId: u.id, body: { roundId: r.id, idempotencyKey: 'erin-key-01', bets: [{ number: 3, amount: 100 }] } });
  await assert.rejects(pool.query('UPDATE bets SET amount = 1000'), code('LS033'));
  await assert.rejects(pool.query('UPDATE bets SET number = 4'), code('LS033'));
  await assert.rejects(pool.query(`UPDATE bets SET status = 'WON', payout = 900, settled_at = now()`), code('LS034'));
  await assert.rejects(pool.query('UPDATE bet_tickets SET total_amount = 1'), code('LS033'));
  await assert.rejects(pool.query('DELETE FROM bets'), code('LS001'));
  await assert.rejects(pool.query('DELETE FROM bet_tickets'), code('LS001'));
});

test('round lifecycle is forward-only, time-gated, and has exactly one result', async () => {
  const r = await insertRound(pool, { closeOffset: 300, endOffset: 400 });
  // cannot lock before betting_closes_at, cannot skip states
  await assert.rejects(pool.query(`UPDATE rounds SET status = 'LOCKED' WHERE id = $1`, [r.id]), code('LS024'));
  await assert.rejects(pool.query(`UPDATE rounds SET status = 'SETTLED', settled_at = now() WHERE id = $1`, [r.id]), code('LS023'));
  await assert.rejects(pool.query(`UPDATE rounds SET betting_closes_at = betting_closes_at + interval '1 minute' WHERE id = $1`, [r.id]), code('LS021'));
  // only one active round at a time
  await assert.rejects(insertRound(pool), (e) => e.code === '23505' && e.constraint === 'rounds_single_active');
  // conditional transitions run once
  assert.equal(await lockRound(pool, r.id), null, 'too early');
  await sleep(320);
  assert.ok(await lockRound(pool, r.id));
  assert.equal(await lockRound(pool, r.id), null, 'already locked');
  await sleep(100);
  assert.ok(await startSpin(pool, r.id, 4, 1));
  assert.equal(await startSpin(pool, r.id, 6, 1), null, 'a second draw is never applied');
  await assert.rejects(pool.query('UPDATE rounds SET winning_number = 6 WHERE id = $1', [r.id]), code('LS022'));
  await sleep(5);
  assert.ok(await declareResult(pool, r.id));
  await settleRound(pool, r.id);
  const { rows } = await pool.query('SELECT winning_number, status FROM rounds WHERE id = $1', [r.id]);
  assert.deepEqual(rows[0], { winning_number: 4, status: 'SETTLED' });
  await assert.rejects(pool.query('UPDATE rounds SET total_players = 99 WHERE id = $1', [r.id]), code('LS021'));
  await assert.rejects(pool.query('DELETE FROM rounds'), code('LS001'));
});
