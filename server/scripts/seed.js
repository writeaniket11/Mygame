// Creates sample accounts with simulated points for development testing.
import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { migrate } from '../db/migrate.js';
import { createUser } from '../services/users.js';
import { ensureAdminFromEnv } from '../admin/service.js';

export const SAMPLE_ACCOUNTS = [
  { username: 'demo', displayName: 'Demo Player', password: 'demo1234', startingPoints: 10_000 },
  { username: 'alice', displayName: 'Alice', password: 'alice1234', startingPoints: 25_000 },
  { username: 'bob', displayName: 'Bob', password: 'bob12345', startingPoints: 5_000 },
  { username: 'lowbalance', displayName: 'Low Balance', password: 'lowbal1234', startingPoints: 120 },
];

const config = loadConfig();
if (!config.migrationUrl || /^(0|false|no|off)$/i.test(process.env.SEED_SAMPLE_ACCOUNTS ?? '')) {
  console.log('[seed] skipped (no database configured or SEED_SAMPLE_ACCOUNTS=false)');
  process.exit(0);
}
const pool = createPool(config.migrationUrl, { max: 2 });
try {
  await migrate(pool, { log: { info: (m) => console.log(`[seed] ${m}`) } });
  for (const acct of SAMPLE_ACCOUNTS) {
    try {
      await createUser(pool, acct);
      console.log(`[seed] created ${acct.username.padEnd(11)} password: ${acct.password.padEnd(11)} points: ${acct.startingPoints}`);
    } catch (err) {
      if (err.code === 'USERNAME_TAKEN') console.log(`[seed] ${acct.username} already exists – skipped`);
      else throw err;
    }
  }
  await ensureAdminFromEnv(pool, config, { info: (m) => console.log(`[seed] ${m}`), error: (m) => console.error(`[seed] ${m}`) });
  console.log('[seed] done. Simulated bot players are created automatically when the server starts (SIM_BOTS).');
} catch (err) {
  console.error(`[seed] ${err.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
