package handlers

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"net/http"
	"time"

	"github.com/gomo6/backend/internal/achievements"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/notifications"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/gomo6/backend/internal/profiles"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

const (
	// maxPendingFriendRequests caps the number of outgoing pending friend
	// requests one account may have at once (anti-spam, decision 7a).
	maxPendingFriendRequests = 50
	// friendRequestRejectedCooldown is how long a sender must wait after their
	// request was rejected before sending another one (decision 10a).
	friendRequestRejectedCooldown = 7 * 24 * time.Hour
)

// FriendsHandler handles the two independent social graphs:
//
//   - Follows (subscriptions): one-directional, no approval, grants no access
//     to friends-only content.
//   - Friendships: an explicit mutual confirmation. A request is sent, the
//     receiver accepts or rejects it, and only then a `friendships` row exists.
//     Every privacy/wall/messenger/feed/WS consumer keeps reading `friendships`.
type FriendsHandler struct {
	db        *sql.DB
	hub       *websocket.Hub
	redis     *redis.Client
	notif     *notifications.Service
	achEngine *achievements.Engine
}

func NewFriendsHandler(db *sql.DB) *FriendsHandler {
	return &FriendsHandler{db: db}
}

func (h *FriendsHandler) SetRedis(r *redis.Client) { h.redis = r }

func (h *FriendsHandler) SetWebSocketHub(hub *websocket.Hub) { h.hub = hub }

func (h *FriendsHandler) SetNotifier(n *notifications.Service) { h.notif = n }

// SetAchievementEngine wires the quest engine for follow/friend events.
func (h *FriendsHandler) SetAchievementEngine(e *achievements.Engine) { h.achEngine = e }

// invalidateFriendCaches clears Redis caches for friend/subscription endpoints.
func invalidateFriendCaches(redisClient *redis.Client, user1ID, user2ID string) {
	if redisClient == nil {
		return
	}
	patterns := []string{
		"data:/api/v1/friends*",
		"data:/api/v1/follows*",
		// Purge wall cache entries cached under these two viewers: after
		// removing a friend, an ex-friend must not keep receiving the private
		// wall from cache (the key embeds the viewer identity).
		fmt.Sprintf("data:/api/v1/profile_wall_posts*viewer=%s*", user1ID),
		fmt.Sprintf("data:/api/v1/profile_wall_posts*viewer=%s*", user2ID),
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	for _, pattern := range patterns {
		var cursor uint64
		for {
			keys, nextCursor, err := redisClient.Scan(ctx, cursor, pattern, 100).Result()
			if err != nil {
				log.Printf("[Friends] cache invalidation scan error: %v", err)
				break
			}
			if len(keys) > 0 {
				redisClient.Del(ctx, keys...)
			}
			cursor = nextCursor
			if cursor == 0 {
				break
			}
		}
	}
}

// orderPair returns the two ids ordered with the smaller first, matching the
// friendships CHECK (user1_id < user2_id).
func orderPair(a, b string) (string, string) {
	if a < b {
		return a, b
	}
	return b, a
}

// validateTarget checks that targetID exists and is not the caller. It writes
// the rejection response and returns false on any violation.
func (h *FriendsHandler) validateTarget(c *gin.Context, actorID, targetID, selfMessage string) bool {
	var exists bool
	err := h.db.QueryRow("SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)", targetID).Scan(&exists)
	if err != nil || !exists {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("User not found"))
		return false
	}
	if actorID == targetID {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(selfMessage))
		return false
	}
	return true
}

// blockedBetween reports whether either user has blocked the other.
func (h *FriendsHandler) blockedBetween(a, b string) (bool, error) {
	var blocked bool
	err := h.db.QueryRow(`
		SELECT EXISTS(
			SELECT 1 FROM user_blocks
			WHERE (blocker_id = $1 AND blocked_id = $2)
			   OR (blocker_id = $2 AND blocked_id = $1)
		)
	`, a, b).Scan(&blocked)
	return blocked, err
}

// ── Follows (subscriptions) ──────────────────────────────────────────────────

