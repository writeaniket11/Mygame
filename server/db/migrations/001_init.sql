-- LuckySpin schema. Points-only simulation: there is no money, deposit,
-- withdrawal or redeemable-reward concept anywhere in this database.
--
-- Integrity rules are enforced here, in the database, so that they hold
-- even if application code is wrong:
--   * a user's balance can only change by inserting a ledger entry
--   * ledger, bets, tickets and audit rows are append-only / immutable
--   * bets are only accepted while the round is OPEN and before the
--     server-side betting_closes_at timestamp (database clock)
--   * round status moves strictly forward, each step gated on its timestamp
--   * a round's winning number is written exactly once
--   * at most one round is active (not SETTLED) at any time

-- ---------------------------------------------------------------- users --

CREATE TABLE users (
  id             BIGSERIAL PRIMARY KEY,
  username       TEXT        NOT NULL CHECK (username ~ '^[A-Za-z0-9_]{3,24}$'),
  display_name   TEXT        NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 40),
  password_hash  TEXT        NOT NULL,
  balance        BIGINT      NOT NULL DEFAULT 0 CHECK (balance >= 0),
  is_bot         BOOLEAN     NOT NULL DEFAULT false,
  last_refill_at TIMESTAMPTZ,
  last_login_at  TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX users_username_lower_key ON users (lower(username));

-- Balance may only be changed by the ledger trigger below.
CREATE FUNCTION users_guard_balance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.balance <> 0 THEN
      RAISE EXCEPTION 'new users start at 0; grant points through the ledger'
        USING ERRCODE = 'LS010';
    END IF;
  ELSIF NEW.balance IS DISTINCT FROM OLD.balance
        AND coalesce(current_setting('luckyspin.ledger_write', true), '') <> 'on' THEN
    RAISE EXCEPTION 'balance can only change through the points ledger'
      USING ERRCODE = 'LS010';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER users_guard_balance BEFORE INSERT OR UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION users_guard_balance();

-- ------------------------------------------------------------- sessions --

