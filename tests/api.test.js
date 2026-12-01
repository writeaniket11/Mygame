import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createBackend } from '../server/app.js';
import { migrate } from '../server/db/migrate.js';
import { createPool } from '../server/db/pool.js';
import { createUser } from '../server/services/users.js';
import { TEST_DB, testConfig } from './helpers.js';

let backend;
let base;

before(async () => {
  const pool = createPool(TEST_DB, { max: 2 });
  await migrate(pool, { reset: true, log: {} });
  await createUser(pool, { username: 'henry', displayName: 'Henry', password: 'henry1234', startingPoints: 2_000 });
  await pool.end();
  backend = await createBackend(testConfig({ roundDurationMs: 60_000, lockWindowMs: 10_000 }));
  await new Promise((r) => backend.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${backend.server.address().port}`;
});
after(async () => {
  await backend.close();
});

const req = async (path, { method = 'GET', body, headers = {} } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  let json = null;
  try { json = await res.json(); } catch { /* not json */ }
  return { status: res.status, body: json, headers: res.headers };
};

async function login() {
  const r = await req('/api/auth/login', { method: 'POST', body: { username: 'henry', password: 'henry1234' } });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  return cookie.split(';')[0];
}

test('protected API and pages require a session', async () => {
  assert.equal((await req('/api/me')).status, 401);
  assert.equal((await req('/api/bets', { method: 'POST', body: {} })).status, 401);
  const page = await req('/play');
  assert.equal(page.status, 302);
  assert.match(page.headers.get('location'), /^\/login\?next=/);
});

test('wrong password is rejected without revealing which part was wrong', async () => {
  const bad = await req('/api/auth/login', { method: 'POST', body: { username: 'henry', password: 'nope-nope' } });
  const unknown = await req('/api/auth/login', { method: 'POST', body: { username: 'nobody', password: 'nope-nope' } });
  assert.equal(bad.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(bad.body.error.message, unknown.body.error.message);
});

test('bet placement over HTTP, immutability and CSRF protections', async () => {
  const cookie = await login();
  const state = await req('/api/game/state', { headers: { cookie } });
  assert.equal(state.status, 200);
  assert.equal(state.body.round.status, 'OPEN');
  const bet = { roundId: state.body.round.id, idempotencyKey: 'http-key-001', bets: [{ number: 4, amount: 400 }] };

  const placed = await req('/api/bets', { method: 'POST', body: bet, headers: { cookie } });
  assert.equal(placed.status, 201);
  assert.equal(placed.body.balance, 1_600);
  const replay = await req('/api/bets', { method: 'POST', body: bet, headers: { cookie } });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.replayed, true);
  assert.equal(replay.body.balance, 1_600);

  for (const method of ['PUT', 'PATCH', 'DELETE']) {
    const r = await req(`/api/bets/${placed.body.ticket.bets[0].id}`, { method, headers: { cookie } });
    assert.equal(r.status, 405);
    assert.equal(r.body.error.code, 'BET_IMMUTABLE');
  }

  const crossSite = await req('/api/bets', { method: 'POST', body: { ...bet, idempotencyKey: 'http-key-002' }, headers: { cookie, origin: 'https://evil.example' } });
  assert.equal(crossSite.status, 403);
  const form = await fetch(`${base}/api/bets`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'a=1' });
  assert.equal(form.status, 415);

  const me = await req('/api/me', { headers: { cookie } });
  assert.equal(me.body.user.balance, 1_600, 'balance comes from the server only');
});

test('websocket requires a session and same origin, and streams the round state', async () => {
  const wsUrl = base.replace('http', 'ws') + '/ws';
  const anon = await new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
    ws.on('open', () => resolve('opened'));
    ws.on('error', () => {});
  });
  assert.equal(anon, 401);

  const cookie = await login();
  const foreign = await new Promise((resolve) => {
    const ws = new WebSocket(wsUrl, { headers: { cookie, origin: 'https://evil.example' } });
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
    ws.on('open', () => resolve('opened'));
    ws.on('error', () => {});
  });
  assert.equal(foreign, 403);

  const hello = await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers: { cookie } });
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      if (m.type === 'hello') { ws.close(); resolve(m); }
    });
    ws.on('error', reject);
  });
  assert.equal(hello.round.status, 'OPEN');
  assert.equal(hello.round.winningNumber, null, 'no result exists while betting is open');
  assert.equal(hello.config.lockWindowMs, 10_000);
  assert.ok(Math.abs(hello.serverNow - Date.now()) < 2_000);
});

test('login attempts are rate limited', async () => {
  let last;
  for (let i = 0; i < 12; i++) {
    last = await req('/api/auth/login', { method: 'POST', body: { username: 'henry', password: 'wrong-password' } });
  }
  assert.equal(last.status, 429);
});
