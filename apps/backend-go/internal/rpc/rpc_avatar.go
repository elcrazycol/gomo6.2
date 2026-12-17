package rpc

import (
	"database/sql"
	"net/http"
	"time"

	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/logsafe"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/gomo6/backend/internal/websocket"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/models"
	"github.com/google/uuid"
)

// ─── Avatar History RPC handlers ────────────────────────────────────────────

// GetAvatarHistory returns avatar history for a user.
// GetAvatarHistory godoc
// @Summary      Get avatar history
// @Description  List a user's avatar history (respects private profile settings)
// @Tags         RPC
// @Accept       json
// @Produce      json
// @Param        request body object true "Body: {\"user_uuid\": string}"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Router       /rpc/get_avatar_history [post]
// @Security     BearerAuth
func (h *RPCHandler) GetAvatarHistory(c *gin.Context) {
	var req struct {
		UserUUID string `json:"user_uuid"`
	}

	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}

	if req.UserUUID == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("user_uuid parameter required"))
		return
	}

	if _, err := uuid.Parse(req.UserUUID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user ID format"))
		return
	}

	// Privacy: avatar history is profile content, and it has its own audience
	// (`avatar_history_visibility`). A hidden avatar hides the history too — a
	// stranger could otherwise harvest every historical photo of someone who
	// explicitly hid their face. Identity-level hiding (block, filtered private
	// profile, anonymous mode) closes it as well.
	viewerID := ""
	if claims, ok := httpx.BearerClaims(c); ok {
		viewerID = claims.UserID
	}
	if viewerID != req.UserUUID {
		visMap, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, []string{req.UserUUID})
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		vis := visMap[req.UserUUID]
		hidden := vis.Blocked || vis.AnonymousFor(viewerID, req.UserUUID) ||
			!vis.AllowsFor(vis.Config.AvatarVisibility, viewerID, req.UserUUID) ||
			!vis.AllowsFor(vis.Config.AvatarHistoryVisibility, viewerID, req.UserUUID)
		if hidden {
			c.JSON(http.StatusOK, models.SuccessResponse([]map[string]interface{}{}))
			return
		}
	}

	rows, err := h.db.Query(`
		SELECT id, avatar_url, uploaded_at, is_current, is_animated
		FROM avatar_history
		WHERE user_id = $1
		ORDER BY uploaded_at DESC
	`, req.UserUUID)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer rows.Close()

	var avatars []map[string]interface{}
	for rows.Next() {
		var id, avatarURL string
		var uploadedAt time.Time
		var isCurrent, isAnimated bool

		if err := rows.Scan(&id, &avatarURL, &uploadedAt, &isCurrent, &isAnimated); err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}

		avatars = append(avatars, map[string]interface{}{
			"id":          id,
			"avatar_url":  avatarURL,
			"uploaded_at": uploadedAt.UTC().Format(time.RFC3339Nano),
			"is_current":  isCurrent,
			"is_animated": isAnimated,
		})
	}

	if avatars == nil {
		avatars = []map[string]interface{}{}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(avatars))
}

// DeleteAvatarFromHistory deletes an avatar from history.
// DeleteAvatarFromHistory godoc
// @Summary      Delete avatar from history
// @Description  Delete an avatar from history (owner only)
// @Tags         RPC
// @Accept       json
// @Produce      json
// @Param        request body object true "Body: {\"avatar_id\": string, \"requesting_user_id\": string}"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /rpc/delete_avatar_from_history [post]
// @Security     BearerAuth
func (h *RPCHandler) DeleteAvatarFromHistory(c *gin.Context) {
	claims, ok := httpx.BearerClaims(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Authorization required"))
		return
	}

	var req struct {
		AvatarID         string `json:"avatar_id"`
		RequestingUserID string `json:"requesting_user_id"`
	}

	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}

	if req.AvatarID == "" || req.RequestingUserID == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("avatar_id and requesting_user_id are required"))
		return
	}

	if _, err := uuid.Parse(req.AvatarID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid avatar_id format"))
		return
	}
	if _, err := uuid.Parse(req.RequestingUserID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid requesting_user_id format"))
		return
	}

	// Check that requesting user matches authenticated user
	if claims.UserID != req.RequestingUserID {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Access denied"))
		return
	}

	// Get avatar details
	var avatarUserID, avatarURL string
	var isCurrent bool
	err := h.db.QueryRow(`
		SELECT user_id, avatar_url, is_current
		FROM avatar_history
		WHERE id = $1
	`, req.AvatarID).Scan(&avatarUserID, &avatarURL, &isCurrent)

	if err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusOK, models.SuccessResponse(false))
			return
		}
		httpx.ServerError(c, "handler error", err)
		return
	}

	// Check ownership
	if avatarUserID != req.RequestingUserID {
		c.JSON(http.StatusOK, models.SuccessResponse(false))
		return
	}

	tx, err := h.db.Begin()
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer tx.Rollback()

	// Delete the avatar
	_, err = tx.Exec("DELETE FROM avatar_history WHERE id = $1", req.AvatarID)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	// If this was the current avatar, update user profile to use previous avatar
	if isCurrent {
		// Mark all as not current first
		_, err = tx.Exec("UPDATE avatar_history SET is_current = FALSE WHERE user_id = $1", avatarUserID)
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}

		var prevAvatarURL sql.NullString
		err = tx.QueryRow(`
			SELECT avatar_url
			FROM avatar_history
			WHERE user_id = $1
			ORDER BY uploaded_at DESC
			LIMIT 1
		`, avatarUserID).Scan(&prevAvatarURL)

		if err != nil && err != sql.ErrNoRows {
			httpx.ServerError(c, "handler error", err)
			return
		}

		// Mark previous avatar as current
		if prevAvatarURL.Valid {
			_, err = tx.Exec(`
				UPDATE avatar_history
				SET is_current = TRUE
				WHERE user_id = $1 AND avatar_url = $2
			`, avatarUserID, prevAvatarURL.String)

			if err != nil {
				httpx.ServerError(c, "handler error", err)
				return
			}
		}

		// Disable trigger temporarily to prevent duplicate
		_, err = tx.Exec("SET session_replication_role = replica")
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}

		// Update user profile
		if prevAvatarURL.Valid {
			_, err = tx.Exec("UPDATE users SET avatar_url = $1 WHERE id = $2", prevAvatarURL.String, avatarUserID)
		} else {
			_, err = tx.Exec("UPDATE users SET avatar_url = NULL WHERE id = $1", avatarUserID)
		}

		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}

		// Re-enable trigger
		_, err = tx.Exec("SET session_replication_role = DEFAULT")
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
	}

	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	// The avatar URL is part of the indexed user document.
	h.searchIndexer.SyncUser(avatarUserID)

	// The new current avatar must reach every cached surface (mention chips,
	// profile summaries, the feed) and every open client immediately — not
	// only the browser that performed the delete.
	if h.redis != nil {
		cache.InvalidateByPattern(h.redis, "data:/api/v1/profiles*")
		cache.InvalidateByPattern(h.redis, "data:/api/v1/search*")
		cache.InvalidateByPattern(h.redis, "data:/api/v1/feed*")
	}
	if hub, ok := h.wsHub.(*websocket.Hub); ok && hub != nil {
		if err := hub.PublishProfileUpdated(avatarUserID); err != nil {
			logsafe.Printf("[avatar] failed to publish profile_updated for %s: %v", avatarUserID, err)
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(true))
}
