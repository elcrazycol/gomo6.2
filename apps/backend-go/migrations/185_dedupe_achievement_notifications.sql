-- 185_dedupe_achievement_notifications.sql
-- Older achievement-engine paths could re-notify the same milestone: a broken
-- visit streak deleted/demoted the unlocked row and the next climb re-crossed
-- the threshold, and concurrent daily-visit upserts could race the level read
-- and both emit the same notification. The engine now keeps permanent,
-- atomic high-water unlocks, and this removes the duplicate rows already
-- accumulated in production (keep the newest row per user/type/group/level).
DELETE FROM notifications n
USING (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY user_id, type,
             COALESCE(params->>'group_key', params->>'badge_key', params->>'award_key', ''),
             COALESCE(params->>'level', '')
           ORDER BY created_at DESC, id DESC
         ) AS rn
  FROM notifications
  WHERE type IN ('achievement_unlock', 'badge_granted')
) d
WHERE n.id = d.id AND d.rn > 1;
