package messenger

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/gomo6/backend/internal/httpx"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/crypto"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/websocket"
)

// withoutServiceIDs drops service (notification) accounts from a candidate
// member list. They can never read group chats, so inviting them only leaks
// message existence into an unreadable void.
func withoutServiceIDs(db dbExecutor, ids []string) []string {
	if len(ids) == 0 || db == nil {
		return ids
	}
	rows, err := db.Query(`SELECT id FROM users WHERE id = ANY($1) AND COALESCE(is_service, false)`, ids)
	if err != nil {
		return ids
	}
	defer rows.Close()
	banned := make(map[string]struct{})
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			banned[id] = struct{}{}
		}
	}
	if len(banned) == 0 {
		return ids
	}
	out := ids[:0]
	for _, id := range ids {
		if _, ok := banned[id]; !ok {
			out = append(out, id)
		}
	}
	return out
}

// Presence privacy predicates for the conversation list. The viewers' own
// block and the peer's online_visibility / last_seen_visibility audiences are
// resolved in the same query: a hidden last-seen must never reach the client,
// even in the chat info panel, and blocking keeps the «давно» disguise.
const (
	convPeerBlockedBySQL = `EXISTS (
		SELECT 1 FROM user_blocks b
		WHERE b.blocker_id = cm2.user_id AND b.blocked_id = $1
	)`
	convPeerFriendSQL = `EXISTS (
		SELECT 1 FROM friendships f
		WHERE (f.user1_id = $1 AND f.user2_id = ou.id)
		   OR (f.user1_id = ou.id AND f.user2_id = $1)
	)`
	convOnlineAudienceSQL = `COALESCE(ps_ou.visibility->>'online_visibility',
		CASE WHEN COALESCE(ps_ou.show_online_status, true) THEN 'everyone' ELSE 'nobody' END)`
	convLastSeenAudienceSQL = `COALESCE(ps_ou.visibility->>'last_seen_visibility',
		CASE WHEN COALESCE(ps_ou.show_online_status, true) THEN 'everyone' ELSE 'nobody' END)`
	convOnlineAllowedSQL = `(NOT ` + convPeerBlockedBySQL + `
		AND COALESCE(ps_ou.anonymous_mode, false) = false
		AND (` + convOnlineAudienceSQL + ` = 'everyone'
			OR (` + convOnlineAudienceSQL + ` = 'friends' AND ` + convPeerFriendSQL + `)))`
	convLastSeenAllowedSQL = `(` + convOnlineAllowedSQL + `
		AND (` + convLastSeenAudienceSQL + ` = 'everyone'
			OR (` + convLastSeenAudienceSQL + ` = 'friends' AND ` + convPeerFriendSQL + `)))`
)

// ─── List Conversations ─────────────────────────────────────────────────────
// GET /api/v1/messenger/conversations

