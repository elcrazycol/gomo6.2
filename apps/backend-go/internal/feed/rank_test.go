package feed

import (
	"testing"
	"time"
)

func TestScorePrefersFreshAndUpvoted(t *testing.T) {
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	profile := NewViewerProfile("v1")
	opts := RankOptions{Now: now, Limit: 20}

	fresh := Candidate{ItemType: "thread", ItemID: "a", AuthorID: "u1", CreatedAt: now.Add(-1 * time.Hour), UpvotesCount: 5}
	old := Candidate{ItemType: "thread", ItemID: "b", AuthorID: "u2", CreatedAt: now.Add(-5 * 24 * time.Hour), UpvotesCount: 5}
	hot := Candidate{ItemType: "thread", ItemID: "c", AuthorID: "u3", CreatedAt: now.Add(-12 * time.Hour), UpvotesCount: 200, CommentsCount: 30}
	plain := Candidate{ItemType: "thread", ItemID: "d", AuthorID: "u4", CreatedAt: now.Add(-12 * time.Hour)}

	sf, _ := Score(fresh, nil, profile, opts)
	so, _ := Score(old, nil, profile, opts)
	sh, _ := Score(hot, nil, profile, opts)
	sp, _ := Score(plain, nil, profile, opts)
	if sf <= so {
		t.Fatalf("fresh (%f) should outrank old (%f)", sf, so)
	}
	if sh <= sp {
		t.Fatalf("hot (%f) should outrank plain (%f)", sh, sp)
	}
}

func TestScoreDownvotesSuppressAndExclude(t *testing.T) {
	now := time.Now()
	profile := NewViewerProfile("v1")
	opts := RankOptions{Now: now, Limit: 20}

	bad := Candidate{ItemType: "thread", ItemID: "bad", AuthorID: "u1", CreatedAt: now, UpvotesCount: 10, DownvotesCount: 3}
	if _, excluded := Score(bad, nil, profile, opts); !excluded {
		t.Fatalf("3 downvotes against 10 upvotes should be hard-excluded")
	}
	mild := Candidate{ItemType: "thread", ItemID: "mild", AuthorID: "u2", CreatedAt: now, UpvotesCount: 10, DownvotesCount: 1}
	clean := Candidate{ItemType: "thread", ItemID: "clean", AuthorID: "u3", CreatedAt: now, UpvotesCount: 10}
	sm, _ := Score(mild, nil, profile, opts)
	sc, _ := Score(clean, nil, profile, opts)
	if sm >= sc {
		t.Fatalf("downvoted post (%f) should score below clean post (%f)", sm, sc)
	}
	if _, excluded := Score(bad, nil, profile, RankOptions{Now: now, Limit: 20, IgnoreDownvoteExclusion: true}); excluded {
		t.Fatalf("fallback mode should keep downvoted content available")
	}
}

func TestScoreAuthorAndTagAffinityAndSeenPenalty(t *testing.T) {
	now := time.Now()
	profile := NewViewerProfile("v1")
	profile.AuthorAffinity["followed"] = 3.0
	profile.TagAffinity["meme"] = 1.0
	profile.Seen[ItemKey("thread", "seen")] = now.Add(-2 * time.Hour)
	opts := RankOptions{Now: now, Limit: 20}

	base := Candidate{ItemType: "thread", ItemID: "base", AuthorID: "stranger", CreatedAt: now}
	followed := Candidate{ItemType: "thread", ItemID: "followed", AuthorID: "followed", CreatedAt: now}
	tagged := Candidate{ItemType: "thread", ItemID: "tagged", AuthorID: "stranger2", CreatedAt: now}
	seen := Candidate{ItemType: "thread", ItemID: "seen", AuthorID: "stranger3", CreatedAt: now}

	sb, _ := Score(base, nil, profile, opts)
	sf, _ := Score(followed, nil, profile, opts)
	st, _ := Score(tagged, []string{"meme"}, profile, opts)
	ss, _ := Score(seen, nil, profile, opts)
	if sf <= sb || st <= sb || ss >= sb {
		t.Fatalf("affinity/seen ordering wrong: base=%f followed=%f tagged=%f seen=%f", sb, sf, st, ss)
	}
}

func TestRankDiversityAndColdStartFallback(t *testing.T) {
	now := time.Now()
	cands := []Candidate{
		{ItemType: "thread", ItemID: "1", AuthorID: "a", CreatedAt: now},
		{ItemType: "thread", ItemID: "2", AuthorID: "a", CreatedAt: now},
		{ItemType: "thread", ItemID: "3", AuthorID: "a", CreatedAt: now},
		{ItemType: "thread", ItemID: "4", AuthorID: "a", CreatedAt: now},
		{ItemType: "thread", ItemID: "5", AuthorID: "b", CreatedAt: now},
	}
	out := Rank(cands, nil, NewViewerProfile("v1"), RankOptions{Now: now, Limit: 4, MaxPerAuthor: 2})
	if len(out) != 4 {
		t.Fatalf("expected page to be filled to 4, got %d", len(out))
	}
	// Preferred pass takes at most 2 from author a then 1 from b; fallback fills
	// the remaining one with author a (otherwise the feed would be short).
	counts := map[string]int{}
	for _, r := range out {
		counts[r.AuthorID]++
	}
	if counts["a"] != 3 || counts["b"] != 1 {
		t.Fatalf("unexpected author distribution: %v", counts)
	}
}

func TestRankCursor(t *testing.T) {
	now := time.Now()
	cands := []Candidate{
		{ItemType: "thread", ItemID: "1", AuthorID: "a", CreatedAt: now},
		{ItemType: "thread", ItemID: "2", AuthorID: "b", CreatedAt: now.Add(-time.Hour)},
		{ItemType: "thread", ItemID: "3", AuthorID: "c", CreatedAt: now.Add(-2 * time.Hour)},
	}
	page1 := Rank(cands, nil, NewViewerProfile("v1"), RankOptions{Now: now, Limit: 2})
	if len(page1) != 2 {
		t.Fatalf("page1 = %d", len(page1))
	}
	cursor := page1[1].Score
	page2 := Rank(cands, nil, NewViewerProfile("v1"), RankOptions{
		Now: now, Limit: 2, BeforeScore: &cursor, BeforeID: page1[1].ItemID,
	})
	if len(page2) != 1 || page2[0].ItemID == page1[0].ItemID || page2[0].ItemID == page1[1].ItemID {
		t.Fatalf("page2 wrong: %+v", page2)
	}
}
