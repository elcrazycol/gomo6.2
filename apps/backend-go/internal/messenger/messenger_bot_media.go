package messenger

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/gomo6/backend/internal/bots"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/media"
	"github.com/google/uuid"
)

// BotMediaInput carries a Bot API media upload (photo/document/video) or a
// reference to an existing attachment resolved from a file_id.
type BotMediaInput struct {
	Kind     string // photo | document | video
	Filename string
	Mime     string
	Data     []byte
	Existing *BotExistingAttachment
}

// BotMediaGroupItem is one album entry: stored media plus its formatted caption
// (already converted from Bot API HTML/entities into messenger wire format).
type BotMediaGroupItem struct {
	Media   BotMediaInput
	Caption string
}

// BotExistingAttachment is an attachment row the bot may access (via a chat it
// is a member of).
type BotExistingAttachment struct {
	ID   string
	URL  string
	Type string
	Name string
	Size int64
	Mime string
	Meta *string
}

// BotResolveFileID loads an attachment accessible to the bot (any message in a
// conversation the bot belongs to).
func (h *MessengerHandler) BotResolveFileID(ctx context.Context, botUserID, fileID string) (*BotExistingAttachment, error) {
	if !isUUID(fileID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid file_id"}
	}
	var att BotExistingAttachment
	var meta sql.NullString
	err := h.lookupDB().QueryRowContext(ctx, `
		SELECT a.id::text, a.url, a.type, a.name, a.size, a.mime, a.meta
		FROM message_attachments a
		JOIN chat_messages m ON m.id = a.message_id AND m.is_deleted = false
		JOIN chat_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = $2
		WHERE a.id = $1
		LIMIT 1
	`, fileID, botUserID).Scan(&att.ID, &att.URL, &att.Type, &att.Name, &att.Size, &att.Mime, &meta)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "file not found"}
	}
	if err != nil {
		return nil, err
	}
	if meta.Valid {
		v := meta.String
		att.Meta = &v
	}
	return &att, nil
}

// BotDownloadFile returns the decrypted bytes of an accessible attachment.
func (h *MessengerHandler) BotDownloadFile(ctx context.Context, botUserID, fileID string) ([]byte, *BotExistingAttachment, error) {
	att, err := h.BotResolveFileID(ctx, botUserID, fileID)
	if err != nil {
		return nil, nil, err
	}
	if h.storage == nil {
		return nil, nil, &BotAPIError{Status: http.StatusServiceUnavailable, Description: "media storage is unavailable"}
	}
	data, _, err := h.storage.GetFileEncrypted("uploads", att.URL)
	if err != nil {
		return nil, nil, &BotAPIError{Status: http.StatusNotFound, Description: "file not found"}
	}
	return data, att, nil
}

// storeBotMedia validates/uploads media into the messenger storage pipeline
// and returns an AttachmentInput plus uploaded storage keys for cleanup.
func (h *MessengerHandler) storeBotMedia(ctx context.Context, botUserID string, mediaInput BotMediaInput) (AttachmentInput, []string, error) {
	if mediaInput.Existing != nil {
		ex := mediaInput.Existing
		switch mediaInput.Kind {
		case "photo":
			if ex.Type != "image" {
				return AttachmentInput{}, nil, &BotAPIError{Status: http.StatusBadRequest, Description: "file_id is not a photo"}
			}
		case "video":
			if ex.Type != "video" {
				return AttachmentInput{}, nil, &BotAPIError{Status: http.StatusBadRequest, Description: "file_id is not a video"}
			}
		}
		return AttachmentInput{
			URL: ex.URL, Type: ex.Type, Name: ex.Name, Size: ex.Size, Mime: ex.Mime, Meta: ex.Meta,
		}, nil, nil
	}
	if h.storage == nil {
		return AttachmentInput{}, nil, &BotAPIError{Status: http.StatusServiceUnavailable, Description: "media storage is unavailable"}
	}
	if len(mediaInput.Data) == 0 || len(mediaInput.Data) > 50*1024*1024 {
		return AttachmentInput{}, nil, &BotAPIError{Status: http.StatusBadRequest, Description: "media file is empty or too large (max 50 MB)"}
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
			return AttachmentInput{}, nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid image"}
		}
		key := baseKey + ext
		if _, err := h.storage.UploadFileEncrypted("uploads", key, generated.Original, "image/"+strings.TrimPrefix(ext, ".")); err != nil {
			return AttachmentInput{}, nil, err
		}
		uploadedKeys = append(uploadedKeys, key)
		previewKey := key + ".preview.jpg"
		if _, err := h.storage.UploadFileEncrypted("uploads", previewKey, generated.Preview, generated.PreviewType); err != nil {
			cleanup()
			return AttachmentInput{}, nil, err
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
			return AttachmentInput{}, nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid video"}
		}
		key := baseKey + ".mp4"
		if _, err := h.storage.UploadFileEncrypted("uploads", key, generated.Video, "video/mp4"); err != nil {
			return AttachmentInput{}, nil, err
		}
		uploadedKeys = append(uploadedKeys, key)
		posterKey := key + ".poster.jpg"
		if _, err := h.storage.UploadFileEncrypted("uploads", posterKey, generated.Poster, "image/jpeg"); err != nil {
			cleanup()
			return AttachmentInput{}, nil, err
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
			return AttachmentInput{}, nil, err
		}
		uploadedKeys = append(uploadedKeys, key)
		attachment = AttachmentInput{
			URL: key, Type: "file", Name: name, Size: int64(len(mediaInput.Data)), Mime: mime,
		}
	}
	return attachment, uploadedKeys, nil
}

