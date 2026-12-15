package rpc

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/alicebob/miniredis/v2"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/testutil"
	"github.com/redis/go-redis/v9"
)

// ─── GetPostLikesCount ───────────────────────────────────────────────────────

func TestGetPostLikesCount_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)

	postID := "550e8400-e29b-41d4-a716-446655440000"
	// M-1: the anonymous count must filter by board/channel visibility — a
	// post on a private board/channel reports 0, not its real like count.
	mock.ExpectQuery(`(?s)SELECT COUNT\(\*\) FROM post_likes pl LEFT JOIN posts p ON pl\.post_id = p\.id LEFT JOIN threads t ON p\.thread_id = t\.id LEFT JOIN boards b ON t\.board_id = b\.id LEFT JOIN channels ch ON t\.channel_id = ch\.id WHERE pl\.post_id = \$1 AND \(COALESCE\(b\.visibility, 'public'\) != 'private' AND \(t\.channel_id IS NULL OR COALESCE\(ch\.is_private, false\) = false\)\)`).
		WithArgs(postID).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(5))

	c, w := testutil.NewRPCGETContext(map[string]string{"post_uuid": postID})
	h.GetPostLikesCount(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
	if resp.Error != nil {
		t.Fatalf("unexpected error: %s", *resp.Error)
	}
}

