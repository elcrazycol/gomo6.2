package handlers

import (
	"database/sql"
	"net/http"
	"strconv"

	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/notifications"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/achievements"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/gomo6/backend/internal/profiles"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

type LikesHandler struct {
	db        *sql.DB
	redis     *redis.Client
	hub       *websocket.Hub
	achEngine *achievements.Engine
	notif     *notifications.Service
	// recomputeStatsFn refreshes the unified profile stats. It is a field (not a
	// direct call to profiles.RecomputeUserProfileStats) so tests can inject a
	// synchronous fake — the real implementation enqueues to background workers
	// and would race a sqlmock DB. Mirrors RPCHandler.recomputeStatsFn.
	recomputeStatsFn func(*sql.DB, string)
}

func NewLikesHandler(db *sql.DB, redis *redis.Client) *LikesHandler {
	return &LikesHandler{
		db:               db,
		redis:            redis,
		recomputeStatsFn: profiles.RecomputeUserProfileStats,
	}
}

func (h *LikesHandler) SetWebSocketHub(hub *websocket.Hub) {
	h.hub = hub
}

func (h *LikesHandler) SetAchievementEngine(e *achievements.Engine) {
	h.achEngine = e
}

func (h *LikesHandler) SetNotifier(n *notifications.Service) {
	h.notif = n
}

// LikeThread godoc
// @Summary      Like a thread
// @Description  Like a thread (one per user)
// @Tags         Likes
// @Produce      json
// @Param        id path string true "Thread ID"
// @Success      201 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Router       /threads/{id}/like [post]
// @Security     BearerAuth
func (h *LikesHandler) LikeThread(c *gin.Context) {
	threadID := c.Param("id")

	// Validate UUID
	_, err := uuid.Parse(threadID)
	if err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid thread ID format"))
		return
	}

	// Get user from context
	claims, exists := c.Get("claims")
	if !exists {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Not authenticated"))
		return
	}

	userClaims := claims.(*auth.Claims)

	// Check if thread exists
	var threadExists bool
	err = h.db.QueryRow("SELECT EXISTS(SELECT 1 FROM threads WHERE id = $1)", threadID).Scan(&threadExists)
	if err != nil || !threadExists {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Thread not found"))
		return
	}

	// Check if already liked
	var likeExists bool
	err = h.db.QueryRow("SELECT EXISTS(SELECT 1 FROM thread_likes WHERE thread_id = $1 AND user_id = $2)",
		threadID, userClaims.UserID).Scan(&likeExists)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	if likeExists {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Already liked"))
		return
	}

	// Create like
	query := `
		INSERT INTO thread_likes (thread_id, user_id)
		VALUES ($1, $2)
		RETURNING id, thread_id, user_id, created_at
	`

	var like models.ThreadLike
	err = h.db.QueryRow(query, threadID, userClaims.UserID).Scan(
		&like.ID, &like.ThreadID, &like.UserID, &like.CreatedAt,
	)

	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	var threadOwner string
	_ = h.db.QueryRow("SELECT user_id FROM threads WHERE id = $1", threadID).Scan(&threadOwner)
	// Unified stats: a like changes BOTH sides — the owner's
	// likes_received_count and the liker's likes_given_count. This used to
	// recompute only the owner, so the liker's own counter stayed stale until
	// they viewed a profile; the wall like path already refreshes both
	// (wall/write.go recomputeStatsForPostLike). The queue coalesces, so a
	// self-like costs one recompute.
	h.recomputeStatsFn(h.db, threadOwner)
	h.recomputeStatsFn(h.db, userClaims.UserID)

	// Create notification for thread author (if not self-like)
	if threadOwner != "" && threadOwner != userClaims.UserID && h.notif != nil {
		params := &models.NotificationParams{Actor: userClaims.Username}
		_, _ = h.notif.CreateNotification(notifications.CreateParams{
			RecipientID:     threadOwner,
			Type:            "like",
			Params:          params,
			RelatedThreadID: &threadID,
			ActorID:         &userClaims.UserID,
		})
	}

	// Achievements: the liker gave a like; the thread author received one.
	achievements.EmitAchievementTarget(h.achEngine, userClaims.UserID, achievements.EventLikeGiven, "thread", threadID)
	if threadOwner != "" && threadOwner != userClaims.UserID {
		achievements.EmitAchievementTarget(h.achEngine, threadOwner, achievements.EventLikeReceived, "thread", threadID)
	}

	// Invalidate cache for thread and its posts
	if h.redis != nil {
		cache.InvalidateCacheForThreadLike(h.redis, threadID)
	}

	c.JSON(http.StatusCreated, models.SuccessResponse(like))
}

