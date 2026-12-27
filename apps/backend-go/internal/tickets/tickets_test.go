package tickets

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
)

func setupTicketHandler(t *testing.T) (*Handler, sqlmock.Sqlmock) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	t.Cleanup(func() {
		if err := mock.ExpectationsWereMet(); err != nil {
			t.Errorf("unmet expectations: %v", err)
		}
		db.Close()
	})
	return NewHandler(db, nil), mock
}

func expectRoles(mock sqlmock.Sqlmock, userID string, roles ...string) {
	rows := sqlmock.NewRows([]string{"role"})
	for _, r := range roles {
		rows.AddRow(r)
	}
	mock.ExpectQuery(`SELECT role FROM user_roles WHERE user_id = \$1`).
		WithArgs(userID).WillReturnRows(rows)
}

func ticketContext(method, target, body, userID, username, ticketID string) (*gin.Context, *httptest.ResponseRecorder) {
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	req := httptest.NewRequest(method, target, bytes.NewBufferString(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	c.Request = req
	if userID != "" {
		c.Set("claims", &auth.Claims{UserID: userID, Username: username})
	}
	if ticketID != "" {
		c.Params = append(c.Params, gin.Param{Key: "id", Value: ticketID})
	}
	return c, w
}

const ticketUUID = "11111111-1111-4111-8111-111111111111"

var ticketTime = time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)

func ticketSummaryRows(kind, status, authorID, authorUsername string) *sqlmock.Rows {
	return sqlmock.NewRows([]string{
		"id", "kind", "status", "author_id", "username", "display_name", "avatar_url",
		"last_message", "message_count", "created_at", "updated_at", "closed_at", "closed_by",
	}).AddRow(ticketUUID, kind, status, authorID, authorUsername, "", nil,
		"Текст", 1, ticketTime, ticketTime, nil, "")
}

func TestCreateTicket_Success(t *testing.T) {
	h, mock := setupTicketHandler(t)
	mock.ExpectBegin()
	mock.ExpectQuery(`INSERT INTO support_tickets \(kind, author_id\)`).
		WithArgs(KindBug, "u1").
		WillReturnRows(sqlmock.NewRows([]string{"id", "created_at", "updated_at"}).
			AddRow(ticketUUID, ticketTime, ticketTime))
	mock.ExpectQuery(`INSERT INTO support_ticket_messages \(ticket_id, author_id, body, attachments\)`).
		WithArgs(ticketUUID, "u1", "Не работает кнопка", "[]").
		WillReturnRows(sqlmock.NewRows([]string{"id", "created_at"}).
			AddRow("m1", ticketTime))
	mock.ExpectCommit()

	c, w := ticketContext(http.MethodPost, "/api/v1/tickets",
		`{"kind":"bug","body":"Не работает кнопка","attachments":[]}`,
		"u1", "alice", "")
	h.CreateTicket(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), `"kind":"bug"`) {
		t.Fatalf("response missing kind: %s", w.Body.String())
	}
}

