package rpc

import (
	"net/http"
	"strings"

	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/httpx"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/models"
	"github.com/google/uuid"
	"github.com/lib/pq"
)

type recordThreadViewsRequest struct {
	ThreadIDs []string `json:"thread_ids"`
	ViewerKey string   `json:"viewer_key"`
}

// RecordThreadViews records one view per unique visitor for threads whose
// cards/thread pages were shown. Mirrors RecordWallViews semantics:
// authenticated callers dedupe on viewer_id, guests on a persistent browser key,
// and anonymous rows migrate to the account on login.
//
// POST /api/rpc/record_thread_views — public, OptionalAuth + RPC rate limit.
func (h *RPCHandler) RecordThreadViews(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxWallViewsBodyBytes)

	var req recordThreadViewsRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}

	seen := make(map[string]bool, len(req.ThreadIDs))
	var ids []string
	for _, raw := range req.ThreadIDs {
		raw = strings.TrimSpace(raw)
		if raw == "" || seen[raw] {
			continue
		}
		if _, err := uuid.Parse(raw); err != nil {
			continue
		}
		seen[raw] = true
		ids = append(ids, raw)
		if len(ids) >= maxWallViewsBatch {
			break
		}
	}
	if len(ids) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse(0))
		return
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

	if viewerID != "" && viewerKey != "" {
		_, _ = h.db.Exec(`
			UPDATE thread_views
			SET viewer_id = $1, viewer_key = NULL
			WHERE viewer_id IS NULL AND viewer_key = $2 AND thread_id::text = ANY($3)`,
			viewerID, viewerKey, pq.Array(ids))
	}

	threadsAudience := `COALESCE(NULLIF(ps.visibility->>'threads_visibility', ''),
    CASE WHEN COALESCE(ps.private_profile, false) AND COALESCE(ps.private_hide_threads, true)
         THEN 'friends' ELSE 'everyone' END)`
	res, err := h.db.Exec(`
INSERT INTO thread_views (thread_id, viewer_id, viewer_key)
SELECT t.id, $1, $2
FROM threads t
LEFT JOIN boards b ON b.id = t.board_id
LEFT JOIN channels ch ON ch.id = t.channel_id
LEFT JOIN privacy_settings ps ON ps.user_id = t.user_id
WHERE t.id::text = ANY($3)
  AND NOT COALESCE(b.is_rules_board, false)
  AND (t.channel_id IS NULL OR COALESCE(ch.is_private, false) = false OR t.user_id::text = $4)
  AND (t.board_id IS NULL
       OR COALESCE(b.visibility, 'public') <> 'private'
       OR b.owner_id::text = $4
       OR EXISTS (SELECT 1 FROM gomosub_memberships gm WHERE gm.board_id = t.board_id AND gm.user_id::text = $4))
  AND (t.user_id::text = $4
       OR `+threadsAudience+` = 'everyone'
       OR (`+threadsAudience+` = 'friends' AND EXISTS (SELECT 1 FROM friendships f
                  WHERE (f.user1_id::text = t.user_id::text AND f.user2_id::text = $4)
                     OR (f.user1_id::text = $4 AND f.user2_id::text = t.user_id::text))))
ON CONFLICT DO NOTHING`, viewerIDArg, viewerKeyArg, pq.Array(ids), viewerID)
	if err != nil {
		httpx.ServerError(c, "failed to record thread views", err)
		return
	}
	inserted := 0
	if n, err := res.RowsAffected(); err == nil {
		inserted = int(n)
	}
	if inserted > 0 && h.redis != nil {
		for _, id := range ids {
			cache.InvalidateByPattern(h.redis, "data:/api/v1/threads*"+id+"*")
		}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(inserted))
}
