package feed

import (
	"math"
	"sort"
	"time"
)

// RankOptions controls one page selection.
type RankOptions struct {
	Now                     time.Time
	Limit                   int
	BeforeScore             *float64
	BeforeID                string
	MaxPerAuthor            int
	IgnoreDownvoteExclusion bool
}

const (
	defaultMaxPerAuthor = 3
	// Freshness half-life-ish scale in hours: fresh = 1 / (1 + ageH/scale)^exp.
	freshnessScaleHours = 18.0
	freshnessExponent   = 1.35
)

// Ranked is a scored candidate ready for hydration.
type Ranked struct {
	Candidate
	Score float64
}

// clamp is a tiny local helper (avoids a dependency just for math.Min/Max).
func clamp(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// Score computes the ranking score for one candidate. excluded=true means the
// item should not be recommended at all (hidden feedback, blocked author, or
// enough downvotes that recommending it would be wrong).
//
// Formula:
//
//	fresh      = 1 / (1 + ageHours/18)^1.35          — smooth, never hard-zero
//	engagement = 1 + 0.9*ln(1 + upvotes + 0.35*reactions
//	                          + 1.4*comments + 2*reposts + 0.06*views)
//	downvotes  = 1 / (1 + 0.9*downvotes)
//	affinity   = (1 + authorAffinity) * (1 + tagAffinity) * seenPenalty
//	score      = fresh * engagement * downPenalty * affinity
//
// authorAffinity comes from follows/friends/profile visits/votes/comments/
// views/not-interested and is clamped to [-0.8, 4]; tagAffinity is the summed
// normalised weight of the post's trusted tags (clamped to [0, 2]).
func Score(c Candidate, tags []string, profile *ViewerProfile, opts RankOptions) (float64, bool) {
	key := ItemKey(c.ItemType, c.ItemID)
	authorID := c.AuthorID
	if authorID == "" {
		authorID = c.WallUserID
	}
	if profile != nil {
		if profile.Hidden[key] || (authorID != "" && profile.Blocked[authorID]) || (c.WallUserID != "" && profile.Blocked[c.WallUserID]) {
			return 0, true
		}
	}

	u := float64(c.UpvotesCount)
	d := float64(c.DownvotesCount)

	// Several downvotes: stop recommending. Hard-exclude when downvotes
	// outweigh upvotes (2+), or when 3+ downvotes are at least a quarter of
	// the upvotes.
	if !opts.IgnoreDownvoteExclusion {
		if d >= 2 && d > u {
			return 0, true
		}
		if d >= 3 && d*4 >= u {
			return 0, true
		}
	}

	now := opts.Now
	if now.IsZero() {
		now = time.Now()
	}
	ageHours := now.Sub(c.CreatedAt).Hours()
	if ageHours < 0 {
		ageHours = 0
	}
	fresh := 1 / math.Pow(1+ageHours/freshnessScaleHours, freshnessExponent)

	positive := u +
		0.35*float64(c.ReactionsCount) +
		1.4*float64(c.CommentsCount) +
		2.0*float64(c.RepostsCount) +
		0.06*float64(c.ViewsCount)
	engagement := 1 + 0.9*math.Log1p(math.Max(positive, 0))
	downPenalty := 1 / (1 + 0.9*d)

	authorAff := 0.0
	tagAff := 0.0
	seenPenalty := 1.0
	if profile != nil {
		if authorID != "" {
			authorAff = profile.AuthorAffinity[authorID]
		}
		authorAff = clamp(authorAff, -0.8, 4.0)
		for _, slug := range tags {
			tagAff += profile.TagAffinity[slug]
		}
		tagAff = clamp(tagAff, 0, 2.0)
		if seenAt, ok := profile.Seen[key]; ok {
			seenFor := now.Sub(seenAt)
			switch {
			case seenFor < 24*time.Hour:
				seenPenalty = 0.05
			case seenFor < 72*time.Hour:
				seenPenalty = 0.25
			case seenFor < 7*24*time.Hour:
				seenPenalty = 0.6
			}
		}
	}

	mult := (1 + authorAff) * (1 + tagAff) * seenPenalty
	if mult < 0.05 {
		mult = 0.05
	}
	return fresh * engagement * downPenalty * mult, false
}

// Rank scores, filters, sorts and selects one page. Diversity: at most
// MaxPerAuthor items per author in the preferred pass; if there are not enough
// candidates to fill the page (small network/cold start) the remaining items
// are appended without the cap so the feed is never empty when content exists.
func Rank(cands []Candidate, tagsByThread map[string][]string, profile *ViewerProfile, opts RankOptions) []Ranked {
	if opts.Now.IsZero() {
		opts.Now = time.Now()
	}
	if opts.Limit <= 0 {
		opts.Limit = 20
	}
	if opts.MaxPerAuthor <= 0 {
		opts.MaxPerAuthor = defaultMaxPerAuthor
	}

	ranked := make([]Ranked, 0, len(cands))
	for _, c := range cands {
		var tags []string
		if c.ItemType == "thread" {
			tags = tagsByThread[c.ItemID]
		}
		score, excluded := Score(c, tags, profile, opts)
		if excluded {
			continue
		}
		// Keyset cursor: strictly lower score, or same score with lower id.
		if opts.BeforeScore != nil {
			before := *opts.BeforeScore
			if score > before {
				continue
			}
			if math.Abs(score-before) < 1e-12 {
				if opts.BeforeID != "" && c.ItemID >= opts.BeforeID {
					continue
				}
			} else if score == before && opts.BeforeID != "" && c.ItemID >= opts.BeforeID {
				continue
			}
		}
		ranked = append(ranked, Ranked{Candidate: c, Score: score})
	}

	sort.SliceStable(ranked, func(i, j int) bool {
		if ranked[i].Score == ranked[j].Score {
			return ranked[i].ItemID > ranked[j].ItemID
		}
		return ranked[i].Score > ranked[j].Score
	})

	authorOf := func(c Candidate) string {
		if c.AuthorID != "" {
			return c.AuthorID
		}
		if c.WallUserID != "" {
			return c.WallUserID
		}
		return c.ItemID // no author → never capped together
	}

	selected := make([]Ranked, 0, opts.Limit)
	usedIdx := make([]bool, len(ranked))
	perAuthor := make(map[string]int, opts.MaxPerAuthor*8)
	for i, r := range ranked {
		if len(selected) >= opts.Limit {
			break
		}
		a := authorOf(r.Candidate)
		if perAuthor[a] >= opts.MaxPerAuthor {
			continue
		}
		perAuthor[a]++
		usedIdx[i] = true
		selected = append(selected, r)
	}
	// Small-network fallback: fill remaining slots ignoring the per-author cap.
	if len(selected) < opts.Limit {
		for i, r := range ranked {
			if len(selected) >= opts.Limit {
				break
			}
			if usedIdx[i] {
				continue
			}
			usedIdx[i] = true
			selected = append(selected, r)
		}
	}
	sort.SliceStable(selected, func(i, j int) bool {
		if selected[i].Score == selected[j].Score {
			return selected[i].ItemID > selected[j].ItemID
		}
		return selected[i].Score > selected[j].Score
	})
	return selected
}
