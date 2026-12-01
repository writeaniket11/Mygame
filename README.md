# LuckySpin – Number Prediction Game

A desktop-first, real-time number prediction game with a dark casino-style UI. Players pick numbers 0–9, put points on each, and a server-drawn wheel spin decides the winning number every round.

> **Points-only entertainment simulation.** There are no real-money deposits, withdrawals, cash payouts or redeemable rewards anywhere in the code or database. Points have no value.

## Quick start

Requirements: Node.js ≥ 20.12 and PostgreSQL 14+ (16 recommended).

```bash
# 1. Start PostgreSQL (or use your own server and edit DATABASE_URL)
docker compose up -d

# 2. Install, configure, create the schema and the sample accounts
npm install
cp .env.example .env
npm run setup            # migrations + sample accounts

# 3. Run (development, hot reload)
npm run dev              # http://localhost:3000

# Production
npm run build && npm start
```

Migrations also run automatically when the server starts.

### Sample accounts

| Username     | Password     | Starting points |
|--------------|--------------|-----------------|
| `demo`       | `demo1234`   | 10,000          |
| `alice`      | `alice1234`  | 25,000          |
| `bob`        | `bob12345`   | 5,000           |
| `lowbalance` | `lowbal1234` | 120 (to test the refill and insufficient-points paths) |

The login page has one-click buttons for these. New accounts can be registered at `/register` and start with 10,000 points. Six **simulated players** (bots, `SIM_BOTS`) bet through the same service as everyone else so the table feels alive; bots cannot sign in.

## Admin panel

Open **`/admin`** (for example `https://your-site.onrender.com/admin`). The admin account is created when the server starts, from two environment variables:

| Variable | Value |
|---|---|
| `ADMIN_USERNAME` | defaults to `admin` |
| `ADMIN_PASSWORD` | **required**, 12+ characters. Set it as a secret in your hosting dashboard (Render: service → Environment); never commit it. |

Without `ADMIN_PASSWORD` there is no admin account. Changing the variable and restarting updates the password and signs out existing admin sessions. Admin sessions last 12 hours (`ADMIN_SESSION_TTL_HOURS`).

| Page | What it shows / does |
|---|---|
| **Live Monitor** | Current round and countdown; points in play, bets and players (real vs simulated); a per-number bar chart and table of points, share, bets and players; the highest-bet number; what each number would pay out and the house result if it wins; a live feed of the latest bets; the previous round's result. Refreshes every 1.5 s. |
| **Reports** | Today / yesterday / 7 / 30 / 90 days or a custom range. Rounds, bets, players, points wagered, paid out, house net, payout ratio; most-bet number and most frequent winning number; per-number breakdown (wagered, share, bets, players, times won, paid); daily table; top players. **Export CSV.** |
| **Rounds** | Every round with result, participation, totals and most-bet number. Round detail shows the per-number chart and every bet with its transaction ID. |
| **Players** | Search and filter (real, simulated, suspended). Player detail: balance, stats, bets and ledger. **Adjust points** (add/remove with a required reason) and **suspend / reactivate**. |
| **Audit Log** | Every sign-in, bet, rejection, round transition and admin action, filterable by action. Includes a **Verify points ledger** button. |

Every view can include or exclude simulated players.

Safeguards:
* Admin and player accounts are separate. Admins sign in only at `/admin/login`, cannot use player pages or place bets (also blocked in the database), and players get `403` on every admin API.
* Point adjustments are ordinary ledger entries (`ADMIN_ADJUST`). Each records the acting admin, a reason and a transaction ID, can't be submitted twice (idempotent), and can never overdraw a balance.
* Suspending a player signs them out everywhere and blocks sign-in and betting. Bets already placed still settle.
* Admins cannot change round results or edit/cancel submitted bets. The database forbids that for everyone.
* Admin sign-in is rate-limited (5 attempts per 15 minutes per IP).

## Deploying to Render (full real-time version)

`render.yaml` is a Render Blueprint that runs the long-running server: real WebSockets and the always-on round scheduler, plus a free Render Postgres database.

1. Push the repository to GitHub (the Blueprint is read from the branch you pick).
2. In the Render dashboard choose **New → Blueprint**, connect GitHub if asked, and select this repository and branch.
3. Click **Apply**. Render creates the `luckyspin-db` database and the `luckyspin` web service, builds with `npm ci && npm run build`, and starts with `node server/scripts/seed.js && npm start`. Migrations and the sample accounts are applied on every start; both steps are idempotent.
4. Open the service URL (`https://luckyspin-xxxx.onrender.com`) and sign in with a sample account.

Free-plan behaviour:
* The service sleeps after about 15 minutes without traffic. The next visit wakes it in roughly a minute, and the scheduler resumes and settles any round that was interrupted.
* Free Postgres databases expire 30 days after creation.
* To change region, edit both `region:` values in `render.yaml` before applying. The service and database must be in the same region.

Redeploys are zero-downtime. The new instance starts while the old one is still running, waits on standby for the scheduler lock, and takes over about 100 ms after the old instance shuts down.

