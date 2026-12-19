package handlers

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/gomo6/backend/internal/profiles"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/alicebob/miniredis/v2"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/notifications"
	"github.com/redis/go-redis/v9"
)

// setupFriendsHandler creates a FriendsHandler with a mock DB (redis/hub = nil so
// cache invalidation and websocket pushes are skipped).
func setupFriendsHandler(t *testing.T) (*FriendsHandler, sqlmock.Sqlmock) {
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
	h := NewFriendsHandler(db)
	h.SetNotifier(notifications.New(db, nil, nil, nil))
	return h, mock
}

// notificationInsertRow builds the RETURNING row expected by CreateNotification.
func notificationInsertRow(id string) *sqlmock.Rows {
	return sqlmock.NewRows([]string{
		"id", "user_id", "type", "title", "message",
		"related_thread_id", "related_post_id", "related_user_id",
		"related_wall_post_id", "related_wall_comment_id", "related_wall_user_id",
		"related_wall_post_ids", "is_read", "created_at", "group_count", "params",
	}).AddRow(id, "u-receiver", "new_subscriber", "", "", nil, nil, "u-sender", nil, nil, nil, "[]", false, "2024-01-01T00:00:00Z", 1, []byte("{}"))
}

const (
	friendSender   = "550e8400-e29b-41d4-a716-446655440000"
	friendReceiver = "550e8400-e29b-41d4-a716-446655440001"
	friendRequest  = "550e8400-e29b-41d4-a716-446655440002"
)

func privacyConfigRowsWith(raw string) *sqlmock.Rows {
	return sqlmock.NewRows([]string{
		"preset", "anonymous_mode", "visibility", "show_online_status",
		"private_profile", "private_hide_avatar", "private_hide_wall",
		"private_hide_threads", "private_hide_stats", "private_hide_friends",
		"private_hide_gifts", "private_hide_achievements",
	}).AddRow("custom", false, []byte(raw), true,
		false, false, false, false, false, false, false, false)
}

// friendsPrivacyConfigRows is a legacy private row whose friends visibility is
// inherited as friends-only (hidden from non-friends).
func friendsPrivacyConfigRows() *sqlmock.Rows {
	return sqlmock.NewRows([]string{
		"preset", "anonymous_mode", "visibility", "show_online_status",
		"private_profile", "private_hide_avatar", "private_hide_wall",
		"private_hide_threads", "private_hide_stats", "private_hide_friends",
		"private_hide_gifts", "private_hide_achievements",
	}).AddRow("custom", false, []byte("{}"), true,
		true, false, false, false, false, true, false, false)
}

func expectNotBlocked(mock sqlmock.Sqlmock) {
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM user_blocks`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
}

// ── Follow ───────────────────────────────────────────────────────────────────

func TestFollow_Unauthenticated(t *testing.T) {
	handler, _ := setupFriendsHandler(t)

	c, w := newPOSTContext("/api/v1/follows", nil, nil, nil)
	handler.Follow(c)

	if w.Code != http.StatusUnauthorized {
		t.Errorf("expected 401, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestFollow_InvalidBody(t *testing.T) {
	handler, _ := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	c, w := newPOSTContext("/api/v1/follows", nil, claims, nil)
	handler.Follow(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestFollow_TargetNotFound(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	c, w := newPOSTContext("/api/v1/follows", map[string]string{"user_id": friendReceiver}, claims, nil)
	handler.Follow(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestFollow_ToSelf(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	c, w := newPOSTContext("/api/v1/follows", map[string]string{"user_id": friendSender}, claims, nil)
	handler.Follow(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestFollow_BlockedIsRejected(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM user_blocks`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	c, w := newPOSTContext("/api/v1/follows", map[string]string{"user_id": friendReceiver}, claims, nil)
	handler.Follow(c)

	if w.Code != http.StatusForbidden {
		t.Errorf("expected 403, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestFollow_PolicyNobodyRejects(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	expectNotBlocked(mock)
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\)`).
		WillReturnRows(privacyConfigRowsWith(`{"follows_policy":"nobody"}`))

	c, w := newPOSTContext("/api/v1/follows", map[string]string{"user_id": friendReceiver}, claims, nil)
	handler.Follow(c)

	if w.Code != http.StatusForbidden {
		t.Errorf("expected 403, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestFollow_PolicyFriendsRejectsNonFriend(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	expectNotBlocked(mock)
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\)`).
		WillReturnRows(privacyConfigRowsWith(`{"follows_policy":"friends"}`))
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM friendships`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	c, w := newPOSTContext("/api/v1/follows", map[string]string{"user_id": friendReceiver}, claims, nil)
	handler.Follow(c)

	if w.Code != http.StatusForbidden {
		t.Errorf("expected 403, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestFollow_SuccessDoesNotCreateFriendship(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	expectNotBlocked(mock)
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\)`).WillReturnError(sql.ErrNoRows)
	mock.ExpectBegin()
	mock.ExpectExec(`INSERT INTO subscriptions`).WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()
	mock.ExpectQuery(`SELECT username FROM profiles WHERE id = \$1`).
		WillReturnRows(sqlmock.NewRows([]string{"username"}).AddRow("alice"))
	mock.ExpectQuery(`INSERT INTO notifications`).WillReturnRows(notificationInsertRow("notif-1"))

	c, w := newPOSTContext("/api/v1/follows", map[string]string{"user_id": friendReceiver}, claims, nil)
	handler.Follow(c)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, `"status":"following"`) || !strings.Contains(body, `"following":true`) {
		t.Errorf("expected following status in body, got: %s", body)
	}
	// No INSERT INTO friendships expectation was registered: following never
	// creates a friendship by itself.
}

