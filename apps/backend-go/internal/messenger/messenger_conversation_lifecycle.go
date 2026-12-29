package messenger

import (
	"database/sql"
	"net/http"

	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"

	"github.com/gin-gonic/gin"
)

// conversationMemberIDs reads every member of a conversation inside the
// request transaction (before a delete removes chat_members).
func (h *MessengerHandler) conversationMemberIDs(c *gin.Context, conversationID string) ([]string, error) {
	rows, err := h.dbFor(c).Query(
		`SELECT user_id FROM chat_members WHERE conversation_id = $1`, conversationID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := make([]string, 0, 2)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		if id != "" {
			ids = append(ids, id)
		}
	}
	return ids, rows.Err()
}

// loadConversationAttachmentKeys collects every S3 key owned by a
// conversation's attachments before the rows are deleted.
func (h *MessengerHandler) loadConversationAttachmentKeys(c *gin.Context, conversationID string) ([]attachmentKeyRow, error) {
	rows, err := h.dbFor(c).Query(`
		SELECT ma.url, ma.meta
		FROM message_attachments ma
		JOIN chat_messages m ON m.id = ma.message_id
		WHERE m.conversation_id = $1
	`, conversationID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]attachmentKeyRow, 0, 4)
	for rows.Next() {
		var row attachmentKeyRow
		var meta sql.NullString
		if err := rows.Scan(&row.URL, &meta); err != nil {
			return nil, err
		}
		if meta.Valid {
			value := meta.String
			row.Meta = &value
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

// groupDeletePolicy rejects a group member who is not an admin: deleting a
// group chat for everyone is an admin action. Direct chats / notes have no
// group role and always pass.
func (h *MessengerHandler) groupDeletePolicy(c *gin.Context, access *conversationAccess, userID string) bool {
	if access == nil || !access.IsGroup {
		return true
	}
	var isAdmin bool
	if err := h.dbFor(c).QueryRow(`
		SELECT EXISTS(
			SELECT 1 FROM chat_members
			WHERE conversation_id = $1 AND user_id = $2 AND role = 'admin'
		)
	`, access.ID, userID).Scan(&isAdmin); err != nil {
		httpx.ServerError(c, "check group admin", err)
		return false
	}
	if !isAdmin {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Only group admins can delete a group chat"))
		return false
	}
	return true
}

// DeleteConversation removes the conversation for ALL its members.
// DELETE /api/v1/messenger/conversations/:id
func (h *MessengerHandler) DeleteConversation(c *gin.Context) {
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
	if c.Query("scope") != "all" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Confirm scope=all to delete for every participant"))
		return
	}
	if !h.groupDeletePolicy(c, access, claims.UserID) {
		return
	}

	memberIDs, err := h.conversationMemberIDs(c, conversationID)
	if err != nil {
		httpx.ServerError(c, "list conversation members", err)
		return
	}
	attachments, err := h.loadConversationAttachmentKeys(c, conversationID)
	if err != nil {
		httpx.ServerError(c, "load conversation attachments", err)
		return
	}
	storageKeys := attachmentStorageKeys(attachments)

	result, err := h.dbFor(c).Exec(`DELETE FROM chat_conversations WHERE id = $1`, conversationID)
	if err != nil {
		httpx.ServerError(c, "delete conversation", err)
		return
	}
	if affected, _ := result.RowsAffected(); affected == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Conversation not found"))
		return
	}

	queueAfterCommit(c, func() {
		if len(storageKeys) > 0 {
			h.bgGo(func() { h.deleteStorageObjects(storageKeys) })
		}
		if h.hub == nil {
			return
		}
		h.bgGo(func() {
			for _, userID := range memberIDs {
				h.hub.ForceUnsubscribeFromChatRooms(userID, conversationID)
				_ = h.hub.PublishMessengerRefresh(userID)
			}
		})
	})

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"deleted": true}))
}

// ClearHistory removes every message in the conversation but keeps the
// conversation itself (members, chat row) in the list — empty.
// DELETE /api/v1/messenger/conversations/:id/messages
func (h *MessengerHandler) ClearHistory(c *gin.Context) {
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
	if c.Query("scope") != "all" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Confirm scope=all to delete for every participant"))
		return
	}
	if !h.groupDeletePolicy(c, access, claims.UserID) {
		return
	}

	memberIDs, err := h.conversationMemberIDs(c, conversationID)
	if err != nil {
		httpx.ServerError(c, "list conversation members", err)
		return
	}
	attachments, err := h.loadConversationAttachmentKeys(c, conversationID)
	if err != nil {
		httpx.ServerError(c, "load conversation attachments", err)
		return
	}
	storageKeys := attachmentStorageKeys(attachments)

	if _, err := h.dbFor(c).Exec(
		`DELETE FROM chat_messages WHERE conversation_id = $1`, conversationID,
	); err != nil {
		httpx.ServerError(c, "clear conversation messages", err)
		return
	}
	if _, err := h.dbFor(c).Exec(`
		UPDATE chat_conversations
		SET last_message_preview = NULL,
		    last_message_at = NULL,
		    last_message_sender_id = NULL,
		    pinned_message_id = NULL,
		    updated_at = NOW()
		WHERE id = $1
	`, conversationID); err != nil {
		httpx.ServerError(c, "reset conversation preview", err)
		return
	}
	if _, err := h.dbFor(c).Exec(`
		UPDATE chat_members
		SET unread_count = 0,
		    last_read_message_id = NULL,
		    last_read_at = NULL,
		    last_delivered_at = NULL
		WHERE conversation_id = $1
	`, conversationID); err != nil {
		httpx.ServerError(c, "reset conversation read state", err)
		return
	}

	queueAfterCommit(c, func() {
		if len(storageKeys) > 0 {
			h.bgGo(func() { h.deleteStorageObjects(storageKeys) })
		}
		if h.hub == nil {
			return
		}
		h.bgGo(func() {
			for _, userID := range memberIDs {
				_ = h.hub.PublishMessengerRefresh(userID)
			}
		})
	})

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"cleared": true}))
}
