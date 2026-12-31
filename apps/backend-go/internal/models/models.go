package models

import (
	"database/sql/driver"
	"encoding/json"
	"errors"
	"time"
)

// JSONB type for PostgreSQL
type JSONB []interface{}

func (j JSONB) Value() (driver.Value, error) {
	return json.Marshal(j)
}

func (j *JSONB) Scan(value interface{}) error {
	if value == nil {
		*j = nil
		return nil
	}
	switch v := value.(type) {
	case []byte:
		return json.Unmarshal(v, j)
	case string:
		return json.Unmarshal([]byte(v), j)
	default:
		return errors.New("cannot scan into JSONB")
	}
}

// User with federation support
type User struct {
	ID                 string          `json:"id" db:"id"`
	PublicID           *int64          `json:"public_id,omitempty" db:"public_id"`
	Username           string          `json:"username" db:"username"`
	DisplayName        *string         `json:"display_name" db:"display_name"`
	NicknameEmojiID    *string         `json:"nickname_emoji_id,omitempty" db:"nickname_emoji_id"`
	Email              *string         `json:"email" db:"email"`
	Domain             string          `json:"domain" db:"domain"`
	AvatarURL          *string         `json:"avatar_url" db:"avatar_url"`
	AvatarAnimated     bool            `json:"avatar_animated" db:"avatar_animated"`
	BackgroundURL      *string         `json:"background_url,omitempty" db:"background_url"`
	BackgroundVariant  string          `json:"background_variant,omitempty" db:"background_variant"`
	ThemeEnabled       bool            `json:"theme_enabled,omitempty" db:"theme_enabled"`
	ThemeTokens        json.RawMessage `json:"theme_tokens,omitempty" db:"theme_tokens"`
	Bio                *string         `json:"bio" db:"bio"`
	BioJSON            json.RawMessage `json:"bio_json,omitempty" db:"bio_json"`
	BioAttachments     json.RawMessage `json:"bio_attachments,omitempty" db:"bio_attachments"`
	Flair              *string         `json:"flair" db:"flair"`
	Pronouns           *string         `json:"pronouns" db:"pronouns"`
	Aura               *float64        `json:"aura" db:"aura"`
	Drops              *int            `json:"drops" db:"drops"`
	WalletAddress      string          `json:"wallet_address" db:"wallet_address"`
	PostCount          *int            `json:"post_count" db:"post_count"`
	ThreadCount        *int            `json:"thread_count" db:"thread_count"`
	WallPostCount      *int            `json:"wall_post_count" db:"wall_post_count"`
	CommentCount       *int            `json:"comment_count" db:"comment_count"`
	LikesReceivedCount *int            `json:"likes_received_count" db:"likes_received_count"`
	LikesGivenCount    *int            `json:"likes_given_count" db:"likes_given_count"`
	ViewsReceivedCount *int            `json:"views_received_count" db:"views_received_count"`
	IsOnline           bool            `json:"is_online" db:"is_online"`
	LastSeen           *time.Time      `json:"last_seen,omitempty" db:"last_seen_at"`
	CreatedAt          time.Time       `json:"created_at" db:"created_at"`
	IsRemote           bool            `json:"is_remote" db:"is_remote"`
	IsAnonymous        bool            `json:"is_anonymous" db:"is_anonymous"`
	// Official notification account: messenger cut off, login via admin panel only.
	IsService bool `json:"is_service,omitempty" db:"is_service"`
	// ContentHidden is true when the profile owner blocked the viewer. The
	// payload is then an empty shell (identity only, presence collapsed to
	// «был(а) давно», every counter/visual stripped). The flag is deliberately
	// neutral: it never says «blocked», so the viewer cannot tell a block from
	// a wiped account.
	ContentHidden bool `json:"content_hidden,omitempty" db:"-"`
	// BlockedByMe is the viewer's own block of this profile. It only drives the
	// «Разблокировать» affordance; it never hides anything from the viewer.
	BlockedByMe bool `json:"blocked_by_me,omitempty" db:"-"`
	// PresenceHidden is true when the owner's online-status audience hides
	// presence from this viewer (or the profile itself is hidden/blocked).
	// The dot on the avatar must then not render at all — even gray — so the
	// viewer cannot infer activity or read last_seen.
	PresenceHidden bool `json:"presence_hidden,omitempty" db:"-"`
}

