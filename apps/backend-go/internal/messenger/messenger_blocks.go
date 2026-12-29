package messenger

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
)

// ─── Block list (1:1 spam control) ──────────────────────────────────────────

// BlockedUser is one entry of the caller's block list. Only the blocker can
// read their own list; the blocked side learns nothing.
type BlockedUser struct {
	UserID      string `json:"user_id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	AvatarURL   string `json:"avatar_url,omitempty"`
	BlockedAt   string `json:"blocked_at"`
}

// ListBlockedUsers godoc
// @Summary      List blocked users
// @Router       /messenger/blocks [get]
func (h *MessengerHandler) ListBlockedUsers(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	rows, err := h.dbFor(c).Query(`
		SELECT b.blocked_id,
		       COALESCE(u.username, ''),
		       COALESCE(u.display_name, ''),
		       COALESCE(u.avatar_url, ''),
		       b.created_at
		FROM user_blocks b
		LEFT JOIN users u ON u.id = b.blocked_id
		WHERE b.blocker_id = $1
		ORDER BY b.created_at DESC
	`, claims.UserID)
	if err != nil {
		httpx.ServerError(c, "list blocked users", err)
		return
	}
	defer rows.Close()

	blocked := make([]BlockedUser, 0, 8)
	for rows.Next() {
		var entry BlockedUser
		var blockedAt time.Time
		if err := rows.Scan(&entry.UserID, &entry.Username, &entry.DisplayName, &entry.AvatarURL, &blockedAt); err != nil {
			httpx.ServerError(c, "scan blocked user", err)
			return
		}
		entry.BlockedAt = blockedAt.UTC().Format(time.RFC3339)
		blocked = append(blocked, entry)
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "iterate blocked users", err)
		return
	}

	c.JSON(http.StatusOK, models.SuccessResponse(blocked))
}

// BlockUser godoc
// @Summary      Block a user for direct messages
// @Router       /messenger/blocks/{userId} [post]
func (h *MessengerHandler) BlockUser(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	targetID := c.Param("userId")
	if !isUUID(targetID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user id"))
		return
	}
	if targetID == claims.UserID {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("You cannot block yourself"))
		return
	}

	var exists bool
	if err := h.dbFor(c).QueryRow(
		`SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)`, targetID,
	).Scan(&exists); err != nil {
		httpx.ServerError(c, "check block target", err)
		return
	}
	if !exists {
		c.JSON(http.StatusNotFound, models.ErrorResponse("User not found"))
		return
	}

	db := h.dbFor(c)
	res, err := db.Exec(`
		INSERT INTO user_blocks (blocker_id, blocked_id)
		VALUES ($1, $2)
		ON CONFLICT (blocker_id, blocked_id) DO NOTHING
	`, claims.UserID, targetID)
	if err != nil {
		httpx.ServerError(c, "block user", err)
		return
	}

	// A block breaks every social tie between the pair: follows in both
	// directions, the friendship itself and any pending friend requests.
	socialCleanup := []string{
		`DELETE FROM subscriptions
		 WHERE (subscriber_id = $1 AND target_id = $2) OR (subscriber_id = $2 AND target_id = $1)`,
		`DELETE FROM friendships
		 WHERE (user1_id = $1 AND user2_id = $2) OR (user1_id = $2 AND user2_id = $1)`,
		`DELETE FROM friend_requests
		 WHERE (sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1)`,
		`DELETE FROM story_close_friends
		 WHERE (owner_id = $1 AND friend_id = $2) OR (owner_id = $2 AND friend_id = $1)`,
	}
	for _, stmt := range socialCleanup {
		if _, err := db.Exec(stmt, claims.UserID, targetID); err != nil {
			httpx.ServerError(c, "block user social cleanup", err)
			return
		}
	}

	if affected, _ := res.RowsAffected(); affected > 0 {
		if h.hub != nil {
			h.hub.ForceUnsubscribeFromWallRooms(claims.UserID, targetID)
			h.hub.ForceUnsubscribeFromWallRooms(targetID, claims.UserID)
			h.hub.ForceUnsubscribeFromNowPlayingRooms(claims.UserID, targetID)
			h.hub.ForceUnsubscribeFromNowPlayingRooms(targetID, claims.UserID)
		}
		h.invalidateBlockCaches(claims.UserID, targetID)
		h.publishBlockState(claims.UserID, targetID, true)
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"blocked": true}))
}

// UnblockUser godoc
// @Summary      Unblock a user
// @Router       /messenger/blocks/{userId} [delete]
func (h *MessengerHandler) UnblockUser(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	targetID := c.Param("userId")
	if !isUUID(targetID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user id"))
		return
	}

	res, err := h.dbFor(c).Exec(
		`DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2`,
		claims.UserID, targetID,
	)
	if err != nil {
		httpx.ServerError(c, "unblock user", err)
		return
	}
	if affected, _ := res.RowsAffected(); affected > 0 {
		h.invalidateBlockCaches(claims.UserID, targetID)
		h.publishBlockState(claims.UserID, targetID, false)
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"blocked": false}))
}

// invalidateBlockCaches drops the viewer-scoped GET caches that a block flips:
// the profile row (avatar/counters/presence/blocked_by_me), status, stats,
// customization, social graph, gifts, achievements, pinned threads and threads.
// Without this a cached 30-second profile response would keep showing the full
// account to the viewer who was just blocked.
func (h *MessengerHandler) invalidateBlockCaches(userIDs ...string) {
	if h.redis == nil {
		return
	}
	prefixes := []string{
		"data:/api/v1/profiles*",
		"data:/api/v1/users/",
		"data:/api/v1/friends*",
		"data:/api/v1/user_gifts*",
		"data:/api/v1/threads*",
		"data:/api/v1/user_achievements*",
		"data:/api/v1/user_awards*",
		"data:/api/v1/profile_pinned_threads*",
		"data:/api/v1/profile_wall_posts*",
		"data:/api/v1/profile_albums*",
	}
	for _, id := range userIDs {
		if id == "" {
			continue
		}
		for _, prefix := range prefixes {
			cache.InvalidateByPattern(h.redis, prefix+id+"*")
		}
	}
}

// publishBlockState pushes a block/unblock through every realtime surface that
// has to react without a reload:
//
//   - the blocked user's live presence subscriptions to the blocker are revoked
//     (a block can never be outrun by an already-open chat);
//   - the blocked user instantly receives a presence snapshot: long-gone
//     offline on block, the real state on unblock;
//   - both sides refetch their conversation lists (avatar/preview/presence move
//     in one sweep) and the blocker's profile is invalidated everywhere, so a
//     profile page open on the blocked user's screen empties itself.
//
// Everything is best effort: the database is already authoritative and the
// next REST read heals any missed event. No payload here says "blocked" — the
// blocked side only ever sees neutral "refetch"/"presence" signals.
func (h *MessengerHandler) publishBlockState(blockerID, blockedID string, blocked bool) {
	if h.hub == nil || blockerID == "" || blockedID == "" {
		return
	}
	go func() {
		if blocked {
			h.hub.RevokeProfileVisibility(blockedID, blockerID)
			// «был(а) давно» — the same threshold the REST paths use.
			h.hub.SendPresenceSnapshotToUser(blockedID, blockerID, false, time.Now().UTC().Add(-30*24*time.Hour))
		} else {
			online, lastSeen := h.hub.GetPresenceStatus(blockerID)
			h.hub.SendPresenceSnapshotToUser(blockedID, blockerID, online, lastSeen)
		}
		_ = h.hub.PublishMessengerRefresh(blockedID)
		_ = h.hub.PublishMessengerRefresh(blockerID)
		_ = h.hub.PublishProfileUpdated(blockerID)
	}()
}
