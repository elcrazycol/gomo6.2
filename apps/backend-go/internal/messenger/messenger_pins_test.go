package messenger

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/crypto"
	"github.com/gomo6/backend/internal/testutil"
	"github.com/lib/pq"
)

func pinnedTestRows(now time.Time) *sqlmock.Rows {
	return sqlmock.NewRows([]string{
		"event_id", "id", "conversation_id", "sender_user_id", "sender_username", "parent_message_id",
		"content", "type", "payload", "enc_v", "enc_alg", "is_edited", "is_deleted",
		"edited_at", "sent_at", "client_id",
	}).
		AddRow(int64(2), testMsg2, testConv1, testUser2, "bob", nil, "Latest hello", "text", nil, 0, nil, false, false, nil, now.Add(time.Minute), "c2").
		AddRow(int64(1), testMsg1, testConv1, testUser1, "testuser", nil, "Earlier message", "text", nil, 0, nil, false, false, nil, now, "c1")
}

func TestListPinnedMessages_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContextWithParams("/api/v1/messenger/conversations/"+testConv1+"/pins", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)
	now := time.Now()

	expectConversationAccess(mock, testConv1, testUser1, "", false, false, false, "server")
	mock.ExpectQuery(`SELECT m\.event_id.*FROM chat_messages m.*LEFT JOIN users u.*JOIN chat_pinned_messages p.*WHERE m\.conversation_id = \$1.*ORDER BY p\.pinned_at DESC.*LIMIT \$2`).
		WithArgs(testConv1, maxPinnedMessages).
		WillReturnRows(pinnedTestRows(now))
	expectMessageExtras(mock, pq.Array([]string{testMsg2, testMsg1}))

	handler.ListPinnedMessages(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(data) != 2 {
		t.Fatalf("expected 2 pinned messages, got %d", len(data))
	}
	first := data[0].(map[string]interface{})
	if first["id"] != testMsg2 {
		t.Fatalf("expected newest pin first (msg-2), got %v", first["id"])
	}
}

func TestListPinnedMessages_BlockedSideEmpty(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContextWithParams("/api/v1/messenger/conversations/"+testConv1+"/pins", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	// Peer (testUser2) blocked the caller: no pins leak.
	expectConversationAccessPeerBlocked(mock, testConv1, testUser1, testUser2)

	handler.ListPinnedMessages(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(data) != 0 {
		t.Fatalf("blocked side must see no pins, got %d", len(data))
	}
}

func TestTogglePin_LimitReached(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := map[string]string{"message_id": testMsg1}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/"+testConv1+"/pin", body, claims, map[string]string{"id": testConv1})

	expectConversationAccess(mock, testConv1, testUser1, "", false, false, false, "server")
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM chat_messages WHERE id = \$1 AND conversation_id = \$2 AND is_deleted = false\)`).
		WithArgs(testMsg1, testConv1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM chat_pinned_messages WHERE conversation_id = \$1 AND message_id = \$2\)`).
		WithArgs(testConv1, testMsg1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM chat_pinned_messages WHERE conversation_id = \$1`).
		WithArgs(testConv1).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(maxPinnedMessages))

	handler.TogglePin(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 at pin cap, got %d: %s", w.Code, w.Body.String())
	}
}

func TestSearchMessages_MatchesDecryptedText(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContextWithParams(
		"/api/v1/messenger/conversations/"+testConv1+"/messages/search",
		map[string]string{"q": "hello"},
		map[string]string{"id": testConv1},
	)
	c.Set("claims", claims)
	now := time.Now()

	encrypt := func(plain string) string {
		enc, err := crypto.EncryptForConversation(testConv1, plain)
		if err != nil {
			t.Fatalf("encrypt fixture: %v", err)
		}
		return enc
	}
	expectConversationAccess(mock, testConv1, testUser1, "", false, false, false, "server")
	rows := sqlmock.NewRows([]string{
		"event_id", "id", "conversation_id", "sender_user_id", "sender_username", "parent_message_id",
		"content", "type", "payload", "enc_v", "enc_alg", "is_edited", "is_deleted",
		"edited_at", "sent_at", "client_id",
	}).
		AddRow(int64(3), testMsg3, testConv1, testUser2, "bob", nil, encrypt("not matching"), "text", nil, 0, nil, false, false, nil, now.Add(2*time.Minute), "c3").
		AddRow(int64(2), testMsg2, testConv1, testUser2, "bob", nil, encrypt("Latest Hello"), "text", nil, 0, nil, false, false, nil, now.Add(time.Minute), "c2").
		AddRow(int64(1), testMsg1, testConv1, testUser1, "testuser", nil, encrypt("hello there"), "text", nil, 0, nil, false, false, nil, now, "c1")
	mock.ExpectQuery(`SELECT m\.event_id.*FROM chat_messages m.*LEFT JOIN users u.*WHERE m\.conversation_id = \$1 AND m\.is_deleted = false.*ORDER BY m\.sent_at DESC.*LIMIT \$2`).
		WithArgs(testConv1, maxSearchScan).
		WillReturnRows(rows)
	// Matching rows in newest-first order.
	expectMessageExtras(mock, pq.Array([]string{testMsg2, testMsg1}))

	handler.SearchMessages(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(data) != 2 {
		t.Fatalf("expected 2 matches, got %d", len(data))
	}
}

func TestSearchMessages_HonorsLimitAboveDefault(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContextWithParams(
		"/api/v1/messenger/conversations/"+testConv1+"/messages/search",
		map[string]string{"q": "match", "limit": "35"},
		map[string]string{"id": testConv1},
	)
	c.Set("claims", claims)
	now := time.Now()

	expectConversationAccess(mock, testConv1, testUser1, "", false, false, false, "server")
	rows := sqlmock.NewRows([]string{
		"event_id", "id", "conversation_id", "sender_user_id", "sender_username", "parent_message_id",
		"content", "type", "payload", "enc_v", "enc_alg", "is_edited", "is_deleted",
		"edited_at", "sent_at", "client_id",
	})
	enc, err := crypto.EncryptForConversation(testConv1, "match text")
	if err != nil {
		t.Fatalf("encrypt fixture: %v", err)
	}
	expectIDs := make([]string, 0, 35)
	for i := 34; i >= 0; i-- {
		id := fmt.Sprintf("30000000-0000-0000-0000-%012d", i+1)
		expectIDs = append(expectIDs, id)
		rows.AddRow(int64(35-i), id, testConv1, testUser2, "bob", nil, enc, "text", nil, 0, nil, false, false, nil, now.Add(time.Duration(i)*time.Second), fmt.Sprintf("c%d", i))
	}
	mock.ExpectQuery(`SELECT m\.event_id.*FROM chat_messages m.*WHERE m\.conversation_id = \$1 AND m\.is_deleted = false.*LIMIT \$2`).
		WithArgs(testConv1, maxSearchScan).
		WillReturnRows(rows)
	expectMessageExtras(mock, pq.Array(expectIDs))

	handler.SearchMessages(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(data) != 35 {
		t.Fatalf("expected 35 matches (limit=35), got %d", len(data))
	}
}

func TestSearchMessages_RejectsOpaqueConversation(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContextWithParams(
		"/api/v1/messenger/conversations/"+testConv1+"/messages/search",
		map[string]string{"q": "hello"},
		map[string]string{"id": testConv1},
	)
	c.Set("claims", claims)

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "e2e")

	handler.SearchMessages(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for opaque chat, got %d: %s", w.Code, w.Body.String())
	}
}
