package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/models"
)

const statsUID = "550e8400-e29b-41d4-a716-446655440000"

const (
	headerRe         = `SELECT username,.*COALESCE\(post_count, 0\), COALESCE\(comment_count, 0\),`
	showDetailedRe   = `SELECT COALESCE\(show_detailed_stats, false\) FROM privacy_settings`
	breakdownRe      = `SELECT\s+COUNT\(\*\) FILTER \(WHERE kind = 'post'\)`
	activityDailyRe  = `SELECT \(created_at AT TIME ZONE 'UTC'\)::date::text, COUNT\(\*\)::float8`
	activitySeriesRe = `SELECT kind, day, SUM\(val\)::float8 AS val FROM \(`
)

// expectStatsHeader sets up the username + maintained counters read.
func expectStatsHeader(mock sqlmock.Sqlmock, username string, aura float64) {
	mock.ExpectQuery(headerRe).WithArgs(statsUID).
		WillReturnRows(sqlmock.NewRows([]string{
			"username", "posts", "comments",
			"likes_received", "likes_given", "views_received", "aura", "session_minutes",
		}).AddRow(username, 61, 20, 82, 61, 777, aura, 300))
}

func statsFromResponse(t *testing.T, body []byte) userStatsResponse {
	t.Helper()
	var resp models.APIResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	raw, err := json.Marshal(resp.Data)
	if err != nil {
		t.Fatalf("marshal data: %v", err)
	}
	var out userStatsResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("unmarshal stats: %v", err)
	}
	return out
}