// Board (local boards)
type Board struct {
	ID               string     `json:"id" db:"id"`
	Slug             string     `json:"slug" db:"slug"`
	Name             string     `json:"name" db:"name"`
	Description      *string    `json:"description" db:"description"`
	IsGomosub        bool       `json:"is_gomosub" db:"is_gomosub"`
	IsRulesBoard     bool       `json:"is_rules_board" db:"is_rules_board"`
	OwnerID          *string    `json:"owner_id" db:"owner_id"`
	Visibility       string     `json:"visibility" db:"visibility"`
	GomosubAvatarURL *string    `json:"gomosub_avatar_url" db:"gomosub_avatar_url"`
	CoverImageURL    *string    `json:"cover_image_url" db:"cover_image_url"`
	GomosubTags      JSONB      `json:"gomosub_tags" db:"gomosub_tags"`
	RulesMarkdown    *string    `json:"rules_markdown" db:"rules_markdown"`
	RulesUpdatedAt   *time.Time `json:"rules_updated_at" db:"rules_updated_at"`
	CreatedAt        time.Time  `json:"created_at" db:"created_at"`
}

// GomoSub (global communities)
type GomoSub struct {
	ID            string    `json:"id" db:"id"`
	Slug          string    `json:"slug" db:"slug"`
	Name          string    `json:"name" db:"name"`
	Description   *string   `json:"description" db:"description"`
	ServerDomain  string    `json:"server_domain" db:"server_domain"`
	OwnerID       string    `json:"owner_id" db:"owner_id"`
	AvatarURL     *string   `json:"avatar_url" db:"avatar_url"`
	CoverImageURL *string   `json:"cover_image_url" db:"cover_image_url"`
	Tags          JSONB     `json:"tags" db:"tags"`
	IsRemote      bool      `json:"is_remote" db:"is_remote"`
	CreatedAt     time.Time `json:"created_at" db:"created_at"`
}

// Channel represents a text channel within a gomosub.
type Channel struct {
	ID          string    `json:"id" db:"id"`
	BoardID     string    `json:"board_id" db:"board_id"`
	Slug        string    `json:"slug" db:"slug"`
	Name        string    `json:"name" db:"name"`
	Description *string   `json:"description" db:"description"`
	Category    *string   `json:"category" db:"category"`
	SortOrder   int       `json:"sort_order" db:"sort_order"`
	IsPrivate   bool      `json:"is_private" db:"is_private"`
	CreatedAt   time.Time `json:"created_at" db:"created_at"`
}

// GomoSubRole represents a custom role within a gomosub.
type GomoSubRole struct {
	ID          string          `json:"id" db:"id"`
	BoardID     string          `json:"board_id" db:"board_id"`
	Name        string          `json:"name" db:"name"`
	Color       string          `json:"color" db:"color"`
	Position    int             `json:"position" db:"position"`
	Permissions json.RawMessage `json:"permissions" db:"permissions"`
	CreatedAt   time.Time       `json:"created_at" db:"created_at"`
}

// ChannelPermission represents a role's access to a specific channel.
type ChannelPermission struct {
	ID        string `json:"id" db:"id"`
	ChannelID string `json:"channel_id" db:"channel_id"`
	RoleID    string `json:"role_id" db:"role_id"`
	CanRead   bool   `json:"can_read" db:"can_read"`
	CanWrite  bool   `json:"can_write" db:"can_write"`
}

// Thread with federation support
type Thread struct {
	ID           string          `json:"id" db:"id"`
	BoardID      string          `json:"board_id" db:"board_id"`
	ChannelID    *string         `json:"channel_id,omitempty" db:"channel_id"`
	UserID       *string         `json:"user_id" db:"user_id"`
	Title        string          `json:"title" db:"title"`
	Content      string          `json:"content" db:"content"`
	ContentJSON  json.RawMessage `json:"content_json" db:"content_json"`
	ImageURL     *string         `json:"image_url" db:"image_url"`
	ImageURLs    JSONB           `json:"image_urls" db:"image_urls"`
	Attachments  JSONB           `json:"attachments" db:"attachments"` // Added for full attachment support
	PostCount    int             `json:"post_count" db:"post_count"`
	ServerDomain string          `json:"server_domain" db:"server_domain"`
	CreatedAt    time.Time       `json:"created_at" db:"created_at"`
	UpdatedAt    time.Time       `json:"updated_at" db:"updated_at"`
	IsRemote     bool            `json:"is_remote" db:"is_remote"`
}

