-- 164_profile_badge_catalog.sql
-- Separate the profile badge catalog (WPD-style collectibles) from the quest
-- ladders. Both kinds still live in `achievements` / `user_achievements`, but
-- only rows marked `profile_badge = TRUE` are rendered on the profile wall;
-- quest rows keep feeding the quests page and its reward claims.
ALTER TABLE achievements
    ADD COLUMN IF NOT EXISTS profile_badge BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_achievements_profile_badge
    ON achievements (profile_badge) WHERE profile_badge;