// Follow godoc
// @Summary      Follow a user
// @Description  Subscribe to a user. One-directional, no approval; never creates a friendship.
// @Tags         Follows
// @Produce      json
// @Param        body body models.SubscribeRequest true "Subscription"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /follows [post]
// @Security     BearerAuth
func (h *FriendsHandler) Follow(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}

	var req models.SubscribeRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}

	subscriberID := claims.UserID
	targetID := req.UserID

	if !h.validateTarget(c, subscriberID, targetID, "Cannot subscribe to yourself") {
		return
	}

	blocked, err := h.blockedBetween(subscriberID, targetID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	if blocked {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Cannot follow this user"))
		return
	}

	// follows_policy: everyone | friends | nobody.
	cfg, err := privacy.GetUserVisibilityConfig(h.db, targetID)
	if err != nil {
		httpx.ServerError(c, "load follows policy", err)
		return
	}
	switch cfg.FollowsPolicy {
	case privacy.AudienceNobody:
		c.JSON(http.StatusForbidden, models.ErrorResponse("This user has disabled followers"))
		return
	case privacy.AudienceFriends:
		isFriend, err := privacy.IsMutualFriend(h.db, subscriberID, targetID)
		if err != nil {
			httpx.ServerError(c, "check follows policy", err)
			return
		}
		if !isFriend {
			c.JSON(http.StatusForbidden, models.ErrorResponse("Only friends can follow this user"))
			return
		}
	}

	tx, err := h.db.Begin()
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	defer tx.Rollback()

	// Idempotent insert. RowsAffected tells us whether this was a new follow so
	// we do not re-notify on a repeat click.
	result, err := tx.Exec(`
		INSERT INTO subscriptions (subscriber_id, target_id)
		VALUES ($1, $2)
		ON CONFLICT (subscriber_id, target_id) DO NOTHING
	`, subscriberID, targetID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	inserted, _ := result.RowsAffected()

	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}

	invalidateFriendCaches(h.redis, subscriberID, targetID)

	// Only notify on a genuinely new follow. Following never creates a
	// friendship — that is an explicit request/accept flow on its own.
	if inserted > 0 {
		achievements.EmitAchievement(h.achEngine, subscriberID, achievements.EventFollowAdded)
		achievements.EmitAchievement(h.achEngine, subscriberID, achievements.EventSocialGraphChanged)
		achievements.EmitAchievement(h.achEngine, targetID, achievements.EventSocialGraphChanged)
		subscriberUsername := profiles.UsernameByID(h.db, subscriberID)
		h.createFriendNotification(targetID, "new_subscriber", subscriberUsername, &subscriberID, "")
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"status":    "following",
		"following": true,
	}))
}

// Unfollow godoc
// @Summary      Unfollow a user
// @Description  Stop following a user. A friendship is NOT dissolved.
// @Tags         Follows
// @Produce      json
// @Param        userId path string true "User ID to unfollow"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /follows/{userId} [delete]
// @Security     BearerAuth
func (h *FriendsHandler) Unfollow(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}

	targetUserID := c.Param("userId")
	if _, err := uuid.Parse(targetUserID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user ID"))
		return
	}

	if claims.UserID == targetUserID {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Cannot unsubscribe from yourself"))
		return
	}

	result, err := h.db.Exec(`
		DELETE FROM subscriptions WHERE subscriber_id = $1 AND target_id = $2
	`, claims.UserID, targetUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	removed, _ := result.RowsAffected()
	if removed == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Not subscribed to this user"))
		return
	}

	invalidateFriendCaches(h.redis, claims.UserID, targetUserID)

	achievements.EmitAchievement(h.achEngine, claims.UserID, achievements.EventSocialGraphChanged)
	achievements.EmitAchievement(h.achEngine, targetUserID, achievements.EventSocialGraphChanged)

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"status": "unfollowed"}))
}

// GetFollowStatus returns the two subscription flags for the viewer/target pair.
func (h *FriendsHandler) GetFollowStatus(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	targetUserID := c.Param("userId")
	if _, err := uuid.Parse(targetUserID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user ID"))
		return
	}
	if claims.UserID == targetUserID {
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"following": false, "followed_by": false}))
		return
	}
	var following, followedBy bool
	err := h.db.QueryRow(`
		SELECT
			EXISTS(SELECT 1 FROM subscriptions WHERE subscriber_id = $1 AND target_id = $2),
			EXISTS(SELECT 1 FROM subscriptions WHERE subscriber_id = $2 AND target_id = $1)
	`, claims.UserID, targetUserID).Scan(&following, &followedBy)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"following":   following,
		"followed_by": followedBy,
	}))
}

