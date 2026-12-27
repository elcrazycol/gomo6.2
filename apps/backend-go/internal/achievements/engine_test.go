package achievements

import (
	"database/sql"
	"database/sql/driver"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/activity"
)

// testCatalog covers derived badge ladders used by the engine tests.
func testCatalog(t *testing.T) *Catalog {
	t.Helper()
	cat, err := NewCatalog([]*Group{
		{
			Key: "b_first_thread", TitleKey: "t.thread", Category: CategoryContent,
			Icon: "message-square", Kind: KindMilestone, ProfileBadge: true,
			Type: TypeOneTime, Stat: StatDerived, SortOrder: 1,
			Levels: []Level{{Level: 1, Threshold: 1, NameKey: "k1", DescriptionKey: "d1"}},
		},
		{
			Key: "b_wall_posts", TitleKey: "t.wall", Category: CategoryContent,
			Icon: "repeat", Kind: KindMilestone, ProfileBadge: true,
			Type: TypeOneTime, Stat: StatDerived, SortOrder: 2,
			Levels: []Level{{Level: 1, Threshold: 1, NameKey: "k1", DescriptionKey: "d1"}},
		},
		{
			Key: "b_entries", TitleKey: "t.entries", Category: CategoryContent,
			Icon: "layers", Kind: KindMilestone, ProfileBadge: true,
			Type: TypeProgressive, Stat: StatDerived, SortOrder: 3,
			Levels: []Level{
				{Level: 1, Threshold: 1, NameKey: "k1", DescriptionKey: "d1"},
				{Level: 2, Threshold: 10, NameKey: "k2", DescriptionKey: "d2"},
			},
		},
		{
			Key: "b_comments", TitleKey: "t.comments", Category: CategoryContent,
			Icon: "message-circle", Kind: KindMilestone, ProfileBadge: true,
			Type: TypeProgressive, Stat: StatDerived, SortOrder: 4,
			Levels: []Level{
				{Level: 1, Threshold: 1, NameKey: "l1", DescriptionKey: "ld1"},
				{Level: 2, Threshold: 10, NameKey: "l2", DescriptionKey: "ld2"},
			},
		},
	})
	if err != nil {
		t.Fatalf("test catalog: %v", err)
	}
	return cat
}

func newEngine(t *testing.T) (*Engine, sqlmock.Sqlmock) {
	t.Helper()
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	t.Cleanup(func() {
		if err := mock.ExpectationsWereMet(); err != nil {
			t.Errorf("unfulfilled mock expectations: %v", err)
		}
		db.Close()
	})
	return New(db, testCatalog(t)), mock
}

func expectLevelUnlock(mock sqlmock.Sqlmock, key string, level, progress int) {
	mock.ExpectQuery("INSERT INTO user_achievements").
		WithArgs("u1", GroupID(key), level, progress, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"current_level"}).AddRow(level))
}

// expectDerivedReconcile stubs a derived badge event: the live source query
// and — when the value crosses a threshold — the conditional unlock upsert.
func expectDerivedReconcile(mock sqlmock.Sqlmock, fragment, key string, value, level int) {
	mock.ExpectQuery(fragment).WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"v"}).AddRow(value))
	if level > 0 {
		expectLevelUnlock(mock, key, level, value)
	}
}

// ──────────────── derived badge events ────────────────

// A thread reconciles the first-thread badge and the site-entries ladder from
// live data (both derived queries read the threads table).
func TestHandleEvent_ThreadUnlock(t *testing.T) {
	e, mock := newEngine(t)

	expectDerivedReconcile(mock, "FROM threads t WHERE t.user_id", "b_first_thread", 1, 1)
	expectDerivedReconcile(mock, "FROM threads t WHERE t.user_id", "b_entries", 1, 1)

	e.HandleEvent(Event{UserID: "u1", Type: EventEntryCreated, TargetType: "thread"})
}

