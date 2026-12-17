package feed

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gomo6/backend/internal/privacy"
	"github.com/lib/pq"
)

const (
	candidateFreshLimit    = 250
	candidatePersonalLimit = 200
	candidateTagLimit      = 250
	candidateTrendingLimit = 100
)

// Service owns the feed pipeline: signals → bounded candidates → Go ranking →
// hydration. All queries are index-friendly and bounded; no query scans the
// whole corpus.
type Service struct {
	db *sql.DB
}

func NewService(db *sql.DB) *Service { return &Service{db: db} }

// GetPage returns one ranked, hydrated page for viewerID (empty = guest).
func (s *Service) GetPage(
	ctx context.Context,
	viewerID string,
	limit int,
	since *time.Time,
	beforeScore *float64,
	beforeID string,
) ([]Item, error) {
	if limit <= 0 {
		limit = 20
	}
	now := time.Now().UTC()

	profile, err := s.loadViewerProfile(ctx, viewerID, now)
	if err != nil {
		return nil, fmt.Errorf("load viewer profile: %w", err)
	}

	cands, err := s.loadCandidates(ctx, viewerID, profile)
	if err != nil {
		return nil, fmt.Errorf("load candidates: %w", err)
	}
	if since != nil {
		filtered := cands[:0]
		for _, c := range cands {
			if c.CreatedAt.After(*since) {
				filtered = append(filtered, c)
			}
		}
		cands = filtered
	}

	// Visibility / block filtering BEFORE ranking so hidden rows never consume
	// page slots.
	visMap, filtered, err := s.applyVisibility(ctx, viewerID, profile, cands)
	if err != nil {
		return nil, fmt.Errorf("apply visibility: %w", err)
	}
	cands = filtered

	tagsByThread, err := s.loadCandidateTags(ctx, viewerID, cands)
	if err != nil {
		return nil, fmt.Errorf("load candidate tags: %w", err)
	}

	opts := RankOptions{
		Now:          now,
		Limit:        limit,
		BeforeScore:  beforeScore,
		BeforeID:     beforeID,
		MaxPerAuthor: defaultMaxPerAuthor,
	}
	winners := Rank(cands, tagsByThread, profile, opts)
	// Cold-start / tiny-corpus guarantee: if the hard downvote filter emptied
	// the page, retry with it off (hidden/blocked still stay excluded).
	if len(winners) == 0 && beforeScore == nil && len(cands) > 0 {
		opts.IgnoreDownvoteExclusion = true
		winners = Rank(cands, tagsByThread, profile, opts)
	}
	if len(winners) == 0 {
		return []Item{}, nil
	}

	items, err := s.hydrate(ctx, viewerID, winners, visMap)
	if err != nil {
		return nil, fmt.Errorf("hydrate: %w", err)
	}
	return items, nil
}

// ─── Viewer signals ─────────────────────────────────────────────────────────

func decay(weight float64, at, now time.Time, halfLifeHours float64) float64 {
	if at.IsZero() {
		return 0
	}
	ageHours := now.Sub(at).Hours()
	if ageHours < 0 {
		ageHours = 0
	}
	return weight * math.Pow(0.5, ageHours/halfLifeHours)
}

