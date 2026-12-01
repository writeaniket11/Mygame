// Server-authoritative round scheduler.
//
//   OPEN (betting) --[betting_closes_at = ends_at - 10s]--> LOCKED
//   LOCKED --[ends_at: countdown hits zero, CSPRNG draws 0-9]--> SPINNING
//   SPINNING --[spin_ends_at]--> RESULT_DECLARED --[settle bets + ledger]--> SETTLED
//   SETTLED --[result display pause]--> next round OPEN
//
// Each step reads the authoritative state from the database and performs
// the single transition that is due, so the engine resumes correctly after
// a restart. A Postgres advisory lock guarantees one active scheduler per
// database; extra instances wait on standby.
import { EventEmitter } from 'node:events';
import { DbClock } from './clock.js';
import { advanceOnce, secureRng } from './advance.js';
import { getActiveRound, listSettledRounds, roundView } from './rounds.js';
import { createLogger } from '../lib/logger.js';

const SCHEDULER_LOCK_KEY = 727200;

export class RoundEngine extends EventEmitter {
  constructor({ pool, config, log = createLogger('engine'), rng = secureRng }) {
    super();
    this.pool = pool;
    this.config = config;
    this.game = config.game;
    this.log = log;
    this.rng = rng;
    this.clock = new DbClock(pool);
    this.current = null; // raw row of the active (or last settled) round
    this.recent = []; // last settled rounds (raw rows), newest first
    this.running = false;
    this.busy = false;
    this.timer = null;
  }

  // Takes the single-scheduler lock and starts scheduling. If another
  // instance holds the lock (e.g. the old instance during a zero-downtime
  // redeploy), this one stands by and takes over as soon as the lock frees,
  // while the rest of the server keeps serving requests.
  async start({ standbyRetryMs = 2_000 } = {}) {
    this.stopped = false;
    await this.clock.sync();
    if (await this.tryAcquireLock()) return this.begin();
    this.standby = true;
    this.log.warn('another scheduler holds the lock – standing by to take over');
    const retry = async () => {
      if (this.stopped) return;
      try {
        if (await this.tryAcquireLock()) {
          this.standby = false;
          this.log.info('scheduler lock acquired – taking over');
          await this.begin();
          return;
        }
      } catch (err) {
        this.log.warn(`scheduler lock check failed: ${err.message}`);
      }
      this.standbyTimer = setTimeout(retry, standbyRetryMs);
      this.standbyTimer.unref?.();
    };
    this.standbyTimer = setTimeout(retry, standbyRetryMs);
    this.standbyTimer.unref?.();
  }

  async tryAcquireLock() {
    const client = await this.pool.connect();
    let ok = false;
    try {
      const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [SCHEDULER_LOCK_KEY]);
      ok = rows[0].ok;
    } finally {
      if (ok) {
        this.lockClient = client;
        client.on('error', (err) => this.log.error(`scheduler lock connection error: ${err.message}`));
      } else {
        client.release();
      }
    }
    return ok;
  }

  async begin() {
    if (this.stopped) return;
    this.recent = await listSettledRounds(this.pool, { limit: 30 });
    this.current = (await getActiveRound(this.pool)) ?? this.recent[0] ?? null;
    this.running = true;
    this.clockTimer = setInterval(() => {
      this.clock.sync().catch((err) => this.log.warn(`clock sync failed: ${err.message}`));
    }, 30_000);
    this.clockTimer.unref?.();
    this.log.info(`scheduler started (db clock offset ${this.clock.offset.toFixed(1)}ms)`);
    this.schedule(0);
  }

  async stop() {
    this.stopped = true;
    this.running = false;
    clearTimeout(this.timer);
    clearTimeout(this.standbyTimer);
    clearInterval(this.clockTimer);
    // let an in-flight step finish so we never abandon a half-applied transition
    for (let i = 0; this.busy && i < 100; i++) await new Promise((r) => setTimeout(r, 20));
    if (this.lockClient) {
      await this.lockClient.query('SELECT pg_advisory_unlock($1)', [SCHEDULER_LOCK_KEY]).catch(() => {});
      this.lockClient.release();
      this.lockClient = null;
    }
  }

  now() {
    return this.clock.now();
  }

  schedule(delayMs) {
    clearTimeout(this.timer);
    if (!this.running) return;
    this.timer = setTimeout(() => this.run(), Math.max(0, Math.min(delayMs, 2_147_000_000)));
  }

  async run() {
    if (!this.running || this.busy) return;
    this.busy = true;
    let next = 1_000;
    try {
      next = await this.step();
    } catch (err) {
      this.log.error(`step failed: ${err.stack || err.message}`);
      next = 1_000;
    } finally {
      this.busy = false;
    }
    this.schedule(next);
  }

  // Performs at most one due transition; returns ms until the next check.
  async step() {
    const { event, waitMs, round } = await advanceOnce(this.pool, this.game, { rng: this.rng, now: this.now() });
    if (round) this.current = round;
    if (event) {
      const view = roundView(event.row);
      this.log.info(`round #${event.row.id} ${event.type}${event.type === 'RESULT_DECLARED' ? ` (winning number ${event.row.winning_number})` : ''}`);
      if (event.type === 'SETTLED') {
        this.recent = [event.row, ...this.recent.filter((r) => r.id !== event.row.id)].slice(0, 30);
      }
      this.emit('round', { type: event.type, round: view });
      if (event.type === 'SETTLED') this.emit('settled', { round: view, results: event.results });
    }
    return waitMs;
  }

  snapshot() {
    return {
      round: roundView(this.current),
      recent: this.recent.slice(0, 20).map(roundView),
    };
  }
}
