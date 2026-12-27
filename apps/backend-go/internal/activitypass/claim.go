package activitypass

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/gomo6/backend/internal/gamification"
)

// Claim errors: the HTTP layer maps them onto statuses.
var (
	ErrLevelOutOfRange = errors.New("activitypass: level out of range")
	ErrLevelNotReached = errors.New("activitypass: level not reached")
	ErrNoReward        = errors.New("activitypass: level has no reward")
	ErrClaimClosed     = errors.New("activitypass: claim window is closed")
	ErrAlreadyClaimed  = errors.New("activitypass: level already claimed")
)

// GrantedReward is one reward a claim actually credited. ChestID is set for
// chest rewards so the client can offer to open it.
type GrantedReward struct {
	Reward
	ChestID string `json:"chest_id,omitempty"`
}

// Claim grants the rewards of one reached level. It is idempotent: the
// pass_claims insert (ON CONFLICT DO NOTHING) is the guard, so a double click
// or a retry after a crash can never grant twice. Level must be <= the
// user's current level; the claim window stays open for GraceDays after the
// season ends.
func (s *Service) Claim(ctx context.Context, userID, seasonID string, level int) ([]GrantedReward, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("activitypass: nil db")
	}
	if userID == "" || seasonID == "" {
		return nil, fmt.Errorf("activitypass: Claim: user and season are required")
	}
	season, err := s.SeasonByID(ctx, seasonID)
	if err != nil {
		return nil, err
	}
	if level < 1 || level > season.Config.LevelCount {
		return nil, ErrLevelOutOfRange
	}
	now := s.now().UTC()
	if now.Before(season.StartsAt) || !now.Before(season.ClaimWindowEnd()) {
		return nil, ErrClaimClosed
	}
	rewards := season.Config.RewardsForLevel(level)
	if len(rewards) == 0 {
		return nil, ErrNoReward
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("activitypass: claim begin: %w", err)
	}
	defer tx.Rollback()

	var reached int
	// Lock the progress row so concurrent claim requests for the same user
	// serialize; together with the pass_claims PK this makes a duplicate grant
	// impossible even under a burst of taps.
	err = tx.QueryRowContext(ctx,
		"SELECT level FROM pass_progress WHERE user_id = $1 AND season_id = $2::uuid FOR UPDATE",
		userID, season.ID).Scan(&reached)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && reached < level) {
		return nil, ErrLevelNotReached
	}
	if err != nil {
		return nil, fmt.Errorf("activitypass: claim progress read: %w", err)
	}

	blob, err := json.Marshal(rewards)
	if err != nil {
		return nil, fmt.Errorf("activitypass: marshal rewards: %w", err)
	}
	var inserted bool
	err = tx.QueryRowContext(ctx, `
INSERT INTO pass_claims (user_id, season_id, level, rewards)
VALUES ($1, $2::uuid, $3, $4::jsonb)
ON CONFLICT (user_id, season_id, level) DO NOTHING
RETURNING TRUE`, userID, season.ID, level, blob).Scan(&inserted)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrAlreadyClaimed
	}
	if err != nil {
		return nil, fmt.Errorf("activitypass: claim ledger: %w", err)
	}

	granted := make([]GrantedReward, 0, len(rewards))
	for _, r := range rewards {
		gr, err := grantReward(ctx, tx, season, userID, level, r)
		if err != nil {
			return nil, err
		}
		granted = append(granted, gr)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("activitypass: claim commit: %w", err)
	}
	return granted, nil
}

// grantReward credits one reward inside the claim transaction.
func grantReward(ctx context.Context, tx *sql.Tx, season *Season, userID string, level int, r Reward) (GrantedReward, error) {
	gr := GrantedReward{Reward: r}
	switch r.Kind {
	case RewardKindDrops:
		var balance int
		if err := tx.QueryRowContext(ctx,
			"UPDATE users SET drops = COALESCE(drops, 0) + $1 WHERE id = $2 RETURNING COALESCE(drops, 0)",
			r.Amount, userID).Scan(&balance); err != nil {
			return gr, fmt.Errorf("activitypass: grant drops: %w", err)
		}
		desc := fmt.Sprintf("Activity Pass S%d L%d: +%d drops", season.Number, level, r.Amount)
		if _, err := tx.ExecContext(ctx, `
INSERT INTO drops_transactions (user_id, type, amount, balance_after, reference_type, description)
VALUES ($1, 'pass_reward', $2, $3, 'activity_pass', $4)`,
			userID, r.Amount, balance, desc); err != nil {
			return gr, fmt.Errorf("activitypass: grant drops ledger: %w", err)
		}
	case RewardKindChest:
		mechanic := r.Mechanic
		if mechanic == "" {
			mechanic = defaultChestMechanic
		}
		if _, ok := gamification.Lookup(mechanic); !ok {
			return gr, fmt.Errorf("activitypass: unknown chest mechanic %q", mechanic)
		}
		if err := tx.QueryRowContext(ctx, `
INSERT INTO pass_chests (user_id, season_id, level, mechanic)
VALUES ($1, $2::uuid, $3, $4) RETURNING id::text`,
			userID, season.ID, level, mechanic).Scan(&gr.ChestID); err != nil {
			return gr, fmt.Errorf("activitypass: grant chest: %w", err)
		}
	default:
		return gr, fmt.Errorf("activitypass: unknown reward kind %q", r.Kind)
	}
	return gr, nil
}

// UnclaimedCount returns how many reward levels in the season are reached but
// not yet claimed by the user (powers the header/menu attention badge).
func (s *Service) UnclaimedCount(ctx context.Context, userID string, season *Season) (int, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("activitypass: nil db")
	}
	if season == nil {
		return 0, fmt.Errorf("activitypass: UnclaimedCount: nil season")
	}
	var xp int
	err := s.db.QueryRowContext(ctx,
		"SELECT COALESCE(xp, 0) FROM pass_progress WHERE user_id = $1 AND season_id = $2::uuid",
		userID, season.ID).Scan(&xp)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("activitypass: unclaimed progress: %w", err)
	}
	level := season.Config.LevelForXP(xp)
	if level <= 0 {
		return 0, nil
	}
	claimed := make(map[int]bool)
	rows, err := s.db.QueryContext(ctx,
		"SELECT level FROM pass_claims WHERE user_id = $1 AND season_id = $2::uuid",
		userID, season.ID)
	if err != nil {
		return 0, fmt.Errorf("activitypass: unclaimed claims: %w", err)
	}
	for rows.Next() {
		var lvl int
		if err := rows.Scan(&lvl); err != nil {
			rows.Close()
			return 0, fmt.Errorf("activitypass: unclaimed claims scan: %w", err)
		}
		claimed[lvl] = true
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, fmt.Errorf("activitypass: unclaimed claims rows: %w", err)
	}
	rows.Close()
	count := 0
	for _, lr := range season.Config.Rewards {
		if lr.Level <= level && !claimed[lr.Level] {
			count++
		}
	}
	return count, nil
}
