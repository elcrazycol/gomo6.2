package activitypass

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Errors returned by the service; the HTTP layer maps them onto statuses.
var (
	ErrSeasonNotFound = errors.New("activitypass: season not found")
	ErrInvalidSeason  = errors.New("activitypass: invalid season")
)

// Season is one Activity Pass season with its parsed config.
type Season struct {
	ID           string
	Number       int
	Name         string
	StartsAt     time.Time
	EndsAt       time.Time
	Config       Config
	CreatedAt    time.Time
	BackfilledAt *time.Time
}

// ClaimWindowEnd is the last instant a reward can be claimed: ends_at plus
// the configured grace window.
func (s *Season) ClaimWindowEnd() time.Time {
	return s.EndsAt.Add(time.Duration(s.Config.GraceDays) * 24 * time.Hour)
}

// Service owns pass season lookups and writes.
type Service struct {
	db  *sql.DB
	now func() time.Time
}

// New builds a service over db. A nil db is allowed (methods that touch the
// database will return an error).
func New(db *sql.DB) *Service {
	return &Service{db: db, now: time.Now}
}

const seasonSelect = `
SELECT id::text, number, name, starts_at, ends_at, config, created_at, backfilled_at
FROM pass_seasons`

func scanSeason(row interface{ Scan(...any) error }) (*Season, error) {
	var (
		s   Season
		raw []byte
		bf  sql.NullTime
	)
	if err := row.Scan(&s.ID, &s.Number, &s.Name, &s.StartsAt, &s.EndsAt, &raw, &s.CreatedAt, &bf); err != nil {
		return nil, err
	}
	if bf.Valid {
		t := bf.Time
		s.BackfilledAt = &t
	}
	cfg, err := ParseConfig(raw)
	if err != nil {
		return nil, fmt.Errorf("activitypass: season %s: %w", s.ID, err)
	}
	s.Config = cfg
	return &s, nil
}

// SeasonByID loads one season.
func (s *Service) SeasonByID(ctx context.Context, id string) (*Season, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("activitypass: nil db")
	}
	season, err := scanSeason(s.db.QueryRowContext(ctx, seasonSelect+" WHERE id = $1::uuid", id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrSeasonNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("activitypass: season by id: %w", err)
	}
	return season, nil
}

// ActiveSeason returns the season live at the given instant (starts_at <= at
// < ends_at). ErrSeasonNotFound when no season is running.
func (s *Service) ActiveSeason(ctx context.Context, at time.Time) (*Season, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("activitypass: nil db")
	}
	at = at.UTC()
	season, err := scanSeason(s.db.QueryRowContext(ctx,
		seasonSelect+" WHERE starts_at <= $1 AND ends_at > $1 ORDER BY starts_at DESC LIMIT 1", at))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrSeasonNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("activitypass: active season: %w", err)
	}
	return season, nil
}

// ClaimableSeason returns the season whose claim window contains the instant:
// either live, or ended within its grace window. When a new season already
// started, the live season wins.
func (s *Service) ClaimableSeason(ctx context.Context, at time.Time) (*Season, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("activitypass: nil db")
	}
	at = at.UTC()
	rows, err := s.db.QueryContext(ctx,
		seasonSelect+" WHERE starts_at <= $1 ORDER BY starts_at DESC LIMIT 10", at)
	if err != nil {
		return nil, fmt.Errorf("activitypass: claimable season: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		season, err := scanSeason(rows)
		if err != nil {
			return nil, err
		}
		if at.Before(season.EndsAt) || at.Before(season.ClaimWindowEnd()) {
			return season, nil
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("activitypass: claimable season rows: %w", err)
	}
	return nil, ErrSeasonNotFound
}

// CreateSeason inserts a season with a validated config. Used by tests and
// by future admin tooling/season rotation.
func (s *Service) CreateSeason(ctx context.Context, number int, name string, startsAt, endsAt time.Time, cfg Config) (*Season, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("activitypass: nil db")
	}
	if number < 1 || name == "" || !endsAt.After(startsAt) {
		return nil, ErrInvalidSeason
	}
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	raw, err := json.Marshal(cfg)
	if err != nil {
		return nil, fmt.Errorf("activitypass: marshal config: %w", err)
	}
	season := &Season{
		Number: number, Name: name,
		StartsAt: startsAt.UTC(), EndsAt: endsAt.UTC(),
		Config: cfg,
	}
	err = s.db.QueryRowContext(ctx, `
INSERT INTO pass_seasons (number, name, starts_at, ends_at, config)
VALUES ($1, $2, $3, $4, $5::jsonb)
RETURNING id::text, created_at`,
		number, name, season.StartsAt, season.EndsAt, raw).Scan(&season.ID, &season.CreatedAt)
	if err != nil {
		return nil, fmt.Errorf("activitypass: create season: %w", err)
	}
	return season, nil
}