func TestFollow_AlreadyFollowingIsIdempotentAndSilent(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	expectNotBlocked(mock)
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\)`).WillReturnError(sql.ErrNoRows)
	mock.ExpectBegin()
	mock.ExpectExec(`INSERT INTO subscriptions`).WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectCommit()

	c, w := newPOSTContext("/api/v1/follows", map[string]string{"user_id": friendReceiver}, claims, nil)
	handler.Follow(c)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, `"status":"following"`) {
		t.Errorf("expected following status in body, got: %s", body)
	}
}

// ── Unfollow ─────────────────────────────────────────────────────────────────

func TestUnfollow_InvalidUUID(t *testing.T) {
	handler, _ := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	c, w := newDELETEPContext("/api/v1/follows/not-a-uuid", nil, map[string]string{"userId": "not-a-uuid"})
	c.Set("claims", claims)
	handler.Unfollow(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestUnfollow_Self(t *testing.T) {
	handler, _ := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	c, w := newDELETEPContext("/api/v1/follows/"+friendSender, nil, map[string]string{"userId": friendSender})
	c.Set("claims", claims)
	handler.Unfollow(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestUnfollow_NotSubscribed(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectExec(`DELETE FROM subscriptions`).WillReturnResult(sqlmock.NewResult(0, 0))

	c, w := newDELETEPContext("/api/v1/follows/"+friendReceiver, nil, map[string]string{"userId": friendReceiver})
	c.Set("claims", claims)
	handler.Unfollow(c)

	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestUnfollow_SuccessKeepsFriendship(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	// Only subscriptions are deleted — no DELETE FROM friendships may run.
	mock.ExpectExec(`DELETE FROM subscriptions`).WillReturnResult(sqlmock.NewResult(0, 1))

	c, w := newDELETEPContext("/api/v1/follows/"+friendReceiver, nil, map[string]string{"userId": friendReceiver})
	c.Set("claims", claims)
	handler.Unfollow(c)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, `"status":"unfollowed"`) {
		t.Errorf("expected unfollowed status, got: %s", body)
	}
}

// ── Lists ────────────────────────────────────────────────────────────────────

func TestGetFollowers_Success(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendReceiver}

	mock.ExpectQuery(`JOIN profiles p ON p.id = s.subscriber_id`).WillReturnRows(
		sqlmock.NewRows([]string{"user_id", "username", "public_id", "display_name", "nickname_emoji_id", "avatar_url", "is_online", "is_friend", "created_at"}).
			AddRow(friendSender, "alice", 10, "Alice", nil, nil, false, true, time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)),
	)

	c, w := newGETContextWithClaims("/api/v1/follows/followers", nil, claims)
	handler.GetFollowers(c)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, `"username":"alice"`) || !strings.Contains(body, `"is_friend":true`) {
		t.Errorf("expected follower alice with is_friend in body, got: %s", body)
	}
}

func TestGetFollowers_PrivateProfileHidesList(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	expectNotBlocked(mock)
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\)`).WillReturnRows(friendsPrivacyConfigRows())
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM friendships`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	c, w := newGETContextWithClaims("/api/v1/follows/followers", map[string]string{"user_id": friendReceiver}, claims)
	handler.GetFollowers(c)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, `"data":[]`) {
		t.Errorf("expected empty followers list, got: %s", body)
	}
}

func TestGetFollowers_InvalidUserIDParam(t *testing.T) {
	handler, _ := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	c, w := newGETContextWithClaims("/api/v1/follows/followers", map[string]string{"user_id": "not-a-uuid"}, claims)
	handler.GetFollowers(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestGetFollowers_GuestSeesPublicProfileList(t *testing.T) {
	handler, mock := setupFriendsHandler(t)

	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\)`).WillReturnError(sql.ErrNoRows)
	mock.ExpectQuery(`JOIN profiles p ON p.id = s.subscriber_id`).WillReturnRows(
		sqlmock.NewRows([]string{"user_id", "username", "public_id", "display_name", "nickname_emoji_id", "avatar_url", "is_online", "is_friend", "created_at"}).
			AddRow(friendSender, "alice", 10, "Alice", nil, nil, false, false, time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)),
	)

	c, w := newGETContextWithClaims("/api/v1/follows/followers", map[string]string{"user_id": friendReceiver}, nil)
	handler.GetFollowers(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, `"username":"alice"`) {
		t.Errorf("expected the public follower list for a guest, got: %s", body)
	}
}

