package achievements

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
)

// exactMatcher matches sqlmock expectations by query text with whitespace
// collapsed, as a substring: the daily set order is date-shuffled but the
// test builds expectations by iterating the same set, so ordered matching
// disambiguates templates sharing a table (comments vs media both read
// posts), while fragments stay immune to query indentation.
func exactMatcher() sqlmock.QueryMatcher {
	squash := func(s string) string {
		out := []byte{}
		space := false
		for i := 0; i < len(s); i++ {
			c := s[i]
			if c == ' ' || c == '\n' || c == '\t' || c == '\r' {
				if !space {
					out = append(out, ' ')
				}
				space = true
				continue
			}
			space = false
			out = append(out, c)
		}
		n := len(out)
		for n > 0 && out[n-1] == ' ' {
			n--
		}
		start := 0
		for start < n && out[start] == ' ' {
			start++
		}
		return string(out[start:n])
	}
	return sqlmock.QueryMatcherFunc(func(expected, actual string) error {
		want, got := squash(expected), squash(actual)
		if want == got || (want != "" && strings.Contains(got, want)) {
			return nil
		}
		return fmt.Errorf("query mismatch:\nwant: %s\ngot:  %s", expected, actual)
	})
}

// The pool is much larger than the daily set and contains only creative,
// self-contained actions: no likes, follows or received-likes counters.
func TestDailyTemplates_PoolIsCreativeAndLarge(t *testing.T) {
	pool := DailyTemplates()
	if len(pool) < 15 {
		t.Fatalf("expected a large pool (>=15), got %d", len(pool))
	}
	families := map[string]bool{}
	keys := map[string]bool{}
	for _, q := range pool {
		if q.Key == "" || keys[q.Key] {
			t.Fatalf("empty or duplicate key %q", q.Key)
		}
		keys[q.Key] = true
		if q.Family == "" {
			t.Errorf("%s: empty family", q.Key)
		}
		families[q.Family] = true
		if q.Threshold < 1 {
			t.Errorf("%s: non-positive threshold %d", q.Key, q.Threshold)
		}
		if len(q.Rewards) == 0 || q.Rewards[0].Amount <= 0 {
			t.Errorf("%s: missing reward", q.Key)
		}
		if !strings.HasPrefix(q.NameKey, "achievements.daily."+q.Key+".") {
			t.Errorf("%s: name key %q does not follow the i18n convention", q.Key, q.NameKey)
		}
		if _, ok := dailyProgressQueries[q.Key]; !ok {
			t.Errorf("%s: no day counter query", q.Key)
		}
	}
	if len(families) < DailyQuestCount {
		t.Fatalf("need at least %d families for a unique-family day, got %d", DailyQuestCount, len(families))
	}
	for _, removed := range []string{"daily_likes", "daily_follows", "daily_likes_received", "daily_entries"} {
		if keys[removed] {
			t.Errorf("retired social-dependent quest %q is still in the pool", removed)
		}
	}
}

// The day's set is a pure function of the date: it exists the moment the
// server answers, with no scheduler, no midnight wait and no seeding.
func TestDailySetFor_AvailableImmediately(t *testing.T) {
	set := DailySetFor(dailyNow())
	if len(set) != DailyQuestCount {
		t.Fatalf("today has %d quests, want %d", len(set), DailyQuestCount)
	}
	for _, q := range set {
		if q.Threshold < 1 {
			t.Errorf("%s: non-positive threshold %d", q.Key, q.Threshold)
		}
		if len(q.Rewards) == 0 {
			t.Errorf("%s: no rewards", q.Key)
		}
		if _, ok := dailyProgressQueries[q.Key]; !ok {
			t.Errorf("%s: no day counter query", q.Key)
		}
	}
}

