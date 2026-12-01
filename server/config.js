// Central configuration. Values come from the environment (optionally a .env
// file in the project root) with safe defaults for local development.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Next.js (and Vercel) load .env themselves; the standalone server and
// scripts load it here.
const envFile = path.join(ROOT_DIR, '.env');
if (!process.env.NEXT_RUNTIME && !process.env.VERCEL && existsSync(envFile) && !process.env.LUCKYSPIN_SKIP_DOTENV) {
  try {
    process.loadEnvFile(envFile); // never overrides variables already set
  } catch (err) {
    console.warn(`[config] could not load .env: ${err.message}`);
  }
}

function int(name, fallback, { min = -Infinity, max = Infinity } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(String(raw).split('#')[0].trim());
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${name}=${raw} (expected integer in [${min}, ${max}])`);
  }
  return value;
}

function bool(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(raw).split('#')[0].trim());
}

function str(name, fallback) {
  const raw = process.env[name];
  return raw === undefined || raw === '' ? fallback : String(raw).split(' #')[0].trim();
}

export function loadConfig(overrides = {}) {
  const game = {
    roundDurationMs: int('ROUND_DURATION_MS', 60_000, { min: 2_000 }),
    lockWindowMs: int('LOCK_WINDOW_MS', 10_000, { min: 500 }),
    spinDurationMs: int('SPIN_DURATION_MS', 8_000, { min: 500, max: 60_000 }),
    resultDisplayMs: int('RESULT_DISPLAY_MS', 5_000, { min: 0, max: 60_000 }),
    minBet: int('MIN_BET', 10, { min: 1 }),
    maxBet: int('MAX_BET', 1_000, { min: 1 }),
    payoutMultiplier: int('PAYOUT_MULTIPLIER', 9, { min: 1, max: 100 }),
    quickAmounts: [10, 50, 100, 200, 500, 1000],
    numbers: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    ...overrides.game,
  };
  if (game.lockWindowMs >= game.roundDurationMs) {
    throw new Error('LOCK_WINDOW_MS must be shorter than ROUND_DURATION_MS');
  }
  if (game.minBet > game.maxBet) throw new Error('MIN_BET must not exceed MAX_BET');

  return {
    env: process.env.NODE_ENV || 'development',
    dev: (process.env.NODE_ENV || 'development') !== 'production',
    port: int('PORT', 3000, { min: 0, max: 65535 }),
    host: str('HOST', '0.0.0.0'),
    // Vercel Postgres integrations (Neon, Supabase, ...) inject POSTGRES_URL /
    // DATABASE_URL (pooled) and *_UNPOOLED / *_NON_POOLING (direct).
    databaseUrl: str('DATABASE_URL', '') || str('POSTGRES_URL', '')
      || (process.env.VERCEL ? '' : 'postgres://luckyspin:luckyspin@localhost:5432/luckyspin'),
    migrationUrl: str('DATABASE_URL_UNPOOLED', '') || str('POSTGRES_URL_NON_POOLING', '')
      || str('DATABASE_URL', '') || str('POSTGRES_URL', '')
      || (process.env.VERCEL ? '' : 'postgres://luckyspin:luckyspin@localhost:5432/luckyspin'),
    trustProxy: bool('TRUST_PROXY', false),
    cookieSecure: bool('COOKIE_SECURE', process.env.NODE_ENV === 'production'),
    sessionTtlMs: int('SESSION_TTL_HOURS', 168, { min: 1 }) * 3_600_000,
    adminSessionTtlMs: int('ADMIN_SESSION_TTL_HOURS', 12, { min: 1 }) * 3_600_000,
    // The admin account is created/updated at startup from these variables.
    // Set ADMIN_PASSWORD as a secret in your host's dashboard, never in code.
    adminUsername: str('ADMIN_USERNAME', 'admin'),
    adminPassword: process.env.ADMIN_PASSWORD ?? '',
    startingPoints: int('STARTING_POINTS', 10_000, { min: 0 }),
    refillPoints: int('REFILL_POINTS', 5_000, { min: 0 }),
    refillCooldownMs: int('REFILL_COOLDOWN_MS', 3_600_000, { min: 0 }),
    simBots: int('SIM_BOTS', 6, { min: 0, max: 50 }),
    ...overrides,
    game,
  };
}
