import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoundEngine } from '../server/game/engine.js';
import { placeBet } from '../server/game/bets.js';
import { verifyLedger } from '../server/services/ledger.js';
import { freshDb, insertRound, makeUser, sleep, testConfig } from './helpers.js';

const silent = { info() {}, warn() {}, error: (m) => console.error(m), debug() {} };

function waitFor(engine, predicate, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timed out waiting for engine event')), timeoutMs);
    const onRound = (evt) => {
      if (predicate(evt)) {
        clearTimeout(t);
        engine.off('round', onRound);
        resolve(evt);
      }
    };
    engine.on('round', onRound);
  });
}

test('scheduler runs OPEN -> LOCKED -> SPINNING -> RESULT_DECLARED -> SETTLED -> next OPEN', async () => {
  const pool = await freshDb();
  const config = testConfig({ roundDurationMs: 1_500, lockWindowMs: 500, spinDurationMs: 300, resultDisplayMs: 200 });
  const engine = new RoundEngine({ pool, config, log: silent, rng: () => 6 });
  const events = [];
  engine.on('round', (e) => events.push([e.round.id, e.type, Date.now()]));
  const user = await makeUser(pool, 'frank', 1_000);
  try {
    const firstOpen = waitFor(engine, (e) => e.type === 'OPEN');
    await engine.start();
    const open = (await firstOpen).round;
    assert.equal(open.status, 'OPEN');
    assert.equal(engine.snapshot().round.id, open.id);
    assert.equal(open.endsAt - open.startsAt, 1_500, 'round lasts exactly the configured duration');
    assert.equal(open.endsAt - open.bettingClosesAt, 500, 'betting closes when the lock window remains');

    const ctx = { pool, config, log: {} };
    await placeBet(ctx, { userId: user.id, body: { roundId: open.id, idempotencyKey: 'frank-key-1', bets: [{ number: 6, amount: 100 }, { number: 1, amount: 50 }] } });

    const settledEvt = new Promise((resolve) => engine.once('settled', resolve));
    const next = await waitFor(engine, (e) => e.type === 'OPEN' && e.round.id !== open.id);
    const { round, results } = await settledEvt;

    const seq = events.filter(([id]) => id === open.id).map(([, t]) => t);
    assert.deepEqual(seq, ['OPEN', 'LOCKED', 'SPINNING', 'RESULT_DECLARED', 'SETTLED']);
    const lockedAt = events.find(([id, t]) => id === open.id && t === 'LOCKED')[2];
    assert.ok(lockedAt >= open.bettingClosesAt - 5, 'never locks early');
    assert.equal(round.winningNumber, 6);
    assert.deepEqual(results.map((r) => [r.wagered, r.payout, r.balance]), [[150, 900, 1_000 - 150 + 900]]);
    assert.ok(next.round.startsAt >= round.settledAt + 200 - 5, 'result display pause before the next round');
    assert.equal((await verifyLedger(pool)).ok, true);

    // a second scheduler on the same database stands by instead of running
    const other = new RoundEngine({ pool, config, log: silent });
    const otherEvents = [];
    other.on('round', (e) => otherEvents.push(e.type));
    await other.start({ standbyRetryMs: 100 });
    assert.equal(other.standby, true);
    await sleep(400);
    assert.deepEqual(otherEvents, [], 'standby instance must not drive rounds');

    // ...and takes over once the active one stops (zero-downtime redeploy)
    await engine.stop();
    await waitFor(other, () => true, 5_000);
    assert.equal(other.standby, false);
    assert.equal(other.running, true);
    await other.stop();
  } finally {
    await engine.stop();
    await pool.end();
  }
});

test('scheduler recovers an interrupted round after a restart and settles its bets', async () => {
  const pool = await freshDb();
  const config = testConfig({ spinDurationMs: 100, resultDisplayMs: 100 });
  const user = await makeUser(pool, 'gina', 1_000);
  const r = await insertRound(pool, { startOffset: -1_000, closeOffset: 250, endOffset: 300 });
  await placeBet({ pool, config, log: {} }, { userId: user.id, body: { roundId: r.id, idempotencyKey: 'gina-key-01', bets: [{ number: 0, amount: 100 }] } });
  await sleep(400); // "server was down" past the end of the round

  const engine = new RoundEngine({ pool, config, log: silent, rng: () => 0 });
  try {
    const settled = new Promise((resolve) => engine.once('settled', resolve));
    await engine.start();
    const { round, results } = await settled;
    assert.equal(round.id, r.id);
    assert.equal(round.winningNumber, 0);
    assert.equal(results[0].payout, 900);
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM bets WHERE status = 'PENDING'`);
    assert.equal(rows[0].n, 0);
  } finally {
    await engine.stop();
    await pool.end();
  }
});