## Deploying to Vercel

The app runs in two modes from the same code:

| | Self-hosted (`npm start`) | Vercel (serverless) |
|---|---|---|
| Round scheduler | Timer-driven engine in the server process | Advanced on demand by `GET /api/game/state`, which every open client polls |
| Live updates | WebSockets (`/ws`) | Polling, timed to land just after each phase boundary |
| API | Express → shared handler | Next.js route handler `app/api/[...path]` → same shared handler |
| Rate limits | In memory | Postgres table, shared by all instances |
| Simulated players | Checked every second | Checked on each state request |

Vercel functions cannot keep a process running or hold WebSocket connections, hence the differences. The rules are unchanged on Vercel. Every round transition is a conditional, time-gated database update (plus trigger). Any number of concurrent instances can try to advance a round, and each transition still happens exactly once, never early, with one result per round. The database clock stays the single time authority.

**Steps**

1. Import the repository into Vercel (or run `vercel deploy`). `vercel.json` sets the framework and build command.
2. In the Vercel project, open **Storage → Create Database → Neon (Postgres)** and connect it to the project. This injects `DATABASE_URL` / `DATABASE_URL_UNPOOLED` (or `POSTGRES_URL` / `POSTGRES_URL_NON_POOLING`). Any Postgres 14+ works; set those variables yourself if you use another provider.
3. Redeploy. The build (`npm run vercel-build`) runs migrations over the direct connection, seeds the sample accounts (set `SEED_SAMPLE_ACCOUNTS=false` to skip), then builds Next.js.

Optional variables: any setting from `.env.example` (round timings, limits, `SIM_BOTS`). `.vercelignore` keeps your local `.env` out of uploads.

When nobody has the game open, rounds pause. The first visitor resolves any round that ended in the meantime (bets placed in it settle normally) and a new round opens.

To try Vercel mode locally: `LS_TRANSPORT=poll npx next build && npx next start`.

## How a round works

```
OPEN (betting) ──[10 s left]──▶ LOCKED ──[timer hits 0, CSPRNG draws 0–9]──▶ SPINNING
      ▲                                                                         │
      └──[5 s result pause]── SETTLED ◀──[bets + ledger settled]── RESULT_DECLARED ◀──[8 s]
```

* Every round has a 60-second countdown. Betting is open while more than 10 seconds remain, and closes automatically at 10 seconds.
* At zero the server draws the winning number (`crypto.randomInt`) and stores it in the same statement that starts the spin. Clients receive the number and spin start/end times and animate towards it. The browser never chooses or changes the result.
* After the spin (8 s), the result is declared and all bets are settled in a single transaction. The next round opens after a 5-second result pause.
* A winning number pays **9×** the points placed on it (stake included). All timings, limits and the multiplier are configurable in `.env`.

**About "a new round every 60 seconds":** your lifecycle runs OPEN → LOCKED → SPINNING → RESULT → SETTLED → next OPEN in sequence, so the next round starts after the spin and result pause. That makes a full cycle about 73 seconds (60 s countdown + 8 s spin + 5 s result). If you need a new round to start exactly every 60 seconds, set `SPIN_DURATION_MS` + `RESULT_DISPLAY_MS` to fit inside the 60 s, or overlap the next round's betting with the spin. That is a product decision, so I left it configurable rather than picking one.

## Architecture

One Node.js process (`server/index.js`) serves:

| Part | Tech | Where |
|------|------|-------|
| UI | Next.js 16 (App Router) + React 19 | `app/`, `components/`, `lib/` |
| JSON API | Express 5 at `/api` | `server/http/api.js` |
| Real-time | WebSockets (`ws`) at `/ws` | `server/http/realtime.js` |
| Round scheduler | Server-authoritative state machine | `server/game/engine.js` |
| Bets / settlement | Transactional services | `server/game/bets.js`, `server/game/rounds.js` |
| Data | PostgreSQL, SQL migrations with integrity triggers | `server/db/migrations/` |

### How the rules are enforced (server and database, not the browser)

**10-second lock**
* All round timestamps (`starts_at`, `betting_closes_at = ends_at − 10s`, `ends_at`) come from the **database clock**, the single time authority.
* Bet placement locks the round row, then checks `status = 'OPEN'` **and** `clock_timestamp() < betting_closes_at`. A late request is rejected even if the scheduler has not yet flipped the round to LOCKED.
* A `BEFORE INSERT` trigger on `bets` and `bet_tickets` repeats that check. Even a direct SQL insert cannot add a bet after closing.
* Round transitions are conditional UPDATEs, also checked by a trigger: forward-only, one step at a time, and none before its timestamp.

**Immutable bets, no cancellation**
* There is no cancel or edit endpoint. `PUT/PATCH/DELETE /api/bets/:id` returns `405 BET_IMMUTABLE`.
* Triggers block any change to a bet's number, amount, user or round, and any delete. The only allowed update is settlement (`PENDING → WON/LOST`) after the result is declared.
* `UNIQUE (round_id, user_id, number)`: a number can be bet once per round, so a submitted amount can't be topped up or changed. A player can still add bets on *other* numbers while betting is open.

