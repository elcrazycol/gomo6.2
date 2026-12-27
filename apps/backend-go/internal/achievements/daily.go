package achievements

import (
	"context"
	"database/sql"
	"fmt"
	"hash/fnv"
	"math/rand"
	"time"
)

// Daily quests: five rotating quests per server day, picked deterministically
// from the pool below — the date IS the definition, so nothing is stored for
// the set itself and every instance agrees without coordination.
//
// Rules (agreed in the rework):
//   - DailyQuestCount is the one number to change the daily load.
//   - Every quest depends only on the user's own creative actions: create a
//     thread, a wall post, a comment, media, a meme. No likes, follows or
//     "received likes" — nothing that needs other people to react.
//   - Families (thread / wall / meme / comment / media / combo) are unique
//     within one day, so the set never contains two variants of the same task.
//   - A meme is a thread tagged `meme` (thread_tags) WITH media attached.
//   - Rewards scale with difficulty; there is no streak and no day chest.
//   - Day boundary is the server midnight (UTC).
//   - A completed but unclaimed quest auto-grants on the next load
//     (автозачёт): yesterday's earnings land in the wallet by themselves.

const (
	// DailyQuestCount is how many quests a day holds. Change this one number
	// to change the daily load.
	DailyQuestCount = 5
)

// DailyTemplate is one quest the daily rotation can pick.
type DailyTemplate struct {
	Key       string
	Family    string // one quest per family per day
	NameKey   string
	DescKey   string
	Threshold int
	Rewards   []Reward
	// XP is the Activity Pass XP granted for claiming this quest. It is
	// scaled to the effort (easy 40, medium 70, hard 110+) instead of the
	// old flat per-claim amount.
	XP         int
	Difficulty string // easy | medium | hard — documents the reward ladder
}

func dailyTemplate(key, family string, threshold, drops, xp int, difficulty string) *DailyTemplate {
	return &DailyTemplate{
		Key:        key,
		Family:     family,
		NameKey:    "achievements.daily." + key + ".name",
		DescKey:    "achievements.daily." + key + ".description",
		Threshold:  threshold,
		Rewards:    []Reward{{Kind: RewardDrops, Amount: drops}},
		XP:         xp,
		Difficulty: difficulty,
	}
}

// DailyTemplates is the pool the day's five are drawn from. Everything here
// is fully in the user's hands — no social dependencies.
func DailyTemplates() []*DailyTemplate {
	return []*DailyTemplate{
		// Threads.
		dailyTemplate("daily_thread", "thread", 1, 10, 40, "easy"),
		dailyTemplate("daily_thread_two", "thread", 2, 18, 70, "medium"),
		dailyTemplate("daily_thread_media", "thread", 1, 18, 70, "medium"),
		dailyTemplate("daily_thread_tag", "thread", 1, 12, 40, "easy"),
		// Wall posts.
		dailyTemplate("daily_wall", "wall", 1, 10, 40, "easy"),
		dailyTemplate("daily_wall_two", "wall", 2, 18, 70, "medium"),
		dailyTemplate("daily_wall_media", "wall", 1, 18, 70, "medium"),
		// Memes: a thread with the `meme` tag AND media.
		dailyTemplate("daily_meme", "meme", 1, 25, 120, "hard"),
		dailyTemplate("daily_meme_two", "meme", 2, 45, 200, "hard"),
		// Comments.
		dailyTemplate("daily_comment", "comment", 1, 10, 40, "easy"),
		dailyTemplate("daily_comments_two", "comment", 2, 16, 70, "medium"),
		dailyTemplate("daily_comments_three", "comment", 3, 22, 100, "medium"),
		dailyTemplate("daily_wall_comment", "comment", 1, 10, 40, "easy"),
		// Media content.
		dailyTemplate("daily_media", "media", 1, 15, 70, "medium"),
		dailyTemplate("daily_media_two", "media", 2, 26, 110, "hard"),
		// Combos (each returns 1 when every part is done today).
		dailyTemplate("daily_combo_creator", "combo", 1, 20, 80, "medium"),
		dailyTemplate("daily_combo_talker", "combo", 1, 20, 80, "medium"),
		dailyTemplate("daily_combo_triple", "combo", 1, 30, 130, "hard"),
	}
}

