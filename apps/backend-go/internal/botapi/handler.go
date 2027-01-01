// Package botapi implements the HTTP surface of the Gomo6 Bot API v2.
// Methods live under /api/v1/bot/:method and authenticate with
// Authorization: Bearer gomo6_bot_<token>.
package botapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/bots"
	"github.com/gomo6/backend/internal/drops"
	"github.com/gomo6/backend/internal/messenger"
	"github.com/gomo6/backend/internal/richmsg"
	"github.com/gomo6/backend/internal/webapp"
)

// MessengerBridge is the subset of messenger domain actions the Bot API uses.
// Implemented by *messenger.MessengerHandler.
type MessengerBridge interface {
	BotSendMessage(ctx context.Context, botUserID, botUsername, conversationID, content string, replyTo *string, clientID string, replyMarkup json.RawMessage) (*messenger.MessageResponse, error)
	BotSendSticker(ctx context.Context, botUserID, botUsername, conversationID, stickerID string, replyTo *string, clientID string, replyMarkup json.RawMessage) (*messenger.MessageResponse, error)
	BotSendRichMessage(ctx context.Context, botUserID, botUsername, conversationID, content string, replyTo *string, clientID string, replyMarkup json.RawMessage) (*messenger.MessageResponse, error)
	BotSendMedia(ctx context.Context, botUserID, botUsername, conversationID string, media messenger.BotMediaInput, caption string, replyTo *string, clientID string, replyMarkup json.RawMessage) (*messenger.MessageResponse, error)
	BotSendMediaGroup(ctx context.Context, botUserID, botUsername, conversationID string, items []messenger.BotMediaGroupItem, replyTo *string, clientID string, replyMarkup json.RawMessage) (*messenger.MessageResponse, error)
	BotEditMessage(ctx context.Context, botUserID, botUsername, conversationID, messageID, content string, replyMarkup json.RawMessage, markupSet bool) (*messenger.MessageResponse, error)
	BotEditMessageReplyMarkup(ctx context.Context, botUserID, botUsername, conversationID, messageID string, replyMarkup json.RawMessage) (*messenger.MessageResponse, error)
	BotEditMessageCaption(ctx context.Context, botUserID, botUsername, conversationID, messageID, caption string, replyMarkup json.RawMessage, markupSet bool) (*messenger.MessageResponse, error)
	BotEditMessageMedia(ctx context.Context, botUserID, botUsername, conversationID, messageID string, media messenger.BotMediaInput, caption *string, replyMarkup json.RawMessage, markupSet bool) (*messenger.MessageResponse, error)
	BotCopyMessage(ctx context.Context, botUserID, botUsername, targetConversationID, sourceConversationID, messageID string, asForward bool, replyMarkup json.RawMessage) (*messenger.MessageResponse, error)
	BotDeleteMessages(ctx context.Context, botUserID, botUsername, conversationID string, messageIDs []string) error
	BotResolveFileID(ctx context.Context, botUserID, fileID string) (*messenger.BotExistingAttachment, error)
	BotDownloadFile(ctx context.Context, botUserID, fileID string) ([]byte, *messenger.BotExistingAttachment, error)
	BotDeleteMessage(ctx context.Context, botUserID, botUsername, conversationID, messageID string) error
	BotSendChatAction(ctx context.Context, botUserID, botUsername, conversationID, action string) error
	BotGetChat(ctx context.Context, botUserID, conversationID string) (*messenger.BotChatInfo, error)
	BotGetMessage(ctx context.Context, botUserID, botUsername, conversationID, messageID string) (*messenger.MessageResponse, error)
	BotEditRichMessage(ctx context.Context, botUserID, botUsername, conversationID, messageID, content string, replyMarkup json.RawMessage, markupSet bool) (*messenger.MessageResponse, error)
	BotUploadRichMedia(ctx context.Context, botUserID string, media messenger.BotMediaInput) (string, error)
	BotSendDraft(ctx context.Context, botUserID, botUsername, conversationID string, draft messenger.BotDraftInput) error
}

type Handler struct {
	bots      *bots.Service
	messenger MessengerBridge
	drops     *drops.BotDropsService
}

func NewHandler(botsService *bots.Service, bridge MessengerBridge) *Handler {
	return &Handler{bots: botsService, messenger: bridge}
}

// SetDropsService wires the bot wallet/payments service.
func (h *Handler) SetDropsService(s *drops.BotDropsService) { h.drops = s }

func writeDropsError(c *gin.Context, err error) {
	var de *drops.BotDropsError
	if errors.As(err, &de) {
		writeError(c, de.Status, de.Message)
		return
	}
	log.Printf("[botapi] drops internal error: %v", err)
	writeError(c, http.StatusInternalServerError, "Internal server error")
}

