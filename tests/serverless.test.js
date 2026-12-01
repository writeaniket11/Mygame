// Serverless (Vercel) mode: on-demand round advancement driven by requests,
// the Web Request adapter, database-backed rate limits and stateless bots.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { TEST_DB, freshDb, makeUser, sleep, testConfig } from './helpers.js';
import { advanceDue, advanceOnce } from '../server/game/advance.js';
import { ensureBots, planBotBet, runDueBotBets } from '../server/game/bots.js';
import { verifyLedger } from '../server/services/ledger.js';

let pool;
before(async () => {
  pool = await freshDb();
});
after(async () => {
  await pool.end();
});

test('20 concurrent callers advancing on demand produce one draw and one settlement per round', async () => {
  const config = testConfig({ roundDurationMs: 900, lockWindowMs: 300, spinDurationMs: 200, resultDisplayMs: 150 });
  const errors = [];
  const deadline = Date.now() + 4_500;
  while (Date.now() < deadline) {
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => advanceDue(pool, config.game)));
    for (const r of results) if (r.status === 'rejected') errors.push(r.reason);
    await sleep(40);
  }
  assert.deepEqual(errors.map((e) => e.message), []);
  const { rows: rounds } = await pool.query(`SELECT id, status, winning_number FROM rounds ORDER BY id`);
  const settled = rounds.filter((r) => r.status === 'SETTLED');
  assert.ok(settled.length >= 2, `expected at least 2 settled rounds, got ${settled.length}`);
  const { rows: [{ draws }] } = await pool.query(`SELECT count(*)::int AS draws FROM audit_log WHERE action = 'ROUND_SPIN_STARTED'`);
  const { rows: [{ settles }] } = await pool.query(`SELECT count(*)::int AS settles FROM audit_log WHERE action = 'ROUND_SETTLED'`);
  const spun = rounds.filter((r) => r.winning_number !== null).length;
  assert.equal(draws, spun, 'exactly one draw per spun round');
  assert.equal(settles, settled.length, 'exactly one settlement per round');
  assert.ok(rounds.filter((r) => r.status !== 'SETTLED').length <= 1);
});

test('bot bets are deterministic per round and never duplicated by concurrent instances', async () => {
  const config = testConfig({ roundDurationMs: 60_000, lockWindowMs: 10_000, resultDisplayMs: 0 });
  config.simBots = 4;
  // finish the round left over from the previous test, one transition at a time
  const { rows: [r0] } = await pool.query(`SELECT id FROM rounds WHERE status <> 'SETTLED'`);
  for (let i = 0; r0 && i < 100; i++) {
    const { rows } = await pool.query(`SELECT status FROM rounds WHERE id = $1`, [r0.id]);
    if (rows[0].status === 'SETTLED') break;
    await advanceOnce(pool, { ...config.game, spinDurationMs: 100 });
    await sleep(30);
  }
  const { round } = await advanceDue(pool, config.game);
  assert.equal(round.status, 'OPEN');
  const planA = planBotBet(round, 123, config.game);
  const planB = planBotBet(round, 123, config.game);
  assert.deepEqual(planA, planB);

  const farFuture = round.betting_closes_at.getTime() - 1;
  const runs = await Promise.allSettled(Array.from({ length: 6 }, () => runDueBotBets(pool, config, round, farFuture)));
  assert.ok(runs.every((r) => r.status === 'fulfilled'));
  const { rows } = await pool.query(
    `SELECT user_id, count(*)::int AS n FROM bet_tickets WHERE round_id = $1 GROUP BY user_id ORDER BY user_id`, [round.id]);
  // Each bot sits out ~25% of rounds by design, so compute exactly which bots
  // should have bet in this round rather than assuming "at least one".
  const bots = await ensureBots(pool, config.simBots);
  const expected = bots.filter((b) => planBotBet(round, b.id, config.game)).map((b) => b.id).sort((a, b) => a - b);
  assert.deepEqual(rows.map((r) => r.user_id), expected, 'exactly the bots with a plan this round placed a bet');
  assert.ok(rows.every((r) => r.n === 1), 'each bot has at most one ticket per round');
  assert.equal((await verifyLedger(pool)).ok, true);
});

test('Web Request adapter: auth, bets, immutability, CSRF and database rate limiting', async () => {
  process.env.DATABASE_URL = TEST_DB;
  process.env.SIM_BOTS = '0';
  process.env.COOKIE_SECURE = 'true';
  const { handleWebRequest } = await import('../server/serverless.js');
  await makeUser(pool, 'ivy', 3_000);
  const origin = 'https://luckyspin.example';
  const call = (path, { method = 'GET', body, headers = {} } = {}) => handleWebRequest(new Request(origin + path, {
    method,
    headers: { host: 'luckyspin.example', 'x-real-ip': '203.0.113.7', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }));

  assert.equal((await call('/api/me')).status, 401);
  const login = await call('/api/auth/login', { method: 'POST', body: { username: 'ivy', password: 'password123' }, headers: { origin } });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Lax/);
  const cookie = setCookie.split(';')[0];

  const state = await (await call('/api/game/state', { headers: { cookie } })).json();
  assert.ok(state.round, 'state request advances/creates the round on demand');
  assert.equal(typeof state.serverNow, 'number');

  const open = state.round.status === 'OPEN' && state.serverNow < state.round.bettingClosesAt - 200;
  if (open) {
    const bet = { roundId: state.round.id, idempotencyKey: 'web-adapter-key', bets: [{ number: 6, amount: 600 }] };
    const placed = await call('/api/bets', { method: 'POST', body: bet, headers: { cookie, origin } });
    assert.equal(placed.status, 201);
    const again = await call('/api/bets', { method: 'POST', body: bet, headers: { cookie, origin } });
    assert.equal((await again.json()).replayed, true);
  }
  const del = await call('/api/bets/1', { method: 'DELETE', headers: { cookie } });
  assert.equal(del.status, 405);
  const evil = await call('/api/bets', { method: 'POST', body: {}, headers: { cookie, origin: 'https://evil.example' } });
  assert.equal(evil.status, 403);
  const form = await handleWebRequest(new Request(`${origin}/api/bets`, {
    method: 'POST', headers: { host: 'luckyspin.example', cookie, 'content-type': 'text/plain' }, body: 'x',
  }));
  assert.equal(form.status, 415);

  let last;
  for (let i = 0; i < 11; i++) {
    last = await call('/api/auth/login', { method: 'POST', body: { username: 'ivy', password: 'wrong-pass' }, headers: { origin } });
  }
  assert.equal(last.status, 429, 'login limit is shared through the database');
  const { rows } = await pool.query(`SELECT hits FROM rate_limits WHERE key = 'login:203.0.113.7'`);
  assert.ok(rows[0].hits >= 11);
  const { getServerless } = await import('../server/serverless.js');
  await getServerless().pool.end();
});