func TestGetFollowers_GuestPrivateProfileHidden(t *testing.T) {
	handler, mock := setupFriendsHandler(t)

	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\)`).WillReturnRows(friendsPrivacyConfigRows())

	c, w := newGETContextWithClaims("/api/v1/follows/followers", map[string]string{"user_id": friendReceiver}, nil)
	handler.GetFollowers(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, `"data":[]`) {
		t.Errorf("expected an empty list for a guest on a private profile, got: %s", body)
	}
}

func TestGetFollowers_GuestWithoutUserID(t *testing.T) {
	handler, _ := setupFriendsHandler(t)

	c, w := newGETContextWithClaims("/api/v1/follows/followers", nil, nil)
	handler.GetFollowers(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400 for a guest without user_id, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestGetFollowing_Success(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`JOIN profiles p ON p.id = s.target_id`).WillReturnRows(
		sqlmock.NewRows([]string{"user_id", "username", "public_id", "display_name", "nickname_emoji_id", "avatar_url", "is_online", "is_friend", "created_at"}).
			AddRow(friendReceiver, "bob", 42, "Bob", nil, nil, false, false, time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)),
	)

	c, w := newGETContextWithClaims("/api/v1/follows/following", nil, claims)
	handler.GetFollowing(c)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, `"username":"bob"`) || !strings.Contains(body, `"is_friend":false`) {
		t.Errorf("expected following bob in body, got: %s", body)
	}
}

func TestGetFriends_Success(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`f\.id AS friendship_id`).WillReturnRows(
		sqlmock.NewRows([]string{"friendship_id", "friend_id", "username", "public_id", "display_name", "nickname_emoji_id", "avatar_url", "is_online"}).
			AddRow("fs-1", friendReceiver, "bob", 42, "Bob", nil, nil, false),
	)

	c, w := newGETContextWithClaims("/api/v1/friends", nil, claims)
	handler.GetFriends(c)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, `"username":"bob"`) {
		t.Errorf("expected friend bob in body, got: %s", body)
	}
}

func TestGetFriends_PrivateProfileHidesList(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	expectNotBlocked(mock)
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\)`).WillReturnRows(friendsPrivacyConfigRows())
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM friendships`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	c, w := newGETContextWithClaims("/api/v1/friends", map[string]string{"user_id": friendReceiver}, claims)
	handler.GetFriends(c)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, `"data":[]`) {
		t.Errorf("expected empty friends list, got: %s", body)
	}
}

func TestGetFriends_InvalidUserIDParam(t *testing.T) {
	handler, _ := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	c, w := newGETContextWithClaims("/api/v1/friends", map[string]string{"user_id": "not-a-uuid"}, claims)
	handler.GetFriends(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400, got %d, body: %s", w.Code, w.Body.String())
	}
}

// ── Social counts ────────────────────────────────────────────────────────────

func TestGetSocialCounts_PublicProfile(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	expectNotBlocked(mock)
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\)`).WillReturnError(sql.ErrNoRows)
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM subscriptions WHERE target_id`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(12))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM subscriptions WHERE subscriber_id`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(3))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM friendships`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(5))

	c, w := newGETContextWithClaims("/api/v1/friends/counts", map[string]string{"user_id": friendReceiver}, claims)
	handler.GetSocialCounts(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, `"subscribers":12`) || !strings.Contains(body, `"subscriptions":3`) || !strings.Contains(body, `"friends":5`) {
		t.Errorf("expected all three counts, got: %s", body)
	}
}

func TestGetSocialCounts_HiddenCountersAreNull(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	expectNotBlocked(mock)
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\)`).
		WillReturnRows(privacyConfigRowsWith(`{"counters_visibility":"nobody"}`))

	c, w := newGETContextWithClaims("/api/v1/friends/counts", map[string]string{"user_id": friendReceiver}, claims)
	handler.GetSocialCounts(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, `"subscribers":null`) || !strings.Contains(body, `"subscriptions":null`) || !strings.Contains(body, `"friends":null`) {
		t.Errorf("expected null counts for hidden counters, got: %s", body)
	}
}