// dailyNow is the server day. One helper so the boundary lives in one place.
func dailyNow() time.Time { return time.Now().UTC() }

// DailyDayString formats a day the way the DB comparisons use it.
func DailyDayString(t time.Time) string { return t.UTC().Format("2006-01-02") }

// DailySetFor picks the day's quests deterministically: same date → same
// five for everyone, no storage, no coordination. FNV over the ISO date
// seeds a shuffle of the pool; one quest per family is taken until
// DailyQuestCount is reached.
func DailySetFor(day time.Time) []*DailyTemplate {
	pool := DailyTemplates()
	h := fnv.New64a()
	_, _ = h.Write([]byte(DailyDayString(day)))
	rng := rand.New(rand.NewSource(int64(h.Sum64())))
	idx := rng.Perm(len(pool))
	n := DailyQuestCount
	if n > len(pool) {
		n = len(pool)
	}
	out := make([]*DailyTemplate, 0, n)
	seenFamily := map[string]bool{}
	for _, i := range idx {
		t := pool[i]
		if seenFamily[t.Family] {
			continue
		}
		seenFamily[t.Family] = true
		out = append(out, t)
		if len(out) == n {
			break
		}
	}
	// Defensive: if a future pool has fewer families than DailyQuestCount,
	// fill the remainder from the remaining templates.
	if len(out) < n {
		for _, i := range idx {
			t := pool[i]
			dup := false
			for _, o := range out {
				if o.Key == t.Key {
					dup = true
					break
				}
			}
			if dup {
				continue
			}
			out = append(out, t)
			if len(out) == n {
				break
			}
		}
	}
	return out
}

// DailyQuestProgress is one quest of the day with the user's progress.
type DailyQuestProgress struct {
	Key       string   `json:"key"`
	NameKey   string   `json:"name_key"`
	DescKey   string   `json:"desc_key"`
	Threshold int      `json:"threshold"`
	Progress  int      `json:"progress"`
	Completed bool     `json:"completed"`
	Claimed   bool     `json:"claimed"`
	CanClaim  bool     `json:"can_claim"`
	XP        int      `json:"xp"`
	Rewards   []Reward `json:"rewards"`
}

// DailyProgress is the page payload for one user and one day.
type DailyProgress struct {
	Day       string               `json:"day"`
	Quests    []DailyQuestProgress `json:"quests"`
	Unclaimed int                  `json:"unclaimed_count"`
	Drops     int                  `json:"drops"`
	// AutoGranted is what yesterday's settle credited just now (nil when
	// nothing was owed): the page toasts it once.
	AutoGranted []GrantedReward `json:"auto_granted,omitempty"`
}

// Media predicates shared by the day counters. A post counts as media when it
// carries an image field or any attachment (image/video).
const (
	threadMediaSQL = `(COALESCE(t.image_url, '') <> '' OR COALESCE(t.attachments::text, '') NOT IN ('', 'null', '[]') OR COALESCE(t.image_urls::text, '') NOT IN ('', 'null', '[]'))`
	postMediaSQL   = `(COALESCE(p.image_url, '') <> '' OR COALESCE(p.attachments::text, '') NOT IN ('', 'null', '[]') OR COALESCE(p.image_urls::text, '') NOT IN ('', 'null', '[]'))`
	wallMediaSQL   = `(COALESCE(w.image_url, '') <> '' OR COALESCE(w.attachments::text, '') NOT IN ('', 'null', '[]'))`
)

