package messenger

import (
	"database/sql"
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/crypto"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/websocket"
)

// ─── Create Group Conversation ──────────────────────────────────────────────
// POST /api/v1/messenger/groups

// CreateGroupConversation godoc
// @Summary      Create group chat
// @Description  Create a new group conversation (max 100 members, friends only)
// @Tags         Messenger
// @Accept       json
// @Produce      json
// @Param        request body CreateGroupRequest true "Group name and initial member IDs"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /messenger/groups [post]
// @Security     BearerAuth
func (h *MessengerHandler) CreateGroupConversation(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	var req CreateGroupRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		if strings.TrimSpace(req.Name) == "" {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Group name is required"))
			return
		}
		// e.g. member_ids exceeds the binding limit — do not blame the name.
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Group name is required"))
		return
	}

	// Deduplicate and validate member IDs (skip self and invalid UUIDs).
	seen := make(map[string]struct{}, len(req.MemberIDs))
	memberIDs := make([]string, 0, len(req.MemberIDs))
	for _, id := range req.MemberIDs {
		if !isUUID(id) || id == claims.UserID {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		memberIDs = append(memberIDs, id)
	}

	// The notification account can never read groups — drop it silently.
	memberIDs = withoutServiceIDs(h.dbFor(c), memberIDs)

	// Enforce the maximum group size (creator + initial members).
	if len(memberIDs)+1 > maxGroupSize {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(fmt.Sprintf("Group member limit reached (max %d)", maxGroupSize)))
		return
	}

	// Only confirmed friends can be added to a group at creation time.
	for _, id := range memberIDs {
		friends, err := h.areFriends(c, claims.UserID, id)
		if err != nil {
			httpx.ServerError(c, "check friendship", err)
			return
		}
		if !friends {
			c.JSON(http.StatusForbidden, models.ErrorResponse("Only friends can be added to a group"))
			return
		}
	}

	// Create conversation
	var convID string
	err := h.dbFor(c).QueryRow(`
		INSERT INTO chat_conversations (is_group, group_name, created_by, encryption_key_version)
		VALUES (true, $1, $2, $3)
		RETURNING id
	`, name, claims.UserID, crypto.KeyVersionHKDF).Scan(&convID)
	if err != nil {
		httpx.ServerError(c, "create group", err)
		return
	}

	// Add creator as admin
	_, err = h.dbFor(c).Exec(`
		INSERT INTO chat_members (conversation_id, user_id, role)
		VALUES ($1, $2, 'admin')
	`, convID, claims.UserID)
	if err != nil {
		httpx.ServerError(c, "add creator as admin", err)
		return
	}

	// Add other members (already validated as friends and within the size limit)
	for _, id := range memberIDs {
		h.dbFor(c).Exec(`
			INSERT INTO chat_members (conversation_id, user_id, role)
			VALUES ($1, $2, 'member')
			ON CONFLICT (conversation_id, user_id) DO NOTHING
		`, convID, id)
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"conversation_id": convID,
		"is_group":        true,
		"group_name":      name,
	}))
}

// ─── Update Group ───────────────────────────────────────────────────────────
// PUT /api/v1/messenger/groups/:id

// UpdateGroup godoc
// @Summary      Update group chat
// @Description  Update group name or avatar (admins only)
// @Tags         Messenger
// @Accept       json
// @Produce      json
// @Param        id path string true "Group conversation ID"
// @Param        request body UpdateGroupRequest true "Fields to update"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /messenger/groups/{id} [put]
// @Security     BearerAuth
func (h *MessengerHandler) UpdateGroup(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	groupID := c.Param("id")
	if !isUUID(groupID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid group_id"))
		return
	}

	// Check if caller is admin
	var isAdmin bool
	err := h.dbFor(c).QueryRow(`
		SELECT EXISTS(SELECT 1 FROM chat_members WHERE conversation_id = $1 AND user_id = $2 AND role = 'admin')
	`, groupID, claims.UserID).Scan(&isAdmin)
	if err != nil || !isAdmin {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Only admins can update group"))
		return
	}

	var req UpdateGroupRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}

	if req.Name != nil {
		if _, err := h.dbFor(c).Exec(`UPDATE chat_conversations SET group_name = $1, updated_at = NOW() WHERE id = $2`, *req.Name, groupID); err != nil {
			httpx.ServerError(c, "update group name", err)
			return
		}
	}
	if req.AvatarURL != nil {
		if _, err := h.dbFor(c).Exec(`UPDATE chat_conversations SET group_avatar_url = $1, updated_at = NOW() WHERE id = $2`, *req.AvatarURL, groupID); err != nil {
			httpx.ServerError(c, "update group avatar", err)
			return
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"updated": true}))
}

