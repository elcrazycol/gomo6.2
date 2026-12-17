package achievements

import (
	"context"
	"database/sql"

	"github.com/lib/pq"
)

// sourceCount recomputes a counter quest's value from live data. The unified
// content model:
//
//	Записи         = threads + profile_wall_posts (by author_id — a post on
//	                 someone else's wall counts for the AUTHOR)
//	Комментарии    = posts (in threads) + profile_wall_post_comments
//	Лайки отдано   = all four like tables by the actor
//	Лайки получено = all four like tables by content owner
//	Сабы           = gomosub_memberships / boards by owner_id
//	Подписки       = subscriptions by subscriber_id
//	Профиль        = avatar_url / bio(+bio_json) / profile_customization row
func (e *Engine) sourceCount(ctx context.Context, userID, key string) (int, error) {
	if e.db == nil {
		return 0, sql.ErrConnDone
	}
	q, ok := sourceCountQueries[key]
	if !ok {
		return 0, nil
	}
	var value int
	err := e.db.QueryRowContext(ctx, q, userID).Scan(&value)
	if err != nil {
		return 0, err
	}
	return value, nil
}

var sourceCountQueries = map[string]string{
	// ── First steps ──
	"qs_avatar":       `SELECT CASE WHEN COALESCE(avatar_url, '') <> '' THEN 1 ELSE 0 END FROM users WHERE id = $1`,
	"qs_bio":          `SELECT CASE WHEN COALESCE(bio, '') <> '' OR COALESCE(bio_json::text, '') NOT IN ('', 'null') THEN 1 ELSE 0 END FROM users WHERE id = $1`,
	"qs_first_thread": `SELECT COUNT(*)::int FROM threads t WHERE t.user_id = $1`,
	"qs_first_wall":   `SELECT COUNT(*)::int FROM profile_wall_posts w WHERE w.author_id = $1`,
	"qs_first_comment": `SELECT (
  (SELECT COUNT(*)::int FROM posts p WHERE p.user_id = $1)
  + (SELECT COUNT(*)::int FROM profile_wall_post_comments wc WHERE wc.user_id = $1)
)`,
	"qs_like_given": `SELECT (
  (SELECT COUNT(*)::int FROM post_likes pl WHERE pl.user_id = $1)
  + (SELECT COUNT(*)::int FROM thread_votes tl WHERE tl.user_id = $1 AND tl.value = 1)
  + (SELECT COUNT(*)::int FROM profile_wall_post_votes wl WHERE wl.user_id = $1 AND wl.value = 1)
  + (SELECT COUNT(*)::int FROM profile_wall_comment_likes cl WHERE cl.user_id = $1)
)`,
	"qs_sub_join": `SELECT COUNT(*)::int FROM gomosub_memberships gm WHERE gm.user_id = $1`,
	"qs_follow":   `SELECT COUNT(*)::int FROM subscriptions s WHERE s.subscriber_id = $1`,
	"qs_style":    `SELECT COUNT(*)::int FROM profile_customization pc WHERE pc.user_id = $1::uuid`,

	// ── Main ladder ──
	"entries": `SELECT (
  (SELECT COUNT(*)::int FROM threads t WHERE t.user_id = $1)
  + (SELECT COUNT(*)::int FROM profile_wall_posts w WHERE w.author_id = $1)
)`,
	"comments": `SELECT (
  (SELECT COUNT(*)::int FROM posts p WHERE p.user_id = $1)
  + (SELECT COUNT(*)::int FROM profile_wall_post_comments wc WHERE wc.user_id = $1)
)`,
	"likes_given": `SELECT (
  (SELECT COUNT(*)::int FROM post_likes pl WHERE pl.user_id = $1)
  + (SELECT COUNT(*)::int FROM thread_votes tl WHERE tl.user_id = $1 AND tl.value = 1)
  + (SELECT COUNT(*)::int FROM profile_wall_post_votes wl WHERE wl.user_id = $1 AND wl.value = 1)
  + (SELECT COUNT(*)::int FROM profile_wall_comment_likes cl WHERE cl.user_id = $1)
)`,
	"likes_received": `SELECT (
  (SELECT COUNT(*)::int FROM post_likes pl JOIN posts po ON po.id = pl.post_id WHERE po.user_id = $1)
  + (SELECT COUNT(*)::int FROM thread_votes tl JOIN threads th ON th.id = tl.thread_id WHERE th.user_id = $1 AND tl.value = 1)
  + (SELECT COUNT(*)::int FROM profile_wall_post_votes wl JOIN profile_wall_posts wp ON wp.id = wl.post_id WHERE wp.author_id = $1 AND wl.value = 1)
  + (SELECT COUNT(*)::int FROM profile_wall_comment_likes cl JOIN profile_wall_post_comments wc ON wc.id = cl.comment_id WHERE wc.user_id = $1)
)`,
	"subs_joined": `SELECT COUNT(*)::int FROM gomosub_memberships gm WHERE gm.user_id = $1`,
	"sub_created": `SELECT COUNT(*)::int FROM boards b WHERE b.owner_id = $1::uuid AND COALESCE(b.is_gomosub, FALSE)`,
	"follows":     `SELECT COUNT(*)::int FROM subscriptions s WHERE s.subscriber_id = $1`,

	// ── Kvestikiref wave: gifts, media, friends, visits, tenure ──
	"gifts_sent":     `SELECT COUNT(*)::int FROM user_gifts WHERE sender_id = $1`,
	"gifts_received": `SELECT COUNT(*)::int FROM user_gifts WHERE recipient_id = $1`,
	"media_uploads": `SELECT (
  (SELECT COUNT(*)::int FROM threads t WHERE t.user_id = $1 AND COALESCE(t.attachments::text, '') NOT IN ('', 'null', '[]'))
  + (SELECT COUNT(*)::int FROM posts p WHERE p.user_id = $1 AND COALESCE(p.attachments::text, '') NOT IN ('', 'null', '[]'))
  + (SELECT COUNT(*)::int FROM profile_wall_posts w WHERE w.author_id = $1 AND (COALESCE(w.image_url, '') <> '' OR COALESCE(w.attachments::text, '') NOT IN ('', 'null', '[]')))
)`,
	"friends_mutual": `SELECT COUNT(*)::int FROM subscriptions s1 WHERE s1.subscriber_id = $1 AND EXISTS (SELECT 1 FROM subscriptions s2 WHERE s2.subscriber_id = s1.target_id AND s2.target_id = $1)`,
	"visits_total":   `SELECT COUNT(*)::int FROM user_daily_visits WHERE user_id = $1`,
	"visit_streak": `SELECT CASE WHEN (SELECT MAX(visit_date) FROM user_daily_visits WHERE user_id = $1) >= CURRENT_DATE - 1 THEN COALESCE((
  SELECT COUNT(*)::int FROM (
    SELECT visit_date, ROW_NUMBER() OVER (ORDER BY visit_date DESC) AS rn
    FROM user_daily_visits WHERE user_id = $1
  ) t
  WHERE t.visit_date = ((SELECT MAX(visit_date) FROM user_daily_visits WHERE user_id = $1) - ((t.rn - 1) || ' days')::interval)::date
), 0) ELSE 0 END`,
	"tenure_days": `SELECT (CURRENT_DATE - created_at::date)::int FROM users WHERE id = $1`,
}

