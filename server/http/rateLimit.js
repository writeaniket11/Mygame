// In-memory fixed-window rate limiter (single-process deployment). Keys are
// typically "ip" or "user:<id>".
import { AppError } from '../lib/errors.js';

export function createRateLimiter({ windowMs, max }) {
  const hits = new Map();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, v] of hits) if (v.resetAt <= now) hits.delete(key);
  }, Math.max(windowMs, 10_000));
  sweep.unref?.();

  return {
    take(key) {
      const now = Date.now();
      let entry = hits.get(key);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      return { ok: entry.count <= max, retryAfterMs: entry.resetAt - now, remaining: Math.max(0, max - entry.count) };
    },
    reset(key) {
      hits.delete(key);
    },
  };
}

export function rateLimit(limiter, keyFn, message = 'Too many requests – please slow down.') {
  return (req, res, next) => {
    const key = keyFn(req);
    const r = limiter.take(key);
    if (!r.ok) {
      res.setHeader('Retry-After', Math.ceil(r.retryAfterMs / 1000));
      return next(new AppError('RATE_LIMITED', message, 429, { retryAfterMs: r.retryAfterMs }));
    }
    next();
  };
}
