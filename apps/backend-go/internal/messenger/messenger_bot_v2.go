package messenger

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/bots"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/media"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/richmsg"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/google/uuid"
)

// BotDraftInput is one ephemeral streaming draft sent by a bot.
type BotDraftInput struct {
	DraftID string
	// Type is "text" or "rich".
	Type    string
	Content string
	CanStop bool
	// ReplyTo mirrors the final message's reply target so the draft bubble can
	// show the quoted message from the first frame (our extension over Telegram).
	ReplyTo *string
}

// BotSendDraft publishes an ephemeral draft update (WS event bot_message_draft)
// to the human member of a private bot chat. Drafts are never persisted: the
// final message is sent separately with sendMessage/sendRichMessage.
func (h *MessengerHandler) BotSendDraft(ctx context.Context, botUserID, botUsername, conversationID string, draft BotDraftInput) error {
	if !isUUID(conversationID) {
		return &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id"}
	}
	if err := h.checkBotPrivateChat(ctx, botUserID, conversationID); err != nil {
		return err
	}
	draft.DraftID = strings.TrimSpace(draft.DraftID)
	if draft.DraftID == "" || len(draft.DraftID) > 64 {
		return &BotAPIError{Status: http.StatusBadRequest, Description: "draft_id must be 1..64 characters"}
	}
	kind := strings.ToLower(strings.TrimSpace(draft.Type))
	if kind == "" {
		kind = "text"
	}
	if kind != "text" && kind != "rich" {
		return &BotAPIError{Status: http.StatusBadRequest, Description: "invalid draft type"}
	}
	if kind == "rich" && draft.Content != "" {
		if _, err := richmsg.Decode(draft.Content); err != nil {
			return &BotAPIError{Status: http.StatusBadRequest, Description: "invalid rich_message"}
		}
	}
	payload := map[string]interface{}{
		"conversation_id": conversationID,
		"draft_id":        draft.DraftID,
		"sender_user_id":  botUserID,
		"sender_username": botUsername,
		"type":            kind,
		"can_stop":        draft.CanStop,
		"updated_at":      time.Now().UTC().Format(time.RFC3339Nano),
	}
	if draft.ReplyTo != nil && strings.TrimSpace(*draft.ReplyTo) != "" {
		payload["reply_to_message_id"] = strings.TrimSpace(*draft.ReplyTo)
	}
	if draft.Content != "" {
		encrypted, err := EncryptContentForConversation(conversationID, draft.Content)
		if err != nil {
			return err
		}
		payload["encrypted_content"] = encrypted
	} else {
		payload["content"] = ""
	}
	if memberIDs := h.listConversationMemberIDs(conversationID); len(memberIDs) > 0 {
		payload["recipient_ids"] = memberIDs
	}
	if h.hub != nil {
		if err := h.hub.PublishToRedis(websocket.RedisChannelChat, websocket.RealtimeEvent{
			Type:    websocket.MessageTypeBotMessageDraft,
			Payload: payload,
		}); err != nil {
			return err
		}
	}
	return nil
}