// dailyProgressQueries counts one template's quest inside a single day
// (server midnight to midnight). Every counter reads only the author's own
// created content — no interaction with other users.
var dailyProgressQueries = map[string]string{
	"daily_thread":       `SELECT COUNT(*) FROM threads t WHERE t.user_id = $1 AND t.created_at >= $2::date AND t.created_at < $2::date + 1`,
	"daily_thread_two":   `SELECT COUNT(*) FROM threads t WHERE t.user_id = $1 AND t.created_at >= $2::date AND t.created_at < $2::date + 1`,
	"daily_thread_media": `SELECT COUNT(*) FROM threads t WHERE t.user_id = $1 AND t.created_at >= $2::date AND t.created_at < $2::date + 1 AND ` + threadMediaSQL,
	"daily_thread_tag": `SELECT COUNT(*) FROM threads t
WHERE t.user_id = $1 AND t.created_at >= $2::date AND t.created_at < $2::date + 1
  AND EXISTS (
    SELECT 1 FROM thread_tags tt JOIN tags tg ON tg.id = tt.tag_id
    WHERE tt.thread_id = t.id AND tg.status = 'trusted'
  )`,
	"daily_wall":       `SELECT COUNT(*) FROM profile_wall_posts w WHERE w.author_id = $1 AND w.created_at >= $2::date AND w.created_at < $2::date + 1`,
	"daily_wall_two":   `SELECT COUNT(*) FROM profile_wall_posts w WHERE w.author_id = $1 AND w.created_at >= $2::date AND w.created_at < $2::date + 1`,
	"daily_wall_media": `SELECT COUNT(*) FROM profile_wall_posts w WHERE w.author_id = $1 AND w.created_at >= $2::date AND w.created_at < $2::date + 1 AND ` + wallMediaSQL,
	"daily_meme": `SELECT COUNT(*) FROM threads t
WHERE t.user_id = $1 AND t.created_at >= $2::date AND t.created_at < $2::date + 1
  AND ` + threadMediaSQL + `
  AND EXISTS (
    SELECT 1 FROM thread_tags tt JOIN tags tg ON tg.id = tt.tag_id
    WHERE tt.thread_id = t.id AND tg.slug = 'meme'
  )`,
	"daily_meme_two": `SELECT COUNT(*) FROM threads t
WHERE t.user_id = $1 AND t.created_at >= $2::date AND t.created_at < $2::date + 1
  AND ` + threadMediaSQL + `
  AND EXISTS (
    SELECT 1 FROM thread_tags tt JOIN tags tg ON tg.id = tt.tag_id
    WHERE tt.thread_id = t.id AND tg.slug = 'meme'
  )`,
	"daily_comment": `SELECT (
  (SELECT COUNT(*) FROM posts p WHERE p.user_id = $1 AND p.created_at >= $2::date AND p.created_at < $2::date + 1)
  + (SELECT COUNT(*) FROM profile_wall_post_comments c WHERE c.user_id = $1 AND c.is_deleted = false AND c.created_at >= $2::date AND c.created_at < $2::date + 1))`,
	"daily_comments_two": `SELECT (
  (SELECT COUNT(*) FROM posts p WHERE p.user_id = $1 AND p.created_at >= $2::date AND p.created_at < $2::date + 1)
  + (SELECT COUNT(*) FROM profile_wall_post_comments c WHERE c.user_id = $1 AND c.is_deleted = false AND c.created_at >= $2::date AND c.created_at < $2::date + 1))`,
	"daily_comments_three": `SELECT (
  (SELECT COUNT(*) FROM posts p WHERE p.user_id = $1 AND p.created_at >= $2::date AND p.created_at < $2::date + 1)
  + (SELECT COUNT(*) FROM profile_wall_post_comments c WHERE c.user_id = $1 AND c.is_deleted = false AND c.created_at >= $2::date AND c.created_at < $2::date + 1))`,
	"daily_wall_comment": `SELECT COUNT(*) FROM profile_wall_post_comments c WHERE c.user_id = $1 AND c.is_deleted = false AND c.created_at >= $2::date AND c.created_at < $2::date + 1`,
	"daily_media": `SELECT (
  (SELECT COUNT(*) FROM threads t WHERE t.user_id = $1 AND t.created_at >= $2::date AND t.created_at < $2::date + 1 AND ` + threadMediaSQL + `)
  + (SELECT COUNT(*) FROM posts p WHERE p.user_id = $1 AND p.created_at >= $2::date AND p.created_at < $2::date + 1 AND ` + postMediaSQL + `)
  + (SELECT COUNT(*) FROM profile_wall_posts w WHERE w.author_id = $1 AND w.created_at >= $2::date AND w.created_at < $2::date + 1 AND ` + wallMediaSQL + `))`,
	"daily_media_two": `SELECT (
  (SELECT COUNT(*) FROM threads t WHERE t.user_id = $1 AND t.created_at >= $2::date AND t.created_at < $2::date + 1 AND ` + threadMediaSQL + `)
  + (SELECT COUNT(*) FROM posts p WHERE p.user_id = $1 AND p.created_at >= $2::date AND p.created_at < $2::date + 1 AND ` + postMediaSQL + `)
  + (SELECT COUNT(*) FROM profile_wall_posts w WHERE w.author_id = $1 AND w.created_at >= $2::date AND w.created_at < $2::date + 1 AND ` + wallMediaSQL + `))`,
	"daily_combo_creator": `SELECT CASE WHEN
  EXISTS (SELECT 1 FROM threads t WHERE t.user_id = $1 AND t.created_at >= $2::date AND t.created_at < $2::date + 1)
  AND EXISTS (SELECT 1 FROM profile_wall_posts w WHERE w.author_id = $1 AND w.created_at >= $2::date AND w.created_at < $2::date + 1)
THEN 1 ELSE 0 END`,
	"daily_combo_talker": `SELECT CASE WHEN
  EXISTS (SELECT 1 FROM threads t WHERE t.user_id = $1 AND t.created_at >= $2::date AND t.created_at < $2::date + 1)
  AND (
    EXISTS (SELECT 1 FROM posts p WHERE p.user_id = $1 AND p.created_at >= $2::date AND p.created_at < $2::date + 1)
    OR EXISTS (SELECT 1 FROM profile_wall_post_comments c WHERE c.user_id = $1 AND c.is_deleted = false AND c.created_at >= $2::date AND c.created_at < $2::date + 1)
  )
THEN 1 ELSE 0 END`,
	"daily_combo_triple": `SELECT CASE WHEN
  EXISTS (SELECT 1 FROM threads t WHERE t.user_id = $1 AND t.created_at >= $2::date AND t.created_at < $2::date + 1)
  AND EXISTS (SELECT 1 FROM profile_wall_posts w WHERE w.author_id = $1 AND w.created_at >= $2::date AND w.created_at < $2::date + 1)
  AND (
    EXISTS (SELECT 1 FROM posts p WHERE p.user_id = $1 AND p.created_at >= $2::date AND p.created_at < $2::date + 1)
    OR EXISTS (SELECT 1 FROM profile_wall_post_comments c WHERE c.user_id = $1 AND c.is_deleted = false AND c.created_at >= $2::date AND c.created_at < $2::date + 1)
  )
THEN 1 ELSE 0 END`,
}

