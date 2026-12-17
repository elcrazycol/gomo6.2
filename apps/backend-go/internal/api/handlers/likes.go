package handlers

import (
	"database/sql"
	"net/http"

	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/notifications"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/achievements"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/models"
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
