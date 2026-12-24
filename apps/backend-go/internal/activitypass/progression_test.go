package activitypass

import "testing"

func TestXPToNext_Linear(t *testing.T) {
	cfg := Config{BaseXP: 100, StepXP: 25, LevelCount: 100}
	cases := map[int]int{0: 0, -1: 0, 1: 100, 2: 125, 10: 325, 50: 1325, 100: 2575}
	for lvl, want := range cases {
		if got := cfg.XPToNext(lvl); got != want {
			t.Errorf("XPToNext(%d) = %d, want %d", lvl, got, want)
		}
	}
}

func TestCumulativeXP(t *testing.T) {
	cfg := Config{BaseXP: 100, StepXP: 25, LevelCount: 100}
	cases := map[int]int{0: 0, -3: 0, 1: 100, 2: 225, 10: 2125, 50: 35625, 100: 133750}
	for lvl, want := range cases {
		if got := cfg.CumulativeXP(lvl); got != want {
			t.Errorf("CumulativeXP(%d) = %d, want %d", lvl, got, want)
		}
	}
	// Cumulative must equal the sum of per-level costs.
	sum := 0
	for lvl := 1; lvl <= 100; lvl++ {
		sum += cfg.XPToNext(lvl)
	}
	if sum != cfg.CumulativeXP(100) {
		t.Fatalf("sum of XPToNext = %d, CumulativeXP(100) = %d", sum, cfg.CumulativeXP(100))
	}
}

func TestLevelForXP_Boundaries(t *testing.T) {
	cfg := Config{BaseXP: 100, StepXP: 25, LevelCount: 100}
	cases := []struct {
		xp   int
		want int
	}{
		{-5, 0}, {0, 0}, {99, 0}, {100, 1}, {224, 1}, {225, 2},
		{2124, 9}, {2125, 10}, {35624, 49}, {35625, 50},
		{133749, 99}, {133750, 100}, {999999, 100}, // capped at LevelCount
	}
	for _, c := range cases {
		if got := cfg.LevelForXP(c.xp); got != c.want {
			t.Errorf("LevelForXP(%d) = %d, want %d", c.xp, got, c.want)
		}
	}
}

func TestProgress_MidLevel(t *testing.T) {
	cfg := Config{BaseXP: 100, StepXP: 25, LevelCount: 100}
	p := cfg.Progress(250) // level 2 threshold=225, next costs 150
	if p.Level != 2 || p.LevelXP != 25 || p.LevelSpan != 150 || p.ToNext != 125 || p.Maxed || p.LevelCount != 100 {
		t.Fatalf("unexpected progress: %+v", p)
	}
	// At 0 XP: level 0, next level costs BaseXP.
	p = cfg.Progress(0)
	if p.Level != 0 || p.LevelXP != 0 || p.LevelSpan != 100 || p.ToNext != 100 {
		t.Fatalf("unexpected zero progress: %+v", p)
	}
}

func TestProgress_Maxed(t *testing.T) {
	cfg := Config{BaseXP: 100, StepXP: 25, LevelCount: 3}
	total := cfg.CumulativeXP(3)
	p := cfg.Progress(total + 50)
	if !p.Maxed || p.Level != 3 || p.ToNext != 0 || p.LevelSpan != 0 || p.LevelXP != 50 {
		t.Fatalf("unexpected maxed progress: %+v", p)
	}
	if p.XP != total+50 {
		t.Fatalf("xp beyond max should stay in total, got %d", p.XP)
	}
}

func TestProgress_ZeroStepFlatCurve(t *testing.T) {
	cfg := Config{BaseXP: 50, StepXP: 0, LevelCount: 5}
	if cfg.LevelForXP(149) != 2 || cfg.LevelForXP(150) != 3 {
		t.Fatalf("flat curve miscomputed")
	}
}
