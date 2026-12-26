-- 200_badges_v2.sql
--
-- Quests -> profile badges migration, part 2: the final badge catalog replaces
-- the retired one-time quest ladders and the old WPD-style catalog.
--
--   * Legacy quest claim/chest history is preserved (no cascading delete when
--     the quest catalog rows are retired by achievements.Sync): the FKs on
--     quest_claims/quest_chests are dropped, rows stay as an audit log.
--   * Removed manual awards disappear from profiles (user_awards and any
--     auto rules for those keys are removed).
--   * b_emoji_creator thresholds moved UP (10/50/100/300 from 1/10/50/100),
--     so its earned rows are cleared and recomputed from live data by the
--     startup backfill (marker bumped to v6) — no stale low-level badges.
--   * All fake discount perks are dropped from the badge catalog.
--
-- Idempotent — safe on any DB state.

ALTER TABLE quest_claims DROP CONSTRAINT IF EXISTS quest_claims_achievement_id_fkey;
ALTER TABLE quest_chests DROP CONSTRAINT IF EXISTS quest_chests_achievement_id_fkey;

DELETE FROM user_awards
WHERE award_key IN ('b_award_survivor', 'b_award_founder');

DELETE FROM award_auto_rules
WHERE award_key IN ('b_award_survivor', 'b_award_founder');

DELETE FROM user_achievements ua
USING achievements a
WHERE ua.achievement_id = a.id
  AND a.group_key = 'b_emoji_creator';

UPDATE achievements
SET perks = '{}'::jsonb
WHERE profile_badge = TRUE;
