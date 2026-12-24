package activitypass

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// Reasons an Award did not credit anything. An award that is refused for one
// of these is not an error: the caller simply moves on.
const (
	ReasonUnconfigured  = "unconfigured"   // source type has no rule in the season
	ReasonOutsideSeason = "outside_season" // occurred before starts_at or at/after ends_at
	ReasonDailyCap      = "daily_cap"      // the per-day allowance for this source is spent
	ReasonDuplicate     = "duplicate"      // the same (source_type, source_id) was already credited
)

// AwardResult is the outcome of one Award attempt.
type AwardResult struct {
	Applied bool   `json:"applied"`
	Reason  string `json:"reason,omitempty"`
	Points  int    `json:"points,omitempty"`
	XP      int    `json:"xp,omitempty"`
	Level   int    `json:"level,omitempty"`
}

// Award credits one XP source inside a season using the source rule's point
// value. It is idempotent per (season, user, source_type, source_id) and
// enforces the per-UTC-day cap of the source's rule before inserting. The
// ledger insert, progress update and level recompute share one transaction.
func (s *Service) Award(ctx context.Context, season *Season, userID, sourceType, sourceID string, occurredAt time.Time) (AwardResult, error) {
	if s == nil || s.db == nil {
		return AwardResult{}, fmt.Errorf("activitypass: nil db")
	}
	if season == nil {
		return AwardResult{}, fmt.Errorf("activitypass: Award: nil season")
	}
	if userID == "" || sourceType == "" || sourceID == "" {
		return AwardResult{}, fmt.Errorf("activitypass: Award: user, source type and id are required")
	}
	rule, ok := season.Config.RuleFor(sourceType)
	if !ok || rule.Points <= 0 {
		return AwardResult{Reason: ReasonUnconfigured}, nil
	}
	return s.award(ctx, season, userID, sourceType, sourceID, rule, rule.Points, occurredAt)
}

// AwardPoints credits one XP source with an explicit point value (for example
// a daily quest worth more XP than an easy one). The source rule still
// provides the daily cap (cap is counted per source type per UTC day); the
// explicit points replace the rule's default value.
func (s *Service) AwardPoints(ctx context.Context, season *Season, userID, sourceType, sourceID string, points int, occurredAt time.Time) (AwardResult, error) {
	if s == nil || s.db == nil {
		return AwardResult{}, fmt.Errorf("activitypass: nil db")
	}
	if season == nil {
		return AwardResult{}, fmt.Errorf("activitypass: AwardPoints: nil season")
	}
	if userID == "" || sourceType == "" || sourceID == "" {
		return AwardResult{}, fmt.Errorf("activitypass: AwardPoints: user, source type and id are required")
	}
	rule, ok := season.Config.RuleFor(sourceType)
	if !ok || points <= 0 {
		return AwardResult{Reason: ReasonUnconfigured}, nil
	}
	return s.award(ctx, season, userID, sourceType, sourceID, rule, points, occurredAt)
}

func (s *Service) award(ctx context.Context, season *Season, userID, sourceType, sourceID string, rule Rule, points int, occurredAt time.Time) (AwardResult, error) {
	at := occurredAt.UTC()
	if at.Before(season.StartsAt) || !at.Before(season.EndsAt) {
		return AwardResult{Reason: ReasonOutsideSeason}, nil
	}
	day := at.Format("2006-01-02")

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return AwardResult{}, fmt.Errorf("activitypass: award begin: %w", err)
	}
	defer tx.Rollback()

	if rule.DailyCap > 0 {
		var count int
		if err := tx.QueryRowContext(ctx, `
SELECT COUNT(*) FROM pass_xp_events
WHERE season_id = $1::uuid AND user_id = $2 AND day = $3::date AND source_type = $4`,
			season.ID, userID, day, sourceType).Scan(&count); err != nil {
			return AwardResult{}, fmt.Errorf("activitypass: daily cap probe: %w", err)
		}
		if count >= rule.DailyCap {
			return AwardResult{Reason: ReasonDailyCap}, nil
		}
	}

	var inserted bool
	err = tx.QueryRowContext(ctx, `
INSERT INTO pass_xp_events (user_id, season_id, source_type, source_id, occurred_at, day, points)
VALUES ($1, $2::uuid, $3, $4, $5, $6::date, $7)
ON CONFLICT (season_id, user_id, source_type, source_id) DO NOTHING
RETURNING TRUE`,
		userID, season.ID, sourceType, sourceID, at, day, points).Scan(&inserted)
	if errors.Is(err, sql.ErrNoRows) {
		return AwardResult{Reason: ReasonDuplicate}, nil
	}
	if err != nil {
		return AwardResult{}, fmt.Errorf("activitypass: xp ledger insert: %w", err)
	}

	var xp int
	if err := tx.QueryRowContext(ctx, `
INSERT INTO pass_progress (user_id, season_id, xp, level, updated_at)
VALUES ($1, $2::uuid, $3, 0, NOW())
ON CONFLICT (user_id, season_id) DO UPDATE
SET xp = pass_progress.xp + EXCLUDED.xp, updated_at = NOW()
RETURNING xp`, userID, season.ID, points).Scan(&xp); err != nil {
		return AwardResult{}, fmt.Errorf("activitypass: progress upsert: %w", err)
	}
	level := season.Config.LevelForXP(xp)
	if _, err := tx.ExecContext(ctx,
		"UPDATE pass_progress SET level = $3 WHERE user_id = $1 AND season_id = $2::uuid",
		userID, season.ID, level); err != nil {
		return AwardResult{}, fmt.Errorf("activitypass: progress level update: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return AwardResult{}, fmt.Errorf("activitypass: award commit: %w", err)
	}
	return AwardResult{Applied: true, Points: points, XP: xp, Level: level}, nil
}

