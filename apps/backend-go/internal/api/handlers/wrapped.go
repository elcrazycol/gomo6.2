package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/publicid"
)

// WrappedStats is the owner-only Gomo Wrapped year summary.
//
// Privacy model: the endpoint has no user id parameter — it always reads the
// authenticated caller's own id, so it can never expose a private profile or
// hidden content to someone else. Private/E2E messenger and Notes messages are
// deliberately NOT counted: the server cannot read them and must not try.
type WrappedStats struct {
	Year        int       `json:"year"`
	GeneratedAt time.Time `json:"generated_at"`

	// Content created during the year.
	Threads       int `json:"threads"`
	ThreadReplies int `json:"thread_replies"`
	WallPosts     int `json:"wall_posts"`
	WallComments  int `json:"wall_comments"`
	// Aggregates matching the public stats model:
	// Posts = threads + wall posts; Comments = thread replies + wall comments.
	Posts    int `json:"posts"`
	Comments int `json:"comments"`

	// Social activity during the year.
	LikesReceived int `json:"likes_received"`
	LikesGiven    int `json:"likes_given"`
	FriendsMade   int `json:"friends_made"`
	GiftsReceived int `json:"gifts_received"`
	GiftsSent     int `json:"gifts_sent"`
	// DropsEarned is incoming drops net of clawbacks taken for removed/revoked
	// rewards; DropsSpent is every outgoing drops movement except clawbacks.
	DropsEarned int64 `json:"drops_earned"`
	DropsSpent  int64 `json:"drops_spent"`

	// Visit rhythm during the year.
	ActiveDays int `json:"active_days"`
	BestStreak int `json:"best_streak"`

	// Most-used GomoSub/board (by threads created in the year), when any.
	TopBoardName    string `json:"top_board_name,omitempty"`
	TopBoardSlug    string `json:"top_board_slug,omitempty"`
	TopBoardThreads int    `json:"top_board_threads"`

	// Highlights of the year. MostViewedPost / MostUpvotedPost are the
	// owner's threads and wall posts created during the year; nil when none.
	MostViewedPost  *WrappedPost `json:"most_viewed_post,omitempty"`
	MostUpvotedPost *WrappedPost `json:"most_upvoted_post,omitempty"`
	// RarestAchievement is the owned milestone level or active award with the
	// smallest owner share, when the user owns any badge.
	RarestAchievement *WrappedAchievement `json:"rarest_achievement,omitempty"`
	// AchievementsEarned counts badge levels (milestones) and hand-granted
	// awards received during the year.
	AchievementsEarned int `json:"achievements_earned"`
}

// WrappedPost is a compact card for the year's most viewed / most upvoted
// owner-authored post (thread or profile-wall post).
type WrappedPost struct {
	Kind     string `json:"kind"` // "thread" | "wall_post"
	ID       string `json:"id"`
	PublicID *int64 `json:"public_id,omitempty"`
	Title    string `json:"title"`
	Excerpt  string `json:"excerpt,omitempty"`
	Href     string `json:"href"`
	Views    int64  `json:"views"`
	Upvotes  int64  `json:"upvotes"`
}

// WrappedAchievement describes the rarest badge the owner has. Catalog strings
// are i18n keys for code badges (title/name_key) and plain text for admin awards.
type WrappedAchievement struct {
	GroupKey    string            `json:"group_key"`
	Title       string            `json:"title,omitempty"`
	Name        string            `json:"name,omitempty"`
	NameKey     string            `json:"name_key,omitempty"`
	Icon        string            `json:"icon"`
	Kind        string            `json:"kind"`
	Level       int               `json:"level"`
	OwnerShare  *float64          `json:"owner_share,omitempty"`
	ImageURL    string            `json:"image_url,omitempty"`
	LevelImages map[string]string `json:"level_images,omitempty"`
}