func TestGetSocialCounts_CountersEveryoneIgnoresLegacyListAudiences(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	expectNotBlocked(mock)
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\)`).
		WillReturnRows(privacyConfigRowsWith(`{"counters_visibility":"everyone","subscribers_visibility":"friends","subscriptions_visibility":"friends","friends_visibility":"friends"}`))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM subscriptions WHERE target_id`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(2))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM subscriptions WHERE subscriber_id`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(1))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM friendships`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))

	c, w := newGETContextWithClaims("/api/v1/friends/counts", map[string]string{"user_id": friendReceiver}, claims)
	handler.GetSocialCounts(c)

	body := w.Body.String()
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, body)
	}
	if !strings.Contains(body, `"subscribers":2`) || !strings.Contains(body, `"subscriptions":1`) || !strings.Contains(body, `"friends":0`) {
		t.Errorf("expected visible social counters when counters_visibility=everyone, got: %s", body)
	}
}

func TestGetSocialCounts_FriendsAudienceNeedsFriendship(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	expectNotBlocked(mock)
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\)`).
		WillReturnRows(privacyConfigRowsWith(`{"counters_visibility":"friends"}`))
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM friendships`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	c, w := newGETContextWithClaims("/api/v1/friends/counts", map[string]string{"user_id": friendReceiver}, claims)
	handler.GetSocialCounts(c)

	body := w.Body.String()
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, body)
	}
	if !strings.Contains(body, `"friends":null`) || !strings.Contains(body, `"subscribers":null`) {
		t.Errorf("expected hidden counters for a non-friend, got: %s", body)
	}
}

// ── Friend requests ──────────────────────────────────────────────────────────

