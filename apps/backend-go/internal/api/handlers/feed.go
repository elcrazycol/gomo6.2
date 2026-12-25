package handlers

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/feed"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

// Type aliases keep favorites.go / history.go / existing tests on the same
// stable wire contract while the ranking pipeline lives in internal/feed.
type feedItem = feed.Item
type feedAuthor = feed.Author
type feedBoard = feed.Board

// FeedProvider is the ranking pipeline (mockable in handler tests).
type FeedProvider interface {
	GetPage(ctx context.Context, viewerID string, limit int, since *time.Time, beforeScore *float64, beforeID string) ([]feed.Item, error)
}

// FeedHandler serves the unified personalized feed plus viewer feedback.
type FeedHandler struct {
	db       *sql.DB
	redis    *redis.Client
	provider FeedProvider
}

func NewFeedHandler(db *sql.DB) *FeedHandler {
	return &FeedHandler{db: db, provider: feed.NewService(db)}
}

func (h *FeedHandler) SetRedis(redis *redis.Client) { h.redis = redis }

// SetProvider overrides the feed pipeline (tests).
func (h *FeedHandler) SetProvider(p FeedProvider) { h.provider = p }

// ─── Singleflight for cold-feed stampedes ────────────────────────────────────

type feedInflightCall struct {
	wg    sync.WaitGroup
	items []feedItem
	err   error
}

var (
	feedFlightMu sync.Mutex
	feedFlight   = make(map[string]*feedInflightCall)
)

func doFeedSingleflight(key string, fn func() ([]feedItem, error)) ([]feedItem, error, bool) {
	feedFlightMu.Lock()
	if c, ok := feedFlight[key]; ok {
		feedFlightMu.Unlock()
		c.wg.Wait()
		return c.items, c.err, true
	}
	c := &feedInflightCall{}
	c.wg.Add(1)
	feedFlight[key] = c
	feedFlightMu.Unlock()

	c.items, c.err = fn()
	c.wg.Done()

	feedFlightMu.Lock()
	delete(feedFlight, key)
	feedFlightMu.Unlock()
	return c.items, c.err, false
}

func feedFlightKey(userID string, limit int, sinceTS *time.Time, beforeSort *float64, beforeID string) string {
	var sinceKey, sortKey string
	if sinceTS != nil {
		sinceKey = sinceTS.UTC().Format(time.RFC3339Nano)
	}
	if beforeSort != nil {
		sortKey = strconv.FormatFloat(*beforeSort, 'g', -1, 64)
	}
	return strings.Join([]string{userID, strconv.Itoa(limit), sinceKey, sortKey, beforeID}, "|")
}

// GetUserFeed returns one ranked page of the unified feed.
//
// GET /api/v1/feed?limit=&since=&before=
func (h *FeedHandler) GetUserFeed(c *gin.Context) {
	if c.GetBool("auth_invalid") {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Token expired"))
		return
	}
	viewerID := httpx.AuthenticatedUserID(c)

	limit := 20
	if limitStr := c.Query("limit"); limitStr != "" {
		if l, err := strconv.Atoi(limitStr); err == nil && l > 0 && l <= 50 {
			limit = l
		}
	}

	var sinceTS *time.Time
	if sinceStr := c.Query("since"); sinceStr != "" {
		if t, err := time.Parse(time.RFC3339, sinceStr); err == nil {
			sinceTS = &t
		}
	}

	var beforeSort *float64
	var beforeID string
	if beforeStr := c.Query("before"); beforeStr != "" {
		if parts := strings.SplitN(beforeStr, ":", 2); len(parts) == 2 {
			if f, err := strconv.ParseFloat(parts[0], 64); err == nil {
				beforeSort = &f
				beforeID = parts[1]
			}
		}
	}

	items, err, _ := doFeedSingleflight(
		feedFlightKey(viewerID, limit, sinceTS, beforeSort, beforeID),
		func() ([]feedItem, error) {
			return h.provider.GetPage(c.Request.Context(), viewerID, limit, sinceTS, beforeSort, beforeID)
		},
	)
	if err != nil {
		httpx.ServerError(c, "feed query failed", err)
		return
	}

	itemCount := len(items)
	c.JSON(http.StatusOK, models.APIResponse{Success: true, Data: items, Count: &itemCount})
}

