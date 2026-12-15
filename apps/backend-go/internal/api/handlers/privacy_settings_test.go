package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/privacy"
)

const privacyV2UserID = "550e8400-e29b-41d4-a716-446655440077"

func setupPrivacyV2(t *testing.T) (*PrivacySettingsHandler, sqlmock.Sqlmock) {
	t.Helper()
	handler, mock := setupProfilesHandler(t)
	return NewPrivacySettingsHandler(handler.db), mock
}

func privacyV2Claims() *auth.Claims {
	return &auth.Claims{UserID: privacyV2UserID, Username: "alice"}
}

func TestPrivacySettingsGet_DefaultsToPublic(t *testing.T) {
	handler, mock := setupPrivacyV2(t)
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\), COALESCE\(anonymous_mode, false\),`).
		WithArgs(privacyV2UserID).
		WillReturnError(sql.ErrNoRows)

	c, w := newGETContextWithClaims("/api/v1/privacy/settings", nil, privacyV2Claims())
	handler.Get(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Data struct {
			Preset   string         `json:"preset"`
			Settings privacy.Config `json:"settings"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
	if resp.Data.Preset != privacy.PresetPublic {
		t.Fatalf("expected the public preset, got %q", resp.Data.Preset)
	}
	if resp.Data.Settings.ProfileVisibility != privacy.AudienceEveryone {
		t.Fatalf("expected everyone visibility, got %q", resp.Data.Settings.ProfileVisibility)
	}
}

func TestPrivacySettingsGet_ReturnsStoredConfig(t *testing.T) {
	handler, mock := setupPrivacyV2(t)
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\), COALESCE\(anonymous_mode, false\),`).
		WithArgs(privacyV2UserID).
		WillReturnRows(sqlmock.NewRows([]string{"preset", "anonymous_mode", "visibility"}).
			AddRow("custom", false, []byte(`{"profile_visibility":"friends","threads_visibility":"nobody"}`)))

	c, w := newGETContextWithClaims("/api/v1/privacy/settings", nil, privacyV2Claims())
	handler.Get(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Data struct {
			Preset   string `json:"preset"`
			Settings struct {
				ProfileVisibility string `json:"profile_visibility"`
				ThreadsVisibility string `json:"threads_visibility"`
			} `json:"settings"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
	if resp.Data.Preset != privacy.PresetCustom {
		t.Fatalf("expected custom, got %q", resp.Data.Preset)
	}
	if resp.Data.Settings.ProfileVisibility != "friends" || resp.Data.Settings.ThreadsVisibility != "nobody" {
		t.Fatalf("unexpected stored config: %+v", resp.Data.Settings)
	}
}

