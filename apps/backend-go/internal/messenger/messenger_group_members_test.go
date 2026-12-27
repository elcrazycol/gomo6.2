package messenger

import (
	"database/sql"
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/testutil"
)

func expectMemberPrivacyBatch(mock sqlmock.Sqlmock, viewerID string, rows *sqlmock.Rows) {
	mock.ExpectQuery(`SELECT u\.id::text, COALESCE\(ps\.private_profile, false\)`).
		WithArgs(sqlmock.AnyArg(), viewerID).
		WillReturnRows(rows)
}

func TestGetGroupMembers_PrivacyHidesPresence(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "alice"}
	c, w := testutil.NewGETContextWithParams("/api/v1/messenger/groups/"+testConv1+"/members", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM chat_members WHERE conversation_id = \$1 AND user_id = \$2\)`).
		WithArgs(testConv1, testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`SELECT\s+u\.id, u\.username, u\.display_name, u\.nickname_emoji_id, u\.avatar_url,\s+cm\.role, cm\.joined_at,\s+u\.is_online, u\.last_seen_at`).
		WithArgs(testConv1).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "username", "display_name", "nickname_emoji_id", "avatar_url",
			"role", "joined_at", "is_online", "last_seen_at",
		}).
			AddRow(testUser1, "alice", "Alice", nil, nil, "admin", "2026-12-27T10:00:00Z", true, "2026-12-20T10:00:00Z").
			AddRow(testUser2, "bob", "Bob", nil, nil, "member", "2026-12-27T10:00:00Z", true, "2026-12-20T10:00:00Z"))

	// Bob hid both online status and last seen; Alice still sees her own row.
	privacyRows := sqlmock.NewRows([]string{
		"user_id", "private_profile", "private_hide_avatar", "private_hide_stats",
		"show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me",
	}).
		AddRow(testUser1, false, false, false, true, "public", false, []byte(`{}`), false, false).
		AddRow(testUser2, false, false, false, false, "custom", false,
			[]byte(`{"online_visibility":"nobody","last_seen_visibility":"nobody"}`), false, false)
	expectMemberPrivacyBatch(mock, testUser1, privacyRows)

	handler.GetGroupMembers(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("bad json: %v", err)
	}
	if len(data) != 2 {
		t.Fatalf("expected 2 members, got %d", len(data))
	}
	byUser := map[string]map[string]interface{}{}
	for _, raw := range data {
		row := raw.(map[string]interface{})
		byUser[row["user_id"].(string)] = row
	}
	if online, _ := byUser[testUser1]["is_online"].(bool); !online {
		t.Fatalf("owner must keep own presence: %#v", byUser[testUser1])
	}
	if byUser[testUser1]["last_seen_at"] == nil {
		t.Fatalf("owner must keep own last_seen: %#v", byUser[testUser1])
	}
	if online, _ := byUser[testUser2]["is_online"].(bool); online {
		t.Fatalf("hidden online status must be false: %#v", byUser[testUser2])
	}
	if byUser[testUser2]["last_seen_at"] != nil {
		t.Fatalf("hidden last_seen must be omitted: %#v", byUser[testUser2])
	}
}

func TestGetGroupMembers_LastSeenAudienceOnly(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "alice"}
	c, w := testutil.NewGETContextWithParams("/api/v1/messenger/groups/"+testConv1+"/members", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM chat_members WHERE conversation_id = \$1 AND user_id = \$2\)`).
		WithArgs(testConv1, testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`SELECT\s+u\.id, u\.username, u\.display_name, u\.nickname_emoji_id, u\.avatar_url,\s+cm\.role, cm\.joined_at,\s+u\.is_online, u\.last_seen_at`).
		WithArgs(testConv1).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "username", "display_name", "nickname_emoji_id", "avatar_url",
			"role", "joined_at", "is_online", "last_seen_at",
		}).AddRow(testUser1, "alice", "Alice", nil, nil, "admin", "2026-12-27T10:00:00Z", false, nil).
			AddRow(testUser2, "bob", "Bob", nil, nil, "member", "2026-12-27T10:00:00Z", true, "2026-12-20T10:00:00Z"))

	privacyRows := sqlmock.NewRows([]string{
		"user_id", "private_profile", "private_hide_avatar", "private_hide_stats",
		"show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me",
	}).
		AddRow(testUser1, false, false, false, true, "public", false, []byte(`{}`), false, false).
		AddRow(testUser2, false, false, false, true, "custom", false,
			[]byte(`{"online_visibility":"everyone","last_seen_visibility":"nobody"}`), false, false)
	expectMemberPrivacyBatch(mock, testUser1, privacyRows)

	handler.GetGroupMembers(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("bad json: %v", err)
	}
	byUser := map[string]map[string]interface{}{}
	for _, raw := range data {
		row := raw.(map[string]interface{})
		byUser[row["user_id"].(string)] = row
	}
	if online, _ := byUser[testUser2]["is_online"].(bool); !online {
		t.Fatalf("online status is public and must remain visible: %#v", byUser[testUser2])
	}
	if byUser[testUser2]["last_seen_at"] != nil {
		t.Fatalf("last_seen is hidden and must be omitted: %#v", byUser[testUser2])
	}
}

func TestGetGroupMembers_PrivacyLookupFailureFailsClosed(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "alice"}
	c, w := testutil.NewGETContextWithParams("/api/v1/messenger/groups/"+testConv1+"/members", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM chat_members WHERE conversation_id = \$1 AND user_id = \$2\)`).
		WithArgs(testConv1, testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`SELECT\s+u\.id, u\.username, u\.display_name, u\.nickname_emoji_id, u\.avatar_url,\s+cm\.role, cm\.joined_at,\s+u\.is_online, u\.last_seen_at`).
		WithArgs(testConv1).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "username", "display_name", "nickname_emoji_id", "avatar_url",
			"role", "joined_at", "is_online", "last_seen_at",
		}).AddRow(testUser2, "bob", "Bob", nil, nil, "member", "2026-12-27T10:00:00Z", true, "2026-12-20T10:00:00Z"))
	mock.ExpectQuery(`SELECT u\.id::text, COALESCE\(ps\.private_profile, false\)`).
		WithArgs(sqlmock.AnyArg(), testUser1).
		WillReturnError(sql.ErrConnDone)

	handler.GetGroupMembers(c)
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500 fail-closed on privacy lookup error, got %d (body: %s)", w.Code, w.Body.String())
	}
}