// RecordEvent awards an event that happened now (or at the given instant) to
// the season live at that instant. No live season or an unconfigured source
// is a silent no-op, so this is safe to call from activity/quest hooks.
func (s *Service) RecordEvent(ctx context.Context, userID, sourceType, sourceID string, at time.Time) (AwardResult, error) {
	if at.IsZero() {
		at = s.now()
	}
	season, err := s.ActiveSeason(ctx, at)
	if errors.Is(err, ErrSeasonNotFound) {
		return AwardResult{Reason: ReasonOutsideSeason}, nil
	}
	if err != nil {
		return AwardResult{}, err
	}
	return s.Award(ctx, season, userID, sourceType, sourceID, at)
}

// RecordEventPoints is RecordEvent with an explicit point value (daily quests).
func (s *Service) RecordEventPoints(ctx context.Context, userID, sourceType, sourceID string, points int, at time.Time) (AwardResult, error) {
	if at.IsZero() {
		at = s.now()
	}
	season, err := s.ActiveSeason(ctx, at)
	if errors.Is(err, ErrSeasonNotFound) {
		return AwardResult{Reason: ReasonOutsideSeason}, nil
	}
	if err != nil {
		return AwardResult{}, err
	}
	return s.AwardPoints(ctx, season, userID, sourceType, sourceID, points, at)
}

type activityEventRow struct {
	UserID    string
	EventType string
	SourceID  string
	At        time.Time
}

type dailyClaimRow struct {
	UserID   string
	Day      string
	QuestKey string
	At       time.Time
}

