// Serverless entry (Vercel). There is no long-running process, so:
//   * the round state machine advances on demand: GET /api/game/state (the
//     endpoint every open client polls) applies whatever transitions are due.
//     Transitions are idempotent, time-gated database updates, so concurrent
//     instances are safe and the database clock stays the time authority;
//   * simulated players bet deterministically when their bet is due;
//   * rate limits are stored in Postgres so they hold across instances;
//   * live updates use polling instead of WebSockets.
import { loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { createApiHandler } from './http/handlers.js';
import { createDbLimiter } from './http/rateLimit.js';
import { advanceDue, dbNow } from './game/advance.js';
import { runDueBotBets } from './game/bots.js';
import { createLogger } from './lib/logger.js';

const log = createLogger('api');

function createInstance() {
  const config = loadConfig();
  if (!config.databaseUrl) {
    throw new Error('No database configured: set DATABASE_URL (or POSTGRES_URL) in the Vercel project settings.');
  }
  const pool = createPool(config.databaseUrl, { max: 4 });

  // At most one advance per instance at a time, and not more than every 250ms.
  let inflight = null;
  let lastRun = 0;
  const advance = () => {
    if (inflight) return inflight;
    if (Date.now() - lastRun < 250) return Promise.resolve();
    inflight = (async () => {
      try {
        const { round } = await advanceDue(pool, config.game);
        if (round?.status === 'OPEN') await runDueBotBets(pool, config, round, await dbNow(pool));
      } catch (err) {
        log.error(`advance failed: ${err.stack || err.message}`);
      } finally {
        lastRun = Date.now();
        inflight = null;
      }
    })();
    return inflight;
  };

  const handle = createApiHandler({
    pool, config, log,
    limiter: createDbLimiter(pool),
    hooks: {
      beforeState: advance,
      health: async () => ({ serverNow: await dbNow(pool), mode: 'serverless' }),
    },
  });

  return { config, pool, handle, advance };
}

let instance = null;
export function getServerless() {
  instance ??= createInstance();
  return instance;
}

function clientIp(request) {
  const h = request.headers;
  return h.get('x-real-ip') || h.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
}

// Adapts a Web Request (Next.js route handler) to the shared API handler.
export async function handleWebRequest(request) {
  let api;
  try {
    api = getServerless();
  } catch (err) {
    log.error(err.message);
    return Response.json({ error: { code: 'NOT_CONFIGURED', message: 'The game database is not configured yet.' } }, { status: 503 });
  }
  const url = new URL(request.url);
  const headers = Object.fromEntries([...request.headers.entries()].map(([k, v]) => [k.toLowerCase(), v]));
  let body;
  let bodyError = false;
  if (request.method !== 'GET' && request.method !== 'HEAD' && /^application\/json\b/i.test(headers['content-type'] || '')) {
    const text = await request.text();
    if (text.length > 8_192) bodyError = true;
    else if (text) {
      try { body = JSON.parse(text); } catch { bodyError = true; }
    }
  }
  const out = await api.handle({
    method: request.method,
    path: url.pathname.replace(/^\/api/, '') || '/',
    query: url.searchParams,
    headers,
    body,
    bodyError,
    ip: clientIp(request),
  });
  const res = Response.json(out.body, { status: out.status, headers: { 'Cache-Control': 'no-store' } });
  for (const c of out.cookies) res.headers.append('Set-Cookie', c);
  return res;
}