// GetFollowers godoc
// @Summary      Get followers
// @Description  Get the users who follow the target (defaults to the caller)
// @Tags         Follows
// @Produce      json
// @Success      200 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Router       /follows/followers [get]
// @Security     BearerAuth
func (h *FriendsHandler) GetFollowers(c *gin.Context) {
	targetUserID, hidden, ok := h.socialListTarget(c, func(cfg privacy.Config) privacy.Audience {
		return cfg.SubscribersVisibility
	})
	if !ok {
		return
	}
	if hidden {
		c.JSON(http.StatusOK, models.SuccessResponse([]models.SubscriptionUser{}))
		return
	}

	h.querySubscriptionUsers(c, `
		SELECT
			s.subscriber_id,
			p.username,
			p.public_id,
			p.display_name,
			p.nickname_emoji_id,
			p.avatar_url,
			p.is_online,
			EXISTS(
				SELECT 1 FROM friendships f
				WHERE (f.user1_id = $1 AND f.user2_id = s.subscriber_id)
				   OR (f.user1_id = s.subscriber_id AND f.user2_id = $1)
			) AS is_friend,
			s.created_at
		FROM subscriptions s
		JOIN profiles p ON p.id = s.subscriber_id
		WHERE s.target_id = $1
		ORDER BY s.created_at DESC, p.username ASC
	`, targetUserID)
}

// GetFollowing godoc
// @Summary      Get following
// @Description  Get the users the target follows (defaults to the caller)
// @Tags         Follows
// @Produce      json
// @Success      200 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Router       /follows/following [get]
// @Security     BearerAuth
func (h *FriendsHandler) GetFollowing(c *gin.Context) {
	targetUserID, hidden, ok := h.socialListTarget(c, func(cfg privacy.Config) privacy.Audience {
		return cfg.SubscriptionsVisibility
	})
	if !ok {
		return
	}
	if hidden {
		c.JSON(http.StatusOK, models.SuccessResponse([]models.SubscriptionUser{}))
		return
	}

	h.querySubscriptionUsers(c, `
		SELECT
			s.target_id,
			p.username,
			p.public_id,
			p.display_name,
			p.nickname_emoji_id,
			p.avatar_url,
			p.is_online,
			EXISTS(
				SELECT 1 FROM friendships f
				WHERE (f.user1_id = $1 AND f.user2_id = s.target_id)
				   OR (f.user1_id = s.target_id AND f.user2_id = $1)
			) AS is_friend,
			s.created_at
		FROM subscriptions s
		JOIN profiles p ON p.id = s.target_id
		WHERE s.subscriber_id = $1
		ORDER BY s.created_at DESC, p.username ASC
	`, targetUserID)
}

// socialListTarget resolves the user whose social list is requested (the caller
// by default), enforcing blocks and the requested v2 audience. Returns
// (target, hidden, ok): hidden=true means the list must be returned empty;
// ok=false means a response was already written.
func (h *FriendsHandler) socialListTarget(c *gin.Context, pick func(privacy.Config) privacy.Audience) (string, bool, bool) {
	viewerID := httpx.AuthenticatedUserID(c)

	targetUserID := c.Query("user_id")
	if targetUserID == "" {
		if viewerID == "" {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("user_id required"))
			return "", false, false
		}
		targetUserID = viewerID
	} else if _, err := uuid.Parse(targetUserID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user_id"))
		return "", false, false
	}

	// A block held by the target hides their social graph entirely.
	if blocked, blockErr := privacy.BlockedBy(h.db, targetUserID, viewerID); blockErr == nil && blocked {
		return targetUserID, true, true
	}

	allowed, err := privacy.CanViewAudience(h.db, viewerID, targetUserID, pick)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return "", false, false
	}
	if !allowed {
		return targetUserID, true, true
	}
	return targetUserID, false, true
}

// querySubscriptionUsers runs a list query (column order: user_id, username,
// public_id, display_name, nickname_emoji_id, avatar_url, is_online, is_friend,
// created_at) and writes the SubscriptionUser list.
func (h *FriendsHandler) querySubscriptionUsers(c *gin.Context, query, targetUserID string) {
	rows, err := h.db.Query(query, targetUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	defer rows.Close()

	users := []models.SubscriptionUser{}
	for rows.Next() {
		var u models.SubscriptionUser
		var createdAt time.Time
		if err := rows.Scan(&u.UserID, &u.Username, &u.PublicID, &u.DisplayName, &u.NicknameEmojiID, &u.AvatarURL, &u.IsOnline, &u.IsFriend, &createdAt); err != nil {
			continue
		}
		u.SubscribedAt = createdAt.Format(time.RFC3339)
		users = append(users, u)
	}

	// Subscriber/subscription avatars honor private_hide_avatar for
	// non-friends — on public and private profiles alike. Fail-closed on
	// resolution errors.
	subIDs := make([]string, len(users))
	subAvatars := make([]*string, len(users))
	for i := range users {
		subIDs[i] = users[i].UserID
		subAvatars[i] = users[i].AvatarURL
	}
	if err := privacy.StripHiddenAvatars(h.db, httpx.AuthenticatedUserID(c), subIDs, subAvatars); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	viewerID := httpx.AuthenticatedUserID(c)
	for i := range users {
		users[i].AvatarURL = subAvatars[i]
	}

	// Presence follows the profile visibility, the block direction and the
	// show_online_status toggle (the row itself stays — the graph is not the
	// profile).
	subOnline := make([]*bool, len(users))
	for i := range users {
		subOnline[i] = &users[i].IsOnline
	}
	if err := privacy.StripHiddenPresence(h.db, viewerID, subIDs, subOnline); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}

	c.JSON(http.StatusOK, models.SuccessResponse(users))
}

