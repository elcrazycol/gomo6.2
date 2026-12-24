package handlers

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/mediaurl"
	"github.com/gomo6/backend/internal/privacy"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/channelaccess"
	"github.com/gomo6/backend/internal/crud"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/moderation"
	"github.com/gomo6/backend/internal/publicid"
	"github.com/gomo6/backend/internal/search"
	tagging "github.com/gomo6/backend/internal/tags"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

type ThreadsHandler struct {
	db            *sql.DB
	redis         *redis.Client
	authService   *auth.AuthService
	searchIndexer *search.Indexer
}

func NewThreadsHandler(db *sql.DB) *ThreadsHandler {
	return &ThreadsHandler{db: db}
}

// SetSearchIndexer injects the best-effort search indexer (nil disables sync).
func (h *ThreadsHandler) SetSearchIndexer(idx *search.Indexer) { h.searchIndexer = idx }

// SetRedis sets the Redis client for cache invalidation
func (h *ThreadsHandler) SetRedis(redis *redis.Client) {
	h.redis = redis
}

// SetAuthService sets the auth service for optional token parsing
func (h *ThreadsHandler) SetAuthService(authService *auth.AuthService) {
	h.authService = authService
}

// getUserIDFromRequest extracts user ID from the Authorization header if present.
// Returns empty string if no valid token is found (anonymous access).
func (h *ThreadsHandler) getUserIDFromRequest(c *gin.Context) string {
	// First try claims set by auth middleware
	if claims, ok := httpx.BearerClaims(c); ok {
		return claims.UserID
	}
	// Try to parse Authorization header directly (for public endpoints)
	if h.authService == nil {
		return ""
	}
	authHeader := c.GetHeader("Authorization")
	if authHeader == "" {
		return ""
	}
	tokenParts := strings.Split(authHeader, " ")
	if len(tokenParts) != 2 || tokenParts[0] != "Bearer" {
		return ""
	}
	claims, err := h.authService.ValidateToken(tokenParts[1])
	if err != nil {
		return ""
	}
	return claims.UserID
}

// canAccessChannel checks if a user can access a channel.
// checkWrite: if true checks write permission, if false checks read permission.
//
// Delegates to the canonical v2 predicates in internal/channelaccess (union
// multi-roles, @everyone, allow/deny overwrites, bans, timeouts,
// administrator) so the thread surface cannot drift from the chat surface.
// Guests keep the legacy rule: public channels readable, private denied
// (guests hold no roles, so overwrites can never apply to them).
func (h *ThreadsHandler) canAccessChannel(userID string, channelID string, checkWrite bool) (bool, error) {
	if userID == "" {
		var isPrivate bool
		err := h.db.QueryRow("SELECT is_private FROM channels WHERE id = $1", channelID).Scan(&isPrivate)
		if err != nil {
			return false, err
		}
		return !isPrivate, nil
	}
	if checkWrite {
		return channelaccess.CanWriteChannel(h.db, userID, channelID)
	}
	return channelaccess.CanReadChannel(h.db, userID, channelID)
}

// canAccessBoard checks if a user can access a private board.
func (h *ThreadsHandler) canAccessBoard(userID string, boardID string) (bool, error) {
	var visibility string
	var ownerID string
	err := h.db.QueryRow("SELECT visibility, owner_id FROM boards WHERE id = $1", boardID).Scan(&visibility, &ownerID)
	if err != nil {
		return false, err
	}
	if visibility != "private" {
		return true, nil
	}
	if userID == "" {
		return false, nil
	}
	if ownerID == userID {
		return true, nil
	}
	var isMember bool
	err = h.db.QueryRow(
		"SELECT EXISTS(SELECT 1 FROM gomosub_memberships WHERE board_id = $1 AND user_id = $2)",
		boardID, userID,
	).Scan(&isMember)
	if err != nil {
		return false, err
	}
	return isMember, nil
}