// TestGetPostLikesCount_MemberSeesPrivateBoard proves the M-1 gate does not
// over-filter: the board owner / gomosub member still gets the real count on
// a private board (the predicate's member branch keeps the row visible).
func TestGetPostLikesCount_MemberSeesPrivateBoard(t *testing.T) {
	h, mock := setupRPCHandler(t)

	viewer := "770e8400-e29b-41d4-a716-446655440002"
	postID := "550e8400-e29b-41d4-a716-446655440000"
	mock.ExpectQuery(`(?s)SELECT COUNT\(\*\) FROM post_likes pl LEFT JOIN posts p ON pl\.post_id = p\.id LEFT JOIN threads t ON p\.thread_id = t\.id LEFT JOIN boards b ON t\.board_id = b\.id LEFT JOIN channels ch ON t\.channel_id = ch\.id WHERE pl\.post_id = \$1 AND \(COALESCE\(b\.visibility, 'public'\) != 'private' OR b\.owner_id::text = \$2 OR EXISTS\(SELECT 1 FROM gomosub_memberships gm WHERE gm\.board_id = t\.board_id AND gm\.user_id::text = \$3\).*`).
		WithArgs(postID, viewer, viewer).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(5))

	c, w := testutil.NewRPCGETContext(map[string]string{"post_uuid": postID})
	c.Set("claims", &auth.Claims{UserID: viewer})
	h.GetPostLikesCount(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestGetPostLikesCount_MissingParam(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCGETContext(nil)
	h.GetPostLikesCount(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetPostLikesCount_InvalidUUID(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCGETContext(map[string]string{"post_uuid": "not-a-uuid"})
	h.GetPostLikesCount(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetPostLikesCount_DBError(t *testing.T) {
	h, mock := setupRPCHandler(t)

	postID := "550e8400-e29b-41d4-a716-446655440000"
	mock.ExpectQuery(`(?s)SELECT COUNT\(\*\) FROM post_likes pl LEFT JOIN posts p ON pl\.post_id = p\.id.*WHERE pl\.post_id = \$1 AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*`).
		WithArgs(postID).
		WillReturnError(sqlmock.ErrCancelled)

	c, w := testutil.NewRPCGETContext(map[string]string{"post_uuid": postID})
	h.GetPostLikesCount(c)

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", w.Code)
	}
}

// ─── GetThreadLikesCount ─────────────────────────────────────────────────────

func TestGetThreadLikesCount_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)

	threadID := "550e8400-e29b-41d4-a716-446655440000"
	mock.ExpectQuery(`(?s)SELECT COUNT\(\*\) FROM thread_likes tl LEFT JOIN threads t ON tl\.thread_id = t\.id LEFT JOIN boards b ON t\.board_id = b\.id LEFT JOIN channels ch ON t\.channel_id = ch\.id WHERE tl\.thread_id = \$1 AND \(COALESCE\(b\.visibility, 'public'\) != 'private' AND \(t\.channel_id IS NULL OR COALESCE\(ch\.is_private, false\) = false\)\)`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(3))

	c, w := testutil.NewRPCGETContext(map[string]string{"thread_uuid": threadID})
	h.GetThreadLikesCount(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}

// ─── HasUserLikedPost ────────────────────────────────────────────────────────

func TestHasUserLikedPost_True(t *testing.T) {
	h, mock := setupRPCHandler(t)

	postID := "550e8400-e29b-41d4-a716-446655440000"
	userID := "660e8400-e29b-41d4-a716-446655440001"
	// M-1: the boolean must be gated by visibility too (invisible post → false).
	mock.ExpectQuery(`(?s)SELECT EXISTS\(SELECT 1 FROM post_likes pl LEFT JOIN posts p ON pl\.post_id = p\.id LEFT JOIN threads t ON p\.thread_id = t\.id LEFT JOIN boards b ON t\.board_id = b\.id LEFT JOIN channels ch ON t\.channel_id = ch\.id WHERE pl\.post_id = \$1 AND pl\.user_id = \$2 AND \(COALESCE\(b\.visibility, 'public'\) != 'private' AND \(t\.channel_id IS NULL OR COALESCE\(ch\.is_private, false\) = false\)\)\)`).
		WithArgs(postID, userID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	c, w := testutil.NewRPCGETContext(map[string]string{"post_uuid": postID, "user_uuid": userID})
	h.HasUserLikedPost(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}

func TestHasUserLikedPost_MissingParam(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCGETContext(map[string]string{"post_uuid": "550e8400-e29b-41d4-a716-446655440000"})
	h.HasUserLikedPost(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

// ─── HasUserLikedThread ──────────────────────────────────────────────────────

func TestHasUserLikedThread_False(t *testing.T) {
	h, mock := setupRPCHandler(t)

	threadID := "550e8400-e29b-41d4-a716-446655440000"
	userID := "660e8400-e29b-41d4-a716-446655440001"
	// M-1: same visibility gate as HasUserLikedPost.
	mock.ExpectQuery(`(?s)SELECT EXISTS\(SELECT 1 FROM thread_likes tl LEFT JOIN threads t ON tl\.thread_id = t\.id LEFT JOIN boards b ON t\.board_id = b\.id LEFT JOIN channels ch ON t\.channel_id = ch\.id WHERE tl\.thread_id = \$1 AND tl\.user_id = \$2 AND \(COALESCE\(b\.visibility, 'public'\) != 'private' AND \(t\.channel_id IS NULL OR COALESCE\(ch\.is_private, false\) = false\)\)\)`).
		WithArgs(threadID, userID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	c, w := testutil.NewRPCGETContext(map[string]string{"thread_uuid": threadID, "user_uuid": userID})
	h.HasUserLikedThread(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}

// ─── GetUserLikesGivenCount ──────────────────────────────────────────────────

func TestGetUserLikesGivenCount_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)

	userID := "660e8400-e29b-41d4-a716-446655440001"
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM post_likes WHERE user_id = \$1`).
		WithArgs(userID).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(10))

	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": userID})
	h.GetUserLikesGivenCount(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}

// ─── GetUserLikesReceivedCount ───────────────────────────────────────────────

func TestGetUserLikesReceivedCount_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)

	userID := "660e8400-e29b-41d4-a716-446655440001"
	// M-1: the received count must exclude likes on private boards/channels
	// for anonymous callers.
	mock.ExpectQuery(`(?s).*SELECT COUNT\(\*\) FROM post_likes pl.*JOIN posts p ON pl\.post_id = p\.id.*LEFT JOIN boards b.*WHERE p\.user_id = \$1 AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*`).
		WithArgs(userID).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(7))

	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": userID})
	h.GetUserLikesReceivedCount(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}

func TestGetUserLikesReceivedCount_MissingParam(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCGETContext(nil)
	h.GetUserLikesReceivedCount(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetUserLikesReceivedCount_InvalidUUID(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": "not-a-uuid"})
	h.GetUserLikesReceivedCount(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetUserLikesReceivedCount_EqPrefixUUID(t *testing.T) {
	h, mock := setupRPCHandler(t)

	// Regression test: eq. prefix (e.g. "eq.550e8400-...") must be rejected as invalid UUID
	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": "eq.550e8400-e29b-41d4-a716-446655440001"})
	h.GetUserLikesReceivedCount(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for eq. prefix, got %d: %s", w.Code, w.Body.String())
	}
}

func TestGetUserLikesReceivedCount_DBError(t *testing.T) {
	h, mock := setupRPCHandler(t)

	userID := "660e8400-e29b-41d4-a716-446655440001"
	mock.ExpectQuery(`(?s).*SELECT COUNT\(\*\) FROM post_likes pl.*JOIN posts p ON pl\.post_id = p\.id.*WHERE p\.user_id = \$1 AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*`).
		WithArgs(userID).
		WillReturnError(sqlmock.ErrCancelled)

	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": userID})
	h.GetUserLikesReceivedCount(c)

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", w.Code)
	}
}

// ─── GetUserThreadLikesGivenCount ────────────────────────────────────────────

func TestGetUserThreadLikesGivenCount_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)

	userID := "660e8400-e29b-41d4-a716-446655440001"
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM thread_likes WHERE user_id = \$1`).
		WithArgs(userID).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(4))

	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": userID})
	h.GetUserThreadLikesGivenCount(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}

// ─── GetUserThreadLikesReceivedCount ─────────────────────────────────────────

func TestGetUserThreadLikesReceivedCount_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)

	userID := "660e8400-e29b-41d4-a716-446655440001"
	// M-1: same visibility gate as GetUserLikesReceivedCount.
	mock.ExpectQuery(`(?s).*SELECT COUNT\(\*\) FROM thread_likes tl.*JOIN threads t ON tl\.thread_id = t\.id.*LEFT JOIN boards b.*WHERE t\.user_id = \$1 AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*`).
		WithArgs(userID).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(2))

	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": userID})
	h.GetUserThreadLikesReceivedCount(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}

func TestGetUserThreadLikesReceivedCount_MissingParam(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCGETContext(nil)
	h.GetUserThreadLikesReceivedCount(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetUserThreadLikesReceivedCount_InvalidUUID(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": "not-a-uuid"})
	h.GetUserThreadLikesReceivedCount(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetUserThreadLikesReceivedCount_EqPrefixUUID(t *testing.T) {
	h, mock := setupRPCHandler(t)

	// Regression test: eq. prefix (e.g. "eq.550e8400-...") must be rejected as invalid UUID
	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": "eq.550e8400-e29b-41d4-a716-446655440001"})
	h.GetUserThreadLikesReceivedCount(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for eq. prefix, got %d: %s", w.Code, w.Body.String())
	}
}

func TestGetUserThreadLikesReceivedCount_DBError(t *testing.T) {
	h, mock := setupRPCHandler(t)

	userID := "660e8400-e29b-41d4-a716-446655440001"
	mock.ExpectQuery(`(?s).*SELECT COUNT\(\*\) FROM thread_likes tl.*JOIN threads t ON tl\.thread_id = t\.id.*WHERE t\.user_id = \$1 AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*`).
		WithArgs(userID).
		WillReturnError(sqlmock.ErrCancelled)

	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": userID})
	h.GetUserThreadLikesReceivedCount(c)

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", w.Code)
	}
}

// ─── GetRecentPostLikers ─────────────────────────────────────────────────────

func TestGetRecentPostLikers_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)

	postID := "550e8400-e29b-41d4-a716-446655440000"
	// M-1: the likers list (usernames/ids/avatars — PII) must be filtered by
	// board/channel visibility for anonymous callers.
	mock.ExpectQuery(`(?s).*SELECT u.username, u.id, u.public_id, u.avatar_url, u.nickname_emoji_id, u.is_anonymous.*FROM post_likes pl.*JOIN users u.*LEFT JOIN boards b.*WHERE pl\.post_id = \$1 AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*ORDER BY.*LIMIT \$2`).
		WithArgs(postID, 10).
		WillReturnRows(sqlmock.NewRows([]string{"username", "id", "public_id", "avatar_url", "nickname_emoji_id", "is_anonymous"}).
			AddRow("user1", "u1", 42, nil, nil, false).
			AddRow("user2", "u2", 43, nil, nil, true))

	c, w := testutil.NewRPCGETContext(map[string]string{"post_uuid": postID})
	h.GetRecentPostLikers(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestGetRecentPostLikers_MissingParam(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCGETContext(nil)
	h.GetRecentPostLikers(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

// ─── GetRecentThreadLikers ───────────────────────────────────────────────────

func TestGetRecentThreadLikers_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)

	threadID := "550e8400-e29b-41d4-a716-446655440000"
	// M-1: same visibility gate as GetRecentPostLikers.
	mock.ExpectQuery(`(?s).*SELECT u.username, u.id, u.public_id, u.avatar_url, u.nickname_emoji_id, u.is_anonymous.*FROM thread_likes tl.*JOIN users u.*LEFT JOIN boards b.*WHERE tl\.thread_id = \$1 AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*ORDER BY.*LIMIT \$2`).
		WithArgs(threadID, 10).
		WillReturnRows(sqlmock.NewRows([]string{"username", "id", "public_id", "avatar_url", "nickname_emoji_id", "is_anonymous"}).
			AddRow("user1", "u1", 42, nil, nil, false))

	c, w := testutil.NewRPCGETContext(map[string]string{"thread_uuid": threadID})
	h.GetRecentThreadLikers(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}

// ─── GetUserPostLikesReceivedTimestamps ──────────────────────────────────────

func TestGetUserPostLikesReceivedTimestamps_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	userID := "660e8400-e29b-41d4-a716-446655440001"
	mock.ExpectQuery(`(?s).*SELECT pl.created_at.*FROM post_likes pl.*INNER JOIN posts p.*WHERE p.user_id = \$1.*ORDER BY.*ASC`).
		WithArgs(userID).
		WillReturnRows(sqlmock.NewRows([]string{"created_at"}).AddRow(time.Now()))

	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": userID})
	c.Set("claims", claims)
	h.GetUserPostLikesReceivedTimestamps(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestGetUserPostLikesReceivedTimestamps_Unauthenticated(t *testing.T) {
	h, mock := setupRPCHandler(t)

	userID := "660e8400-e29b-41d4-a716-446655440001"
	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": userID})
	h.GetUserPostLikesReceivedTimestamps(c)
	_ = mock

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

// ─── GetUserThreadLikesReceivedTimestamps ────────────────────────────────────

func TestGetUserThreadLikesReceivedTimestamps_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	userID := "660e8400-e29b-41d4-a716-446655440001"
	mock.ExpectQuery(`(?s).*SELECT tl.created_at.*FROM thread_likes tl.*INNER JOIN threads t.*WHERE t.user_id = \$1.*ORDER BY.*ASC`).
		WithArgs(userID).
		WillReturnRows(sqlmock.NewRows([]string{"created_at"}).AddRow(time.Now()))

	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": userID})
	c.Set("claims", claims)
	h.GetUserThreadLikesReceivedTimestamps(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}

// ─── GetUserThreadReplyTimestamps ────────────────────────────────────────────

func TestGetUserThreadReplyTimestamps_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	userID := "660e8400-e29b-41d4-a716-446655440001"
	mock.ExpectQuery(`(?s).*SELECT p.created_at.*FROM posts p.*INNER JOIN threads t.*WHERE t.user_id = \$1 AND p.user_id <> \$1.*ORDER BY.*ASC`).
		WithArgs(userID).
		WillReturnRows(sqlmock.NewRows([]string{"created_at"}).AddRow(time.Now()))

	c, w := testutil.NewRPCGETContext(map[string]string{"user_uuid": userID})
	c.Set("claims", claims)
	h.GetUserThreadReplyTimestamps(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}

// ─── ToggleWallPostPin ───────────────────────────────────────────────────────

func TestToggleWallPostPin_Pin(t *testing.T) {
	h, mock := setupRPCHandler(t)

	postID := "550e8400-e29b-41d4-a716-446655440000"
	userID := "660e8400-e29b-41d4-a716-446655440001"

	mock.ExpectQuery(`SELECT user_id, is_pinned FROM profile_wall_posts WHERE id = \$1`).
		WithArgs(postID).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "is_pinned"}).AddRow(userID, false))

	mock.ExpectQuery(`SELECT MAX\(pinned_order\) FROM profile_wall_posts WHERE user_id = \$1 AND is_pinned = TRUE`).
		WithArgs(userID).
		WillReturnRows(sqlmock.NewRows([]string{"max"}).AddRow(nil))

	mock.ExpectExec(`UPDATE profile_wall_posts SET is_pinned = TRUE, pinned_order = \$1, updated_at = NOW\(\) WHERE id = \$2`).
		WithArgs(1, postID).
		WillReturnResult(sqlmock.NewResult(0, 1))

	c, w := testutil.NewRPCGETContext(map[string]string{"_post_id": postID, "_user_id": userID})
	// The acting identity comes from claims, NOT the client-controlled _user_id.
	c.Set("claims", &auth.Claims{UserID: userID})
	h.ToggleWallPostPin(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestToggleWallPostPin_Unpin(t *testing.T) {
	h, mock := setupRPCHandler(t)

	postID := "550e8400-e29b-41d4-a716-446655440000"
	userID := "660e8400-e29b-41d4-a716-446655440001"

	mock.ExpectQuery(`SELECT user_id, is_pinned FROM profile_wall_posts WHERE id = \$1`).
		WithArgs(postID).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "is_pinned"}).AddRow(userID, true))

	mock.ExpectExec(`UPDATE profile_wall_posts SET is_pinned = FALSE, pinned_order = NULL, updated_at = NOW\(\) WHERE id = \$1`).
		WithArgs(postID).
		WillReturnResult(sqlmock.NewResult(0, 1))

	c, w := testutil.NewRPCGETContext(map[string]string{"_post_id": postID, "_user_id": userID})
	// The acting identity comes from claims, NOT the client-controlled _user_id.
	c.Set("claims", &auth.Claims{UserID: userID})
	h.ToggleWallPostPin(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestToggleWallPostPin_NotOwner(t *testing.T) {
	h, mock := setupRPCHandler(t)

	postID := "550e8400-e29b-41d4-a716-446655440000"
	mock.ExpectQuery(`SELECT user_id, is_pinned FROM profile_wall_posts WHERE id = \$1`).
		WithArgs(postID).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "is_pinned"}).AddRow("other_user", false))

	c, w := testutil.NewRPCGETContext(map[string]string{"_post_id": postID, "_user_id": "660e8400-e29b-41d4-a716-446655440001"})
	// The attacker cannot pass the victim's ID: identity is taken from claims.
	c.Set("claims", &auth.Claims{UserID: "660e8400-e29b-41d4-a716-446655440001"})
	h.ToggleWallPostPin(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
	if resp.Data != false {
		t.Fatalf("expected false, got %v", resp.Data)
	}
}

// ─── GetOrCreateDirectChat ───────────────────────────────────────────────────

func TestGetAvatarHistory_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)

	userID := "660e8400-e29b-41d4-a716-446655440001"
	// Visibility gate: public profile, avatar visible, history public → the
	// history is returned.
	mock.ExpectQuery(`SELECT u.id::text, COALESCE\(ps.private_profile, false\),.*FROM users u`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "private_profile", "private_hide_avatar", "private_hide_stats", "show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me"}).
			AddRow(userID, false, false, false, true, "public", false, []byte("{}"), false, false))

	mock.ExpectQuery(`(?s).*SELECT id, avatar_url, uploaded_at, is_current, is_animated.*FROM avatar_history.*WHERE user_id = \$1.*ORDER BY uploaded_at DESC`).
		WithArgs(userID).
		WillReturnRows(sqlmock.NewRows([]string{"id", "avatar_url", "uploaded_at", "is_current", "is_animated"}).
			AddRow("a1", "https://example.com/avatar1.mp4", time.Now(), true, true).
			AddRow("a2", "https://example.com/avatar2.jpg", time.Now().Add(-24*time.Hour), false, false))

	c, w := testutil.NewRPCPostContext(map[string]string{"user_uuid": userID}, nil)
	h.GetAvatarHistory(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
	data, ok := resp.Data.([]interface{})
	if !ok || len(data) != 2 {
		t.Fatalf("expected 2 avatar history rows, got %v", resp.Data)
	}
}

// TestGetAvatarHistory_PublicHideAvatarHiddenFromGuest proves a PUBLIC
// profile with private_hide_avatar hides its avatar history from guests:
// the hide gate fires before the history query ever runs.
func TestGetAvatarHistory_PublicHideAvatarHiddenFromGuest(t *testing.T) {
	h, mock := setupRPCHandler(t)

	userID := "660e8400-e29b-41d4-a716-446655440001"
	mock.ExpectQuery(`SELECT u.id::text, COALESCE\(ps.private_profile, false\),.*FROM users u`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "private_profile", "private_hide_avatar", "private_hide_stats", "show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me"}).
			AddRow(userID, false, true, false, true, "public", false, []byte("{}"), false, false))

	c, w := testutil.NewRPCPostContext(map[string]string{"user_uuid": userID}, nil)
	h.GetAvatarHistory(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
	data, ok := resp.Data.([]interface{})
	if !ok || len(data) != 0 {
		t.Fatalf("expected empty avatar history for a hidden avatar, got %v", resp.Data)
	}
}

// ─── DeleteAvatarFromHistory ─────────────────────────────────────────────────

func TestDeleteAvatarFromHistory_Unauthenticated(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCPostContext(map[string]string{
		"avatar_id":          "a1",
		"requesting_user_id": "u1",
	}, nil)
	h.DeleteAvatarFromHistory(c)
	_ = mock

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

// ─── CreateGomoSub ───────────────────────────────────────────────────────────

func TestCreateGomoSub_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	// Slug uniqueness check — no existing row
	mock.ExpectQuery(`(?s).*SELECT id FROM boards WHERE slug = \$1`).
		WithArgs("my-test").
		WillReturnError(sql.ErrNoRows)

	// INSERT + RETURNING
	now := time.Now()
	mock.ExpectQuery(`(?s).*INSERT INTO boards.*RETURNING.*`).
		WithArgs("my-test", "My Test", "A test gomosub",
			"u1", "public", nil, nil, "[]", nil).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "slug", "name", "description", "is_gomosub", "is_rules_board", "owner_id", "visibility",
			"gomosub_avatar_url", "cover_image_url", "gomosub_tags", "rules_markdown", "rules_updated_at", "created_at",
		}).AddRow("board-1", "my-test", "My Test", "A test gomosub", true, false,
			"u1", "public", nil, nil, "[]", nil, nil, now))

	// Owner membership, default #general channel, @everyone role.
	mock.ExpectExec(`INSERT INTO gomosub_memberships`).
		WithArgs("board-1", "u1").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`INSERT INTO channels`).
		WithArgs("board-1").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`INSERT INTO gomosub_roles`).
		WithArgs("board-1").
		WillReturnResult(sqlmock.NewResult(0, 1))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"slug":        "my-test",
		"name":        "My Test",
		"description": "A test gomosub",
	}, claims)
	h.CreateGomoSub(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", w.Code, w.Body.String())
	}

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse response: %v", err)
	}
	if !resp.Success {
		t.Fatalf("expected success, got error: %v", resp.Error)
	}

	// Verify the response contains expected fields
	data, err := json.Marshal(resp.Data)
	if err != nil {
		t.Fatalf("failed to marshal response data: %v", err)
	}
	var board models.Board
	if err := json.Unmarshal(data, &board); err != nil {
		t.Fatalf("response data is not a valid Board: %v", err)
	}
	if board.Slug != "my-test" {
		t.Fatalf("expected slug 'my-test', got %q", board.Slug)
	}
	if board.Name != "My Test" {
		t.Fatalf("expected name 'My Test', got %q", board.Name)
	}
	if !board.IsGomosub {
		t.Fatal("expected is_gomosub = true")
	}
	if board.OwnerID == nil || *board.OwnerID != "u1" {
		t.Fatalf("expected owner_id 'u1', got %v", board.OwnerID)
	}
}

