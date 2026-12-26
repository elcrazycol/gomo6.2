package handlers

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"database/sql"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/models"
)

// ──────────────────────────── GetThreads ────────────────────────────

// TestGetThreads_HidesAvatarForHiddenAuthor is the production regression:
// a guest listing threads by an author with private_hide_avatar on a public
// profile must get avatar_url null — the photo never reaches the client.
func TestGetThreads_HidesAvatarForHiddenAuthor(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newGETContext("/api/v1/threads", nil)

	rows := sqlmock.NewRows(threadRowColumns).AddRow(
		"t1", 315, "b1", nil, "author-1", "Thread Title", "Thread content", nil,
		nil, "[]", "[]", "[]", 5, "localhost:8080",
		time.Now(), time.Now(), false, "alice", 42, "avatar1", false, nil, nil,
		"general", "General", false, false, 0,
	)

	mock.ExpectQuery(`SELECT t\.id.*FROM threads t.*ORDER BY t\.updated_at DESC.*LIMIT \$1 OFFSET \$2`).
		WithArgs(50, 0).
		WillReturnRows(rows)

	// Author content is public, avatar is hidden from non-friends.
	expectPrivacyBatch(mock, privacyBatchRow{id: "author-1", hideAvatar: true})

	handler.GetThreads(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}
	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	items, ok := resp.Data.([]interface{})
	if !ok || len(items) != 1 {
		t.Fatalf("expected 1 thread, got %v", resp.Data)
	}
	first, ok := items[0].(map[string]interface{})
	if !ok {
		t.Fatalf("expected thread object, got %T", items[0])
	}
	if av, present := first["avatar_url"]; present && av != nil {
		t.Fatalf("expected hidden avatar to be stripped, got %v", av)
	}
}

func TestGetThreads_Success_NoFilter(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newGETContext("/api/v1/threads", nil)

	rows := sqlmock.NewRows([]string{
		"id", "public_id", "board_id", "channel_id", "user_id", "title", "content", "content_json",
		"image_url", "image_urls", "attachments", "tags", "post_count", "server_domain",
		"created_at", "updated_at", "is_remote", "username", "user_public_id", "avatar_url", "is_anonymous",
		"display_name", "nickname_emoji_id",
		"board_slug", "board_name", "board_is_gomosub", "board_is_rules_board",
		"views_count",
	}).AddRow(
		"t1", 315, "b1", nil, "u1", "Thread Title", "Thread content", nil,
		nil, "[]", "[]", "[]", 5, "localhost:8080",
		time.Now(), time.Now(), false, "testuser", 42, nil, false, nil, nil,
		"general", "General", false, false, 0,
	).AddRow(
		"t2", 316, "b2", nil, "u2", "Another Thread", "More content", nil,
		nil, "[]", "[]", "[]", 3, "localhost:8080",
		time.Now(), time.Now(), false, "user2", 43, nil, false, nil, nil,
		"general", "General", false, false, 0,
	)

	mock.ExpectQuery(`SELECT t\.id.*FROM threads t.*ORDER BY t\.updated_at DESC.*LIMIT \$1 OFFSET \$2`).
		WithArgs(50, 0).
		WillReturnRows(rows)

	expectContentHidden(mock)
	handler.GetThreads(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if resp.Error != nil {
		t.Fatalf("unexpected error: %s", *resp.Error)
	}
}

func TestGetThreads_Success_WithBoardFilter(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newGETContext("/api/v1/threads", map[string]string{
		"board_id": "eq.b1",
	})

	rows := sqlmock.NewRows([]string{
		"id", "public_id", "board_id", "channel_id", "user_id", "title", "content", "content_json",
		"image_url", "image_urls", "attachments", "tags", "post_count", "server_domain",
		"created_at", "updated_at", "is_remote", "username", "user_public_id", "avatar_url", "is_anonymous",
		"display_name", "nickname_emoji_id",
		"board_slug", "board_name", "board_is_gomosub", "board_is_rules_board",
		"views_count",
	}).AddRow(
		"t1", 315, "b1", nil, "u1", "Thread Title", "Thread content", nil,
		nil, "[]", "[]", "[]", 5, "localhost:8080",
		time.Now(), time.Now(), false, "testuser", 42, nil, false, nil, nil,
		"general", "General", false, false, 0,
	)

	mock.ExpectQuery(`SELECT t\.id.*FROM threads t.*WHERE t\.board_id = \$1.*ORDER BY t\.updated_at DESC.*LIMIT \$2 OFFSET \$3`).
		WithArgs("b1", 50, 0).
		WillReturnRows(rows)

	expectContentHidden(mock)
	handler.GetThreads(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}

func TestGetThreads_ChannelGatePresentForMembers(t *testing.T) {
	// A member without the server view grant must get the channel-visibility
	// predicate in the list query (the DB enforces it; here we lock the
	// wiring: the gate and the viewer bind parameter for it).
	handler, mock := setupThreadsHandler(t)
	c, w := newGETContextWithClaims("/api/v1/threads", map[string]string{
		"board_id": "eq.b1",
	}, &auth.Claims{UserID: "viewer"})

	mock.ExpectQuery(`SELECT t\.id.*FROM threads t.*t\.channel_id IS NULL.*LIMIT \$5 OFFSET \$6`).
		WithArgs("b1", "viewer", "viewer", "viewer", 50, 0).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "public_id", "board_id", "channel_id", "user_id", "title", "content", "content_json",
			"image_url", "image_urls", "attachments", "tags", "post_count", "server_domain",
			"created_at", "updated_at", "is_remote", "username", "user_public_id", "avatar_url", "is_anonymous",
			"display_name", "nickname_emoji_id",
			"board_slug", "board_name", "board_is_gomosub", "board_is_rules_board",
			"views_count",
		}))

	handler.GetThreads(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestGetThreads_DBError(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newGETContext("/api/v1/threads", nil)

	mock.ExpectQuery(`SELECT t\.id.*FROM threads t.*`).
		WithArgs(50, 0).
		WillReturnError(sqlmock.ErrCancelled)

	handler.GetThreads(c)

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", w.Code)
	}
}

