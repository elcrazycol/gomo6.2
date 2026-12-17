package privacy

import (
	"database/sql"
	"errors"
	"strings"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/crud"
	"github.com/lib/pq"
)

// newMock opens a sqlmock DB with the standard cleanup that verifies all
// expectations were met.
func newMock(t *testing.T) (*sql.DB, sqlmock.Sqlmock) {
	t.Helper()
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("failed to open sqlmock: %v", err)
	}
	t.Cleanup(func() {
		if err := mock.ExpectationsWereMet(); err != nil {
			t.Errorf("unfulfilled mock expectations: %v", err)
		}
		db.Close()
	})
	return db, mock
}

// settingsRow builds a row for the privacy_settings SELECT (8 core flags).
func settingsRow(privateProfile, hideAvatar, hideWall, hideThreads, hideStats, hideFriends, hideGifts, hideAchievements bool) *sqlmock.Rows {
	return sqlmock.NewRows([]string{
		"private_profile", "private_hide_avatar", "private_hide_wall", "private_hide_threads",
		"private_hide_stats", "private_hide_friends", "private_hide_gifts", "private_hide_achievements",
	}).AddRow(privateProfile, hideAvatar, hideWall, hideThreads, hideStats, hideFriends, hideGifts, hideAchievements)
}

const settingsQuery = `SELECT COALESCE\(private_profile, false\).*FROM privacy_settings WHERE user_id = \$1`

// configRow builds a row for the v2 visibility config lookup (preset, anonymous,
// visibility JSON, show_online_status + the 8 legacy flags).
func configRow(preset string, anonymous bool, visibility string, privateProfile, hideThreads, hideFriends, hideGifts, hideAchievements bool) *sqlmock.Rows {
	return sqlmock.NewRows([]string{
		"preset", "anonymous_mode", "visibility", "show_online_status",
		"private_profile", "private_hide_avatar", "private_hide_wall", "private_hide_threads",
		"private_hide_stats", "private_hide_friends", "private_hide_gifts", "private_hide_achievements",
	}).AddRow(preset, anonymous, []byte(visibility), true,
		privateProfile, false, false, hideThreads, false, hideFriends, hideGifts, hideAchievements)
}

// ──────────────────────────── GetSettings ────────────────────────────

func TestGetSettings_Success(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(settingsQuery).
		WithArgs("u1").
		WillReturnRows(settingsRow(true, false, true, false, false, true, false, true))

	ps, err := GetSettings(db, "u1")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !ps.PrivateProfile {
		t.Error("expected PrivateProfile=true")
	}
	if !ps.PrivateHideWall {
		t.Error("expected PrivateHideWall=true")
	}
	if !ps.PrivateHideFriends {
		t.Error("expected PrivateHideFriends=true")
	}
	if !ps.PrivateHideAchievements {
		t.Error("expected PrivateHideAchievements=true")
	}
	if ps.PrivateHideAvatar || ps.PrivateHideThreads || ps.PrivateHideStats || ps.PrivateHideGifts {
		t.Error("expected remaining flags to be false")
	}
}

func TestGetSettings_NoRow_Defaults(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(settingsQuery).
		WithArgs("u1").
		WillReturnError(sql.ErrNoRows)

	ps, err := GetSettings(db, "u1")
	if err != nil {
		t.Fatalf("expected nil error for missing row, got %v", err)
	}
	expected := DefaultSettings()
	if *ps != expected {
		t.Fatalf("expected default Settings %+v, got %+v", expected, *ps)
	}
}

// A missing privacy_settings row is a fully public profile (privacy v2), so
// guests can see the achievements/badges of a fresh account. Before this was
// aligned, admins saw the badges while guests got an empty hall.
func TestCanViewUserAchievements_NoRow_PublicByDefault(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(`SELECT COALESCE\(preset.*FROM privacy_settings WHERE user_id = \$1`).
		WithArgs("u1").
		WillReturnError(sql.ErrNoRows)

	can, err := CanViewUserAchievements(db, "", "u1")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !can {
		t.Fatal("expected achievements of a user without a privacy row to be public")
	}
}

func TestGetSettings_DBError(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(settingsQuery).
		WithArgs("u1").
		WillReturnError(errors.New("boom"))

	if _, err := GetSettings(db, "u1"); err == nil {
		t.Fatal("expected error, got nil")
	}
}

// ──────────────────────────── IsMutualFriend ────────────────────────────