// A wall post feeds only the wall-posts ladder (not the site-entries one).
func TestHandleEvent_WallPostSplit(t *testing.T) {
	e, mock := newEngine(t)

	expectDerivedReconcile(mock, "author_id", "b_wall_posts", 1, 1)

	e.HandleEvent(Event{UserID: "u1", Type: EventEntryCreated, TargetType: "wall_post"})
}

// A comment reconciles the comments ladder from live data and crosses level 1
// here (test threshold 1, value 42).
func TestHandleEvent_CommentUnlock(t *testing.T) {
	e, mock := newEngine(t)

	expectDerivedReconcile(mock, "FROM posts p WHERE p.user_id", "b_comments", 42, 2)

	e.HandleEvent(Event{UserID: "u1", Type: EventCommentCreated})
}

// A failed level write must not notify: otherwise the toast and the bell
// promise a level the achievements page can never show.
type stubNotifier struct {
	calls int
}

func (s *stubNotifier) NotifyMilestone(userID string, g *Group, prevLevel, newLevel int) {
	s.calls++
}

func TestHandleEvent_UpsertFailureSkipsNotify(t *testing.T) {
	e, mock := newEngine(t)
	stub := &stubNotifier{}
	e.Notifier = stub

	mock.ExpectQuery("FROM posts p WHERE p.user_id").WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"v"}).AddRow(42))
	mock.ExpectQuery("INSERT INTO user_achievements").
		WithArgs("u1", GroupID("b_comments"), 2, 42, sqlmock.AnyArg()).
		WillReturnError(errors.New("boom"))

	e.HandleEvent(Event{UserID: "u1", Type: EventCommentCreated})

	if stub.calls != 0 {
		t.Errorf("notify must not fire when the level write failed, got %d call(s)", stub.calls)
	}
}

// The derived value reconciles to the LIVE row count even when an earlier
// event was missed — the badge never lags the real data.
func TestHandleEvent_DerivedSelfHeals(t *testing.T) {
	e, mock := newEngine(t)

	expectDerivedReconcile(mock, "FROM threads t WHERE t.user_id", "b_first_thread", 5, 1)
	expectDerivedReconcile(mock, "FROM threads t WHERE t.user_id", "b_entries", 5, 1)

	e.HandleEvent(Event{UserID: "u1", Type: EventEntryCreated})
}

func TestCommentQueriesExcludeDeletedWallComments(t *testing.T) {
	queries := map[string]string{
		"qs_first_comment": sourceCountQueries["qs_first_comment"],
		"comments":         sourceCountQueries["comments"],
		"b_comments":       badgeDerivedQueries["b_comments"],
		"b_night_watch":    badgeDerivedQueries["b_night_watch"],
		"daily_comment":    dailyProgressQueries["daily_comment"],
		"daily_wall":       dailyProgressQueries["daily_wall_comment"],
	}
	for name, q := range queries {
		if !strings.Contains(q, "is_deleted = false") {
			t.Errorf("%s query must exclude soft-deleted wall comments: %s", name, q)
		}
	}
}

func TestCounterKeys_ProfileBadgeTriggers(t *testing.T) {
	cases := []struct {
		ev   Event
		want []string
	}{
		{Event{Type: EventEntryCreated, TargetType: "thread"}, []string{"b_first_thread", "b_entries", "b_media_100", "b_night_watch"}},
		{Event{Type: EventEntryCreated, TargetType: "wall_post"}, []string{"b_wall_posts", "b_media_100", "b_night_watch"}},
		{Event{Type: EventCommentCreated}, []string{"b_comments", "b_night_watch", "b_media_100"}},
		{Event{Type: EventGiftSent}, []string{"b_spend_drops", "b_anon_gift"}},
		{Event{Type: EventDailyVisit}, []string{"b_tenure", "b_grass"}},
		{Event{Type: EventGiftUpgraded}, []string{"b_gift_upgrade", "b_spend_drops"}},
		{Event{Type: EventBadgeGranted}, []string{"b_badge_count"}},
		{Event{Type: EventEmojiCreated}, []string{"b_emoji_creator"}},
		{Event{Type: EventProfileStyled}, []string{"b_profile_styled", "b_featured"}},
		{Event{Type: EventSubCreated}, []string{"b_sub_created"}},
		{Event{Type: EventGemsSpent}, []string{"b_spend_drops"}},
	}
	for _, c := range cases {
		got := strings.Join(counterKeys(c.ev), ",")
		want := strings.Join(c.want, ",")
		if got != want {
			t.Errorf("counterKeys(%s/%s) = %q, want %q", c.ev.Type, c.ev.TargetType, got, want)
		}
	}
}