// validateDropsPaymentMarkup rejects inline buttons that reference a payment
// from another bot/chat before the message is stored.
func (h *Handler) validateDropsPaymentMarkup(ctx context.Context, bc botCtx, chatID string, markup json.RawMessage) error {
	if len(markup) == 0 || string(markup) == "null" || h.drops == nil {
		return nil
	}
	var kb struct {
		InlineKeyboard [][]struct {
			DropsPaymentID string `json:"drops_payment_id"`
		} `json:"inline_keyboard"`
	}
	if err := json.Unmarshal(markup, &kb); err != nil {
		return nil
	}
	for _, row := range kb.InlineKeyboard {
		for _, btn := range row {
			if btn.DropsPaymentID != "" {
				if err := h.drops.PaymentBelongsToChat(ctx, bc.ID, chatID, btn.DropsPaymentID); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// validateRichPaymentButtons validates drops_payment_id buttons embedded in a
// compiled rich-message document.
func (h *Handler) validateRichPaymentButtons(ctx context.Context, bc botCtx, chatID, content string) error {
	if h.drops == nil || content == "" {
		return nil
	}
	var doc struct {
		Blocks []struct {
			Type    string `json:"type"`
			Buttons []struct {
				DropsPaymentID string `json:"drops_payment_id"`
			} `json:"buttons"`
		} `json:"blocks"`
	}
	if err := json.Unmarshal([]byte(content), &doc); err != nil {
		return nil
	}
	for _, b := range doc.Blocks {
		for _, btn := range b.Buttons {
			if btn.DropsPaymentID != "" {
				if err := h.drops.PaymentBelongsToChat(ctx, bc.ID, chatID, btn.DropsPaymentID); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

type botCtx struct {
	ID             string
	UserID         string
	Username       string
	DisplayName    string
	Description    string
	WebhookURL     string
	AllowedUpdates []string
}

func getBotCtx(c *gin.Context) botCtx {
	var allowed []string
	if raw := c.GetString("bot_allowed_updates"); raw != "" {
		_ = json.Unmarshal([]byte(raw), &allowed)
	}
	return botCtx{
		ID:             c.GetString("bot_id"),
		UserID:         c.GetString("bot_user_id"),
		Username:       c.GetString("bot_username"),
		DisplayName:    c.GetString("bot_display_name"),
		Description:    c.GetString("bot_description"),
		WebhookURL:     c.GetString("bot_webhook_url"),
		AllowedUpdates: allowed,
	}
}

func writeOK(c *gin.Context, result any) {
	c.JSON(http.StatusOK, gin.H{"ok": true, "result": result})
}

func writeError(c *gin.Context, status int, description string) {
	if status <= 0 {
		status = http.StatusBadRequest
	}
	c.JSON(status, gin.H{
		"ok":          false,
		"error_code":  status,
		"description": description,
	})
}

func writeBridgeError(c *gin.Context, err error) {
	var apiErr *messenger.BotAPIError
	if errors.As(err, &apiErr) {
		writeError(c, apiErr.Status, apiErr.Description)
		return
	}
	log.Printf("[botapi] internal error: %v", err)
	writeError(c, http.StatusInternalServerError, "Internal server error")
}

// writeInputError reports validation/URL/upload errors as 400 while preserving
// an explicit BotAPIError status (e.g. 404) when the bridge supplied one.
func writeInputError(c *gin.Context, err error) {
	var apiErr *messenger.BotAPIError
	if errors.As(err, &apiErr) {
		writeError(c, apiErr.Status, apiErr.Description)
		return
	}
	writeError(c, http.StatusBadRequest, err.Error())
}

// claimWebAppURLs registers canonical web_app URLs against the bot so another
// owner's bot cannot point its buttons/menu at an already-claimed Mini App URL.
func (h *Handler) claimWebAppURLs(ctx context.Context, botID string, raws ...json.RawMessage) error {
	if h.bots == nil || botID == "" || len(raws) == 0 {
		return nil
	}
	seen := map[string]bool{}
	var urls []string
	for _, raw := range raws {
		for _, u := range webapp.ExtractWebAppURLs(raw) {
			if !seen[u] {
				seen[u] = true
				urls = append(urls, u)
			}
		}
	}
	if len(urls) == 0 {
		return nil
	}
	return h.bots.ClaimWebAppURLs(ctx, botID, urls)
}

func (h *Handler) validateReplyMarkup(ctx context.Context, bc botCtx, raw json.RawMessage) (json.RawMessage, error) {
	markup, err := bots.ValidateReplyMarkup(raw)
	if err != nil {
		return nil, err
	}
	if err := h.claimWebAppURLs(ctx, bc.ID, markup); err != nil {
		return nil, err
	}
	return markup, nil
}

// parseParams merges JSON body, query string and form fields.
func parseParams(c *gin.Context) map[string]any {
	out := map[string]any{}
	isMultipart := strings.HasPrefix(strings.ToLower(c.GetHeader("Content-Type")), "multipart/form-data")
	if !isMultipart && c.Request.Body != nil {
		body, err := io.ReadAll(io.LimitReader(c.Request.Body, 1<<20))
		if err == nil && len(strings.TrimSpace(string(body))) > 0 {
			var m map[string]any
			if json.Unmarshal(body, &m) == nil {
				for k, v := range m {
					out[k] = v
				}
			}
		}
	}
	if isMultipart && c.Request.MultipartForm != nil {
		for k, values := range c.Request.MultipartForm.Value {
			if len(values) > 0 {
				out[k] = values[0]
			}
		}
	}
	for k, values := range c.Request.URL.Query() {
		if len(values) > 0 {
			out[k] = values[len(values)-1]
		}
	}
	if c.Request.Method == http.MethodPost || c.Request.Method == http.MethodPut {
		if err := c.Request.ParseForm(); err == nil {
			for k, values := range c.Request.PostForm {
				if len(values) > 0 {
					if _, exists := out[k]; !exists {
						out[k] = values[len(values)-1]
					}
				}
			}
		}
	}
	return out
}

func strParam(p map[string]any, key string) string {
	v, ok := p[key]
	if !ok || v == nil {
		return ""
	}
	switch t := v.(type) {
	case string:
		return strings.TrimSpace(t)
	case float64:
		return strconv.FormatFloat(t, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(t)
	default:
		return ""
	}
}

func intParam(p map[string]any, key string) (int64, bool, error) {
	raw := strParam(p, key)
	if raw == "" {
		return 0, false, nil
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return 0, true, errors.New("invalid " + key)
	}
	return n, true, nil
}

func boolParam(p map[string]any, key string) bool {
	v, ok := p[key]
	if !ok || v == nil {
		return false
	}
	switch t := v.(type) {
	case bool:
		return t
	case string:
		return t == "true" || t == "1"
	case float64:
		return t != 0
	default:
		return false
	}
}

func stringSliceParam(p map[string]any, key string) []string {
	v, ok := p[key]
	if !ok || v == nil {
		return nil
	}
	switch t := v.(type) {
	case []string:
		return t
	case []any:
		out := make([]string, 0, len(t))
		for _, item := range t {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	case string:
		if strings.TrimSpace(t) == "" {
			return nil
		}
		parts := strings.Split(t, ",")
		out := make([]string, 0, len(parts))
		for _, part := range parts {
			if s := strings.TrimSpace(part); s != "" {
				out = append(out, s)
			}
		}
		return out
	default:
		return nil
	}
}

func rawJSONParam(p map[string]any, key string) json.RawMessage {
	v, ok := p[key]
	if !ok || v == nil {
		return nil
	}
	// Multipart form fields arrive as strings containing JSON (the SDK
	// JSON.stringify()s objects into form fields). Parse those directly so
	// reply_markup/entities/media work over multipart, not only JSON bodies.
	if s, ok := v.(string); ok {
		trimmed := strings.TrimSpace(s)
		if trimmed != "" && json.Valid([]byte(trimmed)) {
			return json.RawMessage(trimmed)
		}
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	return raw
}

func commandsParam(p map[string]any) []bots.BotCommand {
	raw, ok := p["commands"]
	if !ok || raw == nil {
		return nil
	}
	arr, ok := raw.([]any)
	if !ok {
		return nil
	}
	out := make([]bots.BotCommand, 0, len(arr))
	for _, item := range arr {
		obj, ok := item.(map[string]any)
		if !ok {
			continue
		}
		cmd, _ := obj["command"].(string)
		desc, _ := obj["description"].(string)
		takesArgs := boolParam(obj, "takes_args")
		out = append(out, bots.BotCommand{Command: cmd, Description: desc, TakesArgs: takesArgs})
	}
	return out
}

func readMultipartFile(c *gin.Context, field string) (messenger.BotMediaInput, error) {
	file, header, err := c.Request.FormFile(field)
	if err != nil {
		return messenger.BotMediaInput{}, errors.New(field + " file is required")
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, 50*1024*1024+1))
	if err != nil || len(data) == 0 || len(data) > 50*1024*1024 {
		return messenger.BotMediaInput{}, errors.New("media file is empty or too large (max 50 MB)")
	}
	ct := header.Header.Get("Content-Type")
	if ct == "" {
		ct = http.DetectContentType(data)
	}
	return messenger.BotMediaInput{Filename: header.Filename, Mime: ct, Data: data}, nil
}

func readMediaSource(c *gin.Context, rawMedia string, bridge MessengerBridge, botUserID string) (messenger.BotMediaInput, error) {
	rawMedia = strings.TrimSpace(rawMedia)
	if rawMedia == "" {
		return messenger.BotMediaInput{}, errors.New("media is required")
	}
	lower := strings.ToLower(rawMedia)
	if strings.HasPrefix(lower, "attach://") {
		field := strings.TrimPrefix(rawMedia, "attach://")
		if field == "" {
			field = "file"
		}
		if !strings.HasPrefix(strings.ToLower(c.GetHeader("Content-Type")), "multipart/form-data") {
			return messenger.BotMediaInput{}, errors.New("attach:// requires multipart/form-data")
		}
		return readMultipartFile(c, field)
	}
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		data, filename, ct, err := bots.FetchMediaURL(c.Request.Context(), rawMedia)
		if err != nil {
			return messenger.BotMediaInput{}, err
		}
		return messenger.BotMediaInput{Filename: filename, Mime: ct, Data: data}, nil
	}
	// Anything else is a file_id resolved from an attachment the bot can see.
	existing, err := bridge.BotResolveFileID(c.Request.Context(), botUserID, rawMedia)
	if err != nil {
		return messenger.BotMediaInput{}, err
	}
	return messenger.BotMediaInput{Filename: existing.Name, Mime: existing.Mime, Existing: existing}, nil
}

func readMediaUpload(c *gin.Context, params map[string]any, field string, bridge MessengerBridge, botUserID string) (messenger.BotMediaInput, error) {
	isMultipart := strings.HasPrefix(strings.ToLower(c.GetHeader("Content-Type")), "multipart/form-data")
	if isMultipart {
		return readMultipartFile(c, field)
	}
	raw := strParam(params, field)
	if raw == "" {
		return messenger.BotMediaInput{}, errors.New(field + " is required")
	}
	return readMediaSource(c, raw, bridge, botUserID)
}

func handleMediaMethod(c *gin.Context, h *Handler, bc botCtx, params map[string]any, kind, field string) {
	chatID := strParam(params, "chat_id")
	if chatID == "" {
		writeError(c, http.StatusBadRequest, "chat_id is required")
		return
	}
	mediaInput, err := readMediaUpload(c, params, field, h.messenger, bc.UserID)
	if err != nil {
		writeInputError(c, err)
		return
	}
	mediaInput.Kind = kind
	caption := ""
	rawCaption := strParam(params, "caption")
	captionEntities := rawJSONParam(params, "caption_entities")
	if rawCaption != "" || len(captionEntities) > 0 {
		if rawCaption == "" {
			writeError(c, http.StatusBadRequest, "caption is required")
			return
		}
		formatted, ferr := bots.FormatOutgoingWithEntities(rawCaption, captionEntities, strParam(params, "parse_mode"))
		if ferr != nil {
			writeError(c, http.StatusBadRequest, ferr.Error())
			return
		}
		caption = formatted
	}
	var replyTo *string
	if reply := strParam(params, "reply_to_message_id"); reply != "" {
		replyTo = &reply
	}
	replyMarkup, err := h.validateReplyMarkup(c.Request.Context(), bc, rawJSONParam(params, "reply_markup"))
	if err != nil {
		writeError(c, http.StatusBadRequest, err.Error())
		return
	}
	if err := h.validateDropsPaymentMarkup(c.Request.Context(), bc, chatID, replyMarkup); err != nil {
		writeDropsError(c, err)
		return
	}
	msg, err := h.messenger.BotSendMedia(c.Request.Context(), bc.UserID, bc.Username, chatID, mediaInput, caption, replyTo, strParam(params, "client_id"), replyMarkup)
	if err != nil {
		writeBridgeError(c, err)
		return
	}
	writeOK(c, messageResult(msg, bc))
}

func readEditMedia(c *gin.Context, params map[string]any, bridge MessengerBridge, botUserID string) (messenger.BotMediaInput, *string, error) {
	var obj map[string]any
	switch v := params["media"].(type) {
	case string:
		if err := json.Unmarshal([]byte(v), &obj); err != nil {
			return messenger.BotMediaInput{}, nil, errors.New("invalid media")
		}
	case map[string]any:
		obj = v
	default:
		return messenger.BotMediaInput{}, nil, errors.New("media is required")
	}
	kind := strings.ToLower(strParam(obj, "type"))
	if kind != "photo" && kind != "video" && kind != "document" {
		return messenger.BotMediaInput{}, nil, errors.New("media type must be photo, video or document")
	}
	rawMedia := strParam(obj, "media")
	if rawMedia == "" {
		return messenger.BotMediaInput{}, nil, errors.New("media.media is required")
	}
	mediaInput, err := readMediaSource(c, rawMedia, bridge, botUserID)
	if err != nil {
		return messenger.BotMediaInput{}, nil, err
	}
	mediaInput.Kind = kind
	captionText := ""
	if raw, ok := obj["caption"]; ok && raw != nil {
		captionText = strParam(obj, "caption")
	}
	captionEntities := rawJSONParam(obj, "caption_entities")
	formatted := ""
	if captionText != "" || len(captionEntities) > 0 {
		if captionText == "" {
			return messenger.BotMediaInput{}, nil, errors.New("caption is required")
		}
		formatted, err = bots.FormatOutgoingWithEntities(captionText, captionEntities, strParam(obj, "parse_mode"))
		if err != nil {
			return messenger.BotMediaInput{}, nil, err
		}
	}
	return mediaInput, &formatted, nil
}

func readMediaGroup(c *gin.Context, h *Handler, bc botCtx, params map[string]any) ([]messenger.BotMediaGroupItem, error) {
	raw, ok := params["media"]
	if !ok || raw == nil {
		return nil, errors.New("media is required")
	}
	var rawItems []any
	switch v := raw.(type) {
	case string:
		if err := json.Unmarshal([]byte(v), &rawItems); err != nil {
			return nil, errors.New("invalid media")
		}
	case []any:
		rawItems = v
	case []map[string]any:
		rawItems = make([]any, 0, len(v))
		for _, item := range v {
			rawItems = append(rawItems, item)
		}
	default:
		return nil, errors.New("invalid media")
	}
	if len(rawItems) < 2 || len(rawItems) > 10 {
		return nil, errors.New("media must contain 2..10 items")
	}
	items := make([]messenger.BotMediaGroupItem, 0, len(rawItems))
	for i, item := range rawItems {
		obj, ok := item.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("media[%d] must be an object", i)
		}
		kind := strings.ToLower(strParam(obj, "type"))
		if kind != "photo" && kind != "video" && kind != "document" {
			return nil, fmt.Errorf("media[%d].type must be photo, video or document", i)
		}
		rawMedia := strParam(obj, "media")
		if rawMedia == "" {
			return nil, fmt.Errorf("media[%d].media is required", i)
		}
		mediaInput, err := readMediaSource(c, rawMedia, h.messenger, bc.UserID)
		if err != nil {
			return nil, err
		}
		mediaInput.Kind = kind
		caption := ""
		rawCaption := strParam(obj, "caption")
		captionEntities := rawJSONParam(obj, "caption_entities")
		if rawCaption != "" || len(captionEntities) > 0 {
			if rawCaption == "" {
				return nil, fmt.Errorf("media[%d].caption is required", i)
			}
			formatted, ferr := bots.FormatOutgoingWithEntities(rawCaption, captionEntities, strParam(obj, "parse_mode"))
			if ferr != nil {
				return nil, fmt.Errorf("media[%d]: %w", i, ferr)
			}
			caption = formatted
		}
		items = append(items, messenger.BotMediaGroupItem{Media: mediaInput, Caption: caption})
	}
	return items, nil
}

func (h *Handler) inlineMarkupParam(ctx context.Context, bc botCtx, params map[string]any, key string) (json.RawMessage, bool, error) {
	raw := rawJSONParam(params, key)
	if len(raw) == 0 {
		return nil, false, nil
	}
	markup, err := bots.ValidateInlineReplyMarkup(raw)
	if err != nil {
		return nil, false, err
	}
	if err := h.claimWebAppURLs(ctx, bc.ID, markup); err != nil {
		return nil, false, err
	}
	return markup, true, nil
}

func readAvatarBytes(c *gin.Context, params map[string]any, field string, bridge MessengerBridge, botUserID string) ([]byte, string, error) {
	isMultipart := strings.HasPrefix(strings.ToLower(c.GetHeader("Content-Type")), "multipart/form-data")
	if isMultipart {
		file, header, err := c.Request.FormFile(field)
		if err != nil {
			return nil, "", errors.New(field + " file is required")
		}
		defer file.Close()
		data, err := io.ReadAll(io.LimitReader(file, 5*1024*1024+1))
		if err != nil || len(data) == 0 || len(data) > 5*1024*1024 {
			return nil, "", errors.New("avatar file is empty or too large (max 5MB)")
		}
		return data, header.Filename, nil
	}
	raw := strParam(params, field)
	if raw == "" {
		return nil, "", errors.New(field + " is required")
	}
	lower := strings.ToLower(raw)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		data, filename, _, err := bots.FetchMediaURL(c.Request.Context(), raw)
		if err != nil {
			return nil, "", err
		}
		return data, filename, nil
	}
	data, att, err := bridge.BotDownloadFile(c.Request.Context(), botUserID, raw)
	if err != nil {
		return nil, "", err
	}
	return data, att.Name, nil
}

// richMediaRef is one entry of InputRichMessage.media. Blocks and markdown /
// HTML reference it via g6://photo?id=<id>, g6://video?id=<id> or
// g6://document?id=<id> (legacy gomo6:// and tg:// refs are accepted as aliases).
// media can be an http(s) URL, a file_id or an
// attach://fileN multipart field.
type richMediaRef struct {
	ID    string `json:"id"`
	Type  string `json:"type"`
	Media string `json:"media"`
	Name  string `json:"name"`
	Mime  string `json:"mime"`
}

var richMediaRefRe = regexp.MustCompile(`(?:g6|gomo6|tg)://(?:photo|video|document|media)\?id=([A-Za-z0-9_-]+)`)

// compileRichInput resolves rich_message.media references (uploading attach://
// and file_id media into public storage) and compiles the result into the
// canonical rich-message JSON.
func (h *Handler) compileRichInput(c *gin.Context, bc botCtx, raw json.RawMessage) (string, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return "", errors.New("rich_message is required")
	}
	hasMediaRef := strings.Contains(trimmed, "g6://") || strings.Contains(trimmed, "gomo6://") || strings.Contains(trimmed, "tg://")
	if canonical, err := richmsg.CompileInput(raw); err == nil && !hasMediaRef && !strings.Contains(trimmed, "\"media\"") {
		if claimErr := h.claimWebAppURLs(c.Request.Context(), bc.ID, json.RawMessage(canonical)); claimErr != nil {
			return "", claimErr
		}
		return canonical, nil
	}
	var generic map[string]any
	if err := json.Unmarshal(raw, &generic); err != nil {
		return "", errors.New("invalid rich_message")
	}
	urls := map[string]string{}
	if mediaRaw, hasMedia := generic["media"]; hasMedia && mediaRaw != nil {
		encoded, mErr := json.Marshal(mediaRaw)
		if mErr != nil {
			return "", errors.New("invalid rich_message.media")
		}
		var media []richMediaRef
		if err := json.Unmarshal(encoded, &media); err != nil {
			return "", errors.New("invalid rich_message.media")
		}
		if len(media) > 24 {
			return "", errors.New("rich_message.media exceeds 24 items")
		}
		for i, item := range media {
			id := strings.TrimSpace(item.ID)
			if id == "" {
				id = fmt.Sprintf("m%d", i)
			}
			if _, dup := urls[id]; dup {
				return "", fmt.Errorf("duplicate rich media id %q", id)
			}
			kind := strings.ToLower(strings.TrimSpace(item.Type))
			if kind == "" {
				kind = "photo"
			}
			if kind != "photo" && kind != "video" && kind != "document" {
				return "", fmt.Errorf("rich media %q: type must be photo, video or document", id)
			}
			src := strings.TrimSpace(item.Media)
			if src == "" {
				return "", fmt.Errorf("rich media %q: media is required", id)
			}
			lower := strings.ToLower(src)
			if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
				urls[id] = src
				continue
			}
			var mediaInput messenger.BotMediaInput
			if strings.HasPrefix(lower, "attach://") {
				field := strings.TrimPrefix(src, "attach://")
				if field == "" {
					return "", fmt.Errorf("rich media %q: attach field is empty", id)
				}
				file, ferr := readMultipartFile(c, field)
				if ferr != nil {
					return "", ferr
				}
				mediaInput = file
			} else {
				data, att, derr := h.messenger.BotDownloadFile(c.Request.Context(), bc.UserID, src)
				if derr != nil {
					return "", derr
				}
				mediaInput = messenger.BotMediaInput{Filename: att.Name, Mime: att.Mime, Data: data}
			}
			mediaInput.Kind = kind
			if strings.TrimSpace(mediaInput.Filename) == "" && strings.TrimSpace(item.Name) != "" {
				mediaInput.Filename = item.Name
			}
			if strings.TrimSpace(item.Mime) != "" {
				mediaInput.Mime = item.Mime
			}
			url, uerr := h.messenger.BotUploadRichMedia(c.Request.Context(), bc.UserID, mediaInput)
			if uerr != nil {
				return "", uerr
			}
			urls[id] = url
		}
	}
	delete(generic, "media")
	if len(urls) > 0 || hasMediaRef {
		var walk func(v any) (any, error)
		walk = func(v any) (any, error) {
			switch t := v.(type) {
			case string:
				var firstErr error
				out := richMediaRefRe.ReplaceAllStringFunc(t, func(ref string) string {
					m := richMediaRefRe.FindStringSubmatch(ref)
					u, ok := urls[m[1]]
					if !ok {
						if firstErr == nil {
							firstErr = fmt.Errorf("unknown rich media id %q", m[1])
						}
						return ref
					}
					return u
				})
				return out, firstErr
			case []any:
				for i := range t {
					nv, err := walk(t[i])
					if err != nil {
						return nil, err
					}
					t[i] = nv
				}
				return t, nil
			case map[string]any:
				for k := range t {
					nv, err := walk(t[k])
					if err != nil {
						return nil, err
					}
					t[k] = nv
				}
				return t, nil
			default:
				return v, nil
			}
		}
		resolved, err := walk(generic)
		if err != nil {
			return "", err
		}
		generic = resolved.(map[string]any)
	}
	rewritten, err := json.Marshal(generic)
	if err != nil {
		return "", errors.New("invalid rich_message")
	}
	canonical, err := richmsg.CompileInput(rewritten)
	if err != nil {
		return "", err
	}
	if claimErr := h.claimWebAppURLs(c.Request.Context(), bc.ID, json.RawMessage(canonical)); claimErr != nil {
		return "", claimErr
	}
	return canonical, nil
}

// Handle dispatches one Bot API method.
func (h *Handler) Handle(c *gin.Context) {
	c.Header("X-Gomo6-Bot-Api-Version", bots.APIVersion)
	method := c.Param("method")
	if strings.HasPrefix(strings.ToLower(c.GetHeader("Content-Type")), "multipart/form-data") {
		if err := c.Request.ParseMultipartForm(64 << 20); err != nil {
			writeError(c, http.StatusBadRequest, "invalid multipart form")
			return
		}
	}
	params := parseParams(c)
	bc := getBotCtx(c)
	ctx := c.Request.Context()
	if h.bots != nil {
		h.bots.TouchOnline(bc.UserID, bc.Username)
	}

	switch method {
	case "getMe":
		firstName := bc.DisplayName
		if firstName == "" {
			firstName = bc.Username
		}
		writeOK(c, gin.H{
			"id":                          bc.UserID,
			"is_bot":                      true,
			"username":                    bc.Username,
			"first_name":                  firstName,
			"description":                 bc.Description,
			"api_version":                 bots.APIVersion,
			"can_join_groups":             false,
			"can_read_all_group_messages": false,
			"supports_inline_queries":     true,
		})

	case "getDropsBalance":
		if h.drops == nil {
			writeError(c, http.StatusServiceUnavailable, "Drops unavailable")
			return
		}
		balance, err := h.drops.BotBalance(ctx, bc.UserID)
		if err != nil {
			writeDropsError(c, err)
			return
		}
		writeOK(c, gin.H{"drops": balance, "currency": "drops"})

	case "createDropsPayment":
		if h.drops == nil {
			writeError(c, http.StatusServiceUnavailable, "Drops unavailable")
			return
		}
		chatID := strParam(params, "chat_id")
		if chatID == "" {
			writeError(c, http.StatusBadRequest, "chat_id is required")
			return
		}
		amount, present, err := intParam(params, "amount")
		if err != nil || !present {
			writeError(c, http.StatusBadRequest, "amount is required and must be an integer")
			return
		}
		expiresIn := 0
		if n, present, err := intParam(params, "expires_in"); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		} else if present {
			expiresIn = int(n)
		}
		payload := rawJSONParam(params, "payload")
		if len(payload) == 0 {
			payload = json.RawMessage(`{}`)
		}
		payment, err := h.drops.CreatePayment(ctx, bc.ID, bc.UserID, bc.Username, chatID, int(amount), strParam(params, "description"), payload, strParam(params, "idempotency_key"), expiresIn)
		if err != nil {
			writeDropsError(c, err)
			return
		}
		writeOK(c, payment)

	case "getDropsPayment":
		if h.drops == nil {
			writeError(c, http.StatusServiceUnavailable, "Drops unavailable")
			return
		}
		paymentID := strParam(params, "payment_id")
		if paymentID == "" {
			writeError(c, http.StatusBadRequest, "payment_id is required")
			return
		}
		payment, err := h.drops.GetPaymentForBot(ctx, bc.ID, paymentID)
		if err != nil {
			writeDropsError(c, err)
			return
		}
		writeOK(c, payment)

	case "cancelDropsPayment":
		if h.drops == nil {
			writeError(c, http.StatusServiceUnavailable, "Drops unavailable")
			return
		}
		paymentID := strParam(params, "payment_id")
		if paymentID == "" {
			writeError(c, http.StatusBadRequest, "payment_id is required")
			return
		}
		payment, err := h.drops.CancelPayment(ctx, bc.ID, paymentID)
		if err != nil {
			writeDropsError(c, err)
			return
		}
		writeOK(c, payment)

	case "transferDrops":
		if h.drops == nil {
			writeError(c, http.StatusServiceUnavailable, "Drops unavailable")
			return
		}
		chatID := strParam(params, "chat_id")
		if chatID == "" {
			writeError(c, http.StatusBadRequest, "chat_id is required")
			return
		}
		amount, present, err := intParam(params, "amount")
		if err != nil || !present {
			writeError(c, http.StatusBadRequest, "amount is required and must be an integer")
			return
		}
		payout, err := h.drops.Payout(ctx, bc.ID, bc.UserID, bc.Username, chatID, int(amount), strParam(params, "description"), strParam(params, "idempotency_key"))
		if err != nil {
			writeDropsError(c, err)
			return
		}
		writeOK(c, payout)

	case "getUpdates":
		if bc.WebhookURL != "" {
			writeError(c, http.StatusConflict, "webhook is active; deleteWebhook before using getUpdates")
			return
		}
		offset, _, err := intParam(params, "offset")
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		limit := 100
		if n, present, err := intParam(params, "limit"); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		} else if present {
			if n < 1 || n > 100 {
				writeError(c, http.StatusBadRequest, "limit must be between 1 and 100")
				return
			}
			limit = int(n)
		}
		timeout := int64(0)
		if n, present, err := intParam(params, "timeout"); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		} else if present {
			if n < 0 {
				writeError(c, http.StatusBadRequest, "timeout must be >= 0")
				return
			}
			if n > 50 {
				n = 50
			}
			timeout = n
		}
		var allowedUpdates []string
		if _, hasAllowed := params["allowed_updates"]; hasAllowed {
			normalized, aerr := bots.ValidateAllowedUpdates(stringSliceParam(params, "allowed_updates"))
			if aerr != nil {
				writeError(c, http.StatusBadRequest, aerr.Error())
				return
			}
			allowedUpdates = normalized
		}
		updates, err := h.bots.GetUpdatesWithAllowed(ctx, bc.ID, offset, limit, time.Duration(timeout)*time.Second, allowedUpdates)
		if h.bots != nil {
			h.bots.TouchOnline(bc.UserID, bc.Username)
		}
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, updates)

	case "setWebhook":
		url := strParam(params, "url")
		secret := strParam(params, "secret_token")
		allowed := stringSliceParam(params, "allowed_updates")
		drop := boolParam(params, "drop_pending_updates")
		savedSecret, err := h.bots.SetWebhook(ctx, bc.ID, url, secret, allowed, drop)
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		writeOK(c, gin.H{"url": url, "secret_token": savedSecret})

	case "deleteWebhook":
		drop := boolParam(params, "drop_pending_updates")
		if err := h.bots.DeleteWebhook(ctx, bc.ID, drop); err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, true)

	case "getWebhookInfo":
		info, err := h.bots.GetWebhookInfo(ctx, bc.ID)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, info)

	case "sendPhoto":
		handleMediaMethod(c, h, bc, params, "photo", "photo")

	case "sendDocument":
		handleMediaMethod(c, h, bc, params, "document", "document")

	case "sendVideo":
		handleMediaMethod(c, h, bc, params, "video", "video")

	case "sendSticker":
		chatID := strParam(params, "chat_id")
		if chatID == "" {
			writeError(c, http.StatusBadRequest, "chat_id is required")
			return
		}
		sticker := strParam(params, "sticker")
		if sticker == "" {
			writeError(c, http.StatusBadRequest, "sticker is required")
			return
		}
		var replyTo *string
		if reply := strParam(params, "reply_to_message_id"); reply != "" {
			replyTo = &reply
		}
		replyMarkup, err := h.validateReplyMarkup(c.Request.Context(), bc, rawJSONParam(params, "reply_markup"))
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		if err := h.validateDropsPaymentMarkup(ctx, bc, chatID, replyMarkup); err != nil {
			writeDropsError(c, err)
			return
		}
		msg, err := h.messenger.BotSendSticker(ctx, bc.UserID, bc.Username, chatID, sticker, replyTo, strParam(params, "client_id"), replyMarkup)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, messageResult(msg, bc))

	case "sendMediaGroup":
		chatID := strParam(params, "chat_id")
		if chatID == "" {
			writeError(c, http.StatusBadRequest, "chat_id is required")
			return
		}
		items, err := readMediaGroup(c, h, bc, params)
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		var replyTo *string
		if reply := strParam(params, "reply_to_message_id"); reply != "" {
			replyTo = &reply
		}
		replyMarkup, err := h.validateReplyMarkup(c.Request.Context(), bc, rawJSONParam(params, "reply_markup"))
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		if err := h.validateDropsPaymentMarkup(ctx, bc, chatID, replyMarkup); err != nil {
			writeDropsError(c, err)
			return
		}
		msg, err := h.messenger.BotSendMediaGroup(ctx, bc.UserID, bc.Username, chatID, items, replyTo, strParam(params, "client_id"), replyMarkup)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, messageResult(msg, bc))

	case "sendMessageDraft", "sendRichMessageDraft":
		chatID := strParam(params, "chat_id")
		if chatID == "" {
			writeError(c, http.StatusBadRequest, "chat_id is required")
			return
		}
		draftID := strParam(params, "draft_id")
		if draftID == "" {
			writeError(c, http.StatusBadRequest, "draft_id is required")
			return
		}
		canStop := boolParam(params, "can_stop")
		var draftReplyTo *string
		if reply := strParam(params, "reply_to_message_id"); reply != "" {
			draftReplyTo = &reply
		}
		var draft messenger.BotDraftInput
		if method == "sendMessageDraft" {
			rawText := strParam(params, "text")
			content := ""
			if rawText != "" {
				formatted, ferr := bots.FormatOutgoingWithEntities(rawText, rawJSONParam(params, "entities"), strParam(params, "parse_mode"))
				if ferr != nil {
					writeError(c, http.StatusBadRequest, ferr.Error())
					return
				}
				content = formatted
			}
			draft = messenger.BotDraftInput{DraftID: draftID, Type: "text", Content: content, CanStop: canStop, ReplyTo: draftReplyTo}
		} else {
			rawRich := params["rich_message"]
			var richRaw json.RawMessage
			switch v := rawRich.(type) {
			case string:
				richRaw = json.RawMessage(strings.TrimSpace(v))
			case map[string]any:
				richRaw = rawJSONParam(params, "rich_message")
			default:
				writeError(c, http.StatusBadRequest, "rich_message is required")
				return
			}
			canonical, cerr := h.compileRichInput(c, bc, richRaw)
			if cerr != nil {
				writeError(c, http.StatusBadRequest, cerr.Error())
				return
			}
			if err := h.validateRichPaymentButtons(ctx, bc, chatID, canonical); err != nil {
				writeDropsError(c, err)
				return
			}
			draft = messenger.BotDraftInput{DraftID: draftID, Type: "rich", Content: canonical, CanStop: canStop, ReplyTo: draftReplyTo}
		}
		if err := h.messenger.BotSendDraft(ctx, bc.UserID, bc.Username, chatID, draft); err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, gin.H{"draft_id": draftID})

	case "sendRichMessage":
		chatID := strParam(params, "chat_id")
		if chatID == "" {
			writeError(c, http.StatusBadRequest, "chat_id is required")
			return
		}
		rawRich := params["rich_message"]
		var richRaw json.RawMessage
		switch v := rawRich.(type) {
		case string:
			richRaw = json.RawMessage(strings.TrimSpace(v))
		case map[string]any:
			richRaw = rawJSONParam(params, "rich_message")
		default:
			writeError(c, http.StatusBadRequest, "rich_message is required")
			return
		}
		canonical, err := h.compileRichInput(c, bc, richRaw)
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		if err := h.validateRichPaymentButtons(ctx, bc, chatID, canonical); err != nil {
			writeDropsError(c, err)
			return
		}
		var replyTo *string
		if reply := strParam(params, "reply_to_message_id"); reply != "" {
			replyTo = &reply
		}
		replyMarkup, err := h.validateReplyMarkup(c.Request.Context(), bc, rawJSONParam(params, "reply_markup"))
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		if err := h.validateDropsPaymentMarkup(ctx, bc, chatID, replyMarkup); err != nil {
			writeDropsError(c, err)
			return
		}
		msg, err := h.messenger.BotSendRichMessage(ctx, bc.UserID, bc.Username, chatID, canonical, replyTo, strParam(params, "client_id"), replyMarkup)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, messageResult(msg, bc))

	case "sendMessage":
		chatID := strParam(params, "chat_id")
		if chatID == "" {
			writeError(c, http.StatusBadRequest, "chat_id is required")
			return
		}
		text, err := bots.FormatOutgoingWithEntities(strParam(params, "text"), rawJSONParam(params, "entities"), strParam(params, "parse_mode"))
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		var replyTo *string
		if reply := strParam(params, "reply_to_message_id"); reply != "" {
			replyTo = &reply
		}
		clientID := strParam(params, "client_id")
		replyMarkup, err := h.validateReplyMarkup(c.Request.Context(), bc, rawJSONParam(params, "reply_markup"))
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		if err := h.validateDropsPaymentMarkup(ctx, bc, chatID, replyMarkup); err != nil {
			writeDropsError(c, err)
			return
		}
		msg, err := h.messenger.BotSendMessage(ctx, bc.UserID, bc.Username, chatID, text, replyTo, clientID, replyMarkup)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, messageResult(msg, bc))

	case "forwardMessage":
		chatID := strParam(params, "chat_id")
		fromChatID := strParam(params, "from_chat_id")
		messageID := strParam(params, "message_id")
		if chatID == "" || fromChatID == "" || messageID == "" {
			writeError(c, http.StatusBadRequest, "chat_id, from_chat_id and message_id are required")
			return
		}
		msg, err := h.messenger.BotCopyMessage(ctx, bc.UserID, bc.Username, chatID, fromChatID, messageID, true, nil)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, messageResult(msg, bc))

	case "copyMessage":
		chatID := strParam(params, "chat_id")
		fromChatID := strParam(params, "from_chat_id")
		messageID := strParam(params, "message_id")
		if chatID == "" || fromChatID == "" || messageID == "" {
			writeError(c, http.StatusBadRequest, "chat_id, from_chat_id and message_id are required")
			return
		}
		markup, markupSet, err := h.inlineMarkupParam(c.Request.Context(), bc, params, "reply_markup")
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		var replyMarkup json.RawMessage
		if markupSet {
			replyMarkup = markup
			if err := h.validateDropsPaymentMarkup(ctx, bc, chatID, replyMarkup); err != nil {
				writeDropsError(c, err)
				return
			}
		}
		msg, err := h.messenger.BotCopyMessage(ctx, bc.UserID, bc.Username, chatID, fromChatID, messageID, false, replyMarkup)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, gin.H{"message_id": msg.ID})

	case "editMessageText":
		chatID := strParam(params, "chat_id")
		messageID := strParam(params, "message_id")
		if chatID == "" || messageID == "" {
			writeError(c, http.StatusBadRequest, "chat_id and message_id are required")
			return
		}
		markup, markupSet, err := h.inlineMarkupParam(c.Request.Context(), bc, params, "reply_markup")
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		if markupSet {
			if err := h.validateDropsPaymentMarkup(ctx, bc, chatID, markup); err != nil {
				writeDropsError(c, err)
				return
			}
		}
		if rawRich, hasRich := params["rich_message"]; hasRich && rawRich != nil {
			richRaw := rawJSONParam(params, "rich_message")
			if len(richRaw) == 0 {
				writeError(c, http.StatusBadRequest, "rich_message is required")
				return
			}
			canonical, cerr := h.compileRichInput(c, bc, richRaw)
			if cerr != nil {
				writeError(c, http.StatusBadRequest, cerr.Error())
				return
			}
			if err := h.validateRichPaymentButtons(ctx, bc, chatID, canonical); err != nil {
				writeDropsError(c, err)
				return
			}
			msg, err := h.messenger.BotEditRichMessage(ctx, bc.UserID, bc.Username, chatID, messageID, canonical, markup, markupSet)
			if err != nil {
				writeBridgeError(c, err)
				return
			}
			writeOK(c, messageResult(msg, bc))
			return
		}
		text, err := bots.FormatOutgoingWithEntities(strParam(params, "text"), rawJSONParam(params, "entities"), strParam(params, "parse_mode"))
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		msg, err := h.messenger.BotEditMessage(ctx, bc.UserID, bc.Username, chatID, messageID, text, markup, markupSet)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, messageResult(msg, bc))

	case "editMessageReplyMarkup":
		chatID := strParam(params, "chat_id")
		messageID := strParam(params, "message_id")
		if chatID == "" || messageID == "" {
			writeError(c, http.StatusBadRequest, "chat_id and message_id are required")
			return
		}
		// Absent reply_markup removes the inline keyboard.
		markup, _, err := h.inlineMarkupParam(c.Request.Context(), bc, params, "reply_markup")
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		if err := h.validateDropsPaymentMarkup(ctx, bc, chatID, markup); err != nil {
			writeDropsError(c, err)
			return
		}
		msg, err := h.messenger.BotEditMessageReplyMarkup(ctx, bc.UserID, bc.Username, chatID, messageID, markup)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, messageResult(msg, bc))

	case "editMessageCaption":
		chatID := strParam(params, "chat_id")
		messageID := strParam(params, "message_id")
		if chatID == "" || messageID == "" {
			writeError(c, http.StatusBadRequest, "chat_id and message_id are required")
			return
		}
		caption := ""
		rawCaption := strParam(params, "caption")
		captionEntities := rawJSONParam(params, "caption_entities")
		if strings.TrimSpace(rawCaption) != "" || len(captionEntities) > 0 {
			if strings.TrimSpace(rawCaption) == "" {
				writeError(c, http.StatusBadRequest, "caption is required")
				return
			}
			formatted, ferr := bots.FormatOutgoingWithEntities(rawCaption, captionEntities, strParam(params, "parse_mode"))
			if ferr != nil {
				writeError(c, http.StatusBadRequest, ferr.Error())
				return
			}
			caption = formatted
		}
		markup, markupSet, err := h.inlineMarkupParam(c.Request.Context(), bc, params, "reply_markup")
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		if markupSet {
			if err := h.validateDropsPaymentMarkup(ctx, bc, chatID, markup); err != nil {
				writeDropsError(c, err)
				return
			}
		}
		msg, err := h.messenger.BotEditMessageCaption(ctx, bc.UserID, bc.Username, chatID, messageID, caption, markup, markupSet)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, messageResult(msg, bc))

	case "editMessageMedia":
		chatID := strParam(params, "chat_id")
		messageID := strParam(params, "message_id")
		if chatID == "" || messageID == "" {
			writeError(c, http.StatusBadRequest, "chat_id and message_id are required")
			return
		}
		mediaInput, caption, err := readEditMedia(c, params, h.messenger, bc.UserID)
		if err != nil {
			writeInputError(c, err)
			return
		}
		markup, markupSet, err := h.inlineMarkupParam(c.Request.Context(), bc, params, "reply_markup")
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		if markupSet {
			if err := h.validateDropsPaymentMarkup(ctx, bc, chatID, markup); err != nil {
				writeDropsError(c, err)
				return
			}
		}
		msg, err := h.messenger.BotEditMessageMedia(ctx, bc.UserID, bc.Username, chatID, messageID, mediaInput, caption, markup, markupSet)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, messageResult(msg, bc))

	case "getFile":
		fileID := strParam(params, "file_id")
		if fileID == "" {
			writeError(c, http.StatusBadRequest, "file_id is required")
			return
		}
		att, err := h.messenger.BotResolveFileID(ctx, bc.UserID, fileID)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, gin.H{
			"file_id":        att.ID,
			"file_unique_id": att.ID,
			"size":           att.Size,
			"mime":           att.Mime,
			"name":           att.Name,
			"type":           att.Type,
			"file_path":      "/api/v1/bot/file/" + att.ID,
		})

	case "deleteMessage":
		chatID := strParam(params, "chat_id")
		messageID := strParam(params, "message_id")
		if chatID == "" || messageID == "" {
			writeError(c, http.StatusBadRequest, "chat_id and message_id are required")
			return
		}
		if err := h.messenger.BotDeleteMessage(ctx, bc.UserID, bc.Username, chatID, messageID); err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, true)

	case "deleteMessages":
		chatID := strParam(params, "chat_id")
		if chatID == "" {
			writeError(c, http.StatusBadRequest, "chat_id is required")
			return
		}
		messageIDs := stringSliceParam(params, "message_ids")
		if err := h.messenger.BotDeleteMessages(ctx, bc.UserID, bc.Username, chatID, messageIDs); err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, true)

	case "sendChatAction":
		chatID := strParam(params, "chat_id")
		action := strParam(params, "action")
		if chatID == "" || action == "" {
			writeError(c, http.StatusBadRequest, "chat_id and action are required")
			return
		}
		if err := h.messenger.BotSendChatAction(ctx, bc.UserID, bc.Username, chatID, action); err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, true)

	case "setMyCommands":
		if err := h.bots.SetMyCommands(ctx, bc.ID, commandsParam(params)); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		writeOK(c, true)

	case "getMyCommands":
		commands, err := h.bots.GetMyCommands(ctx, bc.ID)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, commands)

	case "deleteMyCommands":
		if err := h.bots.DeleteMyCommands(ctx, bc.ID); err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, true)

	case "answerInlineQuery":
		queryID := strParam(params, "inline_query_id")
		if queryID == "" {
			writeError(c, http.StatusBadRequest, "inline_query_id is required")
			return
		}
		resultsRaw := rawJSONParam(params, "results")
		if len(resultsRaw) == 0 {
			resultsRaw = json.RawMessage(`[]`)
		}
		cacheTime := int64(300)
		if n, present, err := intParam(params, "cache_time"); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		} else if present {
			cacheTime = n
		}
		if err := h.claimWebAppURLs(ctx, bc.ID, resultsRaw); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		if err := h.bots.AnswerInlineQuery(ctx, bc.ID, queryID, resultsRaw, strParam(params, "next_offset"), int(cacheTime), boolParam(params, "is_personal"), strParam(params, "switch_pm_text"), strParam(params, "switch_pm_parameter")); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		writeOK(c, true)

	case "answerCallbackQuery":
		callbackID := strParam(params, "callback_query_id")
		if callbackID == "" {
			writeError(c, http.StatusBadRequest, "callback_query_id is required")
			return
		}
		text := strParam(params, "text")
		showAlert := boolParam(params, "show_alert")
		url := strParam(params, "url")
		if err := h.bots.AnswerCallbackQuery(ctx, bc.ID, callbackID, text, showAlert, url); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		writeOK(c, true)

	case "getMyName":
		name := bc.DisplayName
		if name == "" {
			name = bc.Username
		}
		writeOK(c, gin.H{"name": name})

	case "setMyName":
		name := strParam(params, "name")
		if name == "" {
			name = bc.Username
		}
		if err := h.bots.SetMyName(ctx, bc.ID, name); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		writeOK(c, true)

	case "getMyDescription":
		writeOK(c, gin.H{"description": bc.Description})

	case "setMyDescription":
		if err := h.bots.SetMyDescription(ctx, bc.ID, strParam(params, "description")); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		writeOK(c, true)

	case "getMyShortDescription":
		short, err := h.bots.GetMyShortDescription(ctx, bc.ID)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, gin.H{"short_description": short})

	case "setMyShortDescription":
		if err := h.bots.SetMyShortDescription(ctx, bc.ID, strParam(params, "short_description")); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		writeOK(c, true)

	case "getMyBalanceVisibility":
		show, err := h.bots.GetShowDropsBalance(ctx, bc.ID)
		if err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		writeOK(c, gin.H{"show_drops_balance": show})

	case "setMyBalanceVisibility":
		if _, ok := params["show_drops_balance"]; !ok {
			writeError(c, http.StatusBadRequest, "show_drops_balance is required")
			return
		}
		show := boolParam(params, "show_drops_balance")
		if err := h.bots.SetShowDropsBalance(ctx, bc.ID, show); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		writeOK(c, true)

	case "setChatMenuButton":
		raw := rawJSONParam(params, "menu_button")
		if len(raw) == 0 {
			raw = json.RawMessage(`{"type":"default"}`)
		}
		// Accept a JSON-encoded string as well as an object.
		if len(raw) > 0 && raw[0] == '"' {
			var encoded string
			if err := json.Unmarshal(raw, &encoded); err == nil {
				raw = json.RawMessage(encoded)
			}
		}
		if err := h.bots.SetChatMenuButton(ctx, bc.ID, raw); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		writeOK(c, true)

	case "getChatMenuButton":
		menu, err := h.bots.GetChatMenuButton(ctx, bc.ID)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, menu)

	case "setMyProfilePhoto":
		data, filename, err := readAvatarBytes(c, params, "photo", h.messenger, bc.UserID)
		if err != nil {
			writeInputError(c, err)
			return
		}
		if _, err := h.bots.SetBotAvatar(ctx, bc.ID, bc.UserID, data, filename); err != nil {
			writeError(c, http.StatusBadRequest, err.Error())
			return
		}
		writeOK(c, true)

	case "removeMyProfilePhoto":
		if err := h.bots.RemoveBotAvatar(ctx, bc.ID, bc.UserID); err != nil {
			writeBridgeError(c, err)
			return
		}
		writeOK(c, true)

	case "getChat":
		chatID := strParam(params, "chat_id")
		if chatID == "" {
			writeError(c, http.StatusBadRequest, "chat_id is required")
			return
		}
		info, err := h.messenger.BotGetChat(ctx, bc.UserID, chatID)
		if err != nil {
			writeBridgeError(c, err)
			return
		}
		firstName := info.DisplayName
		if firstName == "" {
			firstName = info.Username
		}
		user := gin.H{
			"id":         info.UserID,
			"is_bot":     false,
			"username":   info.Username,
			"first_name": firstName,
		}
		writeOK(c, gin.H{
			"id":   info.ID,
			"type": "private",
			"user": user,
		})

	default:
		writeError(c, http.StatusNotFound, "unknown Bot API method: "+method)
	}
}

