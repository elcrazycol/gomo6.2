package bots

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	neturl "net/url"
	"regexp"
	"strings"
	"time"

	"github.com/gomo6/backend/internal/richmsg"
	"github.com/gomo6/backend/internal/storage"
	"github.com/gomo6/backend/internal/webapp"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/google/uuid"
	"github.com/lib/pq"
	"github.com/redis/go-redis/v9"
)

const (
	// APIVersion is returned in the X-Gomo6-Bot-Api-Version response header
	// and getMe so clients can negotiate the Bot API surface.
	APIVersion = "2.0"
	// UpdateRetention is how long undelivered updates stay readable.
	UpdateRetention    = 72 * time.Hour
	maxWebhookAttempts = 5
)

// DefaultAllowedUpdates is the Phase 1 update set. An empty allowed_updates
// stored for a bot means "all supported types".
var DefaultAllowedUpdates = []string{"message", "edited_message", "message_deleted", "my_chat_member", "callback_query", "inline_query", "chosen_inline_result", "message_reaction", "drops_payment", "message_generation_stopped"}

var supportedUpdateTypes = map[string]bool{
	"message": true, "edited_message": true, "message_deleted": true, "my_chat_member": true, "callback_query": true, "inline_query": true, "chosen_inline_result": true, "message_reaction": true, "drops_payment": true, "message_generation_stopped": true,
}

// Bot is the subset of a bot row the Bot API and update router need.
type Bot struct {
	ID               string
	OwnerID          string
	UserID           string
	Username         string
	DisplayName      string
	Description      string
	ShortDescription string
	WebhookURL       string
	WebhookSecret    string
	AllowedUpdates   []string
	LastUpdateID     int64
	IsActive         bool
}

// BotCommand is one entry of the bot command menu.
type BotCommand struct {
	Command     string `json:"command"`
	Description string `json:"description"`
	// TakesArgs marks commands that need user input after "/command ".
	// False (default) means clicking the command in the menu sends it at once.
	TakesArgs bool `json:"takes_args"`
}

var botCommandRe = regexp.MustCompile(`^[a-z0-9_]{1,32}$`)

// Service owns the update queue and webhook delivery.
type Service struct {
	db           *sql.DB
	redis        *redis.Client
	hub          *websocket.Hub
	client       *http.Client
	storage      *storage.StorageClient
	pollInterval time.Duration
}

func NewService(db *sql.DB, redisClient *redis.Client) *Service {
	return &Service{
		db:           db,
		redis:        redisClient,
		client:       newSafeHTTPClient(),
		pollInterval: 200 * time.Millisecond,
	}
}

// SetHub wires presence broadcasting for active bots.
func (s *Service) SetHub(h *websocket.Hub) { s.hub = h }

// TouchOnline marks the bot online while its process is actively polling or
// calling the Bot API. The presence sweeper flips it offline after PresenceTTL
// when the script stops.
func (s *Service) TouchOnline(userID, username string) {
	if s == nil || s.hub == nil || userID == "" {
		return
	}
	s.hub.MarkBotOnline(userID, username)
}

// SetPollInterval is for tests: keeps long-poll waits short.
func (s *Service) SetPollInterval(d time.Duration) {
	if d > 0 {
		s.pollInterval = d
	}
}

// MessageEvent describes a messenger event that may become a bot update.
type MessageEvent struct {
	ConversationID string
	SenderUserID   string
	SenderUsername string
	UpdateType     string // message | edited_message | message_deleted
	MessageID      string
	MessageType    string
	Content        string
	SentAt         time.Time
	ReplyTo        *string
	EditedAt       *string
	Payload        json.RawMessage
	Attachments    []map[string]any
}

// MessageObjectInput builds a Bot API Message object for a 1:1 chat.
type MessageObjectInput struct {
	ID             string
	ConversationID string
	SenderID       string
	SenderUsername string
	Text           string
	Type           string
	SentAt         time.Time
	ReplyTo        *string
	ReplyToMessage map[string]any
	EditedAt       *string
	IsBotSender    bool
	ReplyMarkup    json.RawMessage
	Attachments    []map[string]any
	Payload        json.RawMessage
	WebAppData     map[string]any
}

