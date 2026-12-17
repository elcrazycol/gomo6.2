package handlers

import (
	"database/sql/driver"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/gomo6/backend/internal/testutil"
)

const (
	mentionBobID     = "10000000-0000-0000-0000-000000000001"
	mentionDemoID    = "10000000-0000-0000-0000-000000000002"
	mentionCarolID   = "10000000-0000-0000-0000-000000000003"
	mentionAliceID   = "10000000-0000-0000-0000-000000000004"
	mentionViewerID  = "10000000-0000-0000-0000-000000000099"
	mentionTestQ     = "bob"
	mentionUsersSQL  = `FROM users u\s+WHERE COALESCE\(u\.is_service`
	mentionPrivSQL   = `LEFT JOIN privacy_settings`
	mentionFriendSQL = `FROM friendships`
)

func setupMentionsHandler(t *testing.T) (*ProfilesHandler, sqlmock.Sqlmock) {
	t.Helper()
	gin.SetMode(gin.TestMode)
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
	return NewProfilesHandler(db), mock
}

func mentionCandidateRows() *sqlmock.Rows {
	return sqlmock.NewRows([]string{"id", "public_id", "username", "display_name", "avatar_url"})
}

func expectMentionPrivacy(mock sqlmock.Sqlmock) *sqlmock.Rows {
	rows := sqlmock.NewRows([]string{
		"user_id", "private_profile", "private_hide_avatar", "private_hide_stats",
		"show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me",
	})
	mock.ExpectQuery(mentionPrivSQL).WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).WillReturnRows(rows)
	return rows
}

func privacyRow(id string, visibilityJSON string) []driver.Value {
	return []driver.Value{id, false, false, false, true, "custom", false, []byte(visibilityJSON), false, false}
}

