package handlers

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/logsafe"
	"github.com/gomo6/backend/internal/mediaurl"
	"github.com/gomo6/backend/internal/privacy"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/achievements"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/models"
	profilepkg "github.com/gomo6/backend/internal/profiles"
	"github.com/gomo6/backend/internal/publicid"
	"github.com/gomo6/backend/internal/search"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

type ProfilesHandler struct {
	db            *sql.DB
	redis         *redis.Client
	achEngine     *achievements.Engine
	hub           *websocket.Hub
	searchIndexer *search.Indexer
}

func NewProfilesHandler(db *sql.DB) *ProfilesHandler {
	return &ProfilesHandler{db: db}
}

// SetSearchIndexer injects the best-effort search indexer (nil disables sync).
func (h *ProfilesHandler) SetSearchIndexer(idx *search.Indexer) { h.searchIndexer = idx }

// SetHub wires the realtime hub so profile edits can be broadcast to every
// connected client (see PublishProfileUpdated).
func (h *ProfilesHandler) SetHub(hub *websocket.Hub) {
	h.hub = hub
}

func (h *ProfilesHandler) SetAchievementEngine(e *achievements.Engine) {
	h.achEngine = e
}

// SetRedis sets the Redis client for cache invalidation
func (h *ProfilesHandler) SetRedis(redis *redis.Client) {
	h.redis = redis
}

// invalidateAuthorContentCache clears every cached response that embeds this
// user's profile fields (display_name, nickname_emoji_id, avatar_url) via a
// users JOIN: the user's own threads, their posts, and the board thread lists
// they appear in. The profile-scoped patterns in InvalidateCacheForProfile
// only match profiles* keys, so without this a nickname-emoji change would
// stay stale in cached threads/posts/board feeds until the data-cache TTL
// expires. Threads are queried by author (threads.user_id) and each thread
// ID is invalidated precisely — the author may have any number of them.
func (h *ProfilesHandler) invalidateAuthorContentCache(c *gin.Context, userID string) {
	if h.redis == nil || h.db == nil || userID == "" {
		return
	}

	// The user's threads: invalidate the thread page, its post list, and the
	// board thread lists (including board_id=in.(...) feeds on the main page,
	// which the eq.-only patterns below can't match).
	rows, err := h.db.QueryContext(c.Request.Context(),
		"SELECT id::text, COALESCE(board_id::text, '') FROM threads WHERE user_id = $1", userID)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var threadID, boardID string
			if rows.Scan(&threadID, &boardID) != nil {
				continue
			}
			cache.InvalidateCacheForThreadInBoard(h.redis, threadID, boardID)
			if boardID != "" {
				// Cover board_id=in.(...) aggregate feeds (main page), not just
				// board_id=eq.<boardID> — the raw board id substring matches
				// both.
				cache.InvalidateByPattern(h.redis, "data:/api/v1/threads*"+boardID+"*")
			}
		}
	}

	// The user's posts: invalidate the post itself and its thread's post list.
	rows, err = h.db.QueryContext(c.Request.Context(),
		"SELECT id::text, COALESCE(thread_id::text, '') FROM posts WHERE user_id = $1", userID)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var postID, threadID string
			if rows.Scan(&postID, &threadID) != nil {
				continue
			}
			cache.InvalidateCacheForPost(h.redis, postID, threadID)
		}
	}

	// The user's wall posts on ANY wall (including other users' walls): the
	// wall list caches embed the author's profile fields via a users JOIN
	// (profile_wall.go LEFT JOIN users u ON u.id = p.author_id), so a change
	// here must also refresh every wall the user has posted on.
	rows, err = h.db.QueryContext(c.Request.Context(),
		"SELECT DISTINCT user_id::text FROM profile_wall_posts WHERE author_id = $1", userID)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var wallOwnerID string
			if rows.Scan(&wallOwnerID) != nil || wallOwnerID == "" {
				continue
			}
			cache.InvalidateCacheForProfileWall(h.redis, wallOwnerID)
		}
	}

	// The user's wall comments on any wall: comment lists embed the commenter's
	// profile fields the same way. Resolve the wall owner via the commented post.
	rows, err = h.db.QueryContext(c.Request.Context(), `
		SELECT DISTINCT wp.user_id::text
		FROM profile_wall_post_comments c
		JOIN profile_wall_posts wp ON wp.id = c.post_id
		WHERE c.user_id = $1`, userID)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var wallOwnerID string
			if rows.Scan(&wallOwnerID) != nil || wallOwnerID == "" {
				continue
			}
			cache.InvalidateCacheForProfileWall(h.redis, wallOwnerID)
		}
	}
}