// GetMyWrapped — GET /api/v1/wrapped?year=YYYY.
// Owner-only year summary for the Gomo Wrapped interactive slides. Only the
// caller's own id is queried; a missing year defaults to the current UTC year.
func (h *ProfilesHandler) GetMyWrapped(c *gin.Context) {
	var claims *auth.Claims
	if v, ok := c.Get("claims"); ok {
		claims, _ = v.(*auth.Claims)
	}
	if claims == nil || claims.UserID == "" {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Authentication required"))
		return
	}

	now := time.Now().UTC()
	year := now.Year()
	if raw := c.Query("year"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 2000 || parsed > year {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid year"))
			return
		}
		year = parsed
	}
	start := time.Date(year, time.January, 1, 0, 0, 0, 0, time.UTC)
	end := start.AddDate(1, 0, 0)
	ctx := c.Request.Context()

	var out WrappedStats
	out.Year = year
	out.GeneratedAt = now
	err := h.db.QueryRowContext(ctx, `
		SELECT
			(SELECT COUNT(*)::int FROM threads
			  WHERE user_id = $1 AND created_at >= $2 AND created_at < $3),
			(SELECT COUNT(*)::int FROM profile_wall_posts
			  WHERE author_id = $1 AND created_at >= $2 AND created_at < $3),
			(SELECT COUNT(*)::int FROM posts
			  WHERE user_id = $1 AND created_at >= $2 AND created_at < $3),
			(SELECT COUNT(*)::int FROM profile_wall_post_comments
			  WHERE user_id = $1 AND NOT COALESCE(is_deleted, false)
			    AND created_at >= $2 AND created_at < $3),
			(
				(SELECT COUNT(*)::int FROM thread_votes v
				   JOIN threads t ON t.id = v.thread_id
				  WHERE t.user_id = $1 AND v.value = 1
				    AND v.created_at >= $2 AND v.created_at < $3)
				+ (SELECT COUNT(*)::int FROM profile_wall_post_votes v
				     JOIN profile_wall_posts w ON w.id = v.post_id
				    WHERE w.author_id = $1 AND v.value = 1
				      AND v.created_at >= $2 AND v.created_at < $3)
				+ (SELECT COUNT(*)::int FROM post_votes v
				     JOIN posts p ON p.id = v.post_id
				    WHERE p.user_id = $1 AND v.value = 1
				      AND v.created_at >= $2 AND v.created_at < $3)
				+ (SELECT COUNT(*)::int FROM profile_wall_comment_votes v
				     JOIN profile_wall_post_comments wc ON wc.id = v.comment_id
				    WHERE wc.user_id = $1 AND NOT COALESCE(wc.is_deleted, false)
				      AND v.value = 1
				      AND v.created_at >= $2 AND v.created_at < $3)
			),
			(
				(SELECT COUNT(*)::int FROM thread_votes
				  WHERE user_id = $1 AND value = 1
				    AND created_at >= $2 AND created_at < $3)
				+ (SELECT COUNT(*)::int FROM profile_wall_post_votes
				    WHERE user_id = $1 AND value = 1
				      AND created_at >= $2 AND created_at < $3)
				+ (SELECT COUNT(*)::int FROM post_votes
				    WHERE user_id = $1 AND value = 1
				      AND created_at >= $2 AND created_at < $3)
				+ (SELECT COUNT(*)::int FROM profile_wall_comment_votes
				    WHERE user_id = $1 AND value = 1
				      AND created_at >= $2 AND created_at < $3)
			),
			(SELECT COUNT(*)::int FROM friendships
			  WHERE (user1_id = $1 OR user2_id = $1)
			    AND created_at >= $2 AND created_at < $3),
			(SELECT COUNT(*)::int FROM user_gifts
			  WHERE recipient_id = $1 AND created_at >= $2 AND created_at < $3),
			(SELECT COUNT(*)::int FROM user_gifts
			  WHERE sender_id = $1 AND created_at >= $2 AND created_at < $3),
			(SELECT COALESCE(SUM(amount), 0)::bigint FROM drops_transactions
			  WHERE user_id = $1 AND currency = 'drops'
			    AND (amount > 0 OR type = 'quest_clawback')
			    AND created_at >= $2 AND created_at < $3),
			(SELECT COALESCE(SUM(GREATEST(0, -amount)), 0)::bigint FROM drops_transactions
			  WHERE user_id = $1 AND currency = 'drops' AND amount < 0
			    AND type <> 'quest_clawback'
			    AND created_at >= $2 AND created_at < $3)`,
		claims.UserID, start, end).
		Scan(&out.Threads, &out.WallPosts, &out.ThreadReplies, &out.WallComments,
			&out.LikesReceived, &out.LikesGiven, &out.FriendsMade,
			&out.GiftsReceived, &out.GiftsSent, &out.DropsEarned, &out.DropsSpent)
	if err != nil {
		httpx.ServerError(c, "load wrapped stats", err)
		return
	}
	out.Posts = out.Threads + out.WallPosts
	out.Comments = out.ThreadReplies + out.WallComments

	// Most-used board by threads created in the year. No threads -> no top board.
	if err := h.db.QueryRowContext(ctx, `
		SELECT COALESCE(b.name, ''), COALESCE(b.slug, ''), COUNT(*)::int
		FROM threads t
		JOIN boards b ON b.id = t.board_id
		WHERE t.user_id = $1 AND t.created_at >= $2 AND t.created_at < $3
		GROUP BY b.id, b.name, b.slug
		ORDER BY COUNT(*) DESC, b.name ASC
		LIMIT 1`, claims.UserID, start, end).
		Scan(&out.TopBoardName, &out.TopBoardSlug, &out.TopBoardThreads); err != nil && err != sql.ErrNoRows {
		httpx.ServerError(c, "load wrapped top board", err)
		return
	}

	out.MostViewedPost, err = h.loadWrappedTopPost(ctx, claims.UserID, start, end, wrappedTopViewedQuery)
	if err != nil {
		httpx.ServerError(c, "load wrapped most viewed post", err)
		return
	}
	out.MostUpvotedPost, err = h.loadWrappedTopPost(ctx, claims.UserID, start, end, wrappedTopUpvotedQuery)
	if err != nil {
		httpx.ServerError(c, "load wrapped most upvoted post", err)
		return
	}
	out.RarestAchievement, err = h.loadWrappedRarestAchievement(ctx, claims.UserID)
	if err != nil {
		httpx.ServerError(c, "load wrapped rarest achievement", err)
		return
	}
	if err := h.db.QueryRowContext(ctx, `
		WITH earned AS (
			SELECT DISTINCT
				COALESCE(params->>'group_key', params->>'award_key') AS badge_key,
				COALESCE(NULLIF(params->>'level', '')::int, 1) AS level
			FROM notifications
			WHERE user_id = $1
			  AND type IN ('badge_granted', 'achievement_unlock')
			  AND COALESCE(params->>'group_key', params->>'award_key') IS NOT NULL
			  AND created_at >= $2 AND created_at < $3
		)
		SELECT COUNT(*)::int FROM earned`, claims.UserID, start, end).
		Scan(&out.AchievementsEarned); err != nil {
		httpx.ServerError(c, "load wrapped achievements count", err)
		return
	}

	// Visit rhythm: count active days and the longest consecutive-day streak
	// inside the requested year.
	visitRows, err := h.db.QueryContext(ctx, `
		SELECT visit_date FROM user_daily_visits
		WHERE user_id = $1 AND visit_date >= $2::date AND visit_date < $3::date
		ORDER BY visit_date`, claims.UserID, start, end)
	if err != nil {
		httpx.ServerError(c, "load wrapped visits", err)
		return
	}
	dates := make([]time.Time, 0)
	for visitRows.Next() {
		var day time.Time
		if err := visitRows.Scan(&day); err != nil {
			visitRows.Close()
			httpx.ServerError(c, "scan wrapped visit", err)
			return
		}
		dates = append(dates, day)
	}
	if err := visitRows.Err(); err != nil {
		visitRows.Close()
		httpx.ServerError(c, "iterate wrapped visits", err)
		return
	}
	visitRows.Close()
	out.ActiveDays = len(dates)
	out.BestStreak = longestVisitStreak(dates)

	c.JSON(http.StatusOK, models.SuccessResponse(out))
}

