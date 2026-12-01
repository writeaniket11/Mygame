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
import { adjustPoints, setUserSuspended } from '../admin/service.js';
import { auditActions, listAudit, listRounds, listUsers, liveOverview, report, roundDetail, userDetail } from '../admin/queries.js';
import { verifyLedger } from '../services/ledger.js';

const TIME_ZONES = new Set(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []);
const safeTimeZone = (tz) => (typeof tz === 'string' && (tz === 'UTC' || TIME_ZONES.has(tz)) ? tz : 'UTC');
const parseDate = (v) => {
  if (!v) return null;
  const d = new Date(/^\d+$/.test(v) ? Number(v) : v);
  return Number.isNaN(d.getTime()) ? null : d;
};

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
  const session = await resolveSession(pool, token, { ttlMs: config.sessionTtlMs, adminTtlMs: config.adminSessionTtlMs });
  if (!session) return null;
  const user = await getUser(pool, session.userId);
  if (!user || user.is_bot || user.disabled_at) return null;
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
  adminLogin: { windowMs: 15 * 60_000, max: 5, message: 'Too many admin sign-in attempts. Try again in 15 minutes.' },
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
  // auth: true = signed-in player, admin: true = signed-in admin
  const add = (method, pattern, fn, { auth = true, admin = false } = {}) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, fn, auth: auth && !admin, admin });
  };

  const limited = async (name, key) => {
    const { windowMs, max, message } = LIMITS[name];
    const r = await limiter.take(`${name}:${key}`, windowMs, max);
    if (!r.ok) throw new AppError('RATE_LIMITED', message, 429, { retryAfterMs: Math.round(r.retryAfterMs) });
  };

  // Shared credential check for player and admin sign-in.
  async function checkCredentials(req, { forAdmin }) {
    let { username, password } = req.body ?? {};
    if (typeof username !== 'string' || typeof password !== 'string') {
      throw new AppError('INVALID_CREDENTIALS', 'Enter your username and password.', 400);
    }
    // phones often add a space after a word or a pasted value
    username = username.trim();
    if (forAdmin) password = password.trim();
    if (!username || !password || password.length > 200) {
      throw new AppError('INVALID_CREDENTIALS', 'Enter your username and password.', 400);
    }
    const { rows: [user] } = await pool.query('SELECT * FROM users WHERE lower(username) = lower($1)', [username.slice(0, 40)]);
    const eligible = user && !user.is_bot && (forAdmin ? user.is_admin : true);
    const ok = eligible ? await verifyPassword(password, user.password_hash) : await burnPasswordCheck(password);
    if (!ok) {
      auditAsync(pool, {
        action: forAdmin ? 'ADMIN_LOGIN_FAILED' : 'LOGIN_FAILED', userId: user?.id ?? null, ip: req.ip,
        details: { username: username.slice(0, 40) },
      }, log);
      throw new AppError('INVALID_CREDENTIALS', 'Incorrect username or password.', 401);
    }
    // the password was correct, so it is safe to say why access is refused
    if (user.disabled_at) throw new AppError('ACCOUNT_SUSPENDED', 'This account has been suspended.', 403);
    if (!forAdmin && user.is_admin) {
      throw new AppError('ADMIN_ACCOUNT', 'This is an admin account – sign in at /admin/login.', 403);
    }
    return user;
  }

  async function startSession(req, user) {
    const { token, expiresAt } = await createSession(pool, user.id, {
      ttlMs: user.is_admin ? config.adminSessionTtlMs : config.sessionTtlMs, ip: req.ip, userAgent: req.headers['user-agent'],
    });
    await pool.query('UPDATE users SET last_login_at = clock_timestamp() WHERE id = $1', [user.id]);
    await audit(pool, { action: user.is_admin ? 'ADMIN_LOGIN' : 'LOGIN', userId: user.id, ip: req.ip });
    return sessionCookie(token, expiresAt);
  }

  const sessionCookie = (token, expiresAt) => serializeCookie(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/', expires: expiresAt,
  });

  // ------------------------------------------------------------- auth --

  add('POST', '/auth/login', async (req) => {
    await limited('login', req.ip);
    const user = await checkCredentials(req, { forAdmin: false });
    return { body: { user: userView(user) }, cookies: [await startSession(req, user)] };
  }, { auth: false });

  add('POST', '/admin/login', async (req) => {
    await limited('adminLogin', req.ip);
    const user = await checkCredentials(req, { forAdmin: true });
    return { body: { user: userView(user) }, cookies: [await startSession(req, user)] };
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

  // ----------------------------------------------------------- admin --

  const includeBots = (req) => req.query.get('players') !== 'real';
  const adminLimit = (req, def, max) => clampInt(req.query.get('limit'), def, 1, max);

  add('GET', '/admin/me', async (req) => ({ body: { user: userView(req.user) } }), { admin: true });

  add('GET', '/admin/live', async (req) => {
    await hooks.beforeState?.(); // serverless: keep rounds moving while an admin watches
    const [live, { rows: [{ now }] }] = await Promise.all([
      liveOverview(pool, { includeBots: includeBots(req) }),
      pool.query(`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS now`),
    ]);
    return { body: { serverNow: now, config: { ...config.game }, includeBots: includeBots(req), ...live } };
  }, { admin: true });

  add('GET', '/admin/reports', async (req) => {
    const to = parseDate(req.query.get('to')) ?? new Date();
    const from = parseDate(req.query.get('from')) ?? new Date(to.getTime() - 86_400_000);
    if (from >= to) throw new AppError('INVALID_RANGE', 'The start of the range must be before the end.', 400);
    if (to - from > 400 * 86_400_000) throw new AppError('INVALID_RANGE', 'Choose a range of at most 400 days.', 400);
    const data = await report(pool, { from, to, includeBots: includeBots(req), timeZone: safeTimeZone(req.query.get('tz')) });
    return { body: data };
  }, { admin: true });

  add('GET', '/admin/rounds', async (req) => {
    const limit = adminLimit(req, 30, 100);
    const rounds = await listRounds(pool, { includeBots: includeBots(req), limit, before: optId(req.query.get('before')) });
    return { body: { rounds, hasMore: rounds.length === limit } };
  }, { admin: true });

  add('GET', '/admin/rounds/:id', async (req) => {
    const id = optId(req.params.id);
    const data = id && (await roundDetail(pool, id, { includeBots: includeBots(req) }));
    if (!data) throw new AppError('ROUND_NOT_FOUND', 'Round not found.', 404);
    return { body: data };
  }, { admin: true });

  add('GET', '/admin/users', async (req) => {
    const kinds = ['players', 'simulated', 'suspended', 'all'];
    const kind = kinds.includes(req.query.get('kind')) ? req.query.get('kind') : 'players';
    const q = (req.query.get('q') || '').trim().slice(0, 40);
    const limit = adminLimit(req, 30, 100);
    const offset = clampInt(req.query.get('offset'), 0, 0, 1_000_000);
    return { body: { ...(await listUsers(pool, { q, kind, limit, offset })), limit, offset } };
  }, { admin: true });

  add('GET', '/admin/users/:id', async (req) => {
    const data = optId(req.params.id) && (await userDetail(pool, optId(req.params.id)));
    if (!data) throw new AppError('NOT_FOUND', 'Player not found.', 404);
    return { body: data };
  }, { admin: true });

  add('POST', '/admin/users/:id/adjust', async (req) => {
    const userId = optId(req.params.id);
    if (!userId) throw new AppError('NOT_FOUND', 'Player not found.', 404);
    const { amount, reason, idempotencyKey } = req.body ?? {};
    const { entry, replayed } = await adjustPoints(pool, {
      adminId: req.user.id, userId, amount: Number(amount), reason, idempotencyKey, ip: req.ip,
    });
    if (!replayed) hooks.onBalance?.(userId, entry.balance_after);
    return { body: { entry: ledgerView(entry), balance: entry.balance_after, replayed } };
  }, { admin: true });

  add('POST', '/admin/users/:id/suspend', async (req) => {
    const userId = optId(req.params.id);
    if (!userId) throw new AppError('NOT_FOUND', 'Player not found.', 404);
    const suspended = req.body?.suspended === true;
    const user = await setUserSuspended(pool, { adminId: req.user.id, userId, suspended, reason: req.body?.reason, ip: req.ip });
    if (suspended) hooks.onUserSuspended?.(userId);
    return { body: { suspended: Boolean(user.disabled_at) } };
  }, { admin: true });

  add('GET', '/admin/audit', async (req) => {
    const limit = adminLimit(req, 50, 200);
    const action = (req.query.get('action') || '').slice(0, 60) || null;
    const [entries, actions] = await Promise.all([
      listAudit(pool, { action, limit, before: optId(req.query.get('before')) }),
      auditActions(pool),
    ]);
    return { body: { entries, actions, hasMore: entries.length === limit } };
  }, { admin: true });

  add('POST', '/admin/ledger/verify', async (req) => {
    const r = await verifyLedger(pool);
    await audit(pool, { action: 'ADMIN_LEDGER_VERIFIED', userId: req.user.id, ip: req.ip, details: { ok: r.ok, users: r.users } });
    return {
      body: {
        ok: r.ok, usersChecked: r.users,
        balanceMismatches: r.problems.length, ticketMismatches: r.ticketProblems.length, payoutMismatches: r.payoutProblems.length,
      },
    };
  }, { admin: true });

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
      if ((route.auth || route.admin) && !ctx.user) throw new AppError('UNAUTHORIZED', 'Please sign in.', 401);
      if (route.admin && !ctx.user.is_admin) throw new AppError('FORBIDDEN', 'Admin access only.', 403);
      if (route.auth && ctx.user.is_admin) throw new AppError('ADMIN_ACCOUNT', 'Admin accounts cannot use player features.', 403);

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
