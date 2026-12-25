// Package messenger implements the messenger domain: conversations (1:1,
// groups, personal notes), messages with client-side E2E encryption, read
// receipts, pinning, membership and group management. Extracted from the
// former api/handlers god package as part of the F1 sweep — the domain is
// self-contained (its own SQL, client-side E2E encryption layer, attachment
// validation, push delivery and WebSocket broadcast), so it lives as a leaf
// package next to socialpreview/translations/notifications and is wired into
// the router from routes.go.
package messenger

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/gomo6/backend/internal/httpx"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/bots"
	"github.com/gomo6/backend/internal/crypto"
	"github.com/gomo6/backend/internal/middleware"
	"github.com/gomo6/backend/internal/push"
	"github.com/gomo6/backend/internal/storage"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/redis/go-redis/v9"
)

var htmlTagRegex = regexp.MustCompile(`(?i)</?[a-z][a-z0-9]*(?:\s[^>]*)?>`)
var uuidRegex = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// isUUID checks if a string is a valid UUID format.
func isUUID(s string) bool {
	return uuidRegex.MatchString(s)
}

// notesContentMarker prefixes every stored message in the personal notes
// conversation ("Заметки"). Everything after the marker is a client-encrypted
// AES-256-GCM blob (see apps/web/src/utils/notesCrypto.ts). The server stores
// the blob verbatim and never attempts to decrypt it, so note plaintext never
// reaches the server.
const notesContentMarker = "e2enote1:"

// e2eContentMarker prefixes every stored message in a 1:1 conversation that
// opted into client-side E2E (encryption_mode = 'e2e'). Everything after the
// marker is opaque to the server: `e2e1:<alg>:<base64(iv || ciphertext)>`.
// See apps/web/src/utils/messengerCrypto.ts for the client implementation.
// The conversation id + sender id are bound as AAD, so a blob can never be
// replayed into another conversation or forged by another sender.
const e2eContentMarker = "e2e1:"

// E2E envelope versions / algorithms.
const (
	e2eEnvelopeVersion = 1
	e2eAlgP256AESGCM   = "p256-aesgcm"
)

// maxE2EContentLen caps an E2E ciphertext payload: base64 of up to ~4000 runes
// of plaintext plus nonce + GCM tag + envelope overhead, with slack.
const maxE2EContentLen = 24000

// Supported encryption modes for a conversation.
const (
	encryptionModeServer = "server"
	encryptionModeE2E    = "e2e"
)

// maxNotesContentLen caps the notes ciphertext payload: base64 of up to ~4000
// runes of plaintext plus the 12-byte nonce and GCM tag, with slack.
const maxNotesContentLen = 24000

// maxNotesMetaLen caps the client-encrypted notes metadata blob (pin/folder/tags).
// The plaintext JSON is tiny (a few short strings), so this is generous slack
// for the base64 + GCM overhead.
const maxNotesMetaLen = 4096

// ─── Types ──────────────────────────────────────────────────────────────────

