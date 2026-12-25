package messenger

import (
	"database/sql"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
)

// maxPinnedChats caps how many conversations one user can pin at once.
const maxPinnedChats = 3

// SetChatPinned pins or unpins a conversation in the caller's chat list.
//
//	PUT /api/v1/messenger/conversations/:id/pin-chat
//	{"pinned": true}
//
// Pinning is per-user (stored on the caller's chat_members row). A newly
// pinned chat gets pinned_at = NOW(), so it sorts above previously pinned
// chats; unpinning clears the timestamp.
func (h *MessengerHandler) SetChatPinned(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	conversationID := c.Param("id")
	if conversationID == "" || !isUUID(conversationID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid conversation_id"))
		return
	}

	var body struct {
		Pinned *bool `json:"pinned"`
	}
	if err := c.ShouldBindJSON(&body); err != nil || body.Pinned == nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("pinned is required"))
		return
	}

	if h.requireMember(c, conversationID, claims.UserID) == nil {
		return
	}

	pinnedAt := sql.NullString{}
	if *body.Pinned {
		var current sql.NullString
		var pinnedCount int
		err := h.dbFor(c).QueryRow(`
			SELECT m.pinned_at,
			       (SELECT COUNT(*) FROM chat_members p
			        WHERE p.user_id = $2 AND p.pinned_at IS NOT NULL)
			FROM chat_members m
			WHERE m.conversation_id = $1 AND m.user_id = $2
		`, conversationID, claims.UserID).Scan(&current, &pinnedCount)
		if errors.Is(err, sql.ErrNoRows) {
			c.JSON(http.StatusForbidden, models.ErrorResponse("Not a member of this conversation"))
			return
		}
		if err != nil {
			httpx.ServerError(c, "check chat pin", err)
			return
		}
		if current.Valid {
			// Already pinned: idempotent, keep the original order timestamp.
			c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
				"pinned":    true,
				"pinned_at": current.String,
			}))
			return
		}
		if pinnedCount >= maxPinnedChats {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("chat pin limit reached (3)"))
			return
		}
	}

	err := h.dbFor(c).QueryRow(`
		UPDATE chat_members
		SET pinned_at = CASE WHEN $3 THEN NOW() ELSE NULL END
		WHERE conversation_id = $1 AND user_id = $2
		RETURNING pinned_at
	`, conversationID, claims.UserID, *body.Pinned).Scan(&pinnedAt)
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Not a member of this conversation"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "set chat pinned", err)
		return
	}

	data := gin.H{"pinned": *body.Pinned, "pinned_at": nil}
	if pinnedAt.Valid {
		data["pinned_at"] = pinnedAt.String
	}
	c.JSON(http.StatusOK, models.SuccessResponse(data))
}
