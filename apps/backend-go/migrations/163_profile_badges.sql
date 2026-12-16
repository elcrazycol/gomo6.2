-- 163_profile_badges.sql
-- Badge-wall foundation on top of the existing achievements/awards catalog:
--   * achievements.perks — optional JSON map of permanent badge perks
--     (e.g. {"award_discount_pct": 2}); empty for badges without perks.
--   * user_awards.evidence_url — optional proof link shown on a hand-granted
--     award (the WPD badge wall links a bounty back to the post/comment that
--     earned it).
--   * profile_customization.featured_badge — the badge key shown big above the
--     wall ("milestone:<group_key>:<level>" or "award:<user_award_id>").
ALTER TABLE achievements
    ADD COLUMN IF NOT EXISTS perks JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE user_awards
    ADD COLUMN IF NOT EXISTS evidence_url TEXT;

ALTER TABLE profile_customization
    ADD COLUMN IF NOT EXISTS featured_badge TEXT;