// ConversationResponse is returned to the client for conversation list
type ConversationResponse struct {
	ID                  string  `json:"id"`
	LastMessageAt       *string `json:"last_message_at"`
	LastMessagePreview  *string `json:"last_message_preview"`
	LastMessageSenderID *string `json:"last_message_sender_id"`
	PinnedMessageID     *string `json:"pinned_message_id"`
	UpdatedAt           string  `json:"updated_at"`
	UnreadCount         int     `json:"unread_count"`
	LastReadAt          *string `json:"last_read_at"`
	IsMuted             bool    `json:"is_muted"`
	// Per-user chat-list pin state: pinned chats sort above unpinned ones, and
	// within the pinned group the newest pin (higher PinnedAt) comes first.
	IsPinned bool    `json:"is_pinned"`
	PinnedAt *string `json:"pinned_at,omitempty"`
	// 1:1 fields (null for groups)
	OtherUserID          *string `json:"other_user_id"`
	OtherUsername        *string `json:"other_username"`
	OtherDisplayName     *string `json:"other_display_name"`
	OtherNicknameEmojiID *string `json:"other_nickname_emoji_id"`
	OtherAvatarURL       *string `json:"other_avatar_url"`
	OtherAccountNum      *int    `json:"other_account_number"`
	OtherIsOnline        *bool   `json:"other_is_online"`
	OtherLastSeenAt      *string `json:"other_last_seen_at"`
	// The peer's read line in the 1:1 chat (their chat_members.last_read_at) —
	// lets the client show the real read status of my last message in the list.
	OtherLastReadAt      *string `json:"other_last_read_at"`
	OtherLastDeliveredAt *string `json:"other_last_delivered_at"`
	// BlockedByMe tells the UI to replace the composer with Telegram's
	// "unblock" panel. It is only ever true for the blocker: the blocked side
	// gets no flag (and no hint) — its peer simply looks offline.
	BlockedByMe bool `json:"blocked_by_me"`
	// PresenceHidden is true for BOTH sides of a blocked 1:1 pair: the peer's
	// presence is unavailable (it never leaks whether the block is mine or
	// theirs). The client keeps the last-seen value the server returned and
	// ignores live presence deltas for this chat.
	PresenceHidden bool `json:"presence_hidden"`
	// Group fields
	IsGroup     bool    `json:"is_group"`
	GroupName   *string `json:"group_name"`
	GroupAvatar *string `json:"group_avatar_url"`
	MemberCount int     `json:"member_count"`
	// Encryption mode: "server" (server-side AES-GCM at rest) or "e2e"
	// (opaque client ciphertext, the server never holds the key).
	EncryptionMode string `json:"encryption_mode"`
	// Notes: the personal self-chat (client-side E2E encrypted)
	IsNotes bool `json:"is_notes"`
}

// MessageEnc describes the client E2E envelope of a message. Version 0 (or a
// missing enc) means server-side encryption; version 1 means the opaque
// `e2e1:<alg>:...` client envelope.
type MessageEnc struct {
	V   int    `json:"v"`
	Alg string `json:"alg,omitempty"`
}

// MessageResponse is returned to the client
type MessageResponse struct {
	ID string `json:"id"`
	// EventID is serialized as a decimal string so JavaScript clients never lose precision on BIGINT cursors.
	EventID          string          `json:"event_id"`
	ConversationID   string          `json:"conversation_id"`
	SenderUserID     string          `json:"sender_user_id"`
	SenderUsername   string          `json:"sender_username,omitempty"`
	ParentMessageID  *string         `json:"parent_message_id"`
	Type             string          `json:"type"`
	Content          string          `json:"content"`
	Payload          json.RawMessage `json:"payload,omitempty"`
	Enc              *MessageEnc     `json:"enc,omitempty"`
	EncryptedContent string          `json:"-"` // not serialized to API, used for Redis broadcast
	IsEdited         bool            `json:"is_edited"`
	IsDeleted        bool            `json:"is_deleted"`
	EditedAt         *string         `json:"edited_at"`
	SentAt           string          `json:"sent_at"`
	ClientID         string          `json:"client_id"`
	Attachments      []Attachment    `json:"attachments,omitempty"`
	// NotesMeta is the client-side E2E-encrypted pin/folder/tags blob for the
	// personal notes self-chat. It is forwarded verbatim, never decrypted.
	NotesMeta *string `json:"notes_meta,omitempty"`
	// Reactions are the message's chips, aggregated per emoji and ordered by
	// popularity. `mine` is resolved for the viewer; realtime carries deltas.
	Reactions []ReactionSummary `json:"reactions,omitempty"`
	// VoiceListenedBy is who has played a voice note (the "unheard" dot is a
	// fact about a person: an incoming note until I play it, my own until the
	// peer does).
	VoiceListenedBy []string `json:"voice_listened_by,omitempty"`
}

// Attachment represents a file attached to a message
type Attachment struct {
	ID        string  `json:"id"`
	URL       string  `json:"url"`
	Type      string  `json:"type"`
	Name      string  `json:"name"`
	Size      int64   `json:"size"`
	Mime      string  `json:"mime"`
	Meta      *string `json:"meta,omitempty"`
	SortOrder int     `json:"sort_order"`
}

