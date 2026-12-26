-- 199_wallet_currency_clawback.sql
--
-- 1. Make the ledger currency explicit. Historically `drops_transactions`
--    mixed gems (paid layer) and drops (earnable soft currency) while
--    `balance_after` silently referred to whichever balance the type moved.
--    Drops are now the single primary currency; gems stay dormant until the
--    optional paid layer returns.
--
-- 2. Wallet clawback audit table. One row per (user, operation, currency):
--    idempotent guard + exact breakdown of what was taken, what was owed and
--    any remaining debt (when a balance was already spent).
--
-- Idempotent — safe on any DB state.

ALTER TABLE drops_transactions
    ADD COLUMN IF NOT EXISTS currency VARCHAR(10);

UPDATE drops_transactions
SET currency = 'drops'
WHERE currency IS NULL;

-- Historical gem movements (before drops became the primary transfer/gift
-- currency). New rows are drops by default.
UPDATE drops_transactions
SET currency = 'gems'
WHERE type IN (
    'quest_reward_gems',
    'transfer_send',
    'transfer_receive',
    'gift_send',
    'gift_upgrade',
    'purchase',
    'gem_clawback'
);

ALTER TABLE drops_transactions
    ALTER COLUMN currency SET DEFAULT 'drops';
ALTER TABLE drops_transactions
    ALTER COLUMN currency SET NOT NULL;

DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'drops_transactions_currency_check'
    ) THEN
        ALTER TABLE drops_transactions
            ADD CONSTRAINT drops_transactions_currency_check
            CHECK (currency IN ('drops', 'gems'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_drops_tx_user_currency
    ON drops_transactions (user_id, currency, created_at DESC);

CREATE TABLE IF NOT EXISTS wallet_clawbacks (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    operation_key  TEXT NOT NULL,
    currency       VARCHAR(10) NOT NULL CHECK (currency IN ('drops', 'gems')),
    owed           INTEGER NOT NULL CHECK (owed >= 0),
    amount         INTEGER NOT NULL CHECK (amount >= 0),
    debt           INTEGER NOT NULL DEFAULT 0 CHECK (debt >= 0),
    balance_before INTEGER NOT NULL,
    balance_after  INTEGER NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, operation_key)
);

CREATE INDEX IF NOT EXISTS idx_wallet_clawbacks_user
    ON wallet_clawbacks (user_id, created_at DESC);
