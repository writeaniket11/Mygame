// Simulated participants. Bots are ordinary accounts flagged is_bot (they
// cannot sign in) that place bets through the exact same placeBet service,
// ledger and database guards as real players, so they also exercise the
// concurrency paths. Non-security randomness is fine here.
import { randomBytes, randomUUID } from 'node:crypto';
import { placeBet } from './bets.js';
import { createUser, refillPoints } from '../services/users.js';
import { createLogger } from '../lib/logger.js';

const BOT_NAMES = [
  'NeonFox', 'GoldRush', 'LuckyLuna', 'SpinDoctor', 'VelvetAce', 'NovaStar', 'CrimsonKoi', 'JadeTiger',
  'OrbitOwl', 'PixelPuma', 'MidnightSol', 'CobaltCrow', 'AmberJinx', 'ZenithZed', 'QuartzQueen', 'RubyRiot',
];
const AMOUNTS = [10, 20, 50, 50, 100, 100, 100, 150, 200, 200, 250, 300, 500, 1000];

export class BotManager {
  constructor({ pool, config, engine, onBet, log = createLogger('bots') }) {
    this.pool = pool;
    this.config = config;
    this.engine = engine;
    this.onBet = onBet;
    this.log = log;
    this.bots = [];
    this.timers = new Set();
    this.onRound = (evt) => { if (evt.type === 'OPEN') this.planRound(evt.round); };
  }

  async start() {
    if (this.config.simBots <= 0) return;
    const { rows } = await this.pool.query('SELECT id, username FROM users WHERE is_bot ORDER BY id');
    this.bots = rows;
    for (let i = this.bots.length; i < this.config.simBots; i++) {
      const name = BOT_NAMES[i % BOT_NAMES.length] + (i >= BOT_NAMES.length ? String(i) : '');
      try {
        const u = await createUser(this.pool, {
          username: `bot_${name.toLowerCase()}`.slice(0, 24), displayName: name,
          password: randomBytes(24).toString('base64url'), startingPoints: 20_000, isBot: true,
        });
        this.bots.push({ id: u.id, username: u.username });
      } catch (err) {
        this.log.warn(`could not create bot ${name}: ${err.message}`);
      }
    }
    this.bots = this.bots.slice(0, this.config.simBots);
    this.engine.on('round', this.onRound);
    const current = this.engine.snapshot().round;
    if (current?.status === 'OPEN') this.planRound(current);
    this.log.info(`${this.bots.length} simulated players active`);
  }

  stop() {
    this.engine.off('round', this.onRound);
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  planRound(round) {
    const now = this.engine.now();
    const windowStart = Math.max(now, round.startsAt) + 1_500;
    const windowEnd = round.bettingClosesAt - 1_500;
    if (windowEnd <= windowStart) return;
    for (const bot of this.bots) {
      if (Math.random() < 0.25) continue; // sits this round out
      const at = windowStart + Math.random() * (windowEnd - windowStart);
      const t = setTimeout(() => { this.timers.delete(t); this.botBet(bot, round.id); }, at - now);
      this.timers.add(t);
    }
  }

  async botBet(bot, roundId) {
    const count = 1 + Math.floor(Math.random() * 3);
    const numbers = new Set();
    while (numbers.size < count) numbers.add(Math.floor(Math.random() * 10));
    const bets = [...numbers].map((number) => ({
      number,
      amount: Math.min(this.config.game.maxBet, Math.max(this.config.game.minBet, AMOUNTS[Math.floor(Math.random() * AMOUNTS.length)])),
    }));
    try {
      await refillPoints(this.pool, bot.id, { amount: 20_000, minBet: 2_000, cooldownMs: 0 }).catch(() => {});
      const res = await placeBet({ pool: this.pool, config: this.config, log: this.log }, {
        userId: bot.id, body: { roundId, idempotencyKey: randomUUID(), bets },
      });
      this.onBet?.({ userId: bot.id, roundId, ticket: res.ticket });
    } catch (err) {
      if (err.code !== 'BETTING_CLOSED') this.log.debug(`bot ${bot.username} bet skipped: ${err.code || err.message}`);
    }
  }
}
