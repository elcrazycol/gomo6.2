package handlers

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
)

func setupEmojiPacksHandler(t *testing.T) (*EmojiPacksHandler, sqlmock.Sqlmock) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	t.Cleanup(func() {
		if err := mock.ExpectationsWereMet(); err != nil {
			t.Errorf("unfulfilled expectations: %v", err)
		}
		db.Close()
	})
	return NewEmojiPacksHandler(db), mock
}

func TestResolveEmojis_BatchesDedupesAndFiltersInvalidIDs(t *testing.T) {
	h, mock := setupEmojiPacksHandler(t)
	const idA = "11111111-1111-1111-1111-111111111111"
	const idB = "22222222-2222-2222-2222-222222222222"

	rows := sqlmock.NewRows([]string{"id", "pack_id", "name", "image_url", "is_animated", "unicode_triggers"}).
		AddRow(idB, "p1", "b", "u1/p1/b.webp", false, []byte(`[]`)).
		AddRow(idA, "p1", "a", "u1/p1/a.webp", false, []byte(`["😀"]`))
	mock.ExpectQuery(`FROM custom_emojis ce\s+JOIN emoji_packs ep ON ep.id = ce.pack_id`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(rows)

	c, w := newPOSTContext("/api/v1/custom_emojis/resolve", ResolveRequest{
		IDs: []string{idA, "not-a-uuid", idB, idA + " "},
	}, nil, nil)
	h.ResolveEmojis(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Success bool        `json:"success"`
		Data    []EmojiData `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if !resp.Success || len(resp.Data) != 2 {
		t.Fatalf("expected 2 resolved emojis, got %s", w.Body.String())
	}
	// The response preserves the caller's id order, regardless of DB row order.
	if resp.Data[0].ID != idA || resp.Data[1].ID != idB {
		t.Fatalf("unexpected order: %+v", resp.Data)
	}
}

func TestResolveEmojis_GuestQueryOnlyPublicPacks(t *testing.T) {
	h, mock := setupEmojiPacksHandler(t)
	const id = "11111111-1111-1111-1111-111111111111"
	mock.ExpectQuery(`WHERE ce.id = ANY\(\$1::uuid\[\]\) AND ep.is_public = TRUE`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"id", "pack_id", "name", "image_url", "is_animated", "unicode_triggers"}))

	c, w := newPOSTContext("/api/v1/custom_emojis/resolve", ResolveRequest{IDs: []string{id}}, nil, nil)
	h.ResolveEmojis(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if !json.Valid(w.Body.Bytes()) {
		t.Fatalf("invalid json: %s", w.Body.String())
	}
}

func TestResolveEmojis_AuthenticatedUsesViewerVisibility(t *testing.T) {
	h, mock := setupEmojiPacksHandler(t)
	const id = "11111111-1111-1111-1111-111111111111"
	mock.ExpectQuery(`ep.author_id = \$2 OR EXISTS`).
		WithArgs(sqlmock.AnyArg(), "u1").
		WillReturnRows(sqlmock.NewRows([]string{"id", "pack_id", "name", "image_url", "is_animated", "unicode_triggers"}))

	c, w := newPOSTContext("/api/v1/custom_emojis/resolve", ResolveRequest{IDs: []string{id}}, &auth.Claims{UserID: "u1"}, nil)
	h.ResolveEmojis(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestGetCatalog_SearchesAndLoadsPreviews(t *testing.T) {
	h, mock := setupEmojiPacksHandler(t)
	const packID = "11111111-1111-1111-1111-111111111111"

	packRows := sqlmock.NewRows([]string{
		"id", "name", "slug", "description", "icon_url", "author_id", "author_username",
		"emoji_count", "subscriber_count", "is_public", "created_at", "updated_at", "is_subscribed",
	}).AddRow(packID, "Fire pack", "fire-pack", "hot", nil, "author-1", "alice", 2, 5, true,
		"2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z", false)
	mock.ExpectQuery(`FROM emoji_packs p\s+JOIN users u`).
		WithArgs("%fire%", 24, 0).
		WillReturnRows(packRows)
	mock.ExpectQuery(`ROW_NUMBER\(\) OVER \(PARTITION BY ce.pack_id`).
		WithArgs(sqlmock.AnyArg(), 6).
		WillReturnRows(sqlmock.NewRows([]string{"id", "pack_id", "name", "image_url", "is_animated", "unicode_triggers"}).
			AddRow("e1", packID, "fire", "u1/p/fire.webp", false, []byte(`[]`)))

	c, w := newGETContext("/api/v1/emoji_packs/catalog", map[string]string{"q": "fire"})
	h.GetCatalog(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Success bool                  `json:"success"`
		Data    []EmojiPackWithEmojis `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if !resp.Success || len(resp.Data) != 1 {
		t.Fatalf("expected one pack, got %s", w.Body.String())
	}
	if resp.Data[0].AuthorUsername != "alice" || len(resp.Data[0].Emojis) != 1 {
		t.Fatalf("unexpected catalog pack: %+v", resp.Data[0])
	}
}