// DownloadFile streams a bot-accessible attachment (GET /api/v1/bot/file/:file_id).
func (h *Handler) DownloadFile(c *gin.Context) {
	c.Header("X-Gomo6-Bot-Api-Version", bots.APIVersion)
	bc := getBotCtx(c)
	fileID := c.Param("file_id")
	if fileID == "" {
		writeError(c, http.StatusBadRequest, "file_id is required")
		return
	}
	data, att, err := h.messenger.BotDownloadFile(c.Request.Context(), bc.UserID, fileID)
	if err != nil {
		writeBridgeError(c, err)
		return
	}
	ctype := att.Mime
	if ctype == "" {
		ctype = "application/octet-stream"
	}
	name := strings.Map(func(r rune) rune {
		if r == '"' || r == '\r' || r == '\n' {
			return -1
		}
		return r
	}, att.Name)
	if name == "" {
		name = "file"
	}
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Content-Security-Policy", "sandbox")
	c.Header("Content-Disposition", `attachment; filename="`+name+`"`)
	c.Data(http.StatusOK, ctype, data)
}

func messageResult(msg *messenger.MessageResponse, bc botCtx) map[string]any {
	attachments := make([]map[string]any, 0, len(msg.Attachments))
	for _, att := range msg.Attachments {
		obj := map[string]any{
			"file_id": att.ID, "type": att.Type, "name": att.Name, "size": att.Size, "mime": att.Mime,
		}
		if att.Meta != nil && *att.Meta != "" {
			obj["meta"] = *att.Meta
		}
		attachments = append(attachments, obj)
	}
	sentAt := time.Now().UTC()
	if msg.SentAt != "" {
		if parsed, err := time.Parse(time.RFC3339Nano, msg.SentAt); err == nil {
			sentAt = parsed
		}
	}
	return bots.BuildMessageObject(bots.MessageObjectInput{
		ID:             msg.ID,
		ConversationID: msg.ConversationID,
		SenderID:       bc.UserID,
		SenderUsername: bc.Username,
		Text:           msg.Content,
		Type:           msg.Type,
		SentAt:         sentAt,
		ReplyTo:        msg.ParentMessageID,
		IsBotSender:    true,
		ReplyMarkup:    bots.ReplyMarkupFromPayload(msg.Payload),
		Attachments:    attachments,
		Payload:        msg.Payload,
	})
}
