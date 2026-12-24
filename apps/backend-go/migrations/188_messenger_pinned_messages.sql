-- 188_messenger_pinned_messages.sql
-- Multiple pinned messages per conversation (Telegram-style pinned list).
--
-- chat_conversations.pinned_message_id stays as the most recently pinned
-- message for existing clients and the chat-list/model compatibility; the
-- authoritative ordered set lives here. A message can be pinned once per
-- conversation and is unpinned automatically when the message row is deleted.

CREATE TABLE IF NOT EXISTS chat_pinned_messages (
    conversation_id UUID NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
    message_id      UUID NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
    pinned_by       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pinned_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (conversation_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_pinned_messages_conversation
    ON chat_pinned_messages (conversation_id, pinned_at DESC, message_id DESC);

-- Backfill the legacy single pin into the new table.
INSERT INTO chat_pinned_messages (conversation_id, message_id, pinned_by, pinned_at)
SELECT c.id, c.pinned_message_id, cm.user_id, COALESCE(c.updated_at, NOW())
FROM chat_conversations c
JOIN LATERAL (
    SELECT user_id
    FROM chat_members
    WHERE conversation_id = c.id
    ORDER BY (role = 'admin') DESC, joined_at ASC
    LIMIT 1
) cm ON true
WHERE c.pinned_message_id IS NOT NULL
ON CONFLICT (conversation_id, message_id) DO NOTHING;
