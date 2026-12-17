package rpc

import (
	"database/sql"
	"net/http"
	"strings"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/testutil"
)

func TestGetReactionSettingsReturnsDefaults(t *testing.T) {
	h, mock := setupRPCHandler(t)
	userID := "660e8400-e29b-41d4-a716-446655440001"
	mock.ExpectQuery(`SELECT base_emoji, base_custom_emoji_id::text, quick_custom_emoji_ids::text\[\] FROM user_reaction_settings WHERE user_id = \$1`).
		WithArgs(userID).
		WillReturnRows(sqlmock.NewRows([]string{"base_emoji", "base_custom_emoji_id", "quick_custom_emoji_ids"}))

	c, w := testutil.NewRPCGETContext(nil)
	c.Set("claims", &auth.Claims{UserID: userID})
	h.GetReactionSettings(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); body == "" || !strings.Contains(body, "❤️") {
		t.Fatalf("expected default heart reaction, got %s", body)
	}
}

func TestUpdateReactionSettingsRejectsMoreThanThreeQuickEmojis(t *testing.T) {
	h, mock := setupRPCHandler(t)
	userID := "660e8400-e29b-41d4-a716-446655440001"
	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"base_emoji": "❤️",
		"quick_custom_emoji_ids": []string{
			"550e8400-e29b-41d4-a716-446655440001",
			"550e8400-e29b-41d4-a716-446655440002",
			"550e8400-e29b-41d4-a716-446655440003",
			"550e8400-e29b-41d4-a716-446655440004",
		},
	}, &auth.Claims{UserID: userID})
	h.UpdateReactionSettings(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatalf("unexpected DB calls: %v", err)
	}
}

func TestSetThreadReactionWritesOneTypedReaction(t *testing.T) {
	h, mock := setupRPCHandler(t)
	userID := "660e8400-e29b-41d4-a716-446655440001"
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	h.recomputeStatsFn = func(_ *sql.DB, _ string) {}

	mock.ExpectQuery(`SELECT user_id, id FROM threads WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "id"}).AddRow("770e8400-e29b-41d4-a716-446655440000", threadID))
	mock.ExpectQuery(`(?s)SELECT EXISTS \( SELECT 1 FROM threads t.*WHERE t\.id = \$1 AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*`).
		WithArgs(threadID, userID, userID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`(?s)INSERT INTO thread_reactions \(thread_id, user_id, reaction_emoji, custom_emoji_id\).*RETURNING \(xmax = 0\)`).
		WithArgs(threadID, userID, "🔥", "").
		WillReturnRows(sqlmock.NewRows([]string{"inserted"}).AddRow(true))
	mock.ExpectQuery(`(?s)SELECT reaction_emoji, custom_emoji_id::text, COUNT\(\*\)::int FROM thread_reactions WHERE thread_id = \$1 GROUP BY`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"reaction_emoji", "custom_emoji_id", "count"}).AddRow("🔥", nil, 1))

	c, w := testutil.NewRPCPostContext(map[string]string{"emoji": "🔥"}, &auth.Claims{UserID: userID})
	c.Params = gin.Params{{Key: "id", Value: threadID}}
	h.SetThreadReaction(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, "🔥") {
		t.Fatalf("expected selected emoji in response, got %s", body)
	}
}

func TestSetWallPostReactionWritesOneTypedReaction(t *testing.T) {
	h, mock := setupRPCHandler(t)
	userID := "660e8400-e29b-41d4-a716-446655440001"
	postID := "550e8400-e29b-41d4-a716-446655440000"
	h.recomputeStatsFn = func(_ *sql.DB, _ string) {}

	// The viewer is both the wall owner and the post author, so CanViewWall
	// short-circuits (no extra privacy/block queries) and the self-like does
	// not emit a notification.
	mock.ExpectQuery(`SELECT user_id, author_id FROM profile_wall_posts WHERE id = \$1`).
		WithArgs(postID).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "author_id"}).AddRow(userID, userID))
	mock.ExpectQuery(`SELECT user_id FROM profile_wall_posts WHERE id = \$1`).
		WithArgs(postID).
		WillReturnRows(sqlmock.NewRows([]string{"user_id"}).AddRow(userID))
	mock.ExpectQuery(`(?s)INSERT INTO profile_wall_post_reactions \(post_id, user_id, reaction_emoji, custom_emoji_id\).*RETURNING \(xmax = 0\)`).
		WithArgs(postID, userID, "🔥", "").
		WillReturnRows(sqlmock.NewRows([]string{"inserted"}).AddRow(true))
	mock.ExpectQuery(`(?s)SELECT reaction_emoji, custom_emoji_id::text, COUNT\(\*\)::int FROM profile_wall_post_reactions WHERE post_id = \$1 GROUP BY`).
		WithArgs(postID).
		WillReturnRows(sqlmock.NewRows([]string{"reaction_emoji", "custom_emoji_id", "count"}).AddRow("🔥", nil, 1))

	c, w := testutil.NewRPCPostContext(map[string]string{"emoji": "🔥"}, &auth.Claims{UserID: userID})
	c.Params = gin.Params{{Key: "id", Value: postID}}
	h.SetWallPostReaction(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, "🔥") {
		t.Fatalf("expected selected emoji in response, got %s", body)
	}
}

func TestGetThreadReactionDetails_PublicReadGetsGroupsWithoutAudience(t *testing.T) {
	h, mock := setupRPCHandler(t)
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	authorID := "770e8400-e29b-41d4-a716-446655440000"

	mock.ExpectQuery(`SELECT user_id FROM threads WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"user_id"}).AddRow(authorID))
	mock.ExpectQuery(`(?s)SELECT EXISTS \( SELECT 1 FROM threads t.*WHERE t\.id = \$1 AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`(?s)SELECT reaction_emoji, custom_emoji_id::text, COUNT\(\*\)::int FROM thread_reactions WHERE thread_id = \$1 GROUP BY`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"reaction_emoji", "custom_emoji_id", "count"}).AddRow("🔥", nil, 2))

	c, w := testutil.NewRPCGETContext(nil)
	c.Params = gin.Params{{Key: "id", Value: threadID}}
	h.GetThreadReactionDetails(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, `"emoji":"🔥"`) || !strings.Contains(body, `"users":[]`) || !strings.Contains(body, `"my_reaction":null`) {
		t.Fatalf("unexpected public reaction details: %s", body)
	}
}