// UnlikeThread godoc
// @Summary      Unlike a thread
// @Description  Remove like from a thread
// @Tags         Likes
// @Produce      json
// @Param        id path string true "Thread ID"
// @Success      200 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /threads/{id}/like [delete]
// @Security     BearerAuth
func (h *LikesHandler) UnlikeThread(c *gin.Context) {
	threadID := c.Param("id")

	// Validate UUID
	_, err := uuid.Parse(threadID)
	if err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid thread ID format"))
		return
	}

	// Get user from context
	claims, exists := c.Get("claims")
	if !exists {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Not authenticated"))
		return
	}

	userClaims := claims.(*auth.Claims)

	// Delete like
	query := "DELETE FROM thread_likes WHERE thread_id = $1 AND user_id = $2"
	result, err := h.db.Exec(query, threadID, userClaims.UserID)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	rowsAffected, _ := result.RowsAffected()
	if rowsAffected == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Like not found"))
		return
	}

	var threadOwner string
	_ = h.db.QueryRow("SELECT user_id FROM threads WHERE id = $1", threadID).Scan(&threadOwner)
	// Unified stats: a like changes BOTH sides — the owner's
	// likes_received_count and the liker's likes_given_count. This used to
	// recompute only the owner, so the liker's own counter stayed stale until
	// they viewed a profile; the wall like path already refreshes both
	// (wall/write.go recomputeStatsForPostLike). The queue coalesces, so a
	// self-like costs one recompute.
	h.recomputeStatsFn(h.db, threadOwner)
	h.recomputeStatsFn(h.db, userClaims.UserID)

	// Invalidate cache for thread and its posts
	if h.redis != nil {
		cache.InvalidateCacheForThreadLike(h.redis, threadID)
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"deleted": true}))
}

// LikePost godoc
// @Summary      Like a post
// @Description  Like a post (one per user)
// @Tags         Likes
// @Produce      json
// @Param        id path string true "Post ID"
// @Success      201 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Router       /posts/{id}/like [post]
// @Security     BearerAuth
func (h *LikesHandler) LikePost(c *gin.Context) {
	postID := c.Param("id")

	// Validate UUID
	_, err := uuid.Parse(postID)
	if err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid post ID format"))
		return
	}

	// Get user from context
	claims, exists := c.Get("claims")
	if !exists {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Not authenticated"))
		return
	}

	userClaims := claims.(*auth.Claims)

	// Check if post exists
	var postExists bool
	err = h.db.QueryRow("SELECT EXISTS(SELECT 1 FROM posts WHERE id = $1)", postID).Scan(&postExists)
	if err != nil || !postExists {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Post not found"))
		return
	}

	// Check if already liked
	var likeExists bool
	err = h.db.QueryRow("SELECT EXISTS(SELECT 1 FROM post_likes WHERE post_id = $1 AND user_id = $2)",
		postID, userClaims.UserID).Scan(&likeExists)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	if likeExists {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Already liked"))
		return
	}

	// Create like
	query := `
		INSERT INTO post_likes (post_id, user_id)
		VALUES ($1, $2)
		RETURNING id, post_id, user_id, created_at
	`

	var like models.PostLike
	err = h.db.QueryRow(query, postID, userClaims.UserID).Scan(
		&like.ID, &like.PostID, &like.UserID, &like.CreatedAt,
	)

	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	var postAuthor, threadID string
	_ = h.db.QueryRow("SELECT user_id, thread_id FROM posts WHERE id = $1", postID).Scan(&postAuthor, &threadID)
	// Unified stats: refresh the post author (likes_received) AND the liker
	// (likes_given) — see the thread-like path above.
	h.recomputeStatsFn(h.db, postAuthor)
	h.recomputeStatsFn(h.db, userClaims.UserID)

	// Create notification for post author (if not self-like)
	if postAuthor != "" && postAuthor != userClaims.UserID && h.notif != nil {
		params := &models.NotificationParams{Actor: userClaims.Username}
		// Try to create notification (best-effort)
		_, _ = h.notif.CreateNotification(notifications.CreateParams{
			RecipientID:     postAuthor,
			Type:            "like",
			Params:          params,
			RelatedThreadID: &threadID,
			RelatedPostID:   &postID,
			ActorID:         &userClaims.UserID,
		})
	}

	// Achievements: the liker gave a like; the post author received one.
	achievements.EmitAchievementTarget(h.achEngine, userClaims.UserID, achievements.EventLikeGiven, "post", postID)
	if postAuthor != "" && postAuthor != userClaims.UserID {
		achievements.EmitAchievementTarget(h.achEngine, postAuthor, achievements.EventLikeReceived, "post", postID)
	}

	// Invalidate cache for post and its thread
	if h.redis != nil {
		cache.InvalidateCacheForPostLike(h.redis, postID, threadID)
	}

	c.JSON(http.StatusCreated, models.SuccessResponse(like))
}