// GetSocialCounts returns followers/following/friends counts for a profile,
// each gated independently by the owner's privacy audiences. A hidden list is
// returned as null (not zero) so the UI never claims "0 followers" when the
// list is actually private.
func (h *FriendsHandler) GetSocialCounts(c *gin.Context) {
	viewerID := httpx.AuthenticatedUserID(c)

	targetUserID := c.Query("user_id")
	if targetUserID == "" {
		if viewerID == "" {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("user_id required"))
			return
		}
		targetUserID = viewerID
	} else if _, err := uuid.Parse(targetUserID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user_id"))
		return
	}

	hiddenAll := models.SocialCounts{}
	if blocked, blockErr := privacy.BlockedBy(h.db, targetUserID, viewerID); blockErr == nil && blocked {
		c.JSON(http.StatusOK, models.SuccessResponse(hiddenAll))
		return
	}

	cfg, err := privacy.GetUserVisibilityConfig(h.db, targetUserID)
	if err != nil {
		httpx.ServerError(c, "load social counts visibility", err)
		return
	}

	isOwner := viewerID != "" && viewerID == targetUserID
	needsFriend := !isOwner && viewerID != "" &&
		(cfg.SubscribersVisibility == privacy.AudienceFriends ||
			cfg.SubscriptionsVisibility == privacy.AudienceFriends ||
			cfg.FriendsVisibility == privacy.AudienceFriends)
	isFriend := false
	if needsFriend {
		isFriend, err = privacy.IsMutualFriend(h.db, viewerID, targetUserID)
		if err != nil {
			httpx.ServerError(c, "check social counts visibility", err)
			return
		}
	}
	allowed := func(a privacy.Audience) bool {
		if isOwner {
			return true
		}
		switch a {
		case privacy.AudienceEveryone, "":
			return true
		case privacy.AudienceFriends:
			return viewerID != "" && isFriend
		default:
			return false
		}
	}

	var counts models.SocialCounts
	if allowed(cfg.SubscribersVisibility) {
		var n int
		if err := h.db.QueryRow(`SELECT COUNT(*) FROM subscriptions WHERE target_id = $1`, targetUserID).Scan(&n); err != nil {
			httpx.ServerError(c, "count followers", err)
			return
		}
		counts.Subscribers = &n
	}
	if allowed(cfg.SubscriptionsVisibility) {
		var n int
		if err := h.db.QueryRow(`SELECT COUNT(*) FROM subscriptions WHERE subscriber_id = $1`, targetUserID).Scan(&n); err != nil {
			httpx.ServerError(c, "count following", err)
			return
		}
		counts.Subscriptions = &n
	}
	if allowed(cfg.FriendsVisibility) {
		var n int
		if err := h.db.QueryRow(`SELECT COUNT(*) FROM friendships WHERE user1_id = $1 OR user2_id = $1`, targetUserID).Scan(&n); err != nil {
			httpx.ServerError(c, "count friends", err)
			return
		}
		counts.Friends = &n
	}

	c.JSON(http.StatusOK, models.SuccessResponse(counts))
}

// ── Friendships ──────────────────────────────────────────────────────────────