func TestCreateGomoSub_Unauthenticated(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"slug":        "my-test",
		"name":        "My Test",
		"description": "A test gomosub",
	}, nil)
	h.CreateGomoSub(c)
	_ = mock

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreateGomoSub_MissingFields(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	tests := []struct {
		name string
		body map[string]interface{}
	}{
		{"empty slug", map[string]interface{}{"slug": "", "name": "Name", "description": "Desc"}},
		{"empty name", map[string]interface{}{"slug": "my-test", "name": "", "description": "Desc"}},
		{"empty description", map[string]interface{}{"slug": "my-test", "name": "Name", "description": ""}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, w := testutil.NewRPCPostContext(tt.body, claims)
			h.CreateGomoSub(c)
			_ = mock

			if w.Code != http.StatusBadRequest {
				t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
			}
		})
	}
}

func TestCreateGomoSub_InvalidSlug(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	tests := []struct {
		name string
		slug string
	}{
		{"starts with hyphen", "-test"},
		{"starts with underscore", "_test"},
		{"too short (single char)", "a"},
		{"has spaces", "my test"},
		{"cyrillic", "тест"},
		{"contains dot", "test.slug"},
		{"too long (26 chars)", "abcdefghijklmnopqrstuvwxyz"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, w := testutil.NewRPCPostContext(map[string]interface{}{
				"slug":        tt.slug,
				"name":        "Name",
				"description": "Desc",
			}, claims)
			h.CreateGomoSub(c)
			_ = mock

			if w.Code != http.StatusBadRequest {
				t.Fatalf("expected 400 for slug=%q, got %d: %s", tt.slug, w.Code, w.Body.String())
			}
		})
	}
}

func TestCreateGomoSub_ReservedSlug(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	reserved := []string{"rules", "g", "admin", "a", "tech", "news"}

	for _, slug := range reserved {
		t.Run(slug, func(t *testing.T) {
			c, w := testutil.NewRPCPostContext(map[string]interface{}{
				"slug":        slug,
				"name":        "Name",
				"description": "Desc",
			}, claims)
			h.CreateGomoSub(c)
			_ = mock

			if w.Code != http.StatusBadRequest {
				t.Fatalf("expected 400 for reserved slug=%q, got %d: %s", slug, w.Code, w.Body.String())
			}
		})
	}
}