// applyLivePresence overlays the Redis presence store on profile rows so REST
// responses (and therefore the first paint of a profile page) carry the live
// online/last_seen state instead of the asynchronously flushed DB cache. Rows
// unknown to Redis keep their DB fallback; privacy masking still runs afterwards
// in the caller, so hidden presences stay hidden.
func (h *ProfilesHandler) applyLivePresence(profiles []models.User) {
	if h.hub == nil || len(profiles) == 0 {
		return
	}
	ids := make([]string, 0, len(profiles))
	for i := range profiles {
		if profiles[i].ID != "" {
			ids = append(ids, profiles[i].ID)
		}
	}
	statuses := h.hub.GetPresenceStatuses(ids)
	for i := range profiles {
		st, ok := statuses[profiles[i].ID]
		if !ok {
			continue
		}
		profiles[i].IsOnline = st.Online
		if !st.LastSeen.IsZero() {
			seen := st.LastSeen
			profiles[i].LastSeen = &seen
		}
	}
}

// GetProfiles godoc
// @Summary      List profiles
// @Description  Get user profiles with optional filters
// @Tags         Profiles
// @Produce      json
// @Param        id       query string false "Filter by user ID (eq.uuid or in.(uuid,...))"
// @Param        username query string false "Filter by username"
// @Param        domain   query string false "Filter by domain"
// @Param        limit    query int    false "Max results (1-100)" default(50)
// @Param        offset   query int    false "Offset for pagination"
// @Success      200 {object} models.APIResponse
// @Router       /profiles [get]
func (h *ProfilesHandler) GetProfiles(c *gin.Context) {
	query := `
		SELECT u.id, u.public_id, u.username, u.display_name, u.nickname_emoji_id, u.email, u.domain, u.avatar_url, u.avatar_animated, u.bio, u.bio_json, u.bio_attachments, u.flair, u.aura, u.post_count,
		       u.thread_count, u.wall_post_count, u.comment_count, u.likes_received_count, u.likes_given_count, u.views_received_count,
		       u.is_online, u.last_seen_at, u.created_at, u.is_remote, u.is_anonymous, u.is_service,
		       COALESCE(pc.background_url, '') AS background_url,
		       COALESCE(pc.background_variant, 'banner') AS background_variant,
		       COALESCE(pc.theme_enabled, false) AS theme_enabled,
		       COALESCE(pc.theme_tokens, '{}') AS theme_tokens,
		       u.pronouns
		FROM users u
		LEFT JOIN profile_customization pc ON pc.user_id = u.id
	`

	var args []interface{}
	var conditions []string

	// Identity filters are the only ones that make a lookup safe; `domain` is a
	// federation qualifier, not a selector (every local row shares it).
	hasIdentityFilter := false

	// Handle id filter
	if id := c.Query("id"); id != "" {
		hasIdentityFilter = true
		// Support filters: eq.<uuid> and in.(uuid1,uuid2)
		// The SELECT joins profile_customization (which also has an id column),
		// so every filter must be qualified with the u. alias.
		if strings.HasPrefix(id, "eq.") {
			id = id[3:]
			conditions = append(conditions, "u.id = $"+strconv.Itoa(len(args)+1))
			args = append(args, id)
		} else if strings.HasPrefix(id, "in.(") && strings.HasSuffix(id, ")") {
			rawIDs := strings.TrimSuffix(strings.TrimPrefix(id, "in.("), ")")
			ids := strings.Split(rawIDs, ",")
			placeholders := make([]string, len(ids))
			baseIndex := len(args)
			for i := range ids {
				placeholders[i] = "$" + strconv.Itoa(baseIndex+i+1)
				args = append(args, strings.TrimSpace(ids[i]))
			}
			conditions = append(conditions, "u.id IN ("+strings.Join(placeholders, ",")+")")
		} else {
			conditions = append(conditions, "u.id = $"+strconv.Itoa(len(args)+1))
			args = append(args, id)
		}
	}

	// Handle public_id filter (eq.42 or in.(42,43)) — the human-readable number.
	// An unparseable value is a 404, not a 500: numbers are user-visible, so
	// typos must not reach PostgreSQL as a bigint cast error.
	if pid := c.Query("public_id"); pid != "" {
		hasIdentityFilter = true
		if strings.HasPrefix(pid, "in.(") && strings.HasSuffix(pid, ")") {
			raw := strings.TrimSuffix(strings.TrimPrefix(pid, "in.("), ")")
			ids := strings.Split(raw, ",")
			placeholders := make([]string, 0, len(ids))
			for _, candidate := range ids {
				n, ok := publicid.Parse(strings.TrimSpace(candidate))
				if !ok {
					c.JSON(http.StatusNotFound, models.ErrorResponse("Profile not found"))
					return
				}
				placeholders = append(placeholders, "$"+strconv.Itoa(len(args)+1))
				args = append(args, n)
			}
			if len(placeholders) > 0 {
				conditions = append(conditions, "u.public_id IN ("+strings.Join(placeholders, ",")+")")
			}
		} else {
			n, ok := publicid.Parse(strings.TrimPrefix(pid, "eq."))
			if !ok {
				c.JSON(http.StatusNotFound, models.ErrorResponse("Profile not found"))
				return
			}
			conditions = append(conditions, "u.public_id = $"+strconv.Itoa(len(args)+1))
			args = append(args, n)
		}
	}

	// Handle username filter
	if username := c.Query("username"); username != "" {
		hasIdentityFilter = true
		username = strings.TrimPrefix(username, "eq.")
		conditions = append(conditions, "u.username = $"+strconv.Itoa(len(args)+1))
		args = append(args, username)
	}

	// Handle domain filter
	if domain := c.Query("domain"); domain != "" {
		domain = strings.TrimPrefix(domain, "eq.")
		conditions = append(conditions, "u.domain = $"+strconv.Itoa(len(args)+1))
		args = append(args, domain)
	}

	// An unfiltered list is a full user-directory dump: id, public_id,
	// username, created_at, online state and counters for 100 users per
	// request, anonymous and without a cursor limit. Require an identity
	// selector (id/public_id/username) — `domain` alone matches every local
	// row and is not a selector.
	if !hasIdentityFilter {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("at least one identity filter is required (id, public_id or username)"))
		return
	}

	query += " WHERE " + conditions[0]
	for i := 1; i < len(conditions); i++ {
		query += " AND " + conditions[i]
	}

	// Handle ordering
	query += " ORDER BY created_at DESC"

	// Handle pagination
	limit := 50
	offset := 0

	if limitStr := c.Query("limit"); limitStr != "" {
		if l, err := strconv.Atoi(limitStr); err == nil && l > 0 && l <= 100 {
			limit = l
		}
	}

	if offsetStr := c.Query("offset"); offsetStr != "" {
		if o, err := strconv.Atoi(offsetStr); err == nil && o >= 0 {
			offset = o
		}
	}

	query += " LIMIT $" + strconv.Itoa(len(args)+1) + " OFFSET $" + strconv.Itoa(len(args)+2)
	args = append(args, limit, offset)

	rows, err := h.db.Query(query, args...)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer rows.Close()

	var profiles []models.User
	for rows.Next() {
		var profile models.User
		var bioJSON sql.NullString
		var bioAttachmentsJSON sql.NullString
		var backgroundURL sql.NullString
		var themeTokensJSON sql.NullString
		err := rows.Scan(
			&profile.ID, &profile.PublicID, &profile.Username, &profile.DisplayName, &profile.NicknameEmojiID, &profile.Email, &profile.Domain,
			&profile.AvatarURL, &profile.AvatarAnimated, &profile.Bio, &bioJSON, &bioAttachmentsJSON, &profile.Flair, &profile.Aura, &profile.PostCount,
			&profile.ThreadCount, &profile.WallPostCount, &profile.CommentCount, &profile.LikesReceivedCount, &profile.LikesGivenCount, &profile.ViewsReceivedCount,
			&profile.IsOnline, &profile.LastSeen, &profile.CreatedAt,
			&profile.IsRemote, &profile.IsAnonymous, &profile.IsService,
			&backgroundURL,
			&profile.BackgroundVariant,
			&profile.ThemeEnabled,
			&themeTokensJSON,
			&profile.Pronouns,
		)
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		if bioJSON.Valid && len(bioJSON.String) > 0 {
			profile.BioJSON = json.RawMessage([]byte(bioJSON.String))
		}
		if bioAttachmentsJSON.Valid && len(bioAttachmentsJSON.String) > 0 && bioAttachmentsJSON.String != "null" {
			profile.BioAttachments = json.RawMessage([]byte(bioAttachmentsJSON.String))
		} // L6: only sanitized storage keys ever reach the client — legacy or
		// forged rows are neutralized before they render as an <img> src.
		if backgroundURL.Valid && backgroundURL.String != "" {
			sanitized := profilepkg.SanitizeProfileBackgroundURL(backgroundURL.String)
			if sanitized != "" {
				profile.BackgroundURL = &sanitized
			}
		}
		// Owner-set display variant is validated against the allow-list too.
		profile.BackgroundVariant = profilepkg.SanitizeProfileBackgroundVariant(profile.BackgroundVariant)
		// Auto-theme: sanitize the token payload before it can be applied as
		// CSS variables on a viewer's screen (allow-listed --* keys + HSL).
		if themeTokensJSON.Valid && themeTokensJSON.String != "" && themeTokensJSON.String != "{}" {
			var raw map[string]interface{}
			if err := json.Unmarshal([]byte(themeTokensJSON.String), &raw); err == nil {
				sanitized := profilepkg.SanitizeProfileThemeTokens(raw)
				if len(sanitized) > 0 {
					if b, err := json.Marshal(sanitized); err == nil {
						profile.ThemeTokens = b
					}
				}
			}
		}
		profiles = append(profiles, profile)
	}
	h.applyLivePresence(profiles)

	// Private profile: strip sensitive fields for non-friends.
	//
	// The visibility of the whole page is resolved with one privacy_settings
	// read (+ at most one friendships read) instead of the two per-row queries
	// this loop used to issue — that per-row GetSettings/IsMutualFriend pair was
	// an N+1 costing up to 200 round trips for a 100-profile page and dominated
	// the endpoint's p95 on cache misses. Fail closed: if the visibility load
	// itself fails, nothing may be served unfiltered.
	var viewerID string
	if claims, exists := c.Get("claims"); exists {
		if uc, ok := claims.(*auth.Claims); ok {
			viewerID = uc.UserID
		}
	}
	targetIDs := make([]string, len(profiles))
	for i := range profiles {
		targetIDs[i] = profiles[i].ID
	}
	visibility, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, targetIDs)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	for i := range profiles {
		p := &profiles[i]
		// Email is private PII — only the profile owner may ever see it.
		if viewerID != p.ID {
			p.Email = nil
		}
		vis := visibility[p.ID]
		if vis.Blocked {
			// The owner blocked this viewer — identity only, no hint of why.
			hideBlockedProfile(p)
			continue
		}
		p.BlockedByMe = vis.BlockedByMe
		applyProfileVisibility(p, vis, viewerID)
	}

	profileCount := len(profiles)
	c.JSON(http.StatusOK, models.APIResponse{Success: true, Data: profiles, Count: &profileCount})
}

