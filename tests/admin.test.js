import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApiHandler } from '../server/http/handlers.js';
import { createMemoryLimiter } from '../server/http/rateLimit.js';
import { ensureAdminFromEnv } from '../server/admin/service.js';
import { placeBet } from '../server/game/bets.js';
import { declareResult, lockRound, settleRound, startSpin } from '../server/game/rounds.js';
import { verifyLedger } from '../server/services/ledger.js';
import { createUser } from '../server/services/users.js';
import { balanceOf, expectCode, freshDb, insertRound, makeUser, sleep, testConfig } from './helpers.js';

const ADMIN_PASSWORD = 'correct-horse-battery-9';
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
let pool;
let config;
let handle;
let alice;
let bob;
let bot;

before(async () => {
  pool = await freshDb();
  config = { ...testConfig(), adminUsername: 'boss', adminPassword: ADMIN_PASSWORD };
  handle = createApiHandler({ pool, config, log: quiet, limiter: createMemoryLimiter() });
  await ensureAdminFromEnv(pool, config, quiet);
  alice = await makeUser(pool, 'alice', 10_000);
  bob = await makeUser(pool, 'bob', 10_000);
  bot = await createUser(pool, { username: 'bot_test', displayName: 'Bot', password: 'password123', startingPoints: 10_000, isBot: true });
});
after(async () => {
  await pool.end();
});

