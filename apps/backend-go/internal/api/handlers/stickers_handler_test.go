package handlers

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
)

func setupStickerPacksHandler(t *testing.T) (*StickerPacksHandler, sqlmock.Sqlmock) {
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
	return NewStickerPacksHandler(db), mock
}

func TestStickerCatalog_SearchesAndLoadsPreviews(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	const packID = "11111111-1111-1111-1111-111111111111"

	packRows := sqlmock.NewRows([]string{
		"id", "name", "slug", "description", "icon_url", "author_id", "author_username",
		"sticker_count", "subscriber_count", "is_public", "created_at", "updated_at", "is_subscribed",
	}).AddRow(packID, "Cats", "cats", "meow", nil, "author-1", "alice", 2, 5, true,
		"2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z", false)
	mock.ExpectQuery(`FROM sticker_packs p\s+JOIN users u`).
		WithArgs("%cat%", 24, 0).
		WillReturnRows(packRows)

	previewRows := sqlmock.NewRows([]string{"id", "pack_id", "name", "image_url", "is_animated"}).
		AddRow("s1", packID, "cat", "u/p/cat.webp", false)
	mock.ExpectQuery(`ROW_NUMBER\(\) OVER \(PARTITION BY s.pack_id`).
		WithArgs(sqlmock.AnyArg(), 6).
		WillReturnRows(previewRows)

	c, w := newGETContext("/api/v1/sticker_packs/catalog", map[string]string{"q": "cat"})
	h.GetCatalog(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Success bool                      `json:"success"`
		Data    []StickerPackWithStickers `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(resp.Data) != 1 || len(resp.Data[0].Stickers) != 1 {
		t.Fatalf("expected pack with one preview sticker, got %s", w.Body.String())
	}
}

func TestStickerPackBySlug_PublicReturnsStickers(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	const packID = "11111111-1111-1111-1111-111111111111"

	mock.ExpectQuery(`FROM sticker_packs p\s+LEFT JOIN users u`).
		WithArgs("cats").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "name", "slug", "description", "icon_url", "author_id",
			"author_username", "sticker_count", "subscriber_count", "is_public", "created_at", "updated_at",
		}).AddRow(packID, "Cats", "cats", nil, nil, "author-1", "alice", 1, 0, true,
			"2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"))
	mock.ExpectQuery(`FROM stickers WHERE pack_id = \$1`).
		WithArgs(packID).
		WillReturnRows(sqlmock.NewRows([]string{"id", "pack_id", "name", "image_url", "is_animated"}).
			AddRow("s1", packID, "cat", "u/p/cat.webp", false))

	c, w := newGETContextWithParams("/api/v1/sticker_packs/by-slug/cats", nil, map[string]string{"slug": "cats"})
	h.GetPackBySlug(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestStickerPackBySlug_PrivateHiddenFromStranger(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	const packID = "11111111-1111-1111-1111-111111111111"

	mock.ExpectQuery(`FROM sticker_packs p\s+LEFT JOIN users u`).
		WithArgs("secret").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "name", "slug", "description", "icon_url", "author_id",
			"author_username", "sticker_count", "subscriber_count", "is_public", "created_at", "updated_at",
		}).AddRow(packID, "Secret", "secret", nil, nil, "author-1", "alice", 0, 0, false,
			"2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"))
	mock.ExpectQuery(`SELECT EXISTS\(`).
		WithArgs(packID, "viewer-1").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	c, w := newGETContextWithParams("/api/v1/sticker_packs/by-slug/secret", nil, map[string]string{"slug": "secret"})
	c.Set("claims", &auth.Claims{UserID: "viewer-1"})
	h.GetPackBySlug(c)

	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for private pack, got %d", w.Code)
	}
}
