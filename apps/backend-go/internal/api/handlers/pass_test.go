package handlers

import (
	"strings"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/activitypass"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/testutil"
)

func newPassTestHandler(t *testing.T, now time.Time) (*PassHandler, sqlmock.Sqlmock) {
	t.Helper()
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	t.Cleanup(func() {
		if err := mock.ExpectationsWereMet(); err != nil {
			t.Errorf("unfulfilled expectations: %v", err)
		}
		db.Close()
	})
	h := NewPassHandler(db, activitypass.New(db), nil)
	h.now = func() time.Time { return now }
	return h, mock
}

var passSeasonCols = []string{"id", "number", "name", "starts_at", "ends_at", "config", "created_at", "backfilled_at"}

func TestPassGetMe_ProgressAndStates(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	h, mock := newPassTestHandler(t, now)
	seasonID := "11111111-1111-1111-1111-111111111111"
	mock.ExpectQuery(`FROM pass_seasons`).
		WillReturnRows(sqlmock.NewRows(passSeasonCols).
			AddRow(seasonID, 1, "Сезон 1", now.Add(-24*time.Hour), now.Add(60*24*time.Hour), []byte(`{}`), now.Add(-24*time.Hour), nil))
	mock.ExpectQuery(`FROM pass_progress`).
		WithArgs("user-1", seasonID).
		WillReturnRows(sqlmock.NewRows([]string{"xp"}).AddRow(250))
	mock.ExpectQuery(`FROM pass_claims`).
		WithArgs("user-1", seasonID).
		WillReturnRows(sqlmock.NewRows([]string{"level"}).AddRow(1))
	mock.ExpectQuery(`SELECT COALESCE\(drops, 0\) FROM users`).
		WithArgs("user-1").
		WillReturnRows(sqlmock.NewRows([]string{"drops"}).AddRow(42))
	mock.ExpectQuery(`FROM pass_chests`).
		WithArgs("user-1", seasonID).
		WillReturnRows(sqlmock.NewRows([]string{"id", "level", "mechanic", "created_at"}))

	c, w := testutil.NewPOSTContext("/api/v1/pass/me", nil, &auth.Claims{UserID: "user-1"}, nil)
	c.Request.Method = "GET"
	h.GetMe(c)
	if w.Code != 200 {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	for _, want := range []string{`"level":2`, `"state":"claimed"`, `"state":"available"`, `"state":"locked"`, `"unclaimed_count":1`, `"drops":42`} {
		if !strings.Contains(body, want) {
			t.Errorf("response missing %s: %s", want, body)
		}
	}
}

func TestPassGetSeason_NoSeasonIs404(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	h, mock := newPassTestHandler(t, now)
	mock.ExpectQuery(`FROM pass_seasons`).
		WillReturnRows(sqlmock.NewRows(passSeasonCols))
	c, w := testutil.NewPOSTContext("/api/v1/pass/season", nil, &auth.Claims{UserID: "user-1"}, nil)
	h.GetSeason(c)
	if w.Code != 404 {
		t.Fatalf("expected 404, got %d", w.Code)
	}
}

func TestPassClaim_RequiresLevel(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	h, _ := newPassTestHandler(t, now)
	c, w := testutil.NewPOSTContext("/api/v1/pass/claim", map[string]interface{}{}, &auth.Claims{UserID: "user-1"}, nil)
	h.Claim(c)
	if w.Code != 400 {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestPassClaim_SuccessNotifiesChange(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	h, mock := newPassTestHandler(t, now)
	seasonID := "11111111-1111-1111-1111-111111111111"
	seasonRow := func() *sqlmock.Rows {
		return sqlmock.NewRows(passSeasonCols).
			AddRow(seasonID, 1, "Сезон 1", now.Add(-24*time.Hour), now.Add(60*24*time.Hour), []byte(`{}`), now.Add(-24*time.Hour), nil)
	}
	mock.ExpectQuery(`FROM pass_seasons`).WillReturnRows(seasonRow())
	mock.ExpectQuery(`FROM pass_seasons WHERE id = \$1::uuid`).WithArgs(seasonID).WillReturnRows(seasonRow())
	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT level FROM pass_progress`).WithArgs("user-1", seasonID).
		WillReturnRows(sqlmock.NewRows([]string{"level"}).AddRow(5))
	mock.ExpectQuery(`INSERT INTO pass_claims`).WithArgs("user-1", seasonID, 1, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"inserted"}).AddRow(true))
	mock.ExpectQuery(`UPDATE users SET drops`).WithArgs(22, "user-1").
		WillReturnRows(sqlmock.NewRows([]string{"drops"}).AddRow(22))
	mock.ExpectExec(`INSERT INTO drops_transactions`).WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	notified := []string{}
	h.SetChangeNotifier(func(userID string) { notified = append(notified, userID) })
	c, w := testutil.NewPOSTContext("/api/v1/pass/claim", map[string]interface{}{"level": 1}, &auth.Claims{UserID: "user-1"}, nil)
	h.Claim(c)
	if w.Code != 200 {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if len(notified) != 1 || notified[0] != "user-1" {
		t.Fatalf("expected change notifier for user-1, got %v", notified)
	}
}

func TestPassClaim_DuplicateIs409(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	h, mock := newPassTestHandler(t, now)
	seasonID := "11111111-1111-1111-1111-111111111111"
	mock.ExpectQuery(`FROM pass_seasons`).
		WillReturnRows(sqlmock.NewRows(passSeasonCols).
			AddRow(seasonID, 1, "Сезон 1", now.Add(-24*time.Hour), now.Add(60*24*time.Hour), []byte(`{}`), now.Add(-24*time.Hour), nil))
	// SeasonByID inside Claim + progress + claim insert returning no row.
	mock.ExpectQuery(`FROM pass_seasons WHERE id = \$1::uuid`).
		WithArgs(seasonID).
		WillReturnRows(sqlmock.NewRows(passSeasonCols).
			AddRow(seasonID, 1, "Сезон 1", now.Add(-24*time.Hour), now.Add(60*24*time.Hour), []byte(`{}`), now.Add(-24*time.Hour), nil))
	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT level FROM pass_progress`).
		WithArgs("user-1", seasonID).
		WillReturnRows(sqlmock.NewRows([]string{"level"}).AddRow(5))
	mock.ExpectQuery(`INSERT INTO pass_claims`).
		WithArgs("user-1", seasonID, 1, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"inserted"}))
	mock.ExpectRollback()

	c, w := testutil.NewPOSTContext("/api/v1/pass/claim", map[string]interface{}{"level": 1}, &auth.Claims{UserID: "user-1"}, nil)
	h.Claim(c)
	if w.Code != 409 {
		t.Fatalf("expected 409, got %d: %s", w.Code, w.Body.String())
	}
}