CREATE TABLE sessions (
  token_hash   BYTEA       PRIMARY KEY,          -- sha256 of the cookie token
  user_id      BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  expires_at   TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  ip           TEXT,
  user_agent   TEXT
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

-- --------------------------------------------------------------- rounds --

CREATE TYPE round_status AS ENUM ('OPEN', 'LOCKED', 'SPINNING', 'RESULT_DECLARED', 'SETTLED');

CREATE TABLE rounds (
  id                 BIGSERIAL    PRIMARY KEY,          -- round number
  public_id          UUID         NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  status             round_status NOT NULL DEFAULT 'OPEN',
  starts_at          TIMESTAMPTZ  NOT NULL,
  betting_closes_at  TIMESTAMPTZ  NOT NULL,
  ends_at            TIMESTAMPTZ  NOT NULL,
  spin_started_at    TIMESTAMPTZ,
  spin_ends_at       TIMESTAMPTZ,
  result_declared_at TIMESTAMPTZ,
  settled_at         TIMESTAMPTZ,
  winning_number     SMALLINT     CHECK (winning_number BETWEEN 0 AND 9),
  payout_multiplier  INTEGER      NOT NULL CHECK (payout_multiplier BETWEEN 1 AND 100),
  total_players      INTEGER,
  total_bets         INTEGER,
  total_wagered      BIGINT,
  total_payout       BIGINT,
  CHECK (starts_at < betting_closes_at AND betting_closes_at < ends_at),
  -- the winning number exists exactly from the moment the wheel starts spinning
  CHECK ((status IN ('OPEN', 'LOCKED')) = (winning_number IS NULL)),
  CHECK ((status IN ('OPEN', 'LOCKED')) = (spin_started_at IS NULL)),
  CHECK ((status = 'SETTLED') = (settled_at IS NOT NULL))
);
-- Only one round can be in play at a time.
CREATE UNIQUE INDEX rounds_single_active ON rounds ((true)) WHERE status <> 'SETTLED';
CREATE INDEX rounds_settled_idx ON rounds (id DESC) WHERE status = 'SETTLED';

CREATE FUNCTION round_status_rank(s round_status) RETURNS INT
  LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE s WHEN 'OPEN' THEN 1 WHEN 'LOCKED' THEN 2 WHEN 'SPINNING' THEN 3
                WHEN 'RESULT_DECLARED' THEN 4 WHEN 'SETTLED' THEN 5 END $$;

CREATE FUNCTION rounds_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  now_ts TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' THEN
      RAISE EXCEPTION 'rounds must be created OPEN' USING ERRCODE = 'LS020';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id <> OLD.id OR NEW.public_id <> OLD.public_id
     OR NEW.starts_at <> OLD.starts_at OR NEW.betting_closes_at <> OLD.betting_closes_at
     OR NEW.ends_at <> OLD.ends_at OR NEW.payout_multiplier <> OLD.payout_multiplier THEN
    RAISE EXCEPTION 'round schedule is immutable' USING ERRCODE = 'LS021';
  END IF;

  IF OLD.winning_number IS NOT NULL AND NEW.winning_number IS DISTINCT FROM OLD.winning_number THEN
    RAISE EXCEPTION 'winning number already declared for round %', OLD.id USING ERRCODE = 'LS022';
  END IF;
  IF OLD.spin_started_at IS NOT NULL AND (NEW.spin_started_at IS DISTINCT FROM OLD.spin_started_at
                                          OR NEW.spin_ends_at IS DISTINCT FROM OLD.spin_ends_at) THEN
    RAISE EXCEPTION 'spin timing is immutable' USING ERRCODE = 'LS021';
  END IF;

  IF NEW.status <> OLD.status THEN
    IF round_status_rank(NEW.status) <> round_status_rank(OLD.status) + 1 THEN
      RAISE EXCEPTION 'illegal round transition % -> %', OLD.status, NEW.status USING ERRCODE = 'LS023';
    END IF;
    IF NEW.status = 'LOCKED' AND now_ts < NEW.betting_closes_at THEN
      RAISE EXCEPTION 'cannot lock round % before betting_closes_at', NEW.id USING ERRCODE = 'LS024';
    END IF;
    IF NEW.status = 'SPINNING' AND now_ts < NEW.ends_at THEN
      RAISE EXCEPTION 'cannot spin round % before ends_at', NEW.id USING ERRCODE = 'LS024';
    END IF;
    IF NEW.status = 'RESULT_DECLARED' AND (NEW.spin_ends_at IS NULL OR now_ts < NEW.spin_ends_at) THEN
      RAISE EXCEPTION 'cannot declare round % before the spin ends', NEW.id USING ERRCODE = 'LS024';
    END IF;
    IF NEW.status = 'SETTLED' AND EXISTS (
         SELECT 1 FROM bets WHERE round_id = NEW.id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'round % still has unsettled bets', NEW.id USING ERRCODE = 'LS025';
    END IF;
  ELSIF row(NEW.*) IS DISTINCT FROM row(OLD.*) AND OLD.status = 'SETTLED' THEN
    RAISE EXCEPTION 'settled rounds are immutable' USING ERRCODE = 'LS021';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rounds_guard BEFORE INSERT OR UPDATE ON rounds
  FOR EACH ROW EXECUTE FUNCTION rounds_guard();

-- ------------------------------------------------------- bets & tickets --

-- A ticket is one successful "Place Bet" submission (one or more numbers).
CREATE TABLE bet_tickets (
  id              BIGSERIAL   PRIMARY KEY,
  transaction_id  TEXT        NOT NULL UNIQUE,
  user_id         BIGINT      NOT NULL REFERENCES users(id),
  round_id        BIGINT      NOT NULL REFERENCES rounds(id),
  idempotency_key TEXT        NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{8,100}$'),
  request_hash    TEXT        NOT NULL,
  total_amount    BIGINT      NOT NULL CHECK (total_amount > 0),
  status          TEXT        NOT NULL DEFAULT 'LOCKED' CHECK (status IN ('LOCKED', 'SETTLED')),
  payout          BIGINT      CHECK (payout >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  settled_at      TIMESTAMPTZ,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX bet_tickets_round_idx ON bet_tickets (round_id);

CREATE TABLE bets (
  id         BIGSERIAL   PRIMARY KEY,
  ticket_id  BIGINT      NOT NULL REFERENCES bet_tickets(id),
  user_id    BIGINT      NOT NULL REFERENCES users(id),
  round_id   BIGINT      NOT NULL REFERENCES rounds(id),
  number     SMALLINT    NOT NULL CHECK (number BETWEEN 0 AND 9),
  amount     BIGINT      NOT NULL CHECK (amount BETWEEN 1 AND 1000000),
  status     TEXT        NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'WON', 'LOST')),
  payout     BIGINT      CHECK (payout >= 0),
  placed_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  settled_at TIMESTAMPTZ,
  -- one bet per number per user per round: a submitted number can never be changed or topped up
  UNIQUE (round_id, user_id, number)
);
CREATE INDEX bets_user_idx ON bets (user_id, id DESC);
CREATE INDEX bets_round_pending_idx ON bets (round_id) WHERE status = 'PENDING';

-- Final guard for the 10-second lock: uses the database clock and the
-- round row (share-locked so it cannot change status mid-insert).
CREATE FUNCTION bets_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r RECORD;
  t RECORD;
BEGIN
  SELECT status, betting_closes_at INTO r FROM rounds WHERE id = NEW.round_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'round % does not exist', NEW.round_id USING ERRCODE = 'LS030';
  END IF;
  IF r.status <> 'OPEN' OR clock_timestamp() >= r.betting_closes_at THEN
    RAISE EXCEPTION 'betting is closed for round %', NEW.round_id USING ERRCODE = 'LS031';
  END IF;
  SELECT user_id, round_id INTO t FROM bet_tickets WHERE id = NEW.ticket_id;
  IF t.user_id <> NEW.user_id OR t.round_id <> NEW.round_id THEN
    RAISE EXCEPTION 'bet does not match its ticket' USING ERRCODE = 'LS032';
  END IF;
  NEW.status := 'PENDING';
  NEW.payout := NULL;
  NEW.settled_at := NULL;
  NEW.placed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER bets_guard_insert BEFORE INSERT ON bets
  FOR EACH ROW EXECUTE FUNCTION bets_guard_insert();

CREATE FUNCTION bet_tickets_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r RECORD;
BEGIN
  SELECT status, betting_closes_at INTO r FROM rounds WHERE id = NEW.round_id FOR SHARE;
  IF NOT FOUND OR r.status <> 'OPEN' OR clock_timestamp() >= r.betting_closes_at THEN
    RAISE EXCEPTION 'betting is closed for round %', NEW.round_id USING ERRCODE = 'LS031';
  END IF;
  NEW.status := 'LOCKED';
  NEW.payout := NULL;
  NEW.settled_at := NULL;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER bet_tickets_guard_insert BEFORE INSERT ON bet_tickets
  FOR EACH ROW EXECUTE FUNCTION bet_tickets_guard_insert();

-- Submitted bets are immutable. The only permitted update is settlement:
-- PENDING -> WON/LOST once the round result has been declared.
CREATE FUNCTION bets_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r RECORD;
BEGIN
  IF NEW.id <> OLD.id OR NEW.ticket_id <> OLD.ticket_id OR NEW.user_id <> OLD.user_id
     OR NEW.round_id <> OLD.round_id OR NEW.number <> OLD.number OR NEW.amount <> OLD.amount
     OR NEW.placed_at <> OLD.placed_at THEN
    RAISE EXCEPTION 'submitted bets are immutable' USING ERRCODE = 'LS033';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'bet % is already settled', OLD.id USING ERRCODE = 'LS033';
  END IF;
  SELECT status, winning_number INTO r FROM rounds WHERE id = OLD.round_id;
  IF r.status <> 'RESULT_DECLARED' THEN
    RAISE EXCEPTION 'bets settle only after the result is declared' USING ERRCODE = 'LS034';
  END IF;
  IF (NEW.status = 'WON') <> (NEW.number = r.winning_number) OR NEW.status = 'PENDING'
     OR NEW.payout IS NULL OR NEW.settled_at IS NULL THEN
    RAISE EXCEPTION 'invalid settlement for bet %', OLD.id USING ERRCODE = 'LS034';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bets_guard_update BEFORE UPDATE ON bets
  FOR EACH ROW EXECUTE FUNCTION bets_guard_update();

CREATE FUNCTION bet_tickets_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.transaction_id <> OLD.transaction_id OR NEW.user_id <> OLD.user_id
     OR NEW.round_id <> OLD.round_id OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.request_hash <> OLD.request_hash OR NEW.total_amount <> OLD.total_amount
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'submitted tickets are immutable' USING ERRCODE = 'LS033';
  END IF;
  IF OLD.status <> 'LOCKED' OR NEW.status <> 'SETTLED' OR NEW.payout IS NULL THEN
    RAISE EXCEPTION 'invalid ticket transition' USING ERRCODE = 'LS033';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bet_tickets_guard_update BEFORE UPDATE ON bet_tickets
  FOR EACH ROW EXECUTE FUNCTION bet_tickets_guard_update();

-- --------------------------------------------------------------- ledger --

CREATE TABLE ledger_entries (
  id             BIGSERIAL   PRIMARY KEY,
  transaction_id TEXT        NOT NULL UNIQUE,
  user_id        BIGINT      NOT NULL REFERENCES users(id),
  type           TEXT        NOT NULL CHECK (type IN ('GRANT', 'BET_DEBIT', 'WIN_CREDIT', 'REFILL')),
  amount         BIGINT      NOT NULL CHECK (amount <> 0),
  balance_after  BIGINT      NOT NULL,
  round_id       BIGINT      REFERENCES rounds(id),
  ticket_id      BIGINT      REFERENCES bet_tickets(id),
  bet_id         BIGINT      REFERENCES bets(id),
  memo           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK ((type = 'BET_DEBIT') = (amount < 0)),
  CHECK (type <> 'BET_DEBIT' OR ticket_id IS NOT NULL),
  CHECK (type <> 'WIN_CREDIT' OR bet_id IS NOT NULL)
);
CREATE INDEX ledger_user_idx ON ledger_entries (user_id, id DESC);
-- a ticket is debited exactly once, a winning bet is credited exactly once
CREATE UNIQUE INDEX ledger_one_debit_per_ticket ON ledger_entries (ticket_id) WHERE type = 'BET_DEBIT';
CREATE UNIQUE INDEX ledger_one_credit_per_bet ON ledger_entries (bet_id) WHERE type = 'WIN_CREDIT';

-- Applying a ledger entry is the only way to move a balance. The users
-- CHECK (balance >= 0) makes an overdraft abort the whole transaction.
CREATE FUNCTION ledger_apply() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  new_balance BIGINT;
BEGIN
  PERFORM set_config('luckyspin.ledger_write', 'on', true);
  UPDATE users SET balance = balance + NEW.amount WHERE id = NEW.user_id
    RETURNING balance INTO new_balance;
  PERFORM set_config('luckyspin.ledger_write', 'off', true);
  IF new_balance IS NULL THEN
    RAISE EXCEPTION 'unknown user %', NEW.user_id USING ERRCODE = 'LS040';
  END IF;
  NEW.balance_after := new_balance;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER ledger_apply BEFORE INSERT ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_apply();

-- ------------------------------------------------------------ audit log --

CREATE TABLE audit_log (
  id         BIGSERIAL   PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  action     TEXT        NOT NULL,
  user_id    BIGINT      REFERENCES users(id),
  round_id   BIGINT      REFERENCES rounds(id),
  ip         TEXT,
  details    JSONB       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_log_user_idx ON audit_log (user_id, id DESC);
CREATE INDEX audit_log_round_idx ON audit_log (round_id);

-- ------------------------------------------------ append-only enforcement --

CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: records are append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'LS001';
END $$;

CREATE TRIGGER ledger_no_update BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER bets_no_delete BEFORE DELETE ON bets
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER bet_tickets_no_delete BEFORE DELETE ON bet_tickets
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER rounds_no_delete BEFORE DELETE ON rounds
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER no_truncate_ledger BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER no_truncate_bets BEFORE TRUNCATE ON bets
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER no_truncate_audit BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
