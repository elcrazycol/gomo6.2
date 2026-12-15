package wall

import (
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
)

// A guest reading a public wall must not receive the avatar of an author
// with private_hide_avatar — on a public profile — while other authors and
// avatarless rows pass through untouched.
func TestStripHiddenAuthorAvatars_GuestHidesPublicToggle(t *testing.T) {
	srv, mock := setupService(t)

	mock.ExpectQuery(`SELECT u.id::text, COALESCE\(ps.private_profile, false\),.*FROM users u`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "private_profile", "private_hide_avatar", "private_hide_stats", "show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me"}).
			AddRow("author-1", false, true, false, true, "public", false, []byte("{}"), false, false))

	rows := []map[string]interface{}{
		{
			"author_id": "author-1",
			"author":    map[string]interface{}{"username": "alice", "avatar_url": "a.png"},
		},
		{
			// Comment rows key the author by user_id instead.
			"user_id": "author-2",
			"author":  map[string]interface{}{"username": "bob", "avatar_url": "b.png"},
		},
		{
			// No avatar — needs no lookup and must not allocate one.
			"author_id": "author-3",
			"author":    map[string]interface{}{"username": "carol"},
		},
	}

	if err := stripHiddenAuthorAvatars(srv.db, "", rows); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if av := rows[0]["author"].(map[string]interface{})["avatar_url"]; av != nil {
		t.Fatalf("expected hidden author avatar stripped, got %v", av)
	}
	if av := rows[1]["author"].(map[string]interface{})["avatar_url"]; av != "b.png" {
		t.Fatalf("expected visible comment author avatar kept, got %v", av)
	}
	if _, ok := rows[2]["author"].(map[string]interface{})["avatar_url"]; ok {
		t.Fatal("expected avatarless row to stay avatarless")
	}
}

// An author in anonymous mode is rendered as «anon» with no avatar/public id,
// while the regular author on the same page is untouched — and no extra query
// is issued (the flag rides in the author JSON).
func TestStripHiddenAuthorAvatars_AnonymousAuthorRedacted(t *testing.T) {
	srv, mock := setupService(t)
	// The regular author still carries an avatar, so the hide-avatar batch runs
	// for them; the anonymous one is redacted from the embedded flag.
	mock.ExpectQuery(`SELECT u.id::text, COALESCE\(ps.private_profile, false\),.*FROM users u`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "private_profile", "private_hide_avatar", "private_hide_stats", "show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me"}))

	rows := []map[string]interface{}{
		{
			"author_id": "anon-1",
			"author": map[string]interface{}{
				"username": "alice", "display_name": "Alice", "public_id": float64(42),
				"avatar_url": "a.png", "anonymous_mode": true,
			},
		},
		{
			"user_id": "bob-1",
			"author":  map[string]interface{}{"username": "bob", "avatar_url": "b.png"},
		},
	}

	if err := stripHiddenAuthorAvatars(srv.db, "viewer", rows); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	anon := rows[0]["author"].(map[string]interface{})
	if anon["username"] != "anon" || anon["avatar_url"] != nil || anon["public_id"] != nil {
		t.Fatalf("expected the anonymous author to be redacted, got %+v", anon)
	}
	if _, leaked := anon["anonymous_mode"]; leaked {
		t.Fatal("the internal anonymous_mode flag must not reach the client")
	}
	if bob := rows[1]["author"].(map[string]interface{}); bob["username"] != "bob" || bob["avatar_url"] != "b.png" {
		t.Fatalf("expected the regular author untouched, got %+v", bob)
	}
}

// The owner still sees their own identity on their own wall post.
func TestStripHiddenAuthorAvatars_AnonymousOwnerKeepsIdentity(t *testing.T) {
	srv, _ := setupService(t)

	rows := []map[string]interface{}{
		{
			"author_id": "me",
			"author":    map[string]interface{}{"username": "alice", "anonymous_mode": true},
		},
	}
	if err := stripHiddenAuthorAvatars(srv.db, "me", rows); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if got := rows[0]["author"].(map[string]interface{})["username"]; got != "alice" {
		t.Fatalf("the owner must keep their identity, got %v", got)
	}
}
