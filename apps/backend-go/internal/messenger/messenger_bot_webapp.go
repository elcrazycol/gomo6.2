package messenger

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/webapp"
	"github.com/google/uuid"
)

type webAppBotInfo struct {
	ID          string
	UserID      string
	Username    string
	DisplayName string
	TokenHash   string
}

func (h *MessengerHandler) loadWebAppBot(ctx context.Context, conversationID, userID string) (*webAppBotInfo, error) {
	var info webAppBotInfo
	err := h.lookupDB().QueryRowContext(ctx, `
		SELECT b.id::text, b.user_id::text, b.username, COALESCE(b.display_name, ''), b.token_hash
		FROM chat_conversations c
		JOIN chat_members peer ON peer.conversation_id = c.id AND peer.user_id <> $2
		JOIN bots b ON b.user_id = peer.user_id AND b.is_active = true
		WHERE c.id = $1
		  AND COALESCE(c.is_group, false) = false
		  AND COALESCE(c.is_notes, false) = false
		  AND COALESCE(c.is_service, false) = false
		LIMIT 1
	`, conversationID, userID).Scan(&info.ID, &info.UserID, &info.Username, &info.DisplayName, &info.TokenHash)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "bot not found in this chat"}
	}
	if err != nil {
		return nil, err
	}
	return &info, nil
}

// LaunchBotWebApp issues signed initData for a Web App opened in a 1:1 bot
// chat. POST /api/v1/messenger/conversations/:id/webapp/launch
func (h *MessengerHandler) LaunchBotWebApp(c *gin.Context) {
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
		URL string `json:"url"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("url is required"))
		return
	}
	rawURL := strings.TrimSpace(req.URL)
	if err := webapp.ValidateURL(rawURL); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}
	access := h.requireMember(c, conversationID, claims.UserID)
	if access == nil {
		return
	}
	if access.IsGroup || access.IsNotes || access.IsService || access.PeerBlockedMe {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Web Apps are only available in private 1:1 chats with bots"))
		return
	}
	botInfo, err := h.loadWebAppBot(c.Request.Context(), conversationID, claims.UserID)
	if err != nil {
		if apiErr, ok := err.(*BotAPIError); ok {
			c.JSON(apiErr.Status, models.ErrorResponse(apiErr.Description))
			return
		}
		httpx.ServerError(c, "load web app bot", err)
		return
	}
	startParam, err := webapp.StartParam(rawURL)
	if err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}
	var displayName, username string
	if qerr := h.lookupDB().QueryRowContext(c.Request.Context(), `
		SELECT COALESCE(NULLIF(display_name, ''), username), COALESCE(username, '')
		FROM users WHERE id = $1
	`, claims.UserID).Scan(&displayName, &username); qerr != nil && !errors.Is(qerr, sql.ErrNoRows) {
		httpx.ServerError(c, "load web app user", qerr)
		return
	}
	if username == "" {
		username = claims.Username
	}
	if displayName == "" {
		displayName = username
	}
	userPayload, err := json.Marshal(map[string]any{
		"id":         claims.UserID,
		"is_bot":     false,
		"first_name": displayName,
		"username":   username,
	})
	if err != nil {
		httpx.ServerError(c, "marshal web app user", err)
		return
	}
	fields := map[string]string{
		"user":          string(userPayload),
		"chat_instance": conversationID,
		"chat_type":     "private",
		"aud":           webapp.Origin(rawURL),
	}
	if startParam != "" {
		fields["start_param"] = startParam
	}
	initData, err := webapp.SignInitData(botInfo.TokenHash, fields, time.Now().UTC())
	if err != nil {
		httpx.ServerError(c, "sign web app init data", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"init_data":        initData,
		"aud":              fields["aud"],
		"start_param":      startParam,
		"bot_username":     botInfo.Username,
		"bot_display_name": botInfo.DisplayName,
	}))
}

// SendBotWebAppData persists a service message for data sent by a Web App and
// delivers `web_app_data` to the bot through the regular update queue.
// POST /api/v1/messenger/conversations/:id/webapp/data
func (h *MessengerHandler) SendBotWebAppData(c *gin.Context) {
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
		Data       string `json:"data"`
		ButtonText string `json:"button_text"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}
	if len(req.Data) > webapp.MaxDataBytes {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Web App data is too large (max 4096 bytes)"))
		return
	}
	buttonText := strings.TrimSpace(req.ButtonText)
	if len([]rune(buttonText)) > 64 {
		buttonText = string([]rune(buttonText)[:64])
	}
	access := h.requireMember(c, conversationID, claims.UserID)
	if access == nil {
		return
	}
	if access.IsGroup || access.IsNotes || access.IsService || access.PeerBlockedMe {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Web Apps are only available in private 1:1 chats with bots"))
		return
	}
	if _, err := h.loadWebAppBot(c.Request.Context(), conversationID, claims.UserID); err != nil {
		if apiErr, ok := err.(*BotAPIError); ok {
			c.JSON(apiErr.Status, models.ErrorResponse(apiErr.Description))
			return
		}
		httpx.ServerError(c, "load web app bot", err)
		return
	}

	const serviceLabel = "Данные Web App отправлены боту"
	encrypted, err := EncryptContentForConversation(conversationID, serviceLabel)
	if err != nil {
		httpx.ServerError(c, "encrypt web app data message", err)
		return
	}
	payload, _ := json.Marshal(map[string]any{"button_text": buttonText})
	sendReq := SendMessageRequest{
		Type:     "web_app_data",
		Content:  serviceLabel,
		Payload:  payload,
		ClientID: "wad-" + uuid.NewString(),
	}
	tx, ownsTx, err := h.txFor(c)
	if err != nil {
		httpx.ServerError(c, "begin transaction", err)
		return
	}
	defer func() {
		if ownsTx {
			_ = tx.Rollback()
		}
	}()
	msg, err := insertChatMessageRow(tx, conversationID, claims.UserID, sendReq, encrypted, 0, "")
	if err != nil {
		httpx.ServerError(c, "insert web app data message", err)
		return
	}
	msg.Content = serviceLabel
	if !updateConversationPreview(c, tx, conversationID, false, serviceLabel, claims.UserID) {
		return
	}
	if ownsTx {
		if err := tx.Commit(); err != nil {
			httpx.ServerError(c, "commit web app data message", err)
			return
		}
	}
	normalizeMessageEnvelope(&msg)
	queueAfterCommit(c, func() {
		if h.hub != nil {
			h.bgGo(func() { h.broadcastNewMessage(conversationID, msg, claims, false) })
		}
		if h.botUpdates != nil {
			sentAt, _ := time.Parse(time.RFC3339Nano, msg.SentAt)
			if sentAt.IsZero() {
				sentAt = time.Now().UTC()
			}
			_ = h.botUpdates.EnqueueWebAppData(context.Background(), conversationID, claims.UserID, claims.Username, msg.ID, req.Data, buttonText, sentAt)
		}
	})
	c.JSON(http.StatusOK, models.SuccessResponse(msg))
}
