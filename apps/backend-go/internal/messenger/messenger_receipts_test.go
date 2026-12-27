package messenger

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/middleware"
	"github.com/gomo6/backend/internal/testutil"
)

// ─── MarkRead ────────────────────────────────────────────────────────────────

func TestMarkRead_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := MarkReadRequest{MessageID: testMsg1}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/read", body, claims, map[string]string{"id": testConv1})

	// Membership + conversation kind / block state.
	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")

	// Verify the message exists in this conversation
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM chat_messages WHERE id = \$1 AND conversation_id = \$2\)`).
		WithArgs(testMsg1, testConv1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	// Transaction
	mock.ExpectBegin()

	// Read-line receipt: ONE request marks the whole prefix up to the message
	// (messages below the line stay unread); COALESCE preserves first read_at.
	mock.ExpectExec(`INSERT INTO chat_receipts \(message_id, user_id, delivered_at, read_at\).*SELECT m.id, \$2.*m\.sent_at <= \(SELECT sent_at FROM chat_messages WHERE id = \$3 AND conversation_id = \$1\).*ON CONFLICT.*DO UPDATE SET read_at = COALESCE\(chat_receipts.read_at, NOW\(\)\), delivered_at = COALESCE`).
		WithArgs(testConv1, testUser1, testMsg1).
		WillReturnResult(sqlmock.NewResult(1, 1))

	// Reset unread (recomputed from messages strictly newer than the marker)
	mock.ExpectExec(`UPDATE chat_members cm.*SET unread_count =.*last_read_message_id = \$2.*WHERE cm\.conversation_id = \$1 AND cm\.user_id = \$3.*cm\.last_read_at IS NULL.*>= cm\.last_read_at`).
		WithArgs(testConv1, testMsg1, testUser1).
		WillReturnResult(sqlmock.NewResult(1, 1))

	mock.ExpectCommit()

	handler.MarkRead(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}
}

func TestMarkRead_MessageNotFound(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := MarkReadRequest{MessageID: testMsg999}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/read", body, claims, map[string]string{"id": testConv1})

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM chat_messages WHERE id = \$1 AND conversation_id = \$2\)`).
		WithArgs(testMsg999, testConv1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	handler.MarkRead(c)

	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d. Body: %s", w.Code, w.Body.String())
	}
}

