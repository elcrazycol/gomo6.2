package moderation

import (
	"database/sql/driver"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
)

func profileRowRow() *sqlmock.Rows {
	return sqlmock.NewRows([]string{
		"username", "display_name", "bio", "flair", "avatar_url", "has_rich_bio",
	}).AddRow("oldname", "Старый ник", "старое био", "старый флейр", "avatars/old.png", false)
}

func TestUpdateUserProfile_ChangesAndAuditsFields(t *testing.T) {
	h, mock := setupHandler(t)
	expectModerator(mock, true)
	mock.ExpectQuery(staffRe).WithArgs(cardUserID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT username, COALESCE\(display_name, ''\).*FOR UPDATE`).
		WithArgs(cardUserID).WillReturnRows(profileRowRow())
	// Display name and bio are processed before username.
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE username = \$1 AND id != \$2\)`).
		WithArgs("newname", cardUserID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectExec(`UPDATE users SET updated_at = NOW\(\), display_name = \$1, bio = \$2, bio_json = NULL, bio_attachments = NULL, username = \$3 WHERE id = \$4`).
		WithArgs("Новый ник", "новое био", "newname", cardUserID).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`INSERT INTO moderation_actions`).
		WithArgs("u1", "edit_display_name", TargetUser, cardUserID, nil, nil, nil, "Старый ник", "Новый ник").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`INSERT INTO moderation_actions`).
		WithArgs("u1", "edit_bio", TargetUser, cardUserID, nil, nil, nil, "старое био", "новое био").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`INSERT INTO moderation_actions`).
		WithArgs("u1", "edit_username", TargetUser, cardUserID, nil, nil, nil, "oldname", "newname").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	c, w := newPOSTContext("/api/v1/moderation/users/"+cardUserID+"/profile", map[string]interface{}{
		"display_name": "Новый ник",
		"bio":          "новое био",
		"username":     "newname",
	}, claimsFor("u1"), map[string]string{"id": cardUserID})
	c.Request.Method = http.MethodPatch
	h.UpdateUserProfile(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
	var resp struct {
		Data struct {
			Username    string   `json:"username"`
			DisplayName string   `json:"display_name"`
			Bio         string   `json:"bio"`
			Changed     []string `json:"changed"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("bad JSON: %v", err)
	}
	if resp.Data.Username != "newname" || resp.Data.DisplayName != "Новый ник" || resp.Data.Bio != "новое био" {
		t.Fatalf("unexpected response: %+v", resp.Data)
	}
	if len(resp.Data.Changed) != 3 {
		t.Fatalf("expected 3 changed actions, got %v", resp.Data.Changed)
	}
}

func TestUpdateUserProfile_ClearsFieldsToNull(t *testing.T) {
	h, mock := setupHandler(t)
	expectModerator(mock, true)
	mock.ExpectQuery(staffRe).WithArgs(cardUserID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT username, COALESCE\(display_name, ''\).*FOR UPDATE`).
		WithArgs(cardUserID).WillReturnRows(profileRowRow())
	mock.ExpectExec(`UPDATE users SET updated_at = NOW\(\), display_name = NULL, bio = NULL, bio_json = NULL, bio_attachments = NULL, flair = NULL, avatar_url = NULL, avatar_animated = false WHERE id = \$1`).
		WithArgs(cardUserID).
		WillReturnResult(sqlmock.NewResult(0, 1))
	for _, args := range [][]driver.Value{
		{"u1", "edit_display_name", TargetUser, cardUserID, nil, nil, nil, "Старый ник", ""},
		{"u1", "edit_bio", TargetUser, cardUserID, nil, nil, nil, "старое био", ""},
		{"u1", "edit_flair", TargetUser, cardUserID, nil, nil, nil, "старый флейр", ""},
		{"u1", "edit_avatar", TargetUser, cardUserID, nil, nil, nil, "avatars/old.png", ""},
	} {
		mock.ExpectExec(`INSERT INTO moderation_actions`).WithArgs(args...).WillReturnResult(sqlmock.NewResult(0, 1))
	}
	mock.ExpectCommit()

	c, w := newPOSTContext("/api/v1/moderation/users/"+cardUserID+"/profile", map[string]interface{}{
		"display_name": "",
		"bio":          "",
		"flair":        "",
		"avatar_url":   "",
	}, claimsFor("u1"), map[string]string{"id": cardUserID})
	c.Request.Method = http.MethodPatch
	h.UpdateUserProfile(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
}

func TestUpdateUserProfile_RejectsTakenUsername(t *testing.T) {
	h, mock := setupHandler(t)
	expectModerator(mock, true)
	mock.ExpectQuery(staffRe).WithArgs(cardUserID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT username, COALESCE\(display_name, ''\).*FOR UPDATE`).
		WithArgs(cardUserID).WillReturnRows(profileRowRow())
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE username = \$1 AND id != \$2\)`).
		WithArgs("taken", cardUserID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectRollback()

	c, w := newPOSTContext("/api/v1/moderation/users/"+cardUserID+"/profile", map[string]interface{}{
		"username": "taken",
	}, claimsFor("u1"), map[string]string{"id": cardUserID})
	c.Request.Method = http.MethodPatch
	h.UpdateUserProfile(c)

	if w.Code != http.StatusConflict {
		t.Fatalf("expected 409, got %d (body: %s)", w.Code, w.Body.String())
	}
	var resp struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("bad JSON: %v", err)
	}
	if resp.Code != "username_taken" {
		t.Fatalf("expected username_taken code, got %q", resp.Code)
	}
}

func TestUpdateUserProfile_ProtectsStaffFromRegularModerator(t *testing.T) {
	h, mock := setupHandler(t)
	expectModerator(mock, true)
	mock.ExpectQuery(staffRe).WithArgs(cardUserID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`SELECT EXISTS \(SELECT 1 FROM user_roles WHERE user_id = \$1 AND role = 'admin'\)`).
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	c, w := newPOSTContext("/api/v1/moderation/users/"+cardUserID+"/profile", map[string]interface{}{
		"display_name": "Взлом",
	}, claimsFor("u1"), map[string]string{"id": cardUserID})
	h.UpdateUserProfile(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d (body: %s)", w.Code, w.Body.String())
	}
	var resp struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("bad JSON: %v", err)
	}
	if resp.Code != "staff_protected" {
		t.Fatalf("expected staff_protected, got %q", resp.Code)
	}
}

func TestUpdateUserProfile_AdminCanEditStaff(t *testing.T) {
	h, mock := setupHandler(t)
	expectModerator(mock, true)
	mock.ExpectQuery(staffRe).WithArgs(cardUserID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`SELECT EXISTS \(SELECT 1 FROM user_roles WHERE user_id = \$1 AND role = 'admin'\)`).
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT username, COALESCE\(display_name, ''\).*FOR UPDATE`).
		WithArgs(cardUserID).
		WillReturnRows(sqlmock.NewRows([]string{
			"username", "display_name", "bio", "flair", "avatar_url", "has_rich_bio",
		}).AddRow("staff", "Сотрудник", "", "", "", false))
	mock.ExpectExec(`UPDATE users SET updated_at = NOW\(\), display_name = \$1 WHERE id = \$2`).
		WithArgs("Исправленный", cardUserID).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`INSERT INTO moderation_actions`).
		WithArgs("u1", "edit_display_name", TargetUser, cardUserID, nil, nil, nil, "Сотрудник", "Исправленный").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	c, w := newPOSTContext("/api/v1/moderation/users/"+cardUserID+"/profile", map[string]interface{}{
		"display_name": "Исправленный",
	}, claimsFor("u1"), map[string]string{"id": cardUserID})
	c.Request.Method = http.MethodPatch
	h.UpdateUserProfile(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
}

func TestUpdateUserProfile_ValidatesUsernameAndFlair(t *testing.T) {
	h, mock := setupHandler(t)
	expectModerator(mock, true)

	c, w := newPOSTContext("/api/v1/moderation/users/"+cardUserID+"/profile", map[string]interface{}{
		"username": "bad name!",
	}, claimsFor("u1"), map[string]string{"id": cardUserID})
	h.UpdateUserProfile(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid username, got %d", w.Code)
	}

	expectModerator(mock, true)
	c, w = newPOSTContext("/api/v1/moderation/users/"+cardUserID+"/profile", map[string]interface{}{
		"flair": strings.Repeat("я", 101),
	}, claimsFor("u1"), map[string]string{"id": cardUserID})
	h.UpdateUserProfile(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for too-long flair, got %d", w.Code)
	}

	expectModerator(mock, true)
	c, w = newPOSTContext("/api/v1/moderation/users/"+cardUserID+"/profile", map[string]interface{}{},
		claimsFor("u1"), map[string]string{"id": cardUserID})
	h.UpdateUserProfile(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for empty patch, got %d", w.Code)
	}
}

func TestUpdateUserProfile_RejectsNonModerator(t *testing.T) {
	h, mock := setupHandler(t)
	expectModerator(mock, false)

	c, w := newPOSTContext("/api/v1/moderation/users/"+cardUserID+"/profile", map[string]interface{}{
		"display_name": "x",
	}, claimsFor("u1"), map[string]string{"id": cardUserID})
	h.UpdateUserProfile(c)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", w.Code)
	}
}