// SubmitFeedback records «не интересно» for a feed item (auth required).
//
// POST /api/v1/feed/feedback  body: {"item_type":"thread"|"wall_post","item_id":"uuid"}
func (h *FeedHandler) SubmitFeedback(c *gin.Context) {
	userID := httpx.AuthenticatedUserID(c)
	if userID == "" {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Not authenticated"))
		return
	}
	var req struct {
		ItemType string `json:"item_type"`
		ItemID   string `json:"item_id"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}
	if req.ItemType != "thread" && req.ItemType != "wall_post" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid item_type"))
		return
	}
	if _, err := uuid.Parse(req.ItemID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid item_id"))
		return
	}

	var authorID sql.NullString
	var lookupErr error
	if req.ItemType == "thread" {
		lookupErr = h.db.QueryRow(`SELECT user_id::text FROM threads WHERE id = $1`, req.ItemID).Scan(&authorID)
	} else {
		lookupErr = h.db.QueryRow(`SELECT author_id::text FROM profile_wall_posts WHERE id = $1`, req.ItemID).Scan(&authorID)
	}
	if lookupErr == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Item not found"))
		return
	}
	if lookupErr != nil {
		httpx.ServerError(c, "feedback lookup failed", lookupErr)
		return
	}

	var authorArg interface{}
	if authorID.Valid {
		authorArg = authorID.String
	}
	_, err := h.db.Exec(`
		INSERT INTO feed_feedback (user_id, item_type, item_id, author_id, action, created_at)
		VALUES ($1, $2, $3, $4, 'not_interested', NOW())
		ON CONFLICT (user_id, item_type, item_id)
		DO UPDATE SET created_at = NOW()`, userID, req.ItemType, req.ItemID, authorArg)
	if err != nil {
		httpx.ServerError(c, "feedback insert failed", err)
		return
	}
	if h.redis != nil {
		cache.InvalidateByPattern(h.redis, fmt.Sprintf("data:/api/v1/feed*viewer=%s*", userID))
	}
	c.JSON(http.StatusOK, models.SuccessResponse(map[string]bool{"recorded": true}))
}

// RecordProfileView upserts a profile visit for the signed-in viewer. Profile
// visits are a strong author-interest signal in the feed ranker.
//
// POST /api/v1/profiles/:id/view
func (h *FeedHandler) RecordProfileView(c *gin.Context) {
	viewerID := httpx.AuthenticatedUserID(c)
	if viewerID == "" {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Not authenticated"))
		return
	}
	profileParam := c.Param("id")
	profileID := profileParam
	if _, err := uuid.Parse(profileID); err != nil {
		// Maybe a public numeric id — resolve it.
		var resolved sql.NullString
		if err2 := h.db.QueryRow(`SELECT id::text FROM users WHERE public_id::text = $1`, profileParam).Scan(&resolved); err2 != nil || !resolved.Valid {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid profile id"))
			return
		}
		profileID = resolved.String
	}
	if profileID == viewerID {
		c.JSON(http.StatusOK, models.SuccessResponse(map[string]bool{"recorded": false}))
		return
	}
	if _, err := h.db.Exec(`
		INSERT INTO profile_views (viewer_id, profile_id, viewed_at)
		VALUES ($1, $2, NOW())
		ON CONFLICT (viewer_id, profile_id) DO UPDATE SET viewed_at = NOW()`, viewerID, profileID); err != nil {
		// Missing target user (FK) should be a quiet 404-ish, not a 500.
		c.JSON(http.StatusOK, models.SuccessResponse(map[string]bool{"recorded": false}))
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(map[string]bool{"recorded": true}))
}

// stripFeedAuthorPrivacy applies the batched author privacy pass used by
// history/favorites (the feed itself filters before ranking in internal/feed).
func stripFeedAuthorPrivacy(db *sql.DB, viewerID string, items []feedItem) ([]feedItem, error) {
	authorIDs := make([]string, 0, len(items))
	seen := make(map[string]struct{}, len(items))
	for i := range items {
		if items[i].AuthorID == nil || *items[i].AuthorID == "" {
			continue
		}
		id := *items[i].AuthorID
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		authorIDs = append(authorIDs, id)
	}
	if len(authorIDs) == 0 {
		return items, nil
	}
	visMap, err := privacy.ResolveProfileVisibilityBatch(db, viewerID, authorIDs)
	if err != nil {
		return nil, err
	}
	hidden := privacy.HiddenContentFrom(visMap, viewerID, func(c privacy.Config) privacy.Audience {
		return c.ThreadsVisibility
	})
	anon := privacy.AnonymousFrom(visMap, viewerID)
	kept := items[:0]
	for i := range items {
		id := ""
		if items[i].AuthorID != nil {
			id = *items[i].AuthorID
		}
		if id != "" {
			if vis, ok := visMap[id]; ok && vis.Blocked {
				continue
			}
		}
		if items[i].ItemType == "thread" && id != "" && hidden[id] {
			continue
		}
		if id != "" && anon[id] {
			// Redact the identity everywhere, not only on the display name:
			// the raw UUID on the item would re-link the anonymous author.
			items[i].AuthorID = nil
			if items[i].Author != nil {
				items[i].Author.Username = "anon"
				items[i].Author.DisplayName = nil
				items[i].Author.NicknameEmojiID = nil
				items[i].Author.AvatarURL = nil
				items[i].Author.PublicID = nil
				items[i].Author.IsAnonymous = true
			}
		} else if items[i].Author != nil && id != "" {
			if vis, ok := visMap[id]; ok {
				items[i].Author.AvatarURL = vis.AvatarFor(viewerID, id, items[i].Author.AvatarURL)
			}
		}
		kept = append(kept, items[i])
	}
	return kept, nil
}

func nullStringPtr(ns sql.NullString) *string {
	if !ns.Valid {
		return nil
	}
	return &ns.String
}
