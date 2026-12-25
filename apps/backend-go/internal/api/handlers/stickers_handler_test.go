package handlers

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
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

func stickerPackColumns() []string {
	return []string{
		"id", "name", "slug", "description", "icon_url", "author_id", "author_username",
		"sticker_count", "subscriber_count", "is_public", "created_at", "updated_at",
	}
}

func stickerPreviewColumns() []string {
	return []string{"id", "pack_id", "name", "image_url", "is_animated"}
}

func decodeStickerPack(t *testing.T, body []byte) StickerPackWithStickers {
	t.Helper()
	var resp struct {
		Success bool                    `json:"success"`
		Data    StickerPackWithStickers `json:"data"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	return resp.Data
}

func decodeStickerPacks(t *testing.T, body []byte) []StickerPackWithStickers {
	t.Helper()
	var resp struct {
		Success bool                      `json:"success"`
		Data    []StickerPackWithStickers `json:"data"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	return resp.Data
}

// The catalog caps user-supplied paging and search length so a single request
// cannot scan/search unbounded input; an authenticated viewer also gets the
// is_subscribed flag computed for their id.
func TestStickerCatalog_AuthenticatedClampsInputsAndTruncatesQuery(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	const packID = "11111111-1111-1111-1111-111111111111"
	longQuery := strings.Repeat("я", 105)
	expectedPattern := "%" + strings.Repeat("я", 100) + "%"

	mock.ExpectQuery(`FROM sticker_packs p\s+JOIN users u`).
		WithArgs(expectedPattern, "viewer-1", 60, 100000).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "name", "slug", "description", "icon_url", "author_id", "author_username",
			"sticker_count", "subscriber_count", "is_public", "created_at", "updated_at", "is_subscribed",
		}).AddRow(packID, "Cats", "cats", nil, nil, "author-1", "alice", 1, 3, true,
			"2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z", true))
	mock.ExpectQuery(`ROW_NUMBER\(\) OVER \(PARTITION BY s\.pack_id`).
		WithArgs(sqlmock.AnyArg(), 6).
		WillReturnRows(sqlmock.NewRows(stickerPreviewColumns()).
			AddRow("s1", packID, "cat", "u/p/cat.webp", true))

	c, w := newGETContextWithClaims("/api/v1/sticker_packs/catalog", map[string]string{
		"q": longQuery, "limit": "999", "offset": "999999",
	}, &auth.Claims{UserID: "viewer-1"})
	h.GetCatalog(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	packs := decodeStickerPacks(t, w.Body.Bytes())
	if len(packs) != 1 || !packs[0].IsSubscribed || len(packs[0].Stickers) != 1 {
		t.Fatalf("unexpected catalog response: %s", w.Body.String())
	}
	if !packs[0].Stickers[0].IsAnimated {
		t.Error("animated preview must survive the scan")
	}
}

func TestStickerCatalog_GuestDefaultsInvalidPaging(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)

	// Invalid limit falls back to 24; a negative offset is ignored (0). Guest
	// requests do not pass a viewer id into the query.
	mock.ExpectQuery(`FROM sticker_packs p\s+JOIN users u`).
		WithArgs(24, 0).
		WillReturnRows(sqlmock.NewRows(stickerPackColumns()))

	c, w := newGETContext("/api/v1/sticker_packs/catalog", map[string]string{
		"limit": "abc", "offset": "-10",
	})
	h.GetCatalog(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if packs := decodeStickerPacks(t, w.Body.Bytes()); packs == nil || len(packs) != 0 {
		t.Fatalf("expected an empty non-nil pack list, got %s", w.Body.String())
	}
}

func TestStickerCatalog_LimitZeroFallsBackToDefault(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	mock.ExpectQuery(`FROM sticker_packs p\s+JOIN users u`).
		WithArgs(24, 0).
		WillReturnRows(sqlmock.NewRows(stickerPackColumns()))

	c, w := newGETContext("/api/v1/sticker_packs/catalog", map[string]string{"limit": "0"})
	h.GetCatalog(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}

func TestStickerCatalog_QueryErrorReturns500(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	mock.ExpectQuery(`FROM sticker_packs p\s+JOIN users u`).
		WithArgs(24, 0).
		WillReturnError(errors.New("db down"))

	c, w := newGETContext("/api/v1/sticker_packs/catalog", nil)
	h.GetCatalog(c)
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d: %s", w.Code, w.Body.String())
	}
}

