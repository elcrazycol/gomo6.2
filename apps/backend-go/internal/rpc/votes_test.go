package rpc

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/testutil"
)

func decodeVote(t *testing.T, body []byte) map[string]interface{} {
	t.Helper()
	var resp models.APIResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		t.Fatalf("failed to decode response: %v (%s)", err, string(body))
	}
	data, _ := resp.Data.(map[string]interface{})
	if data == nil {
		t.Fatalf("expected object data, got %s", string(body))
	}
	return data
}

func TestSetThreadVote_UpvoteInsertsAndReturnsScore(t *testing.T) {
	h, mock := setupRPCHandler(t)
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	userID := "660e8400-e29b-41d4-a716-446655440001"
	authorID := "770e8400-e29b-41d4-a716-446655440001"
	statsCalls := 0
	h.recomputeStatsFn = func(_ *sql.DB, _ string) { statsCalls++ }

	mock.ExpectQuery(`SELECT COALESCE\(user_id::text, ''\), '' FROM threads WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"author", "owner"}).AddRow(authorID, ""))
	mock.ExpectQuery(`(?s)SELECT EXISTS \( SELECT 1 FROM threads t.*WHERE t\.id = \$1 AND \(COALESCE\(b\.visibility, 'public'\) != 'private'`).
		WithArgs(threadID, userID, userID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT value FROM thread_votes WHERE thread_id = \$1 AND user_id = \$2 FOR UPDATE`).
		WithArgs(threadID, userID).
		WillReturnError(sql.ErrNoRows)
	mock.ExpectExec(`(?s)INSERT INTO thread_votes \(thread_id, user_id, value, created_at, updated_at\).*ON CONFLICT`).
		WithArgs(threadID, userID, 1).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery(`SELECT upvotes_count, downvotes_count FROM threads WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"upvotes_count", "downvotes_count"}).AddRow(1, 0))
	mock.ExpectCommit()

	c, w := testutil.NewRPCPostContext(map[string]interface{}{"value": 1}, &auth.Claims{UserID: userID})
	c.Params = gin.Params{{Key: "id", Value: threadID}}
	h.SetThreadVote(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data := decodeVote(t, w.Body.Bytes())
	if data["vote_score"] != float64(1) || data["my_vote"] != float64(1) || data["upvotes_count"] != float64(1) {
		t.Fatalf("unexpected vote response: %s", w.Body.String())
	}
	if statsCalls != 2 {
		t.Fatalf("expected author+voter stats recompute, got %d calls", statsCalls)
	}
}

func TestSetThreadVote_SwitchUpToDown(t *testing.T) {
	h, mock := setupRPCHandler(t)
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	userID := "660e8400-e29b-41d4-a716-446655440001"
	authorID := "770e8400-e29b-41d4-a716-446655440001"
	statsCalls := 0
	h.recomputeStatsFn = func(_ *sql.DB, _ string) { statsCalls++ }

	mock.ExpectQuery(`SELECT COALESCE\(user_id::text, ''\), '' FROM threads WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"author", "owner"}).AddRow(authorID, ""))
	mock.ExpectQuery(`(?s)SELECT EXISTS \( SELECT 1 FROM threads t`).
		WithArgs(threadID, userID, userID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT value FROM thread_votes WHERE thread_id = \$1 AND user_id = \$2 FOR UPDATE`).
		WithArgs(threadID, userID).
		WillReturnRows(sqlmock.NewRows([]string{"value"}).AddRow(1))
	mock.ExpectExec(`(?s)INSERT INTO thread_votes`).
		WithArgs(threadID, userID, -1).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery(`SELECT upvotes_count, downvotes_count FROM threads WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"upvotes_count", "downvotes_count"}).AddRow(0, 1))
	mock.ExpectCommit()

	c, w := testutil.NewRPCPostContext(map[string]interface{}{"value": -1}, &auth.Claims{UserID: userID})
	c.Params = gin.Params{{Key: "id", Value: threadID}}
	h.SetThreadVote(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data := decodeVote(t, w.Body.Bytes())
	if data["vote_score"] != float64(-1) || data["my_vote"] != float64(-1) {
		t.Fatalf("unexpected vote response: %s", w.Body.String())
	}
	if statsCalls != 2 {
		t.Fatalf("expected stats recompute on upvote removal, got %d", statsCalls)
	}
}

