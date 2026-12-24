package messenger

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
)

// Bounds for in-chat message search. The scan is bounded so a search on a
// huge history can never become an unbounded server-side walk: the newest
// maxSearchScan messages of the conversation are decrypted and matched.
const (
	maxSearchScan    = 2000
	defaultSearchLen = 30
	maxSearchLimit   = 50
	maxSearchQuery   = 100
)

// SearchMessages searches the visible text of a conversation's messages.
// GET /api/v1/messenger/conversations/:id/messages/search?q=...&limit=30
//
// SearchMessages godoc
// @Summary      Search messages in a conversation
// @Description  Case-insensitive substring search over recent non-deleted messages
// @Tags         Messenger
// @Produce      json
// @Param        id path string true "Conversation ID"
// @Param        q query string true "Search query"
// @Param        limit query int false "Maximum matches (default 30, max 50)"
// @Success      200 {object} models.APIResponse
// @Router       /messenger/conversations/{id}/messages/search [get]
// @Security     BearerAuth
func (h *MessengerHandler) SearchMessages(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}
	conversationID := c.Param("id")
	if conversationID == "" || !isUUID(conversationID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid conversation_id"))
		return
	}
	access := h.requireMember(c, conversationID, claims.UserID)
	if access == nil {
		return
	}
	// Blocked side: the chat is erased for this viewer.
	if access.PeerBlockedMe && !access.IsGroup && !access.IsNotes {
		c.JSON(http.StatusOK, models.SuccessResponse([]MessageResponse{}))
		return
	}
	if access.IsOpaque() {
		// Notes/E2E content is opaque to the server: the device searches its
		// own decrypted copy instead of sending plaintext here.
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Search is not available for encrypted conversations"))
		return
	}

	query := strings.TrimSpace(c.Query("q"))
	if query == "" || len([]rune(query)) > maxSearchQuery {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid search query"))
		return
	}
	limit := defaultSearchLen
	if raw := c.Query("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid limit"))
			return
		}
		if n > maxSearchLimit {
			n = maxSearchLimit
		}
		if n < limit {
			limit = n
		}
	}
	tokens := strings.Fields(strings.ToLower(query))
	if len(tokens) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse([]MessageResponse{}))
		return
	}

	columns := buildMessageSelectColumns(access.IsNotes)
	rows, err := h.dbFor(c).Query(`
		`+columns+`
		FROM chat_messages m
		LEFT JOIN users u ON u.id = m.sender_user_id
		WHERE m.conversation_id = $1 AND m.is_deleted = false
		ORDER BY m.sent_at DESC, m.event_id DESC
		LIMIT $2
	`, conversationID, maxSearchScan)
	if err != nil {
		httpx.ServerError(c, "search messages", err)
		return
	}
	defer rows.Close()

	matches := []MessageResponse{}
	for rows.Next() && len(matches) < limit {
		msg, scanErr := scanMessageRow(rows, conversationID, access.IsNotes, access.IsE2E())
		if scanErr != nil {
			httpx.ServerError(c, "scan search message", scanErr)
			return
		}
		if msg.IsDeleted {
			continue
		}
		haystack := strings.ToLower(msg.Content)
		if msg.SenderUsername != "" {
			haystack += "\n" + strings.ToLower(msg.SenderUsername)
		}
		ok := true
		for _, token := range tokens {
			if !strings.Contains(haystack, token) {
				ok = false
				break
			}
		}
		if ok {
			matches = append(matches, *msg)
		}
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "iterate search messages", err)
		return
	}
	if !h.attachMessageExtras(c, matches) {
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(matches))
}
