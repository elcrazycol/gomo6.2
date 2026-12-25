package messenger

import (
	"net/http"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/testutil"
)

func TestSetChatPinned_PinsAndReturnsTimestamp(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")
	mock.ExpectQuery(`SELECT m\.pinned_at`).
		WithArgs(testConv1, testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"pinned_at", "pinned_count"}).AddRow(nil, 0))
	pinnedAt := time.Now().UTC().Format(time.RFC3339)
	mock.ExpectQuery(`UPDATE chat_members\s+SET pinned_at = CASE WHEN \$3 THEN NOW\(\) ELSE NULL END`).
		WithArgs(testConv1, testUser1, true).
		WillReturnRows(sqlmock.NewRows([]string{"pinned_at"}).AddRow(pinnedAt))

	c, w := testutil.NewPUTContext(
		"/api/v1/messenger/conversations/"+testConv1+"/pin-chat",
		map[string]bool{"pinned": true},
		claims,
		map[string]string{"id": testConv1},
	)

	handler.SetChatPinned(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if data["pinned"] != true || data["pinned_at"] != pinnedAt {
		t.Fatalf("unexpected response: %#v", data)
	}
}

func TestSetChatPinned_RejectsAtLimit(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")
	mock.ExpectQuery(`SELECT m\.pinned_at`).
		WithArgs(testConv1, testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"pinned_at", "pinned_count"}).AddRow(nil, maxPinnedChats))

	c, w := testutil.NewPUTContext(
		"/api/v1/messenger/conversations/"+testConv1+"/pin-chat",
		map[string]bool{"pinned": true},
		claims,
		map[string]string{"id": testConv1},
	)

	handler.SetChatPinned(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 at pin limit, got %d: %s", w.Code, w.Body.String())
	}
}

func TestSetChatPinned_AlreadyPinnedIsIdempotent(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")
	pinnedAt := time.Now().UTC().Format(time.RFC3339)
	mock.ExpectQuery(`SELECT m\.pinned_at`).
		WithArgs(testConv1, testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"pinned_at", "pinned_count"}).AddRow(pinnedAt, 1))

	c, w := testutil.NewPUTContext(
		"/api/v1/messenger/conversations/"+testConv1+"/pin-chat",
		map[string]bool{"pinned": true},
		claims,
		map[string]string{"id": testConv1},
	)

	handler.SetChatPinned(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if data["pinned_at"] != pinnedAt {
		t.Fatalf("expected original pinned_at preserved, got %v", data["pinned_at"])
	}
}

func TestSetChatPinned_Unpins(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")
	mock.ExpectQuery(`UPDATE chat_members\s+SET pinned_at = CASE WHEN \$3 THEN NOW\(\) ELSE NULL END`).
		WithArgs(testConv1, testUser1, false).
		WillReturnRows(sqlmock.NewRows([]string{"pinned_at"}).AddRow(nil))

	c, w := testutil.NewPUTContext(
		"/api/v1/messenger/conversations/"+testConv1+"/pin-chat",
		map[string]bool{"pinned": false},
		claims,
		map[string]string{"id": testConv1},
	)

	handler.SetChatPinned(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if data["pinned"] != false || data["pinned_at"] != nil {
		t.Fatalf("unexpected response: %#v", data)
	}
}

func TestSetChatPinned_RequiresMember(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}

	expectNoConversationAccess(mock, testConv1, testUser1)

	c, w := testutil.NewPUTContext(
		"/api/v1/messenger/conversations/"+testConv1+"/pin-chat",
		map[string]bool{"pinned": true},
		claims,
		map[string]string{"id": testConv1},
	)

	handler.SetChatPinned(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for a non-member, got %d", w.Code)
	}
}

func TestSetChatPinned_RejectsMissingFlag(t *testing.T) {
	handler, _ := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}

	c, w := testutil.NewPUTContext(
		"/api/v1/messenger/conversations/"+testConv1+"/pin-chat",
		map[string]string{},
		claims,
		map[string]string{"id": testConv1},
	)

	handler.SetChatPinned(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 without a pinned flag, got %d", w.Code)
	}
}
