// Applies database migrations. Uses the direct (non-pooled) connection when
// one is configured, since migrations hold a session-level advisory lock.
//   --reset          drop and recreate the schema (development only)
//   --if-configured  exit quietly when no database is configured (CI/Vercel builds)
import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { migrate } from '../db/migrate.js';

const config = loadConfig();
if (!config.migrationUrl) {
  const msg = '[migrate] no database configured (DATABASE_URL / POSTGRES_URL) – skipping migrations';
  if (process.argv.includes('--if-configured')) {
    console.warn(`${msg}. Connect a Postgres database to the project and redeploy.`);
    process.exit(0);
  }
  console.error(msg);
  process.exit(1);
}
const pool = createPool(config.migrationUrl, { max: 2 });
const reset = process.argv.includes('--reset');
try {
  await migrate(pool, { reset, log: { info: (m) => console.log(`[migrate] ${m}`) } });
  console.log('[migrate] database is up to date');
} catch (err) {
  console.error(`[migrate] ${err.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