func TestStickerCatalog_RowsErrorReturns500(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	rows := sqlmock.NewRows([]string{
		"id", "name", "slug", "description", "icon_url", "author_id", "author_username",
		"sticker_count", "subscriber_count", "is_public", "created_at", "updated_at", "is_subscribed",
	}).AddRow("p1", "Cats", "cats", nil, nil, "a1", "alice", 0, 0, true, "", "", false).
		CloseError(errors.New("rows failed"))
	mock.ExpectQuery(`FROM sticker_packs p\s+JOIN users u`).
		WithArgs(24, 0).
		WillReturnRows(rows)

	c, w := newGETContext("/api/v1/sticker_packs/catalog", nil)
	h.GetCatalog(c)
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d: %s", w.Code, w.Body.String())
	}
}

func TestLoadStickersForPacks_EmptyAndQueryError(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	_ = h
	if got := loadStickersForPacks(h.db, nil); len(got) != 0 {
		t.Fatalf("empty ids must not hit the DB, got %v", got)
	}
	mock.ExpectQuery(`FROM stickers WHERE pack_id = ANY\(\$1::uuid\[\]\)`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnError(errors.New("boom"))
	if got := loadStickersForPacks(h.db, []string{"p1"}); len(got) != 0 {
		t.Fatalf("query failure must degrade to empty map, got %v", got)
	}
}

func TestLoadStickersForPacks_GroupsAndSkipsBadRows(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	rows := sqlmock.NewRows(stickerPreviewColumns()).
		AddRow("s1", "p1", "cat", "u/p1/cat.webp", false).
		AddRow("s2", "p2", "dog", "u/p2/dog.webp", true).
		AddRow("s3", "p1", "bad", "u/p1/bad.webp", false).
		RowError(2, errors.New("scan failed"))
	mock.ExpectQuery(`FROM stickers WHERE pack_id = ANY`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(rows)

	got := loadStickersForPacks(h.db, []string{"p1", "p2"})
	if len(got["p1"]) != 1 || len(got["p2"]) != 1 {
		t.Fatalf("expected grouped stickers, got %+v", got)
	}
	if got["p1"][0].Name != "cat" || !got["p2"][0].IsAnimated {
		t.Fatalf("unexpected stickers: %+v", got)
	}
}

func TestLoadStickerPreviewsForPacks_GuardsAndErrors(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	if got := loadStickerPreviewsForPacks(h.db, nil, 6); len(got) != 0 {
		t.Fatalf("empty ids must not hit DB, got %v", got)
	}
	if got := loadStickerPreviewsForPacks(h.db, []string{"p1"}, 0); len(got) != 0 {
		t.Fatalf("non-positive limit must not hit DB, got %v", got)
	}
	mock.ExpectQuery(`ROW_NUMBER\(\) OVER \(PARTITION BY s\.pack_id`).
		WithArgs(sqlmock.AnyArg(), 2).
		WillReturnError(errors.New("boom"))
	if got := loadStickerPreviewsForPacks(h.db, []string{"p1"}, 2); len(got) != 0 {
		t.Fatalf("query failure must degrade to empty map, got %v", got)
	}
}

func TestLoadStickerPreviewsForPacks_SuccessGroupsRows(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	rows := sqlmock.NewRows(stickerPreviewColumns()).
		AddRow("s1", "p1", "cat", "u/p1/cat.webp", false).
		AddRow("s2", "p1", "kitten", "u/p1/k.webp", true).
		AddRow("s3", "p2", "dog", "u/p2/dog.webp", false)
	mock.ExpectQuery(`ROW_NUMBER\(\) OVER \(PARTITION BY s\.pack_id`).
		WithArgs(sqlmock.AnyArg(), 6).
		WillReturnRows(rows)
	got := loadStickerPreviewsForPacks(h.db, []string{"p1", "p2"}, 6)
	if len(got["p1"]) != 2 || len(got["p2"]) != 1 {
		t.Fatalf("expected previews per pack, got %+v", got)
	}
}

func TestStickerPackBySlug_ValidationErrors(t *testing.T) {
	h, _ := setupStickerPacksHandler(t)
	c, w := newGETContextWithParams("/api/v1/sticker_packs/by-slug/", nil, map[string]string{})
	h.GetPackBySlug(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("missing slug: expected 400, got %d", w.Code)
	}
}

func TestStickerPackBySlug_NoRowsReturns404(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	mock.ExpectQuery(`FROM sticker_packs p\s+LEFT JOIN users u`).
		WithArgs("missing").
		WillReturnRows(sqlmock.NewRows(stickerPackColumns()))
	c, w := newGETContextWithParams("/api/v1/sticker_packs/by-slug/missing", nil, map[string]string{"slug": "missing"})
	h.GetPackBySlug(c)
	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d: %s", w.Code, w.Body.String())
	}
}

func TestStickerPackBySlug_DatabaseErrorReturns500(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	mock.ExpectQuery(`FROM sticker_packs p\s+LEFT JOIN users u`).
		WithArgs("cats").
		WillReturnError(errors.New("db down"))
	c, w := newGETContextWithParams("/api/v1/sticker_packs/by-slug/cats", nil, map[string]string{"slug": "cats"})
	h.GetPackBySlug(c)
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", w.Code)
	}
}

