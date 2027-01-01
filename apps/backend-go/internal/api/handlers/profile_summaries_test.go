package handlers

import (
	"database/sql/driver"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/testutil"
)

const (
	summaryTargetID = "11111111-2222-3333-4444-555555555555"
	summaryViewerID = "99999999-8888-7777-6666-555555555555"
)

var summaryUserColumns = []string{"id", "public_id", "username", "display_name", "avatar_url", "nickname_emoji_id", "flair", "drops", "is_bot"}

func setupSummaryHandler(t *testing.T) (*ProfilesHandler, sqlmock.Sqlmock) {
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
	return NewProfilesHandler(db), mock
}

func expectSummaryUsers(mock sqlmock.Sqlmock) *sqlmock.Rows {
	rows := sqlmock.NewRows(summaryUserColumns)
	mock.ExpectQuery(`FROM users u`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg(), maxProfileSummaryIDs).
		WillReturnRows(rows)
	return rows
}

func expectSummaryPrivacy(mock sqlmock.Sqlmock) *sqlmock.Rows {
	rows := sqlmock.NewRows([]string{"user_id", "private_profile", "private_hide_avatar", "private_hide_stats", "show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me"})
	mock.ExpectQuery(`FROM users u`).WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).WillReturnRows(rows)
	return rows
}

func expectSummaryRoles(mock sqlmock.Sqlmock) *sqlmock.Rows {
	rows := sqlmock.NewRows([]string{"user_id", "role"})
	mock.ExpectQuery(`FROM user_roles`).WithArgs(sqlmock.AnyArg()).WillReturnRows(rows)
	return rows
}

func expectSummaryCustomizations(mock sqlmock.Sqlmock) *sqlmock.Rows {
	rows := sqlmock.NewRows(append([]string{"user_id"}, publicCustomizationRowColumns...))
	mock.ExpectQuery(`FROM profile_customization`).WithArgs(sqlmock.AnyArg()).WillReturnRows(rows)
	return rows
}

func expectSummaryNicknameGifts(mock sqlmock.Sqlmock) *sqlmock.Rows {
	rows := sqlmock.NewRows([]string{
		"recipient_id", "id", "gift_id", "gift_name", "gift_image_url", "is_upgraded",
		"gift_layer_name", "gift_layer_image_url", "background_layer_image_url", "symbol_layer_image_url",
		"backdrop_id", "backdrop_name", "center_color", "edge_color", "pattern_color", "text_color", "weight",
	})
	mock.ExpectQuery(`FROM user_gifts ug`).WithArgs(sqlmock.AnyArg()).WillReturnRows(rows)
	return rows
}

func customizationRow(userID, usernameCSS string) []driver.Value {
	return []driver.Value{
		userID, usernameCSS, "VIP", "color: blue",
		nil, "banner", nil, nil, nil, nil, false, nil, nil, nil, nil,
	}
}

