// Package model holds the messenger API wire types (request/response DTOs).
// It has no HTTP, SQL, or crypto dependencies.
package model

import "encoding/json"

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
	// Bot peer metadata for the chat-list row (1:1 only): whether the peer is
	// an active bot and its menu_button (e.g. a web_app entry point rendered
	// as a button on the right side of the conversation row).
	OtherIsBot      bool            `json:"other_is_bot"`
	OtherMenuButton json.RawMessage `json:"other_menu_button,omitempty"`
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

// ReactionUser is one person behind a reaction chip.
type ReactionUser struct {
	ID       string `json:"id"`
	Username string `json:"username"`
}

// ReactionSummary is one chip: an emoji, how many people chose it and whether
// the viewer is one of them (`mine` is viewer-specific).
type ReactionSummary struct {
	Emoji  string         `json:"emoji"`
	Count  int            `json:"count"`
	Mine   bool           `json:"mine"`
	Users  []ReactionUser `json:"users"`
	MineAt *string        `json:"mine_at,omitempty"`
}

// DeviceKeyResponse is one public identity key.
type DeviceKeyResponse struct {
	UserID    string `json:"user_id"`
	DeviceID  string `json:"device_id"`
	PublicKey string `json:"public_key"`
	Alg       string `json:"alg"`
	UpdatedAt string `json:"updated_at"`
}

// PutDeviceKeyRequest is the PUT body for publishing a device public key.
type PutDeviceKeyRequest struct {
	DeviceID  string `json:"device_id" binding:"required,min=1,max=128"`
	PublicKey string `json:"public_key" binding:"required,min=32,max=4096"`
	Alg       string `json:"alg" binding:"omitempty,oneof=p256-aesgcm"`
}

// NotesKeyResponse is the caller's wrapped notes key backup.
type NotesKeyResponse struct {
	Payload   *string `json:"payload"`
	UpdatedAt *string `json:"updated_at,omitempty"`
}

// PutNotesKeyRequest is the PUT body for saving a wrapped notes key backup.
type PutNotesKeyRequest struct {
	Payload string `json:"payload" binding:"required,max=8192"`
}
