package rpc

import (
	"database/sql"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/achievements"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/notifications"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/google/uuid"
)

// Vote values stored in *_votes.value.
const (
	voteDown = -1
	voteNone = 0
	voteUp   = 1
)

type setVoteRequest struct {
	Value *int `json:"value"`
}

type voteResponse struct {
	VoteScore      int `json:"vote_score"`
	MyVote         int `json:"my_vote"`
	UpvotesCount   int `json:"upvotes_count"`
	DownvotesCount int `json:"downvotes_count"`
}

type voteTarget struct {
	// kind selects visibility, notifications and achievements: "thread" or
	// "wall_post".
	kind         string
	table        string // counter-bearing content table
	voteTable    string
	voteIDColumn string // thread_id | post_id
	// ownerQuery returns (authorID, wallOwnerID) as text; wallOwnerID is empty
	// for threads. authorID is the notification recipient / stats owner.
	ownerQuery string
	entityType string // achievements entity type
}

var threadVoteTarget = voteTarget{
	kind:         "thread",
	table:        "threads",
	voteTable:    "thread_votes",
	voteIDColumn: "thread_id",
	ownerQuery:   "SELECT COALESCE(user_id::text, ''), '' FROM threads WHERE id = $1",
	entityType:   "thread",
}

var wallPostVoteTarget = voteTarget{
	kind:         "wall_post",
	table:        "profile_wall_posts",
	voteTable:    "profile_wall_post_votes",
	voteIDColumn: "post_id",
	ownerQuery:   "SELECT COALESCE(author_id::text, ''), COALESCE(user_id::text, '') FROM profile_wall_posts WHERE id = $1",
	entityType:   "wall_post",
}

// postCommentVoteTarget votes on thread comments (rows of `posts`).
var postCommentVoteTarget = voteTarget{
	kind:         "post",
	table:        "posts",
	voteTable:    "post_votes",
	voteIDColumn: "post_id",
	ownerQuery:   "SELECT COALESCE(user_id::text, ''), '' FROM posts WHERE id = $1",
	entityType:   "post",
}

// wallCommentVoteTarget votes on profile wall comments.
var wallCommentVoteTarget = voteTarget{
	kind:         "wall_comment",
	table:        "profile_wall_post_comments",
	voteTable:    "profile_wall_comment_votes",
	voteIDColumn: "comment_id",
	ownerQuery:   "SELECT COALESCE(c.user_id::text, ''), COALESCE(wp.user_id::text, '') FROM profile_wall_post_comments c JOIN profile_wall_posts wp ON wp.id = c.post_id WHERE c.id = $1",
	entityType:   "wall_comment",
}

// SetThreadVote handles PUT /api/v1/threads/:id/vote.
func (h *RPCHandler) SetThreadVote(c *gin.Context) {
	h.setContentVote(c, threadVoteTarget)
}

// SetWallPostVote handles PUT /api/v1/wall-posts/:id/vote.
func (h *RPCHandler) SetWallPostVote(c *gin.Context) {
	h.setContentVote(c, wallPostVoteTarget)
}

// SetPostVote handles PUT /api/v1/posts/:id/vote (thread comments).
func (h *RPCHandler) SetPostVote(c *gin.Context) {
	h.setContentVote(c, postCommentVoteTarget)
}

// SetWallCommentVote handles PUT /api/v1/wall-comments/:id/vote.
func (h *RPCHandler) SetWallCommentVote(c *gin.Context) {
	h.setContentVote(c, wallCommentVoteTarget)
}

