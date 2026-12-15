package privacy

import (
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
)

// expectVisibilitySettings expects the batched privacy_settings read used by
// HiddenAvatarIDs, returning one row per given (id, private, hideAvatar,
// hideStats) tuple.
func expectVisibilitySettings(mock sqlmock.Sqlmock, rows ...[4]interface{}) {
	set := sqlmock.NewRows([]string{"user_id", "private_profile", "private_hide_avatar", "private_hide_stats", "show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me"})
	for _, r := range rows {
		set.AddRow(r[0], r[1], r[2], r[3], true, "public", false, []byte("{}"), false, false)
	}
	mock.ExpectQuery(`SELECT u.id::text, COALESCE\(ps.private_profile, false\),.*FROM users u`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(set)
}

func expectVisibilityFriends(mock sqlmock.Sqlmock, pairs ...[2]string) {
	set := sqlmock.NewRows([]string{"user1_id", "user2_id"})
	for _, p := range pairs {
		set.AddRow(p[0], p[1])
	}
	mock.ExpectQuery(`SELECT user1_id::text, user2_id::text FROM friendships`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(set)
}

// A guest viewing a PUBLIC profile with private_hide_avatar must not receive
// the avatar — this is the exact production case (admin hid avatar + stats).
func TestHiddenAvatarIDs_PublicHideAvatarGuestHidden(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()

	expectVisibilitySettings(mock, [4]interface{}{"author-1", false, true, false})

	hidden, err := HiddenAvatarIDs(db, "", []string{"author-1"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !hidden["author-1"] {
		t.Fatal("expected avatar hidden from guest on public+hide_avatar profile")
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

// A non-friend signed-in viewer is treated like a guest for the toggle.
func TestHiddenAvatarIDs_PublicHideAvatarStrangerHidden(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()

	expectVisibilitySettings(mock, [4]interface{}{"author-1", false, true, false})
	expectVisibilityFriends(mock) // no friendship

	hidden, err := HiddenAvatarIDs(db, "viewer-1", []string{"author-1"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !hidden["author-1"] {
		t.Fatal("expected avatar hidden from non-friend on public+hide_avatar profile")
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

// Mutual friends and the author always see the avatar, even with the toggle.
func TestHiddenAvatarIDs_FriendAndOwnerExempt(t *testing.T) {
	cases := []struct {
		name   string
		viewer string
		friend bool
	}{
		{"owner sees own avatar", "author-1", false},
		{"mutual friend sees avatar", "viewer-1", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db, mock, err := sqlmock.New()
			if err != nil {
				t.Fatalf("sqlmock: %v", err)
			}
			defer db.Close()

			expectVisibilitySettings(mock, [4]interface{}{"author-1", false, true, false})
			if tc.viewer != "author-1" {
				if tc.friend {
					expectVisibilityFriends(mock, [2]string{"viewer-1", "author-1"})
				} else {
					expectVisibilityFriends(mock)
				}
			}

			hidden, err := HiddenAvatarIDs(db, tc.viewer, []string{"author-1"})
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if hidden["author-1"] {
				t.Fatalf("expected avatar visible to %s", tc.viewer)
			}
			if err := mock.ExpectationsWereMet(); err != nil {
				t.Fatal(err)
			}
		})
	}
}

// Without the toggle nothing is hidden, and no friendships read is needed.
func TestHiddenAvatarIDs_NoToggleNoQueries(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()

	expectVisibilitySettings(mock, [4]interface{}{"author-1", false, false, false})

	hidden, err := HiddenAvatarIDs(db, "viewer-1", []string{"author-1"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(hidden) != 0 {
		t.Fatalf("expected nothing hidden, got %v", hidden)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

// StripHiddenAvatars nils parallel avatar entries for hidden authors only.
func TestStripHiddenAvatars_ParallelSlices(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()

	expectVisibilitySettings(mock,
		[4]interface{}{"a-hidden", false, true, false},
		[4]interface{}{"a-open", false, false, false},
	)

	ids := []string{"a-hidden", "a-open", "a-noavatar"}
	hidden := "H"
	open := "O"
	avatars := []*string{&hidden, &open, nil}

	if err := StripHiddenAvatars(db, "", ids, avatars); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if avatars[0] != nil {
		t.Fatal("expected hidden author's avatar to be nilled")
	}
	if avatars[1] == nil || *avatars[1] != "O" {
		t.Fatal("expected open author's avatar to survive")
	}
	if avatars[2] != nil {
		t.Fatal("expected nil avatar to stay nil")
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

// ─── Public avatar (avatar hidden → stand-in) ───────────────────────────────

// A viewer the avatar is hidden from gets the owner's public avatar instead of
// nothing — that is the whole point of the "public avatar" setting.
func TestAvatarFor_HiddenAvatarServesPublicAvatar(t *testing.T) {
	real := "author-1/real.png"
	vis := ProfileVisibility{HideAvatar: true, Config: Config{
		AvatarVisibility: AudienceFriends,
		PublicAvatarURL:  "author-1/public.png",
	}}

	got := vis.AvatarFor("stranger", "author-1", &real)
	if got == nil || *got != "author-1/public.png" {
		t.Fatalf("expected the public avatar, got %v", got)
	}
}

// Without a public avatar the old behaviour stands: nothing is shown.
func TestAvatarFor_HiddenAvatarWithoutFallbackIsNil(t *testing.T) {
	real := "author-1/real.png"
	vis := ProfileVisibility{HideAvatar: true, Config: Config{AvatarVisibility: AudienceNobody}}

	if got := vis.AvatarFor("stranger", "author-1", &real); got != nil {
		t.Fatalf("expected nil, got %v", *got)
	}
}

// The avatar audience (v2) without the legacy flag behaves the same way.
func TestAvatarFor_AvatarAudienceHides(t *testing.T) {
	real := "author-1/real.png"
	vis := ProfileVisibility{Config: Config{
		AvatarVisibility: AudienceNobody,
		PublicAvatarURL:  "author-1/public.png",
	}}

	if got := vis.AvatarFor("", "author-1", &real); got == nil || *got != "author-1/public.png" {
		t.Fatalf("expected the public avatar, got %v", got)
	}
}

// Identity-level hiding (a block, anonymous mode) must not fall back to a
// face — the content is not allowed to link back to a person the owner hid
// entirely.
func TestAvatarFor_IdentityHidingHasNoFallback(t *testing.T) {
	real := "author-1/real.png"
	cases := map[string]ProfileVisibility{
		"blocked":   {Blocked: true, HideAvatar: true, Config: Config{PublicAvatarURL: "author-1/public.png"}},
		"anonymous": {Config: Config{Anonymous: true, PublicAvatarURL: "author-1/public.png"}},
	}
	for name, vis := range cases {
		t.Run(name, func(t *testing.T) {
			if got := vis.AvatarFor("stranger", "author-1", &real); got != nil {
				t.Fatalf("expected nil, got %v", *got)
			}
		})
	}
}

// A private (filtered) profile still shows the public avatar: the page exists,
// and the owner picked that face for strangers.
func TestAvatarFor_FilteredProfileShowsPublicAvatar(t *testing.T) {
	real := "author-1/real.png"
	vis := ProfileVisibility{Filter: true, HideAvatar: true, Config: Config{
		AvatarVisibility: AudienceFriends,
		PublicAvatarURL:  "author-1/public.png",
	}}

	got := vis.AvatarFor("stranger", "author-1", &real)
	if got == nil || *got != "author-1/public.png" {
		t.Fatalf("expected the public avatar, got %v", got)
	}
}

// The owner always sees their own avatar, and a permitted viewer sees it too.
func TestAvatarFor_VisibleToOwnerAndAllowedAudience(t *testing.T) {
	real := "author-1/real.png"
	vis := ProfileVisibility{HideAvatar: true, Config: Config{
		AvatarVisibility: AudienceFriends,
		PublicAvatarURL:  "author-1/public.png",
	}}

	if got := vis.AvatarFor("author-1", "author-1", &real); got == nil || *got != real {
		t.Fatalf("owner must see the real avatar, got %v", got)
	}

	friend := vis
	friend.HideAvatar = false
	friend.IsFriend = true
	if got := friend.AvatarFor("friend-1", "author-1", &real); got == nil || *got != real {
		t.Fatalf("mutual friend must see the real avatar, got %v", got)
	}
}

// The fallback is media served to other browsers: an external URL written
// through the generic CRUD must never be used.
func TestPublicAvatar_RejectsExternalURL(t *testing.T) {
	vis := ProfileVisibility{Config: Config{PublicAvatarURL: "https://evil.example/track.gif"}}
	if got := vis.PublicAvatar(); got != nil {
		t.Fatalf("expected the external URL to be dropped, got %q", *got)
	}
}

// StripHiddenAvatars swaps in the public avatar rather than nil.
func TestStripHiddenAvatars_ServesPublicAvatar(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()

	set := sqlmock.NewRows([]string{"user_id", "private_profile", "private_hide_avatar", "private_hide_stats", "show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me"})
	set.AddRow("a-hidden", false, true, false, true, "public", false,
		[]byte(`{"avatar_visibility":"friends","public_avatar_url":"a-hidden/public.png"}`), false, false)
	mock.ExpectQuery(`SELECT u.id::text, COALESCE\(ps.private_profile, false\),.*FROM users u`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(set)

	hidden := "a-hidden/real.png"
	avatars := []*string{&hidden}
	if err := StripHiddenAvatars(db, "", []string{"a-hidden"}, avatars); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if avatars[0] == nil || *avatars[0] != "a-hidden/public.png" {
		t.Fatalf("expected the public avatar, got %v", avatars[0])
	}
}