func TestStickerPackBySlug_PrivateAnonymousHidden(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	const packID = "11111111-1111-1111-1111-111111111111"
	mock.ExpectQuery(`FROM sticker_packs p\s+LEFT JOIN users u`).
		WithArgs("secret").
		WillReturnRows(sqlmock.NewRows(stickerPackColumns()).
			AddRow(packID, "Secret", "secret", nil, nil, "author-1", "alice", 0, 0, false,
				"2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"))
	c, w := newGETContextWithParams("/api/v1/sticker_packs/by-slug/secret", nil, map[string]string{"slug": "secret"})
	h.GetPackBySlug(c)
	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", w.Code)
	}
}

func TestStickerPackBySlug_PrivateVisibilityErrorHidden(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	const packID = "11111111-1111-1111-1111-111111111111"
	mock.ExpectQuery(`FROM sticker_packs p\s+LEFT JOIN users u`).
		WithArgs("secret").
		WillReturnRows(sqlmock.NewRows(stickerPackColumns()).
			AddRow(packID, "Secret", "secret", nil, nil, "author-1", "alice", 0, 0, false,
				"2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"))
	mock.ExpectQuery(`SELECT EXISTS\(`).
		WithArgs(packID, "viewer-1").
		WillReturnError(errors.New("visibility query failed"))
	c, w := newGETContextWithParams("/api/v1/sticker_packs/by-slug/secret", nil, map[string]string{"slug": "secret"})
	c.Set("claims", &auth.Claims{UserID: "viewer-1"})
	h.GetPackBySlug(c)
	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", w.Code)
	}
}

func TestStickerPackBySlug_PrivateVisibleToSubscriber(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	const packID = "11111111-1111-1111-1111-111111111111"
	mock.ExpectQuery(`FROM sticker_packs p\s+LEFT JOIN users u`).
		WithArgs("secret").
		WillReturnRows(sqlmock.NewRows(stickerPackColumns()).
			AddRow(packID, "Secret", "secret", "hidden pack", nil, "author-1", "alice", 1, 1, false,
				"2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"))
	mock.ExpectQuery(`SELECT EXISTS\(`).
		WithArgs(packID, "viewer-1").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`FROM stickers WHERE pack_id = \$1`).
		WithArgs(packID).
		WillReturnRows(sqlmock.NewRows(stickerPreviewColumns()).
			AddRow("s1", packID, "cat", "u/p/cat.webp", true).
			AddRow("s2", packID, "bad", "u/p/bad.webp", false).
			RowError(1, errors.New("scan failed")))
	c, w := newGETContextWithParams("/api/v1/sticker_packs/by-slug/secret", nil, map[string]string{"slug": "secret"})
	c.Set("claims", &auth.Claims{UserID: "viewer-1"})
	h.GetPackBySlug(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	pack := decodeStickerPack(t, w.Body.Bytes())
	if len(pack.Stickers) != 1 {
		t.Fatalf("expected visible pack with one valid sticker, got %s", w.Body.String())
	}
}

func TestStickerPackBySlug_StickerQueryErrorReturns500(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	const packID = "11111111-1111-1111-1111-111111111111"
	mock.ExpectQuery(`FROM sticker_packs p\s+LEFT JOIN users u`).
		WithArgs("cats").
		WillReturnRows(sqlmock.NewRows(stickerPackColumns()).
			AddRow(packID, "Cats", "cats", nil, nil, "author-1", "alice", 0, 0, true,
				"2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"))
	mock.ExpectQuery(`FROM stickers WHERE pack_id = \$1`).
		WithArgs(packID).
		WillReturnError(errors.New("db down"))
	c, w := newGETContextWithParams("/api/v1/sticker_packs/by-slug/cats", nil, map[string]string{"slug": "cats"})
	h.GetPackBySlug(c)
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", w.Code)
	}
}