// ListConversations godoc
// @Summary      List conversations
// @Description  Get all conversations for the authenticated user
// @Tags         Messenger
// @Produce      json
// @Success      200 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Router       /messenger/conversations [get]
// @Security     BearerAuth
func (h *MessengerHandler) ListConversations(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	query := fmt.Sprintf(`
		SELECT
			c.id, c.last_message_at,
			-- A block held by the peer erases their side of the chat for this
			-- viewer: no preview, no avatar, no presence, no pin/read line and
			-- no unread badge. The blocker keeps seeing the blocked user exactly
			-- as before (only blocked_by_me flips the composer to the unblock
			-- panel). Groups are never affected.
			CASE WHEN NOT c.is_group AND %[1]s THEN NULL ELSE c.last_message_preview END AS last_message_preview,
			c.last_message_sender_id,
			CASE WHEN NOT c.is_group AND %[1]s THEN NULL ELSE c.pinned_message_id END AS pinned_message_id,
			c.updated_at,
			CASE WHEN NOT c.is_group AND %[1]s THEN 0 ELSE cm.unread_count END AS unread_count,
			cm.is_muted,
			-- The blocker sees blocked_by_me (composer → unblock panel). The
			-- blocked side gets no flag at all.
			(CASE WHEN NOT c.is_group AND EXISTS (
				SELECT 1 FROM user_blocks b
				WHERE b.blocker_id = $1 AND b.blocked_id = cm2.user_id
			) THEN true ELSE false END) AS blocked_by_me,
			-- presence_hidden is true when the peer's presence is unavailable:
			-- blocked, anonymous, or online_visibility hides it. The client
			-- must ignore live presence deltas for this chat and show no time.
			(CASE WHEN NOT c.is_group AND NOT %[2]s THEN true ELSE false END) AS presence_hidden,
			c.is_group, c.group_name, c.group_avatar_url, c.is_notes,
			COALESCE(c.encryption_mode, 'server') AS encryption_mode,
			(SELECT COUNT(*) FROM chat_members WHERE conversation_id = c.id) AS member_count,
			-- 1:1 fields (NULL for groups)
			ou.id AS other_id, ou.username AS other_username, ou.display_name AS other_display_name,
			ou.nickname_emoji_id AS other_nickname_emoji_id,
			CASE WHEN NOT c.is_group AND %[1]s THEN NULL ELSE ou.avatar_url END AS other_avatar_url,
			ou.account_number AS other_account_number,
			CASE WHEN NOT c.is_group AND %[2]s THEN ou.is_online ELSE false END AS other_is_online,
			CASE WHEN NOT c.is_group AND %[1]s THEN (now() - interval '30 days')
			     WHEN NOT c.is_group AND %[3]s THEN ou.last_seen_at
			     ELSE NULL END AS other_last_seen_at,
			CASE WHEN NOT c.is_group AND %[1]s THEN NULL ELSE cm2.last_read_at END AS other_last_read_at,
			-- MY read line: where the unread messages begin. The client needs it
			-- to place the "Unread messages" marker and to open a chat there
			-- instead of at the newest message (Telegram does the same).
			cm.last_read_at,
			cm.pinned_at,
			CASE WHEN NOT c.is_group AND NOT c.is_notes AND NOT %[1]s AND b.id IS NOT NULL
			     THEN true ELSE false END AS other_is_bot,
			CASE WHEN NOT c.is_group AND NOT c.is_notes AND NOT %[1]s
			     THEN b.menu_button ELSE NULL END AS other_menu_button
		FROM chat_members cm
		INNER JOIN chat_conversations c ON c.id = cm.conversation_id
		LEFT JOIN chat_members cm2 ON cm2.conversation_id = cm.conversation_id AND cm2.user_id != $1 AND c.is_group = false
		LEFT JOIN users ou ON ou.id = cm2.user_id AND c.is_group = false
		LEFT JOIN bots b ON b.user_id = ou.id AND b.is_active = true
		LEFT JOIN privacy_settings ps_ou ON ps_ou.user_id = ou.id
		WHERE cm.user_id = $1
		ORDER BY (cm.pinned_at IS NULL), cm.pinned_at DESC, c.last_message_at DESC NULLS LAST
	`, convPeerBlockedBySQL, convOnlineAllowedSQL, convLastSeenAllowedSQL)
	rows, err := h.dbFor(c).Query(query, claims.UserID)
	if err != nil {
		httpx.ServerError(c, "list conversations", err)
		return
	}
	defer rows.Close()

	conversations := []ConversationResponse{}
	for rows.Next() {
		var conv ConversationResponse
		var otherID, otherUsername, otherDisplayName, otherNicknameEmojiID, otherAvatar, otherLastSeen sql.NullString
		var otherAccount sql.NullInt64
		var otherOnline sql.NullBool
		var otherLastReadAt, myLastReadAt, myPinnedAt sql.NullString
		var otherIsBot bool
		var otherMenuRaw []byte
		var preview, lastMsgAt, lastMsgSender, pinnedMsg sql.NullString
		var groupName, groupAvatar sql.NullString
		var encryptionMode sql.NullString

		if err := rows.Scan(
			&conv.ID, &lastMsgAt, &preview,
			&lastMsgSender, &pinnedMsg, &conv.UpdatedAt,
			&conv.UnreadCount, &conv.IsMuted,
			&conv.BlockedByMe,
			&conv.PresenceHidden,
			&conv.IsGroup, &groupName, &groupAvatar, &conv.IsNotes,
			&encryptionMode,
			&conv.MemberCount,
			&otherID, &otherUsername, &otherDisplayName, &otherNicknameEmojiID,
			&otherAvatar, &otherAccount, &otherOnline, &otherLastSeen,
			&otherLastReadAt, &myLastReadAt, &myPinnedAt,
			&otherIsBot, &otherMenuRaw,
		); err != nil {
			httpx.ServerError(c, "scan conversation row", err)
			return
		}

		if lastMsgAt.Valid {
			conv.LastMessageAt = &lastMsgAt.String
		}
		if encryptionMode.Valid && encryptionMode.String != "" {
			conv.EncryptionMode = encryptionMode.String
		} else {
			conv.EncryptionMode = encryptionModeServer
		}
		isOpaquePreview := conv.IsNotes || conv.EncryptionMode == encryptionModeE2E
		if preview.Valid {
			if isOpaquePreview {
				// Opaque client ciphertext: pass the blob through verbatim so
				// the owning device can decrypt it locally.
				conv.LastMessagePreview = &preview.String
			} else {
				// Try the preview purpose key (v3), then legacy per-conversation and
				// master-key ciphertexts. If decryption fails, replace the ciphertext
				// with a placeholder — the encrypted blob must never be returned.
				decrypted, err := decryptPreviewForConversation(conv.ID, preview.String)
				if err == nil {
					conv.LastMessagePreview = &decrypted
				} else {
					placeholder := crypto.DecryptionFailedPlaceholder
					conv.LastMessagePreview = &placeholder
				}
			}
		}
		if myLastReadAt.Valid {
			conv.LastReadAt = &myLastReadAt.String
		}
		if myPinnedAt.Valid {
			conv.IsPinned = true
			conv.PinnedAt = &myPinnedAt.String
		}
		if lastMsgSender.Valid {
			conv.LastMessageSenderID = &lastMsgSender.String
		}
		if pinnedMsg.Valid {
			conv.PinnedMessageID = &pinnedMsg.String
		}
		// Group fields
		if groupName.Valid {
			conv.GroupName = &groupName.String
		}
		if groupAvatar.Valid {
			conv.GroupAvatar = &groupAvatar.String
		}
		// 1:1 fields
		if otherID.Valid {
			conv.OtherUserID = &otherID.String
		}
		if otherNicknameEmojiID.Valid {
			conv.OtherNicknameEmojiID = &otherNicknameEmojiID.String
		}
		if otherUsername.Valid {
			conv.OtherUsername = &otherUsername.String
		}
		if otherDisplayName.Valid {
			conv.OtherDisplayName = &otherDisplayName.String
		}
		if otherAvatar.Valid {
			conv.OtherAvatarURL = &otherAvatar.String
		}
		if otherAccount.Valid {
			v := int(otherAccount.Int64)
			conv.OtherAccountNum = &v
		}
		if otherOnline.Valid {
			conv.OtherIsOnline = &otherOnline.Bool
		}
		if otherLastSeen.Valid {
			conv.OtherLastSeenAt = &otherLastSeen.String
		}
		if otherLastReadAt.Valid {
			conv.OtherLastReadAt = &otherLastReadAt.String
		}
		conv.OtherIsBot = otherIsBot
		if len(otherMenuRaw) > 0 && string(otherMenuRaw) != "null" {
			conv.OtherMenuButton = json.RawMessage(otherMenuRaw)
		}

		conversations = append(conversations, conv)
	}

	if conversations == nil {
		conversations = []ConversationResponse{}
	}

	// Overlay the live Redis presence for 1:1 peers: ou.is_online /
	// last_seen_at in Postgres is only a debounced cache and can be minutes
	// stale, which made the conversation list show the wrong status until a
	// WebSocket delta happened to arrive. Blocked conversations keep the masked
	// state produced by the query above and are skipped.
	if h.hub != nil {
		ids := make([]string, 0, len(conversations))
		seenIDs := make(map[string]struct{}, len(conversations))
		for i := range conversations {
			conv := &conversations[i]
			if conv.IsGroup || conv.PresenceHidden || conv.OtherUserID == nil {
				continue
			}
			id := *conv.OtherUserID
			if _, seen := seenIDs[id]; seen {
				continue
			}
			seenIDs[id] = struct{}{}
			ids = append(ids, id)
		}
		if statuses := h.hub.GetPresenceStatuses(ids); len(statuses) > 0 {
			for i := range conversations {
				conv := &conversations[i]
				if conv.IsGroup || conv.PresenceHidden || conv.OtherUserID == nil {
					continue
				}
				st, ok := statuses[*conv.OtherUserID]
				if !ok {
					continue
				}
				online := st.Online
				conv.OtherIsOnline = &online
				// Never resurrect a hidden last-seen from the Redis overlay:
				// SQL returned nil when last_seen_visibility did not allow it.
				if !st.LastSeen.IsZero() && conv.OtherLastSeenAt != nil {
					seen := st.LastSeen.UTC().Format(time.RFC3339)
					conv.OtherLastSeenAt = &seen
				}
			}
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(conversations))
}

// ─── Get or Create Conversation ─────────────────────────────────────────────
// POST /api/v1/messenger/conversations
//
// Race-condition safe: uses the atomic find_or_create_conversation DB function
// which handles concurrent creates via ON CONFLICT on the unique pair index.

// GetOrCreateConversation creates or finds a 1:1 conversation.
// POST /api/v1/messenger/conversations
//
// GetOrCreateConversation godoc
// @Summary      Get or create conversation
// @Description  Find or create a 1:1 conversation with another user
// @Tags         Messenger
// @Accept       json
// @Produce      json
// @Param        request body object true "Target user"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /messenger/conversations [post]
// @Security     BearerAuth
func (h *MessengerHandler) GetOrCreateConversation(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	var req struct {
		UserID string `json:"user_id" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("user_id is required"))
		return
	}

	if req.UserID == claims.UserID {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Cannot chat with yourself"))
		return
	}

	// Verify the other user exists (and is not the notification account:
	// its dialogs are system threads, nobody writes to it).
	var otherExists, otherIsService bool
	err := h.dbFor(c).QueryRow(
		`SELECT EXISTS(SELECT 1 FROM users WHERE id = $1),
			COALESCE((SELECT is_service FROM users WHERE id = $1), false)`,
		req.UserID).Scan(&otherExists, &otherIsService)
	if err != nil {
		httpx.ServerError(c, "check user exists", err)
		return
	}
	if !otherExists {
		c.JSON(http.StatusNotFound, models.ErrorResponse("User not found"))
		return
	}
	if otherIsService {
		c.JSON(http.StatusForbidden, models.ErrorResponse("This is a notification account and does not accept messages"))
		return
	}

	// 1:1 write policy: blocks and a friends-only inbox are enforced before a
	// conversation row exists, so a blocked user cannot even create the chat.
	allowed, reason, gateErr := h.canSendDirect(c, claims.UserID, req.UserID)
	if gateErr != nil {
		httpx.ServerError(c, "check direct message policy", gateErr)
		return
	}
	if !allowed {
		c.JSON(http.StatusForbidden, models.ErrorResponse(reason))
		return
	}

	// Detect whether this is a brand-new 1:1 chat so a bot peer can receive a
	// my_chat_member update once the user starts the conversation.
	var existingConv string
	existingErr := h.dbFor(c).QueryRow(`
		SELECT id FROM chat_conversations
		WHERE user1_id = LEAST($1::uuid, $2::uuid)
		  AND user2_id = GREATEST($1::uuid, $2::uuid)
		  AND COALESCE(encryption_mode, 'server') = 'server'
		LIMIT 1
	`, claims.UserID, req.UserID).Scan(&existingConv)
	isNewConversation := existingErr == sql.ErrNoRows

	// Atomic find-or-create via DB function (race-safe via ON CONFLICT)
	convID, err := h.FindOrCreateConversation(c, claims.UserID, req.UserID)
	if err != nil {
		httpx.ServerError(c, "find or create conversation", err)
		return
	}

	if isNewConversation && h.botUpdates != nil {
		queueAfterCommit(c, func() {
			h.bgGo(func() {
				_ = h.botUpdates.EnqueueMyChatMember(context.Background(), convID, req.UserID, claims.UserID, claims.Username, true)
			})
		})
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"conversation_id": convID}))
}

// ─── Get or Create Notes Conversation ───────────────────────────────────────
// POST /api/v1/messenger/notes

// GetOrCreateNotesConversation creates (once per user) the personal "Заметки"
// self-chat. Messages in it are client-side end-to-end encrypted: the server
// stores only opaque ciphertext and never holds the key, so it can never
// decrypt a note.
//
// GetOrCreateNotesConversation godoc
// @Summary      Get or create the personal notes chat
// @Description  Find or create the user's encrypted "Заметки" self-chat
// @Tags         Messenger
// @Produce      json
// @Success      200 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Router       /messenger/notes [post]
// @Security     BearerAuth
func (h *MessengerHandler) GetOrCreateNotesConversation(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	var convID string
	if err := h.dbFor(c).QueryRow("SELECT find_or_create_notes_conversation($1)", claims.UserID).Scan(&convID); err != nil {
		httpx.ServerError(c, "find or create notes conversation", err)
		return
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"conversation_id": convID, "is_notes": true}))
}

// LeaveConversation removes the user from a conversation.
// DELETE /api/v1/messenger/conversations/:id/leave
//
// LeaveConversation godoc
// @Summary      Leave conversation
// @Description  Remove yourself from a conversation
// @Tags         Messenger
// @Produce      json
// @Param        id path string true "Conversation ID"
// @Success      200 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /messenger/conversations/{id}/leave [delete]
// @Security     BearerAuth
func (h *MessengerHandler) LeaveConversation(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	conversationID := c.Param("id")
	if !isUUID(conversationID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid conversation_id"))
		return
	}

	// The personal notes chat cannot be left: it is the user's own encrypted
	// storage, and leaving would orphan the stored ciphertext.
	access, accessOK := h.loadAccess(c, conversationID, claims.UserID)
	if !accessOK || access == nil {
		return
	}
	// Membership is answered first so a non-member cannot probe the kind of a
	// conversation by the shape of the error.
	if !access.IsMember {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Not a member of this conversation"))
		return
	}
	if access.IsNotes {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Notes conversation cannot be left"))
		return
	}
	// A group cannot lose its last admin via the leave endpoint either: the
	// group would be left with members but nobody able to manage it.
	if access.IsGroup {
		var isAdmin bool
		var adminCount int
		err := h.dbFor(c).QueryRow(`
			SELECT
				EXISTS(SELECT 1 FROM chat_members WHERE conversation_id = $1 AND user_id = $2 AND role = 'admin'),
				(SELECT COUNT(*) FROM chat_members WHERE conversation_id = $1 AND role = 'admin')
		`, conversationID, claims.UserID).Scan(&isAdmin, &adminCount)
		if err != nil {
			httpx.ServerError(c, "check group admin", err)
			return
		}
		if isAdmin && adminCount <= 1 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Cannot leave the group as the last admin"))
			return
		}
	}

	result, err := h.dbFor(c).Exec(
		"DELETE FROM chat_members WHERE conversation_id = $1 AND user_id = $2",
		conversationID, claims.UserID,
	)
	if err != nil {
		httpx.ServerError(c, "leave conversation", err)
		return
	}

	rows, _ := result.RowsAffected()
	if rows == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Membership not found"))
		return
	}

	// H1-chat: revoke the live WebSocket subscription to chat_<convID>. The
	// subscription was authorized at subscribe time based on membership that no
	// longer exists — otherwise the ex-member keeps receiving decrypted messages.
	if h.hub != nil {
		h.hub.ForceUnsubscribeFromChatRooms(claims.UserID, conversationID)
	}

	queueAfterCommit(c, func() {
		if h.botUpdates != nil && access.OtherUserID != "" {
			h.bgGo(func() {
				_ = h.botUpdates.EnqueueMyChatMember(context.Background(), conversationID, access.OtherUserID, claims.UserID, claims.Username, false)
			})
		}
		if h.hub == nil {
			return
		}
		h.bgGo(func() {
			payload := map[string]interface{}{
				"conversation_id": conversationID,
				"user_id":         claims.UserID,
			}
			if memberIDs := h.listConversationMemberIDs(conversationID); len(memberIDs) > 0 {
				payload["recipient_ids"] = memberIDs
			}
			if err := h.hub.PublishToRedis(websocket.RedisChannelChat, websocket.RealtimeEvent{
				Type:    "member_left",
				Payload: payload,
			}); err != nil {
				// Persistence already succeeded; realtime delivery is best effort.
			}
		})
	})

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"left": true}))
}
