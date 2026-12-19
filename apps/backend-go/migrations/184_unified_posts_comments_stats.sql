-- 184_unified_posts_comments_stats.sql
--
-- Unified public statistics: content is only posts and comments.
--
--   posts    = threads + profile_wall_posts (by author_id, so a post written
--              on someone else's wall counts for its AUTHOR)
--   comments = posts (thread replies) + profile_wall_post_comments
--   likes    = upvotes (value = 1) received/given across all four content
--              types: threads, wall posts, thread comments, wall comments
--
-- The old `users.post_count` meant "thread replies" — it is redefined here to
-- mean all posts, so every consumer that used thread_count + wall_post_count
-- can read post_count. `thread_count` and `wall_post_count` stay as raw
-- compatibility counters but are not part of the statistics model.
--
-- Garma weights (kept in sync with internal/profiles/profile_stats.go and
-- internal/api/handlers/user_stats.go):
--   posts × 1 + comments × 0.5 + upvotes received × 1
--   + floor(session_minutes / 30) + achievement garma rewards.

UPDATE users u SET
  post_count = s.posts,
  thread_count = s.threads,
  wall_post_count = s.wall_posts,
  comment_count = s.comments,
  likes_received_count = s.likes_received,
  likes_given_count = s.likes_given,
  views_received_count = s.views_received,
  garma = GREATEST(0, LEAST(2147483647, FLOOR(
    s.posts * 1.0 +
    s.comments * 0.5 +
    s.likes_received * 1.0 +
    s.session_buckets +
    s.achievement_garma
  )::int))
FROM (
  SELECT
    u2.id,
    (SELECT COUNT(*)::int FROM threads t WHERE t.user_id = u2.id)
      + (SELECT COUNT(*)::int FROM profile_wall_posts w WHERE w.author_id = u2.id) AS posts,
    (SELECT COUNT(*)::int FROM threads t WHERE t.user_id = u2.id) AS threads,
    (SELECT COUNT(*)::int FROM profile_wall_posts w WHERE w.author_id = u2.id) AS wall_posts,
    (SELECT COUNT(*)::int FROM posts p WHERE p.user_id = u2.id)
      + (SELECT COUNT(*)::int FROM profile_wall_post_comments c WHERE c.user_id = u2.id) AS comments,
    (
      (SELECT COUNT(*)::int FROM thread_votes v JOIN threads t ON t.id = v.thread_id
        WHERE t.user_id = u2.id AND v.value = 1)
      + (SELECT COUNT(*)::int FROM profile_wall_post_votes v JOIN profile_wall_posts w ON w.id = v.post_id
        WHERE w.author_id = u2.id AND v.value = 1)
      + (SELECT COUNT(*)::int FROM post_votes v JOIN posts p ON p.id = v.post_id
        WHERE p.user_id = u2.id AND v.value = 1)
      + (SELECT COUNT(*)::int FROM profile_wall_comment_votes v JOIN profile_wall_post_comments c ON c.id = v.comment_id
        WHERE c.user_id = u2.id AND v.value = 1)
    ) AS likes_received,
    (
      (SELECT COUNT(*)::int FROM thread_votes WHERE user_id = u2.id AND value = 1)
      + (SELECT COUNT(*)::int FROM profile_wall_post_votes WHERE user_id = u2.id AND value = 1)
      + (SELECT COUNT(*)::int FROM post_votes WHERE user_id = u2.id AND value = 1)
      + (SELECT COUNT(*)::int FROM profile_wall_comment_votes WHERE user_id = u2.id AND value = 1)
    ) AS likes_given,
    COALESCE((
      SELECT COUNT(*)::int FROM profile_wall_post_views v
      JOIN profile_wall_posts w ON w.id = v.post_id
      WHERE w.author_id = u2.id
    ), 0) AS views_received,
    COALESCE((
      SELECT FLOOR(SUM(total_minutes)::numeric / 30)
      FROM user_session_time st WHERE st.user_id = u2.id
    ), 0) AS session_buckets,
    COALESCE((
      SELECT SUM(CAST((l.value->>'reward_value') AS integer))
      FROM user_achievements ua
      JOIN achievements a ON a.id = ua.achievement_id
      CROSS JOIN LATERAL jsonb_array_elements(a.levels) l
      WHERE ua.user_id = u2.id
        AND (l.value->>'reward_type') = 'garma'
        AND (l.value->>'level')::int <= ua.current_level
    ), 0) AS achievement_garma
  FROM users u2
) s
WHERE u.id = s.id;
