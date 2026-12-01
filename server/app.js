// Composes the backend: database, scheduler, bots, API and realtime hub.
// The Next.js frontend is attached separately in index.js so tests can run
// the backend without building the UI.
import http from 'node:http';
import express from 'express';
import { createPool } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { RoundEngine } from './game/engine.js';
import { BotManager } from './game/bots.js';
import { createExpressApi } from './http/api.js';
import { loadSessionUser } from './http/handlers.js';
import { createMemoryLimiter } from './http/rateLimit.js';
import { createRealtime } from './http/realtime.js';
import { securityHeaders } from './http/security.js';
import { purgeExpiredSessions } from './services/sessions.js';
import { createLogger } from './lib/logger.js';
import { ensureAdminFromEnv } from './admin/service.js';

const PROTECTED_PAGES = ['/play', '/bets', '/history', '/points', '/rules', '/profile'];
const AUTH_PAGES = ['/login', '/register'];
const isAdminPage = (p) => (p === '/admin' || p.startsWith('/admin/')) && p !== '/admin/login';
const matches = (pathname, list) => list.some((p) => pathname === p || pathname.startsWith(`${p}/`));

export async function createBackend(config, { nextHandler = null, nextUpgrade = null, startEngine = true } = {}) {
  const log = createLogger('server');
  const pool = createPool(config.databaseUrl);
  await migrate(pool, { log: { info: (m) => log.info(m) } });
  await ensureAdminFromEnv(pool, config, log);

  const engine = new RoundEngine({ pool, config });
  const realtime = createRealtime({ pool, config, engine });
  const bots = new BotManager({
    pool, config, engine,
    onBet: ({ roundId }) => realtime.poolChanged(roundId),
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(securityHeaders);
  app.use('/api', createExpressApi({ pool, config, engine, realtime, log: createLogger('api'), limiter: createMemoryLimiter() }));

  // Server-side page guard: protected pages require a valid session.
  app.use(async (req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/_next') || req.path.includes('.')) return next();
    const needsAuth = req.path === '/' || matches(req.path, PROTECTED_PAGES);
    const isAuthPage = matches(req.path, AUTH_PAGES);
    const adminPage = isAdminPage(req.path);
    if (!needsAuth && !isAuthPage && !adminPage && req.path !== '/admin/login') return next();
    try {
      const session = await loadSessionUser(pool, config, req.headers.cookie);
      const isAdmin = Boolean(session?.user.is_admin);
      if (adminPage && !isAdmin) return res.redirect(302, `/admin/login?next=${encodeURIComponent(req.originalUrl)}`);
      if (req.path === '/admin/login' && isAdmin) return res.redirect(302, '/admin');
      if (isAdmin && (needsAuth || isAuthPage)) return res.redirect(302, '/admin');
      if (req.path === '/') return res.redirect(302, session ? '/play' : '/login');
      if (needsAuth && !session) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
      if (isAuthPage && session) return res.redirect(302, '/play');
    } catch (err) {
      return next(err);
    }
    next();
  });

  if (nextHandler) app.use((req, res) => nextHandler(req, res));

  const server = http.createServer(app);
  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/ws') return realtime.handleUpgrade(req, socket, head);
    if (nextUpgrade) return nextUpgrade(req, socket, head);
    socket.destroy();
  });

  const sessionSweep = setInterval(() => purgeExpiredSessions(pool).catch(() => {}), 15 * 60_000);
  sessionSweep.unref?.();

  if (startEngine) {
    await engine.start();
    await bots.start();
  }

  async function close() {
    clearInterval(sessionSweep);
    bots.stop();
    await engine.stop();
    realtime.close();
    await new Promise((resolve) => server.close(() => resolve()));
    await pool.end();
  }

  return { app, server, pool, engine, realtime, bots, close };
}