// SendMessageRequest is the POST body for sending a message. The content cap
// is enforced per-conversation in the handler: 4000 runes of plaintext for
// regular chats, up to maxNotesContentLen of client-encrypted ciphertext for
// the notes self-chat (which is larger because of base64 + GCM overhead).
type SendMessageRequest struct {
	Type            string            `json:"type" binding:"omitempty,oneof=text media voice gift share system sticker rich"`
	Content         string            `json:"content" binding:"max=40000"`
	Payload         json.RawMessage   `json:"payload"`
	ClientID        string            `json:"client_id" binding:"required"`
	ParentMessageID *string           `json:"parent_message_id"`
	Attachments     []AttachmentInput `json:"attachments"`
}

// AttachmentInput is the attachment data sent by the client
type AttachmentInput struct {
	URL       string  `json:"url" binding:"required"`
	Type      string  `json:"type" binding:"required,oneof=image video audio file"`
	Name      string  `json:"name" binding:"required"`
	Size      int64   `json:"size" binding:"required"`
	Mime      string  `json:"mime" binding:"required"`
	Meta      *string `json:"meta"`
	SortOrder int     `json:"sort_order"`
}

// EditMessageRequest is the PUT body for editing a message. Size is validated
// per-conversation in the handler (see SendMessageRequest).
type EditMessageRequest struct {
	Content string `json:"content" binding:"required,max=24000"`
}

// ToggleReactionRequest is the POST body for toggling a reaction.
type ToggleReactionRequest struct {
	Emoji string `json:"emoji" binding:"required,max=48"`
}

// UpdateNotesMetaRequest is the PUT body for updating a note's encrypted
// metadata (pin/folder/tags). Meta is the client-side E2E blob, stored verbatim.
type UpdateNotesMetaRequest struct {
	Meta string `json:"meta" binding:"required,max=4096"`
}

// MarkReadRequest is the POST body for marking messages as read
type MarkReadRequest struct {
	MessageID string `json:"message_id" binding:"required"`
}

// maxGroupSize caps how many members a group conversation can have.
// Enforced in CreateGroupConversation and AddGroupMembers.
const maxGroupSize = 100

// CreateGroupRequest is the POST body for creating a group chat
type CreateGroupRequest struct {
	Name      string   `json:"name" binding:"required,min=1,max=100"`
	MemberIDs []string `json:"member_ids" binding:"max=99"` // creator + 99 = maxGroupSize
}

// UpdateGroupRequest is the PUT body for updating a group chat
type UpdateGroupRequest struct {
	Name      *string `json:"name"`
	AvatarURL *string `json:"avatar_url"`
}

// AddMembersRequest is the POST body for adding members to a group
type AddMembersRequest struct {
	UserIDs []string `json:"user_ids" binding:"required,min=1"`
}

// GroupMemberResponse represents a member of a group
type GroupMemberResponse struct {
	UserID          string  `json:"user_id"`
	Username        string  `json:"username"`
	DisplayName     *string `json:"display_name"`
	NicknameEmojiID *string `json:"nickname_emoji_id"`
	AvatarURL       *string `json:"avatar_url"`
	Role            string  `json:"role"`
	JoinedAt        string  `json:"joined_at"`
	IsOnline        *bool   `json:"is_online"`
	LastSeenAt      *string `json:"last_seen_at"`
}

// ─── Handler ────────────────────────────────────────────────────────────────

// MessengerHandler handles all messenger REST endpoints.
// Content is encrypted at rest with AES-256-GCM (when MESSENGER_ENCRYPTION_KEY is set).
// Security: TLS in transit, encryption at rest, RLS on tables, plaintext-only content filter.
type MessengerHandler struct {
	db      *sql.DB
	hub     *websocket.Hub
	storage *storage.StorageClient
	push    *push.Service
	// redis backs the data-cache invalidation a block needs: profile/status
	// responses are cached per viewer, and a block flips several of them at
	// once. Nil disables invalidation (tests, Redis-less deployments).
	redis *redis.Client
	// botUpdates is the Bot API update queue (nil in unit tests / Bot API off).
	botUpdates *bots.Service
}