// GetProfile godoc
// @Summary      Get profile
// @Description  Get a user profile by ID
// @Tags         Profiles
// @Produce      json
// @Param        id path string true "User ID"
// @Success      200 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /profiles/{id} [get]
func (h *ProfilesHandler) GetProfile(c *gin.Context) {
	// Strict: a parameter that is neither a public number nor a UUID is a 404,
	// not a 500 from the uuid cast (bots and truncated links hit this path).
	param := publicid.ParseParamStrict(c.Param("id"))
	if !param.OK {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Profile not found"))
		return
	}

	query := `
		SELECT u.id, u.public_id, u.username, u.display_name, u.nickname_emoji_id, u.email, u.domain, u.avatar_url, u.avatar_animated, u.bio, u.bio_json, u.bio_attachments, u.flair, u.aura, u.post_count,
		       u.thread_count, u.wall_post_count, u.comment_count, u.likes_received_count, u.likes_given_count, u.views_received_count,
		       u.is_online, u.last_seen_at, u.created_at, u.is_remote, u.is_anonymous, u.is_service,
	       COALESCE(pc.background_url, '') AS background_url,
	       COALESCE(pc.background_variant, 'banner') AS background_variant,
	       COALESCE(pc.theme_enabled, false) AS theme_enabled,
	       COALESCE(pc.theme_tokens, '{}') AS theme_tokens,
	       u.pronouns
		FROM users u
		LEFT JOIN profile_customization pc ON pc.user_id = u.id
		WHERE u.` + param.Column + ` = $1
	`

	var profile models.User
	var bioJSON sql.NullString
	var bioAttachmentsJSON sql.NullString
	var backgroundURL sql.NullString
	var themeTokensJSON sql.NullString
	err := h.db.QueryRow(query, param.Value).Scan(
		&profile.ID, &profile.PublicID, &profile.Username, &profile.DisplayName, &profile.NicknameEmojiID, &profile.Email, &profile.Domain,
		&profile.AvatarURL, &profile.AvatarAnimated, &profile.Bio, &bioJSON, &bioAttachmentsJSON, &profile.Flair, &profile.Aura, &profile.PostCount,
		&profile.ThreadCount, &profile.WallPostCount, &profile.CommentCount, &profile.LikesReceivedCount, &profile.LikesGivenCount, &profile.ViewsReceivedCount,
		&profile.IsOnline, &profile.LastSeen, &profile.CreatedAt,
		&profile.IsRemote, &profile.IsAnonymous, &profile.IsService,
		&backgroundURL,
		&profile.BackgroundVariant,
		&profile.ThemeEnabled,
		&themeTokensJSON,
		&profile.Pronouns,
	)

	if err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, models.ErrorResponse("Profile not found"))
			return
		}
		httpx.ServerError(c, "handler error", err)
		return
	}

	if bioJSON.Valid && len(bioJSON.String) > 0 {
		profile.BioJSON = json.RawMessage([]byte(bioJSON.String))
	}
	if bioAttachmentsJSON.Valid && len(bioAttachmentsJSON.String) > 0 && bioAttachmentsJSON.String != "null" {
		profile.BioAttachments = json.RawMessage([]byte(bioAttachmentsJSON.String))
	}
	// L6: see GetProfiles — only sanitized storage keys reach the client.
	if backgroundURL.Valid && backgroundURL.String != "" {
		sanitized := profilepkg.SanitizeProfileBackgroundURL(backgroundURL.String)
		if sanitized != "" {
			profile.BackgroundURL = &sanitized
		}
	}
	// Owner-set display variant is validated against the allow-list too.
	profile.BackgroundVariant = profilepkg.SanitizeProfileBackgroundVariant(profile.BackgroundVariant)
	// Auto-theme: sanitize the token payload before it can be applied as CSS
	// variables on a viewer's screen (allow-listed --* keys + HSL).
	if themeTokensJSON.Valid && themeTokensJSON.String != "" && themeTokensJSON.String != "{}" {
		var raw map[string]interface{}
		if err := json.Unmarshal([]byte(themeTokensJSON.String), &raw); err == nil {
			sanitized := profilepkg.SanitizeProfileThemeTokens(raw)
			if len(sanitized) > 0 {
				if b, err := json.Marshal(sanitized); err == nil {
					profile.ThemeTokens = b
				}
			}
		}
	}

	h.applyLivePresence([]models.User{profile})

	// Private profile: strip sensitive fields for non-friends. Resolved through
	// the same batched helper GetProfiles uses (a single target here), so the
	// owner/private/public rules can never drift between the two endpoints.
	// Fail closed: if the visibility load fails, nothing may be served
	// unfiltered.
	var viewerID string
	if claims, exists := c.Get("claims"); exists {
		if uc, ok := claims.(*auth.Claims); ok {
			viewerID = uc.UserID
		}
	}
	// Email is private PII — only the profile owner may ever see it. Compared
	// against the row's canonical UUID (not the raw route parameter) so that
	// resolving the same profile by UUID or by public number behaves identically.
	if viewerID != profile.ID {
		profile.Email = nil
	}
	visibility, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, []string{profile.ID})
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	vis := visibility[profile.ID]
	profile.BlockedByMe = vis.BlockedByMe
	if vis.Blocked {
		// The owner blocked this viewer — see hideBlockedProfile for the exact
		// shape (identity only, «был(а) давно», no hint of the reason).
		hideBlockedProfile(&profile)
	} else {
		applyProfileVisibility(&profile, vis, viewerID)
		// "profile_visibility: nobody" (and the anonymous preset) means the
		// profile page does not exist for other people. Content is still served
		// by its own surfaces (as "anon" in anonymous mode).
		if viewerID != profile.ID && !vis.StaffView && vis.Config.ProfileVisibility == privacy.AudienceNobody {
			c.JSON(http.StatusNotFound, models.ErrorResponse("Profile not found"))
			return
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(profile))
}