// Migration 036 added tags JSONB column to threads table.
//
// GetThreads godoc
// @Summary      List threads
// @Description  Get threads with optional filters
// @Tags         Threads
// @Produce      json
// @Param        board_id    query string false "Filter by board ID"
// @Param        channel_id  query string false "Filter by channel ID"
// @Param        user_id     query string false "Filter by user ID"
// @Param        limit       query int    false "Max results (1-100)" default(50)
// @Param        offset      query int    false "Offset for pagination"
// @Success      200 {object} models.APIResponse
// @Router       /threads [get]
func (h *ThreadsHandler) GetThreads(c *gin.Context) {
	baseQuery := `
		SELECT t.id, t.public_id, t.board_id, t.channel_id, t.user_id, t.title, t.content, t.content_json, t.image_url, t.image_urls,
		       t.attachments, t.tags, t.post_count, t.server_domain, t.created_at, t.updated_at, t.is_remote,
		       u.username, u.public_id AS user_public_id, u.avatar_url, u.is_anonymous, u.display_name, u.nickname_emoji_id,
		       b.slug as board_slug, b.name as board_name, COALESCE(b.is_gomosub, false) as board_is_gomosub, COALESCE(b.is_rules_board, false) as board_is_rules_board,
		       t.views_count
		FROM threads t
		LEFT JOIN users u ON t.user_id = u.id
		LEFT JOIN boards b ON t.board_id = b.id
	`

	var args []interface{}
	var conditions []string

	// Handle board_id filter (eq.uuid or in.(uuid,...))
	if boardID := c.Query("board_id"); boardID != "" {
		if strings.HasPrefix(boardID, "eq.") {
			bid := strings.TrimPrefix(boardID, "eq.")
			conditions = append(conditions, "t.board_id = $"+strconv.Itoa(len(args)+1))
			args = append(args, bid)
		} else if strings.HasPrefix(boardID, "in.(") && strings.HasSuffix(boardID, ")") {
			raw := strings.TrimSuffix(strings.TrimPrefix(boardID, "in.("), ")")
			ids := strings.Split(raw, ",")
			placeholders := make([]string, 0, len(ids))
			for _, candidate := range ids {
				candidate = strings.TrimSpace(candidate)
				if candidate == "" {
					continue
				}
				placeholders = append(placeholders, "$"+strconv.Itoa(len(args)+1))
				args = append(args, candidate)
			}
			if len(placeholders) > 0 {
				conditions = append(conditions, "t.board_id IN ("+strings.Join(placeholders, ",")+")")
			}
		} else {
			conditions = append(conditions, "t.board_id = $"+strconv.Itoa(len(args)+1))
			args = append(args, boardID)
		}
	}

	// Topic tag filter: ?tag=<slug> lists threads carrying a trusted tag.
	if tagSlug := c.Query("tag"); tagSlug != "" {
		conditions = append(conditions, `EXISTS (
			SELECT 1 FROM thread_tags tt
			JOIN tags tg ON tg.id = tt.tag_id
			WHERE tt.thread_id = t.id AND tg.slug = $`+strconv.Itoa(len(args)+1)+` AND tg.status = 'trusted'
		)`)
		args = append(args, tagging.Normalize(tagSlug))
	}

	// Handle id filter
	if id := c.Query("id"); id != "" {
		id = strings.TrimPrefix(id, "eq.")
		if strings.HasPrefix(id, "in.(") && strings.HasSuffix(id, ")") {
			raw := strings.TrimSuffix(strings.TrimPrefix(id, "in.("), ")")
			ids := strings.Split(raw, ",")
			placeholders := make([]string, 0, len(ids))
			for _, candidate := range ids {
				placeholders = append(placeholders, "$"+strconv.Itoa(len(args)+1))
				args = append(args, strings.TrimSpace(candidate))
			}
			if len(placeholders) > 0 {
				conditions = append(conditions, "t.id IN ("+strings.Join(placeholders, ",")+")")
			}
		} else {
			conditions = append(conditions, "t.id = $"+strconv.Itoa(len(args)+1))
			args = append(args, id)
		}
	}

	// Handle public_id filter (eq.315 or in.(315,316)) — the human-readable
	// thread number. Unparseable values are a 400, matching the single-thread
	// endpoint's contract for a malformed id.
	if pid := c.Query("public_id"); pid != "" {
		if strings.HasPrefix(pid, "in.(") && strings.HasSuffix(pid, ")") {
			raw := strings.TrimSuffix(strings.TrimPrefix(pid, "in.("), ")")
			ids := strings.Split(raw, ",")
			placeholders := make([]string, 0, len(ids))
			for _, candidate := range ids {
				n, ok := publicid.Parse(strings.TrimSpace(candidate))
				if !ok {
					c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid public_id format"))
					return
				}
				placeholders = append(placeholders, "$"+strconv.Itoa(len(args)+1))
				args = append(args, n)
			}
			if len(placeholders) > 0 {
				conditions = append(conditions, "t.public_id IN ("+strings.Join(placeholders, ",")+")")
			}
		} else {
			n, ok := publicid.Parse(strings.TrimPrefix(pid, "eq."))
			if !ok {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid public_id format"))
				return
			}
			conditions = append(conditions, "t.public_id = $"+strconv.Itoa(len(args)+1))
			args = append(args, n)
		}
	}

	// Handle user_id filter (eq.uuid)
	var threadOwnerID string
	if userID := c.Query("user_id"); userID != "" {
		uid := strings.TrimPrefix(userID, "eq.")
		threadOwnerID = uid
		conditions = append(conditions, "t.user_id = $"+strconv.Itoa(len(args)+1))
		args = append(args, uid)
	}

	// Private profile: hide threads from non-friends (unless the owner turned
	// private_hide_threads off, which the shared helper honours).
	if threadOwnerID != "" {
		viewerID := h.getUserIDFromRequest(c)
		hidden, err := privacy.ContentHiddenIDs(h.db, viewerID, []string{threadOwnerID})
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		if hidden[threadOwnerID] {
			emptyCount := 0
			c.JSON(http.StatusOK, models.APIResponse{Success: true, Data: []models.ThreadWithBoards{}, Count: &emptyCount})
			return
		}
	}

	// Handle channel_id filter (eq.uuid, is.null)
	var channelIDParam string
	if channelID := c.Query("channel_id"); channelID != "" {
		if channelID == "is.null" {
			conditions = append(conditions, "t.channel_id IS NULL")
		} else {
			cid := strings.TrimPrefix(channelID, "eq.")
			conditions = append(conditions, "t.channel_id = $"+strconv.Itoa(len(args)+1))
			args = append(args, cid)
			channelIDParam = cid
		}
	}

	// Verify channel access for private channels
	if channelIDParam != "" {
		userID := h.getUserIDFromRequest(c)
		canAccess, err := h.canAccessChannel(userID, channelIDParam, false)
		if err != nil && err != sql.ErrNoRows {
			httpx.ServerError(c, "handler error", err)
			return
		}
		if !canAccess {
			emptyCount := 0
			c.JSON(http.StatusOK, models.APIResponse{Success: true, Data: []models.ThreadWithBoards{}, Count: &emptyCount})
			return
		}
	}

	// Filter out threads from private boards the user cannot access. Global
	// topics (board_id IS NULL) are never board-gated.
	userID := h.getUserIDFromRequest(c)
	if userID != "" {
		p1 := strconv.Itoa(len(args) + 1)
		p2 := strconv.Itoa(len(args) + 2)
		conditions = append(conditions, "(t.board_id IS NULL OR b.visibility != 'private' OR b.owner_id = $"+p1+" OR EXISTS(SELECT 1 FROM gomosub_memberships gm WHERE gm.board_id = t.board_id AND gm.user_id = $"+p2+"))")
		args = append(args, userID, userID)
	} else {
		conditions = append(conditions, "(t.board_id IS NULL OR b.visibility != 'private')")
	}

	// Channel-level visibility (Discord lockdown model, set-based mirror of
	// channelaccess.CanReadChannel): guests see threads of public channels
	// only; members additionally need the server view grant or an explicit
	// overwrite grant on public channels, while private channels stay
	// members-visible (overwrites only add outsiders). Owners and admins
	// bypass.
	if userID == "" {
		conditions = append(conditions, `(t.channel_id IS NULL OR EXISTS(
			SELECT 1 FROM channels ch WHERE ch.id = t.channel_id
			AND COALESCE(ch.is_private, false) = false))`)
	} else {
		u := "$" + strconv.Itoa(len(args)+1)
		args = append(args, userID)
		memberOf := `EXISTS(SELECT 1 FROM gomosub_memberships gm WHERE gm.board_id = t.board_id AND gm.user_id = ` + u + `)`
		roleGrants := `((COALESCE(gr.is_everyone, false) = TRUE AND ` + memberOf + `)` +
			` OR EXISTS(SELECT 1 FROM gomosub_member_roles mr WHERE mr.role_id = gr.id AND mr.user_id = ` + u + ` AND mr.board_id = t.board_id)` +
			` OR EXISTS(SELECT 1 FROM gomosub_memberships gm WHERE gm.role_id = gr.id AND gm.user_id = ` + u + ` AND gm.board_id = t.board_id))`
		serverView := `EXISTS(SELECT 1 FROM gomosub_roles gr WHERE gr.board_id = t.board_id AND gr.permissions @> '{"view_channel": true}'::jsonb AND ` + roleGrants + `)`
		isAdmin := `EXISTS(SELECT 1 FROM gomosub_roles gr WHERE gr.board_id = t.board_id AND gr.permissions @> '{"administrator": true}'::jsonb AND ` + roleGrants + `)`
		allowView := `(cp.allow @> '{"view_channel": true}'::jsonb OR (cp.allow = '{}'::jsonb AND cp.deny = '{}'::jsonb AND cp.can_read = true))`
		denyView := `(cp.deny @> '{"view_channel": true}'::jsonb)`
		owRole := `EXISTS(SELECT 1 FROM channel_permissions cp JOIN gomosub_roles gr ON gr.id = cp.role_id` +
			` WHERE cp.channel_id = t.channel_id AND gr.board_id = t.board_id AND COALESCE(gr.is_everyone, false) = FALSE AND ` + roleGrants + ` AND `
		owEveryone := `EXISTS(SELECT 1 FROM channel_permissions cp JOIN gomosub_roles gr ON gr.id = cp.role_id` +
			` WHERE cp.channel_id = t.channel_id AND gr.board_id = t.board_id AND COALESCE(gr.is_everyone, false) = TRUE AND ` + roleGrants + ` AND `
		owRoleAllow := owRole + allowView + `)`
		owEveryoneAllow := owEveryone + allowView + `)`
		owRoleDeny := owRole + denyView + `)`
		owEveryoneDeny := owEveryone + denyView + `)`
		// Upheld deny in Discord tier order: a role deny always wins; an
		// @everyone deny holds only when no role allow overrides it.
		upheldDeny := `(` + owRoleDeny + ` OR (` + owEveryoneDeny + ` AND NOT ` + owRoleAllow + `))`
		grantView := `(` + serverView + ` OR ` + owRoleAllow + ` OR ` + owEveryoneAllow + `)`
		publicCh := `EXISTS(SELECT 1 FROM channels ch WHERE ch.id = t.channel_id AND COALESCE(ch.is_private, false) = false)`
		privateCh := `EXISTS(SELECT 1 FROM channels ch WHERE ch.id = t.channel_id AND COALESCE(ch.is_private, false) = true)`
		conditions = append(conditions, `(t.channel_id IS NULL`+
			` OR b.owner_id = `+u+
			` OR `+isAdmin+
			` OR (`+publicCh+` AND (NOT `+memberOf+` OR (`+grantView+` AND NOT `+upheldDeny+`)))`+
			` OR (`+privateCh+` AND ((`+memberOf+` OR `+grantView+`) AND NOT `+upheldDeny+`)))`)
	}

	// Determine ORDER BY (before cursor, since cursor direction depends on order)
	var orderClause string
	orderDir := "DESC" // default
	if orders := c.QueryArray("order"); len(orders) > 0 {
		joined := ""
		for i, o := range orders {
			if i > 0 {
				joined += ","
			}
			joined += o
			if i == 0 {
				if strings.Contains(strings.ToLower(o), ".asc") {
					orderDir = "ASC"
				} else if strings.Contains(strings.ToLower(o), ".desc") {
					orderDir = "DESC"
				}
			}
		}
		if s, ok := crud.ParseOrderClause(joined, "t"); ok {
			orderClause = " ORDER BY " + s
		}
	} else {
		orderClause = " ORDER BY t.updated_at DESC"
	}

	// Handle cursor-based pagination
	cursor := c.Query("cursor")
	if cursor != "" {
		if orderDir == "ASC" {
			conditions = append(conditions, "t.updated_at > $"+strconv.Itoa(len(args)+1))
		} else {
			conditions = append(conditions, "t.updated_at < $"+strconv.Itoa(len(args)+1))
		}
		args = append(args, cursor)
	}

	// Assemble query: base + WHERE + ORDER BY
	query := baseQuery
	if len(conditions) > 0 {
		query += " WHERE " + conditions[0]
		for i := 1; i < len(conditions); i++ {
			query += " AND " + conditions[i]
		}
	}
	query += orderClause

	// Handle pagination
	limit := 50
	offset := 0

	if limitStr := c.Query("limit"); limitStr != "" {
		if l, err := strconv.Atoi(limitStr); err == nil && l > 0 && l <= 100 {
			limit = l
		}
	}

	if cursor == "" {
		if offsetStr := c.Query("offset"); offsetStr != "" {
			if o, err := strconv.Atoi(offsetStr); err == nil && o >= 0 {
				offset = o
			}
		}
		query += " LIMIT $" + strconv.Itoa(len(args)+1) + " OFFSET $" + strconv.Itoa(len(args)+2)
		args = append(args, limit, offset)
	} else {
		query += " LIMIT $" + strconv.Itoa(len(args)+1)
		args = append(args, limit)
	}

	rows, err := h.db.Query(query, args...)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer rows.Close()

	var threads []models.ThreadWithBoards
	for rows.Next() {
		var thread models.ThreadWithBoards
		var avatarURL sql.NullString
		var displayName, nicknameEmojiID sql.NullString
		var boardID, boardSlug, boardName sql.NullString
		var boardIsGomosub, boardIsRulesBoard bool
		var contentJSON, tagsJSON []byte

		var channelID sql.NullString

		err := rows.Scan(
			&thread.ID, &thread.PublicID, &boardID, &channelID, &thread.UserID, &thread.Title, &thread.Content, &contentJSON,
			&thread.ImageURL, &thread.ImageURLs, &thread.Attachments, &tagsJSON, &thread.PostCount, &thread.ServerDomain,
			&thread.CreatedAt, &thread.UpdatedAt, &thread.IsRemote, &thread.Username, &thread.UserPublicID, &avatarURL, &thread.IsAnonymous,
			&displayName, &nicknameEmojiID,
			&boardSlug, &boardName, &boardIsGomosub, &boardIsRulesBoard,
			&thread.ViewsCount,
		)
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		if channelID.Valid {
			thread.ChannelID = &channelID.String
		}
		if avatarURL.Valid {
			thread.AvatarURL = &avatarURL.String
		}
		if displayName.Valid {
			thread.DisplayName = &displayName.String
		}
		if nicknameEmojiID.Valid {
			thread.NicknameEmojiID = &nicknameEmojiID.String
		}
		if len(contentJSON) > 0 {
			var decoded interface{}
			if err := json.Unmarshal(contentJSON, &decoded); err == nil {
				thread.ContentJSON = json.RawMessage(contentJSON)
			} else {
				thread.ContentJSON = nil
			}
		}
		if len(tagsJSON) > 0 {
			thread.Tags = json.RawMessage(tagsJSON)
		}
		thread.Boards = models.BoardInfo{
			Slug:         boardSlug.String,
			Name:         boardName.String,
			IsGomosub:    boardIsGomosub,
			IsRulesBoard: boardIsRulesBoard,
		}
		threads = append(threads, thread)
	}

	// Drop threads authored by users whose forum content is private
	// (private_profile + private_hide_threads). The /threads?user_id gate was
	// not enough: the same rows were still listed through board feeds, global
	// sections and public_id lookups.
	viewerID := h.getUserIDFromRequest(c)
	threadAuthorIDs := make([]string, 0, len(threads))
	seenThreadAuthors := make(map[string]struct{}, len(threads))
	for i := range threads {
		if threads[i].UserID == nil || *threads[i].UserID == "" {
			continue
		}
		if _, ok := seenThreadAuthors[*threads[i].UserID]; ok {
			continue
		}
		seenThreadAuthors[*threads[i].UserID] = struct{}{}
		threadAuthorIDs = append(threadAuthorIDs, *threads[i].UserID)
	}
	if len(threadAuthorIDs) > 0 {
		visMap, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, threadAuthorIDs)
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		if threadOwnerID == "" {
			hidden := privacy.HiddenContentFrom(visMap, viewerID, func(c privacy.Config) privacy.Audience {
				return c.ThreadsVisibility
			})
			if len(hidden) > 0 {
				kept := threads[:0]
				for i := range threads {
					if threads[i].UserID != nil && hidden[*threads[i].UserID] {
						continue
					}
					kept = append(kept, threads[i])
				}
				threads = kept
			}
		}
		anon := privacy.AnonymousFrom(visMap, viewerID)
		for i := range threads {
			if threads[i].UserID == nil {
				continue
			}
			id := *threads[i].UserID
			if anon[id] {
				anonymizeThreadAuthor(&threads[i])
				continue
			}
			if vis, ok := visMap[id]; ok {
				threads[i].AvatarURL = vis.AvatarFor(viewerID, id, threads[i].AvatarURL)
			}
		}
	}

	threadCount := len(threads)

	resp := models.APIResponse{Success: true, Data: threads, Count: &threadCount}
	if len(threads) > 0 && len(threads) >= limit {
		lastUpdated := threads[len(threads)-1].UpdatedAt.Format(time.RFC3339Nano)
		resp.NextCursor = &lastUpdated
	}

	c.JSON(http.StatusOK, resp)
}