// ThreadWithBoards extends Thread with board information for frontend compatibility
type ThreadWithBoards struct {
	ID              string          `json:"id" db:"id"`
	PublicID        *int64          `json:"public_id,omitempty" db:"public_id"`
	BoardID         string          `json:"board_id" db:"board_id"`
	ChannelID       *string         `json:"channel_id,omitempty" db:"channel_id"`
	UserID          *string         `json:"user_id" db:"user_id"`
	Title           string          `json:"title" db:"title"`
	Content         string          `json:"content" db:"content"`
	ContentJSON     json.RawMessage `json:"content_json" db:"content_json"`
	ImageURL        *string         `json:"image_url" db:"image_url"`
	ImageURLs       JSONB           `json:"image_urls" db:"image_urls"`
	Attachments     JSONB           `json:"attachments" db:"attachments"` // Added for full attachment support
	Tags            json.RawMessage `json:"tags" db:"tags"`
	PostCount       int             `json:"post_count" db:"post_count"`
	ViewsCount      int64           `json:"views_count" db:"views_count"`
	ServerDomain    string          `json:"server_domain" db:"server_domain"`
	CreatedAt       time.Time       `json:"created_at" db:"created_at"`
	UpdatedAt       time.Time       `json:"updated_at" db:"updated_at"`
	IsRemote        bool            `json:"is_remote" db:"is_remote"`
	Username        string          `json:"username"`
	UserPublicID    *int64          `json:"user_public_id,omitempty"`
	DisplayName     *string         `json:"display_name"`
	NicknameEmojiID *string         `json:"nickname_emoji_id"`
	AvatarURL       *string         `json:"avatar_url"`
	IsAnonymous     bool            `json:"is_anonymous"`
	Boards          BoardInfo       `json:"boards"`
}

type BoardInfo struct {
	Slug         string `json:"slug"`
	Name         string `json:"name"`
	IsGomosub    bool   `json:"is_gomosub"`
	IsRulesBoard bool   `json:"is_rules_board"`
}

// Post with federation support
type Post struct {
	ID                 string          `json:"id" db:"id"`
	ThreadID           string          `json:"thread_id" db:"thread_id"`
	UserID             *string         `json:"user_id" db:"user_id"`
	Content            string          `json:"content" db:"content"`
	ContentJSON        json.RawMessage `json:"content_json" db:"content_json"`
	ImageURL           *string         `json:"image_url" db:"image_url"`
	ImageURLs          JSONB           `json:"image_urls" db:"image_urls"`
	Attachments        JSONB           `json:"attachments" db:"attachments"`
	ReplyTo            *string         `json:"reply_to" db:"reply_to"`
	IsPrivate          bool            `json:"is_private" db:"is_private"`
	PrivateRecipientID *string         `json:"private_recipient_id" db:"private_recipient_id"`
	ServerDomain       string          `json:"server_domain" db:"server_domain"`
	CreatedAt          time.Time       `json:"created_at" db:"created_at"`
	IsRemote           bool            `json:"is_remote" db:"is_remote"`
	Username           string          `json:"username"`
	// Public number of the author (the users line), so a thread comment can link
	// /profile/<n> even though the posts line itself is not numbered.
	UserPublicID    *int64  `json:"user_public_id,omitempty"`
	NicknameEmojiID *string `json:"nickname_emoji_id,omitempty"`
	AvatarURL       *string `json:"avatar_url"`
}

// PostLike
type PostLike struct {
	ID        string    `json:"id" db:"id"`
	PostID    string    `json:"post_id" db:"post_id"`
	UserID    string    `json:"user_id" db:"user_id"`
	CreatedAt time.Time `json:"created_at" db:"created_at"`
}

// ThreadLike
type ThreadLike struct {
	ID        string    `json:"id" db:"id"`
	ThreadID  string    `json:"thread_id" db:"thread_id"`
	UserID    string    `json:"user_id" db:"user_id"`
	CreatedAt time.Time `json:"created_at" db:"created_at"`
}

// Notification
type Notification struct {
	ID                   string  `json:"id" db:"id"`
	UserID               string  `json:"user_id" db:"user_id"`
	Type                 string  `json:"type" db:"type"`
	Title                string  `json:"title" db:"title"`
	Message              string  `json:"message" db:"message"`
	RelatedThreadID      *string `json:"related_thread_id" db:"related_thread_id"`
	RelatedPostID        *string `json:"related_post_id" db:"related_post_id"`
	RelatedUserID        *string `json:"related_user_id" db:"related_user_id"`
	RelatedWallPostID    *string `json:"related_wall_post_id" db:"related_wall_post_id"`
	RelatedWallCommentID *string `json:"related_wall_comment_id" db:"related_wall_comment_id"`
	RelatedWallUserID    *string `json:"related_wall_user_id" db:"related_wall_user_id"`
	RelatedWallPostIDs   JSONB   `json:"related_wall_post_ids" db:"related_wall_post_ids"`
	// Human-readable numbers resolved at read time (see NotificationsHandler):
	// the client builds /profile/<n> and /thread/<n> links from these instead of
	// the UUIDs above. Nil when the target row no longer exists.
	RelatedUserPublicID     *int64          `json:"related_user_public_id,omitempty"`
	RelatedThreadPublicID   *int64          `json:"related_thread_public_id,omitempty"`
	RelatedWallPostPublicID *int64          `json:"related_wall_post_public_id,omitempty"`
	RelatedWallUserPublicID *int64          `json:"related_wall_user_public_id,omitempty"`
	IsRead                  bool            `json:"is_read" db:"is_read"`
	GroupCount              int             `json:"group_count" db:"group_count"`
	Params                  json.RawMessage `json:"params,omitempty" db:"params"`
	CreatedAt               *time.Time      `json:"created_at" db:"created_at"`
}