// UpdateProfile godoc
// @Summary      Update profile
// @Description  Update user profile (own profile only)
// @Tags         Profiles
// @Accept       json
// @Produce      json
// @Param        id path string true "User ID"
// @Success      200 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /profiles/{id} [put]
// @Security     BearerAuth
func (h *ProfilesHandler) UpdateProfile(c *gin.Context) {
	id := c.Param("id")

	// Get user ID from context
	claims, exists := c.Get("claims")
	if !exists {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Not authenticated"))
		return
	}

	userClaims := claims.(*auth.Claims)

	// Check if user is updating their own profile
	if userClaims.UserID != id {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Can only update your own profile"))
		return
	}

	var updates struct {
		AvatarURL       *string          `json:"avatar_url"`
		AvatarAnimated  *bool            `json:"avatar_animated"`
		Bio             *string          `json:"bio"`
		BioJSON         *json.RawMessage `json:"bio_json"`
		BioAttachments  *json.RawMessage `json:"bio_attachments"`
		Flair           *string          `json:"flair"`
		DisplayName     *string          `json:"display_name"`
		NicknameEmojiID *string          `json:"nickname_emoji_id"`
		Username        *string          `json:"username"`
		IsAnonymous     *bool            `json:"is_anonymous"`
		Pronouns        *string          `json:"pronouns"`
	}

	if err := c.ShouldBindJSON(&updates); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}

	// Build dynamic update query
	query := "UPDATE users SET updated_at = NOW()"
	var args []interface{}
	argIndex := 1

	if updates.AvatarURL != nil {
		// An avatar is loaded on every profile/feed/like/member surface. An
		// absolute third-party URL here would turn every viewer into a tracking
		// beacon for that server; only our own storage keys are accepted.
		if !mediaurl.IsAllowed(*updates.AvatarURL) {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(mediaurl.ErrExternalMedia.Error()))
			return
		}
		query += ", avatar_url = $" + strconv.Itoa(argIndex)
		args = append(args, *updates.AvatarURL)
		argIndex++
	}

	if updates.AvatarAnimated != nil {
		query += ", avatar_animated = $" + strconv.Itoa(argIndex)
		args = append(args, *updates.AvatarAnimated)
		argIndex++
	}

	if updates.Bio != nil {
		query += ", bio = $" + strconv.Itoa(argIndex)
		args = append(args, *updates.Bio)
		argIndex++
	}

	if updates.BioJSON != nil {
		raw := []byte(*updates.BioJSON)
		if len(raw) == 0 || string(raw) == "null" {
			query += ", bio_json = NULL"
		} else {
			query += ", bio_json = $" + strconv.Itoa(argIndex)
			args = append(args, raw)
			argIndex++
		}
	}

	if updates.BioAttachments != nil {
		raw := []byte(*updates.BioAttachments)
		trimmed := strings.TrimSpace(string(raw))
		if len(raw) == 0 || trimmed == "null" || trimmed == "[]" {
			query += ", bio_attachments = NULL"
		} else {
			var list []interface{}
			if err := json.Unmarshal(raw, &list); err != nil {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid bio attachments"))
				return
			}
			if len(list) > 20 {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("Too many bio attachments"))
				return
			}
			if err := mediaurl.ValidateAttachments(list); err != nil {
				c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
				return
			}
			query += ", bio_attachments = $" + strconv.Itoa(argIndex) + "::jsonb"
			args = append(args, raw)
			argIndex++
		}
	}

	if updates.Flair != nil {
		normalized, err := profilepkg.NormalizeFlair(*updates.Flair)
		if err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponseWithCode(
				models.ErrFlairTooLong,
				err.Error(),
				map[string]interface{}{"max": profilepkg.MaxFlairLength},
			))
			return
		}
		if normalized == "" {
			// Empty/whitespace clears the flair; no placeholder added, so
			// argIndex does NOT advance.
			query += ", flair = NULL"
		} else {
			query += ", flair = $" + strconv.Itoa(argIndex)
			args = append(args, normalized)
			argIndex++
		}
	}

	if updates.DisplayName != nil {
		query += ", display_name = $" + strconv.Itoa(argIndex)
		args = append(args, *updates.DisplayName)
		argIndex++
	}

	if updates.NicknameEmojiID != nil {
		emojiID := *updates.NicknameEmojiID
		if emojiID != "" {
			// An empty string clears the emoji; otherwise it must reference a
			// real custom emoji the user may use: the emoji's pack must be
			// public, authored by the user, or subscribed to (mirrors the
			// picker, which only offers subscribed/owned packs).
			if _, err := uuid.Parse(emojiID); err != nil {
				c.JSON(http.StatusBadRequest, models.ErrorResponseWithCode(models.ErrEmojiFormat, "Invalid emoji format", nil))
				return
			}
			var allowed bool
			if err := h.db.QueryRow(`
				SELECT EXISTS(
					SELECT 1
					FROM custom_emojis ce
					JOIN emoji_packs ep ON ep.id = ce.pack_id
					LEFT JOIN user_emoji_subscriptions ues
						ON ues.pack_id = ep.id AND ues.user_id = $2
					WHERE ce.id = $1
					  AND (ep.is_public OR ep.author_id = $2 OR ues.id IS NOT NULL)
				)
			`, emojiID, id).Scan(&allowed); err != nil {
				c.JSON(http.StatusInternalServerError, models.ErrorResponse("Database error"))
				return
			}
			if !allowed {
				c.JSON(http.StatusBadRequest, models.ErrorResponseWithCode(models.ErrEmojiUnavailable, "This emoji is unavailable", nil))
				return
			}
			query += ", nickname_emoji_id = $" + strconv.Itoa(argIndex)
			args = append(args, emojiID)
			argIndex++
		} else {
			// An empty string clears the emoji. No placeholder is added, so the
			// arg index must NOT advance here — otherwise the WHERE clause would
			// reference a hole in the positional parameters ($2 with 1 arg).
			query += ", nickname_emoji_id = NULL"
		}
	}

	if updates.Username != nil {
		newUsername := *updates.Username
		if len(newUsername) < 3 || len(newUsername) > 20 {
			c.JSON(http.StatusBadRequest, models.ErrorResponseWithCode(models.ErrUsernameLength, "Username must be 3-20 characters", nil))
			return
		}
		if !validUsername.MatchString(newUsername) {
			c.JSON(http.StatusBadRequest, models.ErrorResponseWithCode(models.ErrUsernameChars, "Username may contain only Latin letters and digits (a-z, A-Z, 0-9)", nil))
			return
		}
		// Check uniqueness
		var exists bool
		err := h.db.QueryRow("SELECT EXISTS(SELECT 1 FROM users WHERE username = $1 AND id != $2)", newUsername, id).Scan(&exists)
		if err != nil {
			c.JSON(http.StatusInternalServerError, models.ErrorResponse("Database error"))
			return
		}
		if exists {
			c.JSON(http.StatusConflict, models.ErrorResponseWithCode(models.ErrUsernameTaken, "This username is already taken", nil))
			return
		}
		query += ", username = $" + strconv.Itoa(argIndex)
		args = append(args, newUsername)
		argIndex++
	}

	if updates.IsAnonymous != nil {
		query += ", is_anonymous = $" + strconv.Itoa(argIndex)
		args = append(args, *updates.IsAnonymous)
		argIndex++
	}

	if updates.Pronouns != nil {
		normalized, err := profilepkg.NormalizePronouns(*updates.Pronouns)
		if err != nil {
			code := models.ErrPronounsFormat
			if errors.Is(err, profilepkg.ErrPronounsTooLong) {
				code = models.ErrPronounsTooLong
			}
			c.JSON(http.StatusBadRequest, models.ErrorResponseWithCode(
				code,
				err.Error(),
				map[string]interface{}{"max": profilepkg.MaxPronounsLength},
			))
			return
		}
		if normalized == "" {
			query += ", pronouns = NULL"
		} else {
			query += ", pronouns = $" + strconv.Itoa(argIndex)
			args = append(args, normalized)
			argIndex++
		}
	}

	query += " WHERE id = $" + strconv.Itoa(argIndex)
	args = append(args, id)

	_, err := h.db.Exec(query, args...)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	// Username / display_name / avatar changed — refresh the search document.
	h.searchIndexer.SyncUser(id)

	// Invalidate cache for this profile (and its profile wall, whose posts
	// embed the author's nickname emoji in the cached JSON).
	if h.redis != nil {
		cache.InvalidateCacheForProfile(h.redis, id)
		cache.InvalidateCacheForProfileWall(h.redis, id)
		// The /profiles/search?q=… and /profiles/mentions?usernames=… caches
		// are keyed by the queried handle, not by id — a username, display
		// name or avatar edit must drop them too so mention chips and the
		// autocomplete reflect the change immediately for the next refetch.
		cache.InvalidateByPattern(h.redis, "data:/api/v1/profiles*")
		cache.InvalidateByPattern(h.redis, "data:/api/v1/search*")
		// Threads and posts embed the author's profile fields (display_name,
		// nickname_emoji_id, avatar_url) via a users JOIN — without this the
		// first message of an authored thread would keep the old emoji until
		// the data-cache TTL expires.
		h.invalidateAuthorContentCache(c, id)
	}

	// Achievements: avatar / bio set → unlock events.
	if updates.AvatarURL != nil && *updates.AvatarURL != "" {
		achievements.EmitAchievement(h.achEngine, id, achievements.EventAvatarUpdated)
	}
	if updates.Bio != nil && *updates.Bio != "" {
		achievements.EmitAchievement(h.achEngine, id, achievements.EventBioUpdated)
	}

	// Tell every connected client to drop its cached copy of this profile.
	// Without the fan-out a name or avatar change only reached the editor's own
	// browser (the "profile-cache:invalidate" event is local to that tab).
	if h.hub != nil {
		if err := h.hub.PublishProfileUpdated(id); err != nil {
			logsafe.Printf("[profiles] failed to publish profile_updated for %s: %v", id, err)
		}
	}

	// Return updated profile
	h.GetProfile(c)
}