// UnlikePost godoc
// @Summary      Unlike a post
// @Description  Remove like from a post
// @Tags         Likes
// @Produce      json
// @Param        id path string true "Post ID"
// @Success      200 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /posts/{id}/like [delete]
// @Security     BearerAuth
func (h *LikesHandler) UnlikePost(c *gin.Context) {
	postID := c.Param("id")

	// Validate UUID
	_, err := uuid.Parse(postID)
	if err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid post ID format"))
		return
	}

	// Get user from context
	claims, exists := c.Get("claims")
	if !exists {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Not authenticated"))
		return
	}

	userClaims := claims.(*auth.Claims)

	// Delete like
	query := "DELETE FROM post_likes WHERE post_id = $1 AND user_id = $2"
	result, err := h.db.Exec(query, postID, userClaims.UserID)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	rowsAffected, _ := result.RowsAffected()
	if rowsAffected == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Like not found"))
		return
	}

	var postAuthor, threadID string
	_ = h.db.QueryRow("SELECT user_id, thread_id FROM posts WHERE id = $1", postID).Scan(&postAuthor, &threadID)
	// Unified stats: refresh the post author (likes_received) AND the liker
	// (likes_given) — see the thread-like path above.
	h.recomputeStatsFn(h.db, postAuthor)
	h.recomputeStatsFn(h.db, userClaims.UserID)

	// Invalidate cache for post and its thread
	if h.redis != nil {
		cache.InvalidateCacheForPostLike(h.redis, postID, threadID)
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"deleted": true}))
}

// GetThreadLikes returns the list of users who liked a thread.
//
// GetThreadLikes godoc
// @Summary      Get thread likes
// @Description  Get list of users who liked a specific thread
// @Tags         Likes
// @Produce      json
// @Param        id path string true "Thread ID"
// @Param        limit  query int false "Max results (1-50)" default(10)
// @Param        offset query int false "Offset for pagination"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Router       /threads/{id}/likes [get]
func (h *LikesHandler) GetThreadLikes(c *gin.Context) {
	threadID := c.Param("id")

	// Validate UUID
	_, err := uuid.Parse(threadID)
	if err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid thread ID format"))
		return
	}

	// Handle pagination
	limit := 10
	offset := 0

	if limitStr := c.Query("limit"); limitStr != "" {
		if l, err := strconv.Atoi(limitStr); err == nil && l > 0 && l <= 50 {
			limit = l
		}
	}

	if offsetStr := c.Query("offset"); offsetStr != "" {
		if o, err := strconv.Atoi(offsetStr); err == nil && o >= 0 {
			offset = o
		}
	}

	query := `
		SELECT tl.id, tl.thread_id, tl.user_id, tl.created_at,
		       u.username, u.public_id, u.avatar_url
		FROM thread_likes tl
		LEFT JOIN users u ON tl.user_id = u.id
		WHERE tl.thread_id = $1
		ORDER BY tl.created_at DESC
		LIMIT $2 OFFSET $3
	`

	rows, err := h.db.Query(query, threadID, limit, offset)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer rows.Close()

	var likes []struct {
		models.ThreadLike
		Username  string  `json:"username"`
		PublicID  *int64  `json:"public_id,omitempty"`
		AvatarURL *string `json:"avatar_url"`
	}

	for rows.Next() {
		var like models.ThreadLike
		var username, avatarURL sql.NullString
		var publicID *int64

		err := rows.Scan(&like.ID, &like.ThreadID, &like.UserID, &like.CreatedAt, &username, &publicID, &avatarURL)
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}

		likes = append(likes, struct {
			models.ThreadLike
			Username  string  `json:"username"`
			PublicID  *int64  `json:"public_id,omitempty"`
			AvatarURL *string `json:"avatar_url"`
		}{
			ThreadLike: like,
			Username:   username.String,
			PublicID:   publicID,
			AvatarURL: func() *string {
				if avatarURL.Valid {
					return &avatarURL.String
				}
				return nil
			}(),
		})
	}

	// Liker avatars honor private_hide_avatar for non-friends — on public
	// and private profiles alike. Only likers that actually carry an avatar
	// need the visibility lookup. Fail-closed on resolution errors.
	likerIDs := make([]string, 0, len(likes))
	seenLikers := make(map[string]struct{}, len(likes))
	for i := range likes {
		if likes[i].AvatarURL == nil {
			continue
		}
		if _, ok := seenLikers[likes[i].UserID]; !ok {
			seenLikers[likes[i].UserID] = struct{}{}
			likerIDs = append(likerIDs, likes[i].UserID)
		}
	}
	if len(likerIDs) > 0 {
		replacements, err := privacy.AvatarReplacements(h.db, httpx.AuthenticatedUserID(c), likerIDs)
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		for i := range likes {
			if replacement, hidden := replacements[likes[i].UserID]; hidden {
				likes[i].AvatarURL = replacement
			}
		}
	}

	likeCount := len(likes)
	c.JSON(http.StatusOK, models.APIResponse{Success: true, Data: likes, Count: &likeCount})
}
