package handlers

import (
	"database/sql"
	"net/http"
	"time"

	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/privacy"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/lib/pq"
)

type UserStatusHandler struct {
	db  *sql.DB
	hub *websocket.Hub
}

func NewUserStatusHandler(db *sql.DB, hub *websocket.Hub) *UserStatusHandler {
	return &UserStatusHandler{
		db:  db,
		hub: hub,
	}
}

// UserStatusResponse represents the response for user status
type UserStatusResponse struct {
	UserID   string     `json:"user_id"`
	IsOnline bool       `json:"is_online"`
	LastSeen *time.Time `json:"last_seen,omitempty"`
}

// GetOnlineUsers returns a list of all online users
//
// GetOnlineUsers godoc
// @Summary      Get online users
// @Description  Get a list of all currently online users
// @Tags         Users
// @Produce      json
// @Success      200 {object} models.APIResponse
// @Router       /users/online [get]
func (h *UserStatusHandler) GetOnlineUsers(c *gin.Context) {
	onlineUserIDs := h.hub.GetOnlineUsers()

	// M2: a private profile must not be discoverable as "online" by
	// non-friends. Filter the public list per viewer so private profiles only
	// appear for their owners and mutual friends.
	viewerID := ""
	if claims, exists := c.Get("claims"); exists {
		if uc, ok := claims.(*auth.Claims); ok && uc != nil {
			viewerID = uc.UserID
		}
	}
	// Batch-resolve both rules instead of two queries per online user:
	//   - a private profile is not discoverable as "online" by non-friends;
	//   - a user who blocked the viewer is never "online" for them;
	//   - show_online_status=false hides the user from the public list too
	//     (previously only /users/:id/status respected the toggle).
	visibility, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, onlineUserIDs)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	filtered := make([]string, 0, len(onlineUserIDs))
	for _, id := range onlineUserIDs {
		vis := visibility[id]
		if vis.Blocked || vis.Filter || vis.HidePresence ||
			vis.AnonymousFor(viewerID, id) ||
			!vis.AllowsFor(vis.Config.OnlineVisibility, viewerID, id) {
			continue
		}
		filtered = append(filtered, id)
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"online_users": filtered, "count": len(filtered)}))
}

// GetUserStatus returns the online status of a specific user
// Respects privacy settings - if user has hidden their status, returns offline
//
// GetUserStatus godoc
// @Summary      Get user status
// @Description  Get the online status of a specific user
// @Tags         Users
// @Produce      json
// @Param        id path string true "User ID"
// @Success      200 {object} UserStatusResponse
// @Failure      404 {object} models.APIResponse
// @Router       /users/{id}/status [get]
func (h *UserStatusHandler) GetUserStatus(c *gin.Context) {
	userID := c.Param("id")

	// M1: a private profile must hide online status and last_seen from
	// non-friends — the same rule the profile endpoint applies. Without this,
	// a stranger learns the target's last activity time via /users/:id/status
	// even though /profiles/:id hides it.
	viewerID := ""
	if claims, exists := c.Get("claims"); exists {
		if uc, ok := claims.(*auth.Claims); ok && uc != nil {
			viewerID = uc.UserID
		}
	}
	visMap, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, []string{userID})
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	vis := visMap[userID]
	// A block held by the target hides presence unconditionally (and looks
	// like a long-gone account: an old last-seen, never the real activity time).
	if vis.Blocked {
		c.JSON(http.StatusOK, blockedUserStatus(userID))
		return
	}
	// An anonymous account has no presence. A friends-only profile hides it
	// from non-friends; a "nobody" online toggle hides it from everyone.
	if vis.AnonymousFor(viewerID, userID) ||
		!vis.AllowsFor(vis.Config.ProfileVisibility, viewerID, userID) ||
		!vis.AllowsFor(vis.Config.OnlineVisibility, viewerID, userID) {
		c.JSON(http.StatusOK, UserStatusResponse{UserID: userID, IsOnline: false})
		return
	}
	lastSeenAllowed := vis.AllowsFor(vis.Config.LastSeenVisibility, viewerID, userID)

	// Redis is the source of truth for online state; the DB is only a fallback
	// for users the presence store has never seen or when Redis is unavailable.
	if h.hub != nil {
		if online, lastSeen := h.hub.GetPresenceStatus(userID); online || !lastSeen.IsZero() {
			resp := UserStatusResponse{UserID: userID, IsOnline: online}
			if lastSeenAllowed && !lastSeen.IsZero() {
				resp.LastSeen = &lastSeen
			}
			c.JSON(http.StatusOK, resp)
			return
		}
	}

	// Query user status and privacy settings
	query := `
		SELECT u.id, u.is_online, u.last_seen_at,
		       COALESCE(ps.show_online_status, true) as show_status
		FROM users u
		LEFT JOIN privacy_settings ps ON ps.user_id = u.id
		WHERE u.id = $1
	`

	var status UserStatusResponse
	var showStatus bool
	var lastSeen sql.NullTime

	err = h.db.QueryRow(query, userID).Scan(
		&status.UserID,
		&status.IsOnline,
		&lastSeen,
		&showStatus,
	)

	if err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, models.ErrorResponse("User not found"))
			return
		}
		httpx.ServerError(c, "handler error", err)
		return
	}

	// If the legacy toggle or the v2 audience hides presence, return offline.
	if !showStatus || !lastSeenAllowed {
		status.IsOnline = false
		status.LastSeen = nil
	} else if lastSeen.Valid {
		status.LastSeen = &lastSeen.Time
	}

	c.JSON(http.StatusOK, status)
}

