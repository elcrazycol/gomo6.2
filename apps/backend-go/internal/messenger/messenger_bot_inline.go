package messenger

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/bots"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/google/uuid"
)

// InlineQuery runs a user's @bot query: enqueues an inline_query update and
// long-polls briefly for the bot's answerInlineQuery response.
// POST /api/v1/messenger/inline-query
func (h *MessengerHandler) InlineQuery(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}
	var req struct {
		Username string `json:"username" binding:"required"`
		Query    string `json:"query"`
		Offset   string `json:"offset"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("username is required"))
		return
	}
	username := strings.TrimPrefix(strings.TrimSpace(req.Username), "@")
	if username == "" || len([]rune(req.Query)) > 256 || len(req.Offset) > 64 {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid inline query"))
		return
	}
	if h.botUpdates == nil {
		c.JSON(http.StatusServiceUnavailable, models.ErrorResponse("Inline mode is unavailable"))
		return
	}
	var botID string
	err := h.lookupDB().QueryRowContext(c.Request.Context(), `
		SELECT id FROM bots WHERE username = $1 AND is_active = true
	`, username).Scan(&botID)
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Bot not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "find inline bot", err)
		return
	}
	if cached, cacheErr := h.botUpdates.FindCachedInlineQuery(c.Request.Context(), botID, claims.UserID, req.Query, req.Offset); cacheErr == nil && cached != nil {
		results := cached.Results
		if len(results) == 0 {
			results = json.RawMessage(`[]`)
		}
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
			"inline_query_id": cached.ID,
			"results":         results,
			"next_offset":     cached.NextOffset,
			"cache_time":      cached.CacheTime,
			"is_personal":     cached.IsPersonal,
		}))
		return
	}
	h.botUpdates.CleanupInlineQueries(c.Request.Context())
	queryID := bots.InlineQueryID()
	if err := h.botUpdates.EnqueueInlineQuery(c.Request.Context(), botID, queryID, claims.UserID, claims.Username, req.Query, req.Offset); err != nil {
		if strings.Contains(err.Error(), "does not accept") {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
			return
		}
		httpx.ServerError(c, "enqueue inline query", err)
		return
	}

	deadline := time.Now().Add(bots.InlineQueryWait)
	for {
		var results []byte
		var nextOffset string
		var cacheTime int
		var isPersonal, answered bool
		err := h.lookupDB().QueryRowContext(c.Request.Context(), `
			SELECT results, next_offset, cache_time, is_personal, answered_at IS NOT NULL
			FROM bot_inline_queries WHERE id = $1
		`, queryID).Scan(&results, &nextOffset, &cacheTime, &isPersonal, &answered)
		if err == nil && answered {
			if len(results) == 0 {
				results = []byte(`[]`)
			}
			c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
				"inline_query_id": queryID,
				"results":         json.RawMessage(results),
				"next_offset":     nextOffset,
				"cache_time":      cacheTime,
				"is_personal":     isPersonal,
			}))
			return
		}
		if time.Now().After(deadline) {
			c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
				"inline_query_id": queryID,
				"results":         []bots.InlineQueryResult{},
				"next_offset":     "",
				"cache_time":      0,
				"is_personal":     false,
			}))
			return
		}
		select {
		case <-c.Request.Context().Done():
			return
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// SendInlineResult posts the selected inline result into a conversation as the
// bot. POST /api/v1/messenger/conversations/:id/inline-result
func (h *MessengerHandler) SendInlineResult(c *gin.Context) {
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
		InlineQueryID string `json:"inline_query_id" binding:"required"`
		ResultID      string `json:"result_id" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("inline_query_id and result_id are required"))
		return
	}
	if !isUUID(req.InlineQueryID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid inline_query_id"))
		return
	}
	access := h.requireMember(c, conversationID, claims.UserID)
	if access == nil {
		return
	}
	if access.IsGroup || access.IsNotes || access.IsService || access.PeerBlockedMe {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Inline results are only available in private 1:1 chats"))
		return
	}
	var botID, botUserID, botUsername, inlineQueryText string
	var resultsRaw []byte
	err := h.lookupDB().QueryRowContext(c.Request.Context(), `
		SELECT q.bot_id::text, b.user_id::text, b.username, q.query, q.results
		FROM bot_inline_queries q
		JOIN bots b ON b.id = q.bot_id AND b.is_active = true
		WHERE q.id = $1 AND q.user_id = $2
		  AND q.answered_at IS NOT NULL
		  AND q.created_at > NOW() - INTERVAL '1 hour'
	`, req.InlineQueryID, claims.UserID).Scan(&botID, &botUserID, &botUsername, &inlineQueryText, &resultsRaw)
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Inline query not found or expired"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "load inline query", err)
		return
	}
	var results []bots.InlineQueryResult
	if err := json.Unmarshal(resultsRaw, &results); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid inline query results"))
		return
	}
	var chosen *bots.InlineQueryResult
	for i := range results {
		if results[i].ID == req.ResultID {
			chosen = &results[i]
			break
		}
	}
	if chosen == nil {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Inline result not found"))
		return
	}
	content := chosen.InputMessageContent.MessageText
	if strings.TrimSpace(content) == "" {
		content = chosen.Title
	}
	msg, err := h.BotSendInlineMessage(c.Request.Context(), botUserID, botUsername, conversationID, content, chosen.ReplyMarkup, uuid.NewString())
	if err != nil {
		var apiErr *BotAPIError
		if errors.As(err, &apiErr) {
			c.JSON(apiErr.Status, models.ErrorResponse(apiErr.Description))
			return
		}
		httpx.ServerError(c, "send inline result", err)
		return
	}
	if h.botUpdates != nil {
		_ = h.botUpdates.EnqueueChosenInlineResult(c.Request.Context(), botID, req.ResultID, claims.UserID, claims.Username, inlineQueryText, conversationID, msg.ID)
	}
	c.JSON(http.StatusOK, models.SuccessResponse(msg))
}