// GetFriends godoc
// @Summary      Get friends list
// @Description  Get the confirmed friends list for a user
// @Tags         Friends
// @Produce      json
// @Success      200 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Router       /friends [get]
// @Security     BearerAuth
func (h *FriendsHandler) GetFriends(c *gin.Context) {
	targetUserID, hidden, ok := h.socialListTarget(c, func(cfg privacy.Config) privacy.Audience {
		return cfg.FriendsVisibility
	})
	if !ok {
		return
	}
	if hidden {
		c.JSON(http.StatusOK, models.SuccessResponse([]models.FriendResponse{}))
		return
	}

	rows, err := h.db.Query(`
		SELECT 
			f.id AS friendship_id,
			CASE WHEN f.user1_id = $1 THEN f.user2_id ELSE f.user1_id END AS friend_id,
			p.username,
			p.public_id,
			p.display_name,
			p.nickname_emoji_id,
			p.avatar_url,
			p.is_online
		FROM friendships f
		JOIN profiles p ON p.id = CASE WHEN f.user1_id = $1 THEN f.user2_id ELSE f.user1_id END
		WHERE f.user1_id = $1 OR f.user2_id = $1
		ORDER BY p.username ASC
	`, targetUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	defer rows.Close()

	viewerID := httpx.AuthenticatedUserID(c)
	friends := []models.FriendResponse{}
	for rows.Next() {
		var friend models.FriendResponse
		if err := rows.Scan(&friend.FriendshipID, &friend.UserID, &friend.Username, &friend.PublicID, &friend.DisplayName, &friend.NicknameEmojiID, &friend.AvatarURL, &friend.IsOnline); err != nil {
			continue
		}
		friends = append(friends, friend)
	}

	// Friend avatars honor private_hide_avatar for non-friends — on public
	// and private profiles alike. Fail-closed on resolution errors.
	friendIDs := make([]string, len(friends))
	friendAvatars := make([]*string, len(friends))
	for i := range friends {
		friendIDs[i] = friends[i].UserID
		friendAvatars[i] = friends[i].AvatarURL
	}
	if err := privacy.StripHiddenAvatars(h.db, viewerID, friendIDs, friendAvatars); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	for i := range friends {
		friends[i].AvatarURL = friendAvatars[i]
	}

	// Presence follows the same rules as the profile: a private profile seen by
	// a non-friend, a hidden-stats profile, a blocker, and show_online_status
	// all erase the online flag.
	friendOnline := make([]*bool, len(friends))
	for i := range friends {
		friendOnline[i] = &friends[i].IsOnline
	}
	if err := privacy.StripHiddenPresence(h.db, viewerID, friendIDs, friendOnline); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}

	c.JSON(http.StatusOK, models.SuccessResponse(friends))
}

// GetFriendStatus godoc
// @Summary      Get relationship status
// @Description  Get follow flags and friendship status with another user
// @Tags         Friends
// @Produce      json
// @Param        userId path string true "User ID"
// @Success      200 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Router       /friends/status/{userId} [get]
// @Security     BearerAuth
func (h *FriendsHandler) GetFriendStatus(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}

	targetUserID := c.Param("userId")
	if _, err := uuid.Parse(targetUserID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user ID"))
		return
	}

	if claims.UserID == targetUserID {
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
			"status":      "self",
			"friendship":  "self",
			"following":   false,
			"followed_by": false,
			"follows_you": false,
		}))
		return
	}

	var following, followedBy, isFriend bool
	var outgoingID, incomingID string
	err := h.db.QueryRow(`
		SELECT
			EXISTS(SELECT 1 FROM subscriptions WHERE subscriber_id = $1 AND target_id = $2),
			EXISTS(SELECT 1 FROM subscriptions WHERE subscriber_id = $2 AND target_id = $1),
			EXISTS(
				SELECT 1 FROM friendships
				WHERE (user1_id = $1 AND user2_id = $2) OR (user1_id = $2 AND user2_id = $1)
			),
			COALESCE((SELECT id::text FROM friend_requests WHERE sender_id = $1 AND receiver_id = $2 AND status = 'pending' LIMIT 1), ''),
			COALESCE((SELECT id::text FROM friend_requests WHERE sender_id = $2 AND receiver_id = $1 AND status = 'pending' LIMIT 1), '')
	`, claims.UserID, targetUserID).Scan(&following, &followedBy, &isFriend, &outgoingID, &incomingID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}

	friendship := "none"
	requestID := ""
	if isFriend {
		friendship = "friends"
	} else if outgoingID != "" {
		friendship = "outgoing"
		requestID = outgoingID
	} else if incomingID != "" {
		friendship = "incoming"
		requestID = incomingID
	}

	// Keep the legacy `status` / `follows_you` keys for cached old clients.
	legacyStatus := "none"
	if isFriend {
		legacyStatus = "friends"
	} else if following {
		legacyStatus = "subscribed"
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"status":      legacyStatus,
		"follows_you": followedBy,
		"following":   following,
		"followed_by": followedBy,
		"friendship":  friendship,
		"request_id":  requestID,
	}))
}

type friendRequestPayload struct {
	UserID     string `json:"user_id"`
	ReceiverID string `json:"receiver_id"`
}

