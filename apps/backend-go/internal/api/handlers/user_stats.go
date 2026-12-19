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
	"github.com/gomo6/backend/internal/privacy"
	"github.com/google/uuid"
)

// Garma weights — MUST stay in sync with profiles.snapshotStatsSQL and
// migration 184_unified_posts_comments_stats.sql. Unified content model:
// a post is any thread or wall post, a comment is any comment under a post,
// and likes are upvotes received.
const (
	gwPost           = 1.0
	gwComment        = 0.5
	gwUpvoteReceived = 1.0
)

const (
	// Activity window bounds for the daily series coming from the ledger.
	defaultActivityDays = 30
	maxActivityDays     = 365
)

// statsTotals mirrors the unified counters in users.*. They are a snapshot:
// refreshed by the periodic sweep (see profiles.StatsSweepLoop), so they can lag
// a couple of minutes behind the last interaction.
type statsTotals struct {
	Posts          int64 `json:"posts"`
	Comments       int64 `json:"comments"`
	LikesReceived  int64 `json:"likes_received"`
	LikesGiven     int64 `json:"likes_given"`
	ViewsReceived  int64 `json:"views_received"`
	Garma          int64 `json:"garma"`
	SessionMinutes int64 `json:"session_minutes"`
}

// garmaBreakdownEntry is one weighted term of the garma formula.
type garmaBreakdownEntry struct {
	Key    string  `json:"key"`
	Weight float64 `json:"weight"`
	Raw    int64   `json:"raw"`
	Value  float64 `json:"value"`
}

// activityDay is one day of the ledger-derived activity series.
type activityDay struct {
	Date   string `json:"date"`
	Events int64  `json:"events"`
}

// userStatsResponse is the payload of GET /users/:id/stats.
type userStatsResponse struct {
	UserID   string `json:"user_id"`
	Username string `json:"username"`
	// CanView is false for a private profile the viewer may not see: nothing
	// else in the payload is meaningful then.
	CanView bool `json:"can_view"`
	// StatsHidden is true when the profile is visible but its stats are not
	// (private_hide_stats, or a private profile seen by a non-friend).
	StatsHidden bool `json:"stats_hidden"`
	// Detailed is true when the breakdown + activity series are included
	// (owner, or show_detailed_stats for a non-owner).
	Detailed       bool                  `json:"detailed"`
	Totals         *statsTotals          `json:"totals"`
	GarmaBreakdown []garmaBreakdownEntry `json:"garma_breakdown"`
	ActivityDaily  []activityDay         `json:"activity_daily"`
	ActivityDays   int                   `json:"activity_days"`
	// ActivitySeries holds per-kind daily counts from the source tables, so the
	// charts have the user's full history (the ledger only starts at deploy).
	// Keys: posts, comments, likes_received.
	ActivitySeries map[string][]activityDay `json:"activity_series"`
	// ComputedAt is when this response was assembled. The counters themselves
	// are refreshed by the ~2-minute snapshot sweep.
	ComputedAt time.Time `json:"computed_at"`
}