func (s *Service) loadViewerProfile(ctx context.Context, viewerID string, now time.Time) (*ViewerProfile, error) {
	p := NewViewerProfile(viewerID)
	if viewerID == "" {
		return p, nil
	}

	addAuthor := func(id string, weight float64, at time.Time, halfLifeHours float64) {
		if id == "" || id == viewerID {
			return
		}
		p.AuthorAffinity[id] += decay(weight, at, now, halfLifeHours)
	}

	// Follows (one-directional subscriptions — previously ignored by the feed).
	if rows, err := s.db.QueryContext(ctx, `
		SELECT target_id::text, created_at FROM subscriptions
		WHERE subscriber_id = $1 ORDER BY created_at DESC LIMIT 500`, viewerID); err == nil {
		for rows.Next() {
			var id string
			var at time.Time
			if rows.Scan(&id, &at) == nil {
				addAuthor(id, 3.0, at, 60*24)
			}
		}
		rows.Close()
	}

	// Mutual friendships.
	if rows, err := s.db.QueryContext(ctx, `
		SELECT CASE WHEN user1_id::text = $1 THEN user2_id::text ELSE user1_id::text END, created_at
		FROM friendships
		WHERE user1_id::text = $1 OR user2_id::text = $1
		LIMIT 500`, viewerID); err == nil {
		for rows.Next() {
			var id string
			var at time.Time
			if rows.Scan(&id, &at) == nil {
				addAuthor(id, 4.0, at, 90*24)
			}
		}
		rows.Close()
	}

	// Thread votes (upvotes positive, downvotes negative) + engaged threads.
	threadInterest := make(map[string]float64)
	if rows, err := s.db.QueryContext(ctx, `
		SELECT t.user_id::text, tv.value, tv.updated_at, tv.thread_id::text
		FROM thread_votes tv JOIN threads t ON t.id = tv.thread_id
		WHERE tv.user_id = $1 ORDER BY tv.updated_at DESC LIMIT 300`, viewerID); err == nil {
		for rows.Next() {
			var authorID, threadID string
			var value int
			var at time.Time
			if rows.Scan(&authorID, &value, &at, &threadID) != nil {
				continue
			}
			if value == 1 {
				w := decay(1.5, at, now, 30*24)
				addAuthor(authorID, 1.5, at, 30*24)
				threadInterest[threadID] += w
			} else if value == -1 {
				addAuthor(authorID, -3.0, at, 14*24)
			}
		}
		rows.Close()
	}

	// Wall-post votes.
	if rows, err := s.db.QueryContext(ctx, `
		SELECT p.author_id::text, pv.value, pv.updated_at
		FROM profile_wall_post_votes pv JOIN profile_wall_posts p ON p.id = pv.post_id
		WHERE pv.user_id = $1 ORDER BY pv.updated_at DESC LIMIT 300`, viewerID); err == nil {
		for rows.Next() {
			var authorID string
			var value int
			var at time.Time
			if rows.Scan(&authorID, &value, &at) != nil {
				continue
			}
			if value == 1 {
				addAuthor(authorID, 1.5, at, 30*24)
			} else if value == -1 {
				addAuthor(authorID, -3.0, at, 14*24)
			}
		}
		rows.Close()
	}

	// Comments on threads.
	if rows, err := s.db.QueryContext(ctx, `
		SELECT t.user_id::text, p.thread_id::text, p.created_at
		FROM posts p JOIN threads t ON t.id = p.thread_id
		WHERE p.user_id = $1 ORDER BY p.created_at DESC LIMIT 200`, viewerID); err == nil {
		for rows.Next() {
			var authorID, threadID string
			var at time.Time
			if rows.Scan(&authorID, &threadID, &at) != nil {
				continue
			}
			addAuthor(authorID, 2.5, at, 30*24)
			threadInterest[threadID] += decay(1.2, at, now, 30*24)
		}
		rows.Close()
	}

	// Comments on wall posts.
	if rows, err := s.db.QueryContext(ctx, `
		SELECT p.author_id::text, c.created_at
		FROM profile_wall_post_comments c JOIN profile_wall_posts p ON p.id = c.post_id
		WHERE c.user_id = $1 ORDER BY c.created_at DESC LIMIT 200`, viewerID); err == nil {
		for rows.Next() {
			var authorID string
			var at time.Time
			if rows.Scan(&authorID, &at) == nil {
				addAuthor(authorID, 2.5, at, 30*24)
			}
		}
		rows.Close()
	}

	// Profile visits — opening someone's profile is a strong interest signal.
	if rows, err := s.db.QueryContext(ctx, `
		SELECT profile_id::text, viewed_at FROM profile_views
		WHERE viewer_id = $1 ORDER BY viewed_at DESC LIMIT 200`, viewerID); err == nil {
		for rows.Next() {
			var id string
			var at time.Time
			if rows.Scan(&id, &at) == nil {
				addAuthor(id, 2.0, at, 14*24)
			}
		}
		rows.Close()
	}

	// Content opened (history): weak author/tag interest + seen suppression.
	markSeen := func(key string, at time.Time) {
		if at.IsZero() {
			return
		}
		if prev, ok := p.Seen[key]; !ok || at.After(prev) {
			p.Seen[key] = at
		}
	}
	if rows, err := s.db.QueryContext(ctx, `
		SELECT h.item_type, COALESCE(t.user_id::text, p.author_id::text, ''), h.item_id::text, h.viewed_at
		FROM content_view_history h
		LEFT JOIN threads t ON h.item_type = 'thread' AND t.id = h.item_id
		LEFT JOIN profile_wall_posts p ON h.item_type = 'wall_post' AND p.id = h.item_id
		WHERE h.user_id = $1 ORDER BY h.viewed_at DESC LIMIT 500`, viewerID); err == nil {
		for rows.Next() {
			var itemType, authorID, itemID string
			var at time.Time
			if rows.Scan(&itemType, &authorID, &itemID, &at) != nil {
				continue
			}
			addAuthor(authorID, 0.5, at, 7*24)
			markSeen(ItemKey(itemType, itemID), at)
			if itemType == "thread" {
				threadInterest[itemID] += decay(0.4, at, now, 7*24)
			}
		}
		rows.Close()
	}

	// Thread views (viewport impressions / opens) also mark seen and weakly
	// contribute to the author affinity.
	if rows, err := s.db.QueryContext(ctx, `
		SELECT t.user_id::text, tv.thread_id::text, tv.created_at
		FROM thread_views tv JOIN threads t ON t.id = tv.thread_id
		WHERE tv.viewer_id = $1 ORDER BY tv.created_at DESC LIMIT 300`, viewerID); err == nil {
		for rows.Next() {
			var authorID, threadID string
			var at time.Time
			if rows.Scan(&authorID, &threadID, &at) != nil {
				continue
			}
			addAuthor(authorID, 0.4, at, 7*24)
			markSeen(ItemKey("thread", threadID), at)
			threadInterest[threadID] += decay(0.3, at, now, 7*24)
		}
		rows.Close()
	}
	if rows, err := s.db.QueryContext(ctx, `
		SELECT p.author_id::text, pv.post_id::text, pv.created_at
		FROM profile_wall_post_views pv JOIN profile_wall_posts p ON p.id = pv.post_id
		WHERE pv.viewer_id = $1 ORDER BY pv.created_at DESC LIMIT 300`, viewerID); err == nil {
		for rows.Next() {
			var authorID, postID string
			var at time.Time
			if rows.Scan(&authorID, &postID, &at) != nil {
				continue
			}
			addAuthor(authorID, 0.4, at, 7*24)
			markSeen(ItemKey("wall_post", postID), at)
		}
		rows.Close()
	}

	// Favorites.
	if rows, err := s.db.QueryContext(ctx, `
		SELECT cf.item_type, cf.item_id::text, cf.created_at,
		       COALESCE(t.user_id::text, p.author_id::text, '')
		FROM content_favorites cf
		LEFT JOIN threads t ON cf.item_type = 'thread' AND t.id = cf.item_id
		LEFT JOIN profile_wall_posts p ON cf.item_type = 'wall_post' AND p.id = cf.item_id
		WHERE cf.user_id = $1 ORDER BY cf.created_at DESC LIMIT 200`, viewerID); err == nil {
		for rows.Next() {
			var itemType, itemID, authorID string
			var at time.Time
			if rows.Scan(&itemType, &itemID, &at, &authorID) != nil {
				continue
			}
			addAuthor(authorID, 2.0, at, 30*24)
			if itemType == "thread" {
				threadInterest[itemID] += decay(2.0, at, now, 30*24)
			}
		}
		rows.Close()
	}

	// "Не интересно" feedback: hide item + suppress author.
	if rows, err := s.db.QueryContext(ctx, `
		SELECT item_type, item_id::text, COALESCE(author_id::text, ''), created_at
		FROM feed_feedback WHERE user_id = $1 ORDER BY created_at DESC LIMIT 500`, viewerID); err == nil {
		for rows.Next() {
			var itemType, itemID, authorID string
			var at time.Time
			if rows.Scan(&itemType, &itemID, &authorID, &at) != nil {
				continue
			}
			p.Hidden[ItemKey(itemType, itemID)] = true
			if authorID != "" {
				p.HiddenAuthors[authorID] = true
				addAuthor(authorID, -4.0, at, 30*24)
			}
		}
		rows.Close()
	}

	// Blocks in either direction hide content from the feed.
	if rows, err := s.db.QueryContext(ctx, `
		SELECT blocker_id::text, blocked_id::text FROM user_blocks
		WHERE blocker_id::text = $1 OR blocked_id::text = $1`, viewerID); err == nil {
		for rows.Next() {
			var blocker, blocked string
			if rows.Scan(&blocker, &blocked) != nil {
				continue
			}
			if blocker == viewerID {
				p.Blocked[blocked] = true
			} else {
				p.Blocked[blocker] = true
			}
		}
		rows.Close()
	}

	// GomoSub memberships.
	if rows, err := s.db.QueryContext(ctx, `
		SELECT board_id::text FROM gomosub_memberships WHERE user_id = $1 LIMIT 500`, viewerID); err == nil {
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil {
				p.MemberBoards[id] = true
			}
		}
		rows.Close()
	}

	// Tag affinity from engaged threads (relation table, trusted tags only).
	if len(threadInterest) > 0 {
		ids := make([]string, 0, len(threadInterest))
		for id := range threadInterest {
			ids = append(ids, id)
		}
		raw := make(map[string]float64)
		if rows, err := s.db.QueryContext(ctx, `
			SELECT tt.thread_id::text, tg.slug
			FROM thread_tags tt JOIN tags tg ON tg.id = tt.tag_id
			WHERE tg.status = 'trusted' AND tt.thread_id::text = ANY($1::text[])`, pq.Array(ids)); err == nil {
			for rows.Next() {
				var threadID, slug string
				if rows.Scan(&threadID, &slug) == nil {
					raw[slug] += threadInterest[threadID]
				}
			}
			rows.Close()
		}
		maxWeight := 0.0
		for _, w := range raw {
			if w > maxWeight {
				maxWeight = w
			}
		}
		if maxWeight > 0 {
			for slug, w := range raw {
				p.TagAffinity[slug] = w / maxWeight
			}
		}
	}

	return p, nil
}

