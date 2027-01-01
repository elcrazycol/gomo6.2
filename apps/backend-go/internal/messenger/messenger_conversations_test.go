package messenger

import (
	"net/http"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/crypto"
	"github.com/gomo6/backend/internal/testutil"
)

// ─── ListConversations ───────────────────────────────────────────────────────

func TestListConversations_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContext("/api/v1/messenger/conversations", nil)
	c.Set("claims", claims)

	now := time.Now()
	rows := sqlmock.NewRows([]string{
		"id", "last_message_at", "last_message_preview",
		"last_message_sender_id", "pinned_message_id", "updated_at",
		"unread_count", "is_muted", "blocked_by_me", "presence_hidden", "is_group", "group_name", "group_avatar_url", "is_notes", "encryption_mode", "member_count",

		"other_id", "other_username", "other_display_name", "other_nickname_emoji_id",
		"other_avatar_url", "other_account_number", "other_is_online", "other_last_seen_at", "other_last_read_at",
		"last_read_at",
		"pinned_at",
		"other_is_bot", "other_menu_button",
	}).
		AddRow(testConv1, now, "Hello!", testUser2, nil, now, 3, false, false, false, false, nil, nil, false, "server", 2, testUser2, "alice", "Alice", "emoji-1", nil, 1001, true, nil, now, now.Add(-time.Hour), now, true, `{"type":"web_app","text":"Open","web_app":{"url":"https://app.example.com/mini"}}`).
		AddRow(testConv2, now.Add(-time.Hour), "Hey there", testUser3, nil, now, 0, false, false, false, false, nil, nil, false, "server", 2, testUser3, "bob", "Bob", "emoji-2", "avatar.jpg", 1002, false, now.Add(-time.Hour), now.Add(-2*time.Hour), nil, nil, false, nil)

	mock.ExpectQuery(`SELECT.*FROM chat_members cm.*LEFT JOIN`).
		WithArgs(testUser1).
		WillReturnRows(rows)

	handler.ListConversations(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}

	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if len(data) != 2 {
		t.Fatalf("expected 2 conversations, got %d", len(data))
	}
	// MY read line must be part of the response: the client places the unread
	// marker from it (and it was missing — only the peer's was selected).
	first := data[0].(map[string]interface{})
	second := data[1].(map[string]interface{})
	if first["last_read_at"] == nil {
		t.Fatalf("expected last_read_at on the first conversation, got nil: %v", first)
	}
	if second["last_read_at"] != nil {
		t.Fatalf("expected no last_read_at on the second conversation, got %v", second["last_read_at"])
	}
	if first["is_pinned"] != true || first["pinned_at"] == nil {
		t.Fatalf("expected first conversation pinned with pinned_at, got %v / %v", first["is_pinned"], first["pinned_at"])
	}
	if second["is_pinned"] == true || second["pinned_at"] != nil {
		t.Fatalf("expected second conversation unpinned, got %v / %v", second["is_pinned"], second["pinned_at"])
	}
	if first["other_is_bot"] != true {
		t.Fatalf("expected other_is_bot on the bot conversation, got %v", first["other_is_bot"])
	}
	menu, ok := first["other_menu_button"].(map[string]interface{})
	if !ok || menu["type"] != "web_app" {
		t.Fatalf("expected other_menu_button web_app, got %#v", first["other_menu_button"])
	}
	if second["other_is_bot"] == true || second["other_menu_button"] != nil {
		t.Fatalf("expected no bot metadata on the human conversation, got %v / %v", second["other_is_bot"], second["other_menu_button"])
	}
}

