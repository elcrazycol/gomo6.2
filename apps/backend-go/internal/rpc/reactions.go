package rpc

import (
	"database/sql"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/notifications"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/google/uuid"
	"github.com/lib/pq"
)

type reactionSettingsResponse struct {
	BaseEmoji           string   `json:"base_emoji"`
	BaseCustomEmojiID   string   `json:"base_custom_emoji_id,omitempty"`
	QuickCustomEmojiIDs []string `json:"quick_custom_emoji_ids"`
}

type reactionSettingsRequest struct {
	BaseEmoji           string   `json:"base_emoji"`
	BaseCustomEmojiID   string   `json:"base_custom_emoji_id"`
	QuickCustomEmojiIDs []string `json:"quick_custom_emoji_ids"`
}

const defaultReactionEmoji = "❤️"

func (h *RPCHandler) GetReactionSettings(c *gin.Context) {
	userID := httpx.AuthenticatedUserID(c)
	if userID == "" {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Not authenticated"))
		return
	}

	var result reactionSettingsResponse
	var baseCustomID sql.NullString
	var quickIDs pq.StringArray
	err := h.db.QueryRow(`
		SELECT base_emoji, base_custom_emoji_id::text, quick_custom_emoji_ids::text[]
		FROM user_reaction_settings WHERE user_id = $1
	`, userID).Scan(&result.BaseEmoji, &baseCustomID, &quickIDs)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusOK, models.SuccessResponse(reactionSettingsResponse{
			BaseEmoji: defaultReactionEmoji, QuickCustomEmojiIDs: []string{},
		}))
		return
	}
	if err != nil {
		httpx.ServerError(c, "reaction settings read failed", err)
		return
	}
	result.BaseCustomEmojiID = baseCustomID.String
	if result.BaseCustomEmojiID != "" {
		allowed, checkErr := h.userCanUseCustomEmoji(userID, result.BaseCustomEmojiID)
		if checkErr != nil {
			httpx.ServerError(c, "custom emoji validation failed", checkErr)
			return
		}
		if !allowed {
			result.BaseCustomEmojiID = ""
			result.BaseEmoji = defaultReactionEmoji
		}
	}
	for _, id := range quickIDs {
		allowed, checkErr := h.userCanUseCustomEmoji(userID, id)
		if checkErr != nil {
			httpx.ServerError(c, "custom emoji validation failed", checkErr)
			return
		}
		if allowed {
			// Defensive: a legacy row may list the base emoji in the quick row.
			if id != result.BaseCustomEmojiID {
				result.QuickCustomEmojiIDs = append(result.QuickCustomEmojiIDs, id)
			}
		}
	}
	if result.QuickCustomEmojiIDs == nil {
		result.QuickCustomEmojiIDs = []string{}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(result))
}