func NewMessengerHandler(db *sql.DB, hub *websocket.Hub) *MessengerHandler {
	return &MessengerHandler{db: db, hub: hub}
}

func (h *MessengerHandler) SetStorage(s *storage.StorageClient) { h.storage = s }
func (h *MessengerHandler) SetPushService(p *push.Service)      { h.push = p }
func (h *MessengerHandler) SetRedis(r *redis.Client)            { h.redis = r }

// ─── Helpers ────────────────────────────────────────────────────────────────

func getClaims(c *gin.Context) *auth.Claims {
	return httpx.AuthenticatedClaims(c)
}

func ensureAuth(c *gin.Context) *auth.Claims {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return nil
	}
	if required, _ := c.Get("messenger_tx_required"); required == true {
		if tx, ok := c.Value("messenger_tx").(*sql.Tx); !ok || tx == nil {
			httpx.ServerError(c, "missing request transaction", fmt.Errorf("messenger transaction is missing"))
			return nil
		}
	}
	return claims
}

// dbExecutor is implemented by both *sql.DB and *sql.Tx. Messenger handlers
// always use the request-scoped transaction when the route middleware provides one.
type dbExecutor interface {
	Exec(query string, args ...interface{}) (sql.Result, error)
	Query(query string, args ...interface{}) (*sql.Rows, error)
	QueryRow(query string, args ...interface{}) *sql.Row
}

func (h *MessengerHandler) dbFor(c *gin.Context) dbExecutor {
	if tx, ok := c.Value("messenger_tx").(*sql.Tx); ok && tx != nil {
		return tx
	}
	// Direct handler tests and legacy internal callers may still exercise a
	// handler without route middleware. Public messenger routes always set this
	// marker, making a missing transaction fail closed instead of silently using
	// a pooled connection without SET LOCAL.
	if required, _ := c.Get("messenger_tx_required"); required == true {
		return nil
	}
	return h.db
}

func queueAfterCommit(c *gin.Context, hook func()) {
	middleware.QueueMessengerAfterCommit(c, hook)
}

func (h *MessengerHandler) txFor(c *gin.Context) (*sql.Tx, bool, error) {
	if tx, ok := c.Value("messenger_tx").(*sql.Tx); ok && tx != nil {
		return tx, false, nil
	}
	if required, _ := c.Get("messenger_tx_required"); required == true {
		return nil, false, fmt.Errorf("messenger transaction is missing")
	}
	tx, err := h.db.BeginTx(c.Request.Context(), nil)
	return tx, true, err
}

// isMember checks if a user is a member of a conversation.
func (h *MessengerHandler) isMember(c *gin.Context, conversationID, userID string) (bool, error) {
	var ok bool
	err := h.dbFor(c).QueryRow(
		"SELECT EXISTS(SELECT 1 FROM chat_members WHERE conversation_id = $1 AND user_id = $2)",
		conversationID, userID,
	).Scan(&ok)
	return ok, err
}

// listConversationMemberIDs returns the user IDs of all members in a
// conversation for background WebSocket fan-out to messenger_user_<id> rooms.
// Best-effort: returns nil on any error or when the database is unavailable.
func (h *MessengerHandler) listConversationMemberIDs(conversationID string) []string {
	if h.db == nil || conversationID == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1*time.Second)
	defer cancel()
	rows, err := h.db.QueryContext(ctx,
		"SELECT user_id FROM chat_members WHERE conversation_id = $1",
		conversationID,
	)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil && id != "" {
			ids = append(ids, id)
		}
	}
	return ids
}

// areFriends reports whether two users have a confirmed friendship.
func (h *MessengerHandler) areFriends(c *gin.Context, user1, user2 string) (bool, error) {
	var ok bool
	err := h.dbFor(c).QueryRow(`
		SELECT EXISTS(
			SELECT 1 FROM friendships
			WHERE (user1_id = $1 AND user2_id = $2) OR (user1_id = $2 AND user2_id = $1)
		)`, user1, user2).Scan(&ok)
	return ok, err
}