// GetThread godoc
// @Summary      Get thread
// @Description  Get a thread by its ID
// @Tags         Threads
// @Produce      json
// @Param        id path string true "Thread ID"
// @Success      200 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /threads/{id} [get]
func (h *ThreadsHandler) GetThread(c *gin.Context) {
	param := publicid.ParseParamStrict(c.Param("id"))
	if !param.OK {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid thread ID format"))
		return
	}

	query := `
		SELECT t.id, t.public_id, t.board_id, t.channel_id, t.user_id, t.title, t.content, t.content_json, t.image_url, t.image_urls,
		       t.attachments, t.tags, t.post_count, t.server_domain, t.created_at, t.updated_at, t.is_remote,
		       u.username, u.public_id AS user_public_id, u.avatar_url, u.is_anonymous, u.display_name, u.nickname_emoji_id,
		       b.slug as board_slug, b.name as board_name, COALESCE(b.is_gomosub, false) as board_is_gomosub, COALESCE(b.is_rules_board, false) as board_is_rules_board,
		       t.views_count
		FROM threads t
		LEFT JOIN users u ON t.user_id = u.id
		LEFT JOIN boards b ON t.board_id = b.id
		WHERE t.` + param.Column + ` = $1
	`

	var thread models.ThreadWithBoards
	var avatarURL sql.NullString
	var displayName, nicknameEmojiID sql.NullString
	var boardID, boardSlug, boardName sql.NullString
	var boardIsGomosub, boardIsRulesBoard bool
	var contentJSON []byte
	var tagsJSON []byte

	var channelID sql.NullString

	err := h.db.QueryRow(query, param.Value).Scan(
		&thread.ID, &thread.PublicID, &boardID, &channelID, &thread.UserID, &thread.Title, &thread.Content, &contentJSON,
		&thread.ImageURL, &thread.ImageURLs, &thread.Attachments, &tagsJSON, &thread.PostCount, &thread.ServerDomain,
		&thread.CreatedAt, &thread.UpdatedAt, &thread.IsRemote, &thread.Username, &thread.UserPublicID, &avatarURL, &thread.IsAnonymous,
		&displayName, &nicknameEmojiID,
		&boardSlug, &boardName, &boardIsGomosub, &boardIsRulesBoard,
		&thread.ViewsCount,
	)

	if err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, models.ErrorResponse("Thread not found"))
			return
		}
		httpx.ServerError(c, "handler error", err)
		return
	}

	// A block held by the thread author erases their content for the blocked
	// viewer everywhere — a bookmarked direct link must 404 exactly like the
	// erased profile page.
	viewerID := h.getUserIDFromRequest(c)
	// Check board-level access for private boards (global topics have no board).
	if boardID.Valid && boardID.String != "" {
		userID := h.getUserIDFromRequest(c)
		canAccess, accessErr := h.canAccessBoard(userID, boardID.String)
		if accessErr == nil && !canAccess {
			c.JSON(http.StatusNotFound, models.ErrorResponse("Thread not found"))
			return
		}
	}

	// Check channel-level access (private channels and the view-grant
	// lockdown hide the thread as if it did not exist).
	if channelID.Valid && channelID.String != "" {
		userID := h.getUserIDFromRequest(c)
		canAccess, accessErr := h.canAccessChannel(userID, channelID.String, false)
		if accessErr == nil && !canAccess {
			c.JSON(http.StatusNotFound, models.ErrorResponse("Thread not found"))
			return
		}
	}

	if boardID.Valid {
		thread.BoardID = boardID.String
	}
	if channelID.Valid {
		thread.ChannelID = &channelID.String
	}
	if avatarURL.Valid {
		thread.AvatarURL = &avatarURL.String
	}
	if displayName.Valid {
		thread.DisplayName = &displayName.String
	}
	if nicknameEmojiID.Valid {
		thread.NicknameEmojiID = &nicknameEmojiID.String
	}
	if thread.UserID != nil && *thread.UserID != "" && *thread.UserID != viewerID {
		visMap, viewErr := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, []string{*thread.UserID})
		if viewErr != nil {
			httpx.ServerError(c, "handler error", viewErr)
			return
		}
		vis := visMap[*thread.UserID]
		if vis.Blocked || !vis.AllowsFor(vis.Config.ThreadsVisibility, viewerID, *thread.UserID) {
			c.JSON(http.StatusNotFound, models.ErrorResponse("Thread not found"))
			return
		}
		if vis.AnonymousFor(viewerID, *thread.UserID) {
			anonymizeThreadAuthor(&thread)
		} else {
			thread.AvatarURL = vis.AvatarFor(viewerID, *thread.UserID, thread.AvatarURL)
		}
	}

	if len(contentJSON) > 0 {
		var decoded interface{}
		if err := json.Unmarshal(contentJSON, &decoded); err == nil {
			thread.ContentJSON = json.RawMessage(contentJSON)
		} else {
			thread.ContentJSON = nil
		}
	}
	if len(tagsJSON) > 0 {
		thread.Tags = json.RawMessage(tagsJSON)
	}
	thread.Boards = models.BoardInfo{
		Slug:         boardSlug.String,
		Name:         boardName.String,
		IsGomosub:    boardIsGomosub,
		IsRulesBoard: boardIsRulesBoard,
	}

	c.JSON(http.StatusOK, models.SuccessResponse(thread))
}