// BotSendMedia stores a bot-uploaded attachment (or reuses a file_id) and sends
// it as a message.
func (h *MessengerHandler) BotSendMedia(ctx context.Context, botUserID, botUsername, conversationID string, mediaInput BotMediaInput, caption string, replyTo *string, clientID string, replyMarkup json.RawMessage) (*MessageResponse, error) {
	if !isUUID(conversationID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id"}
	}
	if err := h.checkBotPrivateChat(ctx, botUserID, conversationID); err != nil {
		return nil, err
	}
	if strings.TrimSpace(clientID) == "" {
		clientID = uuid.NewString()
	}
	attachment, uploadedKeys, err := h.storeBotMedia(ctx, botUserID, mediaInput)
	if err != nil {
		return nil, err
	}
	cleanup := func() {
		for _, key := range uploadedKeys {
			_ = h.storage.DeleteFile("uploads", key)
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

// BotEditMessageMedia replaces the media of a bot message.
func (h *MessengerHandler) BotEditMessageMedia(ctx context.Context, botUserID, botUsername, conversationID, messageID string, mediaInput BotMediaInput, caption *string, replyMarkup json.RawMessage, markupSet bool) (*MessageResponse, error) {
	if !isUUID(conversationID) || !isUUID(messageID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id or message_id"}
	}
	if err := h.checkBotPrivateChat(ctx, botUserID, conversationID); err != nil {
		return nil, err
	}
	attachment, uploadedKeys, err := h.storeBotMedia(ctx, botUserID, mediaInput)
	if err != nil {
		return nil, err
	}
	cleanup := func() {
		for _, key := range uploadedKeys {
			_ = h.storage.DeleteFile("uploads", key)
		}
	}
	content := ""
	if caption != nil {
		content = *caption
	}
	msg, err := h.botEditMessage(ctx, botUserID, botUsername, conversationID, messageID, botEditPatch{
		Content:      &content,
		Markup:       replyMarkup,
		MarkupSet:    markupSet,
		Attachments:  []AttachmentInput{attachment},
		MediaChanged: true,
	})
	if err != nil {
		cleanup()
		return nil, err
	}
	return msg, nil
}

// BotSendMediaGroup stores all album media and sends them as one messenger
// album message (attachments ordered as provided). Captions are joined in
// order so none of the bot's text is lost; one failure cleans up every object
// uploaded for this call.
func (h *MessengerHandler) BotSendMediaGroup(ctx context.Context, botUserID, botUsername, conversationID string, items []BotMediaGroupItem, replyTo *string, clientID string, replyMarkup json.RawMessage) (*MessageResponse, error) {
	if !isUUID(conversationID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id"}
	}
	if err := h.checkBotPrivateChat(ctx, botUserID, conversationID); err != nil {
		return nil, err
	}
	if len(items) < 2 || len(items) > 10 {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "media must contain 2..10 items"}
	}
	if strings.TrimSpace(clientID) == "" {
		clientID = uuid.NewString()
	}
	attachments := make([]AttachmentInput, 0, len(items))
	uploadedKeys := make([]string, 0)
	cleanup := func() {
		if h.storage == nil {
			return
		}
		for _, key := range uploadedKeys {
			_ = h.storage.DeleteFile("uploads", key)
		}
	}
	captions := make([]string, 0, len(items))
	for _, item := range items {
		kind := strings.ToLower(strings.TrimSpace(item.Media.Kind))
		if kind != "photo" && kind != "video" && kind != "document" {
			cleanup()
			return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "media type must be photo, video or document"}
		}
		item.Media.Kind = kind
		att, keys, err := h.storeBotMedia(ctx, botUserID, item.Media)
		if err != nil {
			cleanup()
			return nil, err
		}
		uploadedKeys = append(uploadedKeys, keys...)
		attachments = append(attachments, att)
		if strings.TrimSpace(item.Caption) != "" {
			captions = append(captions, item.Caption)
		}
	}
	caption := strings.Join(captions, "\n\n")
	if len([]rune(bots.WireToPlain(caption))) > 4000 {
		cleanup()
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "caption exceeds 4000 characters"}
	}
	body := SendMessageRequest{
		Type:            "media",
		Content:         caption,
		ClientID:        clientID,
		ParentMessageID: replyTo,
		Attachments:     attachments,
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