func (h *RPCHandler) UpdateReactionSettings(c *gin.Context) {
	userID := httpx.AuthenticatedUserID(c)
	if userID == "" {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Not authenticated"))
		return
	}
	var body reactionSettingsRequest
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid reaction settings"))
		return
	}

	body.BaseEmoji = strings.TrimSpace(body.BaseEmoji)
	body.BaseCustomEmojiID = strings.TrimSpace(body.BaseCustomEmojiID)
	if body.BaseCustomEmojiID != "" {
		if _, err := uuid.Parse(body.BaseCustomEmojiID); err != nil || body.BaseEmoji != "" {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Choose one valid base reaction"))
			return
		}
	} else if !validReactionEmoji(body.BaseEmoji) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid base reaction"))
		return
	}
	if len(body.QuickCustomEmojiIDs) > 3 {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("At most three custom quick reactions are allowed"))
		return
	}

	quickIDs := make([]string, 0, len(body.QuickCustomEmojiIDs))
	seen := make(map[string]struct{}, len(body.QuickCustomEmojiIDs))
	for _, rawID := range body.QuickCustomEmojiIDs {
		id := strings.TrimSpace(rawID)
		if _, err := uuid.Parse(id); err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid custom emoji"))
			return
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		quickIDs = append(quickIDs, id)
	}

	emojiIDs := append([]string(nil), quickIDs...)
	if body.BaseCustomEmojiID != "" {
		emojiIDs = append(emojiIDs, body.BaseCustomEmojiID)
	}
	for _, emojiID := range emojiIDs {
		allowed, err := h.userCanUseCustomEmoji(userID, emojiID)
		if err != nil {
			httpx.ServerError(c, "custom emoji validation failed", err)
			return
		}
		if !allowed {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Custom emoji is unavailable"))
			return
		}
	}

	baseCustom := nullableReactionSetting(body.BaseCustomEmojiID)
	// The base reaction and the quick row are mutually exclusive: the same
	// custom emoji may not occupy both slots, whichever client wrote it.
	if body.BaseCustomEmojiID != "" {
		filtered := quickIDs[:0]
		for _, id := range quickIDs {
			if id != body.BaseCustomEmojiID {
				filtered = append(filtered, id)
			}
		}
		quickIDs = filtered
	}
	row := h.db.QueryRow(`
		INSERT INTO user_reaction_settings
			(user_id, base_emoji, base_custom_emoji_id, quick_custom_emoji_ids, updated_at)
		VALUES ($1, $2, $3, $4::uuid[], NOW())
		ON CONFLICT (user_id) DO UPDATE SET
			base_emoji = EXCLUDED.base_emoji,
			base_custom_emoji_id = EXCLUDED.base_custom_emoji_id,
			quick_custom_emoji_ids = EXCLUDED.quick_custom_emoji_ids,
			updated_at = NOW()
		RETURNING base_emoji, base_custom_emoji_id::text, quick_custom_emoji_ids::text[]
	`, userID, body.BaseEmoji, baseCustom, pq.Array(quickIDs))
	var result reactionSettingsResponse
	var baseCustomID sql.NullString
	var storedQuickIDs pq.StringArray
	if err := row.Scan(&result.BaseEmoji, &baseCustomID, &storedQuickIDs); err != nil {
		httpx.ServerError(c, "reaction settings write failed", err)
		return
	}
	result.BaseCustomEmojiID = baseCustomID.String
	result.QuickCustomEmojiIDs = []string(storedQuickIDs)
	if result.QuickCustomEmojiIDs == nil {
		result.QuickCustomEmojiIDs = []string{}
	}
	// The GET is behind the shared data cache: without this, every other page
	// (and a reload) keeps serving the previous base reaction for up to 2 min.
	if h.redis != nil {
		cache.InvalidateByPattern(h.redis, "data:/api/v1/user/reaction-settings*")
	}
	c.JSON(http.StatusOK, models.SuccessResponse(result))
}

func nullableReactionSetting(value string) interface{} {
	if value == "" {
		return nil
	}
	return value
}

func validReactionEmoji(value string) bool {
	value = strings.TrimSpace(value)
	return value != "" && len([]rune(value)) <= 8 && len(value) <= 32
}

func (h *RPCHandler) userCanUseCustomEmoji(userID, emojiID string) (bool, error) {
	var allowed bool
	err := h.db.QueryRow(`
		SELECT EXISTS (
			SELECT 1
			FROM custom_emojis ce
			JOIN emoji_packs ep ON ep.id = ce.pack_id
			LEFT JOIN user_emoji_subscriptions ues
				ON ues.pack_id = ep.id AND ues.user_id = $2
			WHERE ce.id = $1 AND (ep.author_id = $2 OR ues.user_id IS NOT NULL)
		)
	`, emojiID, userID).Scan(&allowed)
	return allowed, err
}

type setReactionRequest struct {
	Emoji         string `json:"emoji"`
	CustomEmojiID string `json:"custom_emoji_id"`
}

type reactionGroup struct {
	Emoji         string `json:"emoji"`
	CustomEmojiID string `json:"custom_emoji_id,omitempty"`
	Count         int    `json:"count"`
}

type reactionUser struct {
	ID          string  `json:"id"`
	Username    string  `json:"username"`
	DisplayName *string `json:"display_name,omitempty"`
	PublicID    *int64  `json:"public_id,omitempty"`
	AvatarURL   *string `json:"avatar_url,omitempty"`
}

type reactionChoice struct {
	Emoji         string `json:"emoji,omitempty"`
	CustomEmojiID string `json:"custom_emoji_id,omitempty"`
}

type reactionDetails struct {
	Reactions  []reactionGroup `json:"reactions"`
	MyReaction *reactionChoice `json:"my_reaction"`
	Users      []reactionUser  `json:"users"`
	Count      int             `json:"count"`
	HasMore    bool            `json:"has_more"`
}

