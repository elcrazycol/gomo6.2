-- 192_bot_inline.sql
-- Inline mode: a user types @botusername query in the composer; the bot gets
-- an inline_query update and answers with results via answerInlineQuery. The
-- query row keeps the answer so clicking a result can send it into the chat.

CREATE TABLE IF NOT EXISTS bot_inline_queries (
    id UUID PRIMARY KEY,
    bot_id UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    query TEXT NOT NULL DEFAULT '',
    offset_val TEXT NOT NULL DEFAULT '',
    results JSONB,
    next_offset TEXT NOT NULL DEFAULT '',
    cache_time INTEGER NOT NULL DEFAULT 300,
    is_personal BOOLEAN NOT NULL DEFAULT false,
    answered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bot_inline_queries_bot ON bot_inline_queries (bot_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_inline_queries_created_at ON bot_inline_queries (created_at);