// TestMarkRead_ThroughMiddleware guards against the handler rolling back the
// request transaction owned by MessengerTransactionMiddleware. That bug made
// the middleware's commit fail (ErrTxDone), so every real /read request
// returned HTTP 500 and the server-side unread counter was never cleared.
func TestMarkRead_ThroughMiddleware(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := MarkReadRequest{MessageID: testMsg1}

	mock.ExpectBegin()
	mock.ExpectExec(`SELECT set_config\('app.current_user_id', \$1, true\)`).
		WithArgs(claims.UserID).
		WillReturnResult(sqlmock.NewResult(0, 1))

	// Conversation access check (inside the middleware-owned transaction)
	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM chat_messages WHERE id = \$1 AND conversation_id = \$2\)`).
		WithArgs(testMsg1, testConv1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	mock.ExpectExec(`INSERT INTO chat_receipts \(message_id, user_id, delivered_at, read_at\).*SELECT m.id, \$2.*m\.sent_at <= \(SELECT sent_at FROM chat_messages WHERE id = \$3 AND conversation_id = \$1\).*ON CONFLICT.*DO UPDATE SET read_at = COALESCE\(chat_receipts.read_at, NOW\(\)\), delivered_at = COALESCE`).
		WithArgs(testConv1, testUser1, testMsg1).
		WillReturnResult(sqlmock.NewResult(1, 1))

	mock.ExpectExec(`UPDATE chat_members cm.*SET unread_count =.*last_read_message_id = \$2.*WHERE cm\.conversation_id = \$1 AND cm\.user_id = \$3.*cm\.last_read_at IS NULL.*>= cm\.last_read_at`).
		WithArgs(testConv1, testMsg1, testUser1).
		WillReturnResult(sqlmock.NewResult(1, 1))

	// The middleware must be able to commit: with the rollback bug the handler
	// already closed the transaction and sqlmock would report the commit as
	// unexpected, failing ExpectationsWereMet below.
	mock.ExpectCommit()

	handler := NewMessengerHandler(db, nil)

	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set("claims", claims)
		c.Next()
	})
	router.Use(middleware.MessengerTransactionMiddleware(db))
	router.POST("/api/v1/messenger/conversations/:id/read", handler.MarkRead)

	bodyBytes, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost,
		"/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/read",
		bytes.NewReader(bodyBytes))
	req.Header.Set("Content-Type", "application/json")
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, req)

	if resp.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", resp.Code, resp.Body.String())
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatalf("SQL expectations: %v", err)
	}
}

func TestMarkRead_NotMember(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := MarkReadRequest{MessageID: testMsg1}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/read", body, claims, map[string]string{"id": testConv1})

	expectNoConversationAccess(mock, testConv1, testUser1)

	handler.MarkRead(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", w.Code)
	}
}

func TestMarkRead_BlockedPeerIsSilentNoop(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := MarkReadRequest{MessageID: testMsg1}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/read", body, claims, map[string]string{"id": testConv1})

	expectConversationAccessPeerBlocked(mock, testConv1, testUser1, testUser2)

	handler.MarkRead(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 no-op for blocked side, got %d: %s", w.Code, w.Body.String())
	}
}

// ─── MarkDelivered ───────────────────────────────────────────────────────────

func TestMarkDelivered_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := map[string]string{"message_id": testMsg1}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/delivered", body, claims, map[string]string{"id": testConv1})

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")

	// Message sent_at check (now with conversation_id)
	now := time.Now()
	mock.ExpectQuery(`SELECT sent_at FROM chat_messages WHERE id = \$1 AND conversation_id = \$2`).
		WithArgs(testMsg1, testConv1).
		WillReturnRows(sqlmock.NewRows([]string{"sent_at"}).AddRow(now))

	mock.ExpectExec(`INSERT INTO chat_receipts \(message_id, user_id, delivered_at\).*SELECT m.id, \$2.*ON CONFLICT.*DO UPDATE SET delivered_at = COALESCE`).
		WithArgs(testConv1, testUser1, now).
		WillReturnResult(sqlmock.NewResult(1, 1))

	handler.MarkDelivered(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}
}

func TestMarkDelivered_NotMember(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := map[string]string{"message_id": testMsg1}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/delivered", body, claims, map[string]string{"id": testConv1})

	expectNoConversationAccess(mock, testConv1, testUser1)

	handler.MarkDelivered(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", w.Code)
	}
}

func TestMarkDelivered_BlockedPeerIsSilentNoop(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := map[string]string{"message_id": testMsg1}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/delivered", body, claims, map[string]string{"id": testConv1})

	expectConversationAccessPeerBlocked(mock, testConv1, testUser1, testUser2)

	handler.MarkDelivered(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 no-op for blocked side, got %d: %s", w.Code, w.Body.String())
	}
}

func TestMarkDelivered_MessageNotFound(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := map[string]string{"message_id": testMsg999}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/delivered", body, claims, map[string]string{"id": testConv1})

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")

	mock.ExpectQuery(`SELECT sent_at FROM chat_messages WHERE id = \$1 AND conversation_id = \$2`).
		WithArgs(testMsg999, testConv1).
		WillReturnError(sqlmock.ErrCancelled)

	handler.MarkDelivered(c)

	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", w.Code)
	}
}

// ─── GetUnreadCount ──────────────────────────────────────────────────────────

func TestMessengerGetUnreadCount_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContext("/api/v1/messenger/unread-count", nil)
	c.Set("claims", claims)

	mock.ExpectQuery(`SELECT COALESCE\(SUM\(unread_count\), 0\).*FROM chat_members.*WHERE user_id = \$1`).
		WithArgs(testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"coalesce"}).AddRow(5))

	handler.GetUnreadCount(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}

	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if data["unread_count"] != float64(5) {
		t.Fatalf("expected unread_count=5, got %v", data["unread_count"])
	}
}

func TestMessengerGetUnreadCount_Zero(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContext("/api/v1/messenger/unread-count", nil)
	c.Set("claims", claims)

	mock.ExpectQuery(`SELECT COALESCE\(SUM\(unread_count\), 0\).*FROM chat_members.*`).
		WithArgs(testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"coalesce"}).AddRow(0))

	handler.GetUnreadCount(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}

func TestMessengerGetUnreadCount_Unauthenticated(t *testing.T) {
	handler, _ := setupMessengerHandler(t)
	c, w := testutil.NewGETContext("/api/v1/messenger/unread-count", nil)

	handler.GetUnreadCount(c)

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

// ─── GetReceipts ─────────────────────────────────────────────────────────────

func TestGetReceipts_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContextWithParams("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/receipts", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")

	now := time.Now()
	mock.ExpectQuery(`SELECT r.message_id, r.user_id, r.delivered_at, r.read_at.*FROM chat_receipts r.*INNER JOIN chat_messages m.*WHERE m.conversation_id = \$1`).
		WithArgs(testConv1, 500).
		WillReturnRows(sqlmock.NewRows([]string{"message_id", "user_id", "delivered_at", "read_at"}).
			AddRow(testMsg1, testUser2, now, now.Add(time.Minute)))

	handler.GetReceipts(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}

	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if len(data) != 1 {
		t.Fatalf("expected 1 receipt, got %d", len(data))
	}
}

func TestGetReceipts_NotMember(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContextWithParams("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/receipts", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectNoConversationAccess(mock, testConv1, testUser1)

	handler.GetReceipts(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", w.Code)
	}
}

func TestGetReceipts_BlockedPeerReturnsEmpty(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContextWithParams("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/receipts", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectConversationAccessPeerBlocked(mock, testConv1, testUser1, testUser2)

	handler.GetReceipts(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("bad json: %v", err)
	}
	if len(data) != 0 {
		t.Fatalf("expected empty receipts for blocked side, got %v", data)
	}
}

// ─── TogglePin ───────────────────────────────────────────────────────────────

func TestTogglePin_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := map[string]string{"message_id": testMsg1}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/pin", body, claims, map[string]string{"id": testConv1})

	expectConversationAccess(mock, testConv1, testUser1, "", false, false, false, "server")

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM chat_messages WHERE id = \$1 AND conversation_id = \$2 AND is_deleted = false\)`).
		WithArgs(testMsg1, testConv1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM chat_pinned_messages WHERE conversation_id = \$1 AND message_id = \$2\)`).
		WithArgs(testConv1, testMsg1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM chat_pinned_messages WHERE conversation_id = \$1`).
		WithArgs(testConv1).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))

	mock.ExpectExec(`INSERT INTO chat_pinned_messages`).
		WithArgs(testConv1, testMsg1, testUser1).
		WillReturnResult(sqlmock.NewResult(1, 1))

	mock.ExpectQuery(`SELECT message_id::text`).
		WithArgs(testConv1).
		WillReturnRows(sqlmock.NewRows([]string{"message_id"}).AddRow(testMsg1))

	mock.ExpectExec(`UPDATE chat_conversations SET pinned_message_id = \$2 WHERE id = \$1`).
		WithArgs(testConv1, testMsg1).
		WillReturnResult(sqlmock.NewResult(1, 1))

	mock.ExpectQuery(`SELECT message_id::text`).
		WithArgs(testConv1, 10).
		WillReturnRows(sqlmock.NewRows([]string{"message_id"}).AddRow(testMsg1))

	handler.TogglePin(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}
	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if data["pinned"] != true || data["pinned_message_id"] != testMsg1 {
		t.Fatalf("unexpected response: %#v", data)
	}
}

