// Server-authoritative round scheduler.
//
//   OPEN (betting) --[betting_closes_at = ends_at - 10s]--> LOCKED
//   LOCKED --[ends_at: countdown hits zero, CSPRNG draws 0-9]--> SPINNING
//   SPINNING --[spin_ends_at]--> RESULT_DECLARED --[settle bets + ledger]--> SETTLED
//   SETTLED --[result display pause]--> next round OPEN
//
// Each step reads the authoritative state from the database and performs
// the single transition that is due, so the engine resumes correctly after
// a restart. A Postgres advisory lock guarantees one scheduler per database.
import { EventEmitter } from 'node:events';
import { randomInt } from 'node:crypto';
import { DbClock } from './clock.js';
import {
  createRound, declareResult, getActiveRound, getLastSettledRound, listSettledRounds,
  lockRound, roundView, settleRound, startSpin,
} from './rounds.js';
import { createLogger } from '../lib/logger.js';

const SCHEDULER_LOCK_KEY = 727200;

export class RoundEngine extends EventEmitter {
  constructor({ pool, config, log = createLogger('engine'), rng = (n) => randomInt(0, n) }) {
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

  async start() {
    await this.clock.sync();
    this.lockClient = await this.pool.connect();
    const { rows } = await this.lockClient.query('SELECT pg_try_advisory_lock($1) AS ok', [SCHEDULER_LOCK_KEY]);
    if (!rows[0].ok) {
      this.lockClient.release();
      this.lockClient = null;
      throw new Error('Another LuckySpin round scheduler is already running against this database.');
    }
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
    this.running = false;
    clearTimeout(this.timer);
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
    const now = this.now();
    const round = await getActiveRound(this.pool);

    if (!round) {
      const last = this.recent[0] ?? (await getLastSettledRound(this.pool));
      if (last?.settled_at) {
        const wait = last.settled_at.getTime() + this.game.resultDisplayMs - now;
        if (wait > 5) return wait;
      }
      const created = await createRound(this.pool, this.game);
      if (!created) return 50;
      this.current = created;
      this.log.info(`round #${created.id} OPEN`);
      this.emit('round', { type: 'OPEN', round: roundView(created) });
      return created.betting_closes_at.getTime() - this.now();
    }

    this.current = round;
    switch (round.status) {
      case 'OPEN': {
        const wait = round.betting_closes_at.getTime() - now;
        if (wait > 0) return wait + 2;
        const locked = await lockRound(this.pool, round.id);
        if (!locked) return 20; // database clock not quite there yet
        this.current = locked;
        this.log.info(`round #${round.id} LOCKED (betting closed)`);
        this.emit('round', { type: 'LOCKED', round: roundView(locked) });
        return locked.ends_at.getTime() - this.now();
      }
      case 'LOCKED': {
        const wait = round.ends_at.getTime() - now;
        if (wait > 0) return wait + 2;
        const winningNumber = this.rng(10);
        const spinning = await startSpin(this.pool, round.id, winningNumber, this.game.spinDurationMs);
        if (!spinning) return 20;
        this.current = spinning;
        this.log.info(`round #${round.id} SPINNING`);
        this.emit('round', { type: 'SPINNING', round: roundView(spinning) });
        return spinning.spin_ends_at.getTime() - this.now();
      }
      case 'SPINNING': {
        const wait = round.spin_ends_at.getTime() - now;
        if (wait > 0) return wait + 2;
        const declared = await declareResult(this.pool, round.id);
        if (!declared) return 20;
        this.current = declared;
        this.log.info(`round #${round.id} RESULT ${declared.winning_number}`);
        this.emit('round', { type: 'RESULT_DECLARED', round: roundView(declared) });
        return 0;
      }
      case 'RESULT_DECLARED': {
        const { round: settled, results } = await settleRound(this.pool, round.id);
        this.current = settled;
        this.recent = [settled, ...this.recent.filter((r) => r.id !== settled.id)].slice(0, 30);
        this.log.info(`round #${round.id} SETTLED (${settled.total_players} players, ${settled.total_wagered} pts)`);
        this.emit('round', { type: 'SETTLED', round: roundView(settled) });
        this.emit('settled', { round: roundView(settled), results });
        return this.game.resultDisplayMs;
      }
      default:
        return 1_000;
    }
  }

  snapshot() {
    return {
      round: roundView(this.current),
      recent: this.recent.slice(0, 20).map(roundView),
    };
  }
}
