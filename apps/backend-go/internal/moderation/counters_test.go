package moderation

import (
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
)

func TestGetCounters_RolesScope(t *testing.T) {
	h, mock := setupHandler(t)
	mock.ExpectQuery(`SELECT role FROM user_roles WHERE user_id = \$1`).
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"role"}).AddRow("developer"))
	mock.ExpectQuery(`SELECT COUNT\(\*\)::int FROM support_tickets WHERE status = 'open' AND kind = 'bug'`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(2))
	mock.ExpectQuery(`SELECT COUNT\(\*\)::int FROM support_tickets WHERE status = 'open' AND kind = 'admin'`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(1))

	c, w := newGETContext("/api/v1/moderation/counters", claimsFor("u1"))
	h.GetCounters(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !containsAll(body, `"open_bug_tickets":2`, `"open_admin_tickets":1`, `"open_reports":0`, `"total":3`) {
		t.Fatalf("unexpected counters payload: %s", body)
	}
}

func TestGetCounters_PlainUserForbidden(t *testing.T) {
	h, mock := setupHandler(t)
	mock.ExpectQuery(`SELECT role FROM user_roles WHERE user_id = \$1`).
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"role"}).AddRow("user"))

	c, w := newGETContext("/api/v1/moderation/counters", claimsFor("u1"))
	h.GetCounters(c)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", w.Code)
	}
}

func TestGetCounters_HelperSeesReportsAndAppealsOnly(t *testing.T) {
	h, mock := setupHandler(t)
	mock.ExpectQuery(`SELECT role FROM user_roles WHERE user_id = \$1`).
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"role"}).AddRow("helper"))
	mock.ExpectQuery(`SELECT COUNT\(\*\)::int FROM content_reports WHERE status = 'open'`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(4))
	mock.ExpectQuery(`SELECT COUNT\(\*\)::int FROM sanction_appeals WHERE status = 'open'`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(1))

	c, w := newGETContext("/api/v1/moderation/counters", claimsFor("u1"))
	h.GetCounters(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	body := w.Body.String()
	if !containsAll(body, `"open_reports":4`, `"open_appeals":1`, `"open_tickets":0`, `"total":5`) {
		t.Fatalf("unexpected counters payload: %s", body)
	}
}

func TestGetCounters_ModeratorNoBugTickets(t *testing.T) {
	h, mock := setupHandler(t)
	mock.ExpectQuery(`SELECT role FROM user_roles WHERE user_id = \$1`).
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"role"}).AddRow("moderator"))
	mock.ExpectQuery(`SELECT COUNT\(\*\)::int FROM content_reports WHERE status = 'open'`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))
	mock.ExpectQuery(`SELECT COUNT\(\*\)::int FROM sanction_appeals WHERE status = 'open'`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))
	mock.ExpectQuery(`SELECT COUNT\(\*\)::int FROM support_tickets WHERE status = 'open' AND kind = 'admin'`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(3))

	c, w := newGETContext("/api/v1/moderation/counters", claimsFor("u1"))
	h.GetCounters(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	body := w.Body.String()
	if !containsAll(body, `"open_bug_tickets":0`, `"open_admin_tickets":3`, `"open_tickets":3`, `"total":3`) {
		t.Fatalf("unexpected counters payload: %s", body)
	}
}

func containsAll(s string, subs ...string) bool {
	for _, sub := range subs {
		if !stringsContains(s, sub) {
			return false
		}
	}
	return true
}

func stringsContains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}