// DeleteThread godoc
// @Summary      Delete thread
// @Description  Delete a thread (author or moderator/admin only)
// @Tags         Threads
// @Produce      json
// @Param        id query string true "Thread ID"
// @Success      200 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /threads [delete]
// @Security     BearerAuth
func (h *ThreadsHandler) DeleteThread(c *gin.Context) {
	id := c.Param("id")
	if id == "" {
		id = c.Query("id")
		id = strings.TrimPrefix(id, "eq.")
	}
	if id == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Thread id is required"))
		return
	}

	claims, exists := c.Get("claims")
	if !exists {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Not authenticated"))
		return
	}
	userClaims := claims.(*auth.Claims)

	// user_id is nullable (anonymous threads) — scanning it into a plain string
	// would make a NULL fail the whole request with a scan error. board_id is
	// needed to invalidate the board's thread-list cache afterwards and is NULL
	// for global topics.
	var ownerID sql.NullString
	var boardID sql.NullString
	err := h.db.QueryRow(`SELECT user_id, board_id FROM threads WHERE id = $1`, id).Scan(&ownerID, &boardID)
	if err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, models.ErrorResponse("Thread not found"))
			return
		}
		httpx.ServerError(c, "handler error", err)
		return
	}

	// H1 (security audit): deleting a thread is restricted to its author or
	// platform staff. Anonymous threads (user_id IS NULL) have no author, so
	// only staff may delete them. The moderation UI (ModerationPosts,
	// ModeratorMenu) deletes foreign threads through this same endpoint, so
	// moderator/admin roles must be allowed; anyone else gets 403.
	moderatorDelete := false
	if !ownerID.Valid || ownerID.String != userClaims.UserID {
		isStaff, staffErr := isModeratorOrAdmin(h.db, userClaims.UserID)
		if staffErr != nil {
			httpx.ServerError(c, "check moderation role", staffErr)
			return
		}
		if !isStaff {
			c.JSON(http.StatusForbidden, models.ErrorResponse("Only the author or a moderator can delete this thread"))
			return
		}
		moderatorDelete = true
	}

	// The thread's posts cascade-delete with it (migration 107) — recompute the
	// counters of every author whose posts disappear. Best-effort: a failure
	// here must never fail the delete.
	var postAuthors []string
	authorRows, authorErr := h.db.Query(`SELECT DISTINCT user_id FROM posts WHERE thread_id = $1 AND user_id IS NOT NULL`, id)
	if authorErr == nil {
		for authorRows.Next() {
			var aid string
			if err := authorRows.Scan(&aid); err == nil && aid != "" {
				postAuthors = append(postAuthors, aid)
			}
		}
		authorRows.Close()
	}

	result, err := h.db.Exec("DELETE FROM threads WHERE id = $1", id)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	rowsAffected, _ := result.RowsAffected()
	if rowsAffected == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Thread not found"))
		return
	}

	// Polymorphic reports have no FK cascade — drop this thread's reports
	// explicitly so they cannot linger as orphan queue rows.
	_ = moderation.PurgeReportsForTarget(c.Request.Context(), h.db, moderation.TargetThread, id)

	// Deleting someone else's content is a moderation action: keep the
	// append-only audit trail in step with the dedicated moderation endpoints.
	if moderatorDelete {
		moderation.LogContentDelete(c.Request.Context(), h.db, userClaims.UserID, moderation.TargetThread, id)
	}

	if h.redis != nil {
		cache.InvalidateCacheForThread(h.redis, id)
		// The board's thread list embeds per-thread post_count and the unified
		// feed contains the thread — both would keep serving the deleted row
		// until the data-cache TTL expires.
		if boardID.Valid && boardID.String != "" {
			cache.InvalidateCacheForBoard(h.redis, boardID.String)
		}
		cache.InvalidateCacheForFeed(h.redis)
	}

	// The thread row is gone — the indexer finds no row and drops the document.
	h.searchIndexer.SyncThread(id)

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"deleted": true}))
}