// ─── Add Members ────────────────────────────────────────────────────────────
// POST /api/v1/messenger/groups/:id/members

// AddGroupMembers godoc
// @Summary      Add group members
// @Description  Add users to a group conversation (admins only, friends only)
// @Tags         Messenger
// @Accept       json
// @Produce      json
// @Param        id path string true "Group conversation ID"
// @Param        request body AddMembersRequest true "User IDs to add"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /messenger/groups/{id}/members [post]
// @Security     BearerAuth
func (h *MessengerHandler) AddGroupMembers(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	groupID := c.Param("id")
	if !isUUID(groupID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid group_id"))
		return
	}

	var req AddMembersRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("user_ids required"))
		return
	}

	// Check if caller is admin
	var isAdmin bool
	h.dbFor(c).QueryRow(`SELECT EXISTS(SELECT 1 FROM chat_members WHERE conversation_id = $1 AND user_id = $2 AND role = 'admin')`, groupID, claims.UserID).Scan(&isAdmin)
	if !isAdmin {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Only admins can add members"))
		return
	}

	// Deduplicate and validate user IDs; skip users already in the group.
	seen := make(map[string]struct{}, len(req.UserIDs))
	newIDs := make([]string, 0, len(req.UserIDs))
	for _, id := range req.UserIDs {
		if !isUUID(id) || id == claims.UserID {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		var already bool
		if err := h.dbFor(c).QueryRow(`SELECT EXISTS(SELECT 1 FROM chat_members WHERE conversation_id = $1 AND user_id = $2)`, groupID, id).Scan(&already); err != nil {
			httpx.ServerError(c, "check existing member", err)
			return
		}
		if already {
			continue
		}
		seen[id] = struct{}{}
		newIDs = append(newIDs, id)
	}

	// The notification account can never read groups — drop it silently.
	newIDs = withoutServiceIDs(h.dbFor(c), newIDs)

	if len(newIDs) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"added": 0}))
		return
	}

	// Enforce the maximum group size.
	var currentCount int
	if err := h.dbFor(c).QueryRow(`SELECT COUNT(*) FROM chat_members WHERE conversation_id = $1`, groupID).Scan(&currentCount); err != nil {
		httpx.ServerError(c, "count group members", err)
		return
	}
	if currentCount+len(newIDs) > maxGroupSize {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(fmt.Sprintf("Group member limit reached (max %d)", maxGroupSize)))
		return
	}

	// Only confirmed friends can be added to a group.
	for _, id := range newIDs {
		friends, err := h.areFriends(c, claims.UserID, id)
		if err != nil {
			httpx.ServerError(c, "check friendship", err)
			return
		}
		if !friends {
			c.JSON(http.StatusForbidden, models.ErrorResponse("Only friends can be added to a group"))
			return
		}
	}

	added := 0
	for _, id := range newIDs {
		_, err := h.dbFor(c).Exec(`INSERT INTO chat_members (conversation_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT (conversation_id, user_id) DO NOTHING`, groupID, id)
		if err == nil {
			added++
		}
	}

	h.dbFor(c).Exec(`UPDATE chat_conversations SET updated_at = NOW() WHERE id = $1`, groupID)

	queueAfterCommit(c, func() {
		if h.hub == nil {
			return
		}
		publishPool.Go(func() {
			payload := map[string]interface{}{
				"conversation_id": groupID,
				"event":           "group_updated",
			}
			if memberIDs := h.listConversationMemberIDs(groupID); len(memberIDs) > 0 {
				payload["recipient_ids"] = memberIDs
			}
			if err := h.hub.PublishToRedis(websocket.RedisChannelChat, websocket.RealtimeEvent{
				Type:    "group_updated",
				Payload: payload,
			}); err != nil {
				// Persistence already succeeded; realtime delivery is best effort.
			}
		})
	})

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"added": added}))
}

// ─── Remove Member ──────────────────────────────────────────────────────────
// DELETE /api/v1/messenger/groups/:id/members/:userId

