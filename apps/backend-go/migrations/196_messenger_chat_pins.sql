-- Per-user chat pinning in the conversation list.
--
-- Pinned chats sort above all unpinned ones; within the pinned group the newest
-- pin (highest pinned_at) comes first. Unpinning clears the timestamp. Limit of
-- three pinned chats per user is enforced in the handler.

ALTER TABLE chat_members
    ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_chat_members_user_pinned
    ON chat_members (user_id, pinned_at DESC)
    WHERE pinned_at IS NOT NULL;