// UpdateThread updates thread body (OP text); only the author may edit.
//
// UpdateThread godoc
// @Summary      Update thread
// @Description  Update thread content (author only)
// @Tags         Threads
// @Accept       json
// @Produce      json
// @Param        id path string true "Thread ID"
// @Success      200 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /threads/{id} [put]
// @Security     BearerAuth
func (h *ThreadsHandler) UpdateThread(c *gin.Context) {
	idStr := c.Param("id")
	if idStr == "" {
		idStr = c.Query("id")
		idStr = strings.TrimPrefix(idStr, "eq.")
	}
	id, err := uuid.Parse(idStr)
	if err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid thread ID format"))
		return
	}

	claims, exists := c.Get("claims")
	if !exists {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Not authenticated"))
		return
	}
	userClaims := claims.(*auth.Claims)

	var ownerID, boardID, imageURL sql.NullString
	var title, content string
	var contentJSON, imageURLsRaw, attachmentsRaw []byte
	err = h.db.QueryRow(`
		SELECT user_id, title, content, content_json, image_url, image_urls, attachments, board_id
		FROM threads WHERE id = $1
	`, id.String()).Scan(&ownerID, &title, &content, &contentJSON, &imageURL, &imageURLsRaw, &attachmentsRaw, &boardID)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Thread not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	if !ownerID.Valid || ownerID.String != userClaims.UserID {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Only the author can edit this thread"))
		return
	}

	var req struct {
		Title       *string         `json:"title"`
		Content     *string         `json:"content"`
		ContentJSON json.RawMessage `json:"content_json"`
		ImageURLs   json.RawMessage `json:"image_urls"`
		Attachments json.RawMessage `json:"attachments"`
		Tags        json.RawMessage `json:"tags"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}

	if req.Title != nil {
		title = strings.TrimSpace(*req.Title)
	}
	if req.Content != nil {
		content = strings.TrimSpace(*req.Content)
	}

	// content_json: omitted keeps the stored document; explicit null clears it.
	if len(req.ContentJSON) > 0 {
		if string(req.ContentJSON) == "null" {
			contentJSON = nil
		} else {
			contentJSON = []byte(req.ContentJSON)
		}
	}

	var imageURLs models.JSONB
	if len(imageURLsRaw) > 0 {
		_ = json.Unmarshal(imageURLsRaw, &imageURLs)
	}

	var attachments models.JSONB
	if len(attachmentsRaw) > 0 {
		_ = json.Unmarshal(attachmentsRaw, &attachments)
	}

	if len(req.ImageURLs) > 0 {
		var urls []string
		if string(req.ImageURLs) != "null" {
			if err := json.Unmarshal(req.ImageURLs, &urls); err != nil {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid image_urls"))
				return
			}
		}
		if err := mediaurl.ValidateStrings(urls...); err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
			return
		}
		imageURLs = make(models.JSONB, 0, len(urls))
		for _, u := range urls {
			imageURLs = append(imageURLs, u)
		}
		if len(urls) > 0 {
			imageURL = sql.NullString{String: urls[0], Valid: true}
		} else {
			imageURL = sql.NullString{}
		}
	}

	if len(req.Attachments) > 0 {
		var parsed models.JSONB
		if string(req.Attachments) != "null" {
			if err := json.Unmarshal(req.Attachments, &parsed); err != nil {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid attachments"))
				return
			}
		}
		if err := mediaurl.ValidateAttachments([]interface{}(parsed)); err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
			return
		}
		attachments = parsed
	}

	hasMedia := len(imageURLs) > 0 || len(attachments) > 0
	if content == "" && !hasMedia {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("content (or media) is required"))
		return
	}
	if title == "" && !hasMedia {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("title is required (or attach media)"))
		return
	}

	var cj interface{}
	if len(contentJSON) > 0 {
		cj = []byte(contentJSON)
	}
	var imageURLArg interface{}
	if imageURL.Valid {
		imageURLArg = imageURL.String
	}
	var imageURLsArg interface{}
	if len(imageURLs) > 0 {
		imageURLsArg = imageURLs
	}
	var attachmentsArg interface{}
	if len(attachments) > 0 {
		attachmentsArg = attachments
	}

	tx, err := h.db.BeginTx(c.Request.Context(), nil)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer tx.Rollback()

	q := `
		UPDATE threads SET title = $1, content = $2, content_json = $3,
		       image_url = $4, image_urls = $5, attachments = $6, updated_at = NOW()
		WHERE id = $7
		RETURNING id, board_id, user_id, title, content, content_json, image_url, image_urls, post_count, server_domain, created_at, updated_at, is_remote
	`
	var thread models.Thread
	var retJSON []byte
	var retBoardID sql.NullString
	err = tx.QueryRow(q, title, content, cj, imageURLArg, imageURLsArg, attachmentsArg, id.String()).Scan(
		&thread.ID, &retBoardID, &thread.UserID, &thread.Title, &thread.Content, &retJSON,
		&thread.ImageURL, &thread.ImageURLs, &thread.PostCount, &thread.ServerDomain,
		&thread.CreatedAt, &thread.UpdatedAt, &thread.IsRemote,
	)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	if retBoardID.Valid {
		thread.BoardID = retBoardID.String
	}
	if len(retJSON) > 0 {
		thread.ContentJSON = json.RawMessage(retJSON)
	}

	if len(req.Tags) > 0 {
		var rawTags []string
		if string(req.Tags) != "null" {
			if err := json.Unmarshal(req.Tags, &rawTags); err != nil {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid tags"))
				return
			}
		}
		if _, err := tx.Exec(`DELETE FROM thread_tags WHERE thread_id = $1`, thread.ID); err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		if _, err := tagging.AttachTx(tx, thread.ID, userClaims.UserID, rawTags); err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		if err := tagging.RefreshSingleThreadCache(tx, thread.ID); err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
	}

	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	if h.redis != nil {
		if boardID.Valid && boardID.String != "" {
			cache.InvalidateCacheForThreadInBoard(h.redis, thread.ID, boardID.String)
		} else {
			cache.InvalidateCacheForThread(h.redis, thread.ID)
		}
		cache.InvalidateCacheForFeed(h.redis)
		if ownerID.Valid && ownerID.String != "" {
			cache.InvalidateByPattern(h.redis, fmt.Sprintf("data:/api/v1/threads*user_id=eq.%s*", ownerID.String))
		}
	}

	// Title/content changed — refresh the search document.
	h.searchIndexer.SyncThread(thread.ID)

	c.JSON(http.StatusOK, models.SuccessResponse(thread))
}