func TestHandleEvent_UnknownTypeNoop(t *testing.T) {
	e, _ := newEngine(t)
	// No DB expectations registered: an unknown event must not touch the DB.
	e.HandleEvent(Event{UserID: "u1", Type: "totally_unknown"})
}

// Regression: a milestone already unlocked at the live level must not notify
// again. The conditional upsert returns ErrNoRows (existing level is not lower)
// and the engine only advances the stored progress high-water mark.
func TestHandleEvent_ExistingUnlockDoesNotNotifyAgain(t *testing.T) {
	e, mock := newEngine(t)
	stub := &stubNotifier{}
	e.Notifier = stub

	mock.ExpectQuery("FROM posts p WHERE p.user_id").WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"v"}).AddRow(42))
	mock.ExpectQuery("INSERT INTO user_achievements").
		WithArgs("u1", GroupID("b_comments"), 2, 42, sqlmock.AnyArg()).
		WillReturnError(sql.ErrNoRows)
	mock.ExpectExec("UPDATE user_achievements").
		WithArgs("u1", GroupID("b_comments"), 42, sqlmock.AnyArg()).
		WillReturnResult(sqlmock.NewResult(0, 0))

	e.HandleEvent(Event{UserID: "u1", Type: EventCommentCreated})

	if stub.calls != 0 {
		t.Errorf("already-unlocked milestone must not notify again, got %d call(s)", stub.calls)
	}
}

// Regression: a live value that drops to zero must not delete/demote the
// unlocked row — otherwise the next climb re-crosses the threshold.
func TestHandleEvent_ZeroValueNeverRevokesUnlock(t *testing.T) {
	e, mock := newEngine(t)
	stub := &stubNotifier{}
	e.Notifier = stub

	mock.ExpectQuery("FROM posts p WHERE p.user_id").WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"v"}).AddRow(0))

	e.HandleEvent(Event{UserID: "u1", Type: EventCommentCreated})

	if stub.calls != 0 {
		t.Errorf("dropping to zero must not notify, got %d call(s)", stub.calls)
	}
}

// ──────────────── sync / recompute ────────────────

// The mirror insert takes 15 args ($1…$15; $3 is used twice).
const mirrorArgs = 15

func mirrorArgValues() []driver.Value {
	args := make([]driver.Value, mirrorArgs)
	for i := range args {
		args[i] = sqlmock.AnyArg()
	}
	return args
}

func TestSync_CreatesMirror(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	e := New(db, testCatalog(t))

	mock.ExpectQuery("SELECT group_key, COALESCE\\(definition_hash").
		WillReturnRows(sqlmock.NewRows([]string{"group_key", "definition_hash"}))
	for range testCatalog(t).Groups() {
		mock.ExpectExec("INSERT INTO achievements").WithArgs(mirrorArgValues()...).
			WillReturnResult(sqlmock.NewResult(1, 1))
	}
	mock.ExpectExec("DELETE FROM user_achievements").WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectExec("DELETE FROM achievements").WillReturnResult(sqlmock.NewResult(1, 1))

	dirty, err := e.Sync(t.Context())
	if err != nil {
		t.Fatalf("Sync: %v", err)
	}
	if len(dirty) != 0 {
		t.Errorf("fresh catalog must not be dirty, got %v", dirty)
	}
}