func TestCreateTicket_RejectsEmptyMessage(t *testing.T) {
	h, _ := setupTicketHandler(t)
	c, w := ticketContext(http.MethodPost, "/api/v1/tickets",
		`{"kind":"admin","body":"   ","attachments":[]}`, "u1", "alice", "")
	h.CreateTicket(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestCreateTicket_RejectsForeignAttachment(t *testing.T) {
	h, _ := setupTicketHandler(t)
	c, w := ticketContext(http.MethodPost, "/api/v1/tickets",
		`{"kind":"bug","body":"x","attachments":[{"type":"image","url":"other/tickets/a.jpg"}]}`,
		"u1", "alice", "")
	h.CreateTicket(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for foreign key, got %d", w.Code)
	}
}

func TestGetTicket_HidesOtherUsersTicket(t *testing.T) {
	h, mock := setupTicketHandler(t)
	expectRoles(mock, "u2")
	mock.ExpectQuery(`FROM support_tickets t`).
		WithArgs(ticketUUID).
		WillReturnRows(ticketSummaryRows(KindAdmin, statusOpen, "u1", "alice"))

	c, w := ticketContext(http.MethodGet, "/api/v1/tickets/"+ticketUUID, "", "u2", "bob", ticketUUID)
	h.GetTicket(c)
	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d: %s", w.Code, w.Body.String())
	}
}

func TestGetTicket_ModeratorCanReadAdminTicketNotBugTicket(t *testing.T) {
	h, mock := setupTicketHandler(t)
	expectRoles(mock, "mod1", "moderator")
	mock.ExpectQuery(`FROM support_tickets t`).
		WithArgs(ticketUUID).
		WillReturnRows(ticketSummaryRows(KindAdmin, statusOpen, "u1", "alice"))
	mock.ExpectQuery(`FROM support_ticket_messages m`).
		WithArgs(ticketUUID).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "ticket_id", "author_id", "username", "display_name", "avatar_url",
			"is_staff", "body", "attachments", "created_at",
		}).AddRow("m1", ticketUUID, "u1", "alice", "", nil, false, "Помогите", []byte("[]"), ticketTime))

	c, w := ticketContext(http.MethodGet, "/api/v1/tickets/"+ticketUUID, "", "mod1", "mod", ticketUUID)
	h.GetTicket(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 for admin ticket, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Data Ticket `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !resp.Data.CanClose || resp.Data.CanReopen {
		t.Fatalf("unexpected moderator capabilities: close=%v reopen=%v", resp.Data.CanClose, resp.Data.CanReopen)
	}

	expectRoles(mock, "mod1", "moderator")
	mock.ExpectQuery(`FROM support_tickets t`).
		WithArgs(ticketUUID).
		WillReturnRows(ticketSummaryRows(KindBug, statusOpen, "u1", "alice"))
	c2, w2 := ticketContext(http.MethodGet, "/api/v1/tickets/"+ticketUUID, "", "mod1", "mod", ticketUUID)
	h.GetTicket(c2)
	if w2.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for moderator on bug ticket, got %d", w2.Code)
	}
}

func TestGetTicket_DeveloperCanReadBugTicket(t *testing.T) {
	h, mock := setupTicketHandler(t)
	expectRoles(mock, "dev1", "developer")
	mock.ExpectQuery(`FROM support_tickets t`).
		WithArgs(ticketUUID).
		WillReturnRows(ticketSummaryRows(KindBug, statusOpen, "u1", "alice"))
	mock.ExpectQuery(`FROM support_ticket_messages m`).
		WithArgs(ticketUUID).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "ticket_id", "author_id", "username", "display_name", "avatar_url",
			"is_staff", "body", "attachments", "created_at",
		}))

	c, w := ticketContext(http.MethodGet, "/api/v1/tickets/"+ticketUUID, "", "dev1", "dev", ticketUUID)
	h.GetTicket(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestAddMessage_ClosedTicketReturns409(t *testing.T) {
	h, mock := setupTicketHandler(t)
	expectRoles(mock, "u1")
	mock.ExpectQuery(`FROM support_tickets t`).
		WithArgs(ticketUUID).
		WillReturnRows(ticketSummaryRows(KindAdmin, statusClosed, "u1", "alice"))

	c, w := ticketContext(http.MethodPost, "/api/v1/tickets/"+ticketUUID+"/messages",
		`{"body":"ещё вопрос"}`, "u1", "alice", ticketUUID)
	h.AddMessage(c)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "ticket_closed") {
		t.Fatalf("expected 409 ticket_closed, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCloseTicket_ModeratorClosesAdminTicket(t *testing.T) {
	h, mock := setupTicketHandler(t)
	expectRoles(mock, "mod1", "moderator")
	mock.ExpectQuery(`FROM support_tickets t`).
		WithArgs(ticketUUID).
		WillReturnRows(ticketSummaryRows(KindAdmin, statusOpen, "u1", "alice"))
	mock.ExpectExec(`UPDATE support_tickets\s+SET status = 'closed'`).
		WithArgs(ticketUUID, "mod1").
		WillReturnResult(sqlmock.NewResult(0, 1))

	c, w := ticketContext(http.MethodPost, "/api/v1/tickets/"+ticketUUID+"/close", "", "mod1", "mod", ticketUUID)
	h.CloseTicket(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestReopenTicket_ModeratorForbiddenDeveloperAllowed(t *testing.T) {
	h, mock := setupTicketHandler(t)
	expectRoles(mock, "mod1", "moderator")
	mock.ExpectQuery(`FROM support_tickets t`).
		WithArgs(ticketUUID).
		WillReturnRows(ticketSummaryRows(KindAdmin, statusClosed, "u1", "alice"))
	c, w := ticketContext(http.MethodPost, "/api/v1/tickets/"+ticketUUID+"/reopen", "", "mod1", "mod", ticketUUID)
	h.ReopenTicket(c)
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "ticket_reopen_forbidden") {
		t.Fatalf("expected 403 ticket_reopen_forbidden, got %d: %s", w.Code, w.Body.String())
	}

	expectRoles(mock, "dev1", "developer")
	mock.ExpectQuery(`FROM support_tickets t`).
		WithArgs(ticketUUID).
		WillReturnRows(ticketSummaryRows(KindAdmin, statusClosed, "u1", "alice"))
	mock.ExpectExec(`UPDATE support_tickets\s+SET status = 'open'`).
		WithArgs(ticketUUID).
		WillReturnResult(sqlmock.NewResult(0, 1))
	c2, w2 := ticketContext(http.MethodPost, "/api/v1/tickets/"+ticketUUID+"/reopen", "", "dev1", "dev", ticketUUID)
	h.ReopenTicket(c2)
	if w2.Code != http.StatusOK {
		t.Fatalf("expected 200 for developer, got %d: %s", w2.Code, w2.Body.String())
	}
}
