package messenger

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/bots"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/media"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/google/uuid"
)

// BotAPIError is a messenger handler failure translated for the Bot API layer.
type BotAPIError struct {
	Status      int
	Description string
}

func (e *BotAPIError) Error() string { return e.Description }

// BotChatInfo is the getChat result for a 1:1 conversation.
type BotChatInfo struct {
	ID          string
	Type        string
	UserID      string
	Username    string
	DisplayName string
	AvatarURL   string
	IsOnline    bool
}

// SetBotUpdates wires the bot update queue into messenger side effects.
func (h *MessengerHandler) SetBotUpdates(s *bots.Service) { h.botUpdates = s }

func botAttachmentObjects(atts []Attachment) []map[string]any {
	if len(atts) == 0 {
		return nil
	}
	out := make([]map[string]any, 0, len(atts))
	for _, att := range atts {
		out = append(out, map[string]any{
			"file_id": att.ID,
			"type":    att.Type,
			"name":    att.Name,
			"size":    att.Size,
			"mime":    att.Mime,
		})
	}
	return out
}

func (h *MessengerHandler) enqueueBotMessage(conversationID string, claims *auth.Claims, msg MessageResponse, cleanContent string) {
	if h.botUpdates == nil || claims == nil {
		return
	}
	sentAt := time.Now().UTC()
	if parsed, err := time.Parse(time.RFC3339Nano, msg.SentAt); err == nil {
		sentAt = parsed
	}
	ev := bots.MessageEvent{
		ConversationID: conversationID,
		SenderUserID:   claims.UserID,
		SenderUsername: claims.Username,
		UpdateType:     "message",
		MessageID:      msg.ID,
		Content:        cleanContent,
		SentAt:         sentAt,
		ReplyTo:        msg.ParentMessageID,
		Payload:        msg.Payload,
		Attachments:    botAttachmentObjects(msg.Attachments),
	}
	publishPool.Go(func() {
		if err := h.botUpdates.EnqueueMessageEvent(context.Background(), ev); err != nil {
			// Best effort: a bot update failure must never break a user send.
			return
		}
	})
}

func (h *MessengerHandler) enqueueBotEdited(conversationID string, claims *auth.Claims, messageID, content string) {
	if h.botUpdates == nil || claims == nil {
		return
	}
	editedAt := time.Now().UTC().Format(time.RFC3339)
	ev := bots.MessageEvent{
		ConversationID: conversationID,
		SenderUserID:   claims.UserID,
		SenderUsername: claims.Username,
		UpdateType:     "edited_message",
		MessageID:      messageID,
		Content:        content,
		SentAt:         time.Now().UTC(),
		EditedAt:       &editedAt,
	}
	publishPool.Go(func() {
		_ = h.botUpdates.EnqueueMessageEvent(context.Background(), ev)
	})
}

func (h *MessengerHandler) enqueueBotDeleted(conversationID string, claims *auth.Claims, messageID string) {
	if h.botUpdates == nil || claims == nil {
		return
	}
	ev := bots.MessageEvent{
		ConversationID: conversationID,
		SenderUserID:   claims.UserID,
		SenderUsername: claims.Username,
		UpdateType:     "message_deleted",
		MessageID:      messageID,
	}
	publishPool.Go(func() {
		_ = h.botUpdates.EnqueueMessageEvent(context.Background(), ev)
	})
}

// checkBotPrivateChat enforces the 1:1-only policy and membership for a bot.
func (h *MessengerHandler) checkBotPrivateChat(ctx context.Context, botUserID, conversationID string) error {
	var isGroup, isNotes, isService, isMember bool
	err := h.db.QueryRowContext(ctx, `
		SELECT COALESCE(c.is_group, false), COALESCE(c.is_notes, false), COALESCE(c.is_service, false),
		       EXISTS(SELECT 1 FROM chat_members WHERE conversation_id = c.id AND user_id = $2)
		FROM chat_conversations c WHERE c.id = $1
	`, conversationID, botUserID).Scan(&isGroup, &isNotes, &isService, &isMember)
	if errors.Is(err, sql.ErrNoRows) {
		return &BotAPIError{Status: http.StatusBadRequest, Description: "chat not found"}
	}
	if err != nil {
		return err
	}
	if !isMember {
		return &BotAPIError{Status: http.StatusForbidden, Description: "bot is not a member of this chat"}
	}
	if isGroup || isNotes || isService {
		return &BotAPIError{Status: http.StatusBadRequest, Description: "bots can only message in private 1:1 chats"}
	}
	return nil
}