let ipSeq = 0;
async function call(method, path, { body, cookie } = {}) {
  const [p, qs = ''] = path.split('?');
  const out = await handle({
    method, path: p, query: new URLSearchParams(qs), body, bodyError: false, ip: `198.51.100.${++ipSeq % 250}`,
    headers: { host: 'test', ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  });
  return { ...out, cookie: out.cookies[0]?.split(';')[0] };
}
const login = async (path, username, password) => (await call('POST', path, { body: { username, password } })).cookie;

test('admin account is created from ADMIN_PASSWORD and roles are kept apart', async () => {
  assert.equal(await ensureAdminFromEnv(pool, { ...config, adminPassword: '' }, quiet), null, 'no password, no admin');
  assert.equal(await ensureAdminFromEnv(pool, { ...config, adminUsername: 'other', adminPassword: 'short' }, quiet), null, 'weak password refused');
  assert.equal(await ensureAdminFromEnv(pool, { ...config, adminUsername: 'alice' }, quiet), null, 'never promotes a player');

  const asPlayer = await call('POST', '/auth/login', { body: { username: 'boss', password: ADMIN_PASSWORD } });
  assert.equal(asPlayer.status, 403);
  assert.equal(asPlayer.body.error.code, 'ADMIN_ACCOUNT');
  const playerAtAdmin = await call('POST', '/admin/login', { body: { username: 'alice', password: 'password123' } });
  assert.equal(playerAtAdmin.status, 401);

  const admin = await login('/admin/login', 'boss', ADMIN_PASSWORD);
  assert.ok(await login('/admin/login', ' Boss ', `${ADMIN_PASSWORD} `), 'tolerates case and stray spaces from phone keyboards');
  const player = await login('/auth/login', 'alice', 'password123');
  assert.equal((await call('GET', '/admin/live')).status, 401);
  assert.equal((await call('GET', '/admin/live', { cookie: player })).status, 403);
  assert.equal((await call('GET', '/admin/live', { cookie: admin })).status, 200);
  assert.equal((await call('GET', '/game/state', { cookie: admin })).status, 403, 'admins cannot play');
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'ADMIN_LOGIN'`);
  assert.equal(rows[0].n, 2);
});

test('rotating ADMIN_PASSWORD updates the login and signs out admin sessions', async () => {
  const oldSession = await login('/admin/login', 'boss', ADMIN_PASSWORD);
  await ensureAdminFromEnv(pool, { ...config, adminPassword: 'a-brand-new-password-42' }, quiet);
  assert.equal((await call('GET', '/admin/me', { cookie: oldSession })).status, 401);
  assert.equal((await call('POST', '/admin/login', { body: { username: 'boss', password: ADMIN_PASSWORD } })).status, 401);
  assert.ok(await login('/admin/login', 'boss', 'a-brand-new-password-42'));
  await ensureAdminFromEnv(pool, config, quiet); // restore
});

test('live monitor: points per number, highest bet, exposure, simulated-player filter', async () => {
  const r = await insertRound(pool, { closeOffset: 400, endOffset: 500 });
  const ctx = { pool, config, log: quiet };
  await placeBet(ctx, { userId: alice.id, body: { roundId: r.id, idempotencyKey: 'alice-live-1', bets: [{ number: 2, amount: 100 }, { number: 7, amount: 500 }] } });
  await placeBet(ctx, { userId: bob.id, body: { roundId: r.id, idempotencyKey: 'bob-live-001', bets: [{ number: 7, amount: 300 }, { number: 5, amount: 200 }] } });
  await placeBet(ctx, { userId: bot.id, body: { roundId: r.id, idempotencyKey: 'bot-live-001', bets: [{ number: 5, amount: 1000 }] } });
  const admin = await login('/admin/login', 'boss', ADMIN_PASSWORD);

  const all = (await call('GET', '/admin/live', { cookie: admin })).body;
  assert.equal(all.round.id, r.id);
  const n = (k) => all.numbers.find((x) => x.number === k);
  assert.deepEqual([n(2).points, n(5).points, n(7).points], [100, 1200, 800]);
  assert.deepEqual([n(7).bets, n(7).players], [2, 2]);
  assert.equal(all.totals.points, 2100);
  assert.equal(all.totals.players, 3);
  assert.deepEqual(all.topNumber, { number: 5, points: 1200, share: 1200 / 2100, players: 2 });
  assert.equal(n(5).payoutIfWins, 10_800);
  assert.equal(n(5).houseNetIfWins, 2100 - 10_800);
  assert.deepEqual(all.maxPayout, { number: 5, payout: 10_800, houseNet: -8700 });
  assert.equal(all.worstCaseHouseNet, -8700);
  assert.equal(all.bestCaseHouseNet, 2100, 'an unbacked number wins: nothing paid');
  assert.deepEqual(all.participation, { players: 3, realPlayers: 2, simulatedPlayers: 1, bets: 5, points: 2100, realPoints: 1100, simulatedPoints: 1000 });
  assert.equal(all.recentBets.length, 5);

  const real = (await call('GET', '/admin/live?players=real', { cookie: admin })).body;
  assert.equal(real.totals.points, 1100);
  assert.equal(real.topNumber.number, 7);
  assert.ok(real.recentBets.every((b) => !b.user.isBot));

  // settle with 7 winning, then check round detail and the report
  await sleep(520);
  await lockRound(pool, r.id);
  await startSpin(pool, r.id, 7, 1);
  await sleep(5);
  await declareResult(pool, r.id);
  await settleRound(pool, r.id);

  const detail = (await call('GET', `/admin/rounds/${r.id}`, { cookie: admin })).body;
  assert.equal(detail.round.winningNumber, 7);
  assert.equal(detail.totals.paid, 800 * 9);
  assert.equal(detail.totals.houseNet, 2100 - 7200);
  assert.equal(detail.bets.length, 5);

  const list = (await call('GET', '/admin/rounds', { cookie: admin })).body.rounds;
  assert.equal(list[0].id, r.id);
  assert.equal(list[0].topNumber, 5);

  const from = Date.now() - 3_600_000;
  const rep = (await call('GET', `/admin/reports?from=${from}&to=${Date.now() + 1000}&tz=Asia/Kolkata`, { cookie: admin })).body;
  assert.equal(rep.summary.wagered, 2100);
  assert.equal(rep.summary.paid, 7200);
  assert.equal(rep.summary.houseNet, -5100);
  assert.equal(rep.summary.players, 3);
  assert.equal(rep.topNumber.number, 5);
  assert.equal(rep.numbers.find((x) => x.number === 7).timesWon, 1);
  assert.equal(rep.daily.length, 1);
  assert.equal(rep.daily[0].wagered, 2100);
  assert.equal(rep.topPlayers[0].username, 'bot_test');
  const repReal = (await call('GET', `/admin/reports?from=${from}&to=${Date.now() + 1000}&players=real`, { cookie: admin })).body;
  assert.equal(repReal.summary.wagered, 1100);
  assert.ok(repReal.topPlayers.every((p) => !p.isBot));
});

test('point adjustments go through the ledger, are idempotent and audited', async () => {
  const admin = await login('/admin/login', 'boss', ADMIN_PASSWORD);
  const before = await balanceOf(pool, bob.id);
  const body = { amount: 750, reason: 'Goodwill credit for testing', idempotencyKey: 'adjust-key-0001' };
  const first = await call('POST', `/admin/users/${bob.id}/adjust`, { cookie: admin, body });
  assert.equal(first.status, 200);
  assert.equal(first.body.balance, before + 750);
  assert.match(first.body.entry.transactionId, /^ADJ-/);
  const replay = await call('POST', `/admin/users/${bob.id}/adjust`, { cookie: admin, body });
  assert.equal(replay.body.replayed, true);
  assert.equal(await balanceOf(pool, bob.id), before + 750);

  const tooMuch = await call('POST', `/admin/users/${bob.id}/adjust`, { cookie: admin, body: { amount: -1_000_000, reason: 'Remove everything', idempotencyKey: 'adjust-key-0002' } });
  assert.equal(tooMuch.body.error.code, 'INSUFFICIENT_POINTS');
  const noReason = await call('POST', `/admin/users/${bob.id}/adjust`, { cookie: admin, body: { amount: -10, reason: '', idempotencyKey: 'adjust-key-0003' } });
  assert.equal(noReason.body.error.code, 'REASON_REQUIRED');
  const debit = await call('POST', `/admin/users/${bob.id}/adjust`, { cookie: admin, body: { amount: -250, reason: 'Correction', idempotencyKey: 'adjust-key-0004' } });
  assert.equal(debit.body.balance, before + 500);

  const { rows } = await pool.query(`SELECT amount, actor_id, memo FROM ledger_entries WHERE type = 'ADMIN_ADJUST' ORDER BY id`);
  assert.deepEqual(rows.map((r) => r.amount), [750, -250]);
  assert.ok(rows.every((r) => r.actor_id && r.memo.startsWith('Admin adjustment:')));
  const audit = (await call('GET', '/admin/audit?action=ADMIN_POINTS_ADJUSTED', { cookie: admin })).body.entries;
  assert.equal(audit.length, 2);
  assert.equal(audit[0].details.targetUsername, 'bob');
  const verify = (await call('POST', '/admin/ledger/verify', { cookie: admin, body: {} })).body;
  assert.equal(verify.ok, true);
  assert.equal((await verifyLedger(pool)).ok, true);
});

test('suspending a player signs them out and blocks login and betting', async () => {
  const admin = await login('/admin/login', 'boss', ADMIN_PASSWORD);
  const session = await login('/auth/login', 'alice', 'password123');
  assert.equal((await call('POST', `/admin/users/${alice.id}/suspend`, { cookie: admin, body: { suspended: true } })).body.error.code, 'REASON_REQUIRED');
  const s = await call('POST', `/admin/users/${alice.id}/suspend`, { cookie: admin, body: { suspended: true, reason: 'Testing suspension' } });
  assert.equal(s.body.suspended, true);
  assert.equal((await call('GET', '/me', { cookie: session })).status, 401, 'existing session revoked');
  const relog = await call('POST', '/auth/login', { body: { username: 'alice', password: 'password123' } });
  assert.equal(relog.body.error.code, 'ACCOUNT_SUSPENDED');

  const r = await insertRound(pool);
  await expectCode(placeBet({ pool, config, log: quiet }, { userId: alice.id, body: { roundId: r.id, idempotencyKey: 'suspended-bet', bets: [{ number: 1, amount: 10 }] } }), 'ACCOUNT_CANNOT_BET');
  const { rows: [{ id: adminId }] } = await pool.query(`SELECT id FROM users WHERE is_admin`);
  await assert.rejects(
    pool.query(`INSERT INTO bet_tickets (transaction_id, user_id, round_id, idempotency_key, request_hash, total_amount) VALUES ('T-ADM', $1, $2, 'admin-bet-key', 'h', 10)`, [adminId, r.id]),
    (e) => e.code === 'LS035', 'the database refuses bets from admin accounts',
  );

  await call('POST', `/admin/users/${alice.id}/suspend`, { cookie: admin, body: { suspended: false } });
  assert.ok(await login('/auth/login', 'alice', 'password123'), 'reactivated');
  const users = (await call('GET', '/admin/users?kind=all&q=ali', { cookie: admin })).body;
  assert.equal(users.users[0].username, 'alice');
  const detail = (await call('GET', `/admin/users/${bob.id}`, { cookie: admin })).body;
  assert.equal(detail.ledger.filter((l) => l.type === 'ADMIN_ADJUST')[0].actor, 'boss');
});
