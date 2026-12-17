package handlers

import (
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
)

type feedStatsSummary struct {
	Impressions int64   `json:"impressions"`
	Clicks      int64   `json:"clicks"`
	CTR         float64 `json:"ctr"`
}

type feedStatsDay struct {
	Day         string  `json:"day"`
	Impressions int64   `json:"impressions"`
	Clicks      int64   `json:"clicks"`
	CTR         float64 `json:"ctr"`
}

type feedStatsItem struct {
	ItemType       string  `json:"item_type"`
	ItemID         string  `json:"item_id"`
	Title          string  `json:"title"`
	Content        string  `json:"content"`
	AuthorUsername string  `json:"author_username"`
	Impressions    int64   `json:"impressions"`
	Clicks         int64   `json:"clicks"`
	CTR            float64 `json:"ctr"`
}

func ctr(clicks, impressions int64) float64 {
	if impressions <= 0 {
		return 0
	}
	return float64(clicks) / float64(impressions)
}

// GetFeedStats returns minimal feed analytics (impressions, clicks, CTR) over
// the last N days: overall summary, per-day series and top items.
//
// GET /api/v1/moderation/feed-stats?days=7
func (h *FeedHandler) GetFeedStats(c *gin.Context) {
	days := 7
	if raw := c.Query("days"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			days = n
		}
	}
	if days > 90 {
		days = 90
	}
	since := time.Now().UTC().AddDate(0, 0, -days)

	var summary feedStatsSummary
	if err := h.db.QueryRow(`
		SELECT COALESCE(COUNT(*) FILTER (WHERE event = 'impression'), 0)::bigint,
		       COALESCE(COUNT(*) FILTER (WHERE event = 'click'), 0)::bigint
		FROM feed_events WHERE created_at >= $1`, since).Scan(&summary.Impressions, &summary.Clicks); err != nil {
		httpx.ServerError(c, "feed stats summary", err)
		return
	}
	summary.CTR = ctr(summary.Clicks, summary.Impressions)

	daily := make([]feedStatsDay, 0)
	rows, err := h.db.Query(`
		SELECT TO_CHAR(DATE_TRUNC('day', created_at), 'YYYY-MM-DD') AS day,
		       COALESCE(COUNT(*) FILTER (WHERE event = 'impression'), 0)::bigint,
		       COALESCE(COUNT(*) FILTER (WHERE event = 'click'), 0)::bigint
		FROM feed_events
		WHERE created_at >= $1
		GROUP BY 1
		ORDER BY 1`, since)
	if err != nil {
		httpx.ServerError(c, "feed stats daily", err)
		return
	}
	for rows.Next() {
		var d feedStatsDay
		if err := rows.Scan(&d.Day, &d.Impressions, &d.Clicks); err != nil {
			rows.Close()
			httpx.ServerError(c, "scan feed stats daily", err)
			return
		}
		d.CTR = ctr(d.Clicks, d.Impressions)
		daily = append(daily, d)
	}
	rows.Close()

	top := make([]feedStatsItem, 0)
	topRows, err := h.db.Query(`
		SELECT e.item_type,
		       e.item_id::text,
		       COALESCE(NULLIF(t.title, ''), NULLIF(p.title, ''), ''),
		       COALESCE(NULLIF(t.content, ''), NULLIF(p.content, ''), ''),
		       COALESCE(tu.username::text, pu.username::text, ''),
		       COALESCE(COUNT(*) FILTER (WHERE e.event = 'impression'), 0)::bigint,
		       COALESCE(COUNT(*) FILTER (WHERE e.event = 'click'), 0)::bigint
		FROM feed_events e
		LEFT JOIN threads t ON e.item_type = 'thread' AND t.id = e.item_id
		LEFT JOIN profile_wall_posts p ON e.item_type = 'wall_post' AND p.id = e.item_id
		LEFT JOIN users tu ON tu.id = t.user_id
		LEFT JOIN users pu ON pu.id = p.author_id
		WHERE e.created_at >= $1
		GROUP BY 1, 2, 3, 4, 5
		ORDER BY 6 DESC, 7 DESC
		LIMIT 30`, since)
	if err != nil {
		httpx.ServerError(c, "feed stats top items", err)
		return
	}
	for topRows.Next() {
		var it feedStatsItem
		if err := topRows.Scan(&it.ItemType, &it.ItemID, &it.Title, &it.Content, &it.AuthorUsername, &it.Impressions, &it.Clicks); err != nil {
			topRows.Close()
			httpx.ServerError(c, "scan feed stats item", err)
			return
		}
		it.CTR = ctr(it.Clicks, it.Impressions)
		top = append(top, it)
	}
	topRows.Close()

	c.JSON(http.StatusOK, models.SuccessResponse(map[string]interface{}{
		"days":      days,
		"summary":   summary,
		"daily":     daily,
		"top_items": top,
	}))
}