// BuildMessageObject returns the clean Bot API message shape used in updates
// and method responses. Text is stripped of the messenger wire formatting.
func BuildMessageObject(in MessageObjectInput) map[string]any {
	sent := in.SentAt
	if sent.IsZero() {
		sent = time.Now().UTC()
	}
	from := map[string]any{
		"id":       in.SenderID,
		"is_bot":   in.IsBotSender,
		"username": in.SenderUsername,
	}
	if !in.IsBotSender {
		from["first_name"] = in.SenderUsername
	}
	plain, entities := WireToPlainAndEntities(in.Text)
	msgType := strings.TrimSpace(in.Type)
	if msgType == "" {
		msgType = "text"
	}
	if msgType == "rich" {
		if _, derr := richmsg.Decode(strings.TrimSpace(in.Text)); derr == nil {
			plain = richmsg.PlainTextFromContent(in.Text)
			entities = nil
		} else if richText := richmsg.PlainTextFromContent(in.Text); richText != "" {
			plain = richText
			entities = nil
		}
	}
	if len(in.Attachments) > 0 {
		attType, _ := in.Attachments[0]["type"].(string)
		switch attType {
		case "image":
			msgType = "photo"
		case "video":
			msgType = "video"
		case "audio":
			if msgType != "voice" {
				msgType = "audio"
			}
		case "file":
			msgType = "document"
		default:
			if msgType == "text" {
				msgType = "document"
			}
		}
	}
	msg := map[string]any{
		"message_id":      in.ID,
		"conversation_id": in.ConversationID,
		"date":            sent.Unix(),
		"chat": map[string]any{
			"id":   in.ConversationID,
			"type": "private",
			"user": from,
		},
		"from": from,
		"type": msgType,
	}
	if msgType == "text" || msgType == "rich" {
		msg["text"] = plain
	} else if plain != "" {
		msg["caption"] = plain
		// Backward-compatible text field (older bots/SDK read message.text).
		msg["text"] = plain
	}
	if msgType == "sticker" {
		if sticker := stickerFromPayload(in.Payload); sticker != nil {
			msg["sticker"] = sticker
		}
	}
	if length := botCommandEntityLength(plain); length > 0 {
		cmdLen := utf16Len(plain[:length])
		entities = append([]map[string]any{{"type": "bot_command", "offset": 0, "length": cmdLen}}, entities...)
	}
	if len(entities) > 0 {
		msg["entities"] = entities
	}
	if in.ReplyTo != nil && *in.ReplyTo != "" {
		msg["reply_to_message_id"] = *in.ReplyTo
	}
	if in.ReplyToMessage != nil {
		msg["reply_to_message"] = in.ReplyToMessage
	}
	if in.EditedAt != nil && *in.EditedAt != "" {
		msg["edited_at"] = *in.EditedAt
	}
	if len(in.ReplyMarkup) > 0 && string(in.ReplyMarkup) != "null" {
		msg["reply_markup"] = in.ReplyMarkup
	}
	if len(in.Attachments) > 0 {
		msg["attachments"] = in.Attachments
		var photos []map[string]any
		for _, att := range in.Attachments {
			fileID, _ := att["file_id"].(string)
			attType, _ := att["type"].(string)
			name, _ := att["name"].(string)
			mime, _ := att["mime"].(string)
			size := toInt64(att["size"])
			width := toInt64(att["width"])
			height := toInt64(att["height"])
			duration := toFloat64(att["duration"])
			if meta, ok := att["meta"].(string); ok && meta != "" {
				var parsed struct {
					Width    int64   `json:"width"`
					Height   int64   `json:"height"`
					Duration float64 `json:"duration"`
				}
				if json.Unmarshal([]byte(meta), &parsed) == nil {
					if width == 0 {
						width = parsed.Width
					}
					if height == 0 {
						height = parsed.Height
					}
					if duration == 0 {
						duration = parsed.Duration
					}
				}
			}
			switch attType {
			case "image":
				photos = append(photos, map[string]any{
					"file_id": fileID, "file_unique_id": fileID,
					"width": width, "height": height, "file_size": size, "mime_type": mime,
				})
			case "video":
				msg["video"] = map[string]any{
					"file_id": fileID, "file_unique_id": fileID,
					"width": width, "height": height, "duration": duration,
					"file_name": name, "mime_type": mime, "file_size": size,
				}
			case "audio":
				key := "audio"
				if msgType == "voice" {
					key = "voice"
				}
				msg[key] = map[string]any{
					"file_id": fileID, "file_unique_id": fileID,
					"duration": duration, "file_name": name, "mime_type": mime, "file_size": size,
				}
			default:
				msg["document"] = map[string]any{
					"file_id": fileID, "file_unique_id": fileID,
					"file_name": name, "mime_type": mime, "file_size": size,
				}
			}
		}
		if len(photos) > 0 {
			msg["photo"] = photos
		}
	}
	if msgType == "rich" {
		if decoded, derr := richmsg.Decode(strings.TrimSpace(in.Text)); derr == nil {
			if raw, merr := json.Marshal(decoded); merr == nil {
				msg["rich_message"] = json.RawMessage(raw)
			}
		}
	}
	if shared := usersSharedFromPayload(in.Payload); shared != nil {
		msg["users_shared"] = shared
	}
	if len(in.WebAppData) > 0 {
		msg["web_app_data"] = in.WebAppData
	}
	return msg
}

// usersSharedFromPayload converts a reply-keyboard request_user reply payload
// into the Telegram-like users_shared object a bot receives with the message.
func usersSharedFromPayload(raw json.RawMessage) map[string]any {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var payload struct {
		RequestUser *struct {
			RequestID string `json:"request_id"`
			UserID    string `json:"user_id"`
			Username  string `json:"username"`
		} `json:"request_user"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil || payload.RequestUser == nil || payload.RequestUser.UserID == "" {
		return nil
	}
	out := map[string]any{
		"users": []map[string]any{{
			"id":       payload.RequestUser.UserID,
			"is_bot":   false,
			"username": payload.RequestUser.Username,
		}},
	}
	if payload.RequestUser.RequestID != "" {
		out["request_id"] = payload.RequestUser.RequestID
	}
	return out
}

// stickerFromPayload maps the canonical sticker snapshot stored on a message
// into the compact Bot API sticker object: {id, pack_id, name, url, animated}.
// The URL is the same storage URL the client loads.
func stickerFromPayload(raw json.RawMessage) map[string]any {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var payload struct {
		StickerID  string `json:"sticker_id"`
		PackID     string `json:"pack_id"`
		ImageURL   string `json:"image_url"`
		Name       string `json:"name"`
		IsAnimated bool   `json:"is_animated"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil || strings.TrimSpace(payload.StickerID) == "" {
		return nil
	}
	sticker := map[string]any{
		"id":       payload.StickerID,
		"pack_id":  payload.PackID,
		"name":     payload.Name,
		"animated": payload.IsAnimated,
	}
	if image := strings.TrimSpace(payload.ImageURL); image != "" {
		sticker["url"] = stickerStorageURL(image)
	}
	return sticker
}

// stickerStorageURL turns a sticker object key into the public emojis bucket
// URL, preserving absolute/relative URLs as-is.
func stickerStorageURL(imageURL string) string {
	if strings.HasPrefix(imageURL, "/") ||
		strings.HasPrefix(imageURL, "http://") ||
		strings.HasPrefix(imageURL, "https://") {
		return imageURL
	}
	parts := strings.Split(imageURL, "/")
	for i, part := range parts {
		if part != "" {
			parts[i] = neturl.PathEscape(part)
		}
	}
	return "/storage/v1/object/emojis/" + strings.Join(parts, "/")
}

func toInt64(v any) int64 {
	switch t := v.(type) {
	case int64:
		return t
	case int:
		return int64(t)
	case float64:
		return int64(t)
	}
	return 0
}

func toFloat64(v any) float64 {
	switch t := v.(type) {
	case float64:
		return t
	case int64:
		return float64(t)
	case int:
		return float64(t)
	}
	return 0
}

var botCommandEntityRe = regexp.MustCompile(`^/[A-Za-z0-9_]{1,32}(?:@[A-Za-z0-9_]+)?`)

func botCommandEntityLength(text string) int {
	loc := botCommandEntityRe.FindStringIndex(text)
	if loc == nil || loc[0] != 0 {
		return 0
	}
	return loc[1]
}

func parseAllowedUpdates(raw []byte) []string {
	if len(raw) == 0 {
		return nil
	}
	var out []string
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil
	}
	return out
}