// StopBotDraft is called by the user pressing «Стоп» on a streaming draft.
// It clears the draft for the client and enqueues message_generation_stopped
// for the bot. POST /api/v1/messenger/conversations/:id/bot-draft/stop
func (h *MessengerHandler) StopBotDraft(c *gin.Context) {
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
		DraftID string `json:"draft_id" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.DraftID) == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("draft_id is required"))
		return
	}
	access := h.requireMember(c, conversationID, claims.UserID)
	if access == nil {
		return
	}
	if access.IsGroup || access.IsNotes || access.IsService || access.PeerBlockedMe {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Bot drafts are only available in private 1:1 chats"))
		return
	}
	if h.botUpdates == nil {
		httpx.ServerError(c, "bot drafts unavailable", nil)
		return
	}
	if err := h.botUpdates.EnqueueGenerationStopped(c.Request.Context(), conversationID, claims.UserID, claims.Username, strings.TrimSpace(req.DraftID)); err != nil {
		if strings.Contains(err.Error(), "not found") || strings.Contains(err.Error(), "does not accept") {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
			return
		}
		httpx.ServerError(c, "enqueue generation stopped", err)
		return
	}
	if h.hub != nil {
		payload := map[string]interface{}{
			"conversation_id": conversationID,
			"draft_id":        strings.TrimSpace(req.DraftID),
		}
		if memberIDs := h.listConversationMemberIDs(conversationID); len(memberIDs) > 0 {
			payload["recipient_ids"] = memberIDs
		}
		if err := h.hub.PublishToRedis(websocket.RedisChannelChat, websocket.RealtimeEvent{
			Type:    websocket.MessageTypeBotDraftCleared,
			Payload: payload,
		}); err != nil {
			httpx.ServerError(c, "publish draft clear", err)
			return
		}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"stopped": true}))
}

// BotUploadRichMedia stores a rich-message media attachment (document/photo/
// video) in the public emojis bucket and returns its public URL. Rich messages
// reference media by URL, so uploaded files must be directly readable by the
// client (documents and photos inside the document body, not chat attachments).
func (h *MessengerHandler) BotUploadRichMedia(ctx context.Context, botUserID string, mediaInput BotMediaInput) (string, error) {
	if h.storage == nil {
		return "", &BotAPIError{Status: http.StatusServiceUnavailable, Description: "media storage is unavailable"}
	}
	kind := strings.ToLower(strings.TrimSpace(mediaInput.Kind))
	if kind != "photo" && kind != "video" && kind != "document" {
		return "", &BotAPIError{Status: http.StatusBadRequest, Description: "media type must be photo, video or document"}
	}
	data := mediaInput.Data
	if len(data) == 0 || len(data) > 50*1024*1024 {
		return "", &BotAPIError{Status: http.StatusBadRequest, Description: "media file is empty or too large (max 50 MB)"}
	}
	name := strings.TrimSpace(mediaInput.Filename)
	if name == "" {
		name = "file"
	}
	ext := strings.ToLower(filepath.Ext(name))
	if len(ext) > 10 || strings.ContainsAny(ext, "/\\") {
		ext = ""
	}
	mime := strings.ToLower(strings.TrimSpace(mediaInput.Mime))
	var contentType string
	switch kind {
	case "photo":
		generated, err := media.GenerateImageVariants(data)
		if err != nil {
			return "", &BotAPIError{Status: http.StatusBadRequest, Description: "invalid image"}
		}
		data = generated.Original
		switch ext {
		case ".jpg", ".jpeg":
			contentType = "image/jpeg"
		case ".png":
			contentType = "image/png"
		case ".gif":
			contentType = "image/gif"
		case ".webp":
			contentType = "image/webp"
		default:
			ext = ".jpg"
			contentType = "image/jpeg"
		}
	case "video":
		if mime != "" && !strings.HasPrefix(mime, "video/") {
			return "", &BotAPIError{Status: http.StatusBadRequest, Description: "invalid video media type"}
		}
		ext = ".mp4"
		contentType = mime
		if contentType == "" || contentType == "application/octet-stream" {
			contentType = "video/mp4"
		}
	case "document":
		if ext == "" {
			ext = ".bin"
		}
		contentType = mime
		if contentType == "" || contentType == "application/octet-stream" {
			contentType = "application/octet-stream"
		}
		// Documents are served inline from a public bucket: never allow active
		// content that could execute script in the Gomo6 origin.
		switch contentType {
		case "text/html", "application/xhtml+xml", "image/svg+xml", "text/javascript",
			"application/javascript", "application/x-javascript", "application/x-sh":
			return "", &BotAPIError{Status: http.StatusBadRequest, Description: "unsupported document media type"}
		}
		if ext == ".html" || ext == ".htm" || ext == ".svg" || ext == ".js" || ext == ".mjs" ||
			ext == ".xhtml" || ext == ".sh" || ext == ".xml" || ext == ".jsx" {
			return "", &BotAPIError{Status: http.StatusBadRequest, Description: "unsupported document file type"}
		}
	}
	key := fmt.Sprintf("rich/%s/%d_%s%s", botUserID, time.Now().UnixMilli(), uuid.NewString()[:8], ext)
	if _, err := h.storage.UploadFile("emojis", key, data, contentType); err != nil {
		return "", err
	}
	return "/storage/v1/object/emojis/" + key, nil
}

func (h *MessengerHandler) botInlineSend(ctx context.Context, botUserID, botUsername, conversationID string, body SendMessageRequest) (*MessageResponse, error) {
	if strings.TrimSpace(body.ClientID) == "" {
		body.ClientID = uuid.NewString()
	}
	resp, _, err := h.invokeBotHandlerOpts(ctx, h.SendMessage, http.MethodPost,
		"/api/v1/messenger/conversations/"+conversationID+"/messages",
		gin.Params{{Key: "id", Value: conversationID}}, body, botUserID, botUsername,
		map[string]bool{"allow_bot_inline_send": true})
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

// BotSendInlineRichMessage posts a selected rich inline result into a 1:1 chat.
func (h *MessengerHandler) BotSendInlineRichMessage(ctx context.Context, botUserID, botUsername, conversationID, content string, replyMarkup json.RawMessage, clientID string) (*MessageResponse, error) {
	if !isUUID(conversationID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id"}
	}
	body := SendMessageRequest{Type: "rich", Content: content, ClientID: clientID}
	if len(replyMarkup) > 0 && string(replyMarkup) != "null" {
		payload, err := json.Marshal(map[string]json.RawMessage{"reply_markup": replyMarkup})
		if err != nil {
			return nil, err
		}
		body.Payload = payload
	}
	return h.botInlineSend(ctx, botUserID, botUsername, conversationID, body)
}

// BotSendInlineMedia posts a selected photo/video/document inline result.
func (h *MessengerHandler) BotSendInlineMedia(ctx context.Context, botUserID, botUsername, conversationID, kind, sourceURL, caption string, replyMarkup json.RawMessage, clientID string) (*MessageResponse, error) {
	if !isUUID(conversationID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id"}
	}
	kind = strings.ToLower(strings.TrimSpace(kind))
	if kind != "photo" && kind != "video" && kind != "document" {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "media type must be photo, video or document"}
	}
	data, filename, ctype, err := bots.FetchMediaURL(ctx, sourceURL)
	if err != nil {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: err.Error()}
	}
	attachment, uploadedKeys, err := h.storeBotMedia(ctx, botUserID, BotMediaInput{
		Kind: kind, Filename: filename, Mime: ctype, Data: data,
	})
	if err != nil {
		return nil, err
	}
	body := SendMessageRequest{
		Type:        "media",
		Content:     caption,
		ClientID:    clientID,
		Attachments: []AttachmentInput{attachment},
	}
	if len(replyMarkup) > 0 && string(replyMarkup) != "null" {
		payload, err := json.Marshal(map[string]json.RawMessage{"reply_markup": replyMarkup})
		if err != nil {
			for _, key := range uploadedKeys {
				_ = h.storage.DeleteFile("uploads", key)
			}
			return nil, err
		}
		body.Payload = payload
	}
	msg, err := h.botInlineSend(ctx, botUserID, botUsername, conversationID, body)
	if err != nil {
		for _, key := range uploadedKeys {
			_ = h.storage.DeleteFile("uploads", key)
		}
		return nil, err
	}
	return msg, nil
}

// BotSendInlineSticker posts a selected sticker inline result.
func (h *MessengerHandler) BotSendInlineSticker(ctx context.Context, botUserID, botUsername, conversationID, stickerID string, replyMarkup json.RawMessage, clientID string) (*MessageResponse, error) {
	if !isUUID(conversationID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id"}
	}
	stickerID = strings.TrimSpace(stickerID)
	if stickerID == "" || !isUUID(stickerID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid sticker"}
	}
	payloadObj := map[string]json.RawMessage{}
	stickerRaw, err := json.Marshal(stickerID)
	if err != nil {
		return nil, err
	}
	payloadObj["sticker_id"] = stickerRaw
	if len(replyMarkup) > 0 && string(replyMarkup) != "null" {
		payloadObj["reply_markup"] = replyMarkup
	}
	payload, err := json.Marshal(payloadObj)
	if err != nil {
		return nil, err
	}
	body := SendMessageRequest{Type: "sticker", Payload: payload, ClientID: clientID}
	return h.botInlineSend(ctx, botUserID, botUsername, conversationID, body)
}