func decodeSummaries(t *testing.T, body []byte) []ProfileSummary {
	t.Helper()
	var payload struct {
		Success bool             `json:"success"`
		Data    []ProfileSummary `json:"data"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatalf("decode response: %v\n%s", err, body)
	}
	if !payload.Success {
		t.Fatalf("response not successful: %s", body)
	}
	return payload.Data
}

func TestGetProfileSummaries_RequiresIDs(t *testing.T) {
	h, _ := setupSummaryHandler(t)
	c, w := testutil.NewGETContext("/api/v1/profiles/summary", nil)

	h.GetProfileSummaries(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetProfileSummaries_RejectsTooManyIDs(t *testing.T) {
	h, _ := setupSummaryHandler(t)
	ids := make([]string, 0, maxProfileSummaryIDs+1)
	for i := 0; i <= maxProfileSummaryIDs; i++ {
		ids = append(ids, summaryTargetID)
	}
	c, w := testutil.NewGETContext("/api/v1/profiles/summary", map[string]string{"ids": strings.Join(ids, ",")})

	h.GetProfileSummaries(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetProfileSummaries_InvalidTokenReturns401InsteadOfGuestSummary(t *testing.T) {
	h, _ := setupSummaryHandler(t)
	c, w := testutil.NewGETContext("/api/v1/profiles/summary", map[string]string{"ids": summaryTargetID})
	c.Set("auth_invalid", true)

	h.GetProfileSummaries(c)

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for invalid/expired token, got %d (body: %s)", w.Code, w.Body.String())
	}
}

func TestGetProfileSummaries_RejectsMalformedID(t *testing.T) {
	h, _ := setupSummaryHandler(t)
	c, w := testutil.NewGETContext("/api/v1/profiles/summary", map[string]string{"ids": "not-a-user"})

	h.GetProfileSummaries(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetProfileSummaries_UnknownUserIsEmpty200(t *testing.T) {
	h, mock := setupSummaryHandler(t)
	expectSummaryUsers(mock) // no rows
	c, w := testutil.NewGETContext("/api/v1/profiles/summary", map[string]string{"ids": summaryTargetID})

	h.GetProfileSummaries(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if got := decodeSummaries(t, w.Body.Bytes()); len(got) != 0 {
		t.Fatalf("expected empty data, got %+v", got)
	}
}

func TestGetProfileSummaries_SelfIncludesRolesAndSanitizesCSS(t *testing.T) {
	h, mock := setupSummaryHandler(t)

	expectSummaryUsers(mock).AddRow(summaryTargetID, 42, "alice", "Alice", "https://cdn/a.png", "emoji-1", "superstar", 0, false)
	expectSummaryPrivacy(mock)
	expectSummaryRoles(mock).AddRow(summaryTargetID, "admin").AddRow(summaryTargetID, "moderator")
	expectSummaryCustomizations(mock).AddRow(customizationRow(summaryTargetID, "color: red; position: fixed; z-index: 999")...)
	expectSummaryNicknameGifts(mock)

	c, w := testutil.NewGETContextWithClaims(
		"/api/v1/profiles/summary",
		map[string]string{"ids": summaryTargetID},
		&auth.Claims{UserID: summaryTargetID},
	)

	h.GetProfileSummaries(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data := decodeSummaries(t, w.Body.Bytes())
	if len(data) != 1 {
		t.Fatalf("expected 1 summary, got %d", len(data))
	}
	got := data[0]
	if got.Username != "alice" || got.PublicID == nil || *got.PublicID != 42 {
		t.Fatalf("unexpected identity: %+v", got)
	}
	if got.Flair == nil || *got.Flair != "superstar" {
		t.Fatalf("flair must be included in the summary, got %v", got.Flair)
	}
	if !got.IsAdmin {
		t.Fatal("self admin role must set is_admin")
	}
	if len(got.Roles) != 2 {
		t.Fatalf("self must receive the full role set, got %v", got.Roles)
	}
	css, _ := got.Customization["username_css"].(string)
	if strings.Contains(css, "position") || strings.Contains(css, "z-index") {
		t.Fatalf("customization CSS was not sanitized: %q", css)
	}
	if strings.Contains(w.Body.String(), "email") {
		t.Fatal("profile summaries must never expose email")
	}
}

func TestGetProfileSummaries_GuestSkipsRoles(t *testing.T) {
	h, mock := setupSummaryHandler(t)

	expectSummaryUsers(mock).AddRow(summaryTargetID, 42, "alice", nil, nil, nil, nil, 0, false)
	expectSummaryPrivacy(mock)
	// No user_roles query is expected for a guest — sqlmock fails the test if
	// the handler issues one.
	expectSummaryCustomizations(mock).AddRow(customizationRow(summaryTargetID, "color: red")...)
	expectSummaryNicknameGifts(mock)

	c, w := testutil.NewGETContext("/api/v1/profiles/summary", map[string]string{"ids": summaryTargetID})

	h.GetProfileSummaries(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	got := decodeSummaries(t, w.Body.Bytes())[0]
	if got.IsAdmin {
		t.Fatal("guests must not see an admin flag")
	}
	if got.Roles != nil {
		t.Fatalf("roles must not be returned to guests, got %v", got.Roles)
	}
}

func TestGetProfileSummaries_AcceptsPublicID(t *testing.T) {
	h, mock := setupSummaryHandler(t)

	expectSummaryUsers(mock).AddRow(summaryTargetID, 42, "alice", nil, nil, nil, nil, 0, false)
	expectSummaryPrivacy(mock)
	expectSummaryRoles(mock)
	expectSummaryCustomizations(mock)
	expectSummaryNicknameGifts(mock)

	c, w := testutil.NewGETContextWithClaims(
		"/api/v1/profiles/summary",
		map[string]string{"ids": "42"},
		&auth.Claims{UserID: summaryViewerID},
	)

	h.GetProfileSummaries(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	got := decodeSummaries(t, w.Body.Bytes())[0]
	if got.ID != summaryTargetID {
		t.Fatalf("expected canonical uuid, got %q", got.ID)
	}
}

func TestGetProfileSummaries_HiddenAvatarIsStripped(t *testing.T) {
	h, mock := setupSummaryHandler(t)

	expectSummaryUsers(mock).AddRow(summaryTargetID, 42, "alice", nil, "https://cdn/a.png", nil, nil, 0, false)
	expectSummaryPrivacy(mock).AddRow(summaryTargetID, true, true, false, true, "public", false, []byte("{}"), false, false)
	// A private profile for a signed-in non-friend needs the friendship check.
	mock.ExpectQuery(`FROM friendships`).
		WithArgs(summaryViewerID, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user1_id", "user2_id"}))
	expectSummaryRoles(mock)
	expectSummaryCustomizations(mock)
	expectSummaryNicknameGifts(mock)

	c, w := testutil.NewGETContextWithClaims(
		"/api/v1/profiles/summary",
		map[string]string{"ids": summaryTargetID},
		&auth.Claims{UserID: summaryViewerID},
	)

	h.GetProfileSummaries(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	got := decodeSummaries(t, w.Body.Bytes())[0]
	if got.AvatarURL != nil {
		t.Fatalf("hidden avatar leaked: %q", *got.AvatarURL)
	}
}

// Regression: a private profile whose v2 «Кто видит бейджи и ник-стиль»
// audience is everyone must keep its featured badge and nickname CSS in the
// summary even for a guest; the banner/theme stay private.
func TestGetProfileSummaries_PrivateProfileKeepsBadgesWhenAudienceEveryone(t *testing.T) {
	h, mock := setupSummaryHandler(t)

	expectSummaryUsers(mock).AddRow(summaryTargetID, 42, "demo", "Demo", nil, nil, nil, 0, false)
	expectSummaryPrivacy(mock).AddRow(
		summaryTargetID, true, true, true, true, "custom", false,
		[]byte(`{"badges_visibility":"everyone","achievements_visibility":"everyone"}`), false, false,
	)
	// Guest: badge audience everyone, so no friendship lookup is needed.
	rows := sqlmock.NewRows([]string{
		"user_id", "username_css", "profile_badge_text", "profile_badge_css",
		"background_url", "background_variant", "background_color", "card_background",
		"text_color", "theme_color", "theme_enabled", "theme_tokens", "font_family",
		"font_size", "layout_type", "qr_color", "qr_emoji_id", "featured_badge",
	})
	mock.ExpectQuery(`FROM profile_customization`).WithArgs(sqlmock.AnyArg()).WillReturnRows(rows)
	rows.AddRow(
		summaryTargetID, "color: purple", "VIP", "", "bg/key.png", "banner", "#ffffff", "#f8f9fa",
		"#000000", "#000000", true, []byte(`{"--primary":"265 85% 62%"}`), "system-ui", 16, "default",
		"#ffffff", nil, "milestone:b_featured:1",
	)
	// The featured badge ref is resolved in the same summary request so the
	// inline badge never waits for a separate achievements fetch.
	badgeRows := sqlmock.NewRows([]string{
		"user_id", "group_key", "current_level", "unlocked_at", "achievement_id",
		"title", "name", "description", "icon", "image_url", "level_images",
		"owner_share", "sort_order", "levels",
	})
	mock.ExpectQuery(`FROM user_achievements ua`).WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).WillReturnRows(badgeRows)
	badgeRows.AddRow(
		summaryTargetID, "b_featured", 1, time.Now(), "ach-1",
		"achievements.b_featured.title", "Featured", "desc", "crown", nil,
		`{"1":"/storage/v1/object/awards/b_featured/art.png"}`, `{"1":33.33}`, 5,
		`[{"name_key":"achievements.b_featured.title","name":"Featured","description":"desc"}]`,
	)
	expectSummaryNicknameGifts(mock)

	c, w := testutil.NewGETContext("/api/v1/profiles/summary", map[string]string{"ids": summaryTargetID})
	h.GetProfileSummaries(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	got := decodeSummaries(t, w.Body.Bytes())[0]
	if got.Customization["featured_badge"] != "milestone:b_featured:1" {
		t.Fatalf("featured_badge must survive for guests when badges audience is everyone, got %v", got.Customization)
	}
	if got.Customization["username_css"] != "color: purple" {
		t.Fatalf("username_css must survive with badges audience everyone, got %v", got.Customization)
	}
	if _, leaked := got.Customization["background_url"]; leaked {
		t.Fatalf("private profile banner must stay hidden, got %v", got.Customization)
	}
	for _, key := range []string{
		"theme_enabled", "theme_tokens", "background_color", "card_background",
		"text_color", "theme_color", "font_family", "font_size", "layout_type",
		"qr_color", "qr_emoji_id",
	} {
		if _, leaked := got.Customization[key]; leaked {
			t.Fatalf("private profile theme field %q must stay hidden, got %v", key, got.Customization)
		}
	}
	if got.FeaturedBadge == nil {
		t.Fatal("featured_badge summary must be resolved in the same response")
	}
	if got.FeaturedBadge.Kind != "milestone" || got.FeaturedBadge.Icon != "crown" ||
		got.FeaturedBadge.Tier != "common" || got.FeaturedBadge.Level != 1 ||
		got.FeaturedBadge.CustomArtURL == nil || *got.FeaturedBadge.CustomArtURL != "/storage/v1/object/awards/b_featured/art.png" {
		t.Fatalf("unexpected featured badge summary: %+v", got.FeaturedBadge)
	}
}

// The Activity Pass level rides the same summary batch and is exposed as
// pass_level (live season only; privacy-hidden identities keep 0).
func TestGetProfileSummaries_IncludesLivePassLevel(t *testing.T) {
	h, mock := setupSummaryHandler(t)

	expectSummaryUsers(mock).AddRow(summaryTargetID, 42, "alice", "Alice", nil, nil, nil, 0, false)
	expectSummaryPrivacy(mock).AddRow(summaryTargetID, false, false, false, true, "public", false, []byte("{}"), false, false)
	mock.ExpectQuery(`FROM pass_progress p`).WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "xp", "config"}).
			AddRow(summaryTargetID, 300, []byte(`{"base_xp":100,"step_xp":25,"level_count":100}`)))
	expectSummaryCustomizations(mock)
	expectSummaryNicknameGifts(mock)

	c, w := testutil.NewGETContext("/api/v1/profiles/summary", map[string]string{"ids": summaryTargetID})
	h.GetProfileSummaries(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	got := decodeSummaries(t, w.Body.Bytes())[0]
	if got.PassLevel != 2 || got.PassLevelCount != 100 || got.PassLevelXP != 75 || got.PassLevelSpan != 150 {
		t.Fatalf("pass badge = %d/%d %d/%d, want 2/100 75/150",
			got.PassLevel, got.PassLevelCount, got.PassLevelXP, got.PassLevelSpan)
	}
}

func TestGetProfileSummaries_IncludesNicknameGift(t *testing.T) {
	h, mock := setupSummaryHandler(t)

	expectSummaryUsers(mock).AddRow(summaryTargetID, 42, "alice", "Alice", nil, nil, nil, 0, false)
	expectSummaryPrivacy(mock).AddRow(summaryTargetID, false, false, false, true, "public", false, []byte("{}"), false, false)
	expectSummaryCustomizations(mock)
	rows := expectSummaryNicknameGifts(mock)
	rows.AddRow(
		summaryTargetID, "gift-rec-1", "gift-cat-1", "podarok", "gifts/base.png", true,
		"Illuminaughty", "gifts/model.png", nil, nil,
		"bd-1", "Platinum", "#EEF1F6", "#9AA4B8", "#FFFFFF", "#141822", 3,
	)

	c, w := testutil.NewGETContext("/api/v1/profiles/summary", map[string]string{"ids": summaryTargetID})
	h.GetProfileSummaries(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	got := decodeSummaries(t, w.Body.Bytes())[0]
	if got.NicknameGift == nil {
		t.Fatal("expected nickname_gift in summary")
	}
	if got.NicknameGift.ID != "gift-rec-1" || !got.NicknameGift.IsUpgraded {
		t.Fatalf("unexpected nickname_gift: %+v", got.NicknameGift)
	}
	if got.NicknameGift.GiftLayerName == nil || *got.NicknameGift.GiftLayerName != "Illuminaughty" {
		t.Fatalf("unexpected model in nickname_gift: %+v", got.NicknameGift)
	}
	if got.NicknameGift.Backdrop == nil || got.NicknameGift.Backdrop.Name != "Platinum" {
		t.Fatalf("unexpected backdrop in nickname_gift: %+v", got.NicknameGift)
	}
}

func TestGetProfileSummaries_HidesNicknameGiftByGiftsVisibility(t *testing.T) {
	h, mock := setupSummaryHandler(t)

	expectSummaryUsers(mock).AddRow(summaryTargetID, 42, "alice", "Alice", nil, nil, nil, 0, false)
	expectSummaryPrivacy(mock).AddRow(
		summaryTargetID, false, false, false, true, "custom", false,
		[]byte(`{"gifts_visibility":"nobody"}`), false, false,
	)
	expectSummaryCustomizations(mock)
	rows := expectSummaryNicknameGifts(mock)
	rows.AddRow(
		summaryTargetID, "gift-rec-1", "gift-cat-1", "podarok", "gifts/base.png", false,
		nil, nil, nil, nil,
		nil, nil, nil, nil, nil, nil, nil,
	)

	c, w := testutil.NewGETContext("/api/v1/profiles/summary", map[string]string{"ids": summaryTargetID})
	h.GetProfileSummaries(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	got := decodeSummaries(t, w.Body.Bytes())[0]
	if got.NicknameGift != nil {
		t.Fatalf("nickname_gift must honor gifts_visibility=nobody, got %+v", got.NicknameGift)
	}
}

func TestGetProfileSummaries_FlairRespectsAudience(t *testing.T) {
	h, mock := setupSummaryHandler(t)

	expectSummaryUsers(mock).AddRow(summaryTargetID, 42, "alice", "Alice", nil, nil, "secret flair", 0, false)
	expectSummaryPrivacy(mock).AddRow(
		summaryTargetID, false, false, false, true, "custom", false,
		[]byte(`{"flair_visibility":"nobody"}`), false, false,
	)
	expectSummaryRoles(mock)
	expectSummaryCustomizations(mock)
	expectSummaryNicknameGifts(mock)

	c, w := testutil.NewGETContextWithClaims(
		"/api/v1/profiles/summary",
		map[string]string{"ids": summaryTargetID},
		&auth.Claims{UserID: summaryViewerID},
	)
	h.GetProfileSummaries(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	got := decodeSummaries(t, w.Body.Bytes())[0]
	if got.Flair != nil {
		t.Fatalf("flair must follow flair_visibility, got %q", *got.Flair)
	}
}
