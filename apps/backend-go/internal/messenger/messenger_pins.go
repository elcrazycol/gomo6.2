package messenger

import (
	"database/sql"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/websocket"
)

// maxPinnedMessages caps the pinned list per conversation (Telegram's limit).
const maxPinnedMessages = 10

// TogglePin pins or unpins a message in a conversation.
// POST /api/v1/messenger/conversations/:id/pin
//
// TogglePin godoc
// @Summary      Toggle pin message
// @Description  Pin or unpin a message in a conversation (multiple pins allowed, up to 10)
// @Tags         Messenger
// @Accept       json
// @Produce      json
// @Param        id path string true "Conversation ID"
// @Param        request body object true "Message to pin"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /messenger/conversations/{id}/pin [post]
// @Security     BearerAuth
func (h *MessengerHandler) TogglePin(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	conversationID := c.Param("id")
	if !isUUID(conversationID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid conversation_id"))
		return
	}

	var req struct {
		MessageID string `json:"message_id" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("message_id is required"))
		return
	}
	if !isUUID(req.MessageID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid message_id"))
		return
	}

	// A pin changes shared state (every member sees it), so it obeys the same
	// 1:1 policy as a send.
	access := h.requireMember(c, conversationID, claims.UserID)
	if access == nil {
		return
	}
	if !h.enforceDirectWritePolicy(c, access, claims.UserID) {
		return
	}

	var msgExists bool
	if err := h.dbFor(c).QueryRow(
		"SELECT EXISTS(SELECT 1 FROM chat_messages WHERE id = $1 AND conversation_id = $2 AND is_deleted = false)",
		req.MessageID, conversationID,
	).Scan(&msgExists); err != nil {
		httpx.ServerError(c, "check message exists", err)
		return
	}
	if !msgExists {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Message not found in this conversation"))
		return
	}

	db := h.dbFor(c)
	var alreadyPinned bool
	if err := db.QueryRow(
		"SELECT EXISTS(SELECT 1 FROM chat_pinned_messages WHERE conversation_id = $1 AND message_id = $2)",
		conversationID, req.MessageID,
	).Scan(&alreadyPinned); err != nil {
		httpx.ServerError(c, "check pinned state", err)
		return
	}

	pinned := !alreadyPinned
	if alreadyPinned {
		if _, err := db.Exec(
			"DELETE FROM chat_pinned_messages WHERE conversation_id = $1 AND message_id = $2",
			conversationID, req.MessageID,
		); err != nil {
			httpx.ServerError(c, "unpin message", err)
			return
		}
	} else {
		var count int
		if err := db.QueryRow(
			"SELECT COUNT(*) FROM chat_pinned_messages WHERE conversation_id = $1",
			conversationID,
		).Scan(&count); err != nil {
			httpx.ServerError(c, "count pinned messages", err)
			return
		}
		if count >= maxPinnedMessages {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Too many pinned messages (max 10)"))
			return
		}
		if _, err := db.Exec(
			`INSERT INTO chat_pinned_messages (conversation_id, message_id, pinned_by)
			 VALUES ($1, $2, $3)
			 ON CONFLICT (conversation_id, message_id) DO NOTHING`,
			conversationID, req.MessageID, claims.UserID,
		); err != nil {
			httpx.ServerError(c, "pin message", err)
			return
		}
	}

	// Keep the legacy single-pin column in sync: the newest pin (or NULL).
	// This preserves compatibility with older clients and gives the chat list
	// one canonical "last pinned" marker while the full list lives in pins.
	var newest sql.NullString
	if err := db.QueryRow(
		`SELECT message_id::text
		 FROM chat_pinned_messages
		 WHERE conversation_id = $1
		 ORDER BY pinned_at DESC, message_id DESC
		 LIMIT 1`,
		conversationID,
	).Scan(&newest); err != nil && err != sql.ErrNoRows {
		httpx.ServerError(c, "get newest pin", err)
		return
	}
	var newestArg interface{}
	if newest.Valid {
		newestArg = newest.String
	}
	if _, err := db.Exec(
		"UPDATE chat_conversations SET pinned_message_id = $2 WHERE id = $1",
		conversationID, newestArg,
	); err != nil {
		httpx.ServerError(c, "update conversation pin", err)
		return
	}

	// Return the ordered pin ids alongside the legacy field so clients update
	// the whole pinned strip in one round trip.
	pins, err := h.pinnedMessageIDs(db, conversationID)
	if err != nil {
		httpx.ServerError(c, "list pinned ids", err)
		return
	}
	var legacy interface{}
	if len(pins) > 0 {
		legacy = pins[0]
	}

	// Pins are shared state: every member's pinned strip must update without a
	// reload. conversation_updated with pins_changed tells clients to refetch
	// the authoritative pin list (which already filters deleted messages).
	queueAfterCommit(c, func() {
		if h.hub == nil {
			return
		}
		publishPool.Go(func() {
			payload := map[string]interface{}{
				"conversation_id": conversationID,
				"pins_changed":    true,
				"event":           "conversation_updated",
			}
			if memberIDs := h.listConversationMemberIDs(conversationID); len(memberIDs) > 0 {
				payload["recipient_ids"] = memberIDs
			}
			_ = h.hub.PublishToRedis(websocket.RedisChannelChat, websocket.RealtimeEvent{
				Type:    "conversation_updated",
				Payload: payload,
			})
		})
	})

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"pinned":             pinned,
		"pinned_message_id":  legacy,
		"pinned_message_ids": pins,
	}))
}

// ListPinnedMessages returns the pinned messages of a conversation, newest
// pin first, with the same decryption/envelope rules as the message page.
// GET /api/v1/messenger/conversations/:id/pins
//
// ListPinnedMessages godoc
// @Summary      List pinned messages
// @Description  Get all pinned messages of a conversation (max 10)
// @Tags         Messenger
// @Produce      json
// @Param        id path string true "Conversation ID"
// @Success      200 {object} models.APIResponse
// @Router       /messenger/conversations/{id}/pins [get]
// @Security     BearerAuth
func (h *MessengerHandler) ListPinnedMessages(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}
	conversationID := c.Param("id")
	if !isUUID(conversationID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid conversation_id"))
		return
	}
	access := h.requireMember(c, conversationID, claims.UserID)
	if access == nil {
		return
	}
	// The blocked side sees the chat erased: no pins either.
	if access.PeerBlockedMe && !access.IsGroup && !access.IsNotes {
		c.JSON(http.StatusOK, models.SuccessResponse([]MessageResponse{}))
		return
	}

	columns := buildMessageSelectColumns(access.IsNotes)
	rows, err := h.dbFor(c).Query(`
		`+columns+`
		FROM chat_messages m
		LEFT JOIN users u ON u.id = m.sender_user_id
		JOIN chat_pinned_messages p
		  ON p.message_id = m.id AND p.conversation_id = m.conversation_id
		WHERE m.conversation_id = $1 AND m.is_deleted = false
		ORDER BY p.pinned_at DESC, p.message_id DESC
		LIMIT $2
	`, conversationID, maxPinnedMessages)
	if err != nil {
		httpx.ServerError(c, "list pinned messages", err)
		return
	}
	defer rows.Close()

	messages := []MessageResponse{}
	for rows.Next() {
		msg, scanErr := scanMessageRow(rows, conversationID, access.IsNotes, access.IsE2E())
		if scanErr != nil {
			httpx.ServerError(c, "scan pinned message", scanErr)
			return
		}
		messages = append(messages, *msg)
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "iterate pinned messages", err)
		return
	}
	if !h.attachMessageExtras(c, messages) {
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(messages))
}

// pinnedMessageIDs returns pinned message ids ordered newest-pin-first.
func (h *MessengerHandler) pinnedMessageIDs(db dbExecutor, conversationID string) ([]string, error) {
	rows, err := db.Query(
		`SELECT message_id::text
		 FROM chat_pinned_messages
		 WHERE conversation_id = $1
		 ORDER BY pinned_at DESC, message_id DESC
		 LIMIT $2`,
		conversationID, maxPinnedMessages,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}
