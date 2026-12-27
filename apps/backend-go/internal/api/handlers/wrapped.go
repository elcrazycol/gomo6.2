package handlers

import (
	"database/sql"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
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