// GetBulkUserStatus returns status for multiple users at once
//
// GetBulkUserStatus godoc
// @Summary      Get bulk user status
// @Description  Get online status for multiple users at once (max 100)
// @Tags         Users
// @Accept       json
// @Produce      json
// @Param        request body object true "User IDs"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Router       /users/status/bulk [post]
func (h *UserStatusHandler) GetBulkUserStatus(c *gin.Context) {
	var request struct {
		UserIDs []string `json:"user_ids" binding:"required"`
	}

	if err := c.ShouldBindJSON(&request); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}

	if len(request.UserIDs) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse([]UserStatusResponse{}))
		return
	}

	// Limit to 100 users per request
	if len(request.UserIDs) > 100 {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Maximum 100 user IDs allowed per request"))
		return
	}

	// M1: hide online status and last_seen of private profiles from non-friends
	// in the bulk endpoint as well (same rule as GetUserStatus).
	viewerID := ""
	if claims, exists := c.Get("claims"); exists {
		if uc, ok := claims.(*auth.Claims); ok && uc != nil {
			viewerID = uc.UserID
		}
	}

	// Redis-first: when every requested user is known to the presence store,
	// serve from Redis (one pipeline + one privacy query) and skip SQL.
	if h.hub != nil {
		if statuses := h.bulkStatusFromRedis(c, request.UserIDs); statuses != nil {
			c.JSON(http.StatusOK, models.SuccessResponse(statuses))
			return
		}
	}

	// Build query with placeholders
	query := `
		SELECT u.id, u.is_online, u.last_seen_at,
		       COALESCE(ps.show_online_status, true) as show_status
		FROM users u
		LEFT JOIN privacy_settings ps ON ps.user_id = u.id
		WHERE u.id = ANY($1)
	`

	rows, err := h.db.Query(query, pq.Array(request.UserIDs))
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer rows.Close()

	visibility, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, request.UserIDs)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	var statuses []UserStatusResponse
	for rows.Next() {
		var status UserStatusResponse
		var showStatus bool
		var lastSeen sql.NullTime

		err := rows.Scan(
			&status.UserID,
			&status.IsOnline,
			&lastSeen,
			&showStatus,
		)
		if err != nil {
			continue
		}

		vis := visibility[status.UserID]
		// A block held by the target wins over everything: long-gone account.
		if vis.Blocked {
			statuses = append(statuses, blockedUserStatus(status.UserID))
			continue
		}
		// Anonymous account or a profile/presence audience that excludes the
		// viewer → offline, no last_seen.
		if vis.AnonymousFor(viewerID, status.UserID) ||
			!vis.AllowsFor(vis.Config.ProfileVisibility, viewerID, status.UserID) ||
			!vis.AllowsFor(vis.Config.OnlineVisibility, viewerID, status.UserID) {
			status.IsOnline = false
			status.LastSeen = nil
			statuses = append(statuses, status)
			continue
		}
		lastSeenAllowed := vis.AllowsFor(vis.Config.LastSeenVisibility, viewerID, status.UserID)
		if !showStatus || !lastSeenAllowed {
			status.IsOnline = false
			status.LastSeen = nil
		} else if lastSeen.Valid {
			status.LastSeen = &lastSeen.Time
		}

		statuses = append(statuses, status)
	}

	c.JSON(http.StatusOK, models.SuccessResponse(statuses))
}

// blockedUserStatus is the presence a viewer sees for an account that blocked
// them: offline, with a last-seen older than the client's «был(а) давно»
// threshold. It must never carry the real last activity.
func blockedUserStatus(userID string) UserStatusResponse {
	lastSeen := time.Now().UTC().Add(-blockedLastSeenAge)
	return UserStatusResponse{UserID: userID, IsOnline: false, LastSeen: &lastSeen}
}

// bulkStatusFromRedis resolves statuses for many users from the hub's Redis
// presence store. Returns nil when the store cannot cover every requested user
// (caller falls back to SQL) — in that case nothing has been written to the
// response yet.
func (h *UserStatusHandler) bulkStatusFromRedis(c *gin.Context, userIDs []string) []UserStatusResponse {
	viewerID := ""
	if claims, exists := c.Get("claims"); exists {
		if uc, ok := claims.(*auth.Claims); ok && uc != nil {
			viewerID = uc.UserID
		}
	}

	visibility, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, userIDs)
	if err != nil {
		return nil
	}
	result := make([]UserStatusResponse, 0, len(userIDs))
	fetch := make([]string, 0, len(userIDs))
	for _, id := range userIDs {
		vis := visibility[id]
		if vis.Blocked {
			result = append(result, blockedUserStatus(id))
			continue
		}
		if vis.AnonymousFor(viewerID, id) ||
			!vis.AllowsFor(vis.Config.ProfileVisibility, viewerID, id) ||
			!vis.AllowsFor(vis.Config.OnlineVisibility, viewerID, id) {
			result = append(result, UserStatusResponse{UserID: id, IsOnline: false})
			continue
		}
		fetch = append(fetch, id)
	}
	if len(fetch) == 0 {
		return result
	}

	presences := h.hub.GetPresenceStatuses(fetch)
	if len(presences) != len(fetch) {
		// A never-seen user or a Redis hiccup — fall back to SQL for the batch.
		return nil
	}

	for _, id := range fetch {
		st := presences[id]
		resp := UserStatusResponse{UserID: id, IsOnline: st.Online}
		if visibility[id].AllowsFor(visibility[id].Config.LastSeenVisibility, viewerID, id) && !st.LastSeen.IsZero() {
			lastSeen := st.LastSeen
			resp.LastSeen = &lastSeen
		}
		result = append(result, resp)
	}
	return result
}
