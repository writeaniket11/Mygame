import express from 'express';
import { AppError } from '../lib/errors.js';
import { burnPasswordCheck, verifyPassword } from '../lib/passwords.js';
import { createRateLimiter, rateLimit } from './rateLimit.js';
import { csrfGuard } from './security.js';
import { SESSION_COOKIE, createSession, destroySession, parseCookies, resolveSession } from '../services/sessions.js';
import { createUser, getUser, getUserStats, refillPoints, userView, validateRegistration } from '../services/users.js';
import { listLedger, ledgerView } from '../services/ledger.js';
import { audit, auditAsync } from '../services/audit.js';
import { listRoundBetsForUser, listUserBets, placeBet } from '../game/bets.js';
import { getRound, getRoundPool, listRoundsWithUser, numberFrequency, roundView } from '../game/rounds.js';

const clampInt = (v, def, min, max) => {
  const n = Number(v);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : def;
};
const optId = (v) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export async function loadSessionUser(pool, config, req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return null;
  const session = await resolveSession(pool, token, { ttlMs: config.sessionTtlMs });
  if (!session) return null;
  const user = await getUser(pool, session.userId);
  if (!user || user.is_bot) return null;
  return { user, token, tokenHash: session.tokenHash };
}

export function publicGameConfig(game) {
  return {
    roundDurationMs: game.roundDurationMs,
    lockWindowMs: game.lockWindowMs,
    spinDurationMs: game.spinDurationMs,
    resultDisplayMs: game.resultDisplayMs,
    minBet: game.minBet,
    maxBet: game.maxBet,
    payoutMultiplier: game.payoutMultiplier,
    quickAmounts: game.quickAmounts,
    numbers: game.numbers,
  };
}

