-- Gift showcase preferences: pin a gift above the rest of the profile's
-- collection (up to 6 per profile) and place one gift next to the nickname
-- (rendered inline to the right of the nickname emoji/badges).
ALTER TABLE user_gifts
  ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS in_nickname BOOLEAN NOT NULL DEFAULT FALSE;

-- Pinned gifts are listed first on the profile gifts tab.
CREATE INDEX IF NOT EXISTS idx_user_gifts_pinned
  ON user_gifts(recipient_id, is_pinned, pinned_at DESC);

-- A user can showcase at most one gift next to their nickname.
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_gifts_nickname_unique
  ON user_gifts(recipient_id)
  WHERE in_nickname = TRUE;