// hasHTML checks if content contains HTML tags — we only allow plaintext.
// validateAudioMeta checks the metadata a voice note carries: the duration and
// the peaks the UI draws with. It is a pure function so the rules can be tested
// without a storage client.
func validateAudioMeta(meta string) error {
	// A voice note carries only what the UI needs to draw it: the duration and
	// the peaks. Validated so a client cannot store a megabyte of JSON in `meta`
	// and have every receiver parse it.
	if len(meta) > 4096 {
		return fmt.Errorf("audio metadata is too large")
	}
	var parsed struct {
		Duration float64 `json:"duration"`
		Waveform []int   `json:"waveform"`
		Voice    bool    `json:"voice"`
	}
	if err := json.Unmarshal([]byte(meta), &parsed); err != nil {
		return fmt.Errorf("invalid audio metadata")
	}
	if parsed.Duration < 0 || parsed.Duration > 600 {
		return fmt.Errorf("invalid audio duration")
	}
	if len(parsed.Waveform) > 128 {
		return fmt.Errorf("invalid audio waveform")
	}
	for _, peak := range parsed.Waveform {
		if peak < 0 || peak > 100 {
			return fmt.Errorf("invalid audio waveform")
		}
	}
	return nil
}

func hasHTML(s string) bool {
	return htmlTagRegex.MatchString(s)
}

// sanitizeContent validates and normalizes message content.
func sanitizeContent(s string) (string, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", fmt.Errorf("content cannot be empty")
	}
	if len([]rune(s)) > 4000 {
		return "", fmt.Errorf("content exceeds 4000 characters")
	}
	if hasHTML(s) {
		return "", fmt.Errorf("HTML content is not allowed")
	}
	return s, nil
}

// generateClientID creates a client-side idempotency key.
func GenerateClientID() string {
	return fmt.Sprintf("c%d", time.Now().UnixNano())
}

// normalizeMessageEnvelope ensures a message has a canonical Type and Payload.
// For legacy or token-encoded messages (__GIFT__:..., __SHARE__:...) or
// attachment-only messages, it populates Type and Payload so any client can
// inspect msg.Type + msg.Payload directly without regex-parsing msg.Content.
func normalizeMessageEnvelope(msg *MessageResponse) {
	if msg.IsDeleted {
		if msg.Type == "" {
			msg.Type = "text"
		}
		return
	}
	if strings.HasPrefix(msg.Content, "__GIFT__:") {
		parts := strings.SplitN(strings.TrimPrefix(msg.Content, "__GIFT__:"), ":", 3)
		if len(parts) == 3 {
			msg.Type = "gift"
			if len(msg.Payload) == 0 {
				b, _ := json.Marshal(map[string]string{
					"gift_id":   parts[0],
					"gift_name": parts[1],
					"image_url": parts[2],
				})
				msg.Payload = b
			}
		}
	} else if strings.HasPrefix(msg.Content, "__SHARE__:") {
		parts := strings.SplitN(strings.TrimPrefix(msg.Content, "__SHARE__:"), ":", 2)
		if len(parts) == 2 && (parts[0] == "thread" || parts[0] == "wall") {
			msg.Type = "share"
			if len(msg.Payload) == 0 {
				b, _ := json.Marshal(map[string]string{
					"target_type": parts[0],
					"target_id":   parts[1],
				})
				msg.Payload = b
			}
		}
	}

	if msg.Type == "" || msg.Type == "text" {
		if len(msg.Attachments) == 1 && msg.Attachments[0].Type == "audio" && msg.Attachments[0].Meta != nil {
			var meta struct {
				Voice bool `json:"voice"`
			}
			if json.Unmarshal([]byte(*msg.Attachments[0].Meta), &meta) == nil && meta.Voice {
				msg.Type = "voice"
			}
		}
		if (msg.Type == "" || msg.Type == "text") && len(msg.Attachments) > 0 && strings.TrimSpace(msg.Content) == "" {
			msg.Type = "media"
		}
	}
	if msg.Type == "" {
		msg.Type = "text"
	}
}