// SendFriendRequest godoc
// @Summary      Send a friend request
// @Description  Send a friend request. If the target already has a pending request to the caller, the pair becomes friends immediately.
// @Tags         Friends
// @Produce      json
// @Success      200 {object} models.APIResponse
// @Router       /friends/requests [post]
// @Security     BearerAuth
func (h *FriendsHandler) SendFriendRequest(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}

	var req friendRequestPayload
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}
	targetID := req.UserID
	if targetID == "" {
		targetID = req.ReceiverID
	}
	if targetID == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}

	senderID := claims.UserID
	if !h.validateTarget(c, senderID, targetID, "Cannot add yourself as a friend") {
		return
	}

	blocked, err := h.blockedBetween(senderID, targetID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	if blocked {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Cannot send friend request to this user"))
		return
	}

	tx, err := h.db.Begin()
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	defer tx.Rollback()

	var alreadyFriends bool
	if err := tx.QueryRow(`
		SELECT EXISTS(
			SELECT 1 FROM friendships
			WHERE (user1_id = $1 AND user2_id = $2) OR (user1_id = $2 AND user2_id = $1)
		)
	`, senderID, targetID).Scan(&alreadyFriends); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	if alreadyFriends {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Already friends"))
		return
	}

	// Is there a pending request between the pair in either direction?
	var pendingID, pendingSender string
	pendingErr := tx.QueryRow(`
		SELECT id, sender_id FROM friend_requests
		WHERE status = 'pending'
		  AND ((sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1))
		LIMIT 1
	`, senderID, targetID).Scan(&pendingID, &pendingSender)
	switch {
	case pendingErr == nil && pendingSender == senderID:
		// Same request already pending — idempotent.
		if err := tx.Commit(); err != nil {
			c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
			return
		}
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
			"status":     "pending",
			"request_id": pendingID,
		}))
		return
	case pendingErr == nil && pendingSender == targetID:
		// The target already requested the caller — auto-accept.
		if _, err := tx.Exec(`
			UPDATE friend_requests SET status = 'accepted', updated_at = NOW() WHERE id = $1
		`, pendingID); err != nil {
			c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
			return
		}
		user1, user2 := orderPair(senderID, targetID)
		if _, err := tx.Exec(`
			INSERT INTO friendships (user1_id, user2_id) VALUES ($1, $2)
			ON CONFLICT (user1_id, user2_id) DO NOTHING
		`, user1, user2); err != nil {
			c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
			return
		}
		if err := tx.Commit(); err != nil {
			c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
			return
		}
		invalidateFriendCaches(h.redis, senderID, targetID)
		achievements.EmitAchievement(h.achEngine, senderID, achievements.EventFriendAdded)
		achievements.EmitAchievement(h.achEngine, targetID, achievements.EventFriendAdded)
		achievements.EmitAchievement(h.achEngine, senderID, achievements.EventSocialGraphChanged)
		achievements.EmitAchievement(h.achEngine, targetID, achievements.EventSocialGraphChanged)
		senderUsername := profiles.UsernameByID(h.db, senderID)
		// The original requester (targetID) gets the "accepted" notification.
		h.createFriendNotification(targetID, "friend_accepted", senderUsername, &senderID, "")
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
			"status":         "friends",
			"became_friends": true,
		}))
		return
	case pendingErr != nil && pendingErr != sql.ErrNoRows:
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}

	// Rejected within the cooldown window? Silent rejection + 7-day cooldown.
	var coolingDown bool
	cooldownCutoff := time.Now().Add(-friendRequestRejectedCooldown)
	if err := tx.QueryRow(`
		SELECT EXISTS(
			SELECT 1 FROM friend_requests
			WHERE sender_id = $1 AND receiver_id = $2 AND status = 'rejected'
			  AND updated_at > $3
		)
	`, senderID, targetID, cooldownCutoff).Scan(&coolingDown); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	if coolingDown {
		c.JSON(http.StatusTooManyRequests, models.ErrorResponse("Friend request cooldown is active"))
		return
	}

	var pendingCount int
	if err := tx.QueryRow(`
		SELECT COUNT(*) FROM friend_requests WHERE sender_id = $1 AND status = 'pending'
	`, senderID).Scan(&pendingCount); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	if pendingCount >= maxPendingFriendRequests {
		c.JSON(http.StatusTooManyRequests, models.ErrorResponse("Too many pending friend requests"))
		return
	}

	var requestID string
	if err := tx.QueryRow(`
		INSERT INTO friend_requests (sender_id, receiver_id, status)
		VALUES ($1, $2, 'pending')
		RETURNING id
	`, senderID, targetID).Scan(&requestID); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}

	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}

	invalidateFriendCaches(h.redis, senderID, targetID)

	senderUsername := profiles.UsernameByID(h.db, senderID)
	h.createFriendNotification(targetID, "friend_request", senderUsername, &senderID, requestID)

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"status":     "pending",
		"request_id": requestID,
	}))
}