// NotificationParams carries the structured, language-neutral data the frontend
// needs to render a notification in the viewer's language. The title/message
// columns are kept for legacy rows; new rows store display data here instead of
// baking Russian text into the DB.
type NotificationParams struct {
	// Actor is the username of the acting user (the leading @handle). Empty for
	// system-generated notifications and set to the anonymous marker for
	// anonymous gifts (see Anonymous).
	Actor string `json:"actor,omitempty"`
	// Anonymous marks the actor as anonymous (used for gift_received).
	Anonymous bool `json:"anonymous,omitempty"`
	// GiftName is the localized-in-DB gift catalog name for gift_received.
	GiftName string `json:"gift_name,omitempty"`
	// Count is the number of liked wall posts in a wall_post_like burst group.
	Count int `json:"count,omitempty"`
	// Downvote marks a like/wall_post_like notification produced by a
	// negative vote, so the client renders «даунвоутнул(а)» and its own icon.
	Downvote bool `json:"downvote,omitempty"`
	// GroupKey is the achievements group key for achievement_unlock/award_granted.
	GroupKey string `json:"group_key,omitempty"`
	// Level is the unlocked level for achievement_unlock (1 for awards).
	Level int `json:"level,omitempty"`
	// AwardKey is the hand-granted award key for award_granted.
	AwardKey string `json:"award_key,omitempty"`
	// AwardTitle is the award's display title at grant time, so the frontend
	// does not need an i18n key for admin-created awards (which have none).
	AwardTitle string `json:"award_title,omitempty"`
	// Reason is the grant/revoke reason shown for award_granted/award_revoked.
	Reason string `json:"reason,omitempty"`
	// RequestID is the pending friend_requests row id carried by friend_request
	// notifications so the notification row can offer Accept / Decline buttons
	// without an extra lookup.
	RequestID string `json:"request_id,omitempty"`
	// Badge fields for badge_granted: the rich WPD-style notification card
	// renders the badge face, title, description and permanent perks without
	// an extra catalogue fetch.
	BadgeKey         string                 `json:"badge_key,omitempty"`
	BadgeTitle       string                 `json:"badge_title,omitempty"`
	BadgeDescription string                 `json:"badge_description,omitempty"`
	BadgeIcon        string                 `json:"badge_icon,omitempty"`
	BadgeImageURL    string                 `json:"badge_image_url,omitempty"`
	Perks            map[string]interface{} `json:"perks,omitempty"`
	BadgeAuto        bool                   `json:"badge_auto,omitempty"`
}

// Achievement — multi-level grouped achievement definition.
// Each row represents one achievement group (e.g., "posting", "threads").
// The "levels" JSONB column defines thresholds, names, rarities per level.
type Achievement struct {
	ID              string           `json:"id" db:"id"`
	GroupKey        *string          `json:"group_key" db:"group_key"`
	Title           *string          `json:"title" db:"title"`
	Name            string           `json:"name" db:"name"`
	Description     string           `json:"description" db:"description"`
	Category        string           `json:"category" db:"category"`
	Icon            *string          `json:"icon" db:"icon"`
	Rarity          *string          `json:"rarity" db:"rarity"`
	AchievementType *string          `json:"achievement_type" db:"achievement_type"`
	Hidden          bool             `json:"hidden" db:"hidden"`
	SortOrder       *int             `json:"sort_order" db:"sort_order"`
	Levels          *json.RawMessage `json:"levels" db:"levels"`
	CreatedAt       *time.Time       `json:"created_at" db:"created_at"`
}

// UserAchievement — tracks a user's progress in one achievement group.
type UserAchievement struct {
	ID              string     `json:"id" db:"id"`
	UserID          string     `json:"user_id" db:"user_id"`
	AchievementID   string     `json:"achievement_id" db:"achievement_id"`
	CurrentLevel    int        `json:"current_level" db:"current_level"`
	ProgressCurrent *int       `json:"progress_current" db:"progress_current"`
	ProgressTarget  *int       `json:"progress_target" db:"progress_target"`
	UnlockedAt      *time.Time `json:"unlocked_at" db:"unlocked_at"`
	IsPinned        bool       `json:"is_pinned" db:"is_pinned"`
	PinnedOrder     *int       `json:"pinned_order" db:"pinned_order"`
}

