package activitypass

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"
)

// Reward kinds granted by a pass level. Cosmetics are added later; the
// season config is JSONB so a new kind can be introduced without a migration.
const (
	RewardKindDrops = "drops"
	RewardKindChest = "chest"

	defaultChestMechanic = "rarity_chest"
)

// XP source types that do not come from user_activity_events.
const (
	SourceDailyVisit = "daily_visit"
	SourceDailyQuest = "daily_quest"
	SourceDailyFull  = "daily_full"
	SourceChestOpen  = "chest_opened"
)

// Rule is one XP rule: how many points an event of a source type grants and
// how many such events per UTC day count. DailyCap 0 means uncapped.
type Rule struct {
	Points   int `json:"points"`
	DailyCap int `json:"daily_cap,omitempty"`
}

// Reward is one reward of a level.
type Reward struct {
	Kind     string `json:"kind"`
	Amount   int    `json:"amount,omitempty"`
	Mechanic string `json:"mechanic,omitempty"`
}

// LevelReward lists the rewards of one level.
type LevelReward struct {
	Level   int      `json:"level"`
	Rewards []Reward `json:"rewards"`
}

// Config is the per-season configuration stored in pass_seasons.config.
// Missing JSON keys are filled from DefaultConfig, so `{}` is a valid config.
type Config struct {
	// XPToNext(level) = BaseXP + StepXP*(level-1). Linear on purpose: see
	// docs/wiki/ACTIVITY_PASS.md ("Формула: почему линейная").
	BaseXP     int `json:"base_xp"`
	StepXP     int `json:"step_xp"`
	LevelCount int `json:"level_count"`
	// GraceDays is how long after ends_at rewards can still be claimed.
	GraceDays int             `json:"grace_days"`
	Rules     map[string]Rule `json:"rules"`
	Rewards   []LevelReward   `json:"rewards"`
}

// DefaultConfig returns the season-1 defaults: 100 levels, 100+25*(n-1) XP,
// drops every level and a rarity chest every 10 levels.
func DefaultConfig() Config {
	cfg := Config{
		BaseXP:     100,
		StepXP:     25,
		LevelCount: 100,
		GraceDays:  7,
		Rules: map[string]Rule{
			SourceDailyVisit:  {Points: 20, DailyCap: 1},
			SourceDailyQuest:  {Points: 50, DailyCap: 5},
			SourceDailyFull:   {Points: 100, DailyCap: 1},
			"entry_created":   {Points: 25, DailyCap: 5},
			"comment_created": {Points: 10, DailyCap: 15},
			"like_given":      {Points: 2, DailyCap: 30},
			"like_received":   {Points: 3, DailyCap: 50},
			"follow_added":    {Points: 5, DailyCap: 10},
			"friend_added":    {Points: 25, DailyCap: 3},
			"poll_voted":      {Points: 10, DailyCap: 5},
			SourceChestOpen:   {Points: 10, DailyCap: 5},
			"sub_joined":      {Points: 15, DailyCap: 5},
			"sub_created":     {Points: 100, DailyCap: 1},
			"gift_sent":       {Points: 15, DailyCap: 5},
			"gift_received":   {Points: 10, DailyCap: 20},
			"emoji_created":   {Points: 30, DailyCap: 3},
			"profile_styled":  {Points: 10, DailyCap: 1},
			"avatar_updated":  {Points: 10, DailyCap: 1},
			"bio_updated":     {Points: 10, DailyCap: 1},
		},
	}
	cfg.Rewards = defaultRewards(cfg.LevelCount)
	return cfg
}

// defaultRewards builds the default reward ladder for levelCount levels:
// drops 20+2*level on every level and a chest every 10 levels.
func defaultRewards(levelCount int) []LevelReward {
	out := make([]LevelReward, 0, levelCount)
	for lvl := 1; lvl <= levelCount; lvl++ {
		rewards := []Reward{{Kind: RewardKindDrops, Amount: 20 + 2*lvl}}
		if lvl%10 == 0 {
			rewards = append(rewards, Reward{Kind: RewardKindChest, Mechanic: defaultChestMechanic})
		}
		out = append(out, LevelReward{Level: lvl, Rewards: rewards})
	}
	return out
}

// ParseConfig decodes a stored season config over the defaults. Unknown keys
// are ignored; a present "rules" object merges per key over the defaults, so
// a season can override one weight without restating the whole table.
func ParseConfig(raw []byte) (Config, error) {
	cfg := DefaultConfig()
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &cfg); err != nil {
			return Config{}, fmt.Errorf("activitypass: parse config: %w", err)
		}
	}
	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// Validate checks the config invariants. It also fills a nil Rules map.
func (c *Config) Validate() error {
	if c.BaseXP <= 0 {
		return errors.New("activitypass: base_xp must be > 0")
	}
	if c.StepXP < 0 {
		return errors.New("activitypass: step_xp must be >= 0")
	}
	if c.LevelCount < 1 {
		return errors.New("activitypass: level_count must be >= 1")
	}
	if c.GraceDays < 0 {
		return errors.New("activitypass: grace_days must be >= 0")
	}
	if c.Rules == nil {
		c.Rules = map[string]Rule{}
	}
	for src, r := range c.Rules {
		if r.Points <= 0 {
			return fmt.Errorf("activitypass: rule %q points must be > 0", src)
		}
		if r.DailyCap < 0 {
			return fmt.Errorf("activitypass: rule %q daily_cap must be >= 0", src)
		}
	}
	// Rewards: no duplicate levels, every level inside 1..LevelCount, every
	// reward valid. Ordering is normalized so lookups/UI can rely on it.
	seen := make(map[int]bool, len(c.Rewards))
	for i := range c.Rewards {
		lr := &c.Rewards[i]
		if lr.Level < 1 || lr.Level > c.LevelCount {
			return fmt.Errorf("activitypass: reward level %d out of range 1..%d", lr.Level, c.LevelCount)
		}
		if seen[lr.Level] {
			return fmt.Errorf("activitypass: duplicate rewards for level %d", lr.Level)
		}
		seen[lr.Level] = true
		for j := range lr.Rewards {
			r := &lr.Rewards[j]
			switch r.Kind {
			case RewardKindDrops:
				if r.Amount <= 0 {
					return fmt.Errorf("activitypass: level %d drops amount must be > 0", lr.Level)
				}
			case RewardKindChest:
				if r.Mechanic == "" {
					r.Mechanic = defaultChestMechanic
				}
			default:
				return fmt.Errorf("activitypass: level %d unknown reward kind %q", lr.Level, r.Kind)
			}
		}
	}
	sort.Slice(c.Rewards, func(i, j int) bool { return c.Rewards[i].Level < c.Rewards[j].Level })
	return nil
}

// RewardsForLevel returns the rewards configured for a level (nil if none).
func (c Config) RewardsForLevel(level int) []Reward {
	for i := range c.Rewards {
		if c.Rewards[i].Level == level {
			return c.Rewards[i].Rewards
		}
		if c.Rewards[i].Level > level {
			break
		}
	}
	return nil
}

// RuleFor returns the XP rule of a source type.
func (c Config) RuleFor(sourceType string) (Rule, bool) {
	r, ok := c.Rules[sourceType]
	return r, ok
}