// ─── Candidate loading ──────────────────────────────────────────────────────

const threadVisibilitySQL = `(t.board_id IS NULL
    OR COALESCE(b.visibility, 'public') <> 'private'
    OR b.owner_id::text = $1
    OR EXISTS (SELECT 1 FROM gomosub_memberships gm WHERE gm.board_id = t.board_id AND gm.user_id::text = $1))`

const wallVisibilitySQL = `(p.user_id::text = $1
    OR (COALESCE(ps.private_profile, false) = false AND COALESCE(ps.private_hide_wall, false) = false)
    OR EXISTS (SELECT 1 FROM friendships f
               WHERE (f.user1_id::text = p.user_id::text AND f.user2_id::text = $1)
                  OR (f.user1_id::text = $1 AND f.user2_id::text = p.user_id::text)))`

const candidateColsThread = `t.id::text, COALESCE(t.user_id::text, ''), ''::text, COALESCE(t.board_id::text, ''),
    t.created_at, t.views_count, t.likes_count, t.upvotes_count, t.downvotes_count, t.post_count, 0`
const candidateColsWall = `p.id::text, COALESCE(p.author_id::text, ''), COALESCE(p.user_id::text, ''), ''::text,
    p.created_at, p.views_count, p.likes_count, p.upvotes_count, p.downvotes_count, p.comments_count, p.reposts_count`