func decodeMentionProfiles(t *testing.T, body []byte) []MentionProfile {
	t.Helper()
	var payload struct {
		Success bool             `json:"success"`
		Data    []MentionProfile `json:"data"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatalf("decode response: %v\n%s", err, body)
	}
	if !payload.Success {
		t.Fatalf("response not successful: %s", body)
	}
	return payload.Data
}

func TestMentionSearchVisible(t *testing.T) {
	candidate := mentionCandidate{id: mentionBobID, username: "bob", publicID: 3, publicValid: true}
	viewer := mentionViewerID

	open := privacy.ProfileVisibility{Config: privacy.DefaultConfig()}
	if !mentionSearchVisible(open, viewer, candidate, 0, false) {
		t.Fatal("public profile should be mention-searchable")
	}

	blocked := open
	blocked.Blocked = true
	if mentionSearchVisible(blocked, viewer, candidate, 0, false) {
		t.Fatal("blocked profile must not be suggested")
	}

	anonymous := open
	anonymous.Config.Anonymous = true
	if mentionSearchVisible(anonymous, viewer, candidate, 0, false) {
		t.Fatal("anonymous profile must not be suggested")
	}

	privateProfile := open
	privateProfile.Config.ProfileVisibility = privacy.AudienceFriends
	if mentionSearchVisible(privateProfile, viewer, candidate, 0, false) {
		t.Fatal("private profile must not be suggested to a non-friend")
	}

	friendView := privateProfile
	friendView.IsFriend = true
	if !mentionSearchVisible(friendView, viewer, candidate, 0, false) {
		t.Fatal("mutual friend should see a friends-only profile in suggestions")
	}

	mentionsClosed := open
	mentionsClosed.Config.MentionsPolicy = privacy.AudienceNobody
	if mentionSearchVisible(mentionsClosed, viewer, candidate, 0, false) {
		t.Fatal("mentions_policy=nobody must hide the user from suggestions")
	}

	searchOff := open
	searchOff.Config.SearchUsers = false
	if mentionSearchVisible(searchOff, viewer, candidate, 0, false) {
		t.Fatal("search_users=false must hide the user from suggestions")
	}
	// The owner can always find itself even with search flags off.
	if !mentionSearchVisible(searchOff, mentionBobID, candidate, 0, false) {
		t.Fatal("owner must still see itself in the mention autocomplete")
	}

	byNameOff := open
	byNameOff.Config.SearchByUsername = false
	if mentionSearchVisible(byNameOff, viewer, candidate, 0, false) {
		t.Fatal("search_by_username=false must hide a handle lookup")
	}
	// Numeric query matching the public id falls under search_by_public_id.
	byPublicIDOn := byNameOff
	byPublicIDOn.Config.SearchByPublicID = true
	if !mentionSearchVisible(byPublicIDOn, viewer, candidate, 3, true) {
		t.Fatal("numeric query matching public_id should honor search_by_public_id")
	}
}

func TestSearchMentionUsers_FiltersAndResolvesPrivacy(t *testing.T) {
	h, mock := setupMentionsHandler(t)

	rows := mentionCandidateRows()
	rows.AddRow(mentionBobID, 3, "bob", "Bob", "bob/real.webp")
	rows.AddRow(mentionDemoID, 4, "demo", "Demo", "demo/real.webp")
	rows.AddRow(mentionCarolID, 5, "carol", "Carol", "carol/real.webp")
	// $1 contains, $2 prefix, $3 q, $4 numeric id sentinel, $5 limit.
	mock.ExpectQuery(mentionUsersSQL).
		WithArgs("%bob%", "bob%", "bob", int64(-1), 32).
		WillReturnRows(rows)

	priv := expectMentionPrivacy(mock)
	// Avatar hidden by audience: the owner's public avatar must be served.
	priv.AddRow(privacyRow(mentionBobID, `{"avatar_visibility":"friends","public_avatar_url":"bob/public.webp"}`)...)
	// Friends-only profile: guest cannot open it -> filtered from suggestions.
	priv.AddRow(privacyRow(mentionDemoID, `{"profile_visibility":"friends"}`)...)
	// User opted out of user search entirely.
	priv.AddRow(privacyRow(mentionCarolID, `{"search_users":false}`)...)

	c, w := testutil.NewGETContext("/api/v1/profiles/search", map[string]string{"q": mentionTestQ, "limit": "8"})
	h.SearchMentionUsers(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	got := decodeMentionProfiles(t, w.Body.Bytes())
	if len(got) != 1 {
		t.Fatalf("expected only bob, got %+v", got)
	}
	if got[0].ID != mentionBobID || got[0].Username != "bob" || got[0].PublicID == nil || *got[0].PublicID != 3 {
		t.Fatalf("unexpected profile: %+v", got[0])
	}
	if got[0].AvatarURL == nil || *got[0].AvatarURL != "bob/public.webp" {
		t.Fatalf("expected public avatar fallback, got %v", got[0].AvatarURL)
	}
}

func TestGetMentionProfiles_ResolvesAvatarsAndHidesRestricted(t *testing.T) {
	h, mock := setupMentionsHandler(t)

	rows := mentionCandidateRows()
	rows.AddRow(mentionBobID, 3, "bob", "Bob", "bob/real.webp")
	rows.AddRow(mentionDemoID, 4, "demo", "Demo", "demo/real.webp")
	rows.AddRow(mentionAliceID, 2, "alice", "Alice", "alice/real.webp")
	mock.ExpectQuery(`FROM users u\s+WHERE LOWER\(u\.username\) = ANY`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(rows)

	priv := expectMentionPrivacy(mock)
	priv.AddRow(privacyRow(mentionBobID, `{}`)...)
	// profile_visibility=nobody makes the profile absent to a non-owner.
	priv.AddRow(privacyRow(mentionDemoID, `{"profile_visibility":"nobody","avatar_visibility":"everyone"}`)...)
	// Hidden avatar with a public stand-in must return the stand-in.
	priv.AddRow(privacyRow(mentionAliceID, `{"avatar_visibility":"friends","public_avatar_url":"alice/public.webp"}`)...)

	c, w := testutil.NewGETContext("/api/v1/profiles/mentions", map[string]string{
		"usernames": "bob,demo,alice,missing",
	})
	h.GetMentionProfiles(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	got := decodeMentionProfiles(t, w.Body.Bytes())
	if len(got) != 3 {
		t.Fatalf("expected 3 resolved profiles, got %+v", got)
	}
	byID := map[string]MentionProfile{}
	for _, p := range got {
		byID[p.ID] = p
	}

	bob := byID[mentionBobID]
	if bob.Hidden || bob.AvatarURL == nil || *bob.AvatarURL != "bob/real.webp" || bob.PublicID == nil || *bob.PublicID != 3 {
		t.Fatalf("unexpected bob projection: %+v", bob)
	}

	demo := byID[mentionDemoID]
	if !demo.Hidden || demo.AvatarURL != nil || demo.PublicID != nil || demo.DisplayName != nil {
		t.Fatalf("nobody profile must be hidden with no avatar/public id/display name: %+v", demo)
	}

	alice := byID[mentionAliceID]
	if alice.Hidden {
		t.Fatalf("public-avatar stand-in profile must stay linkable: %+v", alice)
	}
	if alice.AvatarURL == nil || *alice.AvatarURL != "alice/public.webp" {
		t.Fatalf("expected alice public avatar stand-in, got %v", alice.AvatarURL)
	}
}

func TestGetMentionProfiles_EmptyParams(t *testing.T) {
	h, _ := setupMentionsHandler(t)
	c, w := testutil.NewGETContext("/api/v1/profiles/mentions", nil)
	h.GetMentionProfiles(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	if got := decodeMentionProfiles(t, w.Body.Bytes()); len(got) != 0 {
		t.Fatalf("expected empty result, got %+v", got)
	}
}

func TestSearchMentionUsers_EmptyQueryReturnsRecentPublic(t *testing.T) {
	h, mock := setupMentionsHandler(t)
	rows := mentionCandidateRows()
	rows.AddRow(mentionBobID, 3, "bob", "Bob", "bob/real.webp")
	mock.ExpectQuery(`FROM users u\s+WHERE COALESCE\(u\.is_service, false\) = false\s+AND COALESCE\(u\.is_remote, false\) = false\s+ORDER BY`).
		WithArgs(20).
		WillReturnRows(rows)
	priv := expectMentionPrivacy(mock)
	priv.AddRow(privacyRow(mentionBobID, `{}`)...)

	c, w := testutil.NewGETContextWithClaims(
		"/api/v1/profiles/search",
		map[string]string{"q": "", "limit": "5"},
		&auth.Claims{UserID: mentionViewerID},
	)
	h.SearchMentionUsers(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	got := decodeMentionProfiles(t, w.Body.Bytes())
	if len(got) != 1 || got[0].Username != "bob" {
		t.Fatalf("unexpected empty-query results: %+v", got)
	}
}
