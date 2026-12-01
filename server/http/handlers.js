// Transport-agnostic JSON API. The same handler serves the self-hosted
// Express server and Vercel's serverless route handler, so both deployment
// modes enforce identical rules.
//
//   handle({ method, path, query, headers, body, bodyError, ip })
//     -> { status, body, cookies: [cookieString] }
import { AppError } from '../lib/errors.js';
import { serializeCookie } from '../lib/cookies.js';
import { burnPasswordCheck, verifyPassword } from '../lib/passwords.js';
import { SESSION_COOKIE, createSession, destroySession, parseCookies, resolveSession } from '../services/sessions.js';
import { createUser, getUser, getUserStats, refillPoints, userView, validateRegistration } from '../services/users.js';
import { ledgerView, listLedger } from '../services/ledger.js';
import { audit, auditAsync } from '../services/audit.js';
import { listRoundBetsForUser, listUserBets, placeBet } from '../game/bets.js';
import { getRound, getRoundPool, listRoundsWithUser, numberFrequency, roundView } from '../game/rounds.js';
import { buildSnapshot } from '../game/snapshot.js';
import { createMemoryLimiter } from './rateLimit.js';

const clampInt = (v, def, min, max) => {
  const n = Number(v);
  return v !== null && v !== undefined && v !== '' && Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : def;
};
const optId = (v) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export async function loadSessionUser(pool, config, cookieHeader) {
  const token = parseCookies(cookieHeader)[SESSION_COOKIE];
  if (!token) return null;
  const session = await resolveSession(pool, token, { ttlMs: config.sessionTtlMs });
  if (!session) return null;
  const user = await getUser(pool, session.userId);
  if (!user || user.is_bot) return null;
  return { user, token, tokenHash: session.tokenHash };
}

function sameOrigin(headers) {
  const origin = headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === (headers['x-forwarded-host'] || headers.host);
  } catch {
    return false;
  }
}

const LIMITS = {
  login: { windowMs: 5 * 60_000, max: 10, message: 'Too many sign-in attempts. Try again in a few minutes.' },
  register: { windowMs: 60 * 60_000, max: 10, message: 'Too many accounts created from this network. Try later.' },
  bet: { windowMs: 10_000, max: 12, message: 'You are placing bets too quickly.' },
  refill: { windowMs: 60_000, max: 5, message: 'Too many refill attempts.' },
};

/**
 * @param {object} opts
 * @param {import('pg').Pool} opts.pool
 * @param {object} opts.config
 * @param {object} opts.limiter  limiter for sensitive endpoints (memory or database)
 * @param {object} [opts.hooks]  { beforeState, onBetPlaced, onBalance, onLogout, health }
 */
