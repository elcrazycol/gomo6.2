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

var wrappedTopPostColumns = []string{
	"kind", "id", "public_id", "title", "excerpt", "views_count", "upvotes_count",
	"board_slug", "board_is_gomosub", "wall_owner_public_id", "wall_owner_id",
}

var wrappedRarestColumns = []string{
	"group_key", "title", "name_key", "icon", "kind", "level",
	"owner_share", "image_url", "level_images",
}

func expectWrappedEmptyHighlights(mock sqlmock.Sqlmock, uid string) {
	mock.ExpectQuery(`(?s)WITH candidates AS .*ORDER BY views_count DESC, upvotes_count DESC, id DESC LIMIT 1`).
		WithArgs(uid, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows(wrappedTopPostColumns))
	mock.ExpectQuery(`(?s)WITH candidates AS .*ORDER BY upvotes_count DESC, views_count DESC, id DESC LIMIT 1`).
		WithArgs(uid, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows(wrappedTopPostColumns))
	mock.ExpectQuery(`(?s)WITH owned AS .*ORDER BY owner_share ASC NULLS LAST`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows(wrappedRarestColumns))
	mock.ExpectQuery(`(?s)WITH earned AS .*FROM notifications`).
		WithArgs(uid, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))
}

func TestGetMyWrapped_AggregatesYearAndTopBoard(t *testing.T) {
	h, mock := setupProfilesHandler(t)
	uid := "11111111-1111-1111-1111-111111111111"
	expectWrappedCounts(mock, uid)
	mock.ExpectQuery(`SELECT COALESCE\(b\.name, ''\), COALESCE\(b\.slug, ''\), COUNT\(\*\)::int\s+FROM threads t\s+JOIN boards b`).
		WithArgs(uid, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"name", "slug", "cnt"}).AddRow("Технологии", "tech", 3))
	mock.ExpectQuery(`(?s)WITH candidates AS .*ORDER BY views_count DESC, upvotes_count DESC, id DESC LIMIT 1`).
		WithArgs(uid, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows(wrappedTopPostColumns).
			AddRow("thread", "thread-1", int64(315), "Как собрать ПК", "Подробный гайд по сборке…", int64(345), int64(17), "tech", true, nil, nil))
	mock.ExpectQuery(`(?s)WITH candidates AS .*ORDER BY upvotes_count DESC, views_count DESC, id DESC LIMIT 1`).
		WithArgs(uid, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows(wrappedTopPostColumns).
			AddRow("wall_post", "wall-1", int64(77), "Мой сетап", "Показываю стол и полку", int64(90), int64(42), "", false, int64(42), uid))
	mock.ExpectQuery(`(?s)WITH owned AS .*ORDER BY owner_share ASC NULLS LAST`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows(wrappedRarestColumns).
			AddRow("b_tenure", "achievements.b_tenure.title", "achievements.b_tenure.3.name", "clock", "milestone", 3, 1.25, "", `{"3":"/art.png"}`))
	mock.ExpectQuery(`(?s)WITH earned AS .*FROM notifications`).
		WithArgs(uid, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(6))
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
	if st.MostViewedPost == nil || st.MostViewedPost.Kind != "thread" || st.MostViewedPost.Href != "/g/tech/thread/315" ||
		st.MostViewedPost.Views != 345 || st.MostViewedPost.Upvotes != 17 {
		t.Fatalf("unexpected most viewed post: %+v", st.MostViewedPost)
	}
	if st.MostUpvotedPost == nil || st.MostUpvotedPost.Kind != "wall_post" || st.MostUpvotedPost.Href != "/profile/42/wall/77" ||
		st.MostUpvotedPost.Title != "Мой сетап" || st.MostUpvotedPost.Upvotes != 42 {
		t.Fatalf("unexpected most upvoted post: %+v", st.MostUpvotedPost)
	}
	if st.RarestAchievement == nil || st.RarestAchievement.GroupKey != "b_tenure" || st.RarestAchievement.Level != 3 ||
		st.RarestAchievement.OwnerShare == nil || *st.RarestAchievement.OwnerShare != 1.25 ||
		st.RarestAchievement.LevelImages["3"] != "/art.png" {
		t.Fatalf("unexpected rarest achievement: %+v", st.RarestAchievement)
	}
	if st.AchievementsEarned != 6 {
		t.Fatalf("expected 6 achievements earned, got %d", st.AchievementsEarned)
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
	expectWrappedEmptyHighlights(mock, uid)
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
	if resp.Data.MostViewedPost != nil || resp.Data.MostUpvotedPost != nil ||
		resp.Data.RarestAchievement != nil || resp.Data.AchievementsEarned != 0 {
		t.Fatalf("expected no highlights for an empty year, got %+v", resp.Data)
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