func TestGetUserStats_InvalidID(t *testing.T) {
	handler, _ := setupProfilesHandler(t)
	c, w := newGETContext("/api/v1/users/bad-id/stats", nil)
	c.Params = []gin.Param{{Key: "id", Value: "bad-id"}}

	handler.GetUserStats(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetUserStats_UnknownUser(t *testing.T) {
	handler, mock := setupProfilesHandler(t)
	c, w := newGETContext("/api/v1/users/"+statsUID+"/stats", nil)
	c.Params = []gin.Param{{Key: "id", Value: statsUID}}

	mock.ExpectQuery(headerRe).WithArgs(statsUID).WillReturnError(sql.ErrNoRows)

	handler.GetUserStats(c)

	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", w.Code)
	}
}

// A private profile seen by a non-friend: the stats page still opens (fields
// are independent in v2), but stats_visibility inherited as friends hides the
// numbers (stats_hidden=true, no totals).
func TestGetUserStats_PrivateProfileForStranger(t *testing.T) {
	handler, mock := setupProfilesHandler(t)
	c, w := newGETContextWithClaims("/api/v1/users/"+statsUID+"/stats", nil,
		&auth.Claims{UserID: "stranger", Username: "stranger"})
	c.Params = []gin.Param{{Key: "id", Value: statsUID}}

	expectStatsHeader(mock, "alice", 1002)
	expectPrivacyBatch(mock, privacyBatchRow{id: statsUID, private: true})
	expectMutualFriends(mock) // not a friend

	handler.GetUserStats(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	out := statsFromResponse(t, w.Body.Bytes())
	if !out.CanView {
		t.Fatal("expected can_view=true: stats visibility is per-field, not gated by the profile page")
	}
	if !out.StatsHidden {
		t.Fatal("expected stats_hidden=true for a non-friend of a legacy private profile")
	}
	if out.Username != "alice" {
		t.Fatalf("username should still be present, got %q", out.Username)
	}
	if out.Totals != nil || len(out.AuraBreakdown) != 0 || len(out.ActivitySeries) != 0 {
		t.Fatalf("hidden stats must expose no numbers, got %+v", out)
	}
}

// The owner gets totals, the full breakdown and the activity series.
func TestGetUserStats_OwnerGetsEverything(t *testing.T) {
	handler, mock := setupProfilesHandler(t)
	c, w := newGETContextWithClaims("/api/v1/users/"+statsUID+"/stats", nil,
		&auth.Claims{UserID: statsUID, Username: "me"})
	c.Params = []gin.Param{{Key: "id", Value: statsUID}}

	expectStatsHeader(mock, "alice", 1002)
	expectPrivacyBatch(mock) // no row → public defaults; owner → no friend query
	mock.ExpectQuery(breakdownRe).WithArgs(statsUID).
		WillReturnRows(sqlmock.NewRows([]string{"p", "c", "pn", "cn", "pv", "cv"}).
			AddRow(51, 20, 40.0, 12.0, 60.0, 24.0))
	mock.ExpectQuery(activityDailyRe).WithArgs(statsUID, 30).
		WillReturnRows(sqlmock.NewRows([]string{"date", "events"}).
			AddRow("2026-09-29", 7.0).AddRow("2026-09-30", 3.0))
	mock.ExpectQuery(activitySeriesRe).WithArgs(statsUID, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"kind", "day", "val"}).
			AddRow("posts", "2026-09-29", 2.0).AddRow("aura", "2026-09-29", 15.5))

	handler.GetUserStats(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	out := statsFromResponse(t, w.Body.Bytes())
	if !out.CanView || !out.Detailed || out.StatsHidden {
		t.Fatalf("owner flags wrong: %+v", out)
	}
	if out.Totals == nil || out.Totals.Aura != 1002 || out.Totals.SessionMinutes != 300 {
		t.Fatalf("unexpected totals: %+v", out.Totals)
	}
	if len(out.AuraBreakdown) != 4 {
		t.Fatalf("expected 4 breakdown terms, got %d", len(out.AuraBreakdown))
	}
	values := map[string]float64{}
	for _, e := range out.AuraBreakdown {
		values[e.Key] = e.Value
	}
	if values["posts"] != 255 || values["comments"] != 20 || values["post_votes"] != 60 || values["comment_votes"] != 24 {
		t.Fatalf("unexpected breakdown values: %+v", values)
	}
	if len(out.ActivityDaily) != 2 || out.ActivityDaily[1].Events != 3 {
		t.Fatalf("expected 2 activity days, got %+v", out.ActivityDaily)
	}
	if len(out.ActivitySeries["posts"]) != 1 || len(out.ActivitySeries["aura"]) != 1 {
		t.Fatalf("expected posts + aura series, got %+v", out.ActivitySeries)
	}
}

// A public profile without show_detailed_stats: totals only.
func TestGetUserStats_PublicProfileWithoutDetailed(t *testing.T) {
	handler, mock := setupProfilesHandler(t)
	c, w := newGETContext("/api/v1/users/"+statsUID+"/stats", nil)
	c.Params = []gin.Param{{Key: "id", Value: statsUID}}

	expectStatsHeader(mock, "alice", 8)
	expectPrivacyBatch(mock) // public, no toggles → detailed stays off

	handler.GetUserStats(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	out := statsFromResponse(t, w.Body.Bytes())
	if !out.CanView || out.Detailed {
		t.Fatalf("expected public, non-detailed, got %+v", out)
	}
	if out.Totals == nil || out.Totals.Aura != 8 {
		t.Fatalf("totals should still be present, got %+v", out.Totals)
	}
	if len(out.AuraBreakdown) != 0 || len(out.ActivitySeries) != 0 {
		t.Fatal("breakdown/series must be withheld without show_detailed_stats")
	}
}

// A public profile with show_detailed_stats: breakdown + activity included.
func TestGetUserStats_PublicProfileWithDetailed(t *testing.T) {
	handler, mock := setupProfilesHandler(t)
	c, w := newGETContext("/api/v1/users/"+statsUID+"/stats", nil)
	c.Params = []gin.Param{{Key: "id", Value: statsUID}}

	expectStatsHeader(mock, "alice", 8)
	// show_detailed_stats + every metric enabled lives in the v2 config.
	mock.ExpectQuery(privacyBatchSettingsRe).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows(privacyContentColumns()).
			AddRow(statsUID, false, false, false, true, "custom", false,
				[]byte(`{"show_detailed_stats":true,"stats_metrics":{"aura":true,"posts":true,"comments":true,"likes":true,"time":true}}`),
				false, false))
	mock.ExpectQuery(breakdownRe).WithArgs(statsUID).
		WillReturnRows(sqlmock.NewRows([]string{"p", "c", "pn", "cn", "pv", "cv"}).
			AddRow(0, 0, 0.0, 0.0, 0.0, 0.0))
	mock.ExpectQuery(activityDailyRe).WithArgs(statsUID, 30).
		WillReturnRows(sqlmock.NewRows([]string{"date", "events"}))
	mock.ExpectQuery(activitySeriesRe).WithArgs(statsUID, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"kind", "day", "val"}))

	handler.GetUserStats(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	out := statsFromResponse(t, w.Body.Bytes())
	if !out.Detailed {
		t.Fatalf("expected detailed=true, got %+v", out)
	}
	if len(out.AuraBreakdown) != 4 {
		t.Fatalf("expected 4 breakdown terms, got %d", len(out.AuraBreakdown))
	}
}

func TestParseActivityDays(t *testing.T) {
	cases := map[string]int{"": 30, "7": 7, "0": 30, "abc": 30, "100000": maxActivityDays}
	for in, want := range cases {
		if got := parseActivityDays(in); got != want {
			t.Errorf("parseActivityDays(%q) = %d, want %d", in, got, want)
		}
	}
}