// ──────────────────── GetThreads: private-profile privacy ────────────────────

// threadRowColumns lists the SELECT columns of the GetThreads query in order.
var threadRowColumns = []string{
	"id", "public_id", "board_id", "channel_id", "user_id", "title", "content", "content_json",
	"image_url", "image_urls", "attachments", "tags", "post_count", "server_domain",
	"created_at", "updated_at", "is_remote", "username", "user_public_id", "avatar_url", "is_anonymous",
	"display_name", "nickname_emoji_id",
	"board_slug", "board_name", "board_is_gomosub", "board_is_rules_board",
	"views_count",
}

// TestGetThreads_PrivateProfile_NonFriend_GetsEmpty guards the privacy gate in
// GetThreads: a stranger asking for the threads of a private-profile user must
// receive an empty list (200, no rows) — not their thread content.
func TestGetThreads_PrivateProfile_NonFriend_GetsEmpty(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newGETContextWithClaims("/api/v1/threads?user_id=eq.privateUser", nil, &auth.Claims{UserID: "stranger"})

	// Not a mutual friend → hidden → empty response (no list query).
	expectContentHidden(mock, "privateUser")

	handler.GetThreads(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	threads, ok := resp.Data.([]interface{})
	if !ok || len(threads) != 0 {
		t.Fatalf("expected an empty thread list, got %#v", resp.Data)
	}
	if resp.Count == nil || *resp.Count != 0 {
		t.Fatalf("expected count 0, got %v", resp.Count)
	}
}

// TestGetThreads_PrivateProfile_MutualFriend_SeesThreads guards against
// over-blocking: a mutual friend of the private-profile user still gets the
// thread list.
func TestGetThreads_PrivateProfile_MutualFriend_SeesThreads(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newGETContextWithClaims("/api/v1/threads?user_id=eq.privateUser", nil, &auth.Claims{UserID: "friend"})

	// Mutual friend → not hidden → the thread query runs. GetThreads resolves
	// the owner gate and the page redaction in two separate passes.
	expectContentFriends(mock, "privateUser", [2]string{"privateUser", "friend"})

	rows := sqlmock.NewRows(threadRowColumns).AddRow(
		"t1", 315, "b1", nil, "privateUser", "Thread Title", "Thread content", nil,
		nil, "[]", "[]", "[]", 5, "localhost:8080",
		time.Now(), time.Now(), false, "privateuser", 42, nil, false, nil, nil,
		"general", "General", false, false, 0,
	)

	// user_id filter ($1) + private-board filter ($2, $3) + channel gate ($4) + LIMIT/OFFSET ($5, $6).
	mock.ExpectQuery(`SELECT t\.id.*FROM threads t.*WHERE t\.user_id = \$1.*ORDER BY t\.updated_at DESC.*LIMIT \$5 OFFSET \$6`).
		WithArgs("privateUser", "friend", "friend", "friend", 50, 0).
		WillReturnRows(rows)
	expectContentFriends(mock, "privateUser", [2]string{"privateUser", "friend"})

	handler.GetThreads(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	threads, ok := resp.Data.([]interface{})
	if !ok || len(threads) != 1 {
		t.Fatalf("expected 1 thread, got %#v", resp.Data)
	}
}

// TestGetThreads_PublicProfile_AnyViewerSeesThreads guards that a public
// profile's threads remain readable by everyone (the privacy gate must only
// block private profiles).
func TestGetThreads_PublicProfile_AnyViewerSeesThreads(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newGETContextWithClaims("/api/v1/threads?user_id=eq.publicUser", nil, &auth.Claims{UserID: "viewer"})

	// Public profile → the owner gate resolves to public defaults.
	expectPrivacyBatch(mock)

	rows := sqlmock.NewRows(threadRowColumns).AddRow(
		"t1", 315, "b1", nil, "publicUser", "Thread Title", "Thread content", nil,
		nil, "[]", "[]", "[]", 5, "localhost:8080",
		time.Now(), time.Now(), false, "publicuser", 42, nil, false, nil, nil,
		"general", "General", false, false, 0,
	)

	mock.ExpectQuery(`SELECT t\.id.*FROM threads t.*WHERE t\.user_id = \$1.*ORDER BY t\.updated_at DESC.*LIMIT \$5 OFFSET \$6`).
		WithArgs("publicUser", "viewer", "viewer", "viewer", 50, 0).
		WillReturnRows(rows)
	// The page redaction resolves the same author again.
	expectPrivacyBatch(mock)

	handler.GetThreads(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	threads, ok := resp.Data.([]interface{})
	if !ok || len(threads) != 1 {
		t.Fatalf("expected 1 thread, got %#v", resp.Data)
	}
}

// ──────────────────────────── GetThread ────────────────────────────

func TestGetThread_Success(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newGETContext("/api/v1/threads/550e8400-e29b-41d4-a716-446655440000", nil)
	c.Params = []gin.Param{{Key: "id", Value: "550e8400-e29b-41d4-a716-446655440000"}}

	row := sqlmock.NewRows([]string{
		"id", "public_id", "board_id", "channel_id", "user_id", "title", "content", "content_json",
		"image_url", "image_urls", "attachments", "tags", "post_count", "server_domain",
		"created_at", "updated_at", "is_remote", "username", "user_public_id", "avatar_url", "is_anonymous",
		"display_name", "nickname_emoji_id",
		"board_slug", "board_name", "board_is_gomosub", "board_is_rules_board",
		"views_count",
	}).AddRow(
		"550e8400-e29b-41d4-a716-446655440000", 315, "b1", nil, "u1", "Thread Title", "Content", nil,
		nil, "[]", "[]", "[]", 5, "localhost:8080",
		time.Now(), time.Now(), false, "testuser", 42, nil, false, nil, nil,
		"general", "General", false, false, 0,
	)

	mock.ExpectQuery(`SELECT t\.id.*FROM threads t.*WHERE t\.id = \$1`).
		WithArgs("550e8400-e29b-41d4-a716-446655440000").
		WillReturnRows(row)

	expectContentHidden(mock)
	handler.GetThread(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if resp.Error != nil {
		t.Fatalf("unexpected error: %s", *resp.Error)
	}
}

func TestGetThread_NotFound(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newGETContext("/api/v1/threads/550e8400-e29b-41d4-a716-446655440000", nil)
	c.Params = []gin.Param{{Key: "id", Value: "550e8400-e29b-41d4-a716-446655440000"}}

	mock.ExpectQuery(`SELECT t\.id.*FROM threads t.*WHERE t\.id = \$1`).
		WithArgs("550e8400-e29b-41d4-a716-446655440000").
		WillReturnError(sql.ErrNoRows)

	handler.GetThread(c)

	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", w.Code)
	}
}

func TestGetThread_InvalidUUID(t *testing.T) {
	handler, _ := setupThreadsHandler(t)
	c, w := newGETContext("/api/v1/threads/not-a-uuid", nil)
	c.Params = []gin.Param{{Key: "id", Value: "not-a-uuid"}}

	handler.GetThread(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

// ──────────────────────────── DeleteThread ────────────────────────────

func TestDeleteThread_Success(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	// The author (u1) deletes their own thread — no moderation-role check fires.
	c, w := newDELETEPContextWithClaims("/api/v1/threads/t1", nil, nil, &auth.Claims{UserID: "u1", Username: "author"})
	c.Params = []gin.Param{{Key: "id", Value: "t1"}}

	// Get owner + board (user_id is nullable → NULL-safe scan)
	mock.ExpectQuery(`SELECT user_id, board_id FROM threads WHERE id = \$1`).
		WithArgs("t1").
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "board_id"}).AddRow("u1", "b1"))

	// Delete thread
	mock.ExpectExec(`DELETE FROM threads WHERE id = \$1`).
		WithArgs("t1").
		WillReturnResult(sqlmock.NewResult(1, 1))

	handler.DeleteThread(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if resp.Error != nil {
		t.Fatalf("unexpected error: %s", *resp.Error)
	}
}

func TestDeleteThread_NotFound(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newDELETEPContextWithClaims("/api/v1/threads/t1", nil, nil, &auth.Claims{UserID: "u1"})
	c.Params = []gin.Param{{Key: "id", Value: "t1"}}

	mock.ExpectQuery(`SELECT user_id, board_id FROM threads WHERE id = \$1`).
		WithArgs("t1").
		WillReturnError(sql.ErrNoRows)

	handler.DeleteThread(c)

	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", w.Code)
	}
}

func TestDeleteThread_EmptyID(t *testing.T) {
	handler, _ := setupThreadsHandler(t)
	// No id in path and no id in query
	c, w := newDELETEPContext("/api/v1/threads", nil, nil)

	handler.DeleteThread(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

// ─── H1: delete ownership (IDOR fix) ────────────────────────────────────────

// TestDeleteThread_ForeignAuthor_Forbidden proves a stranger cannot delete
// another user's thread: the moderation-role check returns zero rows, so the
// handler must 403 BEFORE issuing the DELETE (sqlmock would fail the test on
// any unexpected DELETE).
func TestDeleteThread_ForeignAuthor_Forbidden(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	// u2 (attacker) targets a thread owned by u1.
	c, w := newDELETEPContextWithClaims("/api/v1/threads/t1", nil, nil, &auth.Claims{UserID: "u2", Username: "attacker"})
	c.Params = []gin.Param{{Key: "id", Value: "t1"}}

	mock.ExpectQuery(`SELECT user_id, board_id FROM threads WHERE id = \$1`).
		WithArgs("t1").
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "board_id"}).AddRow("u1", "b1"))

	mock.ExpectQuery(`SELECT EXISTS \(SELECT 1 FROM user_roles WHERE user_id = \$1 AND role IN \('moderator', 'admin'\)\)`).
		WithArgs("u2").
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))

	handler.DeleteThread(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d: %s", w.Code, w.Body.String())
	}
}

