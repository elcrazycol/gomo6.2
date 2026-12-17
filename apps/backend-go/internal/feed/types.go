// Package feed implements the Go side of the unified feed: bounded candidate
// selection in SQL, viewer signal collection, ranking / diversity in pure Go,
// hydration of the winning page and feedback/suppression handling.
package feed

import (
	"encoding/json"
	"time"
)

// Item is the wire shape of one unified feed entry (thread or wall post).
// Mirrors the historical JSON contract the frontend expects.
type Item struct {
	ItemType       string          `json:"item_type"`
	ItemID         string          `json:"item_id"`
	PublicID       *int64          `json:"public_id,omitempty"`
	UserPublicID   *int64          `json:"user_public_id,omitempty"`
	Score          float64         `json:"score"`
	CreatedAt      time.Time       `json:"created_at"`
	UpdatedAt      *time.Time      `json:"updated_at,omitempty"`
	Title          *string         `json:"title,omitempty"`
	Content        *string         `json:"content,omitempty"`
	ContentJSON    json.RawMessage `json:"content_json,omitempty"`
	ImageURL       *string         `json:"image_url,omitempty"`
	ImageURLs      json.RawMessage `json:"image_urls,omitempty"`
	Attachments    json.RawMessage `json:"attachments,omitempty"`
	Tags           json.RawMessage `json:"tags,omitempty"`
	PostCount      *int            `json:"post_count,omitempty"`
	AuthorID       *string         `json:"author_id,omitempty"`
	Author         *Author         `json:"author,omitempty"`
	BoardID        *string         `json:"board_id,omitempty"`
	Boards         *Board          `json:"boards,omitempty"`
	SectionID      *string         `json:"section_id,omitempty"`
	Section        *Section        `json:"section,omitempty"`
	SubsectionID   *string         `json:"subsection_id,omitempty"`
	Subsection     *Subsection     `json:"subsection,omitempty"`
	WallUserID     *string         `json:"wall_user_id,omitempty"`
	LikesCount     int64           `json:"likes_count"`
	CommentsCount  int64           `json:"comments_count"`
	RepostsCount   int64           `json:"reposts_count"`
	LikedByViewer  bool            `json:"liked_by_viewer"`
	VoteScore      int64           `json:"vote_score"`
	MyVote         int16           `json:"my_vote"`
	UpvotesCount   int64           `json:"upvotes_count"`
	DownvotesCount int64           `json:"downvotes_count"`
	ViewsCount     int64           `json:"views_count"`
	ViewedAt       *time.Time      `json:"viewed_at,omitempty"`
	SavedAt        *time.Time      `json:"saved_at,omitempty"`
}

type Author struct {
	Username        string  `json:"username"`
	PublicID        *int64  `json:"public_id,omitempty"`
	DisplayName     *string `json:"display_name"`
	NicknameEmojiID *string `json:"nickname_emoji_id"`
	IsAnonymous     bool    `json:"is_anonymous"`
	AvatarURL       *string `json:"avatar_url"`
}

type Board struct {
	Slug      string `json:"slug"`
	Name      string `json:"name"`
	IsGomosub bool   `json:"is_gomosub"`
}

type Section struct {
	ID     string  `json:"id"`
	Slug   string  `json:"slug"`
	Name   string  `json:"name"`
	Icon   *string `json:"icon,omitempty"`
	IsNSFW bool    `json:"is_nsfw"`
}

type Subsection struct {
	ID   string `json:"id"`
	Slug string `json:"slug"`
	Name string `json:"name"`
}

// Candidate is the narrow row used during ranking (no content columns).
type Candidate struct {
	ItemType       string
	ItemID         string
	AuthorID       string
	WallUserID     string
	BoardID        string
	CreatedAt      time.Time
	ViewsCount     int
	ReactionsCount int
	UpvotesCount   int
	DownvotesCount int
	CommentsCount  int
	RepostsCount   int
}

// ViewerProfile is everything ranking knows about the viewer for one request.
type ViewerProfile struct {
	ViewerID       string
	AuthorAffinity map[string]float64
	TagAffinity    map[string]float64 // trusted tag slug -> normalised weight 0..1
	MemberBoards   map[string]bool
	Seen           map[string]time.Time // "type:id" -> last seen
	Hidden         map[string]bool      // "type:id" -> not interested
	Blocked        map[string]bool      // author ids blocked in either direction
	HiddenAuthors  map[string]bool      // authors marked not interested (soft negative)
}

func NewViewerProfile(viewerID string) *ViewerProfile {
	return &ViewerProfile{
		ViewerID:       viewerID,
		AuthorAffinity: make(map[string]float64),
		TagAffinity:    make(map[string]float64),
		MemberBoards:   make(map[string]bool),
		Seen:           make(map[string]time.Time),
		Hidden:         make(map[string]bool),
		Blocked:        make(map[string]bool),
		HiddenAuthors:  make(map[string]bool),
	}
}

func ItemKey(itemType, itemID string) string {
	return itemType + ":" + itemID
}