func TestSync_DetectsDirty(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	e := New(db, testCatalog(t))

	mock.ExpectQuery("SELECT group_key, COALESCE\\(definition_hash").
		WillReturnRows(sqlmock.NewRows([]string{"group_key", "definition_hash"}).
			AddRow("b_entries", "stale-hash"))
	for range testCatalog(t).Groups() {
		mock.ExpectExec("INSERT INTO achievements").WithArgs(mirrorArgValues()...).
			WillReturnResult(sqlmock.NewResult(1, 1))
	}
	mock.ExpectExec("DELETE FROM user_achievements").WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectExec("DELETE FROM achievements").WillReturnResult(sqlmock.NewResult(1, 1))

	dirty, err := e.Sync(t.Context())
	if err != nil {
		t.Fatalf("Sync: %v", err)
	}
	if len(dirty) != 1 || dirty[0] != "b_entries" {
		t.Errorf("expected dirty=[b_entries], got %v", dirty)
	}
}

func TestGroupID_Deterministic(t *testing.T) {
	a := GroupID("entries")
	b := GroupID("entries")
	if a != b {
		t.Errorf("GroupID not deterministic: %s != %s", a, b)
	}
	if a == GroupID("likes_received") {
		t.Errorf("different keys share id %s", a)
	}
	if !strings.Contains(a, "-") {
		t.Errorf("expected UUID string, got %q", a)
	}
}

// RecomputeUser reconciles every badge from live data.
func TestRecomputeUser(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	e := New(db, testCatalog(t))

	values := map[string]int{
		"b_first_thread": 1,
		"b_wall_posts":   0,
		"b_entries":      11,
		"b_comments":     5,
	}
	fragments := map[string]string{
		"b_first_thread": "FROM threads t WHERE t.user_id",
		"b_wall_posts":   "FROM profile_wall_posts w WHERE w.author_id",
		"b_entries":      "FROM threads t WHERE t.user_id",
		"b_comments":     "FROM posts p WHERE p.user_id",
	}
	for _, g := range testCatalog(t).Groups() {
		mock.ExpectQuery(fragments[g.Key]).WithArgs("u1").
			WillReturnRows(sqlmock.NewRows([]string{"v"}).AddRow(values[g.Key]))
		if lvl := g.LevelFor(values[g.Key]); lvl > 0 {
			expectLevelUnlock(mock, g.Key, lvl, values[g.Key])
		}
	}

	e.RecomputeUser(t.Context(), "u1")
}

// ──────────── activity ledger ────────────

// waitForLedger polls until cond holds (the ledger write is asynchronous).
func waitForLedger(t *testing.T, cond func() bool) {
	t.Helper()
	for i := 0; i < 600; i++ {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("ledger write not observed within timeout")
}

// Every handled event must land in the append-only activity ledger, carrying
// the target the action touched so moderation can point at the object.
func TestHandleEvent_RecordsActivityLedger(t *testing.T) {
	e, mock := newEngine(t)
	e.SetActivityRecorder(activity.New(e.db))

	mock.ExpectQuery(`INSERT INTO user_activity_events`).
		WithArgs("u1", "test_event", "post", "p-1").
		WillReturnRows(sqlmock.NewRows([]string{"id", "created_at"}).AddRow(int64(1), time.Now()))

	// "test_event" maps to no counter/derived group, so the only DB work is the
	// ledger insert.
	e.HandleEvent(Event{UserID: "u1", Type: EventType("test_event"), TargetType: "post", TargetID: "p-1"})

	waitForLedger(t, func() bool { return mock.ExpectationsWereMet() == nil })
}

// A nil recorder leaves the engine working and writes nothing to the ledger.
func TestHandleEvent_NoLedgerWhenUnset(t *testing.T) {
	e, _ := newEngine(t)
	e.SetActivityRecorder(nil)

	e.HandleEvent(Event{UserID: "u1", Type: EventType("test_event")})
}