func TestSendFriendRequest_Success(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	expectNotBlocked(mock)
	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM friendships`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery(`SELECT id, sender_id FROM friend_requests`).WillReturnError(sql.ErrNoRows)
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM friend_requests`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM friend_requests WHERE sender_id`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))
	mock.ExpectQuery(`INSERT INTO friend_requests`).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(friendRequest))
	mock.ExpectCommit()
	mock.ExpectQuery(`SELECT username FROM profiles WHERE id = \$1`).
		WillReturnRows(sqlmock.NewRows([]string{"username"}).AddRow("alice"))
	mock.ExpectQuery(`INSERT INTO notifications`).WillReturnRows(notificationInsertRow("notif-req"))

	c, w := newPOSTContext("/api/v1/friends/requests", map[string]string{"user_id": friendReceiver}, claims, nil)
	handler.SendFriendRequest(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, `"status":"pending"`) || !strings.Contains(body, `"request_id":"`+friendRequest+`"`) {
		t.Errorf("expected pending request id, got: %s", body)
	}
}

func TestSendFriendRequest_BlockedRejected(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM user_blocks`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	c, w := newPOSTContext("/api/v1/friends/requests", map[string]string{"user_id": friendReceiver}, claims, nil)
	handler.SendFriendRequest(c)

	if w.Code != http.StatusForbidden {
		t.Errorf("expected 403, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestSendFriendRequest_SelfRejected(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	c, w := newPOSTContext("/api/v1/friends/requests", map[string]string{"user_id": friendSender}, claims, nil)
	handler.SendFriendRequest(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestSendFriendRequest_AlreadyFriends(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	expectNotBlocked(mock)
	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM friendships`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectRollback()

	c, w := newPOSTContext("/api/v1/friends/requests", map[string]string{"user_id": friendReceiver}, claims, nil)
	handler.SendFriendRequest(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestSendFriendRequest_SamePendingIsIdempotent(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	expectNotBlocked(mock)
	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM friendships`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery(`SELECT id, sender_id FROM friend_requests`).
		WillReturnRows(sqlmock.NewRows([]string{"id", "sender_id"}).AddRow(friendRequest, friendSender))
	mock.ExpectCommit()

	c, w := newPOSTContext("/api/v1/friends/requests", map[string]string{"user_id": friendReceiver}, claims, nil)
	handler.SendFriendRequest(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, `"status":"pending"`) {
		t.Errorf("expected pending, got: %s", body)
	}
}

func TestSendFriendRequest_CrossRequestAutoAccepts(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	expectNotBlocked(mock)
	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM friendships`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	// The target already has a pending request to the caller.
	mock.ExpectQuery(`SELECT id, sender_id FROM friend_requests`).
		WillReturnRows(sqlmock.NewRows([]string{"id", "sender_id"}).AddRow(friendRequest, friendReceiver))
	mock.ExpectExec(`UPDATE friend_requests SET status = 'accepted'`).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`INSERT INTO friendships`).WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()
	mock.ExpectQuery(`SELECT username FROM profiles WHERE id = \$1`).
		WillReturnRows(sqlmock.NewRows([]string{"username"}).AddRow("alice"))
	mock.ExpectQuery(`INSERT INTO notifications`).WillReturnRows(notificationInsertRow("notif-accepted"))

	c, w := newPOSTContext("/api/v1/friends/requests", map[string]string{"user_id": friendReceiver}, claims, nil)
	handler.SendFriendRequest(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, `"status":"friends"`) || !strings.Contains(body, `"became_friends":true`) {
		t.Errorf("expected friends/became_friends, got: %s", body)
	}
}

func TestSendFriendRequest_RejectedCooldown(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	expectNotBlocked(mock)
	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM friendships`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery(`SELECT id, sender_id FROM friend_requests`).WillReturnError(sql.ErrNoRows)
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM friend_requests`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectRollback()

	c, w := newPOSTContext("/api/v1/friends/requests", map[string]string{"user_id": friendReceiver}, claims, nil)
	handler.SendFriendRequest(c)

	if w.Code != http.StatusTooManyRequests {
		t.Errorf("expected 429, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestSendFriendRequest_PendingLimit(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM users WHERE id = \$1\)`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	expectNotBlocked(mock)
	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM friendships`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery(`SELECT id, sender_id FROM friend_requests`).WillReturnError(sql.ErrNoRows)
	mock.ExpectQuery(`SELECT EXISTS\(\s*SELECT 1 FROM friend_requests`).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM friend_requests WHERE sender_id`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(maxPendingFriendRequests))
	mock.ExpectRollback()

	c, w := newPOSTContext("/api/v1/friends/requests", map[string]string{"user_id": friendReceiver}, claims, nil)
	handler.SendFriendRequest(c)

	if w.Code != http.StatusTooManyRequests {
		t.Errorf("expected 429, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestAcceptFriendRequest_Success(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendReceiver}

	mock.ExpectBegin()
	mock.ExpectQuery(`UPDATE friend_requests SET status = 'accepted'`).
		WithArgs(friendRequest, friendReceiver).
		WillReturnRows(sqlmock.NewRows([]string{"sender_id"}).AddRow(friendSender))
	mock.ExpectExec(`INSERT INTO friendships`).
		WithArgs(friendSender, friendReceiver).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()
	mock.ExpectQuery(`SELECT username FROM profiles WHERE id = \$1`).
		WillReturnRows(sqlmock.NewRows([]string{"username"}).AddRow("bob"))
	mock.ExpectQuery(`INSERT INTO notifications`).WillReturnRows(notificationInsertRow("notif-friend"))

	c, w := newPOSTContext("/api/v1/friends/requests/"+friendRequest+"/accept", nil, claims, map[string]string{"id": friendRequest})
	handler.AcceptFriendRequest(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, `"status":"friends"`) {
		t.Errorf("expected friends status, got: %s", body)
	}
	// No subscription INSERT expected: accepting a friendship never follows.
}

func TestAcceptFriendRequest_NotFound(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendReceiver}

	mock.ExpectBegin()
	mock.ExpectQuery(`UPDATE friend_requests SET status = 'accepted'`).WillReturnError(sql.ErrNoRows)
	mock.ExpectRollback()

	c, w := newPOSTContext("/api/v1/friends/requests/"+friendRequest+"/accept", nil, claims, map[string]string{"id": friendRequest})
	handler.AcceptFriendRequest(c)

	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestRejectFriendRequest_SuccessIsSilent(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendReceiver}

	mock.ExpectQuery(`UPDATE friend_requests SET status = 'rejected'`).
		WithArgs(friendRequest, friendReceiver).
		WillReturnRows(sqlmock.NewRows([]string{"sender_id"}).AddRow(friendSender))

	c, w := newPOSTContext("/api/v1/friends/requests/"+friendRequest+"/reject", nil, claims, map[string]string{"id": friendRequest})
	handler.RejectFriendRequest(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, `"status":"rejected"`) {
		t.Errorf("expected rejected status, got: %s", body)
	}
	// No notification expectation: rejection is silent for the sender.
}

func TestCancelFriendRequest_Success(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`DELETE FROM friend_requests`).
		WithArgs(friendRequest, friendSender).
		WillReturnRows(sqlmock.NewRows([]string{"receiver_id"}).AddRow(friendReceiver))

	c, w := newPOSTContext("/api/v1/friends/requests/"+friendRequest, nil, claims, map[string]string{"id": friendRequest})
	handler.CancelFriendRequest(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, `"status":"cancelled"`) {
		t.Errorf("expected cancelled status, got: %s", body)
	}
}

func TestGetFriendRequests_ReturnsIncomingAndOutgoing(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendReceiver}

	mock.ExpectQuery(`JOIN profiles p ON p.id = r.sender_id`).WillReturnRows(
		sqlmock.NewRows([]string{"id", "user_id", "username", "public_id", "display_name", "nickname_emoji_id", "avatar_url", "is_online", "created_at"}).
			AddRow(friendRequest, friendSender, "alice", 10, "Alice", nil, nil, false, time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)),
	)
	mock.ExpectQuery(`JOIN profiles p ON p.id = r.receiver_id`).WillReturnRows(
		sqlmock.NewRows([]string{"id", "user_id", "username", "public_id", "display_name", "nickname_emoji_id", "avatar_url", "is_online", "created_at"}),
	)

	c, w := newGETContextWithClaims("/api/v1/friends/requests", nil, claims)
	handler.GetFriendRequests(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, `"incoming":[{"id":"`+friendRequest+`"`) || !strings.Contains(body, `"username":"alice"`) {
		t.Errorf("expected incoming request from alice, got: %s", body)
	}
	if !strings.Contains(body, `"outgoing":[]`) {
		t.Errorf("expected empty outgoing list, got: %s", body)
	}
}

// ── Remove friend ────────────────────────────────────────────────────────────

func TestRemoveFriend_SuccessDoesNotUnfollow(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectExec(`DELETE FROM friendships`).
		WithArgs(friendSender, friendReceiver).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`DELETE FROM story_close_friends`).
		WithArgs(friendSender, friendReceiver).
		WillReturnResult(sqlmock.NewResult(0, 1))

	c, w := newDELETEPContext("/api/v1/friends/"+friendReceiver, nil, map[string]string{"userId": friendReceiver})
	c.Set("claims", claims)
	handler.RemoveFriend(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, `"status":"removed"`) {
		t.Errorf("expected removed status, got: %s", body)
	}
	// No subscription DELETE expected: removing a friend does not unfollow.
}

func TestRemoveFriend_NotFriends(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectExec(`DELETE FROM friendships`).WillReturnResult(sqlmock.NewResult(0, 0))

	c, w := newDELETEPContext("/api/v1/friends/"+friendReceiver, nil, map[string]string{"userId": friendReceiver})
	c.Set("claims", claims)
	handler.RemoveFriend(c)

	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404, got %d, body: %s", w.Code, w.Body.String())
	}
}