export function createApi({ pool, config, engine, realtime, log }) {
  const router = express.Router();
  const ctx = { pool, config, log };

  const apiLimiter = createRateLimiter({ windowMs: 60_000, max: 600 });
  const loginLimiter = createRateLimiter({ windowMs: 5 * 60_000, max: 10 });
  const registerLimiter = createRateLimiter({ windowMs: 60 * 60_000, max: 10 });
  const betLimiter = createRateLimiter({ windowMs: 10_000, max: 12 });
  const refillLimiter = createRateLimiter({ windowMs: 60_000, max: 5 });

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(rateLimit(apiLimiter, (req) => `ip:${req.ip}`));
  router.use(express.json({ limit: '8kb' }));
  // Submitted bets can never be modified or cancelled.
  router.all('/bets/:id', (req, res, next) => {
    if (req.method === 'GET') return next();
    next(new AppError('BET_IMMUTABLE', 'Submitted bets are locked and cannot be changed or cancelled.', 405));
  });

  router.use(csrfGuard);
  router.use(async (req, res, next) => {
    const s = await loadSessionUser(pool, config, req);
    if (s) {
      req.user = s.user;
      req.sessionToken = s.token;
      req.sessionTokenHash = s.tokenHash;
    }
    next();
  });
  const requireAuth = (req, res, next) => (req.user ? next() : next(new AppError('UNAUTHORIZED', 'Please sign in.', 401)));

  const setSessionCookie = (res, token, expiresAt) => {
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/', expires: expiresAt,
    });
  };

  // ------------------------------------------------------------- auth --

  router.post('/auth/login',
    rateLimit(loginLimiter, (req) => `login:${req.ip}`, 'Too many sign-in attempts. Try again in a few minutes.'),
    async (req, res) => {
      const { username, password } = req.body ?? {};
      if (typeof username !== 'string' || typeof password !== 'string' || !username || !password || password.length > 200) {
        throw new AppError('INVALID_CREDENTIALS', 'Enter your username and password.', 400);
      }
      const { rows: [user] } = await pool.query('SELECT * FROM users WHERE lower(username) = lower($1)', [username.slice(0, 40)]);
      const ok = user && !user.is_bot ? await verifyPassword(password, user.password_hash) : await burnPasswordCheck(password);
      if (!ok) {
        auditAsync(pool, { action: 'LOGIN_FAILED', userId: user?.id ?? null, ip: req.ip, details: { username: username.slice(0, 40) } }, log);
        throw new AppError('INVALID_CREDENTIALS', 'Incorrect username or password.', 401);
      }
      const { token, expiresAt } = await createSession(pool, user.id, {
        ttlMs: config.sessionTtlMs, ip: req.ip, userAgent: req.headers['user-agent'],
      });
      await pool.query('UPDATE users SET last_login_at = clock_timestamp() WHERE id = $1', [user.id]);
      await audit(pool, { action: 'LOGIN', userId: user.id, ip: req.ip });
      setSessionCookie(res, token, expiresAt);
      res.json({ user: userView(user) });
    });

  router.post('/auth/register',
    rateLimit(registerLimiter, (req) => `register:${req.ip}`, 'Too many accounts created from this network. Try later.'),
    async (req, res) => {
      const input = validateRegistration(req.body ?? {});
      const user = await createUser(pool, { ...input, startingPoints: config.startingPoints, ip: req.ip });
      const { token, expiresAt } = await createSession(pool, user.id, {
        ttlMs: config.sessionTtlMs, ip: req.ip, userAgent: req.headers['user-agent'],
      });
      setSessionCookie(res, token, expiresAt);
      res.status(201).json({ user: userView(user) });
    });

  router.post('/auth/logout', async (req, res) => {
    if (req.sessionToken) {
      await destroySession(pool, req.sessionToken);
      realtime.closeSession(req.sessionTokenHash);
      await audit(pool, { action: 'LOGOUT', userId: req.user.id, ip: req.ip });
    }
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  // --------------------------------------------------------- account --

  router.get('/me', requireAuth, async (req, res) => {
    res.json({ user: userView(req.user), stats: await getUserStats(pool, req.user.id) });
  });

  router.get('/ledger', requireAuth, async (req, res) => {
    const limit = clampInt(req.query.limit, 50, 1, 200);
    const entries = await listLedger(pool, req.user.id, { limit, before: optId(req.query.before) });
    res.json({ entries, balance: req.user.balance, hasMore: entries.length === limit });
  });

  router.post('/points/refill',
    requireAuth,
    rateLimit(refillLimiter, (req) => `refill:${req.user.id}`),
    async (req, res) => {
      const entry = await refillPoints(pool, req.user.id, {
        amount: config.refillPoints, minBet: config.game.minBet, cooldownMs: config.refillCooldownMs, ip: req.ip,
      });
      realtime.sendBalance(req.user.id, entry.balance_after);
      res.json({ entry: ledgerView(entry), balance: entry.balance_after });
    });

  // ------------------------------------------------------------ game --

  router.get('/game/state', requireAuth, async (req, res) => {
    res.json(await realtime.buildSnapshot(req.user.id));
  });

  router.post('/bets',
    requireAuth,
    rateLimit(betLimiter, (req) => `bet:${req.user.id}`, 'You are placing bets too quickly.'),
    async (req, res) => {
      const result = await placeBet(ctx, { userId: req.user.id, ip: req.ip, body: req.body });
      if (!result.replayed) {
        realtime.poolChanged(result.ticket.roundId);
        realtime.sendRoundBets(req.user.id, result.ticket.roundId, result.balance);
      }
      res.status(result.replayed ? 200 : 201).json(result);
    });

  router.get('/bets', requireAuth, async (req, res) => {
    const limit = clampInt(req.query.limit, 50, 1, 200);
    const status = ['PENDING', 'WON', 'LOST'].includes(req.query.status) ? req.query.status : null;
    const bets = await listUserBets(pool, req.user.id, { limit, before: optId(req.query.before), status });
    res.json({ bets, hasMore: bets.length === limit, stats: await getUserStats(pool, req.user.id) });
  });

  router.get('/rounds', requireAuth, async (req, res) => {
    const limit = clampInt(req.query.limit, 25, 1, 100);
    const rounds = await listRoundsWithUser(pool, req.user.id, { limit, before: optId(req.query.before) });
    res.json({ rounds, hasMore: rounds.length === limit });
  });

  router.get('/rounds/stats', requireAuth, async (req, res) => {
    res.json(await numberFrequency(pool, clampInt(req.query.sample, 100, 10, 1000)));
  });

  router.get('/rounds/:id', requireAuth, async (req, res) => {
    const id = optId(req.params.id);
    const round = id && (await getRound(pool, id));
    if (!round) throw new AppError('ROUND_NOT_FOUND', 'Round not found.', 404);
    const [myBets, poolStats] = await Promise.all([
      listRoundBetsForUser(pool, req.user.id, id),
      getRoundPool(pool, id),
    ]);
    res.json({ round: roundView(round), myBets, pool: poolStats });
  });

  router.get('/health', async (req, res) => {
    await pool.query('SELECT 1');
    res.json({ ok: true, round: engine.snapshot().round?.id ?? null, serverNow: engine.now() });
  });

  router.use((req, res, next) => next(new AppError('NOT_FOUND', 'Not found.', 404)));

  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
      return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Malformed request body.' } });
    }
    log.error(`${req.method} ${req.originalUrl} failed: ${err.stack || err.message}`);
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } });
  });

  return router;
}