func allowsUpdate(allowed []string, updateType string) bool {
	if len(allowed) == 0 {
		return true
	}
	for _, item := range allowed {
		if item == updateType {
			return true
		}
	}
	return false
}

// EnqueueMessageEvent finds the active bot in a 1:1 conversation (if any) and
// appends one update. No-op for groups, notes, service threads, or messages
// sent by the bot itself.
func (s *Service) EnqueueMessageEvent(ctx context.Context, ev MessageEvent) error {
	if s == nil || s.db == nil || ev.ConversationID == "" || ev.SenderUserID == "" {
		return nil
	}
	if ev.UpdateType == "" {
		ev.UpdateType = "message"
	}
	var botID, botUserID, botUsername, webhookURL, webhookSecret string
	var allowedRaw []byte
	err := s.db.QueryRowContext(ctx, `
		SELECT b.id, b.user_id, b.username, COALESCE(b.webhook_url, ''), COALESCE(b.webhook_secret, ''), COALESCE(b.allowed_updates, '[]'::jsonb)
		FROM chat_members cm
		JOIN bots b ON b.user_id = cm.user_id
		JOIN chat_conversations c ON c.id = cm.conversation_id
		WHERE cm.conversation_id = $1
		  AND cm.user_id <> $2
		  AND b.is_active = true
		  AND COALESCE(c.is_group, false) = false
		  AND COALESCE(c.is_notes, false) = false
		  AND COALESCE(c.is_service, false) = false
		LIMIT 1
	`, ev.ConversationID, ev.SenderUserID).Scan(&botID, &botUserID, &botUsername, &webhookURL, &webhookSecret, &allowedRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	allowed := parseAllowedUpdates(allowedRaw)
	if !allowsUpdate(allowed, ev.UpdateType) {
		return nil
	}

	var payload map[string]any
	switch ev.UpdateType {
	case "message":
		payload = map[string]any{
			"message": func() map[string]any {
				msgObj := BuildMessageObject(MessageObjectInput{
					ID:             ev.MessageID,
					ConversationID: ev.ConversationID,
					SenderID:       ev.SenderUserID,
					SenderUsername: ev.SenderUsername,
					Text:           ev.Content,
					Type:           ev.MessageType,
					SentAt:         ev.SentAt,
					ReplyTo:        ev.ReplyTo,
					ReplyMarkup:    ReplyMarkupFromPayload(ev.Payload),
					Attachments:    ev.Attachments,
					Payload:        ev.Payload,
				})
				if ev.ReplyTo != nil && *ev.ReplyTo != "" {
					if reply := s.loadReplyMessageObject(ctx, ev.ConversationID, *ev.ReplyTo); reply != nil {
						msgObj["reply_to_message"] = reply
					}
				}
				return msgObj
			}(),
		}
	case "edited_message":
		payload = map[string]any{
			"edited_message": func() map[string]any {
				msgObj := BuildMessageObject(MessageObjectInput{
					ID:             ev.MessageID,
					ConversationID: ev.ConversationID,
					SenderID:       ev.SenderUserID,
					SenderUsername: ev.SenderUsername,
					Text:           ev.Content,
					Type:           ev.MessageType,
					SentAt:         ev.SentAt,
					ReplyTo:        ev.ReplyTo,
					EditedAt:       ev.EditedAt,
					ReplyMarkup:    ReplyMarkupFromPayload(ev.Payload),
					Attachments:    ev.Attachments,
					Payload:        ev.Payload,
				})
				if ev.ReplyTo != nil && *ev.ReplyTo != "" {
					if reply := s.loadReplyMessageObject(ctx, ev.ConversationID, *ev.ReplyTo); reply != nil {
						msgObj["reply_to_message"] = reply
					}
				}
				return msgObj
			}(),
		}
	case "message_deleted":
		payload = map[string]any{
			"message_deleted": map[string]any{
				"message_id":      ev.MessageID,
				"conversation_id": ev.ConversationID,
				"chat":            map[string]any{"id": ev.ConversationID, "type": "private"},
			},
		}
	default:
		return fmt.Errorf("unsupported bot update type %q", ev.UpdateType)
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	var updateID int64
	if err := s.db.QueryRowContext(ctx, `
		INSERT INTO bot_updates (bot_id, update_type, payload, expires_at)
		VALUES ($1, $2, $3::jsonb, NOW() + ($4 * INTERVAL '1 second'))
		RETURNING id
	`, botID, ev.UpdateType, string(body), int64(UpdateRetention.Seconds())).Scan(&updateID); err != nil {
		return err
	}

	update := map[string]any{"update_id": updateID}
	for k, v := range payload {
		update[k] = v
	}
	if webhookURL != "" {
		go s.deliverWebhook(context.Background(), botID, botUserID, botUsername, webhookURL, webhookSecret, update)
	}
	return nil
}

// EnqueueUpdate appends an arbitrary bot update (e.g. drops_payment) to the
// bot's update queue and delivers it via webhook when configured.
func (s *Service) EnqueueUpdate(ctx context.Context, botID, updateType string, payload map[string]any) error {
	if s == nil || s.db == nil || botID == "" || updateType == "" {
		return nil
	}
	var botUserID, botUsername, webhookURL, webhookSecret string
	var allowedRaw []byte
	var isActive bool
	err := s.db.QueryRowContext(ctx, `
		SELECT user_id::text, username, COALESCE(webhook_url, ''), COALESCE(webhook_secret, ''), COALESCE(allowed_updates, '[]'::jsonb), is_active
		FROM bots WHERE id = $1
	`, botID).Scan(&botUserID, &botUsername, &webhookURL, &webhookSecret, &allowedRaw, &isActive)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && !isActive) {
		return nil
	}
	if err != nil {
		return err
	}
	if !allowsUpdate(parseAllowedUpdates(allowedRaw), updateType) {
		return nil
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	var updateID int64
	if err := s.db.QueryRowContext(ctx, `
		INSERT INTO bot_updates (bot_id, update_type, payload, expires_at)
		VALUES ($1, $2, $3::jsonb, NOW() + ($4 * INTERVAL '1 second'))
		RETURNING id
	`, botID, updateType, string(body), int64(UpdateRetention.Seconds())).Scan(&updateID); err != nil {
		return err
	}
	update := map[string]any{"update_id": updateID}
	for k, v := range payload {
		update[k] = v
	}
	if webhookURL != "" {
		go s.deliverWebhook(context.Background(), botID, botUserID, botUsername, webhookURL, webhookSecret, update)
	}
	return nil
}

// GetUpdates implements long polling. An offset > 0 confirms everything below
// it (deletes confirmed rows and advances last_update_id).
func (s *Service) GetUpdates(ctx context.Context, botID string, offset int64, limit int, timeout time.Duration) ([]map[string]any, error) {
	return s.GetUpdatesWithAllowed(ctx, botID, offset, limit, timeout, nil)
}

// GetUpdatesWithAllowed is GetUpdates with the optional per-call
// allowed_updates filter (Telegram getUpdates parameter). An empty list means
// no extra filter: the bot's stored allowed_updates was already applied when
// updates were enqueued.
func (s *Service) GetUpdatesWithAllowed(ctx context.Context, botID string, offset int64, limit int, timeout time.Duration, allowed []string) ([]map[string]any, error) {
	if limit <= 0 {
		limit = 100
	}
	if limit > 100 {
		limit = 100
	}
	if offset > 0 {
		if _, err := s.db.ExecContext(ctx, `DELETE FROM bot_updates WHERE bot_id = $1 AND id < $2`, botID, offset); err != nil {
			return nil, err
		}
		if _, err := s.db.ExecContext(ctx, `UPDATE bots SET last_update_id = GREATEST(last_update_id, $2) WHERE id = $1`, botID, offset-1); err != nil {
			return nil, err
		}
	}
	if _, err := s.db.ExecContext(ctx, `DELETE FROM bot_updates WHERE bot_id = $1 AND expires_at < NOW()`, botID); err != nil {
		return nil, err
	}

	deadline := time.Now().Add(timeout)
	for {
		updates, err := s.fetchUpdates(ctx, botID, limit, allowed)
		if err != nil {
			return nil, err
		}
		if len(updates) > 0 || timeout <= 0 || time.Now().After(deadline) {
			return updates, nil
		}
		select {
		case <-ctx.Done():
			return []map[string]any{}, nil
		case <-time.After(s.pollInterval):
		}
	}
}

func (s *Service) fetchUpdates(ctx context.Context, botID string, limit int, allowed ...[]string) ([]map[string]any, error) {
	var rows *sql.Rows
	var err error
	if len(allowed) > 0 && len(allowed[0]) > 0 {
		rows, err = s.db.QueryContext(ctx, `
		SELECT u.id, u.payload
		FROM bot_updates u
		JOIN bots b ON b.id = u.bot_id
		WHERE u.bot_id = $1
		  AND u.id > b.last_update_id
		  AND u.expires_at > NOW()
		  AND u.update_type = ANY($3)
		ORDER BY u.id ASC
		LIMIT $2
	`, botID, limit, pq.Array(allowed[0]))
	} else {
		rows, err = s.db.QueryContext(ctx, `
		SELECT u.id, u.payload
		FROM bot_updates u
		JOIN bots b ON b.id = u.bot_id
		WHERE u.bot_id = $1
		  AND u.id > b.last_update_id
		  AND u.expires_at > NOW()
		ORDER BY u.id ASC
		LIMIT $2
	`, botID, limit)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	updates := []map[string]any{}
	for rows.Next() {
		var id int64
		var payload []byte
		if err := rows.Scan(&id, &payload); err != nil {
			return nil, err
		}
		var body map[string]any
		if err := json.Unmarshal(payload, &body); err != nil {
			continue
		}
		body["update_id"] = id
		updates = append(updates, body)
	}
	return updates, rows.Err()
}

// ReplyMarkupFromPayload extracts the bot keyboard stored in a message payload.
func ReplyMarkupFromPayload(payload json.RawMessage) json.RawMessage {
	if len(payload) == 0 {
		return nil
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(payload, &obj); err != nil {
		return nil
	}
	raw, ok := obj["reply_markup"]
	if !ok || len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	return raw
}

type inlineButton struct {
	Text                         string       `json:"text"`
	CallbackData                 string       `json:"callback_data,omitempty"`
	URL                          string       `json:"url,omitempty"`
	SwitchInlineQuery            *string      `json:"switch_inline_query,omitempty"`
	SwitchInlineQueryCurrentChat *string      `json:"switch_inline_query_current_chat,omitempty"`
	DropsPaymentID               string       `json:"drops_payment_id,omitempty"`
	WebApp                       *webapp.Info `json:"web_app,omitempty"`
	CopyText                     string       `json:"copy_text,omitempty"`
	Style                        string       `json:"style,omitempty"`
	Disabled                     bool         `json:"disabled,omitempty"`
}

type inlineKeyboard struct {
	InlineKeyboard [][]inlineButton `json:"inline_keyboard"`
}

type replyButtonRequestUser struct {
	RequestID string `json:"request_id,omitempty"`
	IsBot     *bool  `json:"is_bot,omitempty"`
}

type replyButton struct {
	Text        string                  `json:"text"`
	RequestUser *replyButtonRequestUser `json:"request_user,omitempty"`
	WebApp      *webapp.Info            `json:"web_app,omitempty"`
}

type replyKeyboard struct {
	ReplyKeyboard         [][]replyButton `json:"reply_keyboard"`
	ResizeKeyboard        bool            `json:"resize_keyboard,omitempty"`
	OneTimeKeyboard       bool            `json:"one_time_keyboard,omitempty"`
	RemoveKeyboard        bool            `json:"remove_keyboard,omitempty"`
	InputFieldPlaceholder string          `json:"input_field_placeholder,omitempty"`
	Selective             bool            `json:"selective,omitempty"`
}

type forceReplyMarkup struct {
	ForceReply            bool   `json:"force_reply"`
	InputFieldPlaceholder string `json:"input_field_placeholder,omitempty"`
	Selective             bool   `json:"selective,omitempty"`
}

// ValidateReplyMarkup checks and normalizes the Bot API reply_markup subset:
// inline keyboards (callback_data/url buttons) and reply keyboards (text
// buttons). Unknown fields are dropped; malformed or oversized markup errors.
func ValidateReplyMarkup(raw json.RawMessage) (json.RawMessage, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	var probe map[string]json.RawMessage
	if err := json.Unmarshal(raw, &probe); err != nil {
		return nil, errors.New("invalid reply_markup")
	}
	_, hasInline := probe["inline_keyboard"]
	_, hasReply := probe["reply_keyboard"]
	_, hasForceReply := probe["force_reply"]
	kinds := 0
	if hasInline {
		kinds++
	}
	if hasReply {
		kinds++
	}
	if hasForceReply {
		kinds++
	}
	if kinds > 1 {
		return nil, errors.New("reply_markup must contain only one of inline_keyboard, reply_keyboard or force_reply")
	}
	if hasForceReply {
		var fr forceReplyMarkup
		if err := json.Unmarshal(raw, &fr); err != nil || !fr.ForceReply {
			return nil, errors.New("invalid force_reply")
		}
		fr.InputFieldPlaceholder = strings.TrimSpace(fr.InputFieldPlaceholder)
		if len([]rune(fr.InputFieldPlaceholder)) > 128 {
			return nil, errors.New("input_field_placeholder must be at most 128 characters")
		}
		out, _ := json.Marshal(fr)
		return out, nil
	}
	if hasInline {
		var kb inlineKeyboard
		if err := json.Unmarshal(raw, &kb); err != nil {
			return nil, errors.New("invalid inline_keyboard")
		}
		if kb.InlineKeyboard == nil {
			return nil, errors.New("inline_keyboard is required")
		}
		// An empty inline_keyboard is valid: it removes the keyboard.
		if len(kb.InlineKeyboard) > 10 {
			return nil, errors.New("inline_keyboard must have at most 10 rows")
		}
		total := 0
		for _, row := range kb.InlineKeyboard {
			if len(row) == 0 || len(row) > 8 {
				return nil, errors.New("inline_keyboard row must have 1..8 buttons")
			}
			for i := range row {
				btn := &row[i]
				btn.Text = strings.TrimSpace(btn.Text)
				if btn.Text == "" || len([]rune(btn.Text)) > 64 {
					return nil, errors.New("button text must be 1..64 characters")
				}
				btn.Style = strings.ToLower(strings.TrimSpace(btn.Style))
				switch btn.Style {
				case "", "primary", "success", "danger", "link":
				default:
					return nil, errors.New("button style must be primary, success, danger or link")
				}
				if btn.Disabled {
					btn.CallbackData = ""
					btn.URL = ""
					btn.SwitchInlineQuery = nil
					btn.SwitchInlineQueryCurrentChat = nil
					btn.DropsPaymentID = ""
					btn.WebApp = nil
					btn.CopyText = ""
					total++
					continue
				}
				btn.URL = strings.TrimSpace(btn.URL)
				actions := 0
				if btn.CallbackData != "" {
					actions++
				}
				if btn.URL != "" {
					actions++
				}
				if btn.SwitchInlineQuery != nil {
					actions++
				}
				if btn.SwitchInlineQueryCurrentChat != nil {
					actions++
				}
				if btn.DropsPaymentID != "" {
					actions++
				}
				if btn.WebApp != nil {
					actions++
					if err := webapp.ValidateURL(btn.WebApp.URL); err != nil {
						return nil, err
					}
					btn.WebApp.URL = strings.TrimSpace(btn.WebApp.URL)
				}
				if btn.CopyText != "" {
					actions++
				}
				if actions != 1 {
					return nil, errors.New("button must have exactly one of callback_data, url, web_app, copy_text, switch_inline_query, switch_inline_query_current_chat or drops_payment_id")
				}
				if len(btn.CallbackData) > 64 {
					return nil, errors.New("callback_data must be at most 64 bytes")
				}
				if len([]rune(btn.CopyText)) > 256 {
					return nil, errors.New("copy_text must be at most 256 characters")
				}
				if btn.DropsPaymentID != "" {
					if _, err := uuid.Parse(btn.DropsPaymentID); err != nil {
						return nil, errors.New("drops_payment_id must be a UUID")
					}
				}
				if btn.SwitchInlineQuery != nil && len([]rune(*btn.SwitchInlineQuery)) > 256 {
					return nil, errors.New("switch_inline_query must be at most 256 characters")
				}
				if btn.SwitchInlineQueryCurrentChat != nil && len([]rune(*btn.SwitchInlineQueryCurrentChat)) > 256 {
					return nil, errors.New("switch_inline_query_current_chat must be at most 256 characters")
				}
				if btn.URL != "" {
					if len(btn.URL) > 2048 {
						return nil, errors.New("button url is too long")
					}
					lower := strings.ToLower(btn.URL)
					isHTTP := strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "http://")
					isDeepLink := strings.HasPrefix(btn.URL, "/") && !strings.HasPrefix(btn.URL, "//")
					if !isHTTP && !isDeepLink {
						return nil, errors.New("button url must be http(s) or a Gomo6 deep link path")
					}
				}
				total++
			}
		}
		if total > 100 {
			return nil, errors.New("inline_keyboard must have at most 100 buttons")
		}
		out, _ := json.Marshal(kb)
		return out, nil
	}
	if hasReply || probe["remove_keyboard"] != nil || probe["resize_keyboard"] != nil || probe["one_time_keyboard"] != nil || probe["input_field_placeholder"] != nil || probe["selective"] != nil {
		var kb replyKeyboard
		if err := json.Unmarshal(raw, &kb); err != nil {
			return nil, errors.New("invalid reply_keyboard")
		}
		if kb.RemoveKeyboard {
			return json.RawMessage(`{"remove_keyboard":true}`), nil
		}
		if len(kb.ReplyKeyboard) == 0 || len(kb.ReplyKeyboard) > 10 {
			return nil, errors.New("reply_keyboard must have 1..10 rows")
		}
		kb.InputFieldPlaceholder = strings.TrimSpace(kb.InputFieldPlaceholder)
		if len([]rune(kb.InputFieldPlaceholder)) > 128 {
			return nil, errors.New("input_field_placeholder must be at most 128 characters")
		}
		total := 0
		for _, row := range kb.ReplyKeyboard {
			if len(row) == 0 || len(row) > 8 {
				return nil, errors.New("reply_keyboard row must have 1..8 buttons")
			}
			for i := range row {
				row[i].Text = strings.TrimSpace(row[i].Text)
				if row[i].Text == "" || len([]rune(row[i].Text)) > 64 {
					return nil, errors.New("reply button text must be 1..64 characters")
				}
				if row[i].RequestUser != nil && row[i].WebApp != nil {
					return nil, errors.New("reply button must have only one of request_user or web_app")
				}
				if row[i].RequestUser != nil {
					row[i].RequestUser.RequestID = strings.TrimSpace(row[i].RequestUser.RequestID)
					if len([]rune(row[i].RequestUser.RequestID)) > 64 {
						return nil, errors.New("request_user.request_id must be at most 64 characters")
					}
				}
				if row[i].WebApp != nil {
					if err := webapp.ValidateURL(row[i].WebApp.URL); err != nil {
						return nil, err
					}
					row[i].WebApp.URL = strings.TrimSpace(row[i].WebApp.URL)
				}
				total++
			}
		}
		if total > 100 {
			return nil, errors.New("reply_keyboard must have at most 100 buttons")
		}
		out, _ := json.Marshal(kb)
		return out, nil
	}
	return nil, errors.New("reply_markup must contain inline_keyboard or reply_keyboard")
}

// ValidateInlineReplyMarkup validates a reply_markup used by message edits:
// only inline keyboards are allowed (including an empty one to remove the
// keyboard). Returns nil for absent/null input.
func ValidateInlineReplyMarkup(raw json.RawMessage) (json.RawMessage, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	var probe map[string]json.RawMessage
	if err := json.Unmarshal(raw, &probe); err != nil {
		return nil, errors.New("invalid reply_markup")
	}
	if _, ok := probe["inline_keyboard"]; !ok {
		return nil, errors.New("reply_markup must contain inline_keyboard")
	}
	return ValidateReplyMarkup(raw)
}

// CallbackEvent describes a user tap on an inline-keyboard button.
type CallbackEvent struct {
	ConversationID string
	SenderUserID   string
	SenderUsername string
	MessageID      string
	MessageType    string
	MessageContent string
	MessageSentAt  time.Time
	Data           string
	// Payload preserves the message's reply_markup (and sticker/forward
	// metadata) on the callback_query.message object.
	Payload json.RawMessage
}

// EnqueueCallbackQuery records the pending callback and appends a
// callback_query update for the bot. Returns the callback_query_id.
func (s *Service) EnqueueCallbackQuery(ctx context.Context, ev CallbackEvent) (string, error) {
	var botID, botUserID, botUsername, webhookURL, webhookSecret string
	var allowedRaw []byte
	err := s.db.QueryRowContext(ctx, `
		SELECT b.id, b.user_id, b.username, COALESCE(b.webhook_url, ''), COALESCE(b.webhook_secret, ''), COALESCE(b.allowed_updates, '[]'::jsonb)
		FROM chat_members cm
		JOIN bots b ON b.user_id = cm.user_id
		JOIN chat_conversations c ON c.id = cm.conversation_id
		WHERE cm.conversation_id = $1
		  AND cm.user_id <> $2
		  AND b.is_active = true
		  AND COALESCE(c.is_group, false) = false
		  AND COALESCE(c.is_notes, false) = false
		  AND COALESCE(c.is_service, false) = false
		LIMIT 1
	`, ev.ConversationID, ev.SenderUserID).Scan(&botID, &botUserID, &botUsername, &webhookURL, &webhookSecret, &allowedRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return "", errors.New("bot not found in this chat")
	}
	if err != nil {
		return "", err
	}
	allowed := parseAllowedUpdates(allowedRaw)
	if !allowsUpdate(allowed, "callback_query") {
		return "", errors.New("bot does not accept callback_query updates")
	}
	callbackID := uuid.NewString()
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO bot_callbacks (id, bot_id, user_id, conversation_id, message_id)
		VALUES ($1, $2, $3, $4, $5)
	`, callbackID, botID, ev.SenderUserID, ev.ConversationID, ev.MessageID); err != nil {
		return "", err
	}
	payload := map[string]any{
		"callback_query": map[string]any{
			"id":   callbackID,
			"from": map[string]any{"id": ev.SenderUserID, "is_bot": false, "username": ev.SenderUsername, "first_name": ev.SenderUsername},
			"message": BuildMessageObject(MessageObjectInput{
				ID: ev.MessageID, ConversationID: ev.ConversationID, SenderID: botUserID,
				SenderUsername: botUsername, Type: ev.MessageType, Text: ev.MessageContent, SentAt: ev.MessageSentAt, IsBotSender: true,
				ReplyMarkup: ReplyMarkupFromPayload(ev.Payload), Payload: ev.Payload,
			}),
			"chat_instance": ev.ConversationID,
			"data":          ev.Data,
		},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	var updateID int64
	if err := s.db.QueryRowContext(ctx, `
		INSERT INTO bot_updates (bot_id, update_type, payload, expires_at)
		VALUES ($1, 'callback_query', $2::jsonb, NOW() + ($3 * INTERVAL '1 second'))
		RETURNING id
	`, botID, string(body), int64(UpdateRetention.Seconds())).Scan(&updateID); err != nil {
		return "", err
	}
	update := map[string]any{"update_id": updateID}
	for k, v := range payload {
		update[k] = v
	}
	if webhookURL != "" {
		go s.deliverWebhook(context.Background(), botID, botUserID, botUsername, webhookURL, webhookSecret, update)
	}
	return callbackID, nil
}

// AnswerCallbackQuery resolves a pending callback and publishes the toast/alert
// to the user's personal messenger stream.
func (s *Service) AnswerCallbackQuery(ctx context.Context, botID, callbackID, text string, showAlert bool, url string) error {
	if callbackID == "" {
		return errors.New("callback_query_id is required")
	}
	url = strings.TrimSpace(url)
	if url != "" {
		parsed, err := neturl.Parse(url)
		if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" {
			return errors.New("url must be http(s)")
		}
	}
	var userID string
	err := s.db.QueryRowContext(ctx, `
		DELETE FROM bot_callbacks WHERE id = $1 AND bot_id = $2 RETURNING user_id::text
	`, callbackID, botID).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		return errors.New("callback query not found or already answered")
	}
	if err != nil {
		return err
	}
	if s.hub != nil {
		_ = s.hub.PublishToRedis(websocket.RedisChannelChat, websocket.RealtimeEvent{
			Type: websocket.MessageTypeBotCallbackAnswer,
			Payload: map[string]interface{}{
				"user_id":           userID,
				"callback_query_id": callbackID,
				"text":              text,
				"show_alert":        showAlert,
				"url":               url,
			},
		})
	}
	return nil
}

// SetMyCommands validates and stores the bot's command menu.
func (s *Service) SetMyCommands(ctx context.Context, botID string, commands []BotCommand) error {
	if len(commands) > 100 {
		return errors.New("too many commands (max 100)")
	}
	clean := make([]BotCommand, 0, len(commands))
	seen := map[string]bool{}
	for _, raw := range commands {
		cmd := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(raw.Command), "/"))
		desc := strings.TrimSpace(raw.Description)
		if !botCommandRe.MatchString(cmd) {
			return fmt.Errorf("invalid command %q", raw.Command)
		}
		if desc == "" || len([]rune(desc)) > 256 {
			return fmt.Errorf("invalid description for /%s", cmd)
		}
		if seen[cmd] {
			continue
		}
		seen[cmd] = true
		clean = append(clean, BotCommand{Command: cmd, Description: desc, TakesArgs: raw.TakesArgs})
	}
	body, err := json.Marshal(clean)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, `UPDATE bots SET commands = $2::jsonb WHERE id = $1`, botID, string(body))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errors.New("bot not found")
	}
	return nil
}

// GetMyCommands returns the bot's command menu (empty array when unset).
func (s *Service) GetMyCommands(ctx context.Context, botID string) ([]BotCommand, error) {
	var raw []byte
	if err := s.db.QueryRowContext(ctx, `SELECT COALESCE(commands, '[]'::jsonb) FROM bots WHERE id = $1`, botID).Scan(&raw); err != nil {
		return nil, err
	}
	out := []BotCommand{}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &out); err != nil {
			return nil, err
		}
	}
	if out == nil {
		out = []BotCommand{}
	}
	return out, nil
}

// DeleteMyCommands clears the bot's command menu.
func (s *Service) DeleteMyCommands(ctx context.Context, botID string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bots SET commands = '[]'::jsonb WHERE id = $1`, botID)
	return err
}

func generateSecret() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// ClaimWebAppURLs registers canonical Web App URLs for a bot. A URL claimed by
// a bot owned by a different user cannot be used as a web_app entry point by
// another bot (anti-impersonation). Same-owner bots may share a Mini App URL.
func (s *Service) ClaimWebAppURLs(ctx context.Context, botID string, urls []string) error {
	if s == nil || s.db == nil || len(urls) == 0 {
		return nil
	}
	var ownerID string
	var allowedRaw []byte
	if err := s.db.QueryRowContext(ctx, `
		SELECT owner_id::text, COALESCE(web_app_allowed_domains, '[]'::jsonb)
		FROM bots WHERE id = $1
	`, botID).Scan(&ownerID, &allowedRaw); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return errors.New("bot not found")
		}
		return err
	}
	var allowed []string
	if len(allowedRaw) > 0 {
		_ = json.Unmarshal(allowedRaw, &allowed)
	}
	for _, raw := range urls {
		if len(allowed) > 0 && !webapp.DomainAllowed(raw, allowed) {
			return errors.New("web_app url domain is not allowed for this bot")
		}
		canon := webapp.CanonicalURL(raw)
		if canon == "" {
			continue
		}
		if _, err := s.db.ExecContext(ctx, `
			INSERT INTO bot_webapp_urls (url, bot_id, owner_id)
			VALUES ($1, $2, $3)
			ON CONFLICT (url) DO NOTHING
		`, canon, botID, ownerID); err != nil {
			return err
		}
		var claimedBy string
		if err := s.db.QueryRowContext(ctx, `SELECT owner_id::text FROM bot_webapp_urls WHERE url = $1`, canon).Scan(&claimedBy); err != nil {
			return err
		}
		if claimedBy != ownerID {
			return errors.New("web_app url is already used by another bot")
		}
	}
	return nil
}