func (h *MessengerHandler) invokeBotHandler(
	ctx context.Context,
	handler gin.HandlerFunc,
	method, path string,
	params gin.Params,
	body any,
	userID, username string,
) (*models.APIResponse, int, error) {
	return h.invokeBotHandlerOpts(ctx, handler, method, path, params, body, userID, username, false)
}

func (h *MessengerHandler) invokeBotHandlerOpts(
	ctx context.Context,
	handler gin.HandlerFunc,
	method, path string,
	params gin.Params,
	body any,
	userID, username string,
	allowInline bool,
) (*models.APIResponse, int, error) {
	var reader *bytes.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, 0, err
		}
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	req := httptest.NewRequest(method, path, reader).WithContext(ctx)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	c.Request = req
	c.Params = params
	c.Set("claims", &auth.Claims{UserID: userID, Username: username})
	c.Set("is_bot", true)
	if allowInline {
		c.Set("allow_bot_inline_send", true)
	}
	handler(c)

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		if w.Code >= 400 {
			return nil, w.Code, &BotAPIError{Status: w.Code, Description: "messenger request failed"}
		}
		return nil, w.Code, fmt.Errorf("decode messenger response: %w", err)
	}
	if w.Code >= 400 || !resp.Success {
		desc := "messenger request failed"
		if resp.Error != nil && *resp.Error != "" {
			desc = *resp.Error
		}
		return &resp, w.Code, &BotAPIError{Status: w.Code, Description: desc}
	}
	return &resp, w.Code, nil
}

func decodeMessageResponse(resp *models.APIResponse) (*MessageResponse, error) {
	if resp == nil || resp.Data == nil {
		return nil, errors.New("empty messenger response")
	}
	raw, err := json.Marshal(resp.Data)
	if err != nil {
		return nil, err
	}
	var msg MessageResponse
	if err := json.Unmarshal(raw, &msg); err != nil {
		return nil, err
	}
	return &msg, nil
}

// BotSendMessage sends a text message from the bot into an existing 1:1 chat.
func (h *MessengerHandler) BotSendMessage(ctx context.Context, botUserID, botUsername, conversationID, content string, replyTo *string, clientID string, replyMarkup json.RawMessage) (*MessageResponse, error) {
	if !isUUID(conversationID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id"}
	}
	if err := h.checkBotPrivateChat(ctx, botUserID, conversationID); err != nil {
		return nil, err
	}
	if strings.TrimSpace(clientID) == "" {
		clientID = uuid.NewString()
	}
	body := SendMessageRequest{
		Type:            "text",
		Content:         content,
		ClientID:        clientID,
		ParentMessageID: replyTo,
	}
	if len(replyMarkup) > 0 {
		payload, err := json.Marshal(map[string]json.RawMessage{"reply_markup": replyMarkup})
		if err != nil {
			return nil, err
		}
		body.Payload = payload
	}
	resp, _, err := h.invokeBotHandler(ctx, h.SendMessage, http.MethodPost,
		"/api/v1/messenger/conversations/"+conversationID+"/messages",
		gin.Params{{Key: "id", Value: conversationID}}, body, botUserID, botUsername)
	if err != nil {
		return nil, err
	}
	msg, err := decodeMessageResponse(resp)
	if err != nil {
		return nil, err
	}
	msg.SenderUsername = botUsername
	return msg, nil
}

// BotMediaInput carries a Bot API media upload (photo/document/video).
type BotMediaInput struct {
	Kind     string // photo | document | video
	Filename string
	Mime     string
	Data     []byte
}

