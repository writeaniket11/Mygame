import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { migrate } from '../db/migrate.js';

const config = loadConfig();
const pool = createPool(config.databaseUrl, { max: 2 });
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