// Federation server info
type ServerInfo struct {
	Domain   string    `json:"domain"`
	Name     string    `json:"name"`
	Version  string    `json:"version"`
	LastSeen time.Time `json:"last_seen"`
	IsOnline bool      `json:"is_online"`
}

// Federation request/response types
type FederationAuth struct {
	Timestamp int64  `json:"timestamp"`
	Domain    string `json:"domain"`
	Signature string `json:"signature"`
}

type APIResponse struct {
	Success    bool        `json:"success"`
	Data       interface{} `json:"data,omitempty"`
	Error      *string     `json:"error,omitempty"`
	Code       *string     `json:"code,omitempty"`
	Params     interface{} `json:"params,omitempty"`
	Count      *int        `json:"count,omitempty"`
	NextCursor *string     `json:"next_cursor,omitempty"`
	HasMore    *bool       `json:"has_more,omitempty"`
}

// SuccessResponse builds a successful APIResponse.
func SuccessResponse(data interface{}) APIResponse {
	return APIResponse{Success: true, Data: data}
}

// SuccessResponseWithCount builds a successful response with a Count field.
func SuccessResponseWithCount(data interface{}, count int) APIResponse {
	return APIResponse{Success: true, Data: data, Count: &count}
}

// ErrorResponse builds an error APIResponse.
func ErrorResponse(err string) APIResponse {
	return APIResponse{Success: false, Error: &err}
}

// Request types for API
// Poll types for thread creation
type PollOption struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

type PollRequest struct {
	Question        string       `json:"question"`
	Options         []PollOption `json:"options"`
	AllowMultiple   bool         `json:"allow_multiple"`
	ShowResults     bool         `json:"show_results"`
	AllowChangeVote bool         `json:"allow_change_vote"`
}

type CreateThreadRequest struct {
	BoardID string `json:"board_id"`
	// Global topics have no board and no section — placement is free, topic
	// tags are the optional organising layer.
	ChannelID         *string         `json:"channel_id,omitempty"`
	Title             string          `json:"title"`
	Content           string          `json:"content"`
	ContentJSON       json.RawMessage `json:"content_json,omitempty"`
	ImageURLs         []string        `json:"image_urls"`
	Attachments       JSONB           `json:"attachments,omitempty"` // Added for full attachment support
	Tags              []string        `json:"tags,omitempty"`
	Poll              *PollRequest    `json:"poll,omitempty"`
	BoardServerDomain string          `json:"board_server_domain,omitempty"`
}

type CreatePostRequest struct {
	ThreadID           string          `json:"thread_id"`
	Content            string          `json:"content"`
	ContentJSON        json.RawMessage `json:"content_json,omitempty"`
	ImageURLs          []string        `json:"image_urls"`
	Attachments        JSONB           `json:"attachments,omitempty"`
	ReplyTo            *string         `json:"reply_to,omitempty"`
	IsPrivate          bool            `json:"is_private"`
	PrivateRecipientID *string         `json:"private_recipient_id,omitempty"`
	ThreadServerDomain string          `json:"thread_server_domain,omitempty"`
}

type RegisterRequest struct {
	Username       string  `json:"username"`
	DisplayName    *string `json:"display_name,omitempty"`
	Email          *string `json:"email,omitempty"`
	Password       string  `json:"password"`
	Website        string  `json:"website,omitempty"`               // Honeypot field — must be empty
	TurnstileToken string  `json:"cf_turnstile_response,omitempty"` // Cloudflare Turnstile token
	// Cookieless API clients: echo raw tokens in the JSON body. Browsers must
	// leave this false — the refresh token stays in the HttpOnly cookie only.
	IncludeTokens bool `json:"include_tokens,omitempty"`
}

type LoginRequest struct {
	Username       string `json:"username"`
	Email          string `json:"email"` // backward compat: old frontend sends email
	Password       string `json:"password"`
	TurnstileToken string `json:"cf_turnstile_response,omitempty"` // Cloudflare Turnstile token
}

// GomosubInvite — invite link for private gomosubs
type GomosubInvite struct {
	ID          string     `json:"id" db:"id"`
	BoardID     string     `json:"board_id" db:"board_id"`
	Code        string     `json:"code" db:"code"`
	CreatedBy   string     `json:"created_by" db:"created_by"`
	MaxUses     int        `json:"max_uses" db:"max_uses"`
	CurrentUses int        `json:"current_uses" db:"current_uses"`
	ExpiresAt   *time.Time `json:"expires_at,omitempty" db:"expires_at"`
	CreatedAt   time.Time  `json:"created_at" db:"created_at"`
	IsActive    bool       `json:"is_active" db:"is_active"`
}

