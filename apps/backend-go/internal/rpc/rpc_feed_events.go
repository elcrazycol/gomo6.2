package rpc

import (
	"net/http"
	"strings"

	"github.com/gomo6/backend/internal/httpx"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/models"
	"github.com/google/uuid"
)

type feedEventInput struct {
	ItemType string   `json:"item_type"`
	ItemID   string   `json:"item_id"`
	Event    string   `json:"event"`
	Position *int     `json:"position,omitempty"`
	Score    *float64 `json:"score,omitempty"`
}

type recordFeedEventsRequest struct {
	ViewerKey string           `json:"viewer_key"`
	Events    []feedEventInput `json:"events"`
}

const maxFeedEventsBatch = 50

// RecordFeedEvents records batched feed impressions/clicks for analytics.
// Public (guests are deduped/identified by the anonymous viewer key), same
// anti-inflation budget as wall views for anonymous callers.
//
// POST /api/rpc/record_feed_events
func (h *RPCHandler) RecordFeedEvents(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxWallViewsBodyBytes)

	var req recordFeedEventsRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}
	if len(req.Events) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse(0))
		return
	}
	if len(req.Events) > maxFeedEventsBatch {
		req.Events = req.Events[:maxFeedEventsBatch]
	}

	viewerID := rpcLikesViewerID(c)
	viewerKey := strings.TrimSpace(req.ViewerKey)
	if viewerID == "" && viewerKey == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("viewer_key is required for anonymous requests"))
		return
	}
	if len(viewerKey) > maxViewerKeyLen {
		viewerKey = viewerKey[:maxViewerKeyLen]
	}
	if viewerID == "" && !h.anonymousViewerKeyAllowed(c, viewerKey) {
		c.JSON(http.StatusTooManyRequests, models.ErrorResponse("Rate limit exceeded. Please slow down."))
		return
	}

	var viewerIDArg interface{}
	if viewerID != "" {
		viewerIDArg = viewerID
	}
	var viewerKeyArg interface{}
	if viewerID == "" && viewerKey != "" {
		viewerKeyArg = viewerKey
	}

	values := make([]string, 0, len(req.Events))
	args := make([]interface{}, 0, len(req.Events)*7)
	accepted := 0
	for _, ev := range req.Events {
		if ev.ItemType != "thread" && ev.ItemType != "wall_post" {
			continue
		}
		if ev.Event != "impression" && ev.Event != "click" {
			continue
		}
		if _, err := uuid.Parse(ev.ItemID); err != nil {
			continue
		}
		n := len(args)
		values = append(values, "($"+itoa(n+1)+", $"+itoa(n+2)+", $"+itoa(n+3)+", $"+itoa(n+4)+", $"+itoa(n+5)+", $"+itoa(n+6)+", $"+itoa(n+7)+")")
		args = append(args, viewerIDArg, viewerKeyArg, ev.ItemType, ev.ItemID, ev.Event, ev.Position, ev.Score)
		accepted++
	}
	if accepted == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse(0))
		return
	}

	query := `INSERT INTO feed_events (user_id, viewer_key, item_type, item_id, event, position, score) VALUES ` + strings.Join(values, ",")
	if _, err := h.db.Exec(query, args...); err != nil {
		httpx.ServerError(c, "failed to record feed events", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(accepted))
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}