func TestPrivacySettingsGet_RequiresAuth(t *testing.T) {
	handler, _ := setupPrivacyV2(t)
	c, w := newGETContextWithClaims("/api/v1/privacy/settings", nil, nil)
	handler.Get(c)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

func TestPrivacySettingsPut_PresetWritesConfigAndLegacyColumns(t *testing.T) {
	handler, mock := setupPrivacyV2(t)

	// Applies the private preset: profile and content become friends-only, so
	// the legacy private_profile/private_hide_threads flags must follow.
	// The public avatar is media, not an audience — the preset keeps it.
	mock.ExpectQuery(`SELECT COALESCE\(visibility->>'public_avatar_url', ''\)`).
		WithArgs(privacyV2UserID).
		WillReturnRows(sqlmock.NewRows([]string{"public_avatar_url"}).AddRow("u1/public.png"))
	mock.ExpectExec(`INSERT INTO privacy_settings`).
		WithArgs(
			privacyV2UserID, privacy.PresetPrivate, false,
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
		).
		WillReturnResult(sqlmock.NewResult(0, 1))
	_ = mock

	c, w := newPOSTContext("/api/v1/privacy/settings", map[string]interface{}{"preset": privacy.PresetPrivate}, privacyV2Claims(), nil)
	handler.Put(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Data struct {
			Preset   string `json:"preset"`
			Settings struct {
				ProfileVisibility string `json:"profile_visibility"`
				DMPolicy          string `json:"dm_policy"`
				PublicAvatarURL   string `json:"public_avatar_url"`
			} `json:"settings"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
	if resp.Data.Preset != privacy.PresetPrivate {
		t.Fatalf("expected private, got %q", resp.Data.Preset)
	}
	if resp.Data.Settings.ProfileVisibility != "friends" || resp.Data.Settings.DMPolicy != "friends" {
		t.Fatalf("unexpected applied preset: %+v", resp.Data.Settings)
	}
	if resp.Data.Settings.PublicAvatarURL != "u1/public.png" {
		t.Fatalf("preset dropped the public avatar: %q", resp.Data.Settings.PublicAvatarURL)
	}
}

func TestPrivacySettingsPut_CustomForcesCustomPreset(t *testing.T) {
	handler, mock := setupPrivacyV2(t)
	mock.ExpectExec(`INSERT INTO privacy_settings`).
		WithArgs(
			privacyV2UserID, privacy.PresetCustom, false,
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
		).
		WillReturnResult(sqlmock.NewResult(0, 1))

	full := privacy.PublicPreset()
	full.WallVisibility = privacy.AudienceNobody
	body := map[string]interface{}{
		"preset":   privacy.PresetCustom,
		"settings": full,
	}
	c, w := newPOSTContext("/api/v1/privacy/settings", body, privacyV2Claims(), nil)
	handler.Put(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Data struct {
			Preset   string `json:"preset"`
			Settings struct {
				WallVisibility string `json:"wall_visibility"`
			} `json:"settings"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
	if resp.Data.Preset != privacy.PresetCustom {
		t.Fatalf("expected a custom preset, got %q", resp.Data.Preset)
	}
	if resp.Data.Settings.WallVisibility != "nobody" {
		t.Fatalf("expected wall_visibility=nobody, got %q", resp.Data.Settings.WallVisibility)
	}
}

func TestPrivacySettingsPut_RejectsUnknownPresetAndAudience(t *testing.T) {
	handler, _ := setupPrivacyV2(t)

	c, w := newPOSTContext("/api/v1/privacy/settings", map[string]interface{}{"preset": "secret"}, privacyV2Claims(), nil)
	handler.Put(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for an unknown preset, got %d", w.Code)
	}

	c, w = newPOSTContext("/api/v1/privacy/settings", map[string]interface{}{
		"preset":   privacy.PresetCustom,
		"settings": map[string]interface{}{"profile_visibility": "somebody"},
	}, privacyV2Claims(), nil)
	handler.Put(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for an invalid audience, got %d: %s", w.Code, w.Body.String())
	}
}

// TestPrivacySettingsPut_RejectsExternalPublicAvatar: the public avatar is
// loaded by other viewers' browsers, so it must be our own storage — an
// external URL would expose every viewer's IP to a third-party server.
func TestPrivacySettingsPut_RejectsExternalPublicAvatar(t *testing.T) {
	handler, _ := setupPrivacyV2(t)

	full := privacy.PublicPreset()
	full.PublicAvatarURL = "https://evil.example/track.gif"
	c, w := newPOSTContext("/api/v1/privacy/settings", map[string]interface{}{
		"preset":   privacy.PresetCustom,
		"settings": full,
	}, privacyV2Claims(), nil)
	handler.Put(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

// TestPrivacySettingsPut_StoresPublicAvatar: a stored key round-trips through
// the visibility blob and comes back on GET.
func TestPrivacySettingsPut_StoresPublicAvatar(t *testing.T) {
	handler, mock := setupPrivacyV2(t)

	mock.ExpectExec(`INSERT INTO privacy_settings`).
		WithArgs(
			privacyV2UserID, privacy.PresetCustom, false,
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
			sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(),
		).
		WillReturnResult(sqlmock.NewResult(0, 1))

	full := privacy.PublicPreset()
	full.AvatarVisibility = privacy.AudienceNobody
	full.PublicAvatarURL = privacyV2UserID + "/public_avatar_1.png"
	c, w := newPOSTContext("/api/v1/privacy/settings", map[string]interface{}{
		"preset":   privacy.PresetCustom,
		"settings": full,
	}, privacyV2Claims(), nil)
	handler.Put(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Data struct {
			Settings struct {
				PublicAvatarURL string `json:"public_avatar_url"`
			} `json:"settings"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
	if resp.Data.Settings.PublicAvatarURL != full.PublicAvatarURL {
		t.Fatalf("public avatar not stored: %q", resp.Data.Settings.PublicAvatarURL)
	}
}

// TestPrivacySettingsGet_DropsUnsafePublicAvatar: a value written behind the
// handler's back (generic CRUD) is not echoed back as usable settings.
func TestPrivacySettingsGet_DropsUnsafePublicAvatar(t *testing.T) {
	handler, mock := setupPrivacyV2(t)
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\), COALESCE\(anonymous_mode, false\),`).
		WithArgs(privacyV2UserID).
		WillReturnRows(sqlmock.NewRows([]string{"preset", "anonymous_mode", "visibility"}).
			AddRow("custom", false, []byte(`{"avatar_visibility":"nobody","public_avatar_url":"https://evil.example/x.png"}`)))

	c, w := newGETContextWithClaims("/api/v1/privacy/settings", nil, privacyV2Claims())
	handler.Get(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Data struct {
			Settings struct {
				PublicAvatarURL string `json:"public_avatar_url"`
			} `json:"settings"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
	if resp.Data.Settings.PublicAvatarURL != "" {
		t.Fatalf("expected the external URL to be dropped, got %q", resp.Data.Settings.PublicAvatarURL)
	}
}

// TestApplyProfileVisibility_ServesPublicAvatar: the profile header follows the
// same avatar resolver as the lists — a stranger gets the public avatar, not an
// empty slot, and the owner still sees the real one.
func TestApplyProfileVisibility_ServesPublicAvatar(t *testing.T) {
	realAvatar := "u1/real.png"
	vis := privacy.ProfileVisibility{Config: privacy.Config{
		AvatarVisibility: privacy.AudienceFriends,
		PublicAvatarURL:  "u1/public.png",
	}}

	stranger := models.User{ID: "u1", AvatarURL: &realAvatar}
	applyProfileVisibility(&stranger, vis, "stranger")
	if stranger.AvatarURL == nil || *stranger.AvatarURL != "u1/public.png" {
		t.Fatalf("expected the public avatar for a stranger, got %v", stranger.AvatarURL)
	}

	owner := models.User{ID: "u1", AvatarURL: &realAvatar}
	applyProfileVisibility(&owner, vis, "u1")
	if owner.AvatarURL == nil || *owner.AvatarURL != realAvatar {
		t.Fatalf("expected the real avatar for the owner, got %v", owner.AvatarURL)
	}
}

// TestApplyProfileVisibility_NoFallbackWhenIdentityHidden: a blocked viewer
// gets no face at all.
func TestApplyProfileVisibility_NoFallbackWhenIdentityHidden(t *testing.T) {
	realAvatar := "u1/real.png"
	vis := privacy.ProfileVisibility{
		Blocked: true, Filter: true, HideAvatar: true,
		Config: privacy.Config{PublicAvatarURL: "u1/public.png"},
	}
	viewer := models.User{ID: "u1", AvatarURL: &realAvatar}
	applyProfileVisibility(&viewer, vis, "blocked-viewer")
	if viewer.AvatarURL != nil {
		t.Fatalf("expected no avatar for a blocked viewer, got %q", *viewer.AvatarURL)
	}
}
