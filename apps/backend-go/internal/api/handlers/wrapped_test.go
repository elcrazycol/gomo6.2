package handlers

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/auth"
)

func expectWrappedCounts(mock sqlmock.Sqlmock, userID string) {
	mock.ExpectQuery(`SELECT\s+\(SELECT COUNT\(\*\)::int FROM threads`).
		WithArgs(userID, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{
			"threads", "wall_posts", "thread_replies", "wall_comments",
			"likes_received", "likes_given", "friends", "gifts_received",
			"gifts_sent", "drops_earned", "drops_spent",
		}).AddRow(4, 3, 12, 5, 20, 8, 2, 1, 3, int64(150), int64(45)))
}

func TestGetMyWrapped_AggregatesYearAndTopBoard(t *testing.T) {
	h, mock := setupProfilesHandler(t)
	uid := "11111111-1111-1111-1111-111111111111"
	expectWrappedCounts(mock, uid)
	mock.ExpectQuery(`SELECT COALESCE\(b\.name, ''\), COALESCE\(b\.slug, ''\), COUNT\(\*\)::int\s+FROM threads t\s+JOIN boards b`).
		WithArgs(uid, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"name", "slug", "cnt"}).AddRow("Технологии", "tech", 3))
	mock.ExpectQuery(`SELECT visit_date FROM user_daily_visits`).
		WithArgs(uid, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"visit_date"}).
			AddRow(time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)).
			AddRow(time.Date(2026, 3, 2, 0, 0, 0, 0, time.UTC)).
			AddRow(time.Date(2026, 3, 3, 0, 0, 0, 0, time.UTC)).
			AddRow(time.Date(2026, 3, 5, 0, 0, 0, 0, time.UTC)))

	c, w := newGETContextWithClaims("/api/v1/wrapped?year=2026", nil, &auth.Claims{UserID: uid})
	h.GetMyWrapped(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
	var resp struct {
		Data WrappedStats `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("bad JSON: %v", err)
	}
	st := resp.Data
	if st.Year != 2026 || st.Posts != 7 || st.Comments != 17 {
		t.Fatalf("unexpected totals: %+v", st)
	}
	if st.LikesReceived != 20 || st.FriendsMade != 2 || st.GiftsSent != 3 || st.DropsEarned != 150 || st.DropsSpent != 45 {
		t.Fatalf("unexpected social totals: %+v", st)
	}
	if st.TopBoardSlug != "tech" || st.TopBoardThreads != 3 {
		t.Fatalf("unexpected top board: %+v", st)
	}
	if st.ActiveDays != 4 || st.BestStreak != 3 {
		t.Fatalf("expected 4 active days and a 3-day streak, got %d / %d", st.ActiveDays, st.BestStreak)
	}
}

func TestGetMyWrapped_EmptyYearNoTopBoard(t *testing.T) {
	h, mock := setupProfilesHandler(t)
	uid := "33333333-3333-3333-3333-333333333333"
	mock.ExpectQuery(`SELECT\s+\(SELECT COUNT\(\*\)::int FROM threads`).
		WithArgs(uid, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{
			"threads", "wall_posts", "thread_replies", "wall_comments",
			"likes_received", "likes_given", "friends", "gifts_received",
			"gifts_sent", "drops_earned", "drops_spent",
		}).AddRow(0, 0, 0, 0, 0, 0, 0, 0, 0, int64(0), int64(0)))
	mock.ExpectQuery(`SELECT COALESCE\(b\.name, ''\), COALESCE\(b\.slug, ''\), COUNT\(\*\)::int\s+FROM threads t\s+JOIN boards b`).
		WithArgs(uid, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"name", "slug", "cnt"}))
	mock.ExpectQuery(`SELECT visit_date FROM user_daily_visits`).
		WithArgs(uid, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"visit_date"}))

	c, w := newGETContextWithClaims("/api/v1/wrapped?year=2025", nil, &auth.Claims{UserID: uid})
	h.GetMyWrapped(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
	var resp struct {
		Data WrappedStats `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("bad JSON: %v", err)
	}
	if resp.Data.Year != 2025 || resp.Data.Posts != 0 || resp.Data.TopBoardSlug != "" || resp.Data.ActiveDays != 0 {
		t.Fatalf("unexpected empty wrapped: %+v", resp.Data)
	}
}

func TestGetMyWrapped_RejectsFutureOrInvalidYear(t *testing.T) {
	h, _ := setupProfilesHandler(t)
	uid := "44444444-4444-4444-4444-444444444444"
	c, w := newGETContextWithClaims("/api/v1/wrapped?year=2999", nil, &auth.Claims{UserID: uid})
	h.GetMyWrapped(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for future year, got %d", w.Code)
	}
	c, w = newGETContextWithClaims("/api/v1/wrapped?year=abc", nil, &auth.Claims{UserID: uid})
	h.GetMyWrapped(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid year, got %d", w.Code)
	}
}

func TestLongestVisitStreak(t *testing.T) {
	dates := []time.Time{
		time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
		time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC),
		time.Date(2026, 1, 4, 0, 0, 0, 0, time.UTC),
		time.Date(2026, 1, 5, 0, 0, 0, 0, time.UTC),
		time.Date(2026, 1, 6, 0, 0, 0, 0, time.UTC),
	}
	if got := longestVisitStreak(dates); got != 3 {
		t.Fatalf("expected streak 3, got %d", got)
	}
	if got := longestVisitStreak(nil); got != 0 {
		t.Fatalf("expected 0 for no dates, got %d", got)
	}
}