func scanCandidateRows(rows *sql.Rows) ([]Candidate, error) {
	defer rows.Close()
	out := make([]Candidate, 0)
	for rows.Next() {
		var c Candidate
		if err := rows.Scan(
			&c.ItemID, &c.AuthorID, &c.WallUserID, &c.BoardID, &c.CreatedAt,
			&c.ViewsCount, &c.ReactionsCount, &c.UpvotesCount, &c.DownvotesCount,
			&c.CommentsCount, &c.RepostsCount,
		); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Service) loadCandidates(ctx context.Context, viewerID string, profile *ViewerProfile) ([]Candidate, error) {
	byKey := make(map[string]Candidate, 1024)
	add := func(itemType string, list []Candidate) {
		for _, c := range list {
			c.ItemType = itemType
			byKey[ItemKey(c.ItemType, c.ItemID)] = c
		}
	}
	queryThreads := func(query string, args ...interface{}) ([]Candidate, error) {
		rows, err := s.db.QueryContext(ctx, query, args...)
		if err != nil {
			return nil, err
		}
		return scanCandidateRows(rows)
	}

	// 1. Freshest global threads (no age cutoff → old content still fills a
	// small/young network).
	if list, err := queryThreads(`
		SELECT `+candidateColsThread+`
		FROM threads t LEFT JOIN boards b ON b.id = t.board_id
		WHERE t.channel_id IS NULL AND NOT COALESCE(b.is_rules_board, false) AND `+threadVisibilitySQL+`
		ORDER BY t.created_at DESC, t.id DESC LIMIT $2`, viewerID, candidateFreshLimit); err != nil {
		return nil, err
	} else {
		add("thread", list)
	}

	// 2. Freshest global wall posts.
	if list, err := queryThreads(`
		SELECT `+candidateColsWall+`
		FROM profile_wall_posts p LEFT JOIN privacy_settings ps ON ps.user_id = p.user_id
		WHERE `+wallVisibilitySQL+`
		ORDER BY p.created_at DESC, p.id DESC LIMIT $2`, viewerID, candidateFreshLimit); err != nil {
		return nil, err
	} else {
		add("wall_post", list)
	}

	// 3. Trending threads/walls (legacy base_score index).
	if list, err := queryThreads(`
		SELECT `+candidateColsThread+`
		FROM threads t LEFT JOIN boards b ON b.id = t.board_id
		WHERE t.channel_id IS NULL AND NOT COALESCE(b.is_rules_board, false) AND `+threadVisibilitySQL+`
		ORDER BY t.base_score DESC, t.id DESC LIMIT $2`, viewerID, candidateTrendingLimit); err != nil {
		return nil, err
	} else {
		add("thread", list)
	}
	if list, err := queryThreads(`
		SELECT `+candidateColsWall+`
		FROM profile_wall_posts p LEFT JOIN privacy_settings ps ON ps.user_id = p.user_id
		WHERE `+wallVisibilitySQL+`
		ORDER BY p.base_score DESC, p.id DESC LIMIT $2`, viewerID, candidateTrendingLimit); err != nil {
		return nil, err
	} else {
		add("wall_post", list)
	}

	// 4. Personal author/board pool (strong positive affinity authors).
	if viewerID != "" {
		authors := topPositiveKeys(profile.AuthorAffinity, 200)
		if len(authors) > 0 {
			boards := make([]string, 0, len(profile.MemberBoards))
			for id := range profile.MemberBoards {
				boards = append(boards, id)
			}
			if list, err := queryThreads(`
				SELECT `+candidateColsThread+`
				FROM threads t LEFT JOIN boards b ON b.id = t.board_id
				WHERE t.channel_id IS NULL AND NOT COALESCE(b.is_rules_board, false)
				  AND (t.user_id::text = ANY($2::text[]) OR t.board_id::text = ANY($3::text[]))
				  AND `+threadVisibilitySQL+`
				ORDER BY t.created_at DESC, t.id DESC LIMIT $4`,
				viewerID, pq.Array(authors), pq.Array(boards), candidatePersonalLimit); err != nil {
				return nil, err
			} else {
				add("thread", list)
			}
			if list, err := queryThreads(`
				SELECT `+candidateColsWall+`
				FROM profile_wall_posts p LEFT JOIN privacy_settings ps ON ps.user_id = p.user_id
				WHERE (p.author_id::text = ANY($2::text[]) OR p.user_id::text = ANY($2::text[]))
				  AND `+wallVisibilitySQL+`
				ORDER BY p.created_at DESC, p.id DESC LIMIT $3`,
				viewerID, pq.Array(authors), candidatePersonalLimit); err != nil {
				return nil, err
			} else {
				add("wall_post", list)
			}
		}
	}

	// 5. Topic-matched threads (trusted tag affinity).
	if viewerID != "" && len(profile.TagAffinity) > 0 {
		tags := topPositiveKeys(profile.TagAffinity, 20)
		if len(tags) > 0 {
			if list, err := queryThreads(`
				SELECT `+candidateColsThread+`
				FROM thread_tags tt
				JOIN tags tg ON tg.id = tt.tag_id
				JOIN threads t ON t.id = tt.thread_id
				LEFT JOIN boards b ON b.id = t.board_id
				WHERE tg.status = 'trusted' AND tg.slug = ANY($2::text[])
				  AND t.channel_id IS NULL AND NOT COALESCE(b.is_rules_board, false)
				  AND `+threadVisibilitySQL+`
				ORDER BY t.created_at DESC, t.id DESC LIMIT $3`,
				viewerID, pq.Array(tags), candidateTagLimit); err != nil {
				return nil, err
			} else {
				add("thread", list)
			}
		}
	}

	out := make([]Candidate, 0, len(byKey))
	for _, c := range byKey {
		out = append(out, c)
	}
	return out, nil
}

func topPositiveKeys(m map[string]float64, limit int) []string {
	type kv struct {
		k string
		v float64
	}
	list := make([]kv, 0, len(m))
	for k, v := range m {
		if v > 0 {
			list = append(list, kv{k, v})
		}
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].v == list[j].v {
			return list[i].k < list[j].k
		}
		return list[i].v > list[j].v
	})
	if len(list) > limit {
		list = list[:limit]
	}
	out := make([]string, len(list))
	for i, x := range list {
		out[i] = x.k
	}
	return out
}