// TestDeleteThread_ModeratorAllowed verifies the moderation flow still works: a
// user holding the moderator role may delete a foreign thread through the same
// endpoint the moderation UI uses.
func TestDeleteThread_ModeratorAllowed(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newDELETEPContextWithClaims("/api/v1/threads/t1", nil, nil, &auth.Claims{UserID: "u2", Username: "mod"})
	c.Params = []gin.Param{{Key: "id", Value: "t1"}}

	mock.ExpectQuery(`SELECT user_id, board_id FROM threads WHERE id = \$1`).
		WithArgs("t1").
		WillReturnRows(sqlmock.NewRows([]string{"user_id", "board_id"}).AddRow("u1", "b1"))

	mock.ExpectQuery(`SELECT EXISTS \(SELECT 1 FROM user_roles WHERE user_id = \$1 AND role IN \('moderator', 'admin'\)\)`).
		WithArgs("u2").
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(1))

	mock.ExpectExec(`DELETE FROM threads WHERE id = \$1`).
		WithArgs("t1").
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectExec(`INSERT INTO moderation_actions`).
		WithArgs("u2", "thread", "t1").
		WillReturnResult(sqlmock.NewResult(0, 1))

	handler.DeleteThread(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestDeleteThread_NotAuthenticated(t *testing.T) {
	handler, _ := setupThreadsHandler(t)
	// No claims on the context — the handler must 401 before any DB access.
	c, w := newDELETEPContext("/api/v1/threads/t1", nil, nil)
	c.Params = []gin.Param{{Key: "id", Value: "t1"}}

	handler.DeleteThread(c)

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d: %s", w.Code, w.Body.String())
	}
}