// ── Status ───────────────────────────────────────────────────────────────────

const friendStatusQueryPat = `SELECT\s+EXISTS\(SELECT 1 FROM subscriptions WHERE subscriber_id = \$1 AND target_id = \$2\)`

func TestGetFriendStatus_Self(t *testing.T) {
	handler, _ := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	c, w := newGETContextWithClaims("/api/v1/friends/status/"+friendSender, nil, claims)
	c.Params = append(c.Params, gin.Param{Key: "userId", Value: friendSender})
	handler.GetFriendStatus(c)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", w.Code)
	}
	if body := w.Body.String(); !strings.Contains(body, `"status":"self"`) || !strings.Contains(body, `"friendship":"self"`) {
		t.Errorf("expected self status, got: %s", body)
	}
}

func TestGetFriendStatus_InvalidUUID(t *testing.T) {
	handler, _ := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	c, w := newGETContextWithClaims("/api/v1/friends/status/not-a-uuid", nil, claims)
	c.Params = append(c.Params, gin.Param{Key: "userId", Value: "not-a-uuid"})
	handler.GetFriendStatus(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400, got %d, body: %s", w.Code, w.Body.String())
	}
}

func TestGetFriendStatus_Friends(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(friendStatusQueryPat).
		WillReturnRows(sqlmock.NewRows([]string{"following", "followed_by", "is_friend", "outgoing_id", "incoming_id"}).
			AddRow(true, true, true, "", ""))

	c, w := newGETContextWithClaims("/api/v1/friends/status/"+friendReceiver, nil, claims)
	c.Params = append(c.Params, gin.Param{Key: "userId", Value: friendReceiver})
	handler.GetFriendStatus(c)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", w.Code)
	}
	body := w.Body.String()
	if !strings.Contains(body, `"friendship":"friends"`) || !strings.Contains(body, `"status":"friends"`) {
		t.Errorf("expected friends status, got: %s", body)
	}
}