// BotSendMedia stores a bot-uploaded attachment and sends it as a message.
func (h *MessengerHandler) BotSendMedia(ctx context.Context, botUserID, botUsername, conversationID string, mediaInput BotMediaInput, caption string, replyTo *string, clientID string, replyMarkup json.RawMessage) (*MessageResponse, error) {
	if !isUUID(conversationID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id"}
	}
	if err := h.checkBotPrivateChat(ctx, botUserID, conversationID); err != nil {
		return nil, err
	}
	if h.storage == nil {
		return nil, &BotAPIError{Status: http.StatusServiceUnavailable, Description: "media storage is unavailable"}
	}
	if len(mediaInput.Data) == 0 || len(mediaInput.Data) > 50*1024*1024 {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "media file is empty or too large (max 50 MB)"}
	}
	if strings.TrimSpace(clientID) == "" {
		clientID = uuid.NewString()
	}
	name := strings.TrimSpace(mediaInput.Filename)
	if name == "" {
		name = "file"
	}
	ext := strings.ToLower(filepath.Ext(name))
	if len(ext) > 10 || strings.ContainsAny(ext, "/\\") {
		ext = ""
	}
	baseKey := fmt.Sprintf("%s/messenger/%d_%s", botUserID, time.Now().UnixMilli(), uuid.NewString()[:8])
	var uploadedKeys []string
	cleanup := func() {
		for _, key := range uploadedKeys {
			_ = h.storage.DeleteFile("uploads", key)
		}
	}

	var attachment AttachmentInput
	switch mediaInput.Kind {
	case "photo":
		if ext == "" {
			ext = ".jpg"
		}
		generated, err := media.GenerateImageVariants(mediaInput.Data)
		if err != nil {
			return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid image"}
		}
		key := baseKey + ext
		if _, err := h.storage.UploadFileEncrypted("uploads", key, generated.Original, "image/"+strings.TrimPrefix(ext, ".")); err != nil {
			return nil, err
		}
		uploadedKeys = append(uploadedKeys, key)
		previewKey := key + ".preview.jpg"
		if _, err := h.storage.UploadFileEncrypted("uploads", previewKey, generated.Preview, generated.PreviewType); err != nil {
			cleanup()
			return nil, err
		}
		uploadedKeys = append(uploadedKeys, previewKey)
		meta, _ := json.Marshal(map[string]any{
			"width":       generated.Width,
			"height":      generated.Height,
			"preview_key": previewKey,
			"thumb_hash":  generated.ThumbHash,
			"pipeline":    "messenger-image-v2",
			"source_size": len(mediaInput.Data),
			"stored_size": len(generated.Original),
		})
		metaStr := string(meta)
		attachment = AttachmentInput{
			URL: key, Type: "image", Name: name, Size: int64(len(generated.Original)),
			Mime: "image/" + strings.TrimPrefix(ext, "."), Meta: &metaStr,
		}
	case "video":
		generated, err := media.GenerateVideoVariants(ctx, mediaInput.Data, ext, nil)
		if err != nil {
			return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid video"}
		}
		key := baseKey + ".mp4"
		if _, err := h.storage.UploadFileEncrypted("uploads", key, generated.Video, "video/mp4"); err != nil {
			return nil, err
		}
		uploadedKeys = append(uploadedKeys, key)
		posterKey := key + ".poster.jpg"
		if _, err := h.storage.UploadFileEncrypted("uploads", posterKey, generated.Poster, "image/jpeg"); err != nil {
			cleanup()
			return nil, err
		}
		uploadedKeys = append(uploadedKeys, posterKey)
		meta, _ := json.Marshal(map[string]any{
			"width":       generated.Width,
			"height":      generated.Height,
			"preview_key": posterKey,
			"thumb_hash":  generated.PosterThumbHash,
			"duration":    generated.Duration.Seconds(),
			"animated":    generated.IsAnimated(),
		})
		metaStr := string(meta)
		attachment = AttachmentInput{
			URL: key, Type: "video", Name: name, Size: int64(len(generated.Video)),
			Mime: "video/mp4", Meta: &metaStr,
		}
	default:
		if ext == "" {
			ext = ".bin"
		}
		key := baseKey + ext
		mime := strings.TrimSpace(mediaInput.Mime)
		if mime == "" || mime == "application/octet-stream" {
			mime = "application/octet-stream"
		}
		if _, err := h.storage.UploadFileEncrypted("uploads", key, mediaInput.Data, mime); err != nil {
			return nil, err
		}
		uploadedKeys = append(uploadedKeys, key)
		attachment = AttachmentInput{
			URL: key, Type: "file", Name: name, Size: int64(len(mediaInput.Data)), Mime: mime,
		}
	}

	body := SendMessageRequest{
		Type:            "media",
		Content:         caption,
		ClientID:        clientID,
		ParentMessageID: replyTo,
		Attachments:     []AttachmentInput{attachment},
	}
	if len(replyMarkup) > 0 {
		payload, err := json.Marshal(map[string]json.RawMessage{"reply_markup": replyMarkup})
		if err != nil {
			cleanup()
			return nil, err
		}
		body.Payload = payload
	}
	resp, _, err := h.invokeBotHandler(ctx, h.SendMessage, http.MethodPost,
		"/api/v1/messenger/conversations/"+conversationID+"/messages",
		gin.Params{{Key: "id", Value: conversationID}}, body, botUserID, botUsername)
	if err != nil {
		cleanup()
		return nil, err
	}
	msg, err := decodeMessageResponse(resp)
	if err != nil {
		cleanup()
		return nil, err
	}
	msg.SenderUsername = botUsername
	return msg, nil
}

