// Rate limiters share one async interface: take(key, windowMs, max) ->
// { ok, retryAfterMs }. The memory limiter suits a single long-running
// process; the database limiter works across serverless instances.

export function createMemoryLimiter() {
  const hits = new Map();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, v] of hits) if (v.resetAt <= now) hits.delete(key);
  }, 30_000);
  sweep.unref?.();
  return {
    async take(key, windowMs, max) {
      const now = Date.now();
      const k = `${windowMs}:${key}`;
      let entry = hits.get(k);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowMs };
        hits.set(k, entry);
      }
      entry.count += 1;
      return { ok: entry.count <= max, retryAfterMs: entry.resetAt - now };
    },
  };
}

// Fixed-window counters in Postgres (table rate_limits, migration 002).
export function createDbLimiter(pool) {
  return {
    async take(key, windowMs, max) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO rate_limits (key, window_start, hits)
         VALUES ($1, to_timestamp(floor(extract(epoch FROM clock_timestamp()) * 1000 / $2) * $2 / 1000.0), 1)
         ON CONFLICT (key, window_start) DO UPDATE SET hits = rate_limits.hits + 1
         RETURNING hits,
           (extract(epoch FROM (window_start + $2 * interval '1 millisecond' - clock_timestamp())) * 1000)::float8 AS retry_ms`,
        [key.slice(0, 200), windowMs],
      );
      return { ok: r.hits <= max, retryAfterMs: Math.max(0, r.retry_ms) };
    },
  };
}

export async function purgeRateLimits(pool) {
  await pool.query(`DELETE FROM rate_limits WHERE window_start < clock_timestamp() - interval '1 day'`);
}