type reactionTarget struct {
	table    string
	idColumn string
	// ownerSelect returns two values: the content's author (like recipient)
	// and a related ID — the thread for a post, the owner for a wall post.
	ownerSelect string
	cacheName   string
	// kind selects the visibility rule, notification shape and achievement
	// entity type: "post", "thread" or "wall_post".
	kind string
}

var postReactionTarget = reactionTarget{
	table: "post_likes", idColumn: "post_id",
	ownerSelect: "SELECT user_id, thread_id FROM posts WHERE id = $1",
	cacheName:   "post",
	kind:        "post",
}
var threadReactionTarget = reactionTarget{
	table: "thread_reactions", idColumn: "thread_id",
	ownerSelect: "SELECT user_id, id FROM threads WHERE id = $1",
	cacheName:   "thread",
	kind:        "thread",
}
var wallPostReactionTarget = reactionTarget{
	table: "profile_wall_post_reactions", idColumn: "post_id",
	ownerSelect: "SELECT user_id, author_id FROM profile_wall_posts WHERE id = $1",
	cacheName:   "wall_post",
	kind:        "wall_post",
}

func (h *RPCHandler) SetPostReaction(c *gin.Context) {
	h.setContentReaction(c, postReactionTarget)
}

func (h *RPCHandler) SetThreadReaction(c *gin.Context) {
	h.setContentReaction(c, threadReactionTarget)
}

func (h *RPCHandler) SetWallPostReaction(c *gin.Context) {
	h.setContentReaction(c, wallPostReactionTarget)
}

func (h *RPCHandler) setContentReaction(c *gin.Context, target reactionTarget) {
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
	var body setReactionRequest
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid reaction"))
		return
	}
	body.Emoji = strings.TrimSpace(body.Emoji)
	body.CustomEmojiID = strings.TrimSpace(body.CustomEmojiID)
	if body.CustomEmojiID != "" {
		if _, err := uuid.Parse(body.CustomEmojiID); err != nil || body.Emoji != "" {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Choose one valid reaction"))
			return
		}
		allowed, err := h.userCanUseCustomEmoji(userID, body.CustomEmojiID)
		if err != nil {
			httpx.ServerError(c, "custom emoji validation failed", err)
			return
		}
		if !allowed {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Custom emoji is unavailable"))
			return
		}
	} else if !validReactionEmoji(body.Emoji) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid reaction"))
		return
	}

	var authorID, relatedThreadID string
	if err := h.db.QueryRow(target.ownerSelect, contentID).Scan(&authorID, &relatedThreadID); err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, models.ErrorResponse("Content not found"))
			return
		}
		httpx.ServerError(c, "content lookup failed", err)
		return
	}
	visible, err := h.contentReactionVisible(target, contentID, userID)
	if err != nil {
		httpx.ServerError(c, "content visibility check failed", err)
		return
	}
	if !visible {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Content not found"))
		return
	}

	storedEmoji := body.Emoji
	if body.CustomEmojiID != "" {
		// Keep a usable legacy fallback if the emoji pack is deleted later and
		// the FK clears custom_emoji_id.
		storedEmoji = defaultReactionEmoji
	}
	var inserted bool
	err = h.db.QueryRow(`
		INSERT INTO `+target.table+` (`+target.idColumn+`, user_id, reaction_emoji, custom_emoji_id)
		VALUES ($1, $2, $3, NULLIF($4, '')::uuid)
		ON CONFLICT (`+target.idColumn+`, user_id) DO UPDATE SET
			reaction_emoji = EXCLUDED.reaction_emoji,
			custom_emoji_id = EXCLUDED.custom_emoji_id
		RETURNING (xmax = 0)
	`, contentID, userID, storedEmoji, body.CustomEmojiID).Scan(&inserted)
	if err != nil {
		httpx.ServerError(c, "reaction write failed", err)
		return
	}

	if inserted {
		h.emitReactionLikeEffects(target, contentID, relatedThreadID, authorID, userID)
	}
	h.invalidateReactionCache(target, contentID, relatedThreadID)
	groups, _ := h.loadReactionGroups(target, contentID)
	myReaction := &reactionChoice{Emoji: body.Emoji}
	if body.CustomEmojiID != "" {
		myReaction = &reactionChoice{CustomEmojiID: body.CustomEmojiID}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"emoji": body.Emoji, "custom_emoji_id": body.CustomEmojiID, "is_liked": true,
		"reactions": groups, "my_reaction": myReaction,
	}))
}

