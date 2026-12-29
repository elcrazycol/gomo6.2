-- 208_messenger_deleted_at.sql
-- Track when a message tombstone was created so retention can purge old
-- delta-sync markers without guessing from the original sent_at.
ALTER TABLE chat_messages
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- Backfill existing tombstones from their last sent_at/edited_at estimate.
UPDATE chat_messages
SET deleted_at = COALESCE(deleted_at, sent_at)
WHERE is_deleted = true AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_chat_messages_tombstones_deleted_at
    ON chat_messages (deleted_at)
    WHERE is_deleted = true;
