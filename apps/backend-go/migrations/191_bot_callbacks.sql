-- 191_bot_callbacks.sql
-- Inline-keyboard callback queries: the user click creates a callback_query
-- update for the bot; answerCallbackQuery resolves this row back to the user
-- who tapped the button so the toast/alert reaches the right client.

CREATE TABLE IF NOT EXISTS bot_callbacks (
    id UUID PRIMARY KEY,
    bot_id UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id UUID NOT NULL,
    message_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bot_callbacks_bot_id ON bot_callbacks (bot_id, id);
CREATE INDEX IF NOT EXISTS idx_bot_callbacks_created_at ON bot_callbacks (created_at);
