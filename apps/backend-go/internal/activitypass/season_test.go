package activitypass

import (
	"context"
	"errors"
	"regexp"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
)

func seasonRowColumns() []string {
	return []string{"id", "number", "name", "starts_at", "ends_at", "config", "created_at", "backfilled_at"}
}

func TestActiveSeason_FoundWithDefaultConfig(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	starts, ends := now.Add(-24*time.Hour), now.Add(60*24*time.Hour)
	mock.ExpectQuery(regexp.QuoteMeta(`FROM pass_seasons`)).
		WithArgs(now).
		WillReturnRows(sqlmock.NewRows(seasonRowColumns()).
			AddRow(testSeasonID, 1, "Сезон 1", starts, ends, []byte(`{}`), starts, nil))

	season, err := svc.ActiveSeason(context.Background(), now)
	if err != nil {
		t.Fatalf("ActiveSeason: %v", err)
	}
	if season.ID != testSeasonID || season.Number != 1 || season.Name != "Сезон 1" {
		t.Fatalf("unexpected season: %+v", season)
	}
	if season.Config.BaseXP != 100 || season.Config.LevelCount != 100 {
		t.Fatalf("defaults not applied to stored config: %+v", season.Config)
	}
}

func TestActiveSeason_NotFound(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	mock.ExpectQuery(regexp.QuoteMeta(`FROM pass_seasons`)).
		WillReturnRows(sqlmock.NewRows(seasonRowColumns()))
	if _, err := svc.ActiveSeason(context.Background(), now); !errors.Is(err, ErrSeasonNotFound) {
		t.Fatalf("expected ErrSeasonNotFound, got %v", err)
	}
}

func TestActiveSeason_InvalidStoredConfig(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	mock.ExpectQuery(regexp.QuoteMeta(`FROM pass_seasons`)).
		WillReturnRows(sqlmock.NewRows(seasonRowColumns()).
			AddRow(testSeasonID, 1, "S1", now.Add(-time.Hour), now.Add(time.Hour), []byte(`{"base_xp":0}`), now, nil))
	if _, err := svc.ActiveSeason(context.Background(), now); err == nil {
		t.Fatal("expected config validation error")
	}
}

func TestClaimableSeason_IncludesGraceWindow(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	start := now.Add(-95 * 24 * time.Hour)
	end := now.Add(-3 * 24 * time.Hour) // ended 3 days ago, grace 7 days
	mock.ExpectQuery(regexp.QuoteMeta(`FROM pass_seasons`)).
		WithArgs(now).
		WillReturnRows(sqlmock.NewRows(seasonRowColumns()).
			AddRow(testSeasonID, 1, "Сезон 1", start, end, []byte(`{}`), start, nil))

	season, err := svc.ClaimableSeason(context.Background(), now)
	if err != nil {
		t.Fatalf("ClaimableSeason: %v", err)
	}
	if season.ID != testSeasonID {
		t.Fatalf("unexpected season: %+v", season)
	}
	if got, want := season.ClaimWindowEnd(), end.Add(7*24*time.Hour); !got.Equal(want) {
		t.Fatalf("claim window end = %v, want %v", got, want)
	}
}

func TestClaimableSeason_SkipsExpiredGrace(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	start := now.Add(-100 * 24 * time.Hour)
	end := now.Add(-10 * 24 * time.Hour) // 10 days past end, grace 7
	mock.ExpectQuery(regexp.QuoteMeta(`FROM pass_seasons`)).
		WithArgs(now).
		WillReturnRows(sqlmock.NewRows(seasonRowColumns()).
			AddRow(testSeasonID, 1, "Сезон 1", start, end, []byte(`{}`), start, nil))
	if _, err := svc.ClaimableSeason(context.Background(), now); !errors.Is(err, ErrSeasonNotFound) {
		t.Fatalf("expected ErrSeasonNotFound, got %v", err)
	}
}

func TestClaimableSeason_PrefersLiveSeasonOverPreviousGrace(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	oldStart, oldEnd := now.Add(-95*24*time.Hour), now.Add(-2*24*time.Hour)
	newStart, newEnd := now.Add(-24*time.Hour), now.Add(89*24*time.Hour)
	mock.ExpectQuery(regexp.QuoteMeta(`FROM pass_seasons`)).
		WithArgs(now).
		WillReturnRows(sqlmock.NewRows(seasonRowColumns()).
			AddRow("22222222-2222-2222-2222-222222222222", 2, "Сезон 2", newStart, newEnd, []byte(`{}`), newStart, nil).
			AddRow(testSeasonID, 1, "Сезон 1", oldStart, oldEnd, []byte(`{}`), oldStart, nil))
	season, err := svc.ClaimableSeason(context.Background(), now)
	if err != nil {
		t.Fatal(err)
	}
	if season.Number != 2 {
		t.Fatalf("expected live season 2, got %d", season.Number)
	}
}

func TestCreateSeason_Validates(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, _ := newTestService(t, now)
	cfg := DefaultConfig()
	if _, err := svc.CreateSeason(context.Background(), 0, "S", now, now.Add(time.Hour), cfg); !errors.Is(err, ErrInvalidSeason) {
		t.Fatalf("expected ErrInvalidSeason for number 0, got %v", err)
	}
	if _, err := svc.CreateSeason(context.Background(), 1, "", now, now.Add(time.Hour), cfg); !errors.Is(err, ErrInvalidSeason) {
		t.Fatalf("expected ErrInvalidSeason for empty name, got %v", err)
	}
	if _, err := svc.CreateSeason(context.Background(), 2, "S", now, now, cfg); !errors.Is(err, ErrInvalidSeason) {
		t.Fatalf("expected ErrInvalidSeason for empty window, got %v", err)
	}
	bad := cfg
	bad.BaseXP = 0
	if _, err := svc.CreateSeason(context.Background(), 2, "S", now, now.Add(time.Hour), bad); err == nil {
		t.Fatal("expected config validation error")
	}
}

func TestCreateSeason_Inserts(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	cfg := DefaultConfig()
	start, end := now, now.Add(90*24*time.Hour)
	created := now
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_seasons`)).
		WithArgs(2, "Сезон 2", start, end, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"id", "created_at"}).AddRow("22222222-2222-2222-2222-222222222222", created))
	season, err := svc.CreateSeason(context.Background(), 2, "Сезон 2", start, end, cfg)
	if err != nil {
		t.Fatalf("CreateSeason: %v", err)
	}
	if season.ID != "22222222-2222-2222-2222-222222222222" || season.Number != 2 {
		t.Fatalf("unexpected season: %+v", season)
	}
}