// GetUserStats returns a user's profile statistics in one response: the
// snapshot totals (users.*), the garma formula broken down by term, and the
// daily activity series from the append-only activity ledger.
//
// It replaces the previous stats page, which issued ~10 requests (posts,
// threads, wall posts/comments, four like/reply RPCs, session time) and
// reconstructed the garma breakdown with clientside heuristics. Everything the
// page shows now comes from one call.
//
// Visibility follows the same rules the rest of the profile surface enforces:
// a private profile seen by a non-friend returns can_view=false; private_hide_stats
// returns stats_hidden=true. The detailed breakdown/activity additionally require
// show_detailed_stats for non-owners; per-metric stats_visibility toggles remain a
// client-side display filter (they hide bars, not the underlying public totals).
func (h *ProfilesHandler) GetUserStats(c *gin.Context) {
	userID := c.Param("id")
	if _, err := uuid.Parse(userID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user_id"))
		return
	}

	var viewerID string
	if claims, exists := c.Get("claims"); exists {
		if uc, ok := claims.(*auth.Claims); ok {
			viewerID = uc.UserID
		}
	}

	// Username is public (it is in /profiles too) and the profile page needs it
	// even when the stats themselves are hidden; the same read tells us whether
	// the user exists at all.
	username, totals, err := h.loadStatsHeader(userID)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("User not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	visMap, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, []string{userID})
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	vis := visMap[userID]

	days := parseActivityDays(c.Query("days"))
	resp := userStatsResponse{
		UserID:       userID,
		Username:     username,
		ActivityDays: days,
		ComputedAt:   time.Now().UTC(),
	}

	if vis.Blocked || vis.AnonymousFor(viewerID, userID) {
		// Blocked or anonymous: nothing leaks.
		c.JSON(http.StatusOK, models.SuccessResponse(resp))
		return
	}
	resp.CanView = true
	isOwner := viewerID != "" && viewerID == userID
	if !isOwner && !vis.AllowsFor(vis.Config.StatsVisibility, viewerID, userID) {
		resp.StatsHidden = true
		c.JSON(http.StatusOK, models.SuccessResponse(resp))
		return
	}

	resp.Totals = totals
	if !isOwner {
		// Total time on the site is a behavioural metric, not a vanity counter.
		resp.Totals.SessionMinutes = 0
	}
	// The owner always sees their own full picture (and their own per-metric
	// toggles never hide anything from them); a non-owner needs
	// show_detailed_stats.
	if isOwner || vis.Config.ShowDetailedStats {
		resp.Detailed = true
		resp.GarmaBreakdown = h.loadGarmaBreakdown(userID)
		resp.ActivityDaily = h.loadActivityDaily(userID, days)
		resp.ActivitySeries = h.loadActivitySeries(userID, days)
		if !isOwner {
			h.applyStatsMetricVisibility(&resp, vis.Config.StatsMetrics)
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(resp))
}

// parseActivityDays clamps the requested window into [1, maxActivityDays].
func parseActivityDays(raw string) int {
	days := defaultActivityDays
	if raw == "" {
		return days
	}
	if n, err := strconv.Atoi(raw); err == nil && n > 0 {
		days = n
	}
	if days > maxActivityDays {
		days = maxActivityDays
	}
	return days
}

// loadStatsHeader reads the user's username and snapshot counters. It returns
// sql.ErrNoRows for an unknown id (the handler maps that to 404).
func (h *ProfilesHandler) loadStatsHeader(userID string) (string, *statsTotals, error) {
	var (
		username string
		t        statsTotals
	)
	err := h.db.QueryRow(`
		SELECT username,
		       COALESCE(post_count, 0), COALESCE(comment_count, 0),
		       COALESCE(likes_received_count, 0), COALESCE(likes_given_count, 0),
		       COALESCE(views_received_count, 0), COALESCE(garma, 0),
		       COALESCE((SELECT FLOOR(SUM(total_minutes))::int FROM user_session_time WHERE user_id = $1), 0)
		FROM users WHERE id = $1`, userID).
		Scan(&username,
			&t.Posts, &t.Comments,
			&t.LikesReceived, &t.LikesGiven, &t.ViewsReceived, &t.Garma,
			&t.SessionMinutes)
	if err != nil {
		return "", nil, err
	}
	return username, &t, nil
}

// loadGarmaBreakdown returns the weighted terms of the garma formula. It is one
// query with scalar subqueries and only runs on this endpoint, so its cost is
// irrelevant compared with the old client-side reconstruction. A failure is
// non-fatal — the caller returns an empty breakdown rather than failing the
// whole stats request.
func (h *ProfilesHandler) loadGarmaBreakdown(userID string) []garmaBreakdownEntry {
	var (
		posts, comments        int64
		upvotesReceived        int64
		sessionBuckets, achExp int64
	)
	err := h.db.QueryRow(`
		SELECT
		  (SELECT COUNT(*)::int FROM threads WHERE user_id = $1)
		    + (SELECT COUNT(*)::int FROM profile_wall_posts WHERE author_id = $1),
		  (SELECT COUNT(*)::int FROM posts WHERE user_id = $1)
		    + (SELECT COUNT(*)::int FROM profile_wall_post_comments WHERE user_id = $1),
		  (SELECT COUNT(*)::int FROM thread_votes tv
		     INNER JOIN threads th ON th.id = tv.thread_id WHERE th.user_id = $1 AND tv.value = 1)
		    + (SELECT COUNT(*)::int FROM profile_wall_post_votes wv
		     INNER JOIN profile_wall_posts wp ON wp.id = wv.post_id WHERE wp.author_id = $1 AND wv.value = 1)
		    + (SELECT COUNT(*)::int FROM post_votes pv
		     INNER JOIN posts po ON po.id = pv.post_id WHERE po.user_id = $1 AND pv.value = 1)
		    + (SELECT COUNT(*)::int FROM profile_wall_comment_votes cv
		     INNER JOIN profile_wall_post_comments wc ON wc.id = cv.comment_id WHERE wc.user_id = $1 AND cv.value = 1),
		  (SELECT COALESCE(FLOOR(SUM(total_minutes)::numeric / 30), 0)::int
		     FROM user_session_time WHERE user_id = $1),
		  (SELECT COALESCE(SUM(CAST((l.value->>'reward_value') AS integer)), 0)::int
		     FROM user_achievements ua
		     JOIN achievements a ON a.id = ua.achievement_id
		     CROSS JOIN LATERAL jsonb_array_elements(a.levels) l
		     WHERE ua.user_id = $1
		       AND (l.value->>'reward_type') = 'garma'
		       AND (l.value->>'level')::int <= ua.current_level)`,
		userID,
	).Scan(&posts, &comments, &upvotesReceived, &sessionBuckets, &achExp)
	if err != nil {
		return []garmaBreakdownEntry{}
	}

	entry := func(key string, raw int64, weight float64) garmaBreakdownEntry {
		return garmaBreakdownEntry{Key: key, Raw: raw, Weight: weight, Value: float64(raw) * weight}
	}
	return []garmaBreakdownEntry{
		entry("posts", posts, gwPost),
		entry("comments", comments, gwComment),
		entry("likes_received", upvotesReceived, gwUpvoteReceived),
		entry("session_time", sessionBuckets, 1.0),
		entry("achievements", achExp, 1.0),
	}
}

// loadActivityDaily reads the daily activity series from the append-only ledger.
// Days without events are simply absent; the client fills the gaps.
func (h *ProfilesHandler) loadActivityDaily(userID string, days int) []activityDay {
	rows, err := h.db.Query(`
		SELECT (created_at AT TIME ZONE 'UTC')::date::text, COUNT(*)::int
		FROM user_activity_events
		WHERE user_id = $1 AND created_at >= NOW() - ($2 || ' days')::interval
		GROUP BY 1
		ORDER BY 1`, userID, days)
	if err != nil {
		return []activityDay{}
	}
	defer rows.Close()

	out := []activityDay{}
	for rows.Next() {
		var d activityDay
		if err := rows.Scan(&d.Date, &d.Events); err != nil {
			return out
		}
		out = append(out, d)
	}
	return out
}

// loadActivitySeries returns per-kind daily counts from the SOURCE TABLES, so
// the charts carry the user's full history (the ledger only starts at deploy).
// One query with UNION ALL branches, bounded by the requested window; it only
// runs on this endpoint. Keys match the unified content model: posts,
// comments and likes_received (upvotes).
func (h *ProfilesHandler) loadActivitySeries(userID string, days int) map[string][]activityDay {
	out := map[string][]activityDay{}
	cutoff := time.Now().UTC().Add(-time.Duration(days) * 24 * time.Hour)

	rows, err := h.db.Query(`
		SELECT kind, day, SUM(cnt)::int AS cnt FROM (
		  SELECT 'posts' AS kind, (created_at AT TIME ZONE 'UTC')::date::text AS day, COUNT(*)::int AS cnt
		    FROM threads WHERE user_id = $1 AND created_at >= $2 GROUP BY 2
		  UNION ALL
		  SELECT 'posts', (created_at AT TIME ZONE 'UTC')::date::text, COUNT(*)::int
		    FROM profile_wall_posts WHERE author_id = $1 AND created_at >= $2 GROUP BY 2
		  UNION ALL
		  SELECT 'comments', (created_at AT TIME ZONE 'UTC')::date::text, COUNT(*)::int
		    FROM posts WHERE user_id = $1 AND created_at >= $2 GROUP BY 2
		  UNION ALL
		  SELECT 'comments', (created_at AT TIME ZONE 'UTC')::date::text, COUNT(*)::int
		    FROM profile_wall_post_comments WHERE user_id = $1 AND created_at >= $2 GROUP BY 2
		  UNION ALL
		  SELECT 'likes_received', (tv.created_at AT TIME ZONE 'UTC')::date::text, COUNT(*)::int
		    FROM thread_votes tv JOIN threads th ON th.id = tv.thread_id
		    WHERE th.user_id = $1 AND tv.value = 1 AND tv.created_at >= $2 GROUP BY 2
		  UNION ALL
		  SELECT 'likes_received', (wv.created_at AT TIME ZONE 'UTC')::date::text, COUNT(*)::int
		    FROM profile_wall_post_votes wv JOIN profile_wall_posts wp ON wp.id = wv.post_id
		    WHERE wp.author_id = $1 AND wv.value = 1 AND wv.created_at >= $2 GROUP BY 2
		  UNION ALL
		  SELECT 'likes_received', (pv.created_at AT TIME ZONE 'UTC')::date::text, COUNT(*)::int
		    FROM post_votes pv JOIN posts po ON po.id = pv.post_id
		    WHERE po.user_id = $1 AND pv.value = 1 AND pv.created_at >= $2 GROUP BY 2
		  UNION ALL
		  SELECT 'likes_received', (cv.created_at AT TIME ZONE 'UTC')::date::text, COUNT(*)::int
		    FROM profile_wall_comment_votes cv JOIN profile_wall_post_comments wc ON wc.id = cv.comment_id
		    WHERE wc.user_id = $1 AND cv.value = 1 AND cv.created_at >= $2 GROUP BY 2
		) x
		GROUP BY kind, day
		ORDER BY day`, userID, cutoff)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var kind, day string
		var cnt int64
		if err := rows.Scan(&kind, &day, &cnt); err != nil {
			return out
		}
		out[kind] = append(out[kind], activityDay{Date: day, Events: cnt})
	}
	return out
}

// applyStatsMetricVisibility filters the detailed stats payload by the owner's
// per-metric toggles. New configs use the unified keys (posts / comments /
// likes); legacy configs using threads / postLikes / threadLikes / replies are
// still honoured as a fallback.
func (h *ProfilesHandler) applyStatsMetricVisibility(resp *userStatsResponse, metrics map[string]bool) {
	if resp == nil || resp.Totals == nil {
		return
	}
	on := func(key string) bool { return metrics[key] }
	commentsOn := on("comments")
	if _, ok := metrics["comments"]; !ok {
		commentsOn = on("replies")
	}
	likesOn := on("likes")
	if _, ok := metrics["likes"]; !ok {
		likesOn = on("postLikes") || on("threadLikes")
	}
	if !on("garma") {
		resp.Totals.Garma = 0
	}
	if !on("posts") {
		resp.Totals.Posts = 0
	}
	if !commentsOn {
		resp.Totals.Comments = 0
	}
	if !likesOn {
		resp.Totals.LikesReceived = 0
		resp.Totals.LikesGiven = 0
	}
	if !on("time") {
		resp.Totals.SessionMinutes = 0
	}

	metricFor := map[string]string{
		"posts": "posts", "comments": "comments", "likes_received": "likes",
		"session_time": "time", "achievements": "garma",
	}
	kept := resp.GarmaBreakdown[:0]
	for _, entry := range resp.GarmaBreakdown {
		if key, ok := metricFor[entry.Key]; ok {
			visible := on(key)
			if key == "comments" {
				visible = commentsOn
			} else if key == "likes" {
				visible = likesOn
			}
			if !visible {
				continue
			}
		}
		kept = append(kept, entry)
	}
	resp.GarmaBreakdown = kept

	seriesFor := map[string]string{
		"posts": "posts", "comments": "comments", "likes_received": "likes",
	}
	for kind, series := range resp.ActivitySeries {
		key, known := seriesFor[kind]
		visible := true
		if known {
			visible = on(key)
			if key == "comments" {
				visible = commentsOn
			} else if key == "likes" {
				visible = likesOn
			}
		}
		if !visible {
			delete(resp.ActivitySeries, kind)
			continue
		}
		resp.ActivitySeries[kind] = series
	}
}