func TestDailySetFor_DeterministicUniqueFamilies(t *testing.T) {
	day := mustParseDay("2026-10-31")
	a := DailySetFor(day)
	b := DailySetFor(day)
	if len(a) != DailyQuestCount {
		t.Fatalf("expected %d quests, got %d", DailyQuestCount, len(a))
	}
	for i := range a {
		if a[i].Key != b[i].Key {
			t.Fatalf("same day gave different sets: %v vs %v", a, b)
		}
	}
	// Across a month every day must have five unique keys and one quest per
	// family (no two thread/wall/etc. variants in the same day).
	for d := 0; d < 30; d++ {
		set := DailySetFor(day.AddDate(0, 0, d))
		if len(set) != DailyQuestCount {
			t.Fatalf("day +%d: %d quests, want %d", d, len(set), DailyQuestCount)
		}
		keys := map[string]bool{}
		fams := map[string]bool{}
		for _, q := range set {
			if keys[q.Key] {
				t.Fatalf("day +%d: duplicate quest %s", d, q.Key)
			}
			keys[q.Key] = true
			if fams[q.Family] {
				t.Fatalf("day +%d: duplicate family %s", d, q.Family)
			}
			fams[q.Family] = true
		}
	}
	other := DailySetFor(mustParseDay("2026-11-01"))
	same := len(other) == len(a)
	if same {
		for i := range a {
			if a[i].Key != other[i].Key {
				same = false
			}
		}
	}
	if same {
		t.Errorf("two different days drew the identical set in the identical order")
	}
}

// A meme must require BOTH the `meme` tag and media on a thread.
func TestDailyMemeQuery_RequiresTagAndMedia(t *testing.T) {
	q := dailyProgressQueries["daily_meme"]
	for _, want := range []string{"thread_tags", "slug = 'meme'", "attachments", "image_url"} {
		if !strings.Contains(q, want) {
			t.Errorf("daily_meme query missing %q:\n%s", want, q)
		}
	}
}

func TestClaimDaily_NotCompleted(t *testing.T) {
	db, mock, err := sqlmock.New(sqlmock.QueryMatcherOption(exactMatcher()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	e := New(db, reconcileTestCatalog(t))

	tmpl := DailySetFor(dailyNow())[0]
	day := DailyDayString(dailyNow())
	mock.ExpectBegin()
	mock.ExpectExec("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)").
		WithArgs("achievements:daily:u1:" + day).
		WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectQuery(dailyProgressQueries[tmpl.Key]).WithArgs("u1", day).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))
	mock.ExpectRollback()

	if _, err := e.ClaimDaily(t.Context(), "u1", tmpl.Key); err != ErrQuestNotCompleted {
		t.Fatalf("expected ErrQuestNotCompleted, got %v", err)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Errorf("unfulfilled: %v", err)
	}
}