export function createApiHandler({ pool, config, log, limiter, hooks = {} }) {
  const general = createMemoryLimiter(); // best-effort flood guard per process
  const routes = [];
  const add = (method, pattern, fn, { auth = true, limit } = {}) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, fn, auth, limit });
  };

  const limited = async (name, key) => {
    const { windowMs, max, message } = LIMITS[name];
    const r = await limiter.take(`${name}:${key}`, windowMs, max);
    if (!r.ok) throw new AppError('RATE_LIMITED', message, 429, { retryAfterMs: Math.round(r.retryAfterMs) });
  };

  const sessionCookie = (token, expiresAt) => serializeCookie(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/', expires: expiresAt,
  });

  // ------------------------------------------------------------- auth --

  add('POST', '/auth/login', async (req) => {
    await limited('login', req.ip);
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
    return { body: { user: userView(user) }, cookies: [sessionCookie(token, expiresAt)] };
  }, { auth: false });

  add('POST', '/auth/register', async (req) => {
    await limited('register', req.ip);
    const input = validateRegistration(req.body ?? {});
    const user = await createUser(pool, { ...input, startingPoints: config.startingPoints, ip: req.ip });
    const { token, expiresAt } = await createSession(pool, user.id, {
      ttlMs: config.sessionTtlMs, ip: req.ip, userAgent: req.headers['user-agent'],
    });
    return { status: 201, body: { user: userView(user) }, cookies: [sessionCookie(token, expiresAt)] };
  }, { auth: false });

  add('POST', '/auth/logout', async (req) => {
    if (req.session) {
      await destroySession(pool, req.session.token);
      hooks.onLogout?.(req.session.tokenHash);
      await audit(pool, { action: 'LOGOUT', userId: req.user.id, ip: req.ip });
    }
    return {
      body: { ok: true },
      cookies: [serializeCookie(SESSION_COOKIE, '', { path: '/', expires: new Date(0), httpOnly: true, sameSite: 'lax', secure: config.cookieSecure })],
    };
  }, { auth: false });

  // --------------------------------------------------------- account --

  add('GET', '/me', async (req) => ({ body: { user: userView(req.user), stats: await getUserStats(pool, req.user.id) } }));

  add('GET', '/ledger', async (req) => {
    const limit = clampInt(req.query.get('limit'), 50, 1, 200);
    const entries = await listLedger(pool, req.user.id, { limit, before: optId(req.query.get('before')) });
    return { body: { entries, balance: req.user.balance, hasMore: entries.length === limit } };
  });

  add('POST', '/points/refill', async (req) => {
    await limited('refill', req.user.id);
    const entry = await refillPoints(pool, req.user.id, {
      amount: config.refillPoints, minBet: config.game.minBet, cooldownMs: config.refillCooldownMs, ip: req.ip,
    });
    hooks.onBalance?.(req.user.id, entry.balance_after);
    return { body: { entry: ledgerView(entry), balance: entry.balance_after } };
  });

  // ------------------------------------------------------------ game --

  add('GET', '/game/state', async (req) => {
    await hooks.beforeState?.();
    return { body: await buildSnapshot(pool, config, req.user.id) };
  });

  add('POST', '/bets', async (req) => {
    await limited('bet', req.user.id);
    const result = await placeBet({ pool, config, log }, { userId: req.user.id, ip: req.ip, body: req.body });
    if (!result.replayed) hooks.onBetPlaced?.(req.user.id, result);
    return { status: result.replayed ? 200 : 201, body: result };
  });

  add('GET', '/bets', async (req) => {
    const limit = clampInt(req.query.get('limit'), 50, 1, 200);
    const s = req.query.get('status');
    const status = ['PENDING', 'WON', 'LOST'].includes(s) ? s : null;
    const bets = await listUserBets(pool, req.user.id, { limit, before: optId(req.query.get('before')), status });
    return { body: { bets, hasMore: bets.length === limit, stats: await getUserStats(pool, req.user.id) } };
  });

  add('GET', '/rounds', async (req) => {
    const limit = clampInt(req.query.get('limit'), 25, 1, 100);
    const rounds = await listRoundsWithUser(pool, req.user.id, { limit, before: optId(req.query.get('before')) });
    return { body: { rounds, hasMore: rounds.length === limit } };
  });

  add('GET', '/rounds/stats', async (req) => ({
    body: await numberFrequency(pool, clampInt(req.query.get('sample'), 100, 10, 1000)),
  }));

  add('GET', '/rounds/:id', async (req) => {
    const id = optId(req.params.id);
    const round = id && (await getRound(pool, id));
    if (!round) throw new AppError('ROUND_NOT_FOUND', 'Round not found.', 404);
    const [myBets, poolStats] = await Promise.all([listRoundBetsForUser(pool, req.user.id, id), getRoundPool(pool, id)]);
    return { body: { round: roundView(round), myBets, pool: poolStats } };
  });

  add('GET', '/health', async () => {
    await pool.query('SELECT 1');
    return { body: { ok: true, ...(await hooks.health?.()) } };
  }, { auth: false });

  // ---------------------------------------------------------- dispatch --

  return async function handle(req) {
    const headers = req.headers;
    try {
      const g = await general.take(`ip:${req.ip}`, 60_000, 600);
      if (!g.ok) throw new AppError('RATE_LIMITED', 'Too many requests – please slow down.', 429);

      // Submitted bets can never be modified or cancelled.
      if (/^\/bets\/[^/]+$/.test(req.path) && req.method !== 'GET') {
        throw new AppError('BET_IMMUTABLE', 'Submitted bets are locked and cannot be changed or cancelled.', 405);
      }

      // CSRF: state-changing calls must be same-origin JSON.
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        if (!sameOrigin(headers)) throw new AppError('BAD_ORIGIN', 'Cross-origin request rejected.', 403);
        if (!/^application\/json\b/i.test(headers['content-type'] || '')) {
          throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'Requests must be JSON.', 415);
        }
        if (req.bodyError) throw new AppError('INVALID_REQUEST', 'Malformed request body.', 400);
      }

      let match = null;
      let route = null;
      for (const r of routes) {
        if (r.method !== req.method) continue;
        match = r.re.exec(req.path);
        if (match) { route = r; break; }
      }
      if (!route) throw new AppError('NOT_FOUND', 'Not found.', 404);
      const params = Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(match[i + 1])]));

      const s = await loadSessionUser(pool, config, headers.cookie);
      const ctx = { ...req, params, user: s?.user ?? null, session: s };
      if (route.auth && !ctx.user) throw new AppError('UNAUTHORIZED', 'Please sign in.', 401);

      const out = await route.fn(ctx);
      return { status: out.status ?? 200, body: out.body, cookies: out.cookies ?? [] };
    } catch (err) {
      if (err instanceof AppError) {
        return { status: err.status, body: { error: { code: err.code, message: err.message, details: err.details } }, cookies: [] };
      }
      log?.error?.(`${req.method} /api${req.path} failed: ${err.stack || err.message}`);
      return { status: 500, body: { error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } }, cookies: [] };
    }
  };
}