// Backfill replays the whole season window from the two canonical sources
// (user_activity_events and daily_quest_claims) through Award, so
// retroactive XP is computed by exactly the same rules, caps and idempotency
// as live events. Running it twice credits nothing twice. Returns how many
// awards were newly applied.
func (s *Service) Backfill(ctx context.Context, season *Season) (int, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("activitypass: nil db")
	}
	if season == nil {
		return 0, fmt.Errorf("activitypass: Backfill: nil season")
	}

	activityRows, err := s.db.QueryContext(ctx, `
SELECT user_id, event_type, id::text, created_at
FROM user_activity_events
WHERE created_at >= $1 AND created_at < $2
ORDER BY created_at, id`, season.StartsAt, season.EndsAt)
	if err != nil {
		return 0, fmt.Errorf("activitypass: backfill activity query: %w", err)
	}
	var events []activityEventRow
	for activityRows.Next() {
		var r activityEventRow
		if err := activityRows.Scan(&r.UserID, &r.EventType, &r.SourceID, &r.At); err != nil {
			activityRows.Close()
			return 0, fmt.Errorf("activitypass: backfill activity scan: %w", err)
		}
		events = append(events, r)
	}
	if err := activityRows.Err(); err != nil {
		activityRows.Close()
		return 0, fmt.Errorf("activitypass: backfill activity rows: %w", err)
	}
	activityRows.Close()

	claimRows, err := s.db.QueryContext(ctx, `
SELECT user_id, quest_day::text, quest_key, claimed_at
FROM daily_quest_claims
WHERE claimed_at >= $1 AND claimed_at < $2
ORDER BY claimed_at`, season.StartsAt, season.EndsAt)
	if err != nil {
		return 0, fmt.Errorf("activitypass: backfill daily query: %w", err)
	}
	var claims []dailyClaimRow
	for claimRows.Next() {
		var r dailyClaimRow
		if err := claimRows.Scan(&r.UserID, &r.Day, &r.QuestKey, &r.At); err != nil {
			claimRows.Close()
			return 0, fmt.Errorf("activitypass: backfill daily scan: %w", err)
		}
		claims = append(claims, r)
	}
	if err := claimRows.Err(); err != nil {
		claimRows.Close()
		return 0, fmt.Errorf("activitypass: backfill daily rows: %w", err)
	}
	claimRows.Close()

	applied := 0
	// Collect-then-write: the read cursors are closed above, so Award's
	// transactions never compete with an open rows cursor for a connection.
	for _, e := range events {
		if _, ok := season.Config.RuleFor(e.EventType); !ok {
			continue
		}
		res, err := s.Award(ctx, season, e.UserID, e.EventType, e.SourceID, e.At)
		if err != nil {
			return applied, err
		}
		if res.Applied {
			applied++
		}
	}
	for _, c := range claims {
		sourceType := SourceDailyQuest
		if c.QuestKey == "__full__" {
			sourceType = SourceDailyFull
		}
		sourceID := c.Day + ":" + c.QuestKey
		res, err := s.Award(ctx, season, c.UserID, sourceType, sourceID, c.At)
		if err != nil {
			return applied, err
		}
		if res.Applied {
			applied++
		}
	}
	return applied, nil
}

// RebuildProgress recomputes pass_progress from the XP ledger for a season:
// the ledger is the source of truth, the progress row is a cache for reads
// and the leaderboard. Returns the number of progress rows written.
func (s *Service) RebuildProgress(ctx context.Context, season *Season) (int, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("activitypass: nil db")
	}
	if season == nil {
		return 0, fmt.Errorf("activitypass: RebuildProgress: nil season")
	}
	rows, err := s.db.QueryContext(ctx, `
SELECT user_id, COALESCE(SUM(points), 0)
FROM pass_xp_events
WHERE season_id = $1::uuid
GROUP BY user_id`, season.ID)
	if err != nil {
		return 0, fmt.Errorf("activitypass: rebuild query: %w", err)
	}
	type sumRow struct {
		UserID string
		XP     int
	}
	var sums []sumRow
	for rows.Next() {
		var r sumRow
		if err := rows.Scan(&r.UserID, &r.XP); err != nil {
			rows.Close()
			return 0, fmt.Errorf("activitypass: rebuild scan: %w", err)
		}
		sums = append(sums, r)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, fmt.Errorf("activitypass: rebuild rows: %w", err)
	}
	rows.Close()

	for _, r := range sums {
		level := season.Config.LevelForXP(r.XP)
		if _, err := s.db.ExecContext(ctx, `
INSERT INTO pass_progress (user_id, season_id, xp, level, updated_at)
VALUES ($1, $2::uuid, $3, $4, NOW())
ON CONFLICT (user_id, season_id) DO UPDATE
SET xp = EXCLUDED.xp, level = EXCLUDED.level, updated_at = NOW()`,
			r.UserID, season.ID, r.XP, level); err != nil {
			return 0, fmt.Errorf("activitypass: rebuild upsert: %w", err)
		}
	}
	return len(sums), nil
}

// InitialBackfill runs the retroactive replay once for the season live at
// `at`: when the season has never been backfilled, it replays the ledger and
// marks backfilled_at. Safe to call on every boot. Returns how many awards
// were newly applied (0 when already backfilled or no live season).
func (s *Service) InitialBackfill(ctx context.Context, at time.Time) (int, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("activitypass: nil db")
	}
	season, err := s.ActiveSeason(ctx, at)
	if errors.Is(err, ErrSeasonNotFound) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	if season.BackfilledAt != nil {
		return 0, nil
	}
	applied, err := s.Backfill(ctx, season)
	if err != nil {
		return applied, err
	}
	if _, err := s.db.ExecContext(ctx,
		"UPDATE pass_seasons SET backfilled_at = NOW() WHERE id = $1::uuid", season.ID); err != nil {
		return applied, fmt.Errorf("activitypass: mark backfilled: %w", err)
	}
	return applied, nil
}