// Regression: a group with N members used to return N-1 duplicate rows because
// the peer-membership join was not restricted to 1:1 chats. The query must
// scope cm2 to c.is_group = false and return exactly one row per group.
func TestListConversations_GroupNotDuplicated(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContext("/api/v1/messenger/conversations", nil)
	c.Set("claims", claims)

	now := time.Now()
	rows := sqlmock.NewRows([]string{
		"id", "last_message_at", "last_message_preview",
		"last_message_sender_id", "pinned_message_id", "updated_at",
		"unread_count", "is_muted", "blocked_by_me", "presence_hidden", "is_group", "group_name", "group_avatar_url", "is_notes", "encryption_mode", "member_count",
		"other_id", "other_username", "other_display_name", "other_nickname_emoji_id",
		"other_avatar_url", "other_account_number", "other_is_online", "other_last_seen_at", "other_last_read_at",
		"last_read_at",
		"pinned_at",
		"other_is_bot", "other_menu_button",
	}).AddRow(testConv1, now, "group msg", testUser2, nil, now, 1, false, false, false, true, "Friends", nil, false, "server", 5, nil, nil, nil, nil, nil, nil, nil, nil, nil, nil, nil, false, nil)

	mock.ExpectQuery(`LEFT JOIN chat_members cm2 ON cm2\.conversation_id = cm\.conversation_id AND cm2\.user_id != \$1 AND c\.is_group = false`).
		WithArgs(testUser1).
		WillReturnRows(rows)

	handler.ListConversations(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(data) != 1 {
		t.Fatalf("expected one group row, got %d", len(data))
	}
	row := data[0].(map[string]interface{})
	if row["is_group"] != true || row["group_name"] != "Friends" {
		t.Fatalf("unexpected group row: %#v", row)
	}
}

func TestListConversations_Empty(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContext("/api/v1/messenger/conversations", nil)
	c.Set("claims", claims)

	rows := sqlmock.NewRows([]string{
		"id", "last_message_at", "last_message_preview",
		"last_message_sender_id", "pinned_message_id", "updated_at",
		"unread_count", "is_muted", "blocked_by_me", "presence_hidden", "is_group", "group_name", "group_avatar_url", "is_notes", "encryption_mode", "member_count",

		"other_id", "other_username", "other_display_name", "other_nickname_emoji_id",
		"other_avatar_url", "other_account_number", "other_is_online", "other_last_seen_at", "other_last_read_at",
		"last_read_at",
		"pinned_at",
		"other_is_bot", "other_menu_button",
	})

	mock.ExpectQuery(`SELECT.*FROM chat_members cm.*`).
		WithArgs(testUser1).
		WillReturnRows(rows)

	handler.ListConversations(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}

	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if len(data) != 0 {
		t.Fatalf("expected 0 conversations, got %d", len(data))
	}
}

func TestListConversations_PeerBlockedErasesRow(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContext("/api/v1/messenger/conversations", nil)
	c.Set("claims", claims)

	now := time.Now()
	oldSeen := now.Add(-30 * 24 * time.Hour)
	// What the SQL returns for the blocked side: preview/avatar/pin/read line
	// already masked, presence collapsed and presence_hidden set.
	rows := sqlmock.NewRows([]string{
		"id", "last_message_at", "last_message_preview",
		"last_message_sender_id", "pinned_message_id", "updated_at",
		"unread_count", "is_muted", "blocked_by_me", "presence_hidden", "is_group", "group_name", "group_avatar_url", "is_notes", "encryption_mode", "member_count",

		"other_id", "other_username", "other_display_name", "other_nickname_emoji_id",
		"other_avatar_url", "other_account_number", "other_is_online", "other_last_seen_at", "other_last_read_at",
		"last_read_at",
		"pinned_at",
		"other_is_bot", "other_menu_button",
	}).AddRow(
		testConv1, now, nil, testUser2, nil, now,
		0, false, false, true, false, nil, nil, false, "server", 2,
		testUser2, "alice", "Alice", nil, nil, 1001, false, oldSeen, nil, nil, nil,
		false, nil,
	)

	mock.ExpectQuery(`SELECT.*FROM chat_members cm.*`).
		WithArgs(testUser1).
		WillReturnRows(rows)

	handler.ListConversations(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if len(data) != 1 {
		t.Fatalf("expected 1 conversation, got %d", len(data))
	}
	first := data[0].(map[string]interface{})
	if first["blocked_by_me"] == true {
		t.Fatal("the blocked side must never receive blocked_by_me")
	}
	if first["presence_hidden"] != true {
		t.Fatalf("expected presence_hidden=true for the blocked side, got %v", first["presence_hidden"])
	}
	if first["other_is_online"] != false {
		t.Fatalf("the peer must look offline, got %v", first["other_is_online"])
	}
	if first["last_message_preview"] != nil {
		t.Fatalf("history preview must be erased, got %v", first["last_message_preview"])
	}
	if first["pinned_message_id"] != nil || first["other_last_read_at"] != nil {
		t.Fatalf("pin/read line must be erased, got %#v", first)
	}
	if first["other_avatar_url"] != nil {
		t.Fatalf("avatar must be a placeholder, got %v", first["other_avatar_url"])
	}
	if unread, _ := first["unread_count"].(float64); unread != 0 {
		t.Fatalf("unread badge must be cleared, got %v", first["unread_count"])
	}
	seenRaw, _ := first["other_last_seen_at"].(string)
	seen, err := time.Parse(time.RFC3339, seenRaw)
	if err != nil {
		t.Fatalf("last_seen_at is not RFC3339: %q", seenRaw)
	}
	if time.Since(seen) < 7*24*time.Hour {
		t.Fatalf("blocked peer must look long offline, got %s", seenRaw)
	}
}

func TestListConversations_BlockerKeepsPeerAsBefore(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContext("/api/v1/messenger/conversations", nil)
	c.Set("claims", claims)

	now := time.Now()
	// The blocker: only blocked_by_me flips. The peer keeps avatar, preview,
	// real presence and the read line.
	rows := sqlmock.NewRows([]string{
		"id", "last_message_at", "last_message_preview",
		"last_message_sender_id", "pinned_message_id", "updated_at",
		"unread_count", "is_muted", "blocked_by_me", "presence_hidden", "is_group", "group_name", "group_avatar_url", "is_notes", "encryption_mode", "member_count",

		"other_id", "other_username", "other_display_name", "other_nickname_emoji_id",
		"other_avatar_url", "other_account_number", "other_is_online", "other_last_seen_at", "other_last_read_at",
		"last_read_at",
		"pinned_at",
		"other_is_bot", "other_menu_button",
	}).AddRow(
		testConv1, now, "Hello!", testUser2, nil, now,
		2, false, true, false, false, nil, nil, false, "server", 2,
		testUser2, "alice", "Alice", "emoji-1", "alice.png", 1001, true, now, now, now, nil,
		false, nil,
	)

	mock.ExpectQuery(`SELECT.*FROM chat_members cm.*`).
		WithArgs(testUser1).
		WillReturnRows(rows)

	handler.ListConversations(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	first := data[0].(map[string]interface{})
	if first["blocked_by_me"] != true {
		t.Fatalf("expected blocked_by_me for the blocker, got %v", first["blocked_by_me"])
	}
	if first["presence_hidden"] == true {
		t.Fatal("the blocker must keep the real presence")
	}
	if first["other_is_online"] != true {
		t.Fatalf("the blocker sees the peer online, got %v", first["other_is_online"])
	}
	if first["other_avatar_url"] != "alice.png" || first["last_message_preview"] == nil {
		t.Fatalf("the blocker must keep avatar and a preview, got %#v", first)
	}
}

func TestListConversations_Unauthenticated(t *testing.T) {
	handler, _ := setupMessengerHandler(t)
	c, w := testutil.NewGETContext("/api/v1/messenger/conversations", nil)

	handler.ListConversations(c)

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

func TestListConversations_DecryptionFailureNoCiphertextLeak(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContext("/api/v1/messenger/conversations", nil)
	c.Set("claims", claims)

	now := time.Now()
	rows := sqlmock.NewRows([]string{
		"id", "last_message_at", "last_message_preview",
		"last_message_sender_id", "pinned_message_id", "updated_at",
		"unread_count", "is_muted", "blocked_by_me", "presence_hidden", "is_group", "group_name", "group_avatar_url", "is_notes", "encryption_mode", "member_count",

		"other_id", "other_username", "other_display_name", "other_nickname_emoji_id",
		"other_avatar_url", "other_account_number", "other_is_online", "other_last_seen_at", "other_last_read_at",
		"last_read_at",
		"pinned_at",
		"other_is_bot", "other_menu_button",
	}).AddRow(testConv1, now, "not-a-valid-ciphertext!", testUser2, nil, now, 3, false, false, false, false, nil, nil, false, "server", 2, testUser2, "alice", "Alice", "emoji-1", nil, 1001, true, nil, nil, nil, nil, false, nil)

	mock.ExpectQuery(`SELECT.*FROM chat_members cm.*`).
		WithArgs(testUser1).
		WillReturnRows(rows)

	handler.ListConversations(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}

	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if len(data) != 1 {
		t.Fatalf("expected 1 conversation, got %d", len(data))
	}
	first := data[0].(map[string]interface{})
	preview := first["last_message_preview"]
	if preview == "not-a-valid-ciphertext!" {
		t.Fatal("ciphertext preview must never be returned to the client")
	}
	if preview != crypto.DecryptionFailedPlaceholder {
		t.Errorf("expected placeholder preview %q, got %v", crypto.DecryptionFailedPlaceholder, preview)
	}
}

func TestListConversations_DBError(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContext("/api/v1/messenger/conversations", nil)
	c.Set("claims", claims)

	mock.ExpectQuery(`SELECT.*FROM chat_members cm.*`).
		WithArgs(testUser1).
		WillReturnError(sqlmock.ErrCancelled)

	handler.ListConversations(c)

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", w.Code)
	}
}

// ─── GetOrCreateConversation ─────────────────────────────────────────────────

func TestGetOrCreateConversation_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := map[string]string{"user_id": testUser2}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations", body, claims, nil)

	// Check user exists
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\),`).
		WithArgs(testUser2).
		WillReturnRows(sqlmock.NewRows([]string{"exists", "is_service"}).AddRow(true, false))

	// 1:1 write gate (blocks / friends-only inbox).
	expectDirectMessageAllowed(mock, testUser1, testUser2)

	// Atomic find-or-create via DB function
	mock.ExpectQuery(`SELECT find_or_create_conversation\(\$1, \$2\)`).
		WithArgs(testUser1, testUser2).
		WillReturnRows(sqlmock.NewRows([]string{"find_or_create_conversation"}).AddRow(testConv1))

	handler.GetOrCreateConversation(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}

	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if data["conversation_id"] != testConv1 {
		t.Fatalf("expected conv-existing, got %v", data["conversation_id"])
	}
}

func TestGetOrCreateConversation_CreatesNew(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := map[string]string{"user_id": testUser2}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations", body, claims, nil)

	// Check user exists
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\),`).
		WithArgs(testUser2).
		WillReturnRows(sqlmock.NewRows([]string{"exists", "is_service"}).AddRow(true, false))

	expectDirectMessageAllowed(mock, testUser1, testUser2)

	// Atomic find-or-create via DB function — returns new conversation
	mock.ExpectQuery(`SELECT find_or_create_conversation\(\$1, \$2\)`).
		WithArgs(testUser1, testUser2).
		WillReturnRows(sqlmock.NewRows([]string{"find_or_create_conversation"}).AddRow(testConv1))

	handler.GetOrCreateConversation(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}

	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if data["conversation_id"] != testConv1 {
		t.Fatalf("expected conv-new, got %v", data["conversation_id"])
	}
}