// ValidateAllowedUpdates validates a Bot API allowed_updates list.
func ValidateAllowedUpdates(allowed []string) ([]string, error) {
	return validateAllowedUpdates(allowed)
}

func validateAllowedUpdates(allowed []string) ([]string, error) {
	if len(allowed) == 0 {
		return []string{}, nil
	}
	out := make([]string, 0, len(allowed))
	seen := map[string]bool{}
	for _, raw := range allowed {
		item := strings.TrimSpace(raw)
		if !supportedUpdateTypes[item] {
			return nil, fmt.Errorf("unsupported allowed_update %q", item)
		}
		if !seen[item] {
			seen[item] = true
			out = append(out, item)
		}
	}
	return out, nil
}

// SetWebhook stores a bot webhook configuration. Returns the secret token
// (generated when the caller did not supply one).
func (s *Service) SetWebhook(ctx context.Context, botID, webhookURL, secret string, allowed []string, dropPending bool) (string, error) {
	webhookURL = strings.TrimSpace(webhookURL)
	if err := validateWebhookURL(webhookURL); err != nil {
		return "", err
	}
	allowed, err := validateAllowedUpdates(allowed)
	if err != nil {
		return "", err
	}
	secret = strings.TrimSpace(secret)
	if secret == "" {
		secret, err = generateSecret()
		if err != nil {
			return "", err
		}
	}
	if len(secret) > 256 {
		return "", errors.New("secret_token is too long")
	}
	allowedJSON, err := json.Marshal(allowed)
	if err != nil {
		return "", err
	}
	if _, err := s.db.ExecContext(ctx, `
		UPDATE bots
		SET webhook_url = $2, webhook_secret = $3, allowed_updates = $4::jsonb,
		    webhook_last_error = NULL, webhook_last_error_at = NULL
		WHERE id = $1
	`, botID, webhookURL, secret, string(allowedJSON)); err != nil {
		return "", err
	}
	if dropPending {
		if _, err := s.db.ExecContext(ctx, `DELETE FROM bot_updates WHERE bot_id = $1`, botID); err != nil {
			return "", err
		}
	}
	return secret, nil
}

