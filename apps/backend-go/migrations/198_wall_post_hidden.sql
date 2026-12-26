-- Guestbook moderation: the wall owner can hide a post from their wall without
-- hard-deleting it. Hidden posts are excluded from every wall read path.
ALTER TABLE profile_wall_posts
  ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_profile_wall_posts_visible
  ON profile_wall_posts (user_id, is_pinned, created_at DESC)
  WHERE is_hidden = FALSE;
