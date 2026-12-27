-- 205_moderation_action_values.sql
--
-- Moderation actions that rewrite user profile fields (username, display
-- name, bio, flair, avatar) must keep the old and new values in the audit log,
-- not just the action name. Existing rows keep NULL for both columns.

ALTER TABLE moderation_actions ADD COLUMN IF NOT EXISTS old_value TEXT;
ALTER TABLE moderation_actions ADD COLUMN IF NOT EXISTS new_value TEXT;