// ──────────────────────────── UpdateThread ────────────────────────────

const updateThreadSelect = `SELECT user_id, title, content, content_json, image_url, image_urls, attachments, board_id\s+FROM threads WHERE id = \$1`

func updateThreadStoredRow() *sqlmock.Rows {
	return sqlmock.NewRows([]string{
		"user_id", "title", "content", "content_json", "image_url", "image_urls", "attachments", "board_id",
	}).AddRow("u1", "Thread Title", "Old content", nil, nil, "[]", "[]", "b1")
}

func updateThreadResultRows() *sqlmock.Rows {
	return sqlmock.NewRows([]string{
		"id", "board_id", "user_id", "title", "content", "content_json",
		"image_url", "image_urls", "post_count", "server_domain",
		"created_at", "updated_at", "is_remote",
	})
}

func TestUpdateThread_Success(t *testing.T) {
	handler, mock := setupThreadsHandler(t)

	claims := &auth.Claims{UserID: "u1", Username: "testuser"}
	body := map[string]interface{}{
		"content": "Updated content!",
	}
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	c, w := newPUTContext("/api/v1/threads/"+threadID, body, claims, map[string]string{"id": threadID})

	mock.ExpectQuery(updateThreadSelect).
		WithArgs(threadID).
		WillReturnRows(updateThreadStoredRow())

	mock.ExpectBegin()
	updateRow := updateThreadResultRows().AddRow(
		threadID, "b1", "u1", "Thread Title", "Updated content!", nil,
		nil, "[]", 5, "localhost:8080",
		time.Now(), time.Now(), false,
	)

	mock.ExpectQuery(`UPDATE threads SET title = \$1, content = \$2, content_json = \$3,.*updated_at = NOW\(\).*WHERE id = \$7.*RETURNING`).
		WithArgs("Thread Title", "Updated content!", nil, nil, nil, nil, threadID).
		WillReturnRows(updateRow)
	mock.ExpectCommit()

	handler.UpdateThread(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}

	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if resp.Error != nil {
		t.Fatalf("unexpected error: %s", *resp.Error)
	}
}