func TestTogglePin_Unpin(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := map[string]string{"message_id": testMsg1}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/pin", body, claims, map[string]string{"id": testConv1})

	expectConversationAccess(mock, testConv1, testUser1, "", false, false, false, "server")

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM chat_messages WHERE id = \$1 AND conversation_id = \$2 AND is_deleted = false\)`).
		WithArgs(testMsg1, testConv1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM chat_pinned_messages WHERE conversation_id = \$1 AND message_id = \$2\)`).
		WithArgs(testConv1, testMsg1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	mock.ExpectExec(`DELETE FROM chat_pinned_messages WHERE conversation_id = \$1 AND message_id = \$2`).
		WithArgs(testConv1, testMsg1).
		WillReturnResult(sqlmock.NewResult(0, 1))

	mock.ExpectQuery(`SELECT message_id::text`).
		WithArgs(testConv1).
		WillReturnRows(sqlmock.NewRows([]string{"message_id"}))

	mock.ExpectExec(`UPDATE chat_conversations SET pinned_message_id = \$2 WHERE id = \$1`).
		WithArgs(testConv1, nil).
		WillReturnResult(sqlmock.NewResult(1, 1))

	mock.ExpectQuery(`SELECT message_id::text`).
		WithArgs(testConv1, 10).
		WillReturnRows(sqlmock.NewRows([]string{"message_id"}))

	handler.TogglePin(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}

	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if data["pinned_message_id"] != nil {
		t.Fatalf("expected pinned_message_id=nil, got %v", data["pinned_message_id"])
	}
}

func TestTogglePin_MessageNotInConversation(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := map[string]string{"message_id": "30000000-0000-0000-0000-000000000001"}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/pin", body, claims, map[string]string{"id": testConv1})

	expectConversationAccess(mock, testConv1, testUser1, "", false, false, false, "server")

	// Message doesn't belong to this conversation
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM chat_messages WHERE id = \$1 AND conversation_id = \$2 AND is_deleted = false\)`).
		WithArgs("30000000-0000-0000-0000-000000000001", testConv1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	handler.TogglePin(c)

	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for message not in conversation, got %d", w.Code)
	}
}

func TestTogglePin_Unauthenticated(t *testing.T) {
	handler, _ := setupMessengerHandler(t)
	body := map[string]string{"message_id": testMsg1}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/10000000-0000-0000-0000-000000000001/pin", body, nil, map[string]string{"id": testConv1})

	handler.TogglePin(c)

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}
