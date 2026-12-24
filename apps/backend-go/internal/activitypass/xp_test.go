package activitypass

import (
	"context"
	"errors"
	"regexp"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
)

const testSeasonID = "11111111-1111-1111-1111-111111111111"

func mkSeason(now time.Time) *Season {
	return &Season{
		ID: testSeasonID, Number: 1, Name: "Сезон 1",
		StartsAt:  now.Add(-24 * time.Hour),
		EndsAt:    now.Add(60 * 24 * time.Hour),
		Config:    DefaultConfig(),
		CreatedAt: now.Add(-24 * time.Hour),
	}
}

func newTestService(t *testing.T, now time.Time) (*Service, sqlmock.Sqlmock) {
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
	svc := New(db)
	svc.now = func() time.Time { return now }
	return svc, mock
}

func TestAward_Applied(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)

	mock.ExpectBegin()
	// entry_created cap is 5/day: count 0 → allowed.
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT COUNT(*) FROM pass_xp_events`)).
		WithArgs(testSeasonID, "user-1", "2026-12-24", "entry_created").
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_xp_events`)).
		WithArgs("user-1", testSeasonID, "entry_created", "evt-1", now, "2026-12-24", 25).
		WillReturnRows(sqlmock.NewRows([]string{"inserted"}).AddRow(true))
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_progress`)).
		WithArgs("user-1", testSeasonID, 25).
		WillReturnRows(sqlmock.NewRows([]string{"xp"}).AddRow(100))
	mock.ExpectExec(regexp.QuoteMeta(`UPDATE pass_progress SET level = $3`)).
		WithArgs("user-1", testSeasonID, 1).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	res, err := svc.Award(context.Background(), season, "user-1", "entry_created", "evt-1", now)
	if err != nil {
		t.Fatalf("Award: %v", err)
	}
	if !res.Applied || res.Points != 25 || res.XP != 100 || res.Level != 1 {
		t.Fatalf("unexpected result: %+v", res)
	}
}

func TestAward_DailyCapReached(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)

	mock.ExpectBegin()
	// daily_visit cap is 1/day and today's visit is already credited.
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT COUNT(*) FROM pass_xp_events`)).
		WithArgs(testSeasonID, "user-1", "2026-12-24", SourceDailyVisit).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(1))
	mock.ExpectRollback()

	res, err := svc.Award(context.Background(), season, "user-1", SourceDailyVisit, "2026-12-24", now)
	if err != nil {
		t.Fatalf("Award: %v", err)
	}
	if res.Applied || res.Reason != ReasonDailyCap {
		t.Fatalf("expected daily cap refusal, got %+v", res)
	}
}

func TestAward_DuplicateSource(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)

	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT COUNT(*) FROM pass_xp_events`)).
		WithArgs(testSeasonID, "user-1", "2026-12-24", "entry_created").
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))
	// ON CONFLICT DO NOTHING returns no row.
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_xp_events`)).
		WillReturnRows(sqlmock.NewRows([]string{"inserted"}))
	mock.ExpectRollback()

	res, err := svc.Award(context.Background(), season, "user-1", "entry_created", "evt-1", now)
	if err != nil {
		t.Fatalf("Award: %v", err)
	}
	if res.Applied || res.Reason != ReasonDuplicate {
		t.Fatalf("expected duplicate refusal, got %+v", res)
	}
}

func TestAward_NoOpsNeedNoDBQueries(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)

	res, err := svc.Award(context.Background(), season, "user-1", "made_up_event", "x", now)
	if err != nil || res.Applied || res.Reason != ReasonUnconfigured {
		t.Fatalf("unconfigured source: %+v, %v", res, err)
	}
	res, err = svc.Award(context.Background(), season, "user-1", "daily_visit", "x", now.Add(-48*time.Hour))
	if err != nil || res.Applied || res.Reason != ReasonOutsideSeason {
		t.Fatalf("before season start: %+v, %v", res, err)
	}
	res, err = svc.Award(context.Background(), season, "user-1", "daily_visit", "x", season.EndsAt)
	if err != nil || res.Applied || res.Reason != ReasonOutsideSeason {
		t.Fatalf("at season end: %+v, %v", res, err)
	}
	// The season end instant belongs to the next season, not this one.
	_ = mock
}

func TestAward_ValidatesInput(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, _ := newTestService(t, now)
	season := mkSeason(now)
	if _, err := svc.Award(context.Background(), nil, "user-1", "daily_visit", "x", now); err == nil {
		t.Fatal("expected error for nil season")
	}
	if _, err := svc.Award(context.Background(), season, "", "daily_visit", "x", now); err == nil {
		t.Fatal("expected error for empty user")
	}
	if _, err := svc.Award(context.Background(), season, "user-1", "daily_visit", "", now); err == nil {
		t.Fatal("expected error for empty source id")
	}
}

func TestRecordEvent_NoActiveSeasonIsNoOp(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	mock.ExpectQuery(regexp.QuoteMeta(`FROM pass_seasons`)).
		WithArgs(now).
		WillReturnRows(sqlmock.NewRows([]string{"id", "number", "name", "starts_at", "ends_at", "config", "created_at", "backfilled_at"}))

	res, err := svc.RecordEvent(context.Background(), "user-1", "daily_visit", "2026-12-24", now)
	if err != nil || res.Applied || res.Reason != ReasonOutsideSeason {
		t.Fatalf("expected no-op without season, got %+v, %v", res, err)
	}
}