**Points ledger**
* `users.balance` can only change by inserting a `ledger_entries` row. A trigger applies the entry and records `balance_after`; direct balance updates are rejected.
* `CHECK (balance >= 0)` makes an overdraft abort the whole transaction.
* Ledger, audit log, bets and rounds are append-only (UPDATE/DELETE/TRUNCATE triggers).
* Unique indexes allow one debit per ticket and one credit per winning bet.
* `npm run audit:verify` checks that every balance equals the sum of its ledger entries, every ticket was debited once, and every win credited once.

**Duplicates and races**
* Each submission carries a client-generated idempotency key, unique per user. Retries and double-clicks return the original ticket (`replayed: true`) and never debit twice. Reusing a key with a different payload returns `409`.
* The transaction locks round (shared) → user (exclusive) in a fixed order; settlement uses the same order, so they cannot deadlock.
* The UI also disables the button during submission, but correctness does not depend on it.

**One result per round**
* `winning_number` is written once, in the statement that starts the spin, and a trigger forbids changing it.
* A partial unique index allows only one active round.
* A PostgreSQL advisory lock allows only one scheduler per database.
* After a restart the scheduler resumes any interrupted round from its stored state and settles it.

**Other security measures**
* Sessions: 256-bit random token in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` in production). Only its SHA-256 hash is stored. Passwords are hashed with scrypt.
* CSRF: state-changing calls must be JSON and same-origin. WebSocket upgrades check the session and the Origin.
* Rate limits: login 10 per 5 min per IP, registration 10 per hour per IP, bets 12 per 10 s per user, refills, plus a general API limit. WebSocket messages are rate-limited too.
* Server-side page guard redirects signed-out users. Security headers are set on every response.
* Audit log entries: logins (including failures), logouts, registrations, bets placed and rejected (with reason), every round transition with the drawn number, settlements and refills.

**Clock sync:** the server includes its time in every push, and clients run NTP-style ping/pong over the WebSocket to compute an offset. All players see the same countdown. The client display is cosmetic; the server decides.

## Pages

* **Play Now:** live round, 60 s countdown ring with the lock marker, betting status, animated wheel, last and previous result, the 0–9 grid (unique neon colour per number, glowing selection, multi-select with count), a per-number bet slip with quick amounts (10–1,000), total, available balance and Place Bet. There is a review step, then a confirmation showing the transaction ID.
* **My Bets:** round, number, points, submission time, transaction ID, status (Locked / Won / Lost) and outcome, with filters and running stats.
* **Results History:** round, winning number, date and time, simulated participation (players, bets, points wagered and paid), your net result, and how often each number won.
* **Points Balance:** ledger with transaction IDs and balance after each entry. A practice refill appears when the balance drops below the minimum bet.
* **Game Rules** and **Account Profile**.

The right sidebar is on every page: betting status and phase timeline, your bets this round, recent winning numbers, previous rounds with your result, and a rules summary.

## Tests

```bash
npm test     # needs PostgreSQL; uses the luckyspin_test database (TEST_DATABASE_URL to override)
```

32 integration tests against a real PostgreSQL cover:
* the 10-second lock, including a lagging scheduler and direct SQL inserts;
* idempotent replays, 20 concurrent identical submissions (one debit), and races on the same number;
* concurrent bets that can never overdraw;
* bet limits;
* immutability of bets, ledger and audit log;
* forward-only, time-gated round transitions with a single result;
* 9× settlement exactly once;
* the full scheduler lifecycle, standby takeover by a second scheduler, and crash recovery;
* HTTP auth, CSRF, the `405` on cancel, WebSocket auth and origin checks, and login rate limiting;
* the admin panel: role separation, admin bootstrap and password rotation, live per-number totals and exposure, reports, audited idempotent point adjustments, suspension;
* serverless mode: 20 concurrent callers advancing rounds (one draw and one settlement per round), the Web Request adapter, database rate limits, and duplicate-free bot bets.

## Configuration

See `.env.example`. Notable settings: `ROUND_DURATION_MS`, `LOCK_WINDOW_MS`, `SPIN_DURATION_MS`, `RESULT_DISPLAY_MS`, `MIN_BET`, `MAX_BET`, `PAYOUT_MULTIPLIER`, `SIM_BOTS`, `COOKIE_SECURE`, `TRUST_PROXY`.

## Deployment notes

* Self-hosted: one scheduler runs per database (advisory lock). Extra instances wait on standby and take over when the active one stops. WebSocket clients only receive round events from the instance running the scheduler, so serve traffic from one instance at a time. Rate limiting and the WebSocket hub are in-memory. To scale out, move those to Redis or PostgreSQL `LISTEN/NOTIFY` and keep one scheduler leader.
* Serve over HTTPS with `COOKIE_SECURE=true`, and set `TRUST_PROXY=true` behind a reverse proxy so rate limits see real client IPs.