func TestCreateGomoSub_SlugTaken(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	// Slug uniqueness check — existing row found
	mock.ExpectQuery(`(?s).*SELECT id FROM boards WHERE slug = \$1`).
		WithArgs("taken-slug").
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow("existing-board-id"))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"slug":        "taken-slug",
		"name":        "Name",
		"description": "Desc",
	}, claims)
	h.CreateGomoSub(c)

	if w.Code != http.StatusConflict {
		t.Fatalf("expected 409, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreateGomoSub_DBErrorOnSelect(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	mock.ExpectQuery(`(?s).*SELECT id FROM boards WHERE slug = \$1`).
		WithArgs("my-test").
		WillReturnError(sqlmock.ErrCancelled)

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"slug":        "my-test",
		"name":        "My Test",
		"description": "A test gomosub",
	}, claims)
	h.CreateGomoSub(c)

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreateGomoSub_DBErrorOnInsert(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	mock.ExpectQuery(`(?s).*SELECT id FROM boards WHERE slug = \$1`).
		WithArgs("my-test").
		WillReturnError(sql.ErrNoRows)

	mock.ExpectQuery(`(?s).*INSERT INTO boards.*RETURNING.*`).
		WithArgs("my-test", "My Test", "A test gomosub",
			"u1", "public", nil, nil, "[]", sqlmock.AnyArg()).
		WillReturnError(sqlmock.ErrCancelled)

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"slug":        "my-test",
		"name":        "My Test",
		"description": "A test gomosub",
	}, claims)
	h.CreateGomoSub(c)

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreateGomoSub_DuplicateKeyOnInsert(t *testing.T) {
	h, mock := setupRPCHandler(t)

	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	mock.ExpectQuery(`(?s).*SELECT id FROM boards WHERE slug = \$1`).
		WithArgs("my-test").
		WillReturnError(sql.ErrNoRows)

	// INSERT returns duplicate key error (race condition — was created between SELECT and INSERT)
	mock.ExpectQuery(`(?s).*INSERT INTO boards.*RETURNING.*`).
		WithArgs("my-test", "My Test", "A test gomosub",
			"u1", "public", nil, nil, "[]", nil).
		WillReturnError(errors.New("duplicate key value violates unique constraint"))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"slug":        "my-test",
		"name":        "My Test",
		"description": "A test gomosub",
	}, claims)
	h.CreateGomoSub(c)

	if w.Code != http.StatusConflict {
		t.Fatalf("expected 409, got %d: %s", w.Code, w.Body.String())
	}
}

// setupRPCHandlerWithSyncStats creates an RPCHandler where recomputeStatsFn runs synchronously.
// This avoids flaky time.Sleep calls in tests that need mock expectations for RecomputeUserProfileStats.
func setupRPCHandlerWithSyncStats(t *testing.T) (*RPCHandler, sqlmock.Sqlmock) {
	h, mock := setupRPCHandler(t)
	h.recomputeStatsFn = func(db *sql.DB, userID string) {
		db.Exec(`UPDATE users u SET post_count = s.pc, thread_count = s.tc, garma = s.g, updated_at = NOW() FROM (SELECT $1 AS id) s WHERE u.id = $1`, userID)
	}
	return h, mock
}

// ─── CreatePostRPC ────────────────────────────────────────────────────────────

func TestCreatePostRPC_Success(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	threadID := "550e8400-e29b-41d4-a716-446655440000"
	now := time.Now()

	// Check thread exists
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM threads WHERE id = \$1\)`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	// INSERT post + RETURNING
	mock.ExpectQuery(`(?s).*INSERT INTO posts.*RETURNING.*`).
		WithArgs(threadID, "u1", "Test post content",
			nil, nil, sqlmock.AnyArg(), sqlmock.AnyArg(), nil, false, nil, "localhost:8080").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "thread_id", "user_id", "content", "content_json",
			"image_url", "image_urls", "attachments", "reply_to", "is_private",
			"private_recipient_id", "server_domain", "created_at", "is_remote",
		}).AddRow(
			"post-1", threadID, "u1", "Test post content", nil,
			nil, nil, nil, nil, false,
			nil, "localhost:8080", now, false,
		))

	// Update thread post_count
	mock.ExpectExec(`UPDATE threads SET post_count = post_count \+ 1, updated_at = NOW\(\) WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnResult(sqlmock.NewResult(0, 1))

	// RecomputeUserProfileStats — runs synchronously via recomputeStatsFn
	mock.ExpectExec(`(?s).*UPDATE users.*SET.*post_count.*FROM.*WHERE u.id = \$1`).
		WithArgs("u1").
		WillReturnResult(sqlmock.NewResult(0, 0))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"thread_id": threadID,
		"content":   "Test post content",
	}, claims)
	h.CreatePostRPC(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", w.Code, w.Body.String())
	}

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse response: %v", err)
	}
	if !resp.Success {
		t.Fatalf("expected success, got error: %v", resp.Error)
	}

	data, err := json.Marshal(resp.Data)
	if err != nil {
		t.Fatalf("failed to marshal response data: %v", err)
	}
	var post models.Post
	if err := json.Unmarshal(data, &post); err != nil {
		t.Fatalf("response data is not a valid Post: %v", err)
	}
	if post.ID != "post-1" {
		t.Fatalf("expected post ID 'post-1', got %q", post.ID)
	}
	if post.ThreadID != threadID {
		t.Fatalf("expected thread_id %q, got %q", threadID, post.ThreadID)
	}
	if post.Content != "Test post content" {
		t.Fatalf("expected content 'Test post content', got %q", post.Content)
	}
}