// longestVisitStreak returns the longest run of consecutive UTC calendar days
// in a sorted list of distinct visit dates.
func longestVisitStreak(dates []time.Time) int {
	best, current := 0, 0
	var prev time.Time
	for i, raw := range dates {
		day := time.Date(raw.Year(), raw.Month(), raw.Day(), 0, 0, 0, 0, time.UTC)
		if i == 0 {
			current = 1
		} else if day.Equal(prev) {
			continue
		} else if day.Sub(prev) == 24*time.Hour {
			current++
		} else {
			current = 1
		}
		if current > best {
			best = current
		}
		prev = day
	}
	return best
}

const wrappedTopPostSelect = `
WITH candidates AS (
	SELECT 'thread' AS kind, t.id::text AS id, t.public_id, t.title,
	       LEFT(COALESCE(t.content, ''), 180) AS excerpt,
	       COALESCE(t.views_count, 0)::bigint AS views_count,
	       COALESCE(t.upvotes_count, 0)::bigint AS upvotes_count,
	       COALESCE(b.slug, '') AS board_slug,
	       COALESCE(b.is_gomosub, false) AS board_is_gomosub,
	       NULL::bigint AS wall_owner_public_id,
	       NULL::text AS wall_owner_id
	FROM threads t
	LEFT JOIN boards b ON b.id = t.board_id
	WHERE t.user_id = $1 AND t.created_at >= $2 AND t.created_at < $3
	UNION ALL
	SELECT 'wall_post', p.id::text, p.public_id, COALESCE(p.title, ''),
	       LEFT(COALESCE(p.content, ''), 180),
	       COALESCE(p.views_count, 0)::bigint,
	       COALESCE(p.upvotes_count, 0)::bigint,
	       '', false,
	       owner.public_id, owner.id::text
	FROM profile_wall_posts p
	JOIN users owner ON owner.id = p.user_id
	WHERE p.author_id = $1 AND p.created_at >= $2 AND p.created_at < $3
	  AND COALESCE(p.is_hidden, false) = false
)
SELECT kind, id, public_id, title, excerpt, views_count, upvotes_count,
       board_slug, board_is_gomosub, wall_owner_public_id, wall_owner_id
FROM candidates
`