func TestIsMutualFriend_True(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(`SELECT EXISTS.*FROM friendships.*`).
		WithArgs("viewer", "target").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	ok, err := IsMutualFriend(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !ok {
		t.Fatal("expected mutual friendship, got false")
	}
}

func TestIsMutualFriend_False(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(`SELECT EXISTS.*FROM friendships.*`).
		WithArgs("viewer", "target").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	ok, err := IsMutualFriend(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if ok {
		t.Fatal("expected no friendship, got true")
	}
}

// ──────────────────────────── ShouldFilterPrivateProfile ────────────────────────────

func TestShouldFilterPrivateProfile_Public(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(settingsQuery).
		WithArgs("target").
		WillReturnRows(settingsRow(false, false, false, false, false, false, false, false))

	shouldFilter, _, err := ShouldFilterPrivateProfile(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if shouldFilter {
		t.Fatal("expected public profile not to be filtered")
	}
}

func TestShouldFilterPrivateProfile_Owner(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(settingsQuery).
		WithArgs("u1").
		WillReturnRows(settingsRow(true, false, false, false, false, false, false, false))

	shouldFilter, _, err := ShouldFilterPrivateProfile(db, "u1", "u1")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if shouldFilter {
		t.Fatal("expected owner to see own private profile")
	}
}

func TestShouldFilterPrivateProfile_Anonymous(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(settingsQuery).
		WithArgs("target").
		WillReturnRows(settingsRow(true, false, false, false, false, false, false, false))

	shouldFilter, _, err := ShouldFilterPrivateProfile(db, "", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !shouldFilter {
		t.Fatal("expected anonymous viewer to be filtered from private profile")
	}
}

func TestShouldFilterPrivateProfile_MutualFriend(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(settingsQuery).
		WithArgs("target").
		WillReturnRows(settingsRow(true, false, false, false, false, false, false, false))
	mock.ExpectQuery(`SELECT EXISTS.*FROM friendships.*`).
		WithArgs("viewer", "target").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	shouldFilter, _, err := ShouldFilterPrivateProfile(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if shouldFilter {
		t.Fatal("expected mutual friend to see private profile")
	}
}

func TestShouldFilterPrivateProfile_NonFriend(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(settingsQuery).
		WithArgs("target").
		WillReturnRows(settingsRow(true, false, false, false, false, false, false, false))
	mock.ExpectQuery(`SELECT EXISTS.*FROM friendships.*`).
		WithArgs("viewer", "target").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	shouldFilter, _, err := ShouldFilterPrivateProfile(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !shouldFilter {
		t.Fatal("expected non-friend to be filtered from private profile")
	}
}

// ──────────────────────────── CanViewUserContent ────────────────────────────

func TestCanViewUserContent_Public(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "target", "viewer")
	mock.ExpectQuery(settingsQuery).
		WithArgs("target").
		WillReturnRows(settingsRow(false, false, false, false, false, false, false, false))

	can, err := CanViewUserContent(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !can {
		t.Fatal("expected public profile content to be visible")
	}
}

func TestCanViewUserContent_PrivateNonFriend(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "target", "viewer")
	mock.ExpectQuery(settingsQuery).
		WithArgs("target").
		// private_profile + private_hide_threads: forum content is friends-only.
		WillReturnRows(settingsRow(true, false, false, true, false, false, false, false))
	mock.ExpectQuery(`SELECT EXISTS.*FROM friendships.*`).
		WithArgs("viewer", "target").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	can, err := CanViewUserContent(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if can {
		t.Fatal("expected private non-friend content to be hidden")
	}
}

// A private profile that explicitly turned private_hide_threads off keeps its
// forum content public. This is the sub-toggle's whole purpose: hide the
// profile page without hiding every post.
func TestCanViewUserContent_PrivateProfileWithThreadsShown(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "target", "viewer")
	mock.ExpectQuery(settingsQuery).
		WithArgs("target").
		WillReturnRows(settingsRow(true, false, false, false, false, false, false, false))

	can, err := CanViewUserContent(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !can {
		t.Fatal("expected content to be visible when private_hide_threads is off")
	}
}

// ──────────────────────────── CanViewUserAchievements ────────────────────────────

func TestCanViewUserAchievements_OwnerSeesHidden(t *testing.T) {
	db, _ := newMock(t)
	// The owner always sees their own achievements, even when hidden.
	can, err := CanViewUserAchievements(db, "u1", "u1")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !can {
		t.Fatal("expected owner to see own achievements")
	}
}

func TestCanViewUserAchievements_HiddenAchievements(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "target", "viewer")
	mock.ExpectQuery(`FROM privacy_settings WHERE user_id = \$1`).
		WithArgs("target").
		WillReturnRows(configRow("custom", false, "{}", false, false, false, false, true))

	can, err := CanViewUserAchievements(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if can {
		t.Fatal("expected achievements to be hidden when legacy private_hide_achievements is set")
	}
}

func TestCanViewUserAchievements_PublicProfile(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "target", "viewer")
	mock.ExpectQuery(`FROM privacy_settings WHERE user_id = \$1`).
		WithArgs("target").
		WillReturnRows(configRow("public", false, "{}", false, false, false, false, false))

	can, err := CanViewUserAchievements(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !can {
		t.Fatal("expected achievements of public profile to be visible")
	}
}

func TestCanViewUserAchievements_PrivateAnonymous(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(`FROM privacy_settings WHERE user_id = \$1`).
		WithArgs("target").
		WillReturnRows(configRow("private", false, "{}", true, false, false, false, false))

	can, err := CanViewUserAchievements(db, "", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if can {
		t.Fatal("expected anonymous viewer to be denied achievements of private profile")
	}
}

func TestCanViewUserAchievements_PrivateFriend(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "target", "viewer")
	mock.ExpectQuery(`FROM privacy_settings WHERE user_id = \$1`).
		WithArgs("target").
		WillReturnRows(configRow("private", false, "{}", true, false, false, false, false))
	mock.ExpectQuery(`SELECT EXISTS.*FROM friendships.*`).
		WithArgs("viewer", "target").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	can, err := CanViewUserAchievements(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !can {
		t.Fatal("expected mutual friend to see achievements of private profile")
	}
}

func TestCanViewUserAchievements_PrivateNonFriend(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "target", "viewer")
	mock.ExpectQuery(`FROM privacy_settings WHERE user_id = \$1`).
		WithArgs("target").
		WillReturnRows(configRow("private", false, "{}", true, false, false, false, false))
	mock.ExpectQuery(`SELECT EXISTS.*FROM friendships.*`).
		WithArgs("viewer", "target").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	can, err := CanViewUserAchievements(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if can {
		t.Fatal("expected non-friend to be denied achievements of private profile")
	}
}

// Regression: a private profile whose v2 «Кто видит мои достижения» toggle is
// set to everyone (demo's setup) must still expose its badge hall to guests.
func TestCanViewUserAchievements_PrivateProfileWithEveryoneAudience(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(`FROM privacy_settings WHERE user_id = \$1`).
		WithArgs("target").
		WillReturnRows(configRow("custom", false, `{"achievements_visibility":"everyone"}`, true, false, false, false, false))

	can, err := CanViewUserAchievements(db, "", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !can {
		t.Fatal("explicit achievements_visibility=everyone must expose badges even on a private profile")
	}
}

// ──────────────────────────── CanViewUserGifts ────────────────────────────

func TestCanViewUserGifts_HiddenGifts(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "target", "viewer")
	mock.ExpectQuery(`FROM privacy_settings WHERE user_id = \$1`).
		WithArgs("target").
		WillReturnRows(configRow("custom", false, "{}", false, false, false, true, false))

	can, err := CanViewUserGifts(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if can {
		t.Fatal("expected gifts to be hidden when legacy private_hide_gifts is set")
	}
}

func TestCanViewUserGifts_PublicProfile(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "target", "viewer")
	mock.ExpectQuery(`FROM privacy_settings WHERE user_id = \$1`).
		WithArgs("target").
		WillReturnRows(configRow("public", false, "{}", false, false, false, false, false))

	can, err := CanViewUserGifts(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !can {
		t.Fatal("expected gifts of public profile to be visible")
	}
}

func TestCanViewUserGifts_PrivateNonFriend(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "target", "viewer")
	mock.ExpectQuery(`FROM privacy_settings WHERE user_id = \$1`).
		WithArgs("target").
		WillReturnRows(configRow("private", false, "{}", true, false, false, false, false))
	mock.ExpectQuery(`SELECT EXISTS.*FROM friendships.*`).
		WithArgs("viewer", "target").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	can, err := CanViewUserGifts(db, "viewer", "target")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if can {
		t.Fatal("expected gifts of private non-friend to be hidden")
	}
}

// A private profile whose gift audience is explicitly everyone still exposes
// gifts to guests; a nobody audience hides them even from friends.
func TestCanViewUserGifts_V2AudienceIndependentOfProfile(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(`FROM privacy_settings WHERE user_id = \$1`).
		WithArgs("target").
		WillReturnRows(configRow("custom", false, `{"gifts_visibility":"everyone"}`, true, false, false, false, true))
	can, err := CanViewUserGifts(db, "", "target")
	if err != nil || !can {
		t.Fatalf("gifts_visibility=everyone must be visible to guest, can=%v err=%v", can, err)
	}
}

// ──────────────────────────── CanViewWall ────────────────────────────

// wallSettingsQuery matches the single audience SELECT CanViewWall runs.
const wallSettingsQuery = `SELECT COALESCE\(\s*visibility->>'wall_visibility'`

// wallSettingsRow builds a row for CanViewWall's audience SELECT.
func wallSettingsRow(privateProfile, hideWall bool) *sqlmock.Rows {
	audience := "everyone"
	if privateProfile || hideWall {
		audience = "friends"
	}
	return sqlmock.NewRows([]string{"wall_visibility"}).AddRow(audience)
}

// blockedQueryRe matches the single block-direction lookup BlockedBy /
// CanView* run before touching privacy settings.
const blockedQueryRe = `SELECT EXISTS\(SELECT 1 FROM user_blocks WHERE blocker_id = \$1 AND blocked_id = \$2\)`

// expectNotBlocked registers the "target has not blocked the viewer" answer of
// that lookup.
func expectNotBlocked(mock sqlmock.Sqlmock, target, viewer string) {
	mock.ExpectQuery(blockedQueryRe).
		WithArgs(target, viewer).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
}

const friendshipExistsQuery = `SELECT EXISTS.*FROM friendships.*`

func TestCanViewWall_SameUser(t *testing.T) {
	db, _ := newMock(t)

	can, err := CanViewWall(db, "u1", "u1")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !can {
		t.Fatal("a user must always be able to view their own wall")
	}
}

func TestCanViewWall_NoPrivacyRow_PublicByDefault(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "owner", "viewer")
	mock.ExpectQuery(wallSettingsQuery).
		WithArgs("owner").
		WillReturnRows(sqlmock.NewRows([]string{"wall_visibility"}))

	can, err := CanViewWall(db, "viewer", "owner")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !can {
		t.Fatal("missing privacy row must default to public")
	}
}

func TestCanViewWall_PublicProfile(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "owner", "viewer")
	mock.ExpectQuery(wallSettingsQuery).
		WithArgs("owner").
		WillReturnRows(wallSettingsRow(false, false))

	can, err := CanViewWall(db, "viewer", "owner")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !can {
		t.Fatal("a public profile must be viewable")
	}
}

func TestCanViewWall_HiddenWallNonFriend(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "owner", "viewer")
	// Public profile that hid the wall — non-friends are locked out.
	mock.ExpectQuery(wallSettingsQuery).
		WithArgs("owner").
		WillReturnRows(wallSettingsRow(false, true))
	mock.ExpectQuery(friendshipExistsQuery).
		WithArgs("viewer", "owner").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	can, err := CanViewWall(db, "viewer", "owner")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if can {
		t.Fatal("a hidden wall must not be viewable by a stranger")
	}
}

func TestCanViewWall_PrivateAndNotFriend(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "owner", "viewer")
	mock.ExpectQuery(wallSettingsQuery).
		WithArgs("owner").
		WillReturnRows(wallSettingsRow(true, true))
	mock.ExpectQuery(friendshipExistsQuery).
		WithArgs("viewer", "owner").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	can, err := CanViewWall(db, "viewer", "owner")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if can {
		t.Fatal("a stranger must not view a private wall")
	}
}

func TestCanViewWall_PrivateMutualFriend(t *testing.T) {
	db, mock := newMock(t)
	expectNotBlocked(mock, "owner", "viewer")
	mock.ExpectQuery(wallSettingsQuery).
		WithArgs("owner").
		WillReturnRows(wallSettingsRow(true, true))
	mock.ExpectQuery(friendshipExistsQuery).
		WithArgs("viewer", "owner").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	can, err := CanViewWall(db, "viewer", "owner")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !can {
		t.Fatal("a mutual friend must be able to view the wall")
	}
}

func TestCanViewWall_AnonymousOnPrivateWall(t *testing.T) {
	db, mock := newMock(t)
	// Anonymous viewer: only the settings query runs — the friendship EXISTS is
	// never reached (an empty viewer cannot be a friend).
	mock.ExpectQuery(wallSettingsQuery).
		WithArgs("owner").
		WillReturnRows(wallSettingsRow(true, true))

	can, err := CanViewWall(db, "", "owner")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if can {
		t.Fatal("an anonymous caller must not view a private wall")
	}
}

func TestCanViewWall_AnonymousOnPublicWall(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(wallSettingsQuery).
		WithArgs("owner").
		WillReturnRows(wallSettingsRow(false, false))

	can, err := CanViewWall(db, "", "owner")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !can {
		t.Fatal("an anonymous caller must still see public non-hidden walls")
	}
}

func TestCanViewWall_DBErrorFailsClosed(t *testing.T) {
	db, _ := newMock(t)
	// No expectation → the settings query errors → must fail closed.

	can, err := CanViewWall(db, "viewer", "owner")
	if err == nil {
		t.Fatal("expected an error from the DB")
	}
	if can {
		t.Fatal("DB errors must deny wall access")
	}
}

// ──────────────────────────── WallVisibilityClause ────────────────────────────

func TestWallVisibilityClause(t *testing.T) {
	clause := WallVisibilityClause("p.user_id", "ps", "$2")
	for _, want := range []string{
		"p.user_id = $2",
		"ps.visibility->>'wall_visibility'",
		"= 'everyone'",
		"= 'friends'",
		"SELECT 1 FROM friendships f",
		"f.user1_id = p.user_id AND f.user2_id = $2",
		"f.user1_id = $2 AND f.user2_id = p.user_id",
		"COALESCE(ps.private_hide_wall, false)",
	} {
		if !strings.Contains(clause, want) {
			t.Errorf("WallVisibilityClause missing %q in: %s", want, clause)
		}
	}
}

// ──────────────────────────── WallAttachmentAccess ────────────────────────────

// TestWallAttachmentAccess_PublishedOnPublicWall is the exact regression case
// from the bug report: a private user posts with an image on a PUBLIC user's
// wall. The object key is namespaced by the private uploader, but the photo is
// published on the public wall, so a stranger must be allowed to fetch it.
// The lookup is scoped to posts authored by the uploader (author_id = key
// prefix), which this post satisfies.
func TestWallAttachmentAccess_PublishedOnPublicWall(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()
	key := "uPrivate/1786303495874_1exs5dwr0qc.jpeg"
	pattern := "%" + crud.EscapeLikePattern(key) + "%"
	// Visible branch of the EXISTS query (public wall) short-circuits to allow.
	mock.ExpectQuery(`(?s).*profile_wall_posts.*privacy_settings.*`).
		WithArgs(pattern, "viewer", "uPrivate").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	found, allowed := WallAttachmentAccess(db, "viewer", "uPrivate", key)
	if !found || !allowed {
		t.Fatalf("expected found+allowed for a photo published on a public wall, got found=%v allowed=%v", found, allowed)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

func TestWallAttachmentAccess_PublishedOnPrivateWallStrangerDenied(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()
	key := "uPrivate/1786303495874_1exs5dwr0qc.jpeg"
	pattern := "%" + crud.EscapeLikePattern(key) + "%"
	// Not visible to the viewer, but referenced by an uploader-authored post →
	// deny (found, not allowed).
	mock.ExpectQuery(`(?s).*profile_wall_posts.*privacy_settings.*`).
		WithArgs(pattern, "viewer", "uPrivate").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery(`(?s).*FROM profile_wall_posts p\s+WHERE p\.author_id.*`).
		WithArgs(pattern, "uPrivate").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	found, allowed := WallAttachmentAccess(db, "viewer", "uPrivate", key)
	if !found || allowed {
		t.Fatalf("expected found but not allowed for a stranger on a private wall, got found=%v allowed=%v", found, allowed)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

// Anonymous viewers (the /og/wall crawler proxy passes viewerID = "") must
// still be able to fetch images from PUBLIC walls. Regression: the uuid
// columns were compared to the empty string directly, Postgres raised
// "invalid input syntax for type uuid" and every anonymous wall-image
// request 404ed even for public walls.
func TestWallAttachmentAccess_AnonymousViewerPublicWallAllowed(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()
	key := "uPublic/1786303495874_1exs5dwr0qc.jpeg"
	pattern := "%" + crud.EscapeLikePattern(key) + "%"
	// The public-wall branch of the EXISTS query short-circuits to allow — an
	// anonymous viewer is bound as SQL NULL (never matching ownership or
	// friendship), so the query must not fail or break the uuid cast.
	mock.ExpectQuery(`(?s).*profile_wall_posts.*privacy_settings.*`).
		WithArgs(pattern, "uPublic").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	found, allowed := WallAttachmentAccess(db, "", "uPublic", key)
	if !found || !allowed {
		t.Fatalf("expected an anonymous viewer to fetch a public-wall image, got found=%v allowed=%v", found, allowed)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

// A derivative key (video poster / image preview) must authorize against its
// BASE object: the suffix is stripped before the LIKE pattern is built, so a
// poster referenced only by the base video URL still resolves. Regression for
// og:video previews, which point og:image at <key>.poster.jpg through /og/wall.
func TestWallAttachmentAccess_VideoPosterKeyAuthorizesAgainstBase(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()
	key := "uPublic/1786303495874_clip.mp4.poster.jpg"
	// The suffix is stripped, so the query pattern is the base video key.
	pattern := "%" + crud.EscapeLikePattern("uPublic/1786303495874_clip.mp4") + "%"
	mock.ExpectQuery(`(?s).*profile_wall_posts.*privacy_settings.*`).
		WithArgs(pattern, "uPublic").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	found, allowed := WallAttachmentAccess(db, "", "uPublic", key)
	if !found || !allowed {
		t.Fatalf("expected a public-wall video poster to be served, got found=%v allowed=%v", found, allowed)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

func TestWallAttachmentAccess_MutualFriendOnPrivateWallAllowed(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()
	key := "uPrivate/1786303495874_1exs5dwr0qc.jpeg"
	pattern := "%" + crud.EscapeLikePattern(key) + "%"
	// The friendships branch of the SQL predicate matches → visible.
	mock.ExpectQuery(`(?s).*profile_wall_posts.*privacy_settings.*`).
		WithArgs(pattern, "friend", "uPrivate").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	found, allowed := WallAttachmentAccess(db, "friend", "uPrivate", key)
	if !found || !allowed {
		t.Fatalf("expected a mutual friend of the wall owner to be allowed, got found=%v allowed=%v", found, allowed)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

// TestWallAttachmentAccess_NoPostReferencesKey guards the security boundary: a
// guessed key with no post referencing it must NOT be counted as found, so the
// caller falls back to the uploader gate (which denies for a private uploader).
func TestWallAttachmentAccess_NoPostReferencesKey(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()
	key := "uPrivate/1786303495874_1exs5dwr0qc.jpeg"
	pattern := "%" + crud.EscapeLikePattern(key) + "%"
	mock.ExpectQuery(`(?s).*profile_wall_posts.*privacy_settings.*`).
		WithArgs(pattern, "viewer", "uPrivate").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery(`(?s).*FROM profile_wall_posts p\s+WHERE p\.author_id.*`).
		WithArgs(pattern, "uPrivate").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	found, allowed := WallAttachmentAccess(db, "viewer", "uPrivate", key)
	if found || allowed {
		t.Fatalf("expected not-found for a key no uploader-authored post references, got found=%v allowed=%v", found, allowed)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

// TestWallAttachmentAccess_AttackerReferenceDoesNotUnlock covers the bypass that
// author-scoping prevents: an ATTACKER references a private user's key from a
// post on their own public wall. The reference is not authored by the uploader,
// so the lookup must not find it (found=false) — the caller then falls back to
// the uploader gate, which denies for the private uploader.
func TestWallAttachmentAccess_AttackerReferenceDoesNotUnlock(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()
	key := "uPrivate/1786303495874_1exs5dwr0qc.jpeg"
	pattern := "%" + crud.EscapeLikePattern(key) + "%"
	// Both queries are scoped to p.author_id = uPrivate; the attacker's post
	// (author = attacker) matches neither → found=false.
	mock.ExpectQuery(`(?s).*profile_wall_posts.*privacy_settings.*`).
		WithArgs(pattern, "viewer", "uPrivate").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery(`(?s).*FROM profile_wall_posts p\s+WHERE p\.author_id.*`).
		WithArgs(pattern, "uPrivate").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	found, allowed := WallAttachmentAccess(db, "viewer", "uPrivate", key)
	if found || allowed {
		t.Fatalf("an attacker's own post must not unlock another user's file, got found=%v allowed=%v", found, allowed)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

func TestWallAttachmentAccess_DBErrorFailsClosed(t *testing.T) {
	db, _, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()
	// No expectation → query error → fail closed (caller falls back to the
	// uploader gate, which also denies on DB errors).

	found, allowed := WallAttachmentAccess(db, "viewer", "u1", "u1/photo.jpg")
	if found || allowed {
		t.Fatalf("expected DB errors to deny access, got found=%v allowed=%v", found, allowed)
	}
}

// ─────────────────── ResolveProfileVisibilityBatch ───────────────────

const (
	batchSettingsRe = `SELECT u.id::text, COALESCE\(ps.private_profile, false\).*FROM users u`
	batchFriendsRe  = `SELECT user1_id::text, user2_id::text FROM friendships`
)

// batchSettingsRows builds the result set of the batched privacy_settings
// read: id, private_profile, private_hide_avatar, private_hide_stats,
// show_online_status, blocked, blocked_by_me.
func batchSettingsRows() *sqlmock.Rows {
	return sqlmock.NewRows([]string{"user_id", "private_profile", "private_hide_avatar", "private_hide_stats", "show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me"})
}

func TestResolveProfileVisibilityBatch_AnonymousPublic(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(batchSettingsRows())

	vis, err := ResolveProfileVisibilityBatch(db, "", []string{"a", "b"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	// Public profiles with no toggles resolve to the zero value, and no
	// friendships read is issued.
	if !isPublicVisibility(vis["a"]) || !isPublicVisibility(vis["b"]) {
		t.Fatalf("expected public defaults, got %+v", vis)
	}
}

func TestResolveProfileVisibilityBatch_PrivateNonFriend(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(batchSettingsRows().AddRow("target", true, true, false, true, "public", false, []byte("{}"), false, false))
	mock.ExpectQuery(batchFriendsRe).
		WithArgs("viewer", sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user1_id", "user2_id"}))

	vis, err := ResolveProfileVisibilityBatch(db, "viewer", []string{"target"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !vis["target"].Filter {
		t.Fatal("expected a private non-friend profile to be filtered")
	}
	if !vis["target"].HideAvatar {
		t.Fatal("expected private_hide_avatar to hide the avatar")
	}
}

func TestResolveProfileVisibilityBatch_PrivateFriend(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(batchSettingsRows().AddRow("target", true, true, true, true, "public", false, []byte("{}"), false, false))
	mock.ExpectQuery(batchFriendsRe).
		WithArgs("viewer", sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user1_id", "user2_id"}).AddRow("target", "viewer"))

	vis, err := ResolveProfileVisibilityBatch(db, "viewer", []string{"target"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !isPublicVisibility(vis["target"]) {
		t.Fatalf("expected a mutual friend to see a private profile in full, got %+v", vis["target"])
	}
	// The friend branch must still carry the resolved config, otherwise a
	// friends-only audience would evaluate against a zero Config and strip the
	// very fields the friend is allowed to see.
	if !vis["target"].IsFriend {
		t.Fatal("expected the target to be marked as a friend")
	}
	if !vis["target"].AllowsFor(vis["target"].Config.ProfileVisibility, "viewer", "target") {
		t.Fatalf("a friend must pass the profile audience, got %+v", vis["target"])
	}
}

func TestResolveProfileVisibilityBatch_AnonymousPrivateHidesAvatar(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(batchSettingsRows().AddRow("target", true, true, false, true, "public", false, []byte("{}"), false, false))
	// An anonymous viewer is never a friend → no friendships read expected.

	vis, err := ResolveProfileVisibilityBatch(db, "", []string{"target"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !vis["target"].Filter || !vis["target"].HideAvatar {
		t.Fatalf("expected anonymous private profile filtered with avatar hidden, got %+v", vis["target"])
	}
}

func TestResolveProfileVisibilityBatch_PublicHideStats(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(batchSettingsRows().AddRow("t", false, false, true, true, "public", false, []byte("{}"), false, false))
	mock.ExpectQuery(batchFriendsRe).
		WithArgs("viewer", sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user1_id", "user2_id"}))

	vis, err := ResolveProfileVisibilityBatch(db, "viewer", []string{"t"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if vis["t"].Filter {
		t.Fatal("a public profile must not be fully filtered")
	}
	if !vis["t"].HideStats || vis["t"].HideAvatar {
		t.Fatalf("expected only hide_stats, got %+v", vis["t"])
	}
}

func TestResolveProfileVisibilityBatch_PublicToggleExemptsFriend(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(batchSettingsRows().AddRow("t", false, false, true, true, "public", false, []byte("{}"), false, false))
	mock.ExpectQuery(batchFriendsRe).
		WithArgs("viewer", sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user1_id", "user2_id"}).AddRow("t", "viewer"))

	vis, err := ResolveProfileVisibilityBatch(db, "viewer", []string{"t"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !isPublicVisibility(vis["t"]) {
		t.Fatalf("expected a mutual friend to bypass the public toggle, got %+v", vis["t"])
	}
}

func TestResolveProfileVisibilityBatch_OwnerSkipsFriendQuery(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(batchSettingsRows().AddRow("u1", true, true, true, true, "public", false, []byte("{}"), false, false))
	// Owner → no friendships read expected.

	vis, err := ResolveProfileVisibilityBatch(db, "u1", []string{"u1"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !isPublicVisibility(vis["u1"]) {
		t.Fatalf("expected the owner to see their own private profile in full, got %+v", vis["u1"])
	}
}

// TestResolveProfileVisibilityBatch_DedupesAndBatches is the regression guard
// for the N+1: many targets (with duplicates) must still issue exactly one
// privacy_settings read, carrying the deduplicated id set.
func TestResolveProfileVisibilityBatch_DedupesAndBatches(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(pq.Array([]string{"a", "b"}), "").
		WillReturnRows(batchSettingsRows())

	vis, err := ResolveProfileVisibilityBatch(db, "", []string{"a", "b", "a", "b", ""})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(vis) != 2 {
		t.Fatalf("expected 2 resolved targets, got %d", len(vis))
	}
}

func TestResolveProfileVisibilityBatch_EmptyTargetsIssuesNoQuery(t *testing.T) {
	db, _ := newMock(t)

	vis, err := ResolveProfileVisibilityBatch(db, "viewer", nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(vis) != 0 {
		t.Fatalf("expected no visibility entries, got %+v", vis)
	}
}

func TestResolveProfileVisibilityBatch_NilDB(t *testing.T) {
	if _, err := ResolveProfileVisibilityBatch(nil, "viewer", []string{"t"}); err == nil {
		t.Fatal("expected an error for a nil db")
	}
}

func TestResolveProfileVisibilityBatch_SettingsError(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnError(errors.New("boom"))

	if _, err := ResolveProfileVisibilityBatch(db, "viewer", []string{"t"}); err == nil {
		t.Fatal("expected the settings read error to propagate")
	}
}

func TestResolveProfileVisibilityBatch_FriendsError(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(batchSettingsRows().AddRow("t", true, false, false, true, "public", false, []byte("{}"), false, false))
	mock.ExpectQuery(batchFriendsRe).
		WithArgs("viewer", sqlmock.AnyArg()).
		WillReturnError(errors.New("boom"))

	if _, err := ResolveProfileVisibilityBatch(db, "viewer", []string{"t"}); err == nil {
		t.Fatal("expected the friendships read error to propagate")
	}
}

// ─────────────────── Block semantics ───────────────────

func TestBlockedBy_TrueAndSelfExempt(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(blockedQueryRe).
		WithArgs("blocker", "viewer").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	blocked, err := BlockedBy(db, "blocker", "viewer")
	if err != nil || !blocked {
		t.Fatalf("expected a block, got %v / %v", blocked, err)
	}

	// A self-pair can never be a block and must not hit the database.
	blocked, err = BlockedBy(db, "same", "same")
	if err != nil || blocked {
		t.Fatalf("self must never be blocked, got %v / %v", blocked, err)
	}
}

func TestResolveProfileVisibilityBatch_BlockedByTarget(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(batchSettingsRows().
			AddRow("target", false, false, false, true, "public", false, []byte("{}"), true, false))
	// Blocked viewers never trigger the friendship read.

	vis, err := ResolveProfileVisibilityBatch(db, "viewer", []string{"target"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	got := vis["target"]
	if !got.Blocked || !got.Filter || !got.HideAvatar || !got.HideStats {
		t.Fatalf("a block must hide everything, got %+v", got)
	}
	if got.BlockedByMe {
		t.Fatal("BlockedByMe must stay false for the blocked side")
	}
}

func TestResolveProfileVisibilityBatch_ViewerBlockedTarget(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(batchSettingsRows().
			AddRow("target", false, false, false, true, "public", false, []byte("{}"), false, true))

	vis, err := ResolveProfileVisibilityBatch(db, "viewer", []string{"target"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	got := vis["target"]
	if !got.BlockedByMe {
		t.Fatalf("expected BlockedByMe, got %+v", got)
	}
	if got.Blocked || got.Filter || got.HideAvatar || got.HideStats {
		t.Fatalf("the blocker must still see everything, got %+v", got)
	}
}

func TestHiddenPresenceIDs(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(`SELECT blocker_id::text FROM user_blocks`).
		WithArgs("viewer", sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"blocker_id"}).AddRow("a"))

	hidden, err := HiddenPresenceIDs(db, "viewer", []string{"a", "b"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !hidden["a"] || hidden["b"] {
		t.Fatalf("unexpected hidden set: %+v", hidden)
	}

	// A guest can never be blocked → no query.
	if hidden, err := HiddenPresenceIDs(db, "", []string{"a"}); err != nil || len(hidden) != 0 {
		t.Fatalf("guests must have no hidden presence: %+v / %v", hidden, err)
	}
}

func TestWallVisibilityClause_ExcludesBlockerWall(t *testing.T) {
	clause := WallVisibilityClause("p.user_id", "ps", "$2")
	if !strings.Contains(clause, "NOT EXISTS (SELECT 1 FROM user_blocks b") {
		t.Fatalf("wall clause must exclude a blocker's wall, got: %s", clause)
	}
}

// ─────────────────── Content/privacy batch helpers ───────────────────

func TestContentHiddenIDs_PublicPrivateAndBlocked(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(sqlmock.AnyArg(), "viewer").
		WillReturnRows(batchSettingsRows().
			AddRow("pub", false, false, false, true, "public", false, []byte("{}"), false, false).
			AddRow("priv", false, false, false, true, "custom", false, []byte(`{"threads_visibility":"friends"}`), false, false).
			AddRow("blocked", false, false, false, true, "public", false, []byte("{}"), true, false))
	mock.ExpectQuery(batchFriendsRe).
		WithArgs("viewer", sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user1_id", "user2_id"}))

	hidden, err := ContentHiddenIDs(db, "viewer", []string{"pub", "priv", "blocked"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if hidden["pub"] {
		t.Error("public author must stay visible")
	}
	if !hidden["priv"] {
		t.Error("threads_visibility=friends must be hidden from a non-friend")
	}
	if !hidden["blocked"] {
		t.Error("an author who blocked the viewer must be hidden")
	}
}

func TestContentHiddenIDs_OwnerAlwaysVisible(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(batchSettingsRe).
		WithArgs(sqlmock.AnyArg(), "u1").
		WillReturnRows(batchSettingsRows().
			AddRow("u1", false, false, false, true, "custom", false, []byte(`{"threads_visibility":"friends"}`), false, false))
	// Owner → no friendship query.

	hidden, err := ContentHiddenIDs(db, "u1", []string{"u1"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if hidden["u1"] {
		t.Fatal("the owner must always see their own content")
	}
}

func TestStripHiddenPresence_ShowOnlineStatus(t *testing.T) {
	db, mock := newMock(t)
	mock.ExpectQuery(`SELECT u\.id::text, COALESCE\(ps\.private_profile, false\),\s*COALESCE\(ps\.private_hide_avatar, false\), COALESCE\(ps\.private_hide_stats, false\),\s*COALESCE\(ps\.show_online_status, true\)`).
		WithArgs(sqlmock.AnyArg(), "viewer").
		WillReturnRows(sqlmock.NewRows([]string{"id", "private_profile", "private_hide_avatar", "private_hide_stats", "show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me"}).
			AddRow("on", false, false, false, true, "public", false, []byte("{}"), false, false).
			AddRow("off", false, false, false, false, "public", false, []byte(`{"online_visibility":"nobody"}`), false, false))

	on, off := true, true
	if err := StripHiddenPresence(db, "viewer", []string{"on", "off"}, []*bool{&on, &off}); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !on {
		t.Error("show_online_status=true must keep the online flag")
	}
	if off {
		t.Error("show_online_status=false must erase the online flag")
	}
}

// isPublicVisibility reports whether the legacy visibility switches are all
// off (the v2 Config is not comparable because it contains a map).
func isPublicVisibility(v ProfileVisibility) bool {
	return !v.Filter && !v.HideAvatar && !v.HideStats && !v.HidePresence &&
		!v.Blocked && !v.BlockedByMe && !v.Config.Anonymous
}