// applyVisibility filters candidates by blocks and privacy settings before
// ranking, returning the resolved visibility map for hydration re-use.
func (s *Service) applyVisibility(ctx context.Context, viewerID string, profile *ViewerProfile, cands []Candidate) (map[string]privacy.ProfileVisibility, []Candidate, error) {
	seenAuthor := make(map[string]bool)
	authors := make([]string, 0, len(cands))
	for _, c := range cands {
		for _, id := range []string{c.AuthorID, c.WallUserID} {
			if id != "" && !seenAuthor[id] {
				seenAuthor[id] = true
				authors = append(authors, id)
			}
		}
	}
	if len(authors) == 0 {
		return map[string]privacy.ProfileVisibility{}, cands, nil
	}
	visMap, err := privacy.ResolveProfileVisibilityBatch(s.db, viewerID, authors)
	if err != nil {
		return nil, nil, err
	}
	filtered := make([]Candidate, 0, len(cands))
	for _, c := range cands {
		if c.AuthorID != "" && profile.Blocked[c.AuthorID] {
			continue
		}
		if c.WallUserID != "" && profile.Blocked[c.WallUserID] {
			continue
		}
		if profile.Hidden[ItemKey(c.ItemType, c.ItemID)] {
			continue
		}
		if c.ItemType == "thread" && c.AuthorID != "" {
			vis, ok := visMap[c.AuthorID]
			if ok {
				if vis.Blocked || vis.BlockedByMe {
					continue
				}
				if !vis.AllowsFor(vis.Config.ThreadsVisibility, viewerID, c.AuthorID) {
					continue
				}
			}
		}
		if c.ItemType == "wall_post" {
			if c.AuthorID != "" {
				if vis, ok := visMap[c.AuthorID]; ok && (vis.Blocked || vis.BlockedByMe) {
					continue
				}
			}
			if c.WallUserID != "" {
				if vis, ok := visMap[c.WallUserID]; ok && (vis.Blocked || vis.BlockedByMe) {
					continue
				}
			}
		}
		filtered = append(filtered, c)
	}
	return visMap, filtered, nil
}