// GiftCatalog — admin-managed gift definitions
type GiftCatalog struct {
	ID           string    `json:"id" db:"id"`
	Name         string    `json:"name" db:"name"`
	Description  *string   `json:"description" db:"description"`
	ImageURL     string    `json:"image_url" db:"image_url"`
	Price        int       `json:"price" db:"price"`
	Category     string    `json:"category" db:"category"`
	IsActive     bool      `json:"is_active" db:"is_active"`
	IsLimited    bool      `json:"is_limited" db:"is_limited"`
	MaxQuantity  *int      `json:"max_quantity,omitempty" db:"max_quantity"`
	SoldCount    int       `json:"sold_count" db:"sold_count"`
	SortOrder    int       `json:"sort_order" db:"sort_order"`
	IsUpgradable bool      `json:"is_upgradable" db:"is_upgradable"`
	UpgradeCost  *int      `json:"upgrade_cost,omitempty" db:"upgrade_cost"`
	CreatedAt    time.Time `json:"created_at" db:"created_at"`
	UpdatedAt    time.Time `json:"updated_at" db:"updated_at"`
}

// GiftBackdrop — a global upgraded-gift background palette. The upgrade rolls
// one of these (weighted by weight) instead of a per-gift background image.
type GiftBackdrop struct {
	ID           string `json:"id,omitempty"`
	Name         string `json:"name"`
	CenterColor  string `json:"center_color"`
	EdgeColor    string `json:"edge_color"`
	PatternColor string `json:"pattern_color"`
	TextColor    string `json:"text_color"`
	Weight       int    `json:"weight,omitempty"`
}

// UserGift — a gift sent from one user to another
type UserGift struct {
	ID          string    `json:"id" db:"id"`
	GiftID      string    `json:"gift_id" db:"gift_id"`
	SenderID    *string   `json:"sender_id" db:"sender_id"`
	RecipientID string    `json:"recipient_id" db:"recipient_id"`
	Message     *string   `json:"message" db:"message"`
	IsAnonymous bool      `json:"is_anonymous" db:"is_anonymous"`
	CreatedAt   time.Time `json:"created_at" db:"created_at"`
	// Showcase preferences chosen by the recipient.
	IsPinned   bool       `json:"is_pinned" db:"is_pinned"`
	PinnedAt   *time.Time `json:"pinned_at,omitempty" db:"pinned_at"`
	InNickname bool       `json:"in_nickname" db:"in_nickname"`
	// Upgrade fields
	IsUpgraded        bool       `json:"is_upgraded" db:"is_upgraded"`
	GiftLayerID       *string    `json:"gift_layer_id,omitempty" db:"gift_layer_id"`
	BackgroundLayerID *string    `json:"background_layer_id,omitempty" db:"background_layer_id"`
	SymbolLayerID     *string    `json:"symbol_layer_id,omitempty" db:"symbol_layer_id"`
	UpgradedAt        *time.Time `json:"upgraded_at,omitempty" db:"upgraded_at"`
	// Layer image URLs (joined)
	GiftLayerName           *string `json:"gift_layer_name,omitempty" db:"gift_layer_name"`
	GiftLayerImageURL       *string `json:"gift_layer_image_url,omitempty" db:"gift_layer_image_url"`
	BackgroundLayerImageURL *string `json:"background_layer_image_url,omitempty" db:"background_layer_image_url"`
	SymbolLayerImageURL     *string `json:"symbol_layer_image_url,omitempty" db:"symbol_layer_image_url"`
	// Backdrop palette chosen on upgrade (global 5-colour set).
	BackdropID *string       `json:"backdrop_id,omitempty" db:"backdrop_id"`
	Backdrop   *GiftBackdrop `json:"backdrop,omitempty" db:"-"`
	// Layer rarity percentages
	GiftLayerRarity       *int `json:"gift_layer_rarity,omitempty" db:"gift_layer_rarity"`
	BackgroundLayerRarity *int `json:"background_layer_rarity,omitempty" db:"background_layer_rarity"`
	SymbolLayerRarity     *int `json:"symbol_layer_rarity,omitempty" db:"symbol_layer_rarity"`
	// Joined fields from gift_catalog
	GiftName     *string `json:"gift_name,omitempty" db:"gift_name"`
	GiftImageURL *string `json:"gift_image_url,omitempty" db:"gift_image_url"`
	GiftPrice    *int    `json:"gift_price,omitempty" db:"gift_price"`
	// Catalog upgrade info
	IsGiftUpgradable *bool `json:"is_gift_upgradable,omitempty" db:"is_gift_upgradable"`
	GiftUpgradeCost  *int  `json:"gift_upgrade_cost,omitempty" db:"gift_upgrade_cost"`
	// Joined field from users (sender)
	SenderUsername  *string `json:"sender_username,omitempty" db:"sender_username"`
	SenderAvatarURL *string `json:"sender_avatar_url,omitempty" db:"sender_avatar_url"`
	// Joined fields from users (recipient) — filled by the single-gift endpoint
	// so gift chat cards can name/avatar the recipient without extra requests.
	RecipientUsername    *string `json:"recipient_username,omitempty" db:"recipient_username"`
	RecipientDisplayName *string `json:"recipient_display_name,omitempty" db:"recipient_display_name"`
	RecipientAvatarURL   *string `json:"recipient_avatar_url,omitempty" db:"recipient_avatar_url"`
}

