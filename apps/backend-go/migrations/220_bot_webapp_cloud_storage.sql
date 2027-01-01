-- Web Apps CloudStorage: per-bot, per-user key-value store synchronised
-- across devices (replaces the SDK's local-only fallback).
CREATE TABLE IF NOT EXISTS bot_webapp_storage (
    bot_id UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (bot_id, user_id, key)
);

CREATE INDEX IF NOT EXISTS idx_bot_webapp_storage_user
    ON bot_webapp_storage (user_id);
