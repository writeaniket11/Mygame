// WebSocket hub (/ws). Authenticated with the same session cookie as the
// API; the origin must match. The server pushes authoritative round state,
// its clock (for countdown sync), pool stats and per-user balance/results.
// Clients never send game actions over the socket – only time-sync pings.
import { WebSocketServer } from 'ws';
import { createLogger } from '../lib/logger.js';
import { SESSION_COOKIE, parseCookies, resolveSession } from '../services/sessions.js';
import { getUser, userView } from '../services/users.js';
import { listRoundBetsForUser } from '../game/bets.js';
import { getRoundPool, listRoundsWithUser } from '../game/rounds.js';
import { publicGameConfig } from './api.js';

const MAX_SOCKETS_PER_USER = 8;

export function createRealtime({ pool, config, engine, log = createLogger('ws') }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2048, perMessageDeflate: false });
  const byUser = new Map(); // userId -> Set<WebSocket>

  const send = (ws, msg) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };
  const broadcast = (msg) => {
    const data = JSON.stringify(msg);
    for (const set of byUser.values()) for (const ws of set) if (ws.readyState === ws.OPEN) ws.send(data);
  };
  const sendToUser = (userId, msg) => {
    const set = byUser.get(userId);
    if (!set) return;
    for (const ws of set) send(ws, msg);
  };

  async function buildSnapshot(userId) {
    const { round, recent } = engine.snapshot();
    const [user, roundBets, history, poolStats] = await Promise.all([
      getUser(pool, userId),
      round ? listRoundBetsForUser(pool, userId, round.id) : [],
      listRoundsWithUser(pool, userId, { limit: 8 }),
      round ? getRoundPool(pool, round.id) : null,
    ]);
    return {
      type: 'hello',
      serverNow: engine.now(),
      config: publicGameConfig(config.game),
      round,
      recent,
      history,
      me: { ...userView(user), roundBets },
      pool: poolStats,
    };
  }

  function reject(socket, code, text) {
    socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  async function handleUpgrade(req, socket, head) {
    try {
      const origin = req.headers.origin;
      if (origin) {
        let ok = false;
        try { ok = new URL(origin).host === req.headers.host; } catch { /* invalid origin */ }
        if (!ok) return reject(socket, 403, 'Forbidden');
      }
      const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      const session = await resolveSession(pool, token);
      if (!session) return reject(socket, 401, 'Unauthorized');
      if ((byUser.get(session.userId)?.size ?? 0) >= MAX_SOCKETS_PER_USER) {
        return reject(socket, 429, 'Too Many Connections');
      }
      wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, session));
    } catch (err) {
      log.error(`upgrade failed: ${err.message}`);
      reject(socket, 500, 'Internal Server Error');
    }
  }

  async function onConnection(ws, session) {
    ws.userId = session.userId;
    ws.tokenHash = session.tokenHash;
    ws.isAlive = true;
    ws.msgWindow = { start: Date.now(), count: 0 };
    if (!byUser.has(ws.userId)) byUser.set(ws.userId, new Set());
    byUser.get(ws.userId).add(ws);

    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('close', () => {
      const set = byUser.get(ws.userId);
      set?.delete(ws);
      if (set && set.size === 0) byUser.delete(ws.userId);
    });
    ws.on('error', () => {});
    ws.on('message', (data) => {
      const now = Date.now();
      if (now - ws.msgWindow.start > 1_000) ws.msgWindow = { start: now, count: 0 };
      if (++ws.msgWindow.count > 10) return ws.close(1008, 'rate limited');
      let msg;
      try { msg = JSON.parse(String(data)); } catch { return; }
      if (msg?.type === 'time' && Number.isFinite(msg.t0)) {
        send(ws, { type: 'time', t0: msg.t0, serverNow: engine.now() });
      } else if (msg?.type === 'resync') {
        buildSnapshot(ws.userId).then((s) => send(ws, s)).catch(() => {});
      }
    });

    try {
      send(ws, await buildSnapshot(ws.userId));
    } catch (err) {
      log.error(`snapshot failed: ${err.message}`);
      ws.close(1011, 'snapshot failed');
    }
  }

  const heartbeat = setInterval(() => {
    for (const set of byUser.values()) {
      for (const ws of set) {
        if (!ws.isAlive) { ws.terminate(); continue; }
        ws.isAlive = false;
        ws.ping();
      }
    }
  }, 30_000);
  heartbeat.unref?.();

  // ------------------------------------------------ engine -> clients --

  engine.on('round', (evt) => {
    broadcast({ type: 'round', event: evt.type, round: evt.round, serverNow: engine.now() });
    if (evt.type === 'OPEN') {
      broadcast({ type: 'pool', pool: { roundId: evt.round.id, players: 0, bets: 0, points: 0 } });
    }
  });

  engine.on('settled', ({ round, results }) => {
    broadcast({ type: 'settled', round, serverNow: engine.now() });
    for (const r of results) {
      sendToUser(r.userId, {
        type: 'my_result',
        roundId: round.id,
        winningNumber: round.winningNumber,
        wagered: r.wagered,
        payout: r.payout,
        net: r.payout - r.wagered,
        numbers: r.numbers,
        balance: r.balance,
      });
    }
  });

  // Pool stats are throttled: at most one query+broadcast per 400ms.
  let poolTimer = null;
  let poolRound = null;
  function poolChanged(roundId) {
    poolRound = roundId;
    if (poolTimer) return;
    poolTimer = setTimeout(async () => {
      poolTimer = null;
      try {
        broadcast({ type: 'pool', pool: await getRoundPool(pool, poolRound) });
      } catch (err) {
        log.warn(`pool stats failed: ${err.message}`);
      }
    }, 400);
  }

  async function sendRoundBets(userId, roundId, balance) {
    if (!byUser.has(userId)) return;
    try {
      const roundBets = await listRoundBetsForUser(pool, userId, roundId);
      sendToUser(userId, { type: 'me', balance, roundId, roundBets });
    } catch (err) {
      log.warn(`sendRoundBets failed: ${err.message}`);
    }
  }

  function sendBalance(userId, balance) {
    sendToUser(userId, { type: 'balance', balance });
  }

  function closeSession(tokenHash) {
    for (const set of byUser.values()) {
      for (const ws of set) if (ws.tokenHash?.equals?.(tokenHash)) ws.close(4001, 'signed out');
    }
  }

  function close() {
    clearInterval(heartbeat);
    clearTimeout(poolTimer);
    for (const set of byUser.values()) for (const ws of set) ws.terminate();
    wss.close();
  }

  return { handleUpgrade, buildSnapshot, poolChanged, sendRoundBets, sendBalance, closeSession, close, wss };
}