// TestCreatePostRPC_InvalidatesBoardCache verifies that creating a post also
// invalidates the board's thread-list cache (threads?board_id=eq.X), which is
// keyed by board_id — the thread-scoped invalidation alone leaves it stale.
func TestCreatePostRPC_InvalidatesBoardCache(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)

	mr, err := miniredis.Run()
	if err != nil {
		t.Fatalf("failed to start miniredis: %v", err)
	}
	t.Cleanup(mr.Close)
	client := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { client.Close() })
	h.redis = client

	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	boardID := "board-1"
	now := time.Now()

	// Seed cached board thread list + standalone thread page.
	boardListKey := "data:/api/v1/threads?board_id=eq." + boardID + "&order=created_at.desc|viewer=anon"
	threadKey := "data:/api/v1/threads?id=eq." + threadID + "|viewer=anon"
	if err := mr.Set(boardListKey, `{"data":[]}`); err != nil {
		t.Fatalf("failed to seed board list cache: %v", err)
	}
	if err := mr.Set(threadKey, `{"data":[]}`); err != nil {
		t.Fatalf("failed to seed thread cache: %v", err)
	}

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM threads WHERE id = \$1\)`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	// Board lookup: thread belongs to board-1, and the board is public.
	// The thread sits in no channel, so no channel write check runs.
	mock.ExpectQuery(`SELECT board_id, channel_id FROM threads WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"board_id", "channel_id"}).AddRow(boardID, nil))
	mock.ExpectQuery(`SELECT visibility, owner_id FROM boards WHERE id = \$1`).
		WithArgs(boardID).
		WillReturnRows(sqlmock.NewRows([]string{"visibility", "owner_id"}).AddRow("public", "owner-1"))

	mock.ExpectQuery(`(?s).*INSERT INTO posts.*RETURNING.*`).
		WithArgs(threadID, "u1", "Test post content",
			nil, nil, sqlmock.AnyArg(), sqlmock.AnyArg(), nil, false, nil, "localhost:8080").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "thread_id", "user_id", "content", "content_json",
			"image_url", "image_urls", "attachments", "reply_to", "is_private",
			"private_recipient_id", "server_domain", "created_at", "is_remote",
		}).AddRow(
			"post-1", threadID, "u1", "Test post content", nil,
			nil, nil, nil, nil, false,
			nil, "localhost:8080", now, false,
		))

	mock.ExpectExec(`UPDATE threads SET post_count = post_count \+ 1, updated_at = NOW\(\) WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnResult(sqlmock.NewResult(0, 1))

	mock.ExpectExec(`(?s).*UPDATE users.*SET.*post_count.*FROM.*WHERE u.id = \$1`).
		WithArgs("u1").
		WillReturnResult(sqlmock.NewResult(0, 0))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"thread_id": threadID,
		"content":   "Test post content",
	}, claims)
	h.CreatePostRPC(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", w.Code, w.Body.String())
	}

	if mr.Exists(boardListKey) {
		t.Errorf("board thread list cache %q was not invalidated after post creation", boardListKey)
	}
	if mr.Exists(threadKey) {
		t.Errorf("standalone thread cache %q was not invalidated after post creation", threadKey)
	}
}

func TestCreatePostRPC_Unauthenticated(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"thread_id": "550e8400-e29b-41d4-a716-446655440000",
		"content":   "Test",
	}, nil)
	h.CreatePostRPC(c)
	_ = mock

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreatePostRPC_EmptyContent(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"thread_id": "550e8400-e29b-41d4-a716-446655440000",
		"content":   "",
	}, claims)
	h.CreatePostRPC(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreatePostRPC_WhitespaceOnly(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	tests := []struct {
		name    string
		content string
	}{
		{"spaces only", "     "},
		{"newlines only", "\n\n\n"},
		{"tabs only", "\t\t\t"},
		{"mixed whitespace", " \n\t \n "},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, w := testutil.NewRPCPostContext(map[string]interface{}{
				"thread_id": "550e8400-e29b-41d4-a716-446655440000",
				"content":   tt.content,
			}, claims)
			h.CreatePostRPC(c)
			_ = mock

			if w.Code != http.StatusBadRequest {
				t.Fatalf("expected 400 for content=%q, got %d: %s", tt.content, w.Code, w.Body.String())
			}
		})
	}
}

func TestCreatePostRPC_AttachmentsOnly(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	threadID := "550e8400-e29b-41d4-a716-446655440000"
	now := time.Now()

	// Check thread exists
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM threads WHERE id = \$1\)`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	// INSERT post + RETURNING — content empty, attachments present
	mock.ExpectQuery(`(?s).*INSERT INTO posts.*RETURNING.*`).
		WithArgs(threadID, "u1", "",
			nil, nil, sqlmock.AnyArg(), sqlmock.AnyArg(), nil, false, nil, "localhost:8080").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "thread_id", "user_id", "content", "content_json",
			"image_url", "image_urls", "attachments", "reply_to", "is_private",
			"private_recipient_id", "server_domain", "created_at", "is_remote",
		}).AddRow(
			"post-attach", threadID, "u1", "", nil,
			nil, nil, nil, nil, false,
			nil, "localhost:8080", now, false,
		))

	// Update thread post_count
	mock.ExpectExec(`UPDATE threads SET post_count = post_count \+ 1, updated_at = NOW\(\) WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnResult(sqlmock.NewResult(0, 1))

	// RecomputeUserProfileStats — runs synchronously via recomputeStatsFn
	mock.ExpectExec(`(?s).*UPDATE users.*SET.*post_count.*FROM.*WHERE u.id = \$1`).
		WithArgs("u1").
		WillReturnResult(sqlmock.NewResult(0, 0))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"thread_id": threadID,
		"content":   "",
		"attachments": []map[string]interface{}{
			{"type": "image", "url": "u1/image.jpg"},
		},
	}, claims)
	h.CreatePostRPC(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", w.Code, w.Body.String())
	}

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse response: %v", err)
	}
	if !resp.Success {
		t.Fatalf("expected success, got error: %v", resp.Error)
	}

	data, err := json.Marshal(resp.Data)
	if err != nil {
		t.Fatalf("failed to marshal response data: %v", err)
	}
	var post models.Post
	if err := json.Unmarshal(data, &post); err != nil {
		t.Fatalf("response data is not a valid Post: %v", err)
	}
	if post.ID != "post-attach" {
		t.Fatalf("expected post ID 'post-attach', got %q", post.ID)
	}
	if post.Content != "" {
		t.Fatalf("expected empty content, got %q", post.Content)
	}
}

func TestCreatePostRPC_MissingThreadID(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"content": "Test",
	}, claims)
	h.CreatePostRPC(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreatePostRPC_InvalidThreadID(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"thread_id": "not-a-uuid",
		"content":   "Test",
	}, claims)
	h.CreatePostRPC(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreatePostRPC_ThreadNotFound(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	threadID := "550e8400-e29b-41d4-a716-446655440000"

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM threads WHERE id = \$1\)`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"thread_id": threadID,
		"content":   "Test",
	}, claims)
	h.CreatePostRPC(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreatePostRPC_DBErrorOnInsert(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	threadID := "550e8400-e29b-41d4-a716-446655440000"

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM threads WHERE id = \$1\)`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	// Note: JSONB fields (image_urls, attachments) pass []byte("null") not nil
	mock.ExpectQuery(`(?s).*INSERT INTO posts.*RETURNING.*`).
		WithArgs(threadID, "u1", "Test",
			nil, nil, sqlmock.AnyArg(), sqlmock.AnyArg(), nil, false, nil, "localhost:8080").
		WillReturnError(sqlmock.ErrCancelled)

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"thread_id": threadID,
		"content":   "Test",
	}, claims)
	h.CreatePostRPC(c)

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d: %s", w.Code, w.Body.String())
	}
}

// ─── CreateThreadRPC ──────────────────────────────────────────────────────────

func TestCreateThreadRPC_Success(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	boardID := "550e8400-e29b-41d4-a716-446655440000"
	now := time.Now()

	// Check board exists
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM boards WHERE id = \$1\)`).
		WithArgs(boardID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	// BEGIN transaction
	mock.ExpectBegin()

	// INSERT thread + RETURNING
	mock.ExpectQuery(`(?s).*INSERT INTO threads.*RETURNING.*`).
		WithArgs(boardID, nil, nil, nil, "u1", "Test Title", "Test Content",
			nil, nil, sqlmock.AnyArg(), sqlmock.AnyArg(), "localhost:8080").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "board_id", "channel_id", "section_id", "subsection_id", "user_id", "title", "content", "content_json",
			"image_url", "image_urls", "attachments", "post_count", "server_domain",
			"created_at", "updated_at", "is_remote",
		}).AddRow(
			"thread-1", boardID, nil, nil, nil, "u1", "Test Title", "Test Content", nil,
			nil, nil, nil, 0, "localhost:8080",
			now, now, false,
		))

	// COMMIT transaction
	mock.ExpectCommit()

	// RecomputeUserProfileStats — runs synchronously via recomputeStatsFn
	mock.ExpectExec(`(?s).*UPDATE users.*SET.*post_count.*FROM.*WHERE u.id = \$1`).
		WithArgs("u1").
		WillReturnResult(sqlmock.NewResult(0, 0))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"board_id": boardID,
		"title":    "Test Title",
		"content":  "Test Content",
	}, claims)
	h.CreateThreadRPC(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", w.Code, w.Body.String())
	}

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse response: %v", err)
	}
	if !resp.Success {
		t.Fatalf("expected success, got error: %v", resp.Error)
	}

	data, err := json.Marshal(resp.Data)
	if err != nil {
		t.Fatalf("failed to marshal response data: %v", err)
	}
	var thread models.Thread
	if err := json.Unmarshal(data, &thread); err != nil {
		t.Fatalf("response data is not a valid Thread: %v", err)
	}
	if thread.ID != "thread-1" {
		t.Fatalf("expected thread ID 'thread-1', got %q", thread.ID)
	}
	if thread.BoardID != boardID {
		t.Fatalf("expected board_id %q, got %q", boardID, thread.BoardID)
	}
	if thread.Title != "Test Title" {
		t.Fatalf("expected title 'Test Title', got %q", thread.Title)
	}
}

// A thread body may be media-only (no text) as long as an attachment is sent;
// only the title stays mandatory. Regression for issue #503.
func TestCreateThreadRPC_TimedOutDenied(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	boardID := "550e8400-e29b-41d4-a716-446655440000"
	channelID := "660e8400-e29b-41d4-a716-446655441111"

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM boards WHERE id = \$1\)`).
		WithArgs(boardID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`SELECT visibility, owner_id FROM boards WHERE id = \$1`).
		WithArgs(boardID).
		WillReturnRows(sqlmock.NewRows([]string{"visibility", "owner_id"}).AddRow("public", "owner-9"))
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM channels WHERE id = \$1\)`).
		WithArgs(channelID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	// canWriteChannel: private channel of someone else's board; the caller
	// is timed out (the blocked EXISTS covers bans and timeouts).
	mock.ExpectQuery(`SELECT COALESCE\(c\.is_private.*FROM channels c JOIN boards b`).
		WithArgs(channelID).
		WillReturnRows(sqlmock.NewRows([]string{"is_private", "board_id", "owner_id"}).
			AddRow(true, boardID, "owner-9"))
	mock.ExpectQuery(`FROM gomosub_bans`).
		WithArgs(boardID, "u1").
		WillReturnRows(sqlmock.NewRows([]string{"blocked"}).AddRow(true))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"board_id": boardID, "channel_id": channelID,
		"title": "Test Title", "content": "Test Content",
	}, claims)
	h.CreateThreadRPC(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for timed-out author, got %d: %s", w.Code, w.Body.String())
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatalf("unfulfilled: %v", err)
	}
}