// dailyCount counts one template for one user inside one day.
func (e *Engine) dailyCount(ctx context.Context, userID, key, day string) (int, error) {
	q, ok := dailyProgressQueries[key]
	if !ok {
		return 0, nil
	}
	var n int
	if err := e.db.QueryRowContext(ctx, q, userID, day).Scan(&n); err != nil {
		return 0, err
	}
	return n, nil
}

// dailyClaims loads the user's claim rows for a day: quest key → granted.
func (e *Engine) dailyClaims(ctx context.Context, tx *sql.Tx, userID, day string) (map[string]bool, error) {
	var rows *sql.Rows
	var err error
	if tx != nil {
		rows, err = tx.QueryContext(ctx,
			"SELECT quest_key FROM daily_quest_claims WHERE user_id = $1 AND quest_day = $2::date", userID, day)
	} else {
		rows, err = e.db.QueryContext(ctx,
			"SELECT quest_key FROM daily_quest_claims WHERE user_id = $1 AND quest_day = $2::date", userID, day)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var k string
		if err := rows.Scan(&k); err != nil {
			return nil, err
		}
		out[k] = true
	}
	return out, rows.Err()
}

// claimDailyKey atomically reserves the (user, day, quest) claim before any
// reward is credited. Only the transaction that inserts the row may grant the
// rewards; concurrent claims (or a claim racing the daily settle) see zero
// rows affected and must stop. The caller must already hold the advisory lock
// for the user/day; the primary-key conflict guard is the final hard barrier.
func claimDailyKey(ctx context.Context, tx *sql.Tx, userID, day, key string, rewards []Reward) (bool, error) {
	blob, err := marshalRewards(rewards)
	if err != nil {
		return false, err
	}
	res, err := tx.ExecContext(ctx, `
INSERT INTO daily_quest_claims (user_id, quest_day, quest_key, rewards)
VALUES ($1, $2::date, $3, $4::jsonb)
ON CONFLICT (user_id, quest_day, quest_key) DO NOTHING`, userID, day, key, blob)
	if err != nil {
		return false, fmt.Errorf("achievements: daily claim ledger: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("achievements: daily claim ledger rows: %w", err)
	}
	return n > 0, nil
}

// grantDailyReward credits one daily reward inside the caller's transaction.
// The claim row must already have been inserted by claimDailyKey.
func grantDailyReward(ctx context.Context, tx *sql.Tx, userID, day string, r Reward, ref string) (GrantedReward, error) {
	gr := GrantedReward{Reward: r}
	switch r.Kind {
	case RewardDrops:
		var balance int
		if err := tx.QueryRowContext(ctx,
			"UPDATE users SET drops = COALESCE(drops, 0) + $1 WHERE id = $2 RETURNING COALESCE(drops, 0)",
			r.Amount, userID).Scan(&balance); err != nil {
			return gr, fmt.Errorf("achievements: daily grant drops: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
INSERT INTO drops_transactions (user_id, type, amount, balance_after, reference_type, description)
VALUES ($1, 'daily_reward', $2, $3, $4, $5)`,
			userID, r.Amount, balance, ref, fmt.Sprintf("Daily quest: +%d drops", r.Amount)); err != nil {
			return gr, fmt.Errorf("achievements: daily grant drops ledger: %w", err)
		}
	case RewardChest:
		mechanic := r.Mechanic
		if mechanic == "" {
			mechanic = "rarity_chest"
		}
		if err := tx.QueryRowContext(ctx, `
INSERT INTO daily_chests (user_id, quest_day, mechanic)
VALUES ($1, $2::date, $3) RETURNING id::text`,
			userID, day, mechanic).Scan(&gr.ChestID); err != nil {
			return gr, fmt.Errorf("achievements: daily grant chest: %w", err)
		}
	default:
		return gr, fmt.Errorf("achievements: unknown daily reward kind %q", r.Kind)
	}
	return gr, nil
}

// GetDailyProgress settles yesterday (auto-grant) and returns today.
// Safe to call on every page load: every write is idempotent (claim PK,
// advisory lock). AutoGranted carries what yesterday's settle credited just
// now, so the page can toast it once — repeats return nothing new by
// construction.
func (e *Engine) GetDailyProgress(ctx context.Context, userID string) (*DailyProgress, error) {
	if e.db == nil {
		return nil, fmt.Errorf("achievements: GetDailyProgress: nil db")
	}
	if userID == "" {
		return nil, fmt.Errorf("achievements: GetDailyProgress: empty user")
	}
	today := DailyDayString(dailyNow())
	yesterday := DailyDayString(dailyNow().AddDate(0, 0, -1))
	auto, err := e.settleDailyDay(ctx, userID, yesterday)
	if err != nil {
		e.logf("settle daily %s: %v", yesterday, err)
		auto = nil
	}
	out, err := e.dailyProgress(ctx, userID, today)
	if err != nil {
		return nil, err
	}
	out.AutoGranted = auto
	return out, nil
}

// dailyProgress reads one day without settling: today's five quests with
// the user's progress and claim states.
func (e *Engine) dailyProgress(ctx context.Context, userID, day string) (*DailyProgress, error) {
	set := DailySetFor(mustParseDay(day))
	claims, err := e.dailyClaims(ctx, nil, userID, day)
	if err != nil {
		return nil, fmt.Errorf("achievements: daily claims read: %w", err)
	}
	out := &DailyProgress{Day: day, Quests: make([]DailyQuestProgress, 0, len(set))}
	for _, t := range set {
		n, err := e.dailyCount(ctx, userID, t.Key, day)
		if err != nil {
			return nil, fmt.Errorf("achievements: daily count %s: %w", t.Key, err)
		}
		claimed := claims[t.Key]
		completed := n >= t.Threshold
		qp := DailyQuestProgress{
			Key: t.Key, NameKey: t.NameKey, DescKey: t.DescKey,
			Threshold: t.Threshold, Progress: n,
			Completed: completed, Claimed: claimed,
			CanClaim: completed && !claimed, XP: t.XP, Rewards: t.Rewards,
		}
		if qp.CanClaim {
			out.Unclaimed++
		}
		out.Quests = append(out.Quests, qp)
	}
	_ = e.db.QueryRowContext(ctx,
		"SELECT COALESCE(drops, 0) FROM users WHERE id = $1", userID).Scan(&out.Drops)
	return out, nil
}

func mustParseDay(day string) time.Time {
	t, err := time.Parse("2006-01-02", day)
	if err != nil {
		return dailyNow()
	}
	return t
}

// settleDailyDay closes one past day: every completed but unclaimed quest
// auto-grants (автозачёт). It returns what was credited just now (nil when
// nothing was owed), so the caller can surface it once — repeats grant
// nothing new.
func (e *Engine) settleDailyDay(ctx context.Context, userID, day string) ([]GrantedReward, error) {
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("achievements: daily settle begin: %w", err)
	}
	defer tx.Rollback()
	granted := []GrantedReward{}
	awards := []dailyPassAward{}

	if _, err := tx.ExecContext(ctx,
		"SELECT pg_advisory_xact_lock(hashtext($1)::bigint)",
		"achievements:daily:"+userID+":"+day); err != nil {
		return nil, fmt.Errorf("achievements: daily settle lock: %w", err)
	}

	claims, err := e.dailyClaims(ctx, tx, userID, day)
	if err != nil {
		return nil, err
	}
	set := DailySetFor(mustParseDay(day))
	for _, t := range set {
		q, ok := dailyProgressQueries[t.Key]
		if !ok {
			continue
		}
		var n int
		if err := tx.QueryRowContext(ctx, q, userID, day).Scan(&n); err != nil {
			return nil, fmt.Errorf("achievements: daily settle count %s: %w", t.Key, err)
		}
		if n < t.Threshold {
			continue
		}
		if claims[t.Key] {
			continue
		}
		inserted, err := claimDailyKey(ctx, tx, userID, day, t.Key, t.Rewards)
		if err != nil {
			return nil, err
		}
		if !inserted {
			continue
		}
		claimed := false
		for _, r := range t.Rewards {
			gr, err := grantDailyReward(ctx, tx, userID, day, r, "daily_auto")
			if err != nil {
				return nil, err
			}
			granted = append(granted, gr)
			claimed = true
		}
		if claimed {
			awards = append(awards, dailyPassAward{Key: t.Key, XP: t.XP})
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("achievements: daily settle commit: %w", err)
	}
	e.recordPassDaily(ctx, userID, day, awards, dailyNow())
	return granted, nil
}

// ClaimDaily grants one completed quest of today.
func (e *Engine) ClaimDaily(ctx context.Context, userID, key string) ([]GrantedReward, error) {
	if e.db == nil {
		return nil, fmt.Errorf("achievements: ClaimDaily: nil db")
	}
	if userID == "" || key == "" {
		return nil, fmt.Errorf("achievements: ClaimDaily: empty user or key")
	}
	day := DailyDayString(dailyNow())
	var tmpl *DailyTemplate
	for _, t := range DailySetFor(dailyNow()) {
		if t.Key == key {
			tmpl = t
		}
	}
	if tmpl == nil {
		return nil, ErrQuestUnknown
	}
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("achievements: daily claim begin: %w", err)
	}
	defer tx.Rollback()

	// Serialize with concurrent claims and with settleDailyDay for the same
	// user+day. Without this lock two claim requests both pass the "not yet
	// claimed" check and both credit drops/chests before one INSERT loses the
	// ON CONFLICT race.
	if _, err := tx.ExecContext(ctx,
		"SELECT pg_advisory_xact_lock(hashtext($1)::bigint)",
		"achievements:daily:"+userID+":"+day); err != nil {
		return nil, fmt.Errorf("achievements: daily claim lock: %w", err)
	}

	n, err := e.dailyCountTx(ctx, tx, userID, key, day)
	if err != nil {
		return nil, err
	}
	if n < tmpl.Threshold {
		return nil, ErrQuestNotCompleted
	}
	inserted, err := claimDailyKey(ctx, tx, userID, day, key, tmpl.Rewards)
	if err != nil {
		return nil, err
	}
	if !inserted {
		return nil, ErrQuestClaimed
	}
	granted := make([]GrantedReward, 0, len(tmpl.Rewards))
	for _, r := range tmpl.Rewards {
		gr, err := grantDailyReward(ctx, tx, userID, day, r, "daily")
		if err != nil {
			return nil, err
		}
		granted = append(granted, gr)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("achievements: daily claim commit: %w", err)
	}
	e.recordPassDaily(ctx, userID, day, []dailyPassAward{{Key: key, XP: tmpl.XP}}, dailyNow())
	return granted, nil
}

// dailyPassAward is one claimed daily quest and the XP it is worth.
type dailyPassAward struct {
	Key string
	XP  int
}

// recordPassDaily forwards claimed daily quests (with their per-quest XP) to
// the Activity Pass XP sink after the claim transaction committed.
// Best-effort: nil sink is a no-op and sink errors are logged, never failing
// the claim.
func (e *Engine) recordPassDaily(ctx context.Context, userID, day string, awards []dailyPassAward, at time.Time) {
	if len(awards) == 0 {
		return
	}
	if e.passSink != nil {
		for _, a := range awards {
			xp := a.XP
			if xp <= 0 {
				continue
			}
			if err := e.passSink(ctx, userID, "daily_quest", day+":"+a.Key, xp, at); err != nil {
				e.logf("pass sink daily %s: %v", a.Key, err)
			}
		}
	}
	if e.progressNotifier != nil {
		e.progressNotifier(userID)
	}
}

func (e *Engine) dailyCountTx(ctx context.Context, tx *sql.Tx, userID, key, day string) (int, error) {
	q, ok := dailyProgressQueries[key]
	if !ok {
		return 0, nil
	}
	var n int
	if err := tx.QueryRowContext(ctx, q, userID, day).Scan(&n); err != nil {
		return 0, fmt.Errorf("achievements: daily count %s: %w", key, err)
	}
	return n, nil
}