func TestStickerPackVisibleTo_EmptyViewerSkipsDB(t *testing.T) {
	visible, err := stickerPackVisibleTo(nil, "pack-1", "")
	if visible || err != nil {
		t.Fatalf("empty viewer must be false/nil without DB, got %v/%v", visible, err)
	}
}

func TestStickerPackVisibleTo_PropagatesDBError(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	mock.ExpectQuery(`SELECT EXISTS\(`).
		WithArgs("pack-1", "u1").
		WillReturnError(errors.New("boom"))
	visible, err := stickerPackVisibleTo(h.db, "pack-1", "u1")
	if err == nil || visible {
		t.Fatalf("expected error/false, got %v/%v", visible, err)
	}
}

func TestMyStickerPacks_Unauthorized(t *testing.T) {
	h, _ := setupStickerPacksHandler(t)
	c, w := newGETContext("/api/v1/my-sticker-packs", nil)
	h.GetMyPacks(c)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

func TestMyStickerPacks_QueryErrorReturns500(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	mock.ExpectQuery(`FROM sticker_packs WHERE author_id = \$1`).
		WithArgs("u1").
		WillReturnError(errors.New("db down"))
	c, w := newGETContextWithClaims("/api/v1/my-sticker-packs", nil, &auth.Claims{UserID: "u1"})
	h.GetMyPacks(c)
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", w.Code)
	}
}

func TestMyStickerPacks_ReturnsOwnerPacksWithStickers(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	const packID = "11111111-1111-1111-1111-111111111111"
	mock.ExpectQuery(`FROM sticker_packs WHERE author_id = \$1 ORDER BY created_at DESC`).
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "name", "slug", "description", "icon_url", "author_id",
			"sticker_count", "subscriber_count", "is_public", "created_at", "updated_at",
		}).AddRow(packID, "Mine", "mine", nil, nil, "u1", 1, 0, false,
			"2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"))
	mock.ExpectQuery(`FROM stickers WHERE pack_id = ANY`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows(stickerPreviewColumns()).
			AddRow("s1", packID, "cat", "u/p/cat.webp", false))
	c, w := newGETContextWithClaims("/api/v1/my-sticker-packs", nil, &auth.Claims{UserID: "u1"})
	h.GetMyPacks(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	packs := decodeStickerPacks(t, w.Body.Bytes())
	if len(packs) != 1 || len(packs[0].Stickers) != 1 {
		t.Fatalf("expected one owned pack with stickers, got %s", w.Body.String())
	}
}

func TestMyStickerSubscriptions_Unauthorized(t *testing.T) {
	h, _ := setupStickerPacksHandler(t)
	c, w := newGETContext("/api/v1/my-sticker-subscriptions", nil)
	h.GetMySubscriptions(c)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

func TestMyStickerSubscriptions_QueryErrorReturns500(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	mock.ExpectQuery(`FROM sticker_packs p\s+JOIN user_sticker_subscriptions s`).
		WithArgs("u1").
		WillReturnError(errors.New("db down"))
	c, w := newGETContextWithClaims("/api/v1/my-sticker-subscriptions", nil, &auth.Claims{UserID: "u1"})
	h.GetMySubscriptions(c)
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", w.Code)
	}
}

func TestMyStickerSubscriptions_ReturnsSubscribedPacksWithStickers(t *testing.T) {
	h, mock := setupStickerPacksHandler(t)
	const packID = "11111111-1111-1111-1111-111111111111"
	mock.ExpectQuery(`FROM sticker_packs p\s+JOIN user_sticker_subscriptions s`).
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "name", "slug", "description", "icon_url", "author_id",
			"sticker_count", "subscriber_count", "is_public", "created_at", "updated_at",
		}).AddRow(packID, "Sub", "sub", nil, nil, "author-1", 1, 4, true,
			"2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"))
	mock.ExpectQuery(`FROM stickers WHERE pack_id = ANY`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows(stickerPreviewColumns()).
			AddRow("s1", packID, "cat", "u/p/cat.webp", false))
	c, w := newGETContextWithClaims("/api/v1/my-sticker-subscriptions", nil, &auth.Claims{UserID: "u1"})
	h.GetMySubscriptions(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	packs := decodeStickerPacks(t, w.Body.Bytes())
	if len(packs) != 1 || len(packs[0].Stickers) != 1 {
		t.Fatalf("expected one subscribed pack with stickers, got %s", w.Body.String())
	}
}