// AcceptFriendRequest godoc
// @Summary      Accept a friend request
// @Router       /friends/requests/{id}/accept [post]
// @Security     BearerAuth
func (h *FriendsHandler) AcceptFriendRequest(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	requestID := c.Param("id")
	if _, err := uuid.Parse(requestID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request ID"))
		return
	}

	tx, err := h.db.Begin()
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	defer tx.Rollback()

	var senderID string
	err = tx.QueryRow(`
		UPDATE friend_requests SET status = 'accepted', updated_at = NOW()
		WHERE id = $1 AND receiver_id = $2 AND status = 'pending'
		RETURNING sender_id
	`, requestID, claims.UserID).Scan(&senderID)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Friend request not found"))
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}

	user1, user2 := orderPair(senderID, claims.UserID)
	res, err := tx.Exec(`
		INSERT INTO friendships (user1_id, user2_id) VALUES ($1, $2)
		ON CONFLICT (user1_id, user2_id) DO NOTHING
	`, user1, user2)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	inserted, _ := res.RowsAffected()

	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}

	if inserted > 0 {
		invalidateFriendCaches(h.redis, senderID, claims.UserID)
		achievements.EmitAchievement(h.achEngine, senderID, achievements.EventFriendAdded)
		achievements.EmitAchievement(h.achEngine, claims.UserID, achievements.EventFriendAdded)
		achievements.EmitAchievement(h.achEngine, senderID, achievements.EventSocialGraphChanged)
		achievements.EmitAchievement(h.achEngine, claims.UserID, achievements.EventSocialGraphChanged)
		accepterUsername := profiles.UsernameByID(h.db, claims.UserID)
		h.createFriendNotification(senderID, "friend_accepted", accepterUsername, &claims.UserID, "")
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"status": "friends"}))
}

// RejectFriendRequest godoc
// @Summary      Reject a friend request (silent for the sender)
// @Router       /friends/requests/{id}/reject [post]
// @Security     BearerAuth
func (h *FriendsHandler) RejectFriendRequest(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	requestID := c.Param("id")
	if _, err := uuid.Parse(requestID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request ID"))
		return
	}

	var senderID string
	err := h.db.QueryRow(`
		UPDATE friend_requests SET status = 'rejected', updated_at = NOW()
		WHERE id = $1 AND receiver_id = $2 AND status = 'pending'
		RETURNING sender_id
	`, requestID, claims.UserID).Scan(&senderID)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Friend request not found"))
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}

	invalidateFriendCaches(h.redis, senderID, claims.UserID)
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"status": "rejected"}))
}

// CancelFriendRequest godoc
// @Summary      Cancel an outgoing friend request
// @Router       /friends/requests/{id} [delete]
// @Security     BearerAuth
func (h *FriendsHandler) CancelFriendRequest(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	requestID := c.Param("id")
	if _, err := uuid.Parse(requestID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request ID"))
		return
	}

	var receiverID string
	err := h.db.QueryRow(`
		DELETE FROM friend_requests
		WHERE id = $1 AND sender_id = $2 AND status = 'pending'
		RETURNING receiver_id
	`, requestID, claims.UserID).Scan(&receiverID)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Friend request not found"))
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}

	invalidateFriendCaches(h.redis, claims.UserID, receiverID)
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"status": "cancelled"}))
}

// GetFriendRequests returns the caller's incoming and outgoing pending requests.
func (h *FriendsHandler) GetFriendRequests(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}

	incoming, err := h.queryFriendRequestItems(`
		SELECT r.id, r.sender_id, p.username, p.public_id, p.display_name,
		       p.nickname_emoji_id, p.avatar_url, p.is_online, r.created_at
		FROM friend_requests r
		JOIN profiles p ON p.id = r.sender_id
		WHERE r.receiver_id = $1 AND r.status = 'pending'
		ORDER BY r.created_at DESC, p.username ASC
	`, claims.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	outgoing, err := h.queryFriendRequestItems(`
		SELECT r.id, r.receiver_id, p.username, p.public_id, p.display_name,
		       p.nickname_emoji_id, p.avatar_url, p.is_online, r.created_at
		FROM friend_requests r
		JOIN profiles p ON p.id = r.receiver_id
		WHERE r.sender_id = $1 AND r.status = 'pending'
		ORDER BY r.created_at DESC, p.username ASC
	`, claims.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}

	if !h.anonymizeFriendRequestItems(c, claims.UserID, &incoming, &outgoing) {
		return
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"incoming": incoming,
		"outgoing": outgoing,
	}))
}