func TestCreateThreadRPC_MediaOnlyNoContent(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	boardID := "550e8400-e29b-41d4-a716-446655440000"
	now := time.Now()

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM boards WHERE id = \$1\)`).
		WithArgs(boardID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	mock.ExpectBegin()
	mock.ExpectQuery(`(?s).*INSERT INTO threads.*RETURNING.*`).
		WithArgs(boardID, nil, nil, nil, "u1", "Media Only", "",
			nil, nil, sqlmock.AnyArg(), sqlmock.AnyArg(), "localhost:8080").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "board_id", "channel_id", "section_id", "subsection_id", "user_id", "title", "content", "content_json",
			"image_url", "image_urls", "attachments", "post_count", "server_domain",
			"created_at", "updated_at", "is_remote",
		}).AddRow(
			"thread-media", boardID, nil, nil, nil, "u1", "Media Only", "", nil,
			nil, nil, nil, 0, "localhost:8080",
			now, now, false,
		))
	mock.ExpectCommit()

	mock.ExpectExec(`(?s).*UPDATE users.*SET.*post_count.*FROM.*WHERE u.id = \$1`).
		WithArgs("u1").
		WillReturnResult(sqlmock.NewResult(0, 0))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"board_id": boardID,
		"title":    "Media Only",
		"content":  "",
		"attachments": []map[string]interface{}{
			{"url": "u1/pic.png", "type": "image"},
		},
	}, claims)
	h.CreateThreadRPC(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201 for media-only thread, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreateThreadRPC_NoTitleWithMedia(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	boardID := "550e8400-e29b-41d4-a716-446655440000"
	now := time.Now()

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM boards WHERE id = \$1\)`).
		WithArgs(boardID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	mock.ExpectBegin()
	mock.ExpectQuery(`(?s).*INSERT INTO threads.*RETURNING.*`).
		WithArgs(boardID, nil, nil, nil, "u1", "", "",
			nil, nil, sqlmock.AnyArg(), sqlmock.AnyArg(), "localhost:8080").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "board_id", "channel_id", "section_id", "subsection_id", "user_id", "title", "content", "content_json",
			"image_url", "image_urls", "attachments", "post_count", "server_domain",
			"created_at", "updated_at", "is_remote",
		}).AddRow(
			"thread-notitle", boardID, nil, nil, nil, "u1", "", "", nil,
			nil, nil, nil, 0, "localhost:8080",
			now, now, false,
		))
	mock.ExpectCommit()

	mock.ExpectExec(`(?s).*UPDATE users.*SET.*post_count.*FROM.*WHERE u.id = \$1`).
		WithArgs("u1").
		WillReturnResult(sqlmock.NewResult(0, 0))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"board_id": boardID,
		"title":    "",
		"content":  "",
		"attachments": []map[string]interface{}{
			{"url": "u1/meme.png", "type": "image"},
		},
	}, claims)
	h.CreateThreadRPC(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201 for title-less media thread, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreateThreadRPC_SuccessWithPoll(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	boardID := "550e8400-e29b-41d4-a716-446655440000"
	now := time.Now()

	// Check board exists
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM boards WHERE id = \$1\)`).
		WithArgs(boardID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	// BEGIN transaction
	mock.ExpectBegin()

	// INSERT thread + RETURNING
	mock.ExpectQuery(`(?s).*INSERT INTO threads.*RETURNING.*`).
		WithArgs(boardID, nil, nil, nil, "u1", "Poll Thread", "Poll content",
			nil, nil, sqlmock.AnyArg(), sqlmock.AnyArg(), "localhost:8080").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "board_id", "channel_id", "section_id", "subsection_id", "user_id", "title", "content", "content_json",
			"image_url", "image_urls", "attachments", "post_count", "server_domain",
			"created_at", "updated_at", "is_remote",
		}).AddRow(
			"thread-poll", boardID, nil, nil, nil, "u1", "Poll Thread", "Poll content", nil,
			nil, nil, nil, 0, "localhost:8080",
			now, now, false,
		))

	// INSERT poll
	mock.ExpectExec(`(?s).*INSERT INTO polls.*VALUES.*`).
		WithArgs("thread-poll", "Best option?", sqlmock.AnyArg(), false, true, true).
		WillReturnResult(sqlmock.NewResult(0, 1))

	// COMMIT transaction
	mock.ExpectCommit()

	// RecomputeUserProfileStats — runs synchronously via recomputeStatsFn
	mock.ExpectExec(`(?s).*UPDATE users.*SET.*post_count.*FROM.*WHERE u.id = \$1`).
		WithArgs("u1").
		WillReturnResult(sqlmock.NewResult(0, 0))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"board_id": boardID,
		"title":    "Poll Thread",
		"content":  "Poll content",
		"poll": map[string]interface{}{
			"question":          "Best option?",
			"options":           []map[string]interface{}{{"id": "opt1", "text": "Option A"}, {"id": "opt2", "text": "Option B"}},
			"show_results":      true,
			"allow_change_vote": true,
		},
	}, claims)
	h.CreateThreadRPC(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreateThreadRPC_Unauthenticated(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"board_id": "550e8400-e29b-41d4-a716-446655440000",
		"title":    "Test",
		"content":  "Test",
	}, nil)
	h.CreateThreadRPC(c)
	_ = mock

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreateThreadRPC_WhitespaceFields(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	boardID := "550e8400-e29b-41d4-a716-446655440000"

	tests := []struct {
		name    string
		title   string
		content string
	}{
		{"title has spaces only", "   ", "Content"},
		{"title has newlines only", "\n\n\n", "Content"},
		{"content has spaces only", "Title", "   "},
		{"content has newlines only", "Title", "\n\n\n"},
		{"both whitespace only", " \n ", "\t\t"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, w := testutil.NewRPCPostContext(map[string]interface{}{
				"board_id": boardID,
				"title":    tt.title,
				"content":  tt.content,
			}, claims)
			h.CreateThreadRPC(c)
			_ = mock

			if w.Code != http.StatusBadRequest {
				t.Fatalf("expected 400 for title=%q content=%q, got %d: %s", tt.title, tt.content, w.Code, w.Body.String())
			}
		})
	}
}

func TestCreateThreadRPC_MissingFields(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	tests := []struct {
		name string
		body map[string]interface{}
	}{
		{"missing board_id", map[string]interface{}{"title": "T", "content": "C"}},
		{"missing title", map[string]interface{}{"board_id": "550e8400-e29b-41d4-a716-446655440000", "content": "C"}},
		{"missing content", map[string]interface{}{"board_id": "550e8400-e29b-41d4-a716-446655440000", "title": "T"}},
		{"empty board_id", map[string]interface{}{"board_id": "", "title": "T", "content": "C"}},
		{"empty title", map[string]interface{}{"board_id": "550e8400-e29b-41d4-a716-446655440000", "title": "", "content": "C"}},
		{"empty content", map[string]interface{}{"board_id": "550e8400-e29b-41d4-a716-446655440000", "title": "T", "content": ""}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, w := testutil.NewRPCPostContext(tt.body, claims)
			h.CreateThreadRPC(c)
			_ = mock

			if w.Code != http.StatusBadRequest {
				t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
			}
		})
	}
}

func TestCreateThreadRPC_InvalidBoardID(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"board_id": "not-a-uuid",
		"title":    "Test",
		"content":  "Test",
	}, claims)
	h.CreateThreadRPC(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreateThreadRPC_BoardNotFound(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	boardID := "550e8400-e29b-41d4-a716-446655440000"

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM boards WHERE id = \$1\)`).
		WithArgs(boardID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"board_id": boardID,
		"title":    "Test",
		"content":  "Test",
	}, claims)
	h.CreateThreadRPC(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreateThreadRPC_DBErrorOnInsert(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	boardID := "550e8400-e29b-41d4-a716-446655440000"

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM boards WHERE id = \$1\)`).
		WithArgs(boardID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	mock.ExpectBegin()

	mock.ExpectQuery(`(?s).*INSERT INTO threads.*RETURNING.*`).
		WithArgs(boardID, nil, nil, nil, "u1", "Test", "Test",
			nil, nil, sqlmock.AnyArg(), sqlmock.AnyArg(), "localhost:8080").
		WillReturnError(sqlmock.ErrCancelled)

	// No COMMIT, no recomputeStats (error before commit)

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"board_id": boardID,
		"title":    "Test",
		"content":  "Test",
	}, claims)
	h.CreateThreadRPC(c)

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d: %s", w.Code, w.Body.String())
	}
}

// ─── Global topics (раздел / подраздел) ─────────────────────────────────────

func TestCreateThreadRPC_GlobalSection_Success(t *testing.T) {
	h, mock := setupRPCHandlerWithSyncStats(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}

	sectionID := "660e8400-e29b-41d4-a716-446655440000"
	subsectionID := "770e8400-e29b-41d4-a716-446655440000"
	now := time.Now()

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM thread_sections WHERE id = \$1\)`).
		WithArgs(sectionID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM thread_subsections WHERE id = \$1 AND section_id = \$2\)`).
		WithArgs(subsectionID, sectionID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	mock.ExpectBegin()

	mock.ExpectQuery(`(?s).*INSERT INTO threads.*RETURNING.*`).
		WithArgs(nil, nil, sectionID, subsectionID, "u1", "Global topic", "Body",
			nil, nil, sqlmock.AnyArg(), sqlmock.AnyArg(), "localhost:8080").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "board_id", "channel_id", "section_id", "subsection_id", "user_id", "title", "content", "content_json",
			"image_url", "image_urls", "attachments", "post_count", "server_domain",
			"created_at", "updated_at", "is_remote",
		}).AddRow(
			"thread-global", nil, nil, sectionID, subsectionID, "u1", "Global topic", "Body", nil,
			nil, nil, nil, 0, "localhost:8080",
			now, now, false,
		))

	mock.ExpectCommit()

	mock.ExpectExec(`(?s).*UPDATE users.*SET.*post_count.*FROM.*WHERE u.id = \$1`).
		WithArgs("u1").
		WillReturnResult(sqlmock.NewResult(0, 0))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"section_id":    sectionID,
		"subsection_id": subsectionID,
		"title":         "Global topic",
		"content":       "Body",
	}, claims)
	h.CreateThreadRPC(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", w.Code, w.Body.String())
	}

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse response: %v", err)
	}
	data, _ := json.Marshal(resp.Data)
	var thread models.Thread
	if err := json.Unmarshal(data, &thread); err != nil {
		t.Fatalf("response data is not a valid Thread: %v", err)
	}
	if thread.SectionID == nil || *thread.SectionID != sectionID {
		t.Fatalf("expected section_id %q, got %v", sectionID, thread.SectionID)
	}
	if thread.SubsectionID == nil || *thread.SubsectionID != subsectionID {
		t.Fatalf("expected subsection_id %q, got %v", subsectionID, thread.SubsectionID)
	}
}

func TestCreateThreadRPC_GlobalSection_BadFormat(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser"}

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"section_id": "not-a-uuid",
		"title":      "T",
		"content":    "C",
	}, claims)
	h.CreateThreadRPC(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreateThreadRPC_GlobalSection_NotFound(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser"}

	sectionID := "660e8400-e29b-41d4-a716-446655440000"
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM thread_sections WHERE id = \$1\)`).
		WithArgs(sectionID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"section_id": sectionID,
		"title":      "T",
		"content":    "C",
	}, claims)
	h.CreateThreadRPC(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreateThreadRPC_GlobalSection_SubsectionMismatch(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser"}

	sectionID := "660e8400-e29b-41d4-a716-446655440000"
	subsectionID := "770e8400-e29b-41d4-a716-446655440000"

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM thread_sections WHERE id = \$1\)`).
		WithArgs(sectionID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM thread_subsections WHERE id = \$1 AND section_id = \$2\)`).
		WithArgs(subsectionID, sectionID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"section_id":    sectionID,
		"subsection_id": subsectionID,
		"title":         "T",
		"content":       "C",
	}, claims)
	h.CreateThreadRPC(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

func TestCreateThreadRPC_GlobalSection_ChannelRejected(t *testing.T) {
	h, mock := setupRPCHandler(t)
	claims := &auth.Claims{UserID: "u1", Username: "testuser"}

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"section_id": "660e8400-e29b-41d4-a716-446655440000",
		"channel_id": "880e8400-e29b-41d4-a716-446655440000",
		"title":      "T",
		"content":    "C",
	}, claims)
	h.CreateThreadRPC(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

// ─── GetThreadLikesBatch ────────────────────────────────────────────────────

func TestGetThreadLikesBatch_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)

	t1 := "550e8400-e29b-41d4-a716-446655440000"
	t2 := "550e8400-e29b-41d4-a716-446655440001"

	// M-1: the batch count must filter private boards/channels for anonymous
	// callers (invisible threads report count 0).
	mock.ExpectQuery(`(?s)SELECT tl\.thread_id, COUNT\(\*\) FROM thread_likes tl LEFT JOIN threads t ON tl\.thread_id = t\.id LEFT JOIN boards b ON t\.board_id = b\.id LEFT JOIN channels ch ON t\.channel_id = ch\.id WHERE tl\.thread_id IN \(\$1,\$2\) AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*GROUP BY tl\.thread_id`).
		WithArgs(t1, t2).
		WillReturnRows(sqlmock.NewRows([]string{"thread_id", "count"}).AddRow(t1, 5).AddRow(t2, 2))

	c, w := testutil.NewRPCGETContext(map[string]string{"thread_ids": t1 + "," + t2})
	h.GetThreadLikesBatch(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
}