func (s *Service) DeleteWebhook(ctx context.Context, botID string, dropPending bool) error {
	if _, err := s.db.ExecContext(ctx, `UPDATE bots SET webhook_url = NULL, webhook_secret = NULL, webhook_last_error = NULL, webhook_last_error_at = NULL WHERE id = $1`, botID); err != nil {
		return err
	}
	if dropPending {
		_, err := s.db.ExecContext(ctx, `DELETE FROM bot_updates WHERE bot_id = $1`, botID)
		return err
	}
	return nil
}

// WebhookInfo is the getWebhookInfo result.
type WebhookInfo struct {
	URL                  string   `json:"url"`
	HasCustomCertificate bool     `json:"has_custom_certificate"`
	PendingUpdateCount   int      `json:"pending_update_count"`
	LastErrorDate        *int64   `json:"last_error_date,omitempty"`
	LastErrorMessage     *string  `json:"last_error_message,omitempty"`
	LastDeliveryDate     *int64   `json:"last_delivery_date,omitempty"`
	AllowedUpdates       []string `json:"allowed_updates"`
}

func (s *Service) GetWebhookInfo(ctx context.Context, botID string) (*WebhookInfo, error) {
	var info WebhookInfo
	var urlRaw sql.NullString
	var allowedRaw []byte
	var lastErr sql.NullString
	var lastErrAt, lastDelivery sql.NullTime
	var pending int
	err := s.db.QueryRowContext(ctx, `
		SELECT COALESCE(b.webhook_url, ''), COALESCE(b.allowed_updates, '[]'::jsonb),
		       b.webhook_last_error, b.webhook_last_error_at, b.webhook_last_delivery_at,
		       (SELECT COUNT(*) FROM bot_updates u WHERE u.bot_id = b.id AND u.expires_at > NOW())
		FROM bots b WHERE b.id = $1
	`, botID).Scan(&urlRaw, &allowedRaw, &lastErr, &lastErrAt, &lastDelivery, &pending)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errors.New("bot not found")
	}
	if err != nil {
		return nil, err
	}
	info.URL = urlRaw.String
	info.PendingUpdateCount = pending
	info.AllowedUpdates = parseAllowedUpdates(allowedRaw)
	if info.AllowedUpdates == nil {
		info.AllowedUpdates = []string{}
	}
	if lastErr.Valid {
		info.LastErrorMessage = &lastErr.String
	}
	if lastErrAt.Valid {
		ts := lastErrAt.Time.Unix()
		info.LastErrorDate = &ts
	}
	if lastDelivery.Valid {
		ts := lastDelivery.Time.Unix()
		info.LastDeliveryDate = &ts
	}
	return &info, nil
}