// BotSendInlineMessage posts an inline-mode result on behalf of the bot into
// a 1:1 conversation the bot is not necessarily a member of (the user chose
// the result in their composer).
func (h *MessengerHandler) BotSendInlineMessage(ctx context.Context, botUserID, botUsername, conversationID, content string, replyMarkup json.RawMessage, clientID string) (*MessageResponse, error) {
	if !isUUID(conversationID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id"}
	}
	var isGroup, isNotes, isService bool
	err := h.db.QueryRowContext(ctx, `
		SELECT COALESCE(is_group, false), COALESCE(is_notes, false), COALESCE(is_service, false)
		FROM chat_conversations WHERE id = $1
	`, conversationID).Scan(&isGroup, &isNotes, &isService)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "chat not found"}
	}
	if err != nil {
		return nil, err
	}
	if isGroup || isNotes || isService {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "inline mode is only available in private 1:1 chats"}
	}
	if strings.TrimSpace(clientID) == "" {
		clientID = uuid.NewString()
	}
	body := SendMessageRequest{Type: "text", Content: content, ClientID: clientID}
	if len(replyMarkup) > 0 {
		payload, err := json.Marshal(map[string]json.RawMessage{"reply_markup": replyMarkup})
		if err != nil {
			return nil, err
		}
		body.Payload = payload
	}
	resp, _, err := h.invokeBotHandlerOpts(ctx, h.SendMessage, http.MethodPost,
		"/api/v1/messenger/conversations/"+conversationID+"/messages",
		gin.Params{{Key: "id", Value: conversationID}}, body, botUserID, botUsername, true)
	if err != nil {
		return nil, err
	}
	msg, err := decodeMessageResponse(resp)
	if err != nil {
		return nil, err
	}
	msg.SenderUsername = botUsername
	return msg, nil
}

// BotEditMessage edits a message previously sent by the bot.
func (h *MessengerHandler) BotEditMessage(ctx context.Context, botUserID, botUsername, conversationID, messageID, content string) error {
	if !isUUID(conversationID) || !isUUID(messageID) {
		return &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id or message_id"}
	}
	if err := h.checkBotPrivateChat(ctx, botUserID, conversationID); err != nil {
		return err
	}
	_, _, err := h.invokeBotHandler(ctx, h.EditMessage, http.MethodPut,
		"/api/v1/messenger/conversations/"+conversationID+"/messages/"+messageID,
		gin.Params{{Key: "id", Value: conversationID}, {Key: "msgId", Value: messageID}},
		EditMessageRequest{Content: content}, botUserID, botUsername)
	return err
}

// BotDeleteMessage deletes a message previously sent by the bot.
func (h *MessengerHandler) BotDeleteMessage(ctx context.Context, botUserID, botUsername, conversationID, messageID string) error {
	if !isUUID(conversationID) || !isUUID(messageID) {
		return &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id or message_id"}
	}
	if err := h.checkBotPrivateChat(ctx, botUserID, conversationID); err != nil {
		return err
	}
	_, _, err := h.invokeBotHandler(ctx, h.DeleteMessage, http.MethodDelete,
		"/api/v1/messenger/conversations/"+conversationID+"/messages/"+messageID,
		gin.Params{{Key: "id", Value: conversationID}, {Key: "msgId", Value: messageID}},
		nil, botUserID, botUsername)
	return err
}

// BotSendChatAction publishes a typing indicator in a 1:1 chat.
func (h *MessengerHandler) BotSendChatAction(ctx context.Context, botUserID, botUsername, conversationID, action string) error {
	if !isUUID(conversationID) {
		return &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id"}
	}
	if action != "typing" {
		return &BotAPIError{Status: http.StatusBadRequest, Description: "unsupported chat action"}
	}
	if err := h.checkBotPrivateChat(ctx, botUserID, conversationID); err != nil {
		return err
	}
	if h.hub != nil {
		_ = h.hub.PublishToRedis(websocket.RedisChannelChat, websocket.RealtimeEvent{
			Type: "chat_typing",
			Payload: map[string]interface{}{
				"conversation_id": conversationID,
				"user_id":         botUserID,
				"username":        botUsername,
				"is_typing":       true,
			},
		})
	}
	return nil
}

