-- Admin accounts, account suspension and audited admin point adjustments.

ALTER TABLE users
  ADD COLUMN is_admin        BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN disabled_at     TIMESTAMPTZ,
  ADD COLUMN disabled_reason TEXT;
ALTER TABLE users ADD CONSTRAINT users_admin_not_bot CHECK (NOT (is_admin AND is_bot));

-- Admin adjustments go through the same append-only ledger as everything
-- else: they carry the acting admin and a mandatory reason, and can be
-- positive or negative (an overdraft still fails the balance CHECK).
ALTER TABLE ledger_entries
  ADD COLUMN actor_id        BIGINT REFERENCES users(id),
  ADD COLUMN idempotency_key TEXT;
ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_type_check;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_type_check
  CHECK (type IN ('GRANT', 'BET_DEBIT', 'WIN_CREDIT', 'REFILL', 'ADMIN_ADJUST'));
ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_check;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_sign_check
  CHECK (CASE type WHEN 'BET_DEBIT' THEN amount < 0 WHEN 'ADMIN_ADJUST' THEN amount <> 0 ELSE amount > 0 END);
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_admin_check
  CHECK (type <> 'ADMIN_ADJUST' OR (actor_id IS NOT NULL AND char_length(memo) >= 3));
CREATE UNIQUE INDEX ledger_idempotency_key ON ledger_entries (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Admins and suspended accounts can never place bets (final guard).
CREATE OR REPLACE FUNCTION bet_tickets_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r RECORD;
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND (is_admin OR disabled_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'this account cannot place bets' USING ERRCODE = 'LS035';
  END IF;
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

-- Reporting indexes
CREATE INDEX bets_placed_at_idx ON bets (placed_at);
CREATE INDEX rounds_declared_at_idx ON rounds (result_declared_at);
CREATE INDEX audit_log_action_idx ON audit_log (action, id DESC);
