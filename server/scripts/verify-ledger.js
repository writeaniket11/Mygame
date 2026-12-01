// Audits the points ledger: every balance must equal the sum of its ledger
// entries, every ticket must be debited exactly once for its total, and
// every winning bet credited exactly once.
import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { verifyLedger } from '../services/ledger.js';

const pool = createPool(loadConfig().databaseUrl, { max: 2 });
try {
  const r = await verifyLedger(pool);
  console.log(`[verify] users checked: ${r.users}`);
  for (const p of r.problems) console.log(`[verify] BALANCE MISMATCH user ${p.username}: balance=${p.balance} ledger=${p.ledger_sum}`);
  for (const p of r.ticketProblems) console.log(`[verify] TICKET MISMATCH ${p.transaction_id}`);
  for (const p of r.payoutProblems) console.log(`[verify] PAYOUT MISMATCH bet ${p.id}`);
  console.log(r.ok ? '[verify] ledger OK' : '[verify] ledger has problems');
  process.exitCode = r.ok ? 0 : 1;
} finally {
  await pool.end();
}
