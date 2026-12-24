-- 189_bot_api.sql
-- Bot API v1: update queue for long polling/webhook + webhook config.
--
-- A bot receives a stable stream of updates (update_id BIGSERIAL). Long
-- polling confirms everything below the requested offset; webhook mode
-- delivers the same update objects over HTTPS with a shared secret header.
-- Updates expire after 72 hours so an offline bot cannot grow the table
-- forever.

ALTER TABLE bots
    ADD COLUMN IF NOT EXISTS webhook_url TEXT,
    ADD COLUMN IF NOT EXISTS webhook_secret TEXT,
    ADD COLUMN IF NOT EXISTS allowed_updates JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS last_update_id BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS webhook_last_error TEXT,
    ADD COLUMN IF NOT EXISTS webhook_last_error_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS webhook_last_delivery_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS bot_updates (
    id BIGSERIAL PRIMARY KEY,
    bot_id UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    update_type TEXT NOT NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '72 hours'
);

CREATE INDEX IF NOT EXISTS idx_bot_updates_bot_id_id
    ON bot_updates (bot_id, id);

CREATE INDEX IF NOT EXISTS idx_bot_updates_expires_at
    ON bot_updates (expires_at);