func TestGetFriendStatus_FollowingIsNotFriendship(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(friendStatusQueryPat).
		WillReturnRows(sqlmock.NewRows([]string{"following", "followed_by", "is_friend", "outgoing_id", "incoming_id"}).
			AddRow(true, true, false, "", ""))

	c, w := newGETContextWithClaims("/api/v1/friends/status/"+friendReceiver, nil, claims)
	c.Params = append(c.Params, gin.Param{Key: "userId", Value: friendReceiver})
	handler.GetFriendStatus(c)

	body := w.Body.String()
	if !strings.Contains(body, `"friendship":"none"`) || !strings.Contains(body, `"following":true`) || !strings.Contains(body, `"followed_by":true`) {
		t.Errorf("expected mutual follow with friendship none, got: %s", body)
	}
}

func TestGetFriendStatus_OutgoingRequest(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(friendStatusQueryPat).
		WillReturnRows(sqlmock.NewRows([]string{"following", "followed_by", "is_friend", "outgoing_id", "incoming_id"}).
			AddRow(false, false, false, friendRequest, ""))

	c, w := newGETContextWithClaims("/api/v1/friends/status/"+friendReceiver, nil, claims)
	c.Params = append(c.Params, gin.Param{Key: "userId", Value: friendReceiver})
	handler.GetFriendStatus(c)

	body := w.Body.String()
	if !strings.Contains(body, `"friendship":"outgoing"`) || !strings.Contains(body, `"request_id":"`+friendRequest+`"`) {
		t.Errorf("expected outgoing request, got: %s", body)
	}
}