var (
	wrappedTopViewedQuery  = wrappedTopPostSelect + `ORDER BY views_count DESC, upvotes_count DESC, id DESC LIMIT 1`
	wrappedTopUpvotedQuery = wrappedTopPostSelect + `ORDER BY upvotes_count DESC, views_count DESC, id DESC LIMIT 1`
)

func wrappedPublicParam(publicID sql.NullInt64, fallback string) string {
	if publicID.Valid {
		v := publicID.Int64
		return publicid.Normalize(&v, fallback)
	}
	return publicid.Normalize(nil, fallback)
}

func (h *ProfilesHandler) loadWrappedTopPost(ctx context.Context, userID string, start, end time.Time, query string) (*WrappedPost, error) {
	var (
		post              WrappedPost
		publicID          sql.NullInt64
		boardSlug         string
		boardIsGomosub    bool
		wallOwnerPublicID sql.NullInt64
		wallOwnerID       sql.NullString
	)
	err := h.db.QueryRowContext(ctx, query, userID, start, end).Scan(
		&post.Kind, &post.ID, &publicID, &post.Title, &post.Excerpt,
		&post.Views, &post.Upvotes, &boardSlug, &boardIsGomosub,
		&wallOwnerPublicID, &wallOwnerID,
	)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if publicID.Valid {
		v := publicID.Int64
		post.PublicID = &v
	}
	if post.Kind == "wall_post" {
		ownerParam := wrappedPublicParam(wallOwnerPublicID, wallOwnerID.String)
		postParam := wrappedPublicParam(publicID, post.ID)
		post.Href = "/profile/" + ownerParam + "/wall/" + postParam
	} else {
		postParam := wrappedPublicParam(publicID, post.ID)
		if boardSlug == "" {
			post.Href = "/thread/" + postParam
		} else if boardIsGomosub {
			post.Href = "/g/" + boardSlug + "/thread/" + postParam
		} else {
			post.Href = "/" + boardSlug + "/thread/" + postParam
		}
	}
	return &post, nil
}

func (h *ProfilesHandler) loadWrappedRarestAchievement(ctx context.Context, userID string) (*WrappedAchievement, error) {
	var (
		ach         WrappedAchievement
		ownerShare  sql.NullFloat64
		levelImages string
	)
	err := h.db.QueryRowContext(ctx, `
		WITH owned AS (
			SELECT a.group_key,
			       COALESCE(a.title, a.name, '') AS title,
			       COALESCE(a.levels -> GREATEST(ua.current_level - 1, 0) ->> 'name_key', '') AS name_key,
			       COALESCE(a.icon, 'sparkles') AS icon,
			       COALESCE(a.kind, 'milestone') AS kind,
			       ua.current_level AS level,
			       (a.owner_share ->> ua.current_level::text)::float8 AS owner_share,
			       COALESCE(a.image_url, '') AS image_url,
			       COALESCE(a.level_images, '{}'::jsonb)::text AS level_images,
			       ua.unlocked_at
			FROM user_achievements ua
			JOIN achievements a ON a.id = ua.achievement_id
			WHERE ua.user_id = $1 AND ua.current_level > 0
			UNION ALL
			SELECT a.group_key,
			       COALESCE(a.title, a.name, ''),
			       '',
			       COALESCE(a.icon, 'sparkles'),
			       'award',
			       1,
			       (a.owner_share ->> '1')::float8,
			       COALESCE(a.image_url, ''),
			       COALESCE(a.level_images, '{}'::jsonb)::text,
			       ua.awarded_at
			FROM user_awards ua
			JOIN achievements a ON a.group_key = ua.award_key
			WHERE ua.user_id = $1 AND ua.revoked_at IS NULL
		)
		SELECT group_key, title, name_key, icon, kind, level, owner_share, image_url, level_images
		FROM owned
		ORDER BY owner_share ASC NULLS LAST, unlocked_at DESC NULLS LAST
		LIMIT 1`, userID).Scan(
		&ach.GroupKey, &ach.Title, &ach.NameKey, &ach.Icon, &ach.Kind,
		&ach.Level, &ownerShare, &ach.ImageURL, &levelImages,
	)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	ach.Name = ach.Title
	if ownerShare.Valid {
		v := ownerShare.Float64
		ach.OwnerShare = &v
	}
	if levelImages != "" {
		var imgs map[string]string
		if json.Unmarshal([]byte(levelImages), &imgs) == nil && len(imgs) > 0 {
			ach.LevelImages = imgs
		}
	}
	return &ach, nil
}