// setMessageEnc attaches the scanned envelope version to a message.
func setMessageEnc(msg *MessageResponse, encV sql.NullInt64, encAlg sql.NullString) {
	if encV.Valid && encV.Int64 > 0 {
		enc := &MessageEnc{V: int(encV.Int64)}
		if encAlg.Valid && encAlg.String != "" {
			enc.Alg = encAlg.String
		}
		msg.Enc = enc
	}
}

// decryptMessageContent decrypts a single message's content if encrypted.
// Tries the per-conversation key first, then falls back to the master key for
// legacy messages written before per-conversation encryption was introduced.
// If decryption fails, the ciphertext is replaced with a neutral placeholder
// so the encrypted blob is never returned to the client.
func decryptMessageContent(conversationID string, msg *MessageResponse) {
	if msg.Content == "" || msg.IsDeleted {
		normalizeMessageEnvelope(msg)
		return
	}
	decrypted, err := decryptContentForConversation(conversationID, msg.Content)
	if err == nil {
		msg.Content = decrypted
		normalizeMessageEnvelope(msg)
		return
	}
	decrypted, err = decryptContent(msg.Content)
	if err == nil {
		msg.Content = decrypted
		normalizeMessageEnvelope(msg)
		return
	}
	msg.Content = crypto.DecryptionFailedPlaceholder
	normalizeMessageEnvelope(msg)
}

// FindOrCreateConversation atomically finds or creates a regular 1:1
// conversation. The database function is deliberately called through the
// request-scoped executor so RLS and the user binding remain in force.
func (h *MessengerHandler) FindOrCreateConversation(c *gin.Context, user1, user2 string) (string, error) {
	var convID string
	if err := h.dbFor(c).QueryRow(
		"SELECT find_or_create_conversation($1, $2)", user1, user2,
	).Scan(&convID); err != nil {
		return "", fmt.Errorf("find_or_create_conversation: %w", err)
	}
	return convID, nil
}

// voicePreviewLabel returns the conversation-list label for a message that
// carries only a voice note: its content is blank, and a blank preview in the
// chat list reads like a bug.
// attachmentPreviewLabel is the chat-list preview for a message whose only
// content is its files (a caption, when present, wins). Without it an
// image-only message set the conversation preview to an empty string, so the
// chat list looked as if nothing had been sent.
func attachmentPreviewLabel(attachments []AttachmentInput) string {
	if len(attachments) == 0 {
		return ""
	}
	images, videos := 0, 0
	hasVoice, hasAudio, hasFile := false, false, false
	for _, att := range attachments {
		switch att.Type {
		case "image":
			images++
		case "video":
			videos++
		case "audio":
			isVoice := false
			if att.Meta != nil {
				var meta struct {
					Voice bool `json:"voice"`
				}
				if json.Unmarshal([]byte(*att.Meta), &meta) == nil && meta.Voice {
					isVoice = true
				}
			}
			if isVoice {
				hasVoice = true
			} else {
				hasAudio = true
			}
		default:
			hasFile = true
		}
	}
	switch {
	case images == len(attachments):
		if images == 1 {
			return "📷 Фото"
		}
		return fmt.Sprintf("📷 %d фото", images)
	case videos == len(attachments):
		if videos == 1 {
			return "🎬 Видео"
		}
		return fmt.Sprintf("🎬 %d видео", videos)
	case hasVoice && len(attachments) == 1:
		return "Голосовое сообщение"
	case hasAudio && len(attachments) == 1:
		return "🎵 Аудио"
	case hasFile && len(attachments) == 1:
		return "📎 Файл"
	default:
		return fmt.Sprintf("📎 %d файла", len(attachments))
	}
}

// truncatePreview truncates message content to 80 chars for conversation preview.
func truncatePreview(s string) string {
	if strings.HasPrefix(s, "__GIFT__") {
		return "Подарок"
	}
	if strings.HasPrefix(s, "__SHARE__") {
		return "Поделился записью"
	}
	runes := []rune(s)
	if len(runes) <= 80 {
		return s
	}
	return string(runes[:80])
}
