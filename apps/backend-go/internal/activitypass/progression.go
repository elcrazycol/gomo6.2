package activitypass

// Progression math for the linear XP curve.
//
// Level 0 is the start (no reward yet). Reaching level L requires cumulative
// XP T(L) = sum_{n=1..L} (base + step*(n-1)). Levels are capped at
// Config.LevelCount: XP beyond the last level keeps accumulating (so the
// leaderboard ranks overachievers) but the level does not grow.

// XPToNext returns the XP needed to move from level-1 to level (the cost of
// the level itself). Level must be >= 1; non-positive returns 0.
func (c Config) XPToNext(level int) int {
	if level < 1 {
		return 0
	}
	return c.BaseXP + c.StepXP*(level-1)
}

// CumulativeXP returns the total XP required to reach the given level.
// Level <= 0 returns 0.
func (c Config) CumulativeXP(level int) int {
	if level <= 0 {
		return 0
	}
	// T(L) = base*L + step*L*(L-1)/2
	return c.BaseXP*level + c.StepXP*level*(level-1)/2
}

// LevelForXP returns the highest reached level in [0, LevelCount] whose
// cumulative threshold is <= xp.
func (c Config) LevelForXP(xp int) int {
	if xp <= 0 || c.BaseXP <= 0 || c.LevelCount < 1 {
		return 0
	}
	// Binary search over 1..LevelCount.
	lo, hi := 1, c.LevelCount
	best := 0
	for lo <= hi {
		mid := lo + (hi-lo)/2
		if c.CumulativeXP(mid) <= xp {
			best = mid
			lo = mid + 1
		} else {
			hi = mid - 1
		}
	}
	return best
}

// Progress is the derived level state for a user's XP total.
type Progress struct {
	XP         int  `json:"xp"`
	Level      int  `json:"level"`
	LevelXP    int  `json:"level_xp"`    // XP accumulated inside the current level
	LevelSpan  int  `json:"level_span"`  // XP the current level costs (0 at max level)
	LevelCount int  `json:"level_count"` // levels in the season
	ToNext     int  `json:"to_next"`     // XP still needed for the next level (0 at max)
	Maxed      bool `json:"maxed"`
}

// Progress derives the full level state from an XP total.
func (c Config) Progress(xp int) Progress {
	if xp < 0 {
		xp = 0
	}
	level := c.LevelForXP(xp)
	p := Progress{
		XP:         xp,
		Level:      level,
		LevelCount: c.LevelCount,
	}
	base := c.CumulativeXP(level)
	if level >= c.LevelCount {
		p.LevelXP = xp - base
		p.Maxed = true
		if p.LevelXP < 0 {
			p.LevelXP = 0
		}
		return p
	}
	p.LevelSpan = c.XPToNext(level + 1)
	p.LevelXP = xp - base
	if p.LevelXP < 0 {
		p.LevelXP = 0
	}
	p.ToNext = p.LevelSpan - p.LevelXP
	if p.ToNext < 0 {
		p.ToNext = 0
	}
	return p
}
