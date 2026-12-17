package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/feed"
	"github.com/gomo6/backend/internal/models"
)

type stubFeedProvider struct {
	calls    int
	viewerID string
	limit    int
	since    *time.Time
	before   *float64
	beforeID string
	items    []feed.Item
	err      error
}

func (s *stubFeedProvider) GetPage(_ context.Context, viewerID string, limit int, since *time.Time, beforeScore *float64, beforeID string) ([]feed.Item, error) {
	s.calls++
	s.viewerID = viewerID
	s.limit = limit
	s.since = since
	s.before = beforeScore
	s.beforeID = beforeID
	return s.items, s.err
}

func setupFeedHandler(t *testing.T) (*FeedHandler, *stubFeedProvider, sqlmock.Sqlmock) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("failed to open sqlmock: %v", err)
	}
	t.Cleanup(func() {
		if err := mock.ExpectationsWereMet(); err != nil {
			t.Errorf("unfulfilled mock expectations: %v", err)
		}
		db.Close()
	})
	h := NewFeedHandler(db)
	p := &stubFeedProvider{}
	h.SetProvider(p)
	return h, p, mock
}

func sampleFeedItems() []feed.Item {
	now := time.Now()
	title := "Hello"
	content := "<p>World</p>"
	pub := int64(315)
	authorPub := int64(10)
	postCount := 3
	views := int64(42)
	return []feed.Item{
		{
			ItemType:      "thread",
			ItemID:        "thread-1",
			PublicID:      &pub,
			Score:         12.345,
			CreatedAt:     now,
			Title:         &title,
			Content:       &content,
			PostCount:     &postCount,
			AuthorID:      feedStrPtr("author-1"),
			Author:        &feed.Author{Username: "alice", PublicID: &authorPub},
			Boards:        &feed.Board{Slug: "b", Name: "Board"},
			LikesCount:    5,
			UpvotesCount:  5,
			CommentsCount: 3,
			ViewsCount:    views,
			VoteScore:     4,
			MyVote:        1,
			LikedByViewer: true,
		},
		{
			ItemType:       "wall_post",
			ItemID:         "post-1",
			Score:          8.5,
			CreatedAt:      now,
			AuthorID:       feedStrPtr("author-2"),
			Author:         &feed.Author{Username: "bob"},
			WallUserID:     feedStrPtr("wall-owner-2"),
			LikesCount:     2,
			CommentsCount:  1,
			ViewsCount:     7,
			VoteScore:      -2,
			DownvotesCount: 3,
		},
	}
}

func feedStrPtr(s string) *string { return &s }

func TestGetUserFeed_AuthenticatedReturnsRankedMix(t *testing.T) {
	handler, provider, _ := setupFeedHandler(t)
	provider.items = sampleFeedItems()
	claims := &auth.Claims{UserID: "viewer-1", Username: "viewer"}
	c, w := newGETContextWithClaims("/api/v1/feed", map[string]string{"limit": "20"}, claims)

	handler.GetUserFeed(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}
	if provider.viewerID != "viewer-1" || provider.limit != 20 {
		t.Fatalf("provider params wrong: %+v", provider)
	}
	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	items := resp.Data.([]interface{})
	if len(items) != 2 {
		t.Fatalf("expected 2 items, got %d", len(items))
	}
	first := items[0].(map[string]interface{})
	if first["item_type"] != "thread" || first["item_id"] != "thread-1" {
		t.Fatalf("unexpected first item: %v", first)
	}
	if first["views_count"] != float64(42) {
		t.Fatalf("views_count = %v, want 42", first["views_count"])
	}
	if first["liked_by_viewer"] != true {
		t.Fatalf("liked_by_viewer = %v", first["liked_by_viewer"])
	}
	second := items[1].(map[string]interface{})
	if second["wall_user_id"] != "wall-owner-2" {
		t.Fatalf("wall_user_id = %v", second["wall_user_id"])
	}
}

func TestGetUserFeed_AnonymousUsesEmptyViewer(t *testing.T) {
	handler, provider, _ := setupFeedHandler(t)
	c, w := newGETContext("/api/v1/feed", map[string]string{"limit": "10"})
	handler.GetUserFeed(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	if provider.viewerID != "" || provider.limit != 10 {
		t.Fatalf("params: viewer=%q limit=%d", provider.viewerID, provider.limit)
	}
}

func TestGetUserFeed_SinceAndBeforeCursors(t *testing.T) {
	handler, provider, _ := setupFeedHandler(t)
	sinceStr := "2026-08-20T12:00:00Z"
	sinceTime, _ := time.Parse(time.RFC3339, sinceStr)
	claims := &auth.Claims{UserID: "viewer-1"}
	c, w := newGETContextWithClaims("/api/v1/feed", map[string]string{
		"limit": "30", "since": sinceStr, "before": "1789000000.5:thread-42",
	}, claims)
	handler.GetUserFeed(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	if provider.since == nil || !provider.since.Equal(sinceTime) {
		t.Fatalf("since = %v, want %v", provider.since, sinceTime)
	}
	if provider.before == nil || *provider.before != 1789000000.5 || provider.beforeID != "thread-42" {
		t.Fatalf("before = %v / %q", provider.before, provider.beforeID)
	}
}

func TestGetUserFeed_ProviderErrorReturns500(t *testing.T) {
	handler, provider, _ := setupFeedHandler(t)
	provider.err = context.DeadlineExceeded
	c, w := newGETContext("/api/v1/feed", nil)
	handler.GetUserFeed(c)
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", w.Code)
	}
}