func (s *Service) deliverWebhook(ctx context.Context, botID, botUserID, botUsername, webhookURL, secret string, update map[string]any) {
	payload, err := json.Marshal(update)
	if err != nil {
		return
	}
	var lastErr string
	for attempt := 1; attempt <= maxWebhookAttempts; attempt++ {
		reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		req, reqErr := http.NewRequestWithContext(reqCtx, http.MethodPost, webhookURL, bytes.NewReader(payload))
		if reqErr != nil {
			cancel()
			lastErr = reqErr.Error()
			break
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "gomo6-bot-api/"+APIVersion)
		if secret != "" {
			req.Header.Set("X-Gomo6-Bot-Secret", secret)
		}
		resp, doErr := s.client.Do(req)
		if doErr == nil {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			_ = resp.Body.Close()
			if resp.StatusCode >= 200 && resp.StatusCode < 300 {
				cancel()
				_, _ = s.db.ExecContext(ctx, `UPDATE bots SET webhook_last_delivery_at = NOW(), webhook_last_error = NULL, webhook_last_error_at = NULL WHERE id = $1`, botID)
				// A successful webhook delivery proves the bot process is alive.
				s.TouchOnline(botUserID, botUsername)
				return
			}
			lastErr = fmt.Sprintf("HTTP %d", resp.StatusCode)
		} else {
			lastErr = doErr.Error()
		}
		cancel()
		if attempt < maxWebhookAttempts {
			backoff := time.Duration(int64(time.Second) << uint(attempt-1)) // 1s, 2s, 4s, 8s
			select {
			case <-time.After(backoff):
			case <-ctx.Done():
				return
			}
		}
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE bots SET webhook_last_error = $2, webhook_last_error_at = NOW() WHERE id = $1`, botID, lastErr); err != nil {
		log.Printf("[bots] webhook error persist failed for %s: %v", botID, err)
	}
}

// ─── Webhook URL validation + SSRF-safe dialer ──────────────────────────────

func validateWebhookURL(raw string) error {
	if raw == "" {
		return errors.New("url is required")
	}
	u, err := neturl.Parse(raw)
	if err != nil {
		return errors.New("invalid url")
	}
	if u.Scheme != "https" {
		return errors.New("webhook url must use https")
	}
	if u.Hostname() == "" || u.User != nil {
		return errors.New("invalid webhook host")
	}
	ips, err := net.LookupIP(u.Hostname())
	if err != nil || len(ips) == 0 {
		return errors.New("webhook host could not be resolved")
	}
	for _, ip := range ips {
		if !isPublicIP(ip) {
			return errors.New("webhook host must resolve to a public address")
		}
	}
	return nil
}

func isPublicIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() || ip.IsUnspecified() || ip.IsInterfaceLocalMulticast() {
		return false
	}
	// CGNAT 100.64.0.0/10 and IPv4-mapped forms are not covered by IsPrivate.
	if v4 := ip.To4(); v4 != nil {
		if v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127 {
			return false
		}
	}
	return true
}

func newSafeHTTPClient() *http.Client {
	transport := &http.Transport{
		Proxy:               nil,
		DialContext:         safeWebhookDialContext,
		TLSHandshakeTimeout: 5 * time.Second,
		MaxIdleConns:        8,
		IdleConnTimeout:     30 * time.Second,
	}
	return &http.Client{
		Timeout:   10 * time.Second,
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func safeWebhookDialContext(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, err
	}
	for _, addr := range ips {
		if !isPublicIP(addr.IP) {
			continue
		}
		dialer := &net.Dialer{Timeout: 5 * time.Second}
		return dialer.DialContext(ctx, network, net.JoinHostPort(addr.IP.String(), port))
	}
	return nil, errors.New("no public address for webhook host")
}