func TestUpdateThread_NotFound(t *testing.T) {
	handler, mock := setupThreadsHandler(t)

	claims := &auth.Claims{UserID: "u1", Username: "testuser"}
	body := map[string]interface{}{
		"content": "Updated content!",
	}
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	c, w := newPUTContext("/api/v1/threads/"+threadID, body, claims, map[string]string{"id": threadID})

	mock.ExpectQuery(updateThreadSelect).
		WithArgs(threadID).
		WillReturnError(sql.ErrNoRows)

	handler.UpdateThread(c)

	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", w.Code)
	}
}

func TestUpdateThread_Forbidden(t *testing.T) {
	handler, mock := setupThreadsHandler(t)

	claims := &auth.Claims{UserID: "u2", Username: "otheruser"}
	body := map[string]interface{}{
		"content": "Updated content!",
	}
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	c, w := newPUTContext("/api/v1/threads/"+threadID, body, claims, map[string]string{"id": threadID})

	mock.ExpectQuery(updateThreadSelect).
		WithArgs(threadID).
		WillReturnRows(updateThreadStoredRow())

	handler.UpdateThread(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", w.Code)
	}
}

func TestUpdateThread_InvalidID(t *testing.T) {
	handler, _ := setupThreadsHandler(t)

	claims := &auth.Claims{UserID: "u1", Username: "testuser"}
	body := map[string]interface{}{
		"content": "Updated content!",
	}
	c, w := newPUTContext("/api/v1/threads/not-a-uuid", body, claims, map[string]string{"id": "not-a-uuid"})

	handler.UpdateThread(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

// Editing may change the title, replace the document/attachments and re-sync
// hashtags in one write. External media is still rejected like on create.
func TestUpdateThread_TitleMediaAndTags(t *testing.T) {
	handler, mock := setupThreadsHandler(t)

	claims := &auth.Claims{UserID: "u1", Username: "testuser"}
	doc := map[string]interface{}{"type": "doc", "content": []interface{}{map[string]interface{}{"type": "paragraph"}}}
	body := map[string]interface{}{
		"title":        "New title",
		"content":      "Body with #meme",
		"content_json": doc,
		"image_urls":   []string{"u1/photo.png"},
		"attachments": []interface{}{map[string]interface{}{
			"id": "att_1", "url": "/storage/v1/object/content/u1/photo.png", "type": "image",
		}},
		"tags": []string{"meme"},
	}
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	c, w := newPUTContext("/api/v1/threads/"+threadID, body, claims, map[string]string{"id": threadID})

	mock.ExpectQuery(updateThreadSelect).
		WithArgs(threadID).
		WillReturnRows(updateThreadStoredRow())

	mock.ExpectBegin()
	updateRow := updateThreadResultRows().AddRow(
		threadID, nil, "u1", "New title", "Body with #meme", []byte(`{"type":"doc"}`),
		"u1/photo.png", `["u1/photo.png"]`, 5, "localhost:8080",
		time.Now(), time.Now(), false,
	)
	mock.ExpectQuery(`UPDATE threads SET title = \$1, content = \$2, content_json = \$3,.*updated_at = NOW\(\).*WHERE id = \$7.*RETURNING`).
		WithArgs("New title", "Body with #meme", sqlmock.AnyArg(), "u1/photo.png", sqlmock.AnyArg(), sqlmock.AnyArg(), threadID).
		WillReturnRows(updateRow)
	mock.ExpectExec(`DELETE FROM thread_tags WHERE thread_id = \$1`).
		WithArgs(threadID).
		WillReturnResult(sqlmock.NewResult(0, 1))
	// AttachTx resolves the trusted tag and links it.
	mock.ExpectQuery(`SELECT id, slug, name, status, merged_into FROM tags WHERE slug = \$1`).
		WithArgs("meme").
		WillReturnRows(sqlmock.NewRows([]string{"id", "slug", "name", "status", "merged_into"}).
			AddRow("tag-1", "meme", "meme", "trusted", nil))
	mock.ExpectExec(`INSERT INTO thread_tags \(thread_id, tag_id\) VALUES \(\$1, \$2\) ON CONFLICT DO NOTHING`).
		WithArgs(threadID, "tag-1").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE threads t`).
		WithArgs(threadID).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	handler.UpdateThread(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Data models.Thread `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if resp.Data.Title != "New title" {
		t.Fatalf("expected updated title, got %q", resp.Data.Title)
	}
}

func TestUpdateThread_RejectsExternalMedia(t *testing.T) {
	handler, mock := setupThreadsHandler(t)

	claims := &auth.Claims{UserID: "u1", Username: "testuser"}
	body := map[string]interface{}{
		"title":      "Title",
		"content":    "Body",
		"image_urls": []string{"https://example.com/pixel.png"},
	}
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	c, w := newPUTContext("/api/v1/threads/"+threadID, body, claims, map[string]string{"id": threadID})

	mock.ExpectQuery(updateThreadSelect).
		WithArgs(threadID).
		WillReturnRows(updateThreadStoredRow())

	handler.UpdateThread(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d. Body: %s", w.Code, w.Body.String())
	}
}

func TestUpdateThread_TitleOptional(t *testing.T) {
	handler, mock := setupThreadsHandler(t)

	claims := &auth.Claims{UserID: "u1", Username: "testuser"}
	body := map[string]interface{}{
		"content": "Body",
	}
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	c, w := newPUTContext("/api/v1/threads/"+threadID, body, claims, map[string]string{"id": threadID})

	mock.ExpectQuery(updateThreadSelect).
		WithArgs(threadID).
		WillReturnRows(updateThreadStoredRow())

	mock.ExpectBegin()
	updateRow := updateThreadResultRows().AddRow(
		threadID, "b1", "u1", "Thread Title", "Body", nil,
		nil, "[]", 5, "localhost:8080",
		time.Now(), time.Now(), false,
	)
	mock.ExpectQuery(`UPDATE threads SET title = \$1, content = \$2, content_json = \$3,.*updated_at = NOW\(\).*WHERE id = \$7.*RETURNING`).
		WithArgs("Thread Title", "Body", nil, nil, nil, nil, threadID).
		WillReturnRows(updateRow)
	mock.ExpectCommit()

	handler.UpdateThread(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 for title-less edit, got %d. Body: %s", w.Code, w.Body.String())
	}
}

// ── public_id resolution (numeric URL parameters) ───────────────────────────

// TestGetThread_ByPublicID proves /threads/315 resolves against threads.public_id
// and that the payload carries both numbers the frontend needs for links: the
// thread's own public_id and the author's user_public_id.
func TestGetThread_ByPublicID(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newGETContext("/api/v1/threads/315", nil)
	c.Params = []gin.Param{{Key: "id", Value: "315"}}

	row := sqlmock.NewRows([]string{
		"id", "public_id", "board_id", "channel_id", "user_id", "title", "content", "content_json",
		"image_url", "image_urls", "attachments", "tags", "post_count", "server_domain",
		"created_at", "updated_at", "is_remote", "username", "user_public_id", "avatar_url", "is_anonymous",
		"display_name", "nickname_emoji_id",
		"board_slug", "board_name", "board_is_gomosub", "board_is_rules_board",
		"views_count",
	}).AddRow(
		"550e8400-e29b-41d4-a716-446655440000", 315, "b1", nil, "u1", "Thread Title", "Content", nil,
		nil, "[]", "[]", "[]", 5, "localhost:8080",
		time.Now(), time.Now(), false, "testuser", 42, nil, false, nil, nil,
		"general", "General", false, false, 0,
	)

	mock.ExpectQuery(`SELECT t\.id.*FROM threads t.*WHERE t\.public_id = \$1`).
		WithArgs(int64(315)).
		WillReturnRows(row)

	expectContentHidden(mock)
	handler.GetThread(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	var resp struct {
		Data models.ThreadWithBoards `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if resp.Data.PublicID == nil || *resp.Data.PublicID != 315 {
		t.Errorf("thread public_id must round-trip, got %v", resp.Data.PublicID)
	}
	if resp.Data.UserPublicID == nil || *resp.Data.UserPublicID != 42 {
		t.Errorf("author user_public_id must round-trip so the client can link the author, got %v", resp.Data.UserPublicID)
	}
}

// TestGetThreads_PublicIDFilter proves the list endpoint accepts
// ?public_id=eq.315 — the form the frontend uses to resolve a numeric thread URL.
func TestGetThreads_PublicIDFilter(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newGETContext("/api/v1/threads", map[string]string{
		"public_id": "eq.315",
	})

	rows := sqlmock.NewRows(threadRowColumns).AddRow(
		"550e8400-e29b-41d4-a716-446655440000", 315, "b1", nil, "u1", "Thread Title", "Thread content", nil,
		nil, "[]", "[]", "[]", 5, "localhost:8080",
		time.Now(), time.Now(), false, "testuser", 42, nil, false, nil, nil,
		"general", "General", false, false, 0,
	)

	mock.ExpectQuery(`SELECT t\.id.*FROM threads t.*WHERE t\.public_id = \$1.*ORDER BY t\.updated_at DESC.*LIMIT \$2 OFFSET \$3`).
		WithArgs(int64(315), 50, 0).
		WillReturnRows(rows)

	expectContentHidden(mock)
	handler.GetThreads(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

// TestGetThreads_PublicIDFilterInvalid mirrors the profile filter: a malformed
// number is a 400, never a bigint cast error surfacing as a 500.
func TestGetThreads_PublicIDFilterInvalid(t *testing.T) {
	handler, _ := setupThreadsHandler(t)
	c, w := newGETContext("/api/v1/threads", map[string]string{
		"public_id": "eq.abc",
	})

	handler.GetThreads(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

// TestGetThreads_RedactsAnonymousAuthor proves the anonymous-preset contract on
// the listing: the thread survives, but the identity (username, avatar, public
// number, nickname emoji) is replaced by «anon».
func TestGetThreads_RedactsAnonymousAuthor(t *testing.T) {
	handler, mock := setupThreadsHandler(t)
	c, w := newGETContext("/api/v1/threads", nil)

	rows := sqlmock.NewRows(threadRowColumns).AddRow(
		"t1", 315, "b1", nil, "author-1", "Thread Title", "Thread content", nil,
		nil, "[]", "[]", "[]", 5, "localhost:8080",
		time.Now(), time.Now(), false, "alice", 42, "avatar1.png", false, "Alice", "emoji-1",
		"general", "General", false, false, 0,
	)

	mock.ExpectQuery(`SELECT t\.id.*FROM threads t.*ORDER BY t\.updated_at DESC.*LIMIT \$1 OFFSET \$2`).
		WithArgs(50, 0).
		WillReturnRows(rows)

	mock.ExpectQuery(privacyBatchSettingsRe).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows(privacyContentColumns()).
			AddRow("author-1", false, false, false, true, "anonymous", true,
				[]byte(`{"anonymous_mode":true}`), false, false))

	handler.GetThreads(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp models.APIResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	items, ok := resp.Data.([]interface{})
	if !ok || len(items) != 1 {
		t.Fatalf("expected 1 thread, got %v", resp.Data)
	}
	thread := items[0].(map[string]interface{})
	if thread["username"] != "anon" {
		t.Fatalf("expected the anonymous username, got %v", thread["username"])
	}
	if thread["avatar_url"] != nil || thread["user_public_id"] != nil || thread["display_name"] != nil {
		t.Fatalf("anonymous identity fields must be stripped: %#v", thread)
	}
	if thread["is_anonymous"] != true {
		t.Fatalf("expected is_anonymous=true, got %v", thread["is_anonymous"])
	}
}
