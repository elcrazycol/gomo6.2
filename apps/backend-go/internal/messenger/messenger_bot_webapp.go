package messenger

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/webapp"
	"github.com/google/uuid"
	"github.com/lib/pq"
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
	if h.botUpdates != nil {
		if err := h.botUpdates.ClaimWebAppURLs(c.Request.Context(), botInfo.ID, []string{rawURL}); err != nil {
			if strings.Contains(err.Error(), "already used by another bot") || strings.Contains(err.Error(), "not allowed for this bot") {
				c.JSON(http.StatusForbidden, models.ErrorResponse(err.Error()))
				return
			}
			httpx.ServerError(c, "claim web app url", err)
			return
		}
	}
	fields := map[string]string{
		"user":          string(userPayload),
		"chat_instance": conversationID,
		"chat_type":     "private",
		"aud":           webapp.Origin(rawURL),
		"bot_id":        botInfo.ID,
		"bot_username":  botInfo.Username,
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

// RefreshBotWebApp re-issues fresh signed initData for a Web App that is
// already open (same contract/validation as launch; long-lived forms call it
// through the host bridge before submitting to the bot server).
// POST /api/v1/messenger/conversations/:id/webapp/refresh
func (h *MessengerHandler) RefreshBotWebApp(c *gin.Context) {
	h.LaunchBotWebApp(c)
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

var webAppStorageKeyRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

func validateWebAppStorageKey(key string) error {
	if len(key) == 0 || len(key) > webapp.MaxStorageKeyLen || !webAppStorageKeyRe.MatchString(key) {
		return errors.New("invalid storage key (1..128 chars, A-Z a-z 0-9 _ -)")
	}
	return nil
}

// WebAppStorage is the host bridge for Telegram.WebApp.CloudStorage:
// per-bot, per-user key-value storage synchronised across devices.
// POST /api/v1/messenger/conversations/:id/webapp/storage
func (h *MessengerHandler) WebAppStorage(c *gin.Context) {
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
		Op    string   `json:"op"`
		Key   string   `json:"key"`
		Keys  []string `json:"keys"`
		Value *string  `json:"value"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}
	access := h.requireMember(c, conversationID, claims.UserID)
	if access == nil {
		return
	}
	if access.IsGroup || access.IsNotes || access.IsService || access.PeerBlockedMe {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Web App storage is only available in private 1:1 bot chats"))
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
	ctx := c.Request.Context()
	db := h.lookupDB()
	switch strings.ToLower(strings.TrimSpace(req.Op)) {
	case "get":
		if err := validateWebAppStorageKey(req.Key); err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
			return
		}
		var value string
		err := db.QueryRowContext(ctx, `
			SELECT value FROM bot_webapp_storage WHERE bot_id = $1 AND user_id = $2 AND key = $3
		`, botInfo.ID, claims.UserID, req.Key).Scan(&value)
		if errors.Is(err, sql.ErrNoRows) {
			c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"value": nil}))
			return
		}
		if err != nil {
			httpx.ServerError(c, "read web app storage", err)
			return
		}
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"value": value}))
	case "get_many":
		if len(req.Keys) > webapp.MaxStorageItemsPerCall {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("too many keys (max 100)"))
			return
		}
		for _, key := range req.Keys {
			if err := validateWebAppStorageKey(key); err != nil {
				c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
				return
			}
		}
		values := map[string]string{}
		if len(req.Keys) > 0 {
			rows, qerr := db.QueryContext(ctx, `
				SELECT key, value FROM bot_webapp_storage
				WHERE bot_id = $1 AND user_id = $2 AND key = ANY($3)
			`, botInfo.ID, claims.UserID, pq.Array(req.Keys))
			if qerr != nil {
				httpx.ServerError(c, "read web app storage batch", qerr)
				return
			}
			for rows.Next() {
				var k, v string
				if serr := rows.Scan(&k, &v); serr != nil {
					rows.Close()
					httpx.ServerError(c, "scan web app storage", serr)
					return
				}
				values[k] = v
			}
			if rerr := rows.Err(); rerr != nil {
				rows.Close()
				httpx.ServerError(c, "iterate web app storage", rerr)
				return
			}
			rows.Close()
		}
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"values": values}))
	case "get_keys":
		rows, qerr := db.QueryContext(ctx, `
			SELECT key FROM bot_webapp_storage WHERE bot_id = $1 AND user_id = $2 ORDER BY key
		`, botInfo.ID, claims.UserID)
		if qerr != nil {
			httpx.ServerError(c, "list web app storage keys", qerr)
			return
		}
		defer rows.Close()
		keys := []string{}
		for rows.Next() {
			var k string
			if serr := rows.Scan(&k); serr != nil {
				httpx.ServerError(c, "scan web app storage key", serr)
				return
			}
			keys = append(keys, k)
		}
		if rerr := rows.Err(); rerr != nil {
			httpx.ServerError(c, "iterate web app storage keys", rerr)
			return
		}
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"keys": keys}))
	case "set":
		if err := validateWebAppStorageKey(req.Key); err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
			return
		}
		if req.Value == nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("value is required"))
			return
		}
		if len([]byte(*req.Value)) > webapp.MaxStorageValueBytes {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("storage value is too large (max 4096 bytes)"))
			return
		}
		var exists bool
		if err := db.QueryRowContext(ctx, `
			SELECT EXISTS(SELECT 1 FROM bot_webapp_storage WHERE bot_id = $1 AND user_id = $2 AND key = $3)
		`, botInfo.ID, claims.UserID, req.Key).Scan(&exists); err != nil {
			httpx.ServerError(c, "check web app storage key", err)
			return
		}
		if !exists {
			var count int
			if err := db.QueryRowContext(ctx, `
				SELECT COUNT(*) FROM bot_webapp_storage WHERE bot_id = $1 AND user_id = $2
			`, botInfo.ID, claims.UserID).Scan(&count); err != nil {
				httpx.ServerError(c, "count web app storage keys", err)
				return
			}
			if count >= webapp.MaxStorageKeys {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("too many storage keys (max 1024)"))
				return
			}
		}
		if _, err := db.ExecContext(ctx, `
			INSERT INTO bot_webapp_storage (bot_id, user_id, key, value, updated_at)
			VALUES ($1, $2, $3, $4, NOW())
			ON CONFLICT (bot_id, user_id, key)
			DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
		`, botInfo.ID, claims.UserID, req.Key, *req.Value); err != nil {
			httpx.ServerError(c, "write web app storage", err)
			return
		}
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"ok": true}))
	case "remove":
		if err := validateWebAppStorageKey(req.Key); err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
			return
		}
		if _, err := db.ExecContext(ctx, `
			DELETE FROM bot_webapp_storage WHERE bot_id = $1 AND user_id = $2 AND key = $3
		`, botInfo.ID, claims.UserID, req.Key); err != nil {
			httpx.ServerError(c, "remove web app storage key", err)
			return
		}
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"ok": true}))
	case "remove_many":
		if len(req.Keys) > webapp.MaxStorageItemsPerCall {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("too many keys (max 100)"))
			return
		}
		for _, key := range req.Keys {
			if err := validateWebAppStorageKey(key); err != nil {
				c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
				return
			}
		}
		if len(req.Keys) > 0 {
			if _, err := db.ExecContext(ctx, `
				DELETE FROM bot_webapp_storage WHERE bot_id = $1 AND user_id = $2 AND key = ANY($3)
			`, botInfo.ID, claims.UserID, pq.Array(req.Keys)); err != nil {
				httpx.ServerError(c, "remove web app storage keys", err)
				return
			}
		}
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"ok": true}))
	default:
		c.JSON(http.StatusBadRequest, models.ErrorResponse("unsupported storage op"))
	}
}