func (h *RPCHandler) setContentVote(c *gin.Context, target voteTarget) {
	userID := httpx.AuthenticatedUserID(c)
	if userID == "" {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Not authenticated"))
		return
	}
	contentID := c.Param("id")
	if _, err := uuid.Parse(contentID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid content ID"))
		return
	}
	var body setVoteRequest
	if err := c.ShouldBindJSON(&body); err != nil || body.Value == nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid vote"))
		return
	}
	value := *body.Value
	if value != voteDown && value != voteNone && value != voteUp {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Vote must be -1, 0 or 1"))
		return
	}

	authorID, wallOwnerID, found, err := h.lookupVoteTarget(target, contentID)
	if err != nil {
		httpx.ServerError(c, "content lookup failed", err)
		return
	}
	if !found {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Content not found"))
		return
	}
	visible, err := h.canViewVoteTarget(target, contentID, userID, wallOwnerID)
	if err != nil {
		httpx.ServerError(c, "content visibility check failed", err)
		return
	}
	if !visible {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Content not found"))
		return
	}

	ctx := c.Request.Context()
	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		httpx.ServerError(c, "vote transaction failed", err)
		return
	}
	defer func() { _ = tx.Rollback() }()

	var prev int
	err = tx.QueryRowContext(ctx, `
		SELECT value FROM `+target.voteTable+`
		WHERE `+target.voteIDColumn+` = $1 AND user_id = $2
		FOR UPDATE
	`, contentID, userID).Scan(&prev)
	if err == sql.ErrNoRows {
		prev = voteNone
	} else if err != nil {
		httpx.ServerError(c, "vote lookup failed", err)
		return
	}

	switch value {
	case voteNone:
		if prev != voteNone {
			if _, err := tx.ExecContext(ctx, `
				DELETE FROM `+target.voteTable+`
				WHERE `+target.voteIDColumn+` = $1 AND user_id = $2
			`, contentID, userID); err != nil {
				httpx.ServerError(c, "vote removal failed", err)
				return
			}
		}
	default:
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO `+target.voteTable+` (`+target.voteIDColumn+`, user_id, value, created_at, updated_at)
			VALUES ($1, $2, $3, NOW(), NOW())
			ON CONFLICT (`+target.voteIDColumn+`, user_id) DO UPDATE SET
				value = EXCLUDED.value,
				updated_at = NOW()
			WHERE `+target.voteTable+`.value IS DISTINCT FROM EXCLUDED.value
		`, contentID, userID, value); err != nil {
			httpx.ServerError(c, "vote write failed", err)
			return
		}
	}

	var upvotes, downvotes int
	if err := tx.QueryRowContext(ctx, `
		SELECT upvotes_count, downvotes_count FROM `+target.table+` WHERE id = $1
	`, contentID).Scan(&upvotes, &downvotes); err != nil {
		httpx.ServerError(c, "vote counter read failed", err)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "vote commit failed", err)
		return
	}

	// Side effects run after the commit so a failed write never notifies or
	// dirties stats. Counter columns were already maintained atomically by the
	// DB triggers.
	wasUpvote := prev == voteUp
	isUpvote := value == voteUp
	if wasUpvote != isUpvote {
		h.recomputeStatsFn(h.db, authorID)
		h.recomputeStatsFn(h.db, userID)
	}
	if !wasUpvote && isUpvote {
		h.emitVoteEffects(target, contentID, authorID, wallOwnerID, userID, voteUp)
	}
	if prev != voteDown && value == voteDown {
		h.emitVoteEffects(target, contentID, authorID, wallOwnerID, userID, voteDown)
	}
	h.invalidateVoteCache(target, contentID, wallOwnerID)

	c.JSON(http.StatusOK, models.SuccessResponse(voteResponse{
		VoteScore:      upvotes - downvotes,
		MyVote:         value,
		UpvotesCount:   upvotes,
		DownvotesCount: downvotes,
	}))
}

func (h *RPCHandler) lookupVoteTarget(target voteTarget, contentID string) (authorID, wallOwnerID string, found bool, err error) {
	err = h.db.QueryRow(target.ownerQuery, contentID).Scan(&authorID, &wallOwnerID)
	if err == sql.ErrNoRows {
		return "", "", false, nil
	}
	if err != nil {
		return "", "", false, err
	}
	return authorID, wallOwnerID, true, nil
}

func (h *RPCHandler) canViewVoteTarget(target voteTarget, contentID, viewerID, wallOwnerID string) (bool, error) {
	if target.kind == "wall_post" || target.kind == "wall_comment" {
		return privacy.CanViewWall(h.db, viewerID, wallOwnerID)
	}
	pred, predArgs := rpcLikesVisibilityPredicate(viewerID, 2)
	args := make([]interface{}, 0, 1+len(predArgs))
	args = append(args, contentID)
	args = append(args, predArgs...)
	var visible bool
	if target.kind == "post" {
		err := h.db.QueryRow(`
			SELECT EXISTS (
				SELECT 1 FROM posts p
				LEFT JOIN threads t ON p.thread_id = t.id
				LEFT JOIN boards b ON t.board_id = b.id
				LEFT JOIN channels ch ON t.channel_id = ch.id
				WHERE p.id = $1 AND `+pred+`
			)
		`, args...).Scan(&visible)
		return visible, err
	}
	err := h.db.QueryRow(`
		SELECT EXISTS (
			SELECT 1 FROM threads t
			LEFT JOIN boards b ON t.board_id = b.id
			LEFT JOIN channels ch ON t.channel_id = ch.id
			WHERE t.id = $1 AND `+pred+`
		)
	`, args...).Scan(&visible)
	return visible, err
}

// emitVoteEffects delivers the author-facing side effects of a fresh vote:
// an up/down notification (the vote direction rides in params.Downvote on the
// legacy like/wall_post_like types) and, for upvotes only, the like-related
// achievement events. Downvotes never feed the upvote-based garma ladders.
func (h *RPCHandler) emitVoteEffects(target voteTarget, contentID, authorID, wallOwnerID, actorID string, value int) {
	if authorID == "" || authorID == actorID {
		return
	}
	if h.notif != nil && (target.kind == "wall_post" || target.kind == "thread") {
		actor := ""
		_ = h.db.QueryRow(`SELECT username FROM users WHERE id = $1`, actorID).Scan(&actor)
		params := &models.NotificationParams{Actor: actor, Downvote: value < 0}
		if target.kind == "wall_post" {
			_, _ = h.notif.CreateWallNotification(notifications.CreateParams{
				RecipientID:       authorID,
				Type:              "wall_post_like",
				Params:            params,
				RelatedWallPostID: &contentID,
				WallOwnerID:       stringPointer(wallOwnerID),
				ActorID:           &actorID,
			})
		} else {
			_, _ = h.notif.CreateNotification(notifications.CreateParams{
				RecipientID:     authorID,
				Type:            "like",
				Params:          params,
				RelatedThreadID: &contentID,
				ActorID:         &actorID,
			})
		}
	}
	if value != voteUp {
		return
	}
	achievements.EmitAchievementTarget(h.achEngine, actorID, achievements.EventLikeGiven, target.entityType, contentID)
	if authorID != "" && authorID != actorID {
		achievements.EmitAchievementTarget(h.achEngine, authorID, achievements.EventLikeReceived, target.entityType, contentID)
	}
}

func (h *RPCHandler) invalidateVoteCache(target voteTarget, contentID, wallOwnerID string) {
	if h.redis == nil {
		return
	}
	switch target.kind {
	case "wall_post":
		cache.InvalidateCacheForWallPostOfUser(h.redis, contentID, wallOwnerID)
	case "wall_comment":
		cache.InvalidateByPattern(h.redis, "data:/api/v1/profile_wall_post_comments*")
		cache.InvalidateByPattern(h.redis, "data:/api/v1/profile_wall_posts*")
	case "post":
		cache.InvalidateByPattern(h.redis, "data:/api/v1/posts*")
	default:
		cache.InvalidateCacheForThreadLike(h.redis, contentID)
	}
	cache.InvalidateCacheForFeed(h.redis)
	// Favorites and history embed vote_score/my_vote alongside each card.
	cache.InvalidateByPattern(h.redis, "data:/api/v1/favorites*")
	cache.InvalidateByPattern(h.redis, "data:/api/v1/history*")
}

// ─── Batch readers ──────────────────────────────────────────────────────────

type threadVoteBatchItem struct {
	ThreadID       string `json:"thread_id"`
	VoteScore      int    `json:"vote_score"`
	MyVote         int    `json:"my_vote"`
	UpvotesCount   int    `json:"upvotes_count"`
	DownvotesCount int    `json:"downvotes_count"`
}

// GetThreadVotesBatch returns score + viewer vote for up to 50 threads.
// GET /api/rpc/get_thread_votes_batch?thread_ids=uuid1,uuid2,...
func (h *RPCHandler) GetThreadVotesBatch(c *gin.Context) {
	threadIDs := parseVoteBatchIDs(c.Query("thread_ids"))
	if len(threadIDs) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse([]threadVoteBatchItem{}))
		return
	}

	viewerID := rpcLikesViewerID(c)
	placeholders := make([]string, len(threadIDs))
	args := make([]interface{}, 0, len(threadIDs)+3)
	for i, id := range threadIDs {
		placeholders[i] = "$" + strconv.Itoa(i+1)
		args = append(args, id)
	}
	ph := strings.Join(placeholders, ",")
	pred, predArgs := rpcLikesVisibilityPredicate(viewerID, len(threadIDs)+1)
	args = append(args, predArgs...)
	viewerParam := "$" + strconv.Itoa(len(args)+1)
	args = append(args, viewerID)

	rows, err := h.db.Query(`
		SELECT t.id::text,
		       (COALESCE(t.upvotes_count, 0) - COALESCE(t.downvotes_count, 0))::int,
		       COALESCE(t.upvotes_count, 0),
		       COALESCE(t.downvotes_count, 0),
		       COALESCE(tv.value, 0)::int
		FROM threads t
		LEFT JOIN boards b ON b.id = t.board_id
		LEFT JOIN channels ch ON ch.id = t.channel_id
		LEFT JOIN thread_votes tv
		       ON tv.thread_id = t.id AND tv.user_id = NULLIF(`+viewerParam+`, '')::uuid
		WHERE t.id IN (`+ph+`) AND `+pred+`
	`, args...)
	if err != nil {
		httpx.ServerError(c, "thread votes batch failed", err)
		return
	}
	defer rows.Close()

	found := make(map[string]threadVoteBatchItem, len(threadIDs))
	for rows.Next() {
		var item threadVoteBatchItem
		if err := rows.Scan(&item.ThreadID, &item.VoteScore, &item.UpvotesCount, &item.DownvotesCount, &item.MyVote); err != nil {
			continue
		}
		found[item.ThreadID] = item
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "thread votes batch read failed", err)
		return
	}

	result := make([]threadVoteBatchItem, 0, len(threadIDs))
	for _, id := range threadIDs {
		if item, ok := found[id]; ok {
			result = append(result, item)
		} else {
			result = append(result, threadVoteBatchItem{ThreadID: id})
		}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(result))
}

type wallPostVoteBatchItem struct {
	PostID         string `json:"post_id"`
	VoteScore      int    `json:"vote_score"`
	MyVote         int    `json:"my_vote"`
	UpvotesCount   int    `json:"upvotes_count"`
	DownvotesCount int    `json:"downvotes_count"`
}

// GetWallPostVotesBatch returns score + viewer vote for up to 50 wall posts.
// GET /api/rpc/get_wall_post_votes_batch?post_ids=uuid1,uuid2,...
func (h *RPCHandler) GetWallPostVotesBatch(c *gin.Context) {
	postIDs := parseVoteBatchIDs(c.Query("post_ids"))
	if len(postIDs) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse([]wallPostVoteBatchItem{}))
		return
	}

	viewerID := rpcLikesViewerID(c)
	placeholders := make([]string, len(postIDs))
	args := make([]interface{}, 0, len(postIDs)+1)
	for i, id := range postIDs {
		placeholders[i] = "$" + strconv.Itoa(i+1)
		args = append(args, id)
	}
	ph := strings.Join(placeholders, ",")
	viewerParam := "$" + strconv.Itoa(len(postIDs)+1)
	args = append(args, viewerID)
	viewerSQL := "NULLIF(" + viewerParam + ", '')::uuid"

	rows, err := h.db.Query(`
		SELECT p.id::text,
		       (COALESCE(p.upvotes_count, 0) - COALESCE(p.downvotes_count, 0))::int,
		       COALESCE(p.upvotes_count, 0),
		       COALESCE(p.downvotes_count, 0),
		       COALESCE(v.value, 0)::int
		FROM profile_wall_posts p
		LEFT JOIN privacy_settings ps ON ps.user_id = p.user_id
		LEFT JOIN profile_wall_post_votes v
		       ON v.post_id = p.id AND v.user_id = `+viewerSQL+`
		WHERE p.id IN (`+ph+`) AND `+privacy.WallVisibilityClause("p.user_id", "ps", viewerSQL)+`
	`, args...)
	if err != nil {
		httpx.ServerError(c, "wall post votes batch failed", err)
		return
	}
	defer rows.Close()

	found := make(map[string]wallPostVoteBatchItem, len(postIDs))
	for rows.Next() {
		var item wallPostVoteBatchItem
		if err := rows.Scan(&item.PostID, &item.VoteScore, &item.UpvotesCount, &item.DownvotesCount, &item.MyVote); err != nil {
			continue
		}
		found[item.PostID] = item
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "wall post votes batch read failed", err)
		return
	}

	result := make([]wallPostVoteBatchItem, 0, len(postIDs))
	for _, id := range postIDs {
		if item, ok := found[id]; ok {
			result = append(result, item)
		} else {
			result = append(result, wallPostVoteBatchItem{PostID: id})
		}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(result))
}

type postVoteBatchItem struct {
	PostID         string `json:"post_id"`
	VoteScore      int    `json:"vote_score"`
	MyVote         int    `json:"my_vote"`
	UpvotesCount   int    `json:"upvotes_count"`
	DownvotesCount int    `json:"downvotes_count"`
}

type wallCommentVoteBatchItem struct {
	CommentID      string `json:"comment_id"`
	VoteScore      int    `json:"vote_score"`
	MyVote         int    `json:"my_vote"`
	UpvotesCount   int    `json:"upvotes_count"`
	DownvotesCount int    `json:"downvotes_count"`
}

// GetPostVotesBatch returns score + viewer vote for up to 50 thread comments.
// GET /api/rpc/get_post_votes_batch?post_ids=uuid1,uuid2,...
func (h *RPCHandler) GetPostVotesBatch(c *gin.Context) {
	postIDs := parseVoteBatchIDs(c.Query("post_ids"))
	if len(postIDs) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse([]postVoteBatchItem{}))
		return
	}

	viewerID := rpcLikesViewerID(c)
	placeholders := make([]string, len(postIDs))
	args := make([]interface{}, 0, len(postIDs)+3)
	for i, id := range postIDs {
		placeholders[i] = "$" + strconv.Itoa(i+1)
		args = append(args, id)
	}
	ph := strings.Join(placeholders, ",")
	pred, predArgs := rpcLikesVisibilityPredicate(viewerID, len(postIDs)+1)
	args = append(args, predArgs...)
	viewerParam := "$" + strconv.Itoa(len(args)+1)
	args = append(args, viewerID)

	rows, err := h.db.Query(`
		SELECT p.id::text,
		       (COALESCE(p.upvotes_count, 0) - COALESCE(p.downvotes_count, 0))::int,
		       COALESCE(p.upvotes_count, 0),
		       COALESCE(p.downvotes_count, 0),
		       COALESCE(pv.value, 0)::int
		FROM posts p
		LEFT JOIN threads t ON p.thread_id = t.id
		LEFT JOIN boards b ON t.board_id = b.id
		LEFT JOIN channels ch ON t.channel_id = ch.id
		LEFT JOIN post_votes pv
		       ON pv.post_id = p.id AND pv.user_id = NULLIF(`+viewerParam+`, '')::uuid
		WHERE p.id IN (`+ph+`) AND `+pred+`
	`, args...)
	if err != nil {
		httpx.ServerError(c, "post votes batch failed", err)
		return
	}
	defer rows.Close()

	found := make(map[string]postVoteBatchItem, len(postIDs))
	for rows.Next() {
		var item postVoteBatchItem
		if err := rows.Scan(&item.PostID, &item.VoteScore, &item.UpvotesCount, &item.DownvotesCount, &item.MyVote); err != nil {
			continue
		}
		found[item.PostID] = item
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "post votes batch read failed", err)
		return
	}

	result := make([]postVoteBatchItem, 0, len(postIDs))
	for _, id := range postIDs {
		if item, ok := found[id]; ok {
			result = append(result, item)
		} else {
			result = append(result, postVoteBatchItem{PostID: id})
		}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(result))
}

// GetWallCommentVotesBatch returns score + viewer vote for up to 50 wall
// comments. GET /api/rpc/get_wall_comment_votes_batch?comment_ids=uuid1,...
func (h *RPCHandler) GetWallCommentVotesBatch(c *gin.Context) {
	commentIDs := parseVoteBatchIDs(c.Query("comment_ids"))
	if len(commentIDs) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse([]wallCommentVoteBatchItem{}))
		return
	}

	viewerID := rpcLikesViewerID(c)
	placeholders := make([]string, len(commentIDs))
	args := make([]interface{}, 0, len(commentIDs)+1)
	for i, id := range commentIDs {
		placeholders[i] = "$" + strconv.Itoa(i+1)
		args = append(args, id)
	}
	ph := strings.Join(placeholders, ",")
	viewerParam := "$" + strconv.Itoa(len(commentIDs)+1)
	args = append(args, viewerID)
	viewerSQL := "NULLIF(" + viewerParam + ", '')::uuid"

	rows, err := h.db.Query(`
		SELECT c.id::text,
		       (COALESCE(c.upvotes_count, 0) - COALESCE(c.downvotes_count, 0))::int,
		       COALESCE(c.upvotes_count, 0),
		       COALESCE(c.downvotes_count, 0),
		       COALESCE(cv.value, 0)::int
		FROM profile_wall_post_comments c
		JOIN profile_wall_posts wp ON wp.id = c.post_id
		LEFT JOIN privacy_settings ps ON ps.user_id = wp.user_id
		LEFT JOIN profile_wall_comment_votes cv
		       ON cv.comment_id = c.id AND cv.user_id = `+viewerSQL+`
		WHERE c.id IN (`+ph+`)
		  AND NOT COALESCE(c.is_deleted, false)
		  AND `+privacy.WallVisibilityClause("wp.user_id", "ps", viewerSQL)+`
	`, args...)
	if err != nil {
		httpx.ServerError(c, "wall comment votes batch failed", err)
		return
	}
	defer rows.Close()

	found := make(map[string]wallCommentVoteBatchItem, len(commentIDs))
	for rows.Next() {
		var item wallCommentVoteBatchItem
		if err := rows.Scan(&item.CommentID, &item.VoteScore, &item.UpvotesCount, &item.DownvotesCount, &item.MyVote); err != nil {
			continue
		}
		found[item.CommentID] = item
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "wall comment votes batch read failed", err)
		return
	}

	result := make([]wallCommentVoteBatchItem, 0, len(commentIDs))
	for _, id := range commentIDs {
		if item, ok := found[id]; ok {
			result = append(result, item)
		} else {
			result = append(result, wallCommentVoteBatchItem{CommentID: id})
		}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(result))
}

func parseVoteBatchIDs(raw string) []string {
	if raw == "" {
		return nil
	}
	ids := make([]string, 0, 16)
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if _, err := uuid.Parse(part); err != nil {
			continue
		}
		ids = append(ids, part)
	}
	if len(ids) > 50 {
		ids = ids[:50]
	}
	return ids
}