// anonymizeUser is the "anonymous author" shell: the account exists (content
// still has an author id for joins) but every public identity field is gone.
func anonymizeUser(p *models.User) {
	if p == nil {
		return
	}
	p.Username = "anon"
	p.DisplayName = nil
	p.NicknameEmojiID = nil
	p.Email = nil
	p.AvatarURL = nil
	p.BackgroundURL = nil
	p.BackgroundVariant = "banner"
	p.ThemeEnabled = false
	p.ThemeTokens = nil
	p.Bio = nil
	p.BioJSON = nil
	p.BioAttachments = nil
	p.Flair = nil
	p.Pronouns = nil
	p.PublicID = nil
	p.CreatedAt = time.Time{}
	p.Aura = nil
	p.Drops = nil
	p.PostCount = nil
	p.ThreadCount = nil
	p.WallPostCount = nil
	p.CommentCount = nil
	p.LikesReceivedCount = nil
	p.LikesGivenCount = nil
	p.ViewsReceivedCount = nil
	p.IsOnline = false
	p.LastSeen = nil
	p.PresenceHidden = true
	p.IsAnonymous = true
}

// applyProfileVisibility applies the v2 config to one profile row. It keeps the
// legacy private-profile behavior for rows written before v2, then applies the
// per-field audiences. The caller has already handled blocks.
func applyProfileVisibility(p *models.User, vis privacy.ProfileVisibility, viewerID string) {
	if p == nil {
		return
	}
	if vis.AnonymousFor(viewerID, p.ID) {
		anonymizeUser(p)
		return
	}
	cfg := vis.Config

	// Every appearance/content field follows its own v2 audience. A private
	// profile page no longer overrides fields explicitly opened to everyone.
	if !vis.AllowsFor(cfg.BannerVisibility, viewerID, p.ID) {
		p.BackgroundURL = nil
		p.BackgroundVariant = "banner"
	}
	if !vis.AllowsFor(cfg.ThemeVisibility, viewerID, p.ID) {
		p.ThemeEnabled = false
		p.ThemeTokens = nil
	}
	if !vis.AllowsFor(cfg.BioVisibility, viewerID, p.ID) {
		p.Bio = nil
		p.BioJSON = nil
		p.BioAttachments = nil
	}
	if !vis.AllowsFor(cfg.FlairVisibility, viewerID, p.ID) {
		p.Flair = nil
		p.Pronouns = nil
	}
	if !vis.AllowsFor(cfg.CountersVisibility, viewerID, p.ID) {
		p.Aura = nil
		p.Drops = nil
		p.PostCount = nil
		p.ThreadCount = nil
		p.WallPostCount = nil
		p.CommentCount = nil
		p.LikesReceivedCount = nil
		p.LikesGivenCount = nil
		p.ViewsReceivedCount = nil
	}
	if !vis.AllowsFor(cfg.JoinDateVisibility, viewerID, p.ID) {
		p.CreatedAt = time.Time{}
	}
	if !vis.AllowsFor(cfg.PublicIDVisibility, viewerID, p.ID) {
		p.PublicID = nil
	}
	onlineAllowed := vis.AllowsFor(cfg.OnlineVisibility, viewerID, p.ID)
	if !onlineAllowed {
		p.IsOnline = false
		p.PresenceHidden = true
	}
	// Hiding the online status also withholds last_seen from that viewer, so
	// the offline timestamp cannot be pulled out as a side channel.
	if !onlineAllowed || !vis.AllowsFor(cfg.LastSeenVisibility, viewerID, p.ID) {
		p.LastSeen = nil
	}

	// Avatar: the real one, the owner's public stand-in, or nothing. Resolved
	// last so the identity gates above already decided whether the person is
	// hidden at all — then there is no stand-in either.
	p.AvatarURL = vis.AvatarFor(viewerID, p.ID, p.AvatarURL)
}