// derivedValue computes a derived milestone's value from live data.
// qs_complete is the onboarding meta quest; the b_* map covers the WPD-style
// profile badges (tenure, spending, collections, single content milestones,
// secrets and the badge-count meta).
func (e *Engine) derivedValue(ctx context.Context, userID, key string) (int, error) {
	if e.db == nil {
		return 0, sql.ErrConnDone
	}
	if key == "qs_complete" {
		var value int
		err := e.db.QueryRowContext(ctx, `
SELECT COUNT(*)::int FROM user_achievements ua
JOIN achievements a ON a.id = ua.achievement_id
WHERE ua.user_id = $1 AND ua.current_level >= 1 AND a.group_key = ANY($2)`,
			userID, pq.Array(firstStepsQuests())).Scan(&value)
		return value, err
	}
	q, ok := badgeDerivedQueries[key]
	if !ok {
		return 0, nil
	}
	var value int
	err := e.db.QueryRowContext(ctx, q, userID).Scan(&value)
	if err != nil {
		return 0, err
	}
	return value, nil
}

// badgeDerivedQueries are the live source queries of ProfileBadges groups.
var badgeDerivedQueries = map[string]string{
	"b_tenure":         `SELECT GREATEST(0, (CURRENT_DATE - created_at::date)::int) FROM users WHERE id = $1`,
	"b_gifts_sent":     `SELECT COUNT(*)::int FROM user_gifts WHERE sender_id = $1`,
	"b_gifts_received": `SELECT COUNT(*)::int FROM user_gifts WHERE recipient_id = $1`,
	"b_spend_gems": `SELECT COALESCE(SUM(GREATEST(0, -amount)), 0)::int FROM drops_transactions
WHERE user_id = $1 AND amount < 0 AND type IN ('gift_send', 'gift_upgrade', 'transfer_send', 'purchase')`,
	"b_chests": `SELECT (
  (SELECT COUNT(*)::int FROM quest_chests WHERE user_id = $1 AND opened_at IS NOT NULL)
  + (SELECT COUNT(*)::int FROM daily_chests WHERE user_id = $1 AND opened_at IS NOT NULL)
)`,
	"b_gift_upgrade": `SELECT COUNT(*)::int FROM user_gifts WHERE sender_id = $1 AND is_upgraded = TRUE`,
	"b_emoji_creator": `SELECT COUNT(*)::int FROM custom_emojis ce
JOIN emoji_packs ep ON ep.id = ce.pack_id WHERE ep.author_id = $1`,
	"b_polls":          `SELECT COUNT(*)::int FROM poll_votes WHERE user_id = $1`,
	"b_avatar_history": `SELECT COUNT(*)::int FROM avatar_history WHERE user_id = $1`,
	"b_profile_styled": `SELECT CASE WHEN EXISTS (
  SELECT 1 FROM profile_customization pc WHERE pc.user_id = $1::uuid AND (
    COALESCE(pc.username_css, '') <> '' OR COALESCE(pc.background_url, '') <> '' OR
    COALESCE(pc.custom_css, '') <> '' OR COALESCE(pc.profile_badge_css, '') <> '' OR
    COALESCE(pc.theme_tokens::text, 'null') NOT IN ('null', '{}')
  )
) THEN 1 ELSE 0 END`,
	"b_featured": `SELECT CASE WHEN EXISTS (
  SELECT 1 FROM profile_customization pc WHERE pc.user_id = $1::uuid AND COALESCE(pc.featured_badge, '') <> ''
) THEN 1 ELSE 0 END`,
	"b_badge_count": `SELECT (
  COALESCE((SELECT SUM(ua.current_level)::int FROM user_achievements ua
    JOIN achievements a ON a.id = ua.achievement_id
    WHERE ua.user_id = $1 AND a.profile_badge AND a.kind = 'milestone'), 0)
  + COALESCE((SELECT COUNT(*)::int FROM user_awards WHERE user_id = $1 AND revoked_at IS NULL), 0)
)`,
	"b_first_thread": `SELECT COUNT(*)::int FROM threads t WHERE t.user_id = $1`,
	"b_threads_100":  `SELECT COUNT(*)::int FROM threads t WHERE t.user_id = $1`,
	"b_comments_1000": `SELECT (
  (SELECT COUNT(*)::int FROM posts p WHERE p.user_id = $1)
  + (SELECT COUNT(*)::int FROM profile_wall_post_comments wc WHERE wc.user_id = $1)
)`,
	"b_likes_given_1000": `SELECT (
  (SELECT COUNT(*)::int FROM post_likes pl WHERE pl.user_id = $1)
  + (SELECT COUNT(*)::int FROM thread_votes tl WHERE tl.user_id = $1 AND tl.value = 1)
  + (SELECT COUNT(*)::int FROM profile_wall_post_votes wl WHERE wl.user_id = $1 AND wl.value = 1)
  + (SELECT COUNT(*)::int FROM profile_wall_comment_likes cl WHERE cl.user_id = $1)
)`,
	"b_likes_received_1000": `SELECT (
  (SELECT COUNT(*)::int FROM post_likes pl JOIN posts po ON po.id = pl.post_id WHERE po.user_id = $1)
  + (SELECT COUNT(*)::int FROM thread_votes tl JOIN threads th ON th.id = tl.thread_id WHERE th.user_id = $1 AND tl.value = 1)
  + (SELECT COUNT(*)::int FROM profile_wall_post_votes wl JOIN profile_wall_posts wp ON wp.id = wl.post_id WHERE wp.author_id = $1 AND wl.value = 1)
  + (SELECT COUNT(*)::int FROM profile_wall_comment_likes cl JOIN profile_wall_post_comments wc ON wc.id = cl.comment_id WHERE wc.user_id = $1)
)`,
	"b_media_100": `SELECT (
  (SELECT COUNT(*)::int FROM threads t WHERE t.user_id = $1 AND COALESCE(t.attachments::text, '') NOT IN ('', 'null', '[]'))
  + (SELECT COUNT(*)::int FROM posts p WHERE p.user_id = $1 AND COALESCE(p.attachments::text, '') NOT IN ('', 'null', '[]'))
  + (SELECT COUNT(*)::int FROM profile_wall_posts w WHERE w.author_id = $1 AND (COALESCE(w.image_url, '') <> '' OR COALESCE(w.attachments::text, '') NOT IN ('', 'null', '[]')))
)`,
	"b_wall_posts_500": `SELECT COUNT(*)::int FROM profile_wall_posts w WHERE w.author_id = $1`,
	"b_friends_10": `SELECT COUNT(*)::int FROM subscriptions s1 WHERE s1.subscriber_id = $1
  AND EXISTS (SELECT 1 FROM subscriptions s2 WHERE s2.subscriber_id = s1.target_id AND s2.target_id = $1)`,
	"b_followers_100":  `SELECT COUNT(*)::int FROM subscriptions s WHERE s.target_id = $1`,
	"b_subs_joined_20": `SELECT COUNT(*)::int FROM gomosub_memberships gm WHERE gm.user_id = $1`,
	"b_sub_created":    `SELECT COUNT(*)::int FROM boards b WHERE b.owner_id = $1::uuid AND COALESCE(b.is_gomosub, FALSE)`,
	"b_streak_30": `SELECT CASE WHEN (SELECT MAX(visit_date) FROM user_daily_visits WHERE user_id = $1) >= CURRENT_DATE - 1 THEN COALESCE((
  SELECT COUNT(*)::int FROM (
    SELECT visit_date, ROW_NUMBER() OVER (ORDER BY visit_date DESC) AS rn
    FROM user_daily_visits WHERE user_id = $1
  ) t
  WHERE t.visit_date = ((SELECT MAX(visit_date) FROM user_daily_visits WHERE user_id = $1) - ((t.rn - 1) || ' days')::interval)::date
), 0) ELSE 0 END`,
	"b_grass": `SELECT CASE WHEN EXISTS (
  SELECT 1 FROM (
    SELECT visit_date, LAG(visit_date) OVER (ORDER BY visit_date) AS prev
    FROM user_daily_visits WHERE user_id = $1
  ) t WHERE t.prev IS NOT NULL AND (t.visit_date - t.prev) >= 3
) THEN 1 ELSE 0 END`,
	"b_night_watch": `SELECT CASE WHEN EXISTS (
  SELECT 1 FROM threads t WHERE t.user_id = $1 AND EXTRACT(HOUR FROM t.created_at) BETWEEN 3 AND 4
  UNION ALL
  SELECT 1 FROM posts p WHERE p.user_id = $1 AND EXTRACT(HOUR FROM p.created_at) BETWEEN 3 AND 4
  UNION ALL
  SELECT 1 FROM profile_wall_posts w WHERE w.author_id = $1 AND EXTRACT(HOUR FROM w.created_at) BETWEEN 3 AND 4
  UNION ALL
  SELECT 1 FROM profile_wall_post_comments wc WHERE wc.user_id = $1 AND EXTRACT(HOUR FROM wc.created_at) BETWEEN 3 AND 4
) THEN 1 ELSE 0 END`,
	"b_anon_gift": `SELECT CASE WHEN EXISTS (
  SELECT 1 FROM user_gifts WHERE sender_id = $1 AND is_anonymous = TRUE
) THEN 1 ELSE 0 END`,
}

// firstStepsQuests lists the 9 onboarding quests the meta quest counts.
func firstStepsQuests() []string {
	return []string{
		"qs_avatar", "qs_bio", "qs_first_thread", "qs_first_wall",
		"qs_first_comment", "qs_like_given", "qs_sub_join", "qs_follow", "qs_style",
	}
}