func TestGetFriendStatus_IncomingRequest(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(friendStatusQueryPat).
		WillReturnRows(sqlmock.NewRows([]string{"following", "followed_by", "is_friend", "outgoing_id", "incoming_id"}).
			AddRow(false, false, false, "", friendRequest))

	c, w := newGETContextWithClaims("/api/v1/friends/status/"+friendReceiver, nil, claims)
	c.Params = append(c.Params, gin.Param{Key: "userId", Value: friendReceiver})
	handler.GetFriendStatus(c)

	body := w.Body.String()
	if !strings.Contains(body, `"friendship":"incoming"`) || !strings.Contains(body, `"request_id":"`+friendRequest+`"`) {
		t.Errorf("expected incoming request, got: %s", body)
	}
}

func TestGetFriendStatus_None(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(friendStatusQueryPat).
		WillReturnRows(sqlmock.NewRows([]string{"following", "followed_by", "is_friend", "outgoing_id", "incoming_id"}).
			AddRow(false, false, false, "", ""))

	c, w := newGETContextWithClaims("/api/v1/friends/status/"+friendReceiver, nil, claims)
	c.Params = append(c.Params, gin.Param{Key: "userId", Value: friendReceiver})
	handler.GetFriendStatus(c)

	if body := w.Body.String(); !strings.Contains(body, `"friendship":"none"`) || !strings.Contains(body, `"status":"none"`) {
		t.Errorf("expected none status, got: %s", body)
	}
}

func TestGetFollowStatus_Success(t *testing.T) {
	handler, mock := setupFriendsHandler(t)
	claims := &auth.Claims{UserID: friendSender}

	mock.ExpectQuery(`SELECT\s+EXISTS\(SELECT 1 FROM subscriptions WHERE subscriber_id = \$1 AND target_id = \$2\),`).
		WillReturnRows(sqlmock.NewRows([]string{"following", "followed_by"}).AddRow(true, false))

	c, w := newGETContextWithClaims("/api/v1/follows/status/"+friendReceiver, nil, claims)
	c.Params = append(c.Params, gin.Param{Key: "userId", Value: friendReceiver})
	handler.GetFollowStatus(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d, body: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, `"following":true`) || !strings.Contains(body, `"followed_by":false`) {
		t.Errorf("expected follow status, got: %s", body)
	}
}

// ── helpers ──────────────────────────────────────────────────────────────────

func TestGetUsernameFromDB_Found(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()

	mock.ExpectQuery(`SELECT username FROM profiles WHERE id = \$1`).
		WillReturnRows(sqlmock.NewRows([]string{"username"}).AddRow("carol"))

	got := profiles.UsernameByID(db, "user-1")
	if got != "carol" {
		t.Errorf("expected carol, got %q", got)
	}
}

func TestGetUsernameFromDB_ErrorReturnsUnknown(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()

	mock.ExpectQuery(`SELECT username FROM profiles WHERE id = \$1`).
		WillReturnError(errors.New("db down"))

	got := profiles.UsernameByID(db, "user-1")
	if got != "unknown" {
		t.Errorf("expected unknown, got %q", got)
	}
}

func TestInvalidateFriendCaches_NilRedisNoop(t *testing.T) {
	invalidateFriendCaches(nil, friendSender, friendReceiver)
}

func TestInvalidateFriendCaches_DeletesMatchingKeys(t *testing.T) {
	mr := miniredis.RunT(t)
	client := redis.NewClient(&redis.Options{Addr: mr.Addr()})

	ctx := context.Background()
	keys := []string{
		"data:/api/v1/friends",
		"data:/api/v1/friends/subscribers?user_id=u1",
		"data:/api/v1/friends/subscriptions",
		"data:/api/v1/follows/followers?user_id=u1",
		"data:/api/v1/profile_wall_posts?user_id=u1&viewer=" + friendSender,
		"data:/api/v1/profile_wall_posts?user_id=u2&viewer=" + friendReceiver,
		"data:/api/v1/threads", // unrelated — must survive
	}
	for _, k := range keys {
		if err := client.Set(ctx, k, "cached", 0).Err(); err != nil {
			t.Fatalf("seed key %s: %v", k, err)
		}
	}

	invalidateFriendCaches(client, friendSender, friendReceiver)

	for _, k := range keys[:6] {
		if exists, _ := client.Exists(ctx, k).Result(); exists != 0 {
			t.Errorf("expected key %q to be deleted", k)
		}
	}
	if exists, _ := client.Exists(ctx, "data:/api/v1/threads").Result(); exists != 1 {
		t.Errorf("unrelated key must survive")
	}
}
