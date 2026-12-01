// Express adapter for the shared API handler (self-hosted / long-running mode).
import express from 'express';
import { createApiHandler } from './handlers.js';

export function createExpressApi({ pool, config, engine, realtime, log, limiter }) {
  const handle = createApiHandler({
    pool, config, log, limiter,
    hooks: {
      onBetPlaced: (userId, result) => {
        realtime.poolChanged(result.ticket.roundId);
        realtime.sendRoundBets(userId, result.ticket.roundId, result.balance);
      },
      onBalance: (userId, balance) => realtime.sendBalance(userId, balance),
      onLogout: (tokenHash) => realtime.closeSession(tokenHash),
      onUserSuspended: (userId) => realtime.closeUser(userId),
      health: () => ({ round: engine.snapshot().round?.id ?? null, serverNow: engine.now(), mode: 'server' }),
    },
  });

  const router = express.Router();
  const json = express.json({ limit: '8kb' });
  router.use((req, res, next) => json(req, res, (err) => {
    if (err) req.bodyError = true;
    next();
  }));
  router.use(async (req, res) => {
    const out = await handle({
      method: req.method,
      path: req.path,
      query: new URLSearchParams(req.originalUrl.split('?')[1] ?? ''),
      headers: req.headers,
      body: req.body,
      bodyError: Boolean(req.bodyError),
      ip: req.ip,
    });
    res.setHeader('Cache-Control', 'no-store');
    for (const c of out.cookies) res.append('Set-Cookie', c);
    res.status(out.status).json(out.body);
  });
  return router;
}