func (h *RPCHandler) DeletePostReaction(c *gin.Context) {
	h.deleteContentReaction(c, postReactionTarget)
}

func (h *RPCHandler) DeleteThreadReaction(c *gin.Context) {
	h.deleteContentReaction(c, threadReactionTarget)
}

func (h *RPCHandler) DeleteWallPostReaction(c *gin.Context) {
	h.deleteContentReaction(c, wallPostReactionTarget)
}

func (h *RPCHandler) deleteContentReaction(c *gin.Context, target reactionTarget) {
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
	var authorID, relatedThreadID string
	if err := h.db.QueryRow(target.ownerSelect, contentID).Scan(&authorID, &relatedThreadID); err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, models.ErrorResponse("Content not found"))
			return
		}
		httpx.ServerError(c, "content lookup failed", err)
		return
	}
	visible, err := h.contentReactionVisible(target, contentID, userID)
	if err != nil {
		httpx.ServerError(c, "content visibility check failed", err)
		return
	}
	if !visible {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Content not found"))
		return
	}
	result, err := h.db.Exec(`
		DELETE FROM `+target.table+` WHERE `+target.idColumn+` = $1 AND user_id = $2
	`, contentID, userID)
	if err != nil {
		httpx.ServerError(c, "reaction removal failed", err)
		return
	}
	changed, _ := result.RowsAffected()
	h.invalidateReactionCache(target, contentID, relatedThreadID)
	groups, _ := h.loadReactionGroups(target, contentID)
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"deleted": changed > 0, "is_liked": false,
		"reactions": groups, "my_reaction": nil,
	}))
}

func (h *RPCHandler) contentReactionVisible(target reactionTarget, contentID, viewerID string) (bool, error) {
	if target.kind == "wall_post" {
		var ownerID string
		if err := h.db.QueryRow(`SELECT user_id FROM profile_wall_posts WHERE id = $1`, contentID).Scan(&ownerID); err != nil {
			if err == sql.ErrNoRows {
				return false, nil
			}
			return false, err
		}
		return privacy.CanViewWall(h.db, viewerID, ownerID)
	}
	predicate, visibilityArgs := rpcLikesVisibilityPredicate(viewerID, 2)
	args := []interface{}{contentID}
	args = append(args, visibilityArgs...)
	query := ""
	if target.cacheName == "post" {
		query = `
			SELECT EXISTS (
				SELECT 1 FROM posts p
				LEFT JOIN threads t ON p.thread_id = t.id
				LEFT JOIN boards b ON t.board_id = b.id
				LEFT JOIN channels ch ON t.channel_id = ch.id
				WHERE p.id = $1 AND ` + predicate + `
			)
		`
	} else {
		query = `
			SELECT EXISTS (
				SELECT 1 FROM threads t
				LEFT JOIN boards b ON t.board_id = b.id
				LEFT JOIN channels ch ON t.channel_id = ch.id
				WHERE t.id = $1 AND ` + predicate + `
			)
		`
	}
	var visible bool
	err := h.db.QueryRow(query, args...).Scan(&visible)
	return visible, err
}

func (h *RPCHandler) emitReactionLikeEffects(target reactionTarget, contentID, relatedID, authorID, userID string) {
	if authorID != "" && authorID != userID && h.notif != nil {
		actor := ""
		_ = h.db.QueryRow(`SELECT username FROM users WHERE id = $1`, userID).Scan(&actor)
		params := &models.NotificationParams{Actor: actor}
		if target.kind == "wall_post" {
			// Wall reactions reuse the existing wall_post_like notification
			// (grouped client-side, same deep-link target on the wall post).
			_, _ = h.notif.CreateWallNotification(notifications.CreateParams{
				RecipientID:       authorID,
				Type:              "wall_post_like",
				Params:            params,
				RelatedWallPostID: &contentID,
				WallOwnerID:       stringPointer(relatedID),
				ActorID:           &userID,
			})
		} else {
			var relatedPostID *string
			var relatedThreadID *string
			if target.cacheName == "post" {
				relatedPostID = &contentID
				if relatedID != "" {
					relatedThreadID = &relatedID
				}
			} else {
				relatedThreadID = &contentID
			}
			_, _ = h.notif.CreateNotification(notifications.CreateParams{
				RecipientID:     authorID,
				Type:            "like",
				Params:          params,
				RelatedThreadID: relatedThreadID,
				RelatedPostID:   relatedPostID,
				ActorID:         &userID,
			})
		}
	}

}