func TestGetOrCreateConversation_UserNotFound(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := map[string]string{"user_id": testUser999}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations", body, claims, nil)

	// Check user exists — nope
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\),`).
		WithArgs(testUser999).
		WillReturnRows(sqlmock.NewRows([]string{"exists", "is_service"}).AddRow(false, false))

	handler.GetOrCreateConversation(c)

	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for nonexistent user, got %d", w.Code)
	}
}

func TestGetOrCreateConversation_SelfChat(t *testing.T) {
	handler, _ := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := map[string]string{"user_id": testUser1}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations", body, claims, nil)

	handler.GetOrCreateConversation(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetOrCreateConversation_MissingUserID(t *testing.T) {
	handler, _ := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := map[string]string{}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations", body, claims, nil)

	handler.GetOrCreateConversation(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetOrCreateConversation_Unauthenticated(t *testing.T) {
	handler, _ := setupMessengerHandler(t)
	body := map[string]string{"user_id": testUser2}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations", body, nil, nil)

	handler.GetOrCreateConversation(c)

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

// ─── LeaveConversation ───────────────────────────────────────────────────────

func TestLeaveConversation_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewDELETEContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/leave", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectConversationAccess(mock, testConv1, testUser1, "", false, false, false, "server")

	// Delete membership
	mock.ExpectExec(`DELETE FROM chat_members WHERE conversation_id = \$1 AND user_id = \$2`).
		WithArgs(testConv1, testUser1).
		WillReturnResult(sqlmock.NewResult(1, 1))

	handler.LeaveConversation(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}
}

func TestLeaveConversation_GroupLastAdminRejected(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewDELETEContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/leave", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectConversationAccess(mock, testConv1, testUser1, "", true, false, false, "server")
	mock.ExpectQuery(`SELECT\s+EXISTS\(SELECT 1 FROM chat_members WHERE conversation_id = \$1 AND user_id = \$2 AND role = 'admin'\),\s+\(SELECT COUNT\(\*\) FROM chat_members WHERE conversation_id = \$1 AND role = 'admin'\)`).
		WithArgs(testConv1, testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"is_admin", "admin_count"}).AddRow(true, 1))

	handler.LeaveConversation(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for last admin leaving, got %d: %s", w.Code, w.Body.String())
	}
}

func TestLeaveConversation_NotMember(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewDELETEContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/leave", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectNoConversationAccess(mock, testConv1, testUser1)

	handler.LeaveConversation(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", w.Code)
	}
}

func TestLeaveConversation_Unauthenticated(t *testing.T) {
	handler, _ := setupMessengerHandler(t)
	c, w := testutil.NewDELETEContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/leave", nil, map[string]string{"id": testConv1})

	handler.LeaveConversation(c)

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

// ─── Notes (client-side E2E self-chat) ───────────────────────────────────────

func TestGetOrCreateNotesConversation_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/notes", nil, claims, nil)

	mock.ExpectQuery(`SELECT find_or_create_notes_conversation\(\$1\)`).
		WithArgs(testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"find_or_create_notes_conversation"}).AddRow(testConv1))

	handler.GetOrCreateNotesConversation(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}

	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if data["conversation_id"] != testConv1 {
		t.Fatalf("expected notes conv id, got %v", data["conversation_id"])
	}
	if data["is_notes"] != true {
		t.Fatalf("expected is_notes=true, got %v", data["is_notes"])
	}
}

func TestGetOrCreateNotesConversation_Unauthenticated(t *testing.T) {
	handler, _ := setupMessengerHandler(t)
	c, w := testutil.NewPOSTContext("/api/v1/messenger/notes", nil, nil, nil)

	handler.GetOrCreateNotesConversation(c)

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

func TestListConversations_NotesPreviewPassthrough(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContext("/api/v1/messenger/conversations", nil)
	c.Set("claims", claims)

	now := time.Now()
	// The notes conversation has exactly one member and no "other" user.
	ciphertext := "e2enote1:abcdefghijklmnopqrstuvwxyz0123456789"
	rows := sqlmock.NewRows([]string{
		"id", "last_message_at", "last_message_preview",
		"last_message_sender_id", "pinned_message_id", "updated_at",
		"unread_count", "is_muted", "blocked_by_me", "presence_hidden", "is_group", "group_name", "group_avatar_url", "is_notes", "encryption_mode", "member_count",

		"other_id", "other_username", "other_display_name", "other_nickname_emoji_id",
		"other_avatar_url", "other_account_number", "other_is_online", "other_last_seen_at", "other_last_read_at",
		"last_read_at",
		"pinned_at",
		"other_is_bot", "other_menu_button",
	}).AddRow(testConv1, now, ciphertext, testUser1, nil, now, 0, false, false, false, false, nil, nil, true, "server", 1,
		nil, nil, nil, nil, nil, nil, nil, nil, nil, nil, nil, false, nil)

	mock.ExpectQuery(`SELECT.*FROM chat_members cm.*`).
		WithArgs(testUser1).
		WillReturnRows(rows)

	handler.ListConversations(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}

	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if len(data) != 1 {
		t.Fatalf("expected 1 conversation, got %d", len(data))
	}
	first := data[0].(map[string]interface{})
	// The notes preview is client E2E ciphertext: it must pass through
	// verbatim so the device can decrypt it (never decrypted server-side).
	if first["is_notes"] != true {
		t.Fatalf("expected is_notes=true, got %v", first["is_notes"])
	}
	if first["last_message_preview"] != ciphertext {
		t.Errorf("expected notes ciphertext preview passthrough, got %v", first["last_message_preview"])
	}
}

func TestLeaveConversation_NotesRejected(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewDELETEContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/leave", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	// It IS the notes self-chat: leaving must be rejected.
	expectConversationAccess(mock, testConv1, testUser1, "", false, true, false, "server")

	handler.LeaveConversation(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for notes leave, got %d", w.Code)
	}
}
