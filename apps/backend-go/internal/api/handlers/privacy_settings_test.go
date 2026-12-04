package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/auth"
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