func (h *RPCHandler) invalidateReactionCache(target reactionTarget, contentID, relatedID string) {
	if h.redis == nil {
		return
	}
	if target.kind == "wall_post" {
		cache.InvalidateCacheForWallPost(h.redis, contentID)
		cache.InvalidateByPattern(h.redis, "data:/api/v1/wall-posts/"+contentID+"/reactions*")
		cache.InvalidateByPattern(h.redis, "data:/api/v1/profile_wall_post_reactions*post_id=eq."+contentID+"*")
		cache.InvalidateByPattern(h.redis, "data:/api/v1/profile_wall_post_reactions*")
		if relatedID != "" {
			cache.InvalidateCacheForProfileWall(h.redis, relatedID)
		}
		cache.InvalidateCacheForFeed(h.redis)
		return
	}
	if target.cacheName == "post" {
		cache.InvalidateCacheForPostLike(h.redis, contentID, relatedID)
		cache.InvalidateByPattern(h.redis, "data:/api/v1/posts/"+contentID+"/reactions*")
	} else {
		cache.InvalidateCacheForThreadLike(h.redis, contentID)
		cache.InvalidateByPattern(h.redis, "data:/api/v1/threads/"+contentID+"/reactions*")
		cache.InvalidateCacheForFeed(h.redis)
	}
}

func (h *RPCHandler) GetPostReactionDetails(c *gin.Context) {
	h.getReactionDetails(c, postReactionTarget)
}

func (h *RPCHandler) GetThreadReactionDetails(c *gin.Context) {
	h.getReactionDetails(c, threadReactionTarget)
}

func (h *RPCHandler) GetWallPostReactionDetails(c *gin.Context) {
	h.getReactionDetails(c, wallPostReactionTarget)
}

func (h *RPCHandler) getReactionDetails(c *gin.Context, target reactionTarget) {
	viewerID := httpx.AuthenticatedUserID(c)
	contentID := c.Param("id")
	if _, err := uuid.Parse(contentID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid content ID"))
		return
	}
	var authorID string
	ownerQuery := strings.Replace(target.ownerSelect, ", thread_id", "", 1)
	if target.cacheName == "thread" {
		ownerQuery = "SELECT user_id FROM threads WHERE id = $1"
	}
	if target.kind == "wall_post" {
		ownerQuery = "SELECT author_id FROM profile_wall_posts WHERE id = $1"
	}
	if err := h.db.QueryRow(ownerQuery, contentID).Scan(&authorID); err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, models.ErrorResponse("Content not found"))
			return
		}
		httpx.ServerError(c, "content lookup failed", err)
		return
	}
	visible, err := h.contentReactionVisible(target, contentID, viewerID)
	if err != nil {
		httpx.ServerError(c, "content visibility check failed", err)
		return
	}
	if !visible {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Content not found"))
		return
	}

	groups, err := h.loadReactionGroups(target, contentID)
	if err != nil {
		httpx.ServerError(c, "reaction summary failed", err)
		return
	}
	myReaction, err := h.loadMyReaction(target, contentID, viewerID)
	if err != nil {
		httpx.ServerError(c, "viewer reaction lookup failed", err)
		return
	}
	details := reactionDetails{Reactions: groups, MyReaction: myReaction, Users: []reactionUser{}}

	// The audience list (who reacted) is visible only to the content's author.
	// Everyone else still gets the public aggregate chips and their own state.
	if viewerID == "" || viewerID != authorID {
		c.JSON(http.StatusOK, models.SuccessResponse(details))
		return
	}
	selectedEmoji := strings.TrimSpace(c.Query("emoji"))
	selectedCustomID := strings.TrimSpace(c.Query("custom_emoji_id"))
	if selectedEmoji != "" || selectedCustomID != "" {
		limit := 50
		offset := 0
		if raw := c.Query("limit"); raw != "" {
			if parsed, parseErr := strconv.Atoi(raw); parseErr == nil && parsed > 0 && parsed <= 50 {
				limit = parsed
			}
		}
		if raw := c.Query("offset"); raw != "" {
			if parsed, parseErr := strconv.Atoi(raw); parseErr == nil && parsed >= 0 {
				offset = parsed
			}
		}
		details.Users, details.Count, err = h.loadReactionUsers(target, contentID, viewerID, selectedEmoji, selectedCustomID, limit, offset)
		if err != nil {
			httpx.ServerError(c, "reaction users failed", err)
			return
		}
		details.HasMore = offset+len(details.Users) < details.Count
	}
	c.JSON(http.StatusOK, models.SuccessResponse(details))
}