func TestGetThreadLikesBatch_Empty(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCGETContext(map[string]string{"thread_ids": ""})
	h.GetThreadLikesBatch(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetThreadLikesBatch_WithUser(t *testing.T) {
	h, mock := setupRPCHandler(t)

	t1 := "550e8400-e29b-41d4-a716-446655440000"
	t2 := "550e8400-e29b-41d4-a716-446655440001"
	uid := "660e8400-e29b-41d4-a716-446655440001"

	mock.ExpectQuery(`(?s)SELECT tl\.thread_id, COUNT\(\*\) FROM thread_likes tl LEFT JOIN threads t ON tl\.thread_id = t\.id.*WHERE tl\.thread_id IN \(\$1,\$2\) AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*GROUP BY tl\.thread_id`).
		WithArgs(t1, t2, uid, uid).
		WillReturnRows(sqlmock.NewRows([]string{"thread_id", "count"}).AddRow(t1, 3).AddRow(t2, 0))

	mock.ExpectQuery(`(?s)SELECT tl\.thread_id, tl\.reaction_emoji, tl\.custom_emoji_id::text FROM thread_likes tl LEFT JOIN threads t ON tl\.thread_id = t\.id.*WHERE tl\.user_id = \$1 AND tl\.thread_id IN \(\$2,\$3\) AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*`).
		WithArgs(uid, t1, t2, uid, uid).
		WillReturnRows(sqlmock.NewRows([]string{"thread_id", "reaction_emoji", "custom_emoji_id"}).AddRow(t1, "❤️", nil))

	c, w := testutil.NewRPCGETContext(map[string]string{
		"thread_ids": t1 + "," + t2,
		"user_uuid":  uid,
	})
	c.Set("claims", &auth.Claims{UserID: uid})
	h.GetThreadLikesBatch(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

// ─── GetPostLikesBatch ───────────────────────────────────────────────────────

func TestGetPostLikesBatch_Success(t *testing.T) {
	h, mock := setupRPCHandler(t)

	p1 := "550e8400-e29b-41d4-a716-446655440000"
	p2 := "550e8400-e29b-41d4-a716-446655440001"

	// M-1: same visibility gate as GetThreadLikesBatch.
	mock.ExpectQuery(`(?s)SELECT pl\.post_id, COUNT\(\*\) FROM post_likes pl LEFT JOIN posts p ON pl\.post_id = p\.id.*WHERE pl\.post_id IN \(\$1,\$2\) AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*GROUP BY pl\.post_id`).
		WithArgs(p1, p2).
		WillReturnRows(sqlmock.NewRows([]string{"post_id", "count"}).AddRow(p1, 5).AddRow(p2, 2))

	c, w := testutil.NewRPCGETContext(map[string]string{"post_ids": p1 + "," + p2})
	h.GetPostLikesBatch(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}

	// Verify per-post items come back in order
	data, err := json.Marshal(resp.Data)
	if err != nil {
		t.Fatalf("failed to marshal data: %v", err)
	}
	var items []PostLikeBatchItem
	if err := json.Unmarshal(data, &items); err != nil {
		t.Fatalf("failed to parse items: %v", err)
	}
	if len(items) != 2 || items[0].PostID != p1 || items[0].Count != 5 || items[1].PostID != p2 || items[1].Count != 2 {
		t.Fatalf("unexpected batch result: %+v", items)
	}
}

func TestGetPostLikesBatch_Empty(t *testing.T) {
	h, mock := setupRPCHandler(t)

	c, w := testutil.NewRPCGETContext(map[string]string{"post_ids": ""})
	h.GetPostLikesBatch(c)
	_ = mock

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestGetPostLikesBatch_WithUser(t *testing.T) {
	h, mock := setupRPCHandler(t)

	p1 := "550e8400-e29b-41d4-a716-446655440000"
	p2 := "550e8400-e29b-41d4-a716-446655440001"
	uid := "660e8400-e29b-41d4-a716-446655440001"

	mock.ExpectQuery(`(?s)SELECT pl\.post_id, COUNT\(\*\) FROM post_likes pl LEFT JOIN posts p ON pl\.post_id = p\.id.*WHERE pl\.post_id IN \(\$1,\$2\) AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*GROUP BY pl\.post_id`).
		WithArgs(p1, p2, uid, uid).
		WillReturnRows(sqlmock.NewRows([]string{"post_id", "count"}).AddRow(p1, 3).AddRow(p2, 0))

	mock.ExpectQuery(`(?s)SELECT pl\.post_id, pl\.reaction_emoji, pl\.custom_emoji_id::text FROM post_likes pl LEFT JOIN posts p ON pl\.post_id = p\.id.*WHERE pl\.user_id = \$1 AND pl\.post_id IN \(\$2,\$3\) AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*`).
		WithArgs(uid, p1, p2, uid, uid).
		WillReturnRows(sqlmock.NewRows([]string{"post_id", "reaction_emoji", "custom_emoji_id"}).AddRow(p1, "🔥", nil))

	c, w := testutil.NewRPCGETContext(map[string]string{
		"post_ids":  p1 + "," + p2,
		"user_uuid": uid,
	})
	c.Set("claims", &auth.Claims{UserID: uid})
	h.GetPostLikesBatch(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
	data, err := json.Marshal(resp.Data)
	if err != nil {
		t.Fatalf("failed to marshal data: %v", err)
	}
	var items []PostLikeBatchItem
	if err := json.Unmarshal(data, &items); err != nil {
		t.Fatalf("failed to parse items: %v", err)
	}
	// p1 liked by the user, p2 not
	if len(items) != 2 || !items[0].IsLiked || items[1].IsLiked {
		t.Fatalf("unexpected is_liked flags: %+v", items)
	}
}

// TestGetPostLikesBatch_MemberSeesPrivateBoard pins the M-1 member branch in
// the batch path: a board owner/member still gets real counts and is_liked on
// a private board. The predicate uses the authenticated viewer (not the
// client-passed user_uuid) at $2/$3 (count) and $3/$4 (is_liked).
func TestGetPostLikesBatch_MemberSeesPrivateBoard(t *testing.T) {
	h, mock := setupRPCHandler(t)

	p1 := "550e8400-e29b-41d4-a716-446655440000"
	viewer := "770e8400-e29b-41d4-a716-446655440002"
	uid := viewer

	mock.ExpectQuery(`(?s)SELECT pl\.post_id, COUNT\(\*\) FROM post_likes pl LEFT JOIN posts p ON pl\.post_id = p\.id.*WHERE pl\.post_id IN \(\$1\) AND \(COALESCE\(b\.visibility, 'public'\) != 'private' OR b\.owner_id::text = \$2.*`).
		WithArgs(p1, viewer, viewer).
		WillReturnRows(sqlmock.NewRows([]string{"post_id", "count"}).AddRow(p1, 5))

	mock.ExpectQuery(`(?s)SELECT pl\.post_id, pl\.reaction_emoji, pl\.custom_emoji_id::text FROM post_likes pl LEFT JOIN posts p ON pl\.post_id = p\.id.*WHERE pl\.user_id = \$1 AND pl\.post_id IN \(\$2\) AND \(COALESCE\(b\.visibility, 'public'\) != 'private' OR b\.owner_id::text = \$3.*`).
		WithArgs(uid, p1, viewer, viewer).
		WillReturnRows(sqlmock.NewRows([]string{"post_id", "reaction_emoji", "custom_emoji_id"}).AddRow(p1, "❤️", nil))

	c, w := testutil.NewRPCGETContext(map[string]string{
		"post_ids":  p1,
		"user_uuid": uid,
	})
	c.Set("claims", &auth.Claims{UserID: viewer})
	h.GetPostLikesBatch(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestGetPostLikesBatch_InvalidUUIDsSkipped(t *testing.T) {
	h, mock := setupRPCHandler(t)

	p1 := "550e8400-e29b-41d4-a716-446655440000"

	// "not-a-uuid" must be skipped silently, leaving a single-placeholder query
	mock.ExpectQuery(`(?s)SELECT pl\.post_id, COUNT\(\*\) FROM post_likes pl.*WHERE pl\.post_id IN \(\$1\) AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*GROUP BY pl\.post_id`).
		WithArgs(p1).
		WillReturnRows(sqlmock.NewRows([]string{"post_id", "count"}).AddRow(p1, 7))

	c, w := testutil.NewRPCGETContext(map[string]string{"post_ids": p1 + ",not-a-uuid"})
	h.GetPostLikesBatch(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

// ── unified stats: a reply must also refresh the thread author ──
//
// The thread author's garma includes "replies by others in my threads", so a
// reply changes their number even though they did nothing. Only the commenter
// used to be refreshed, leaving that term stale until the author's next action.
func TestCreatePostRPC_RecomputesThreadAuthor(t *testing.T) {
	h, mock := setupRPCHandler(t)
	var got []string
	h.recomputeStatsFn = func(_ *sql.DB, userID string) { got = append(got, userID) }

	claims := &auth.Claims{UserID: "u1", Username: "testuser", Domain: "localhost:8080"}
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	now := time.Now()

	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM threads WHERE id = \$1\)`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	mock.ExpectQuery(`(?s).*INSERT INTO posts.*RETURNING.*`).
		WithArgs(threadID, "u1", "Test post content",
			nil, nil, sqlmock.AnyArg(), sqlmock.AnyArg(), nil, false, nil, "localhost:8080").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "thread_id", "user_id", "content", "content_json",
			"image_url", "image_urls", "attachments", "reply_to", "is_private",
			"private_recipient_id", "server_domain", "created_at", "is_remote",
		}).AddRow(
			"post-1", threadID, "u1", "Test post content", nil,
			nil, nil, nil, nil, false,
			nil, "localhost:8080", now, false,
		))

	mock.ExpectExec(`UPDATE threads SET post_count = post_count \+ 1, updated_at = NOW\(\) WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnResult(sqlmock.NewResult(0, 1))

	mock.ExpectQuery(`SELECT user_id FROM threads WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"user_id"}).AddRow("author-9"))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{
		"thread_id": threadID,
		"content":   "Test post content",
	}, claims)
	h.CreatePostRPC(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", w.Code, w.Body.String())
	}
	if len(got) != 2 || got[0] != "u1" || got[1] != "author-9" {
		t.Fatalf("expected recompute [u1 author-9] (commenter then thread author), got %v", got)
	}
}

// TestGetAvatarHistory_FriendsOnlyAudience proves the dedicated
// avatar_history_visibility audience is enforced: a signed-in non-friend of a
// public profile with the history set to "friends" gets nothing, and the
// history query never runs.
func TestGetAvatarHistory_FriendsOnlyAudience(t *testing.T) {
	h, mock := setupRPCHandler(t)

	targetID := "660e8400-e29b-41d4-a716-446655440001"
	viewerID := "660e8400-e29b-41d4-a716-446655440002"
	payload := []byte(`{"avatar_history_visibility":"friends"}`)

	mock.ExpectQuery(`SELECT u.id::text, COALESCE\(ps.private_profile, false\),.*FROM users u`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "private_profile", "private_hide_avatar", "private_hide_stats", "show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me"}).
			AddRow(targetID, false, false, false, true, "custom", false, payload, false, false))
	// The viewer is not a mutual friend, so the friends-only audience denies.
	mock.ExpectQuery(`SELECT user1_id::text, user2_id::text FROM friendships`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user1_id", "user2_id"}))

	c, w := testutil.NewRPCPostContext(map[string]string{"user_uuid": targetID}, &auth.Claims{UserID: viewerID})
	h.GetAvatarHistory(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
	if data, ok := resp.Data.([]interface{}); !ok || len(data) != 0 {
		t.Fatalf("expected empty avatar history for a friends-only audience, got %v", resp.Data)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

// TestGetAvatarHistory_HistoryVisibleToFriend is the positive side of the same
// audience: a mutual friend still gets the list.
func TestGetAvatarHistory_HistoryVisibleToFriend(t *testing.T) {
	h, mock := setupRPCHandler(t)

	targetID := "660e8400-e29b-41d4-a716-446655440001"
	viewerID := "660e8400-e29b-41d4-a716-446655440002"
	payload := []byte(`{"avatar_history_visibility":"friends"}`)

	mock.ExpectQuery(`SELECT u.id::text, COALESCE\(ps.private_profile, false\),.*FROM users u`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "private_profile", "private_hide_avatar", "private_hide_stats", "show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me"}).
			AddRow(targetID, false, false, false, true, "custom", false, payload, false, false))
	mock.ExpectQuery(`SELECT user1_id::text, user2_id::text FROM friendships`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"user1_id", "user2_id"}).AddRow(viewerID, targetID))
	mock.ExpectQuery(`(?s).*SELECT id, avatar_url, uploaded_at, is_current, is_animated.*FROM avatar_history.*WHERE user_id = \$1.*ORDER BY uploaded_at DESC`).
		WithArgs(targetID).
		WillReturnRows(sqlmock.NewRows([]string{"id", "avatar_url", "uploaded_at", "is_current", "is_animated"}).
			AddRow("a1", "u1/avatar.png", time.Now(), true, false))

	c, w := testutil.NewRPCPostContext(map[string]string{"user_uuid": targetID}, &auth.Claims{UserID: viewerID})
	h.GetAvatarHistory(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse: %v", err)
	}
	if data, ok := resp.Data.([]interface{}); !ok || len(data) != 1 {
		t.Fatalf("expected 1 avatar history row for a friend, got %v", resp.Data)
	}
}
