-- 203_fix_comment_achievement_overcount.sql
--
-- The comment counters used by achievements (and daily quests) counted
-- soft-deleted wall comments: migration 092 keeps a tombstone row with
-- is_deleted = true, so deleted comments inflated progress and awarded the
-- 50-comment badge with only ~16 live comments.
--
-- The Go queries now filter is_deleted = false. This one-time repair lowers
-- already-inflated b_comments levels to the level justified by the live count
-- (posts in threads + non-deleted wall comments), preserving any genuinely
-- earned lower level.

WITH live AS (
    SELECT ua.user_id,
           (SELECT COUNT(*) FROM posts p WHERE p.user_id = ua.user_id)
         + (SELECT COUNT(*) FROM profile_wall_post_comments c
            WHERE c.user_id = ua.user_id AND c.is_deleted = false) AS actual,
           a.id AS achievement_id
    FROM user_achievements ua
    JOIN achievements a ON a.id = ua.achievement_id
    WHERE a.group_key = 'b_comments'
),
corrected AS (
    SELECT l.user_id,
           l.achievement_id,
           l.actual,
           COALESCE((
               SELECT MAX((lvl->>'level')::int)
               FROM achievements a, jsonb_array_elements(a.levels) lvl
               WHERE a.id = l.achievement_id
                 AND (lvl->>'threshold')::int <= l.actual
           ), 0) AS correct_level
    FROM live l
)
UPDATE user_achievements ua
SET current_level = c.correct_level,
    progress_current = c.actual
FROM corrected c
WHERE ua.user_id = c.user_id
  AND ua.achievement_id = c.achievement_id
  AND (ua.current_level <> c.correct_level OR COALESCE(ua.progress_current, 0) <> c.actual);