func (h *RPCHandler) loadMyReaction(target reactionTarget, contentID, viewerID string) (*reactionChoice, error) {
	if viewerID == "" {
		return nil, nil
	}
	var emoji string
	var customID sql.NullString
	err := h.db.QueryRow(`
		SELECT reaction_emoji, custom_emoji_id::text
		FROM `+target.table+`
		WHERE `+target.idColumn+` = $1 AND user_id = $2
	`, contentID, viewerID).Scan(&emoji, &customID)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if customID.Valid && customID.String != "" {
		return &reactionChoice{CustomEmojiID: customID.String}, nil
	}
	return &reactionChoice{Emoji: emoji}, nil
}

func (h *RPCHandler) loadReactionGroups(target reactionTarget, contentID string) ([]reactionGroup, error) {
	rows, err := h.db.Query(`
		SELECT reaction_emoji, custom_emoji_id::text, COUNT(*)::int
		FROM `+target.table+`
		WHERE `+target.idColumn+` = $1
		GROUP BY reaction_emoji, custom_emoji_id
		ORDER BY COUNT(*) DESC, reaction_emoji
	`, contentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	groups := make([]reactionGroup, 0)
	for rows.Next() {
		var group reactionGroup
		var customID sql.NullString
		if err := rows.Scan(&group.Emoji, &customID, &group.Count); err != nil {
			return nil, err
		}
		group.CustomEmojiID = customID.String
		groups = append(groups, group)
	}
	return groups, rows.Err()
}

func (h *RPCHandler) loadReactionUsers(target reactionTarget, contentID, viewerID, emoji, customID string, limit, offset int) ([]reactionUser, int, error) {
	var count int
	countQuery := `SELECT COUNT(*) FROM ` + target.table + ` WHERE ` + target.idColumn + ` = $1 AND `
	var args []interface{}
	if customID != "" {
		if _, err := uuid.Parse(customID); err != nil {
			return nil, 0, err
		}
		countQuery += `custom_emoji_id = $2`
		args = []interface{}{contentID, customID}
	} else {
		countQuery += `custom_emoji_id IS NULL AND reaction_emoji = $2`
		args = []interface{}{contentID, emoji}
	}
	if err := h.db.QueryRow(countQuery, args...).Scan(&count); err != nil {
		return nil, 0, err
	}

	query := `
		SELECT u.id::text, u.username, u.display_name, u.public_id, u.avatar_url
		FROM ` + target.table + ` r
		JOIN users u ON u.id = r.user_id
		WHERE r.` + target.idColumn + ` = $1 AND `
	if customID != "" {
		query += `r.custom_emoji_id = $2`
	} else {
		query += `r.custom_emoji_id IS NULL AND r.reaction_emoji = $2`
	}
	query += ` ORDER BY r.created_at DESC LIMIT $3 OFFSET $4`
	args = append(args, limit, offset)
	rows, err := h.db.Query(query, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	users := make([]reactionUser, 0)
	for rows.Next() {
		var user reactionUser
		var displayName, avatarURL sql.NullString
		var publicID sql.NullInt64
		if err := rows.Scan(&user.ID, &user.Username, &displayName, &publicID, &avatarURL); err != nil {
			return nil, 0, err
		}
		if displayName.Valid {
			user.DisplayName = &displayName.String
		}
		if publicID.Valid {
			user.PublicID = &publicID.Int64
		}
		if avatarURL.Valid {
			user.AvatarURL = &avatarURL.String
		}
		users = append(users, user)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}

	// Same avatar privacy rule as the legacy likers list: a hidden avatar is
	// dropped for non-friends, while the person still appears in the list.
	avatarIDs := make([]string, 0, len(users))
	for i := range users {
		if users[i].AvatarURL != nil {
			avatarIDs = append(avatarIDs, users[i].ID)
		}
	}
	if len(avatarIDs) > 0 {
		replacements, hiddenErr := privacy.AvatarReplacements(h.db, viewerID, avatarIDs)
		if hiddenErr != nil {
			return nil, 0, hiddenErr
		}
		for i := range users {
			if replacement, hidden := replacements[users[i].ID]; hidden {
				users[i].AvatarURL = replacement
			}
		}
	}
	return users, count, nil
}

func stringPointer(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}
