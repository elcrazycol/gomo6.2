package activitypass

import "testing"

func TestDefaultConfig_ValidAndComplete(t *testing.T) {
	cfg := DefaultConfig()
	if err := cfg.Validate(); err != nil {
		t.Fatalf("default config invalid: %v", err)
	}
	if cfg.BaseXP != 100 || cfg.StepXP != 25 || cfg.LevelCount != 100 || cfg.GraceDays != 7 {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
	if len(cfg.Rewards) != 100 {
		t.Fatalf("expected 100 reward levels, got %d", len(cfg.Rewards))
	}
	for lvl := 1; lvl <= 100; lvl++ {
		rs := cfg.RewardsForLevel(lvl)
		if len(rs) == 0 || rs[0].Kind != RewardKindDrops {
			t.Fatalf("level %d should have drops, got %+v", lvl, rs)
		}
		if lvl%10 == 0 {
			if len(rs) != 2 || rs[1].Kind != RewardKindChest {
				t.Fatalf("level %d should have a chest, got %+v", lvl, rs)
			}
		} else if len(rs) != 1 {
			t.Fatalf("level %d should only have drops, got %+v", lvl, rs)
		}
	}
	if _, ok := cfg.RuleFor(SourceDailyQuest); !ok {
		t.Fatal("missing default daily_quest rule")
	}
	if r, _ := cfg.RuleFor(SourceDailyVisit); r.Points != 20 || r.DailyCap != 1 {
		t.Fatalf("unexpected daily_visit rule: %+v", r)
	}
}

func TestParseConfig_EmptyGivesDefaults(t *testing.T) {
	for _, raw := range [][]byte{nil, []byte(""), []byte("{}")} {
		cfg, err := ParseConfig(raw)
		if err != nil {
			t.Fatalf("ParseConfig(%q): %v", raw, err)
		}
		if cfg.BaseXP != 100 || cfg.StepXP != 25 || cfg.LevelCount != 100 {
			t.Fatalf("ParseConfig(%q) did not apply defaults: %+v", raw, cfg)
		}
	}
}

func TestParseConfig_MergesRulesPerKey(t *testing.T) {
	cfg, err := ParseConfig([]byte(`{"base_xp":200,"rules":{"daily_visit":{"points":50,"daily_cap":2}}}`))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if cfg.BaseXP != 200 {
		t.Fatalf("override lost: %+v", cfg)
	}
	if cfg.StepXP != 25 || cfg.LevelCount != 100 {
		t.Fatalf("defaults lost: %+v", cfg)
	}
	r, ok := cfg.RuleFor(SourceDailyVisit)
	if !ok || r.Points != 50 || r.DailyCap != 2 {
		t.Fatalf("rule override lost: %+v", r)
	}
	// Untouched keys of the map survive the merge.
	if _, ok := cfg.RuleFor("like_given"); !ok {
		t.Fatal("rules merge dropped like_given")
	}
	// A custom rule overrides nothing else.
	cfg2, err := ParseConfig([]byte(`{"rules":{"messenger_message":{"points":3,"daily_cap":50}}}`))
	if err != nil {
		t.Fatal(err)
	}
	if r, ok := cfg2.RuleFor("messenger_message"); !ok || r.Points != 3 {
		t.Fatalf("custom rule missing: %+v", r)
	}
}

func TestParseConfig_RejectsInvalid(t *testing.T) {
	cases := []string{
		`{"base_xp":0}`,
		`{"step_xp":-1}`,
		`{"level_count":0}`,
		`{"grace_days":-1}`,
		`{"rules":{"x":{"points":0}}}`,
		`{"rules":{"x":{"points":5,"daily_cap":-1}}}`,
		`{"rewards":[{"level":101,"rewards":[{"kind":"drops","amount":5}]}]}`,
		`{"rewards":[{"level":1,"rewards":[{"kind":"drops","amount":0}]}]}`,
		`{"rewards":[{"level":1,"rewards":[{"kind":"drops","amount":5},{"kind":"nope"}]}]}`,
		`{"rewards":[{"level":1,"rewards":[{"kind":"drops","amount":5}]},{"level":1,"rewards":[{"kind":"drops","amount":5}]}]}`,
	}
	for _, raw := range cases {
		if _, err := ParseConfig([]byte(raw)); err == nil {
			t.Fatalf("expected error for %s", raw)
		}
	}
}

func TestValidate_NormalizesChestMechanicAndSorts(t *testing.T) {
	cfg := Config{
		BaseXP: 10, StepXP: 5, LevelCount: 3, GraceDays: 0,
		Rewards: []LevelReward{
			{Level: 2, Rewards: []Reward{{Kind: RewardKindChest}}},
			{Level: 1, Rewards: []Reward{{Kind: RewardKindDrops, Amount: 5}}},
		},
	}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	if cfg.Rewards[0].Level != 1 || cfg.Rewards[1].Level != 2 {
		t.Fatalf("rewards not sorted: %+v", cfg.Rewards)
	}
	if got := cfg.Rewards[1].Rewards[0].Mechanic; got != defaultChestMechanic {
		t.Fatalf("empty mechanic not defaulted: %q", got)
	}
	if cfg.Rules == nil {
		t.Fatal("nil rules map not filled")
	}
}