func TestRebuildProgress(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)

	mock.ExpectQuery(regexp.QuoteMeta(`SELECT user_id, COALESCE(SUM(points), 0) FROM pass_xp_events`)).
		WithArgs(testSeasonID).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "xp"}).
			AddRow("user-a", 250).
			AddRow("user-b", 100))
	mock.ExpectExec(regexp.QuoteMeta(`INSERT INTO pass_progress`)).
		WithArgs("user-a", testSeasonID, 250, 2).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(regexp.QuoteMeta(`INSERT INTO pass_progress`)).
		WithArgs("user-b", testSeasonID, 100, 1).
		WillReturnResult(sqlmock.NewResult(0, 1))

	n, err := svc.RebuildProgress(context.Background(), season)
	if err != nil {
		t.Fatalf("RebuildProgress: %v", err)
	}
	if n != 2 {
		t.Fatalf("expected 2 rows rebuilt, got %d", n)
	}
}

func TestRebuildProgress_QueryError(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)
	mock.ExpectQuery(regexp.QuoteMeta(`FROM pass_xp_events`)).WithArgs(testSeasonID).WillReturnError(errors.New("boom"))
	if _, err := svc.RebuildProgress(context.Background(), season); err == nil {
		t.Fatal("expected error")
	}
}

func TestBackfill_ReplaysActivityAndDailyClaims(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)
	evtAt := now.Add(-2 * time.Hour)
	claimAt := now.Add(-24 * time.Hour)

	mock.ExpectQuery(regexp.QuoteMeta(`FROM user_activity_events`)).
		WithArgs(season.StartsAt, season.EndsAt).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "event_type", "id", "created_at"}).
			AddRow("user-1", "entry_created", "evt-1", evtAt).
			AddRow("user-1", "retired_event", "evt-2", evtAt))
	mock.ExpectQuery(regexp.QuoteMeta(`FROM daily_quest_claims`)).
		WithArgs(season.StartsAt, season.EndsAt).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "quest_day", "quest_key", "claimed_at"}).
			AddRow("user-1", "2026-12-23", "__full__", claimAt))

	// entry_created → +25 XP
	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT COUNT(*) FROM pass_xp_events`)).
		WithArgs(testSeasonID, "user-1", "2026-12-24", "entry_created").
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_xp_events`)).
		WithArgs("user-1", testSeasonID, "entry_created", "evt-1", evtAt, "2026-12-24", 25).
		WillReturnRows(sqlmock.NewRows([]string{"inserted"}).AddRow(true))
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_progress`)).
		WithArgs("user-1", testSeasonID, 25).
		WillReturnRows(sqlmock.NewRows([]string{"xp"}).AddRow(25))
	mock.ExpectExec(regexp.QuoteMeta(`UPDATE pass_progress SET level = $3`)).
		WithArgs("user-1", testSeasonID, 0).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	// daily __full__ → +100 XP, source id day:quest_key
	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT COUNT(*) FROM pass_xp_events`)).
		WithArgs(testSeasonID, "user-1", "2026-12-23", SourceDailyFull).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_xp_events`)).
		WithArgs("user-1", testSeasonID, SourceDailyFull, "2026-12-23:__full__", claimAt, "2026-12-23", 100).
		WillReturnRows(sqlmock.NewRows([]string{"inserted"}).AddRow(true))
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_progress`)).
		WithArgs("user-1", testSeasonID, 100).
		WillReturnRows(sqlmock.NewRows([]string{"xp"}).AddRow(125))
	mock.ExpectExec(regexp.QuoteMeta(`UPDATE pass_progress SET level = $3`)).
		WithArgs("user-1", testSeasonID, 1).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	applied, err := svc.Backfill(context.Background(), season)
	if err != nil {
		t.Fatalf("Backfill: %v", err)
	}
	if applied != 2 {
		t.Fatalf("expected 2 applied awards, got %d", applied)
	}
}

func TestAwardPoints_UsesExplicitValueAndSourceCap(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)

	// daily_quest cap is 5/day; explicit points replace the rule's default 50.
	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT COUNT(*) FROM pass_xp_events`)).
		WithArgs(testSeasonID, "user-1", "2026-12-24", SourceDailyQuest).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(4))
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_xp_events`)).
		WithArgs("user-1", testSeasonID, SourceDailyQuest, "2026-12-24:daily_meme", now, "2026-12-24", 120).
		WillReturnRows(sqlmock.NewRows([]string{"inserted"}).AddRow(true))
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_progress`)).
		WithArgs("user-1", testSeasonID, 120).
		WillReturnRows(sqlmock.NewRows([]string{"xp"}).AddRow(120))
	mock.ExpectExec(regexp.QuoteMeta(`UPDATE pass_progress SET level = $3`)).
		WithArgs("user-1", testSeasonID, 1).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	res, err := svc.AwardPoints(context.Background(), season, "user-1", SourceDailyQuest, "2026-12-24:daily_meme", 120, now)
	if err != nil {
		t.Fatalf("AwardPoints: %v", err)
	}
	if !res.Applied || res.Points != 120 || res.XP != 120 || res.Level != 1 {
		t.Fatalf("unexpected result: %+v", res)
	}
}

func TestAwardPoints_ZeroPointsIsNoOp(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, _ := newTestService(t, now)
	season := mkSeason(now)
	res, err := svc.AwardPoints(context.Background(), season, "user-1", SourceDailyQuest, "x", 0, now)
	if err != nil || res.Applied || res.Reason != ReasonUnconfigured {
		t.Fatalf("expected no-op for zero points, got %+v, %v", res, err)
	}
}
