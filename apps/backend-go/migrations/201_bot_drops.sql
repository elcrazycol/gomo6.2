-- 201_bot_drops.sql
--
-- Bot drops economy: explicit user-confirmed payment requests (user → bot) and
-- idempotent bot payouts (bot → user). Every money movement is also written to
-- the shared drops_transactions ledger; these tables are the business-level
-- state + idempotency/audit layer.

CREATE TABLE IF NOT EXISTS bot_drops_payments (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    bot_id           UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    bot_user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    payer_user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id  UUID NOT NULL,
    amount           INTEGER NOT NULL CHECK (amount > 0),
    description      TEXT NOT NULL DEFAULT '',
    payload          JSONB NOT NULL DEFAULT '{}'::jsonb,
    status           TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'paid', 'declined', 'expired', 'cancelled')),
    idempotency_key  TEXT NOT NULL DEFAULT '',
    expires_at       TIMESTAMPTZ NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at      TIMESTAMPTZ,
    ledger_tx_id     UUID
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_drops_payments_idem
    ON bot_drops_payments (bot_id, idempotency_key)
    WHERE idempotency_key <> '';

CREATE INDEX IF NOT EXISTS idx_bot_drops_payments_payer
    ON bot_drops_payments (payer_user_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bot_drops_payments_bot
    ON bot_drops_payments (bot_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bot_drops_payments_pending_expiry
    ON bot_drops_payments (expires_at) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS bot_drops_payouts (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    bot_id            UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    bot_user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id   UUID NOT NULL,
    amount            INTEGER NOT NULL CHECK (amount > 0),
    description       TEXT NOT NULL DEFAULT '',
    idempotency_key   TEXT NOT NULL,
    ledger_tx_id      UUID,
    balance_after     INTEGER NOT NULL DEFAULT 0,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (bot_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_bot_drops_payouts_bot
    ON bot_drops_payouts (bot_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bot_drops_payouts_recipient
    ON bot_drops_payouts (recipient_user_id, created_at DESC);