func TestSetThreadVote_ZeroRemovesVote(t *testing.T) {
	h, mock := setupRPCHandler(t)
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	userID := "660e8400-e29b-41d4-a716-446655440001"
	authorID := "770e8400-e29b-41d4-a716-446655440001"
	h.recomputeStatsFn = func(_ *sql.DB, _ string) {}

	mock.ExpectQuery(`SELECT COALESCE\(user_id::text, ''\), '' FROM threads WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"author", "owner"}).AddRow(authorID, ""))
	mock.ExpectQuery(`(?s)SELECT EXISTS \( SELECT 1 FROM threads t`).
		WithArgs(threadID, userID, userID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT value FROM thread_votes WHERE thread_id = \$1 AND user_id = \$2 FOR UPDATE`).
		WithArgs(threadID, userID).
		WillReturnRows(sqlmock.NewRows([]string{"value"}).AddRow(1))
	mock.ExpectExec(`DELETE FROM thread_votes WHERE thread_id = \$1 AND user_id = \$2`).
		WithArgs(threadID, userID).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery(`SELECT upvotes_count, downvotes_count FROM threads WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"upvotes_count", "downvotes_count"}).AddRow(0, 0))
	mock.ExpectCommit()

	c, w := testutil.NewRPCPostContext(map[string]interface{}{"value": 0}, &auth.Claims{UserID: userID})
	c.Params = gin.Params{{Key: "id", Value: threadID}}
	h.SetThreadVote(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data := decodeVote(t, w.Body.Bytes())
	if data["vote_score"] != float64(0) || data["my_vote"] != float64(0) {
		t.Fatalf("unexpected vote response: %s", w.Body.String())
	}
}

func TestSetThreadVote_RejectsInvalidValueAndGuest(t *testing.T) {
	h, _ := setupRPCHandler(t)
	threadID := "550e8400-e29b-41d4-a716-446655440000"

	c, w := testutil.NewRPCPostContext(map[string]interface{}{"value": 2}, &auth.Claims{UserID: "u1"})
	c.Params = gin.Params{{Key: "id", Value: threadID}}
	h.SetThreadVote(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for value=2, got %d", w.Code)
	}

	c2, w2 := testutil.NewRPCPostContext(map[string]interface{}{"value": 1}, nil)
	c2.Params = gin.Params{{Key: "id", Value: threadID}}
	h.SetThreadVote(c2)
	if w2.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for guest, got %d", w2.Code)
	}
}

func TestSetThreadVote_HiddenContentReturns404(t *testing.T) {
	h, mock := setupRPCHandler(t)
	threadID := "550e8400-e29b-41d4-a716-446655440000"
	userID := "660e8400-e29b-41d4-a716-446655440001"
	authorID := "770e8400-e29b-41d4-a716-446655440001"

	mock.ExpectQuery(`SELECT COALESCE\(user_id::text, ''\), '' FROM threads WHERE id = \$1`).
		WithArgs(threadID).
		WillReturnRows(sqlmock.NewRows([]string{"author", "owner"}).AddRow(authorID, ""))
	mock.ExpectQuery(`(?s)SELECT EXISTS \( SELECT 1 FROM threads t`).
		WithArgs(threadID, userID, userID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	c, w := testutil.NewRPCPostContext(map[string]interface{}{"value": 1}, &auth.Claims{UserID: userID})
	c.Params = gin.Params{{Key: "id", Value: threadID}}
	h.SetThreadVote(c)
	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for hidden thread, got %d", w.Code)
	}
}

func TestSetWallPostVote_WritesVoteWithWallOwner(t *testing.T) {
	h, mock := setupRPCHandler(t)
	postID := "550e8400-e29b-41d4-a716-446655440000"
	userID := "660e8400-e29b-41d4-a716-446655440001"
	authorID := "770e8400-e29b-41d4-a716-446655440001"
	h.recomputeStatsFn = func(_ *sql.DB, _ string) {}

	mock.ExpectQuery(`SELECT COALESCE\(author_id::text, ''\), COALESCE\(user_id::text, ''\) FROM profile_wall_posts WHERE id = \$1`).
		WithArgs(postID).
		WillReturnRows(sqlmock.NewRows([]string{"author", "owner"}).AddRow(authorID, userID))
	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT value FROM profile_wall_post_votes WHERE post_id = \$1 AND user_id = \$2 FOR UPDATE`).
		WithArgs(postID, userID).
		WillReturnError(sql.ErrNoRows)
	mock.ExpectExec(`(?s)INSERT INTO profile_wall_post_votes`).
		WithArgs(postID, userID, 1).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery(`SELECT upvotes_count, downvotes_count FROM profile_wall_posts WHERE id = \$1`).
		WithArgs(postID).
		WillReturnRows(sqlmock.NewRows([]string{"upvotes_count", "downvotes_count"}).AddRow(1, 0))
	mock.ExpectCommit()

	c, w := testutil.NewRPCPostContext(map[string]interface{}{"value": 1}, &auth.Claims{UserID: userID})
	c.Params = gin.Params{{Key: "id", Value: postID}}
	h.SetWallPostVote(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data := decodeVote(t, w.Body.Bytes())
	if data["vote_score"] != float64(1) || data["my_vote"] != float64(1) {
		t.Fatalf("unexpected wall vote response: %s", w.Body.String())
	}
}

func TestGetThreadVotesBatch_GuestGetsScores(t *testing.T) {
	h, mock := setupRPCHandler(t)
	t1 := "550e8400-e29b-41d4-a716-446655440000"
	t2 := "550e8400-e29b-41d4-a716-446655440001"

	mock.ExpectQuery(`(?s)SELECT t\.id::text,.*COALESCE\(tv\.value, 0\)::int.*FROM threads t.*LEFT JOIN thread_votes tv.*WHERE t\.id IN \(\$1,\$2\) AND \(COALESCE\(b\.visibility, 'public'\) != 'private'.*`).
		WithArgs(t1, t2, "").
		WillReturnRows(sqlmock.NewRows([]string{"id", "score", "up", "down", "my_vote"}).
			AddRow(t1, 4, 5, 1, 0))

	c, w := testutil.NewRPCGETContext(map[string]string{"thread_ids": t1 + "," + t2})
	h.GetThreadVotesBatch(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Data []threadVoteBatchItem `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(resp.Data) != 2 {
		t.Fatalf("expected 2 items, got %d", len(resp.Data))
	}
	if resp.Data[0].ThreadID != t1 || resp.Data[0].VoteScore != 4 || resp.Data[0].UpvotesCount != 5 || resp.Data[0].DownvotesCount != 1 {
		t.Fatalf("unexpected first row: %+v", resp.Data[0])
	}
	if resp.Data[1].ThreadID != t2 || resp.Data[1].VoteScore != 0 {
		t.Fatalf("missing thread must come back zeroed: %+v", resp.Data[1])
	}
}

func TestGetWallPostVotesBatch_GuestGetsScore(t *testing.T) {
	h, mock := setupRPCHandler(t)
	p1 := "550e8400-e29b-41d4-a716-446655440000"

	mock.ExpectQuery(`(?s)SELECT p\.id::text,.*FROM profile_wall_posts p.*LEFT JOIN privacy_settings ps.*LEFT JOIN profile_wall_post_votes v.*WHERE p\.id IN \(\$1\) AND.*`).
		WithArgs(p1, "").
		WillReturnRows(sqlmock.NewRows([]string{"id", "score", "up", "down", "my_vote"}).
			AddRow(p1, -2, 1, 3, 0))

	c, w := testutil.NewRPCGETContext(map[string]string{"post_ids": p1})
	h.GetWallPostVotesBatch(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Data []wallPostVoteBatchItem `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(resp.Data) != 1 || resp.Data[0].VoteScore != -2 || resp.Data[0].DownvotesCount != 3 {
		t.Fatalf("unexpected batch response: %+v", resp.Data)
	}
}
