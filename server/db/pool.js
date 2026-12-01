import pg from 'pg';
import { createLogger } from '../lib/logger.js';

const log = createLogger('db');

// BIGINT (int8) and NUMERIC come back as strings by default. Points never
// approach 2^53, so parse int8 to a JS number for convenience.
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export function createPool(databaseUrl, opts = {}) {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: opts.max ?? 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: opts.applicationName ?? 'luckyspin',
  });
  pool.on('error', (err) => log.error('idle client error', err.message));
  return pool;
}

// Run fn inside a transaction. Retries on serialization failures/deadlocks.
export async function withTransaction(pool, fn, { retries = 3 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      const retryable = err && (err.code === '40001' || err.code === '40P01');
      if (retryable && attempt < retries) {
        await new Promise((r) => setTimeout(r, 10 + Math.random() * 40 * (attempt + 1)));
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
