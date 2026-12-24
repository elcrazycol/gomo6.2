package activitypass

import (
	"context"
	"errors"
	"regexp"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
)

func expectSeasonByID(mock sqlmock.Sqlmock, s *Season) {
	mock.ExpectQuery(regexp.QuoteMeta(`FROM pass_seasons WHERE id = $1::uuid`)).
		WithArgs(s.ID).
		WillReturnRows(sqlmock.NewRows(seasonRowColumns()).
			AddRow(s.ID, s.Number, s.Name, s.StartsAt, s.EndsAt, []byte(`{}`), s.CreatedAt, nil))
}

func TestClaim_DropsAndChest(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)

	// Default level 10 rewards: drops 40 + rarity chest.
	expectSeasonByID(mock, season)
	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT level FROM pass_progress`)).
		WithArgs("user-1", testSeasonID).
		WillReturnRows(sqlmock.NewRows([]string{"level"}).AddRow(10))
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_claims`)).
		WithArgs("user-1", testSeasonID, 10, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"inserted"}).AddRow(true))
	mock.ExpectQuery(regexp.QuoteMeta(`UPDATE users SET drops`)).
		WithArgs(40, "user-1").
		WillReturnRows(sqlmock.NewRows([]string{"drops"}).AddRow(140))
	mock.ExpectExec(regexp.QuoteMeta(`INSERT INTO drops_transactions`)).
		WithArgs("user-1", 40, 140, "Activity Pass S1 L10: +40 drops").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_chests`)).
		WithArgs("user-1", testSeasonID, 10, "rarity_chest").
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow("chest-1"))
	mock.ExpectCommit()

	granted, err := svc.Claim(context.Background(), "user-1", testSeasonID, 10)
	if err != nil {
		t.Fatalf("Claim: %v", err)
	}
	if len(granted) != 2 {
		t.Fatalf("expected 2 rewards, got %+v", granted)
	}
	if granted[0].Kind != RewardKindDrops || granted[0].Amount != 40 {
		t.Fatalf("unexpected drops reward: %+v", granted[0])
	}
	if granted[1].Kind != RewardKindChest || granted[1].ChestID != "chest-1" {
		t.Fatalf("unexpected chest reward: %+v", granted[1])
	}
}

func TestClaim_LevelNotReached(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)

	expectSeasonByID(mock, season)
	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT level FROM pass_progress`)).
		WithArgs("user-1", testSeasonID).
		WillReturnRows(sqlmock.NewRows([]string{"level"}).AddRow(4))
	mock.ExpectRollback()

	if _, err := svc.Claim(context.Background(), "user-1", testSeasonID, 10); !errors.Is(err, ErrLevelNotReached) {
		t.Fatalf("expected ErrLevelNotReached, got %v", err)
	}
}

func TestClaim_NoProgressRow(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)

	expectSeasonByID(mock, season)
	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT level FROM pass_progress`)).
		WithArgs("user-1", testSeasonID).
		WillReturnRows(sqlmock.NewRows([]string{"level"}))
	mock.ExpectRollback()

	if _, err := svc.Claim(context.Background(), "user-1", testSeasonID, 1); !errors.Is(err, ErrLevelNotReached) {
		t.Fatalf("expected ErrLevelNotReached, got %v", err)
	}
}

func TestClaim_AlreadyClaimed(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)

	expectSeasonByID(mock, season)
	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT level FROM pass_progress`)).
		WithArgs("user-1", testSeasonID).
		WillReturnRows(sqlmock.NewRows([]string{"level"}).AddRow(10))
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_claims`)).
		WithArgs("user-1", testSeasonID, 10, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"inserted"}))
	mock.ExpectRollback()

	if _, err := svc.Claim(context.Background(), "user-1", testSeasonID, 10); !errors.Is(err, ErrAlreadyClaimed) {
		t.Fatalf("expected ErrAlreadyClaimed, got %v", err)
	}
}

func TestClaim_ClosedWindow(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)
	// 8 days past the end: grace is 7.
	season.EndsAt = now.Add(-8 * 24 * time.Hour)
	expectSeasonByID(mock, season)

	if _, err := svc.Claim(context.Background(), "user-1", testSeasonID, 1); !errors.Is(err, ErrClaimClosed) {
		t.Fatalf("expected ErrClaimClosed, got %v", err)
	}
}

func TestClaim_WithinGraceStillOpen(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)
	season.EndsAt = now.Add(-6 * 24 * time.Hour)
	season.StartsAt = now.Add(-96 * 24 * time.Hour)
	// SeasonByID reads default grace (7 days) from `{}`.
	expectSeasonByID(mock, season)
	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT level FROM pass_progress`)).
		WithArgs("user-1", testSeasonID).
		WillReturnRows(sqlmock.NewRows([]string{"level"}).AddRow(1))
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO pass_claims`)).
		WithArgs("user-1", testSeasonID, 1, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"inserted"}).AddRow(true))
	mock.ExpectQuery(regexp.QuoteMeta(`UPDATE users SET drops`)).
		WithArgs(22, "user-1").
		WillReturnRows(sqlmock.NewRows([]string{"drops"}).AddRow(22))
	mock.ExpectExec(regexp.QuoteMeta(`INSERT INTO drops_transactions`)).
		WithArgs("user-1", 22, 22, "Activity Pass S1 L1: +22 drops").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	granted, err := svc.Claim(context.Background(), "user-1", testSeasonID, 1)
	if err != nil {
		t.Fatalf("Claim within grace: %v", err)
	}
	if len(granted) != 1 || granted[0].Amount != 22 {
		t.Fatalf("unexpected rewards: %+v", granted)
	}
}

func TestClaim_OutOfRangeAndNoReward(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	svc, mock := newTestService(t, now)
	season := mkSeason(now)

	expectSeasonByID(mock, season)
	if _, err := svc.Claim(context.Background(), "user-1", testSeasonID, 101); !errors.Is(err, ErrLevelOutOfRange) {
		t.Fatalf("expected ErrLevelOutOfRange, got %v", err)
	}
	expectSeasonByID(mock, season)
	if _, err := svc.Claim(context.Background(), "user-1", testSeasonID, 0); !errors.Is(err, ErrLevelOutOfRange) {
		t.Fatalf("expected ErrLevelOutOfRange for 0, got %v", err)
	}

	// Season with rewards only on level 2: level 1 has none.
	mock.ExpectQuery(regexp.QuoteMeta(`FROM pass_seasons WHERE id = $1::uuid`)).
		WithArgs(testSeasonID).
		WillReturnRows(sqlmock.NewRows(seasonRowColumns()).
			AddRow(testSeasonID, 1, "S1", season.StartsAt, season.EndsAt,
				[]byte(`{"rewards":[{"level":2,"rewards":[{"kind":"drops","amount":5}]}]}`), season.CreatedAt, nil))
	if _, err := svc.Claim(context.Background(), "user-1", testSeasonID, 1); !errors.Is(err, ErrNoReward) {
		t.Fatalf("expected ErrNoReward, got %v", err)
	}
}