// Claiming a completed quest grants its reward, records the claim and
// forwards the quest to the Activity Pass XP sink — no day chest, no streak.
func TestClaimDaily_GrantsRewardAndForwardsPassXP(t *testing.T) {
	db, mock, err := sqlmock.New(sqlmock.QueryMatcherOption(exactMatcher()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	e := New(db, reconcileTestCatalog(t))

	day := DailyDayString(dailyNow())
	tmpl := DailySetFor(dailyNow())[0]
	amount := tmpl.Rewards[0].Amount

	mock.ExpectBegin()
	mock.ExpectExec("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)").
		WithArgs("achievements:daily:u1:" + day).
		WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectQuery(dailyProgressQueries[tmpl.Key]).WithArgs("u1", day).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(tmpl.Threshold))
	mock.ExpectExec("INSERT INTO daily_quest_claims").
		WithArgs("u1", day, tmpl.Key, sqlmock.AnyArg()).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery("UPDATE users SET drops = COALESCE(drops, 0) + $1 WHERE id = $2 RETURNING COALESCE(drops, 0)").
		WithArgs(amount, "u1").
		WillReturnRows(sqlmock.NewRows([]string{"drops"}).AddRow(200))
	mock.ExpectExec("INSERT INTO drops_transactions").
		WithArgs("u1", amount, 200, "daily", fmt.Sprintf("Daily quest: +%d drops", amount)).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	var gotUser, gotType, gotSource string
	gotPoints := 0
	e.SetPassSink(func(ctx context.Context, userID, sourceType, sourceID string, points int, at time.Time) error {
		gotUser, gotType, gotSource, gotPoints = userID, sourceType, sourceID, points
		return nil
	})
	var notified []string
	e.SetProgressNotifier(func(userID string) {
		notified = append(notified, userID)
	})

	granted, err := e.ClaimDaily(t.Context(), "u1", tmpl.Key)
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	if len(granted) != 1 || granted[0].Amount != amount {
		t.Fatalf("expected one drops reward of %d, got %+v", amount, granted)
	}
	if gotUser != "u1" || gotType != "daily_quest" || gotSource != day+":"+tmpl.Key {
		t.Fatalf("unexpected pass sink call: %q %q %q", gotUser, gotType, gotSource)
	}
	if gotPoints != tmpl.XP || gotPoints <= 0 {
		t.Fatalf("pass sink points = %d, want quest XP %d", gotPoints, tmpl.XP)
	}
	if len(notified) != 1 || notified[0] != "u1" {
		t.Fatalf("progress notifier calls = %v, want [u1]", notified)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Errorf("unfulfilled: %v", err)
	}
}

// A concurrent claim that loses the claim-row race must return ErrQuestClaimed
// and credit nothing: the claim row is inserted before any reward is granted.
func TestClaimDaily_AlreadyClaimedNoDoubleGrant(t *testing.T) {
	db, mock, err := sqlmock.New(sqlmock.QueryMatcherOption(exactMatcher()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	e := New(db, reconcileTestCatalog(t))

	day := DailyDayString(dailyNow())
	tmpl := DailySetFor(dailyNow())[0]

	mock.ExpectBegin()
	mock.ExpectExec("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)").
		WithArgs("achievements:daily:u1:" + day).
		WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectQuery(dailyProgressQueries[tmpl.Key]).WithArgs("u1", day).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(tmpl.Threshold))
	mock.ExpectExec("INSERT INTO daily_quest_claims").
		WithArgs("u1", day, tmpl.Key, sqlmock.AnyArg()).
		WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectRollback()

	if _, err := e.ClaimDaily(t.Context(), "u1", tmpl.Key); err != ErrQuestClaimed {
		t.Fatalf("expected ErrQuestClaimed, got %v", err)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Errorf("unfulfilled: %v", err)
	}
}

// Yesterday fully completed but never claimed: settle auto-grants every
// quest (no day chest, no streak rows) and returns what it credited.
func TestSettleDailyDay_AutoGrants(t *testing.T) {
	db, mock, err := sqlmock.New(sqlmock.QueryMatcherOption(exactMatcher()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	e := New(db, reconcileTestCatalog(t))

	day := DailyDayString(dailyNow().AddDate(0, 0, -1))
	set := DailySetFor(mustParseDay(day))

	mock.ExpectBegin()
	mock.ExpectExec("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)").
		WithArgs("achievements:daily:u1:" + day).
		WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectQuery("SELECT quest_key FROM daily_quest_claims WHERE user_id = $1 AND quest_day = $2::date").
		WithArgs("u1", day).
		WillReturnRows(sqlmock.NewRows([]string{"quest_key"}))

	balance := 100
	for _, tmpl := range set {
		amount := tmpl.Rewards[0].Amount
		mock.ExpectQuery(dailyProgressQueries[tmpl.Key]).WithArgs("u1", day).
			WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(tmpl.Threshold))
		mock.ExpectExec("INSERT INTO daily_quest_claims").
			WithArgs("u1", day, tmpl.Key, sqlmock.AnyArg()).
			WillReturnResult(sqlmock.NewResult(0, 1))
		balance += amount
		mock.ExpectQuery("UPDATE users SET drops = COALESCE(drops, 0) + $1 WHERE id = $2 RETURNING COALESCE(drops, 0)").
			WithArgs(amount, "u1").
			WillReturnRows(sqlmock.NewRows([]string{"drops"}).AddRow(balance))
		mock.ExpectExec("INSERT INTO drops_transactions").
			WithArgs("u1", amount, balance, "daily_auto", fmt.Sprintf("Daily quest: +%d drops", amount)).
			WillReturnResult(sqlmock.NewResult(1, 1))
	}
	mock.ExpectCommit()

	if got, err := e.settleDailyDay(t.Context(), "u1", day); err != nil {
		t.Fatalf("settle: %v", err)
	} else if len(got) != len(set) {
		t.Fatalf("expected %d auto-grants (quests only), got %+v", len(set), got)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Errorf("unfulfilled: %v", err)
	}
}