// BotGetChat returns the private chat and its human participant.
func (h *MessengerHandler) BotGetChat(ctx context.Context, botUserID, conversationID string) (*BotChatInfo, error) {
	if !isUUID(conversationID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id"}
	}
	var info BotChatInfo
	var isGroup, isNotes, isService bool
	var peerID, username, displayName, avatar sql.NullString
	var online sql.NullBool
	err := h.db.QueryRowContext(ctx, `
		SELECT COALESCE(c.is_group, false), COALESCE(c.is_notes, false), COALESCE(c.is_service, false),
		       u.id::text, u.username, u.display_name, u.avatar_url, u.is_online
		FROM chat_conversations c
		JOIN chat_members self ON self.conversation_id = c.id AND self.user_id = $2
		LEFT JOIN chat_members peer ON peer.conversation_id = c.id AND peer.user_id <> $2
		LEFT JOIN users u ON u.id = peer.user_id
		WHERE c.id = $1
		LIMIT 1
	`, conversationID, botUserID).Scan(&isGroup, &isNotes, &isService, &peerID, &username, &displayName, &avatar, &online)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "chat not found or bot is not a member"}
	}
	if err != nil {
		return nil, err
	}
	if isGroup || isNotes || isService {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "bots can only use private 1:1 chats"}
	}
	info = BotChatInfo{
		ID:          conversationID,
		Type:        "private",
		UserID:      peerID.String,
		Username:    username.String,
		DisplayName: displayName.String,
		AvatarURL:   avatar.String,
		IsOnline:    online.Bool,
	}
	return &info, nil
}

// BotGetMessage returns one message of a private chat (used after edits).
func (h *MessengerHandler) BotGetMessage(ctx context.Context, botUserID, botUsername, conversationID, messageID string) (*MessageResponse, error) {
	if !isUUID(conversationID) || !isUUID(messageID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id or message_id"}
	}
	if err := h.checkBotPrivateChat(ctx, botUserID, conversationID); err != nil {
		return nil, err
	}
	resp, _, err := h.invokeBotHandler(ctx, h.GetMessages, http.MethodGet,
		"/api/v1/messenger/conversations/"+conversationID+"/messages?ids="+messageID,
		gin.Params{{Key: "id", Value: conversationID}}, nil, botUserID, botUsername)
	if err != nil {
		return nil, err
	}
	if resp == nil || resp.Data == nil {
		return nil, &BotAPIError{Status: http.StatusNotFound, Description: "message not found"}
	}
	raw, err := json.Marshal(resp.Data)
	if err != nil {
		return nil, err
	}
	var msgs []MessageResponse
	if err := json.Unmarshal(raw, &msgs); err != nil || len(msgs) == 0 {
		return nil, &BotAPIError{Status: http.StatusNotFound, Description: "message not found"}
	}
	return &msgs[0], nil
}

// BotInfoResponse is the chat profile's bot metadata (commands menu).
type BotInfoResponse struct {
	IsBot       bool              `json:"is_bot"`
	Username    string            `json:"username,omitempty"`
	DisplayName string            `json:"display_name,omitempty"`
	Description string            `json:"description,omitempty"`
	Commands    []bots.BotCommand `json:"commands"`
}

// GetConversationBotInfo returns bot metadata for a 1:1 conversation whose peer
// is an active bot. Non-bot chats return is_bot=false with an empty command list.
// GET /api/v1/messenger/conversations/:id/bot
func (h *MessengerHandler) GetConversationBotInfo(c *gin.Context) {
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
	empty := BotInfoResponse{IsBot: false, Commands: []bots.BotCommand{}}
	if access.IsGroup || access.IsNotes || access.IsService || access.PeerBlockedMe {
		c.JSON(http.StatusOK, models.SuccessResponse(empty))
		return
	}
	var info BotInfoResponse
	var raw []byte
	err := h.db.QueryRowContext(c.Request.Context(), `
		SELECT b.username, COALESCE(b.display_name, ''), COALESCE(b.description, ''), COALESCE(b.commands, '[]'::jsonb)
		FROM chat_conversations c
		JOIN chat_members peer ON peer.conversation_id = c.id AND peer.user_id <> $2
		JOIN bots b ON b.user_id = peer.user_id AND b.is_active = true
		WHERE c.id = $1
		  AND COALESCE(c.is_group, false) = false
		  AND COALESCE(c.is_notes, false) = false
		  AND COALESCE(c.is_service, false) = false
		LIMIT 1
	`, conversationID, claims.UserID).Scan(&info.Username, &info.DisplayName, &info.Description, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusOK, models.SuccessResponse(empty))
		return
	}
	if err != nil {
		httpx.ServerError(c, "load conversation bot info", err)
		return
	}
	info.IsBot = true
	info.Commands = []bots.BotCommand{}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &info.Commands)
	}
	if info.Commands == nil {
		info.Commands = []bots.BotCommand{}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(info))
}
