// Package aura documents the public Aura formula and hidden TrustScore
// constants. The authoritative implementation lives in the database triggers /
// functions of migration 186_aura_trust.sql — these constants are used for the
// stats breakdown and must stay in sync with `aura_base` and `aura_vote_aura`.
package aura

const (
	// Creation base.
	PostBase    = 5.0
	CommentBase = 1.0

	// Per-item clamped net-vote bounds (before the comment coefficient).
	PostVoteMin    = -10.0
	PostVoteMax    = 20.0
	CommentVoteMin = -5.0
	CommentVoteMax = 10.0

	// Comment contributions are weighted lower than posts.
	CommentCoeff = 0.6

	// Hidden TrustScore parameters (migration 186): vote weight = 0.15 + 0.85
	// * trust^2, multiplied by the vote-graph anti-farm factor.
	TrustMinVoteWeight = 0.15
	TrustWarmupDays    = 21.0
	WilsonZ            = 1.96
)