// RemoveGroupMember godoc
// @Summary      Remove group member
// @Description  Remove a member from a group (self-service or admins; the last admin cannot be removed)
// @Tags         Messenger
// @Produce      json
// @Param        id path string true "Group conversation ID"
// @Param        userId path string true "User ID to remove"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /messenger/groups/{id}/members/{userId} [delete]
// @Security     BearerAuth
func (h *MessengerHandler) RemoveGroupMember(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	groupID := c.Param("id")
	userID := c.Param("userId")
	if !isUUID(groupID) || !isUUID(userID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid group_id or user_id"))
		return
	}

	// Users can remove themselves, admins can remove others
	if userID != claims.UserID {
		var isAdmin bool
		h.dbFor(c).QueryRow(`SELECT EXISTS(SELECT 1 FROM chat_members WHERE conversation_id = $1 AND user_id = $2 AND role = 'admin')`, groupID, claims.UserID).Scan(&isAdmin)
		if !isAdmin {
			c.JSON(http.StatusForbidden, models.ErrorResponse("Only admins can remove other members"))
			return
		}
	}

	// Check if removing last admin
	var targetRole string
	h.dbFor(c).QueryRow(`SELECT role FROM chat_members WHERE conversation_id = $1 AND user_id = $2`, groupID, userID).Scan(&targetRole)
	if targetRole == "admin" {
		var adminCount int
		h.dbFor(c).QueryRow(`SELECT COUNT(*) FROM chat_members WHERE conversation_id = $1 AND role = 'admin'`, groupID).Scan(&adminCount)
		if adminCount <= 1 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Cannot remove the last admin"))
			return
		}
	}

	h.dbFor(c).Exec(`DELETE FROM chat_members WHERE conversation_id = $1 AND user_id = $2`, groupID, userID)

	// H1-chat: revoke the removed member's live WebSocket subscription to
	// chat_<groupID> so they stop receiving decrypted group messages.
	if h.hub != nil {
		h.hub.ForceUnsubscribeFromChatRooms(userID, groupID)
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"removed": true}))
}

// ─── Get Group Members ──────────────────────────────────────────────────────
// GET /api/v1/messenger/groups/:id/members

// GetGroupMembers godoc
// @Summary      Get group members
// @Description  List members of a group conversation (members only)
// @Tags         Messenger
// @Produce      json
// @Param        id path string true "Group conversation ID"
// @Success      200 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /messenger/groups/{id}/members [get]
// @Security     BearerAuth
func (h *MessengerHandler) GetGroupMembers(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	groupID := c.Param("id")
	if !isUUID(groupID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid group_id"))
		return
	}

	// Verify membership
	member, err := h.isMember(c, groupID, claims.UserID)
	if err != nil || !member {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Not a member of this group"))
		return
	}

	rows, err := h.dbFor(c).Query(`
		SELECT
			u.id, u.username, u.display_name, u.nickname_emoji_id, u.avatar_url,
			cm.role, cm.joined_at,
			u.is_online, u.last_seen_at
		FROM chat_members cm
		INNER JOIN users u ON u.id = cm.user_id
		WHERE cm.conversation_id = $1
		ORDER BY cm.role DESC, cm.joined_at ASC
	`, groupID)
	if err != nil {
		httpx.ServerError(c, "get group members", err)
		return
	}
	defer rows.Close()

	members := []GroupMemberResponse{}
	for rows.Next() {
		var m GroupMemberResponse
		var displayName, nicknameEmojiID, avatarURL, lastSeen sql.NullString
		var online sql.NullBool

		if err := rows.Scan(
			&m.UserID, &m.Username, &displayName, &nicknameEmojiID, &avatarURL,
			&m.Role, &m.JoinedAt,
			&online, &lastSeen,
		); err != nil {
			httpx.ServerError(c, "scan member row", err)
			return
		}
		if displayName.Valid {
			m.DisplayName = &displayName.String
		}
		if nicknameEmojiID.Valid {
			m.NicknameEmojiID = &nicknameEmojiID.String
		}
		if avatarURL.Valid {
			m.AvatarURL = &avatarURL.String
		}
		if online.Valid {
			m.IsOnline = &online.Bool
		}
		if lastSeen.Valid {
			m.LastSeenAt = &lastSeen.String
		}
		members = append(members, m)
	}

	if members == nil {
		members = []GroupMemberResponse{}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(members))
}