// SendGiftRequest — request body for sending a gift
type SendGiftRequest struct {
	GiftID      string  `json:"gift_id" binding:"required"`
	RecipientID string  `json:"recipient_id" binding:"required"`
	Message     *string `json:"message"`
	IsAnonymous bool    `json:"is_anonymous"`
}

// DropsTransaction — ledger entry for drops balance changes
type DropsTransaction struct {
	ID            string    `json:"id" db:"id"`
	UserID        string    `json:"user_id" db:"user_id"`
	Currency      string    `json:"currency" db:"currency"`
	Type          string    `json:"type" db:"type"`
	Amount        int       `json:"amount" db:"amount"`
	BalanceAfter  int       `json:"balance_after" db:"balance_after"`
	ReferenceID   *string   `json:"reference_id,omitempty" db:"reference_id"`
	ReferenceType *string   `json:"reference_type,omitempty" db:"reference_type"`
	Description   *string   `json:"description,omitempty" db:"description"`
	Blockchain    *string   `json:"blockchain,omitempty" db:"blockchain"`
	TxHash        *string   `json:"tx_hash,omitempty" db:"tx_hash"`
	CreatedAt     time.Time `json:"created_at" db:"created_at"`
}

// Bot — service account with API token
type Bot struct {
	ID          string    `json:"id"`
	OwnerID     string    `json:"owner_id"`
	UserID      string    `json:"user_id"`
	Username    string    `json:"username"`
	DisplayName *string   `json:"display_name"`
	Description *string   `json:"description"`
	IsActive    bool      `json:"is_active"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type CreateBotRequest struct {
	Username    string  `json:"username" binding:"required"`
	DisplayName *string `json:"display_name"`
	Description *string `json:"description"`
}

type BotWithToken struct {
	Bot
	Token string `json:"token"`
}

// TransferDropsRequest — request body for transferring drops between users
type TransferDropsRequest struct {
	RecipientUsername *string `json:"recipient_username"`
	RecipientAddress  *string `json:"recipient_address"`
	Amount            int     `json:"amount" binding:"required,min=1"`
	Description       *string `json:"description"`
}

// WalletInfo — wallet address and currency balances
type WalletInfo struct {
	Address string `json:"address"`
	Balance int    `json:"balance"`
	Drops   int    `json:"drops"`
}

// TransferResult — response after a successful transfer
type TransferResult struct {
	TransactionID string `json:"transaction_id"`
	Amount        int    `json:"amount"`
	Recipient     string `json:"recipient_username"`
	BalanceAfter  int    `json:"balance_after"`
}

// UserSearchResult — user summary for search autocomplete
type UserSearchResult struct {
	ID            string  `json:"id"`
	Username      string  `json:"username"`
	DisplayName   *string `json:"display_name"`
	AvatarURL     *string `json:"avatar_url"`
	WalletAddress string  `json:"wallet_address"`
}

// FriendRequest — a friend request from one user to another
type FriendRequest struct {
	ID         string    `json:"id" db:"id"`
	SenderID   string    `json:"sender_id" db:"sender_id"`
	ReceiverID string    `json:"receiver_id" db:"receiver_id"`
	Status     string    `json:"status" db:"status"` // pending, accepted, rejected
	CreatedAt  time.Time `json:"created_at" db:"created_at"`
	UpdatedAt  time.Time `json:"updated_at" db:"updated_at"`
}

// Friendship — a confirmed friendship between two users
type Friendship struct {
	ID        string    `json:"id" db:"id"`
	User1ID   string    `json:"user1_id" db:"user1_id"`
	User2ID   string    `json:"user2_id" db:"user2_id"`
	CreatedAt time.Time `json:"created_at" db:"created_at"`
}

// SocialCounts — per-profile social graph counters. A nil counter means the
// owner's privacy audience hides that list from the viewer.
type SocialCounts struct {
	Subscribers   *int `json:"subscribers"`
	Subscriptions *int `json:"subscriptions"`
	Friends       *int `json:"friends"`
}

// FriendRequestResponse — friend request with sender info
type FriendRequestResponse struct {
	ID                    string  `json:"id"`
	Status                string  `json:"status"`
	CreatedAt             string  `json:"created_at"`
	SenderID              string  `json:"sender_id"`
	SenderPublicID        *int64  `json:"sender_public_id,omitempty"`
	SenderUsername        string  `json:"sender_username"`
	SenderAvatarURL       *string `json:"sender_avatar_url"`
	SenderDisplayName     *string `json:"sender_display_name"`
	SenderNicknameEmojiID *string `json:"sender_nickname_emoji_id"`
	ReceiverID            string  `json:"receiver_id"`
} // FriendResponse — a friend with user info
type FriendResponse struct {
	FriendshipID    string  `json:"friendship_id"`
	UserID          string  `json:"user_id"`
	PublicID        *int64  `json:"public_id,omitempty"`
	Username        string  `json:"username"`
	DisplayName     *string `json:"display_name"`
	NicknameEmojiID *string `json:"nickname_emoji_id"`
	AvatarURL       *string `json:"avatar_url"`
	IsOnline        bool    `json:"is_online"`
}

// SendFriendRequest — request body for sending a friend request
type SendFriendRequest struct {
	UserID string `json:"user_id" binding:"required"`
}

// FriendRequestItem — one pending friend request as seen by its participant.
// UserID is the other side (the sender for an incoming request, the receiver
// for an outgoing one).
type FriendRequestItem struct {
	ID              string  `json:"id"`
	UserID          string  `json:"user_id"`
	PublicID        *int64  `json:"public_id,omitempty"`
	Username        string  `json:"username"`
	DisplayName     *string `json:"display_name"`
	NicknameEmojiID *string `json:"nickname_emoji_id"`
	AvatarURL       *string `json:"avatar_url"`
	IsOnline        bool    `json:"is_online"`
	CreatedAt       string  `json:"created_at"`
}

// Subscription — a one-directional follow relationship: subscriber_id follows
// target_id. It is independent of friendship.
type Subscription struct {
	ID           string    `json:"id" db:"id"`
	SubscriberID string    `json:"subscriber_id" db:"subscriber_id"`
	TargetID     string    `json:"target_id" db:"target_id"`
	CreatedAt    time.Time `json:"created_at" db:"created_at"`
}

// SubscriptionUser — a user in a subscriber/subscription list. IsFriend marks a
// confirmed friend so the UI can badge shared rows without a second request.
type SubscriptionUser struct {
	UserID          string  `json:"user_id"`
	PublicID        *int64  `json:"public_id,omitempty"`
	Username        string  `json:"username"`
	DisplayName     *string `json:"display_name"`
	NicknameEmojiID *string `json:"nickname_emoji_id"`
	AvatarURL       *string `json:"avatar_url"`
	IsOnline        bool    `json:"is_online"`
	IsFriend        bool    `json:"is_friend"`
	SubscribedAt    string  `json:"subscribed_at"`
}

// SubscribeRequest — request body for subscribing to a user.
type SubscribeRequest struct {
	UserID string `json:"user_id" binding:"required"`
}

// GiftLayer — a visual layer (gift image, background, or symbol) for upgradable gifts
type GiftLayer struct {
	ID            string    `json:"id" db:"id"`
	GiftCatalogID string    `json:"gift_catalog_id" db:"gift_catalog_id"`
	LayerType     string    `json:"layer_type" db:"layer_type"`
	ImageURL      string    `json:"image_url" db:"image_url"`
	Name          *string   `json:"name" db:"name"`
	SortOrder     int       `json:"sort_order" db:"sort_order"`
	DropChance    int       `json:"drop_chance" db:"drop_chance"`
	ChanceLocked  bool      `json:"chance_locked" db:"chance_locked"`
	CreatedAt     time.Time `json:"created_at" db:"created_at"`
	// Computed field: total times this layer has been used in upgrades
	UsageCount *int `json:"usage_count,omitempty" db:"usage_count"`
}

// GiftUpgradeRequest — request body for upgrading a gift
type GiftUpgradeRequest struct {
	GiftRecordID string `json:"gift_record_id" binding:"required"`
}

// GiftUpgradeResponse — response after a successful upgrade
type GiftUpgradeResponse struct {
	GiftRecordID      string        `json:"gift_record_id"`
	GiftLayerID       string        `json:"gift_layer_id"`
	GiftLayerName     string        `json:"gift_layer_name,omitempty"`
	GiftLayerChance   int           `json:"gift_layer_chance,omitempty"`
	GiftLayerImageURL string        `json:"gift_layer_image_url"`
	Backdrop          *GiftBackdrop `json:"backdrop,omitempty"`
	UpgradedAt        string        `json:"upgraded_at"`
}