func (s *Service) loadCandidateTags(ctx context.Context, _ string, cands []Candidate) (map[string][]string, error) {
	ids := make([]string, 0)
	for _, c := range cands {
		if c.ItemType == "thread" {
			ids = append(ids, c.ItemID)
		}
	}
	out := make(map[string][]string)
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT tt.thread_id::text, tg.slug
		FROM thread_tags tt JOIN tags tg ON tg.id = tt.tag_id
		WHERE tg.status = 'trusted' AND tt.thread_id::text = ANY($1::text[])`, pq.Array(ids))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var threadID, slug string
		if err := rows.Scan(&threadID, &slug); err != nil {
			return nil, err
		}
		out[threadID] = append(out[threadID], slug)
	}
	return out, rows.Err()
}

// ─── Hydration ──────────────────────────────────────────────────────────────

func ns(ns sql.NullString) *string {
	if !ns.Valid {
		return nil
	}
	s := ns.String
	return &s
}

func ni(ni sql.NullInt64) *int64 {
	if !ni.Valid {
		return nil
	}
	n := ni.Int64
	return &n
}

func rawIfSet(b []byte) json.RawMessage {
	if len(b) == 0 || string(b) == "null" {
		return nil
	}
	return json.RawMessage(append([]byte(nil), b...))
}

type topicTagRow struct {
	ID     string `json:"id"`
	Slug   string `json:"slug"`
	Name   string `json:"name"`
	Status string `json:"status"`
}

func (s *Service) hydrate(ctx context.Context, viewerID string, winners []Ranked, visMap map[string]privacy.ProfileVisibility) ([]Item, error) {
	byKey := make(map[string]Item, len(winners))
	scoreByKey := make(map[string]float64, len(winners))

	threadIDs := make([]string, 0)
	wallIDs := make([]string, 0)
	for _, w := range winners {
		key := ItemKey(w.ItemType, w.ItemID)
		scoreByKey[key] = w.Score
		if w.ItemType == "thread" {
			threadIDs = append(threadIDs, w.ItemID)
		} else {
			wallIDs = append(wallIDs, w.ItemID)
		}
	}

	if len(threadIDs) > 0 {
		rows, err := s.db.QueryContext(ctx, `
			SELECT t.id::text, t.public_id, t.user_id::text, t.board_id::text,
			       t.title, t.content, t.content_json, t.image_url, t.image_urls, t.attachments, t.tags,
			       t.post_count, t.created_at, t.updated_at, t.views_count,
			       t.likes_count, t.upvotes_count, t.downvotes_count,
			       u.username, u.public_id, u.display_name, u.nickname_emoji_id, u.is_anonymous, u.avatar_url,
			       b.slug, b.name, COALESCE(b.is_gomosub, false),
			       tv.value
			FROM threads t
			LEFT JOIN users u ON u.id = t.user_id
			LEFT JOIN boards b ON b.id = t.board_id
			LEFT JOIN thread_votes tv ON tv.thread_id = t.id AND tv.user_id::text = $2
			WHERE t.id::text = ANY($1::text[])`, pq.Array(threadIDs), viewerID)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var it Item
			it.ItemType = "thread"
			var publicID, userID, boardID sql.NullString
			var title, content, imageURL sql.NullString
			var contentJSON, imageURLs, attachments, tags []byte
			var postCount int
			var createdAt time.Time
			var updatedAt sql.NullTime
			var views, reactions, up, down int
			var username, displayName, nicknameEmoji, avatarURL sql.NullString
			var authorPublicID sql.NullInt64
			var isAnonymous sql.NullBool
			var boardSlug, boardName sql.NullString
			var isGomosub bool
			var myVote sql.NullInt64
			if err := rows.Scan(
				&it.ItemID, &publicID, &userID, &boardID,
				&title, &content, &contentJSON, &imageURL, &imageURLs, &attachments, &tags,
				&postCount, &createdAt, &updatedAt, &views,
				&reactions, &up, &down,
				&username, &authorPublicID, &displayName, &nicknameEmoji, &isAnonymous, &avatarURL,
				&boardSlug, &boardName, &isGomosub,
				&myVote,
			); err != nil {
				rows.Close()
				return nil, err
			}
			it.CreatedAt = createdAt
			if updatedAt.Valid {
				t := updatedAt.Time
				it.UpdatedAt = &t
			}
			if publicID.Valid {
				if n, err := parseID(publicID.String); err == nil {
					it.PublicID = &n
				}
			}
			if title.Valid {
				s := title.String
				it.Title = &s
			}
			if content.Valid {
				s := content.String
				it.Content = &s
			}
			it.ContentJSON = rawIfSet(contentJSON)
			if imageURL.Valid {
				s := imageURL.String
				it.ImageURL = &s
			}
			it.ImageURLs = rawIfSet(imageURLs)
			it.Attachments = rawIfSet(attachments)
			it.Tags = rawIfSet(tags)
			pc := postCount
			it.PostCount = &pc
			if userID.Valid {
				s := userID.String
				it.AuthorID = &s
			}
			if boardID.Valid {
				s := boardID.String
				it.BoardID = &s
			}
			it.Author = &Author{
				Username:        username.String,
				PublicID:        ni(authorPublicID),
				DisplayName:     ns(displayName),
				NicknameEmojiID: ns(nicknameEmoji),
				IsAnonymous:     isAnonymous.Bool,
				AvatarURL:       ns(avatarURL),
			}
			if boardSlug.Valid || boardName.Valid {
				it.Boards = &Board{Slug: boardSlug.String, Name: boardName.String, IsGomosub: isGomosub}
			}
			it.ViewsCount = int64(views)
			it.UpvotesCount = int64(up)
			it.DownvotesCount = int64(down)
			it.LikesCount = int64(up)
			it.CommentsCount = int64(postCount)
			it.VoteScore = int64(up - down)
			if myVote.Valid {
				it.MyVote = int16(myVote.Int64)
			}
			it.LikedByViewer = it.MyVote == 1
			byKey[ItemKey("thread", it.ItemID)] = it
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}

	if len(wallIDs) > 0 {
		rows, err := s.db.QueryContext(ctx, `
			SELECT p.id::text, p.public_id, p.author_id::text, p.user_id::text,
			       p.title, p.content, p.content_json, p.image_url, p.attachments,
			       p.created_at, p.updated_at, p.views_count, p.comments_count, p.likes_count,
			       p.upvotes_count, p.downvotes_count, p.reposts_count,
			       a.username, a.public_id, a.display_name, a.nickname_emoji_id, a.is_anonymous, a.avatar_url,
			       w.public_id,
			       vv.value
			FROM profile_wall_posts p
			LEFT JOIN users a ON a.id = p.author_id
			LEFT JOIN users w ON w.id = p.user_id
			LEFT JOIN profile_wall_post_votes vv ON vv.post_id = p.id AND vv.user_id::text = $2
			WHERE p.id::text = ANY($1::text[])`, pq.Array(wallIDs), viewerID)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var it Item
			it.ItemType = "wall_post"
			var publicID, authorID, wallUserID sql.NullString
			var title, content, imageURL sql.NullString
			var contentJSON, attachments []byte
			var createdAt time.Time
			var updatedAt sql.NullTime
			var views, comments, reactions, up, down, reposts int
			var username, displayName, nicknameEmoji, avatarURL sql.NullString
			var authorPublicID, ownerPublicID sql.NullInt64
			var isAnonymous sql.NullBool
			var myVote sql.NullInt64
			if err := rows.Scan(
				&it.ItemID, &publicID, &authorID, &wallUserID,
				&title, &content, &contentJSON, &imageURL, &attachments,
				&createdAt, &updatedAt, &views, &comments, &reactions,
				&up, &down, &reposts,
				&username, &authorPublicID, &displayName, &nicknameEmoji, &isAnonymous, &avatarURL,
				&ownerPublicID,
				&myVote,
			); err != nil {
				rows.Close()
				return nil, err
			}
			it.CreatedAt = createdAt
			if updatedAt.Valid {
				t := updatedAt.Time
				it.UpdatedAt = &t
			}
			if publicID.Valid {
				if n, err := parseID(publicID.String); err == nil {
					it.PublicID = &n
				}
			}
			if title.Valid {
				s := title.String
				it.Title = &s
			}
			if content.Valid {
				s := content.String
				it.Content = &s
			}
			it.ContentJSON = rawIfSet(contentJSON)
			if imageURL.Valid {
				s := imageURL.String
				it.ImageURL = &s
			}
			it.Attachments = rawIfSet(attachments)
			if authorID.Valid {
				s := authorID.String
				it.AuthorID = &s
			}
			if wallUserID.Valid {
				s := wallUserID.String
				it.WallUserID = &s
			}
			it.UserPublicID = ni(ownerPublicID)
			it.Author = &Author{
				Username:        username.String,
				PublicID:        ni(authorPublicID),
				DisplayName:     ns(displayName),
				NicknameEmojiID: ns(nicknameEmoji),
				IsAnonymous:     isAnonymous.Bool,
				AvatarURL:       ns(avatarURL),
			}
			it.ViewsCount = int64(views)
			it.CommentsCount = int64(comments)
			it.LikesCount = int64(up)
			it.UpvotesCount = int64(up)
			it.DownvotesCount = int64(down)
			it.RepostsCount = int64(reposts)
			it.VoteScore = int64(up - down)
			if myVote.Valid {
				it.MyVote = int16(myVote.Int64)
			}
			it.LikedByViewer = it.MyVote == 1
			byKey[ItemKey("wall_post", it.ItemID)] = it
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}

	// Relational topic tags merged into the cached JSON (authoritative, fixes
	// legacy arrays/missing cache on old threads).
	if len(threadIDs) > 0 {
		tagsByThread := make(map[string][]topicTagRow)
		rows, err := s.db.QueryContext(ctx, `
			SELECT tt.thread_id::text, tg.id::text, tg.slug, tg.name, tg.status
			FROM thread_tags tt JOIN tags tg ON tg.id = tt.tag_id
			WHERE tt.thread_id::text = ANY($1::text[])
			ORDER BY tt.created_at, tg.name`, pq.Array(threadIDs))
		if err == nil {
			for rows.Next() {
				var tid string
				var t topicTagRow
				if rows.Scan(&tid, &t.ID, &t.Slug, &t.Name, &t.Status) == nil {
					tagsByThread[tid] = append(tagsByThread[tid], t)
				}
			}
			rows.Close()
		}
		for tid, tagList := range tagsByThread {
			key := ItemKey("thread", tid)
			it, ok := byKey[key]
			if !ok {
				continue
			}
			obj := map[string]interface{}{}
			if len(it.Tags) > 0 {
				var existing map[string]interface{}
				if json.Unmarshal(it.Tags, &existing) == nil && existing != nil {
					obj = existing
				}
			}
			obj["topic_tags"] = tagList
			if b, err := json.Marshal(obj); err == nil {
				it.Tags = b
				byKey[key] = it
			}
		}
	}

	// Privacy: anonymous redaction + avatar visibility on the winning page.
	for key, it := range byKey {
		if it.AuthorID != nil && *it.AuthorID != "" {
			if vis, ok := visMap[*it.AuthorID]; ok && it.Author != nil {
				if vis.AnonymousFor(viewerID, *it.AuthorID) {
					it.Author.Username = "anon"
					it.Author.DisplayName = nil
					it.Author.NicknameEmojiID = nil
					it.Author.AvatarURL = nil
					it.Author.PublicID = nil
					it.Author.IsAnonymous = true
				} else {
					it.Author.AvatarURL = vis.AvatarFor(viewerID, *it.AuthorID, it.Author.AvatarURL)
				}
			}
		}
		if itemTypeOfKey(key) == "thread" {
			if it.Tags == nil {
				it.Tags = json.RawMessage(`{"topic_tags":[]}`)
			}
		}
		byKey[key] = it
	}

	out := make([]Item, 0, len(winners))
	for _, w := range winners {
		key := ItemKey(w.ItemType, w.ItemID)
		it, ok := byKey[key]
		if !ok {
			continue
		}
		it.Score = scoreByKey[key]
		out = append(out, it)
	}
	return out, nil
}

func itemTypeOfKey(key string) string {
	if i := strings.IndexByte(key, ':'); i > 0 {
		return key[:i]
	}
	return ""
}

func parseID(s string) (int64, error) {
	return strconv.ParseInt(s, 10, 64)
}