func (h *FriendsHandler) queryFriendRequestItems(query, userID string) ([]models.FriendRequestItem, error) {
	rows, err := h.db.Query(query, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []models.FriendRequestItem{}
	for rows.Next() {
		var it models.FriendRequestItem
		var createdAt time.Time
		if err := rows.Scan(&it.ID, &it.UserID, &it.Username, &it.PublicID, &it.DisplayName, &it.NicknameEmojiID, &it.AvatarURL, &it.IsOnline, &createdAt); err != nil {
			continue
		}
		it.CreatedAt = createdAt.Format(time.RFC3339)
		items = append(items, it)
	}
	return items, rows.Err()
}

// anonymizeFriendRequestItems strips avatars/presence hidden by privacy for
// the viewer across the incoming and outgoing lists in one batch each.
func (h *FriendsHandler) anonymizeFriendRequestItems(c *gin.Context, viewerID string, lists ...*[]models.FriendRequestItem) bool {
	var ids []string
	var avatars []*string
	for _, list := range lists {
		for i := range *list {
			ids = append(ids, (*list)[i].UserID)
			avatars = append(avatars, (*list)[i].AvatarURL)
		}
	}
	if len(ids) == 0 {
		return true
	}
	if err := privacy.StripHiddenAvatars(h.db, viewerID, ids, avatars); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return false
	}
	online := make([]*bool, len(ids))
	idx := 0
	for _, list := range lists {
		for i := range *list {
			online[idx] = &(*list)[i].IsOnline
			idx++
		}
	}
	if err := privacy.StripHiddenPresence(h.db, viewerID, ids, online); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return false
	}
	idx = 0
	for _, list := range lists {
		for i := range *list {
			(*list)[i].AvatarURL = avatars[idx]
			idx++
		}
	}
	return true
}

// RemoveFriend godoc
// @Summary      Remove a friend
// @Description  Remove a confirmed friendship. Does NOT unfollow either user.
// @Tags         Friends
// @Produce      json
// @Param        userId path string true "Friend user ID"
// @Success      200 {object} models.APIResponse
// @Router       /friends/{userId} [delete]
// @Security     BearerAuth
func (h *FriendsHandler) RemoveFriend(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	targetUserID := c.Param("userId")
	if _, err := uuid.Parse(targetUserID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user ID"))
		return
	}
	if claims.UserID == targetUserID {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Cannot unfriend yourself"))
		return
	}

	result, err := h.db.Exec(`
		DELETE FROM friendships
		WHERE (user1_id = $1 AND user2_id = $2) OR (user1_id = $2 AND user2_id = $1)
	`, claims.UserID, targetUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}
	removed, _ := result.RowsAffected()
	if removed == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Not friends"))
		return
	}

	// Revoke live WebSocket subscriptions to each other's wall/now-playing rooms
	// so an ex-friend stops receiving private realtime events immediately.
	// «Избранные» stories require a confirmed friendship — drop the pair from
	// each other's close-friends selections as well.
	if _, err := h.db.Exec(`
		DELETE FROM story_close_friends
		WHERE (owner_id = $1 AND friend_id = $2) OR (owner_id = $2 AND friend_id = $1)
	`, claims.UserID, targetUserID); err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("Internal server error"))
		return
	}

	if h.hub != nil {
		h.hub.ForceUnsubscribeFromWallRooms(claims.UserID, targetUserID)
		h.hub.ForceUnsubscribeFromWallRooms(targetUserID, claims.UserID)
		h.hub.ForceUnsubscribeFromNowPlayingRooms(claims.UserID, targetUserID)
		h.hub.ForceUnsubscribeFromNowPlayingRooms(targetUserID, claims.UserID)
	}

	invalidateFriendCaches(h.redis, claims.UserID, targetUserID)

	achievements.EmitAchievement(h.achEngine, claims.UserID, achievements.EventSocialGraphChanged)
	achievements.EmitAchievement(h.achEngine, targetUserID, achievements.EventSocialGraphChanged)

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"status": "removed"}))
}

// createFriendNotification sends a WebSocket notification for social events.
func (h *FriendsHandler) createFriendNotification(userID, notifType, actorUsername string, relatedUserID *string, requestID string) {
	if h.notif == nil {
		return
	}
	params := &models.NotificationParams{Actor: actorUsername, RequestID: requestID}
	_, err := h.notif.CreateNotification(notifications.CreateParams{
		RecipientID: userID,
		Type:        notifType,
		Params:      params,
		ActorID:     relatedUserID,
	})
	if err != nil {
		log.Printf("[Friends] Failed to create notification: %v", err)
	}
}
