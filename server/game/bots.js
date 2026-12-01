// Simulated participants. Bots are ordinary accounts flagged is_bot (they
// cannot sign in) that bet through the same placeBet service, ledger and
// database guards as real players.
//
// Each bot's bet for a round is derived deterministically from the round's
// random public id, and submitted with a deterministic idempotency key. That
// makes bot betting stateless: whichever process (or serverless instance)
// notices a bet is due submits it, and duplicates are harmless replays.
import { createHash, randomBytes } from 'node:crypto';
import { placeBet } from './bets.js';
import { createUser, refillPoints } from '../services/users.js';
import { createLogger } from '../lib/logger.js';

const BOT_NAMES = [
  'NeonFox', 'GoldRush', 'LuckyLuna', 'SpinDoctor', 'VelvetAce', 'NovaStar', 'CrimsonKoi', 'JadeTiger',
  'OrbitOwl', 'PixelPuma', 'MidnightSol', 'CobaltCrow', 'AmberJinx', 'ZenithZed', 'QuartzQueen', 'RubyRiot',
];
const AMOUNTS = [10, 20, 50, 50, 100, 100, 100, 150, 200, 200, 250, 300, 500, 1000];
const log = createLogger('bots');

let botCache = null; // per process: [{ id, username }]

export async function ensureBots(pool, count) {
  if (botCache && botCache.length >= count) return botCache.slice(0, count);
  const load = async () => (await pool.query('SELECT id, username FROM users WHERE is_bot ORDER BY id')).rows;
  let bots = await load();
  for (let i = bots.length; i < count; i++) {
    const name = BOT_NAMES[i % BOT_NAMES.length] + (i >= BOT_NAMES.length ? String(i) : '');
    try {
      await createUser(pool, {
        username: `bot_${name.toLowerCase()}`.slice(0, 24), displayName: name,
        password: randomBytes(24).toString('base64url'), startingPoints: 20_000, isBot: true,
      });
    } catch (err) {
      if (err.code !== 'USERNAME_TAKEN') log.warn(`could not create bot ${name}: ${err.message}`);
    }
  }
  if (bots.length < count) bots = await load();
  botCache = bots;
  return bots.slice(0, count);
}

const unit = (seed, i) => createHash('sha256').update(`${seed}:${i}`).digest().readUInt32BE(0) / 2 ** 32;

export function planBotBet(roundRow, botId, game) {
  const seed = `${roundRow.public_id}:${botId}`;
  if (unit(seed, 0) < 0.25) return null; // sits this round out
  const start = roundRow.starts_at.getTime() + 1_500;
  const end = roundRow.betting_closes_at.getTime() - 1_500;
  if (end <= start) return null;
  const count = 1 + Math.floor(unit(seed, 1) * 3);
  const numbers = [];
  for (let i = 0; numbers.length < count && i < 40; i++) {
    const n = Math.floor(unit(seed, 10 + i) * 10);
    if (!numbers.includes(n)) numbers.push(n);
  }
  return {
    at: start + unit(seed, 2) * (end - start),
    idempotencyKey: `bot-round-${roundRow.id}-user-${botId}`,
    bets: numbers.map((number, i) => ({
      number,
      amount: Math.min(game.maxBet, Math.max(game.minBet, AMOUNTS[Math.floor(unit(seed, 50 + i) * AMOUNTS.length)])),
    })),
  };
}

// Submits every bot bet that is due for an OPEN round. Returns placed tickets.
export async function runDueBotBets(pool, config, roundRow, nowMs) {
  if (config.simBots <= 0 || !roundRow || roundRow.status !== 'OPEN') return [];
  const bots = await ensureBots(pool, config.simBots);
  const due = bots
    .map((b) => ({ bot: b, plan: planBotBet(roundRow, b.id, config.game) }))
    .filter((x) => x.plan && x.plan.at <= nowMs);
  if (!due.length) return [];
  const { rows } = await pool.query(
    `SELECT u.id, u.balance, EXISTS (SELECT 1 FROM bet_tickets t WHERE t.round_id = $1 AND t.user_id = u.id) AS has_bet
     FROM users u WHERE u.id = ANY($2::bigint[])`,
    [roundRow.id, due.map((d) => d.bot.id)],
  );
  const state = new Map(rows.map((r) => [r.id, r]));
  const placed = [];
  for (const { bot, plan } of due) {
    const s = state.get(bot.id);
    if (!s || s.has_bet) continue;
    try {
      if (s.balance < 2_000) {
        await refillPoints(pool, bot.id, { amount: 20_000, minBet: 2_000, cooldownMs: 0 }).catch(() => {});
      }
      const res = await placeBet({ pool, config, log }, {
        userId: bot.id, body: { roundId: roundRow.id, idempotencyKey: plan.idempotencyKey, bets: plan.bets },
      });
      if (!res.replayed) placed.push(res.ticket);
    } catch (err) {
      if (err.code !== 'BETTING_CLOSED') log.debug(`bot ${bot.username} bet skipped: ${err.code || err.message}`);
    }
  }
  return placed;
}

// Long-running mode: checks for due bot bets once a second.
export class BotManager {
  constructor({ pool, config, engine, onBet }) {
    this.pool = pool;
    this.config = config;
    this.engine = engine;
    this.onBet = onBet;
    this.busy = false;
  }

  async start() {
    if (this.config.simBots <= 0) return;
    const bots = await ensureBots(this.pool, this.config.simBots);
    this.timer = setInterval(() => this.tick(), 1_000);
    this.timer.unref?.();
    log.info(`${bots.length} simulated players active`);
  }

  async tick() {
    const round = this.engine.current;
    if (this.busy || round?.status !== 'OPEN') return;
    this.busy = true;
    try {
      const placed = await runDueBotBets(this.pool, this.config, round, this.engine.now());
      for (const ticket of placed) this.onBet?.({ roundId: ticket.roundId, ticket });
    } catch (err) {
      log.warn(`bot tick failed: ${err.message}`);
    } finally {
      this.busy = false;
    }
  }

  stop() {
    clearInterval(this.timer);
  }
}
