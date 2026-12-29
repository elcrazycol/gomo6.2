package messenger

import (
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/testutil"
)

func expectConversationMembers(mock sqlmock.Sqlmock, convID string) {
	mock.ExpectQuery(`SELECT user_id FROM chat_members WHERE conversation_id = \$1`).
		WithArgs(convID).
		WillReturnRows(sqlmock.NewRows([]string{"user_id"}).AddRow(testUser1).AddRow(testUser2))
}

func expectConversationAttachmentKeys(mock sqlmock.Sqlmock, convID string) {
	mock.ExpectQuery(`SELECT ma.url, ma.meta\s+FROM message_attachments ma\s+JOIN chat_messages m ON m.id = ma.message_id\s+WHERE m.conversation_id = \$1`).
		WithArgs(convID).
		WillReturnRows(sqlmock.NewRows([]string{"url", "meta"}).AddRow(testUser1+"/messenger/a.jpg", `{"preview_key":"`+testUser1+`/messenger/a.jpg.preview.jpg"}`))
}

func TestDeleteConversation_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewDELETEContext("/api/v1/messenger/conversations/"+testConv1, map[string]string{"scope": "all"}, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")
	expectConversationMembers(mock, testConv1)
	expectConversationAttachmentKeys(mock, testConv1)
	mock.ExpectExec(`DELETE FROM chat_conversations WHERE id = \$1`).
		WithArgs(testConv1).
		WillReturnResult(sqlmock.NewResult(0, 1))

	handler.DeleteConversation(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatalf("SQL expectations: %v", err)
	}
}

func TestDeleteConversation_NotMember(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewDELETEContext("/api/v1/messenger/conversations/"+testConv1, map[string]string{"scope": "all"}, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectNoConversationAccess(mock, testConv1, testUser1)

	handler.DeleteConversation(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", w.Code)
	}
}

func TestDeleteConversation_GroupRequiresAdmin(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewDELETEContext("/api/v1/messenger/conversations/"+testConv1, map[string]string{"scope": "all"}, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectConversationAccess(mock, testConv1, testUser1, "", true, false, false, "server")
	mock.ExpectQuery(`SELECT EXISTS\(\s+SELECT 1 FROM chat_members\s+WHERE conversation_id = \$1 AND user_id = \$2 AND role = 'admin'`).
		WithArgs(testConv1, testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	handler.DeleteConversation(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", w.Code)
	}
}

func TestDeleteConversation_Unauthenticated(t *testing.T) {
	handler, _ := setupMessengerHandler(t)
	c, w := testutil.NewDELETEContext("/api/v1/messenger/conversations/"+testConv1, map[string]string{"scope": "all"}, map[string]string{"id": testConv1})
	handler.DeleteConversation(c)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

func TestClearHistory_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewDELETEContext("/api/v1/messenger/conversations/"+testConv1+"/messages", map[string]string{"scope": "all"}, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")
	expectConversationMembers(mock, testConv1)
	expectConversationAttachmentKeys(mock, testConv1)
	mock.ExpectExec(`DELETE FROM chat_messages WHERE conversation_id = \$1`).
		WithArgs(testConv1).
		WillReturnResult(sqlmock.NewResult(0, 3))
	mock.ExpectExec(`UPDATE chat_conversations\s+SET last_message_preview = NULL,`).
		WithArgs(testConv1).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE chat_members\s+SET unread_count = 0,`).
		WithArgs(testConv1).
		WillReturnResult(sqlmock.NewResult(0, 2))

	handler.ClearHistory(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatalf("SQL expectations: %v", err)
	}
}

func TestClearHistory_NotMember(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewDELETEContext("/api/v1/messenger/conversations/"+testConv1+"/messages", map[string]string{"scope": "all"}, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectNoConversationAccess(mock, testConv1, testUser1)

	handler.ClearHistory(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", w.Code)
	}
}

func TestDeleteConversation_RequiresExplicitScopeAll(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewDELETEContext("/api/v1/messenger/conversations/"+testConv1, nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)
	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")
	handler.DeleteConversation(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 without scope=all, got %d: %s", w.Code, w.Body.String())
	}
}

func TestClearHistory_RequiresExplicitScopeAll(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewDELETEContext("/api/v1/messenger/conversations/"+testConv1+"/messages", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)
	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")
	handler.ClearHistory(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 without scope=all, got %d: %s", w.Code, w.Body.String())
	}
}
