package handlers

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/crud"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/google/uuid"
	"github.com/lib/pq"
)

type EmojiPacksHandler struct {
	db *sql.DB
}

func NewEmojiPacksHandler(db *sql.DB) *EmojiPacksHandler {
	return &EmojiPacksHandler{db: db}
}

type EmojiData struct {
	ID              string   `json:"id"`
	PackID          string   `json:"pack_id"`
	Name            string   `json:"name"`
	ImageURL        string   `json:"image_url"`
	IsAnimated      bool     `json:"is_animated"`
	UnicodeTriggers []string `json:"unicode_triggers"`
}

type EmojiPackWithEmojis struct {
	ID              string      `json:"id"`
	Name            string      `json:"name"`
	Slug            string      `json:"slug"`
	Description     *string     `json:"description"`
	IconURL         *string     `json:"icon_url"`
	AuthorID        string      `json:"author_id"`
	AuthorUsername  string      `json:"author_username,omitempty"`
	EmojiCount      int         `json:"emoji_count"`
	SubscriberCount int         `json:"subscriber_count"`
	IsPublic        bool        `json:"is_public"`
	IsSubscribed    bool        `json:"is_subscribed,omitempty"`
	CreatedAt       string      `json:"created_at"`
	UpdatedAt       string      `json:"updated_at"`
	Emojis          []EmojiData `json:"emojis,omitempty"`
}

func decodeUnicodeTriggers(raw []byte) []string {
	if len(raw) == 0 {
		return []string{}
	}
	var triggers []string
	if err := json.Unmarshal(raw, &triggers); err != nil || triggers == nil {
		return []string{}
	}
	return triggers
}

func scanEmojiRow(scanner interface{ Scan(...any) error }) (EmojiData, error) {
	var emoji EmojiData
	var triggersRaw []byte
	err := scanner.Scan(
		&emoji.ID,
		&emoji.PackID,
		&emoji.Name,
		&emoji.ImageURL,
		&emoji.IsAnimated,
		&triggersRaw,
	)
	if err == nil {
		emoji.UnicodeTriggers = decodeUnicodeTriggers(triggersRaw)
	}
	return emoji, err
}

// loadEmojisForPacks fetches every emoji of the given packs in ONE query and
// returns them grouped by pack id (stable order preserved). This replaces the
// previous N+1 loop (one emoji query per pack) that made the subscriptions /
// own-packs endpoints slow for users with several installed packs.
func loadEmojisForPacks(db *sql.DB, packIDs []string) map[string][]EmojiData {
	result := make(map[string][]EmojiData, len(packIDs))
	if len(packIDs) == 0 {
		return result
	}
	rows, err := db.Query(`
		SELECT id, pack_id, name, image_url, is_animated, unicode_triggers
		FROM custom_emojis WHERE pack_id = ANY($1::uuid[])
		ORDER BY pack_id, sort_order, created_at, id
	`, pq.Array(packIDs))
	if err != nil {
		return result
	}
	defer rows.Close()
	for rows.Next() {
		emoji, scanErr := scanEmojiRow(rows)
		if scanErr != nil {
			continue
		}
		result[emoji.PackID] = append(result[emoji.PackID], emoji)
	}
	return result
}

// loadEmojiPreviewsForPacks returns only the first `limit` emojis of each pack
// (one windowed query) — enough for catalog cards without loading entire large
// packs into memory.
func loadEmojiPreviewsForPacks(db *sql.DB, packIDs []string, limit int) map[string][]EmojiData {
	result := make(map[string][]EmojiData, len(packIDs))
	if len(packIDs) == 0 || limit <= 0 {
		return result
	}
	rows, err := db.Query(`
		SELECT id, pack_id, name, image_url, is_animated, unicode_triggers
		FROM (
			SELECT ce.id, ce.pack_id, ce.name, ce.image_url, ce.is_animated, ce.unicode_triggers,
				ROW_NUMBER() OVER (PARTITION BY ce.pack_id ORDER BY ce.sort_order, ce.created_at, ce.id) AS rn
			FROM custom_emojis ce
			WHERE ce.pack_id = ANY($1::uuid[])
		) ranked
		WHERE rn <= $2
		ORDER BY pack_id, rn
	`, pq.Array(packIDs), limit)
	if err != nil {
		return result
	}
	defer rows.Close()
	for rows.Next() {
		emoji, scanErr := scanEmojiRow(rows)
		if scanErr != nil {
			continue
		}
		result[emoji.PackID] = append(result[emoji.PackID], emoji)
	}
	return result
}

// packVisibleTo reports whether the given viewer may view a (possibly
// private) pack: public packs are visible to everyone, private packs only to
// their author and subscribers.
func packVisibleTo(db *sql.DB, packID, viewerID string) (bool, error) {
	if viewerID == "" {
		return false, nil
	}
	var visible bool
	err := db.QueryRow(`
		SELECT EXISTS(
			SELECT 1 FROM emoji_packs WHERE id = $1 AND author_id = $2
		) OR EXISTS(
			SELECT 1 FROM user_emoji_subscriptions WHERE user_id = $2 AND pack_id = $1
		)
	`, packID, viewerID).Scan(&visible)
	return visible, err
}

// GetCatalog godoc
// @Summary      Emoji pack catalog
// @Description  Search public emoji packs with lightweight preview emojis and the caller's subscription flag
// @Tags         Emoji
// @Produce      json
// @Param        q query string false "Search query"
// @Param        limit query int false "Result limit (1-60, default 24)"
// @Param        offset query int false "Result offset"
// @Success      200 {object} models.APIResponse
// @Router       /emoji_packs/catalog [get]
func (h *EmojiPacksHandler) GetCatalog(c *gin.Context) {
	query := strings.TrimSpace(c.Query("q"))
	if runes := []rune(query); len(runes) > 100 {
		query = string(runes[:100])
	}
	limit := 24
	if raw := c.Query("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			limit = n
		}
	}
	if limit < 1 {
		limit = 24
	}
	if limit > 60 {
		limit = 60
	}
	offset := 0
	if raw := c.Query("offset"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			offset = n
		}
	}
	if offset > 100000 {
		offset = 100000
	}

	viewerID := httpx.AuthenticatedUserID(c)
	where := "p.is_public = TRUE"
	args := make([]interface{}, 0, 6)
	argIndex := 1
	if query != "" {
		pattern := "%" + crud.EscapeLikePattern(query) + "%"
		where += fmt.Sprintf(
			" AND (p.name ILIKE $%d ESCAPE '\\' OR COALESCE(p.description, '') ILIKE $%d ESCAPE '\\' OR u.username ILIKE $%d ESCAPE '\\')",
			argIndex, argIndex, argIndex,
		)
		args = append(args, pattern)
		argIndex++
	}
	subscribedExpr := "FALSE"
	if viewerID != "" {
		subscribedExpr = fmt.Sprintf(
			"EXISTS (SELECT 1 FROM user_emoji_subscriptions s WHERE s.user_id = $%d AND s.pack_id = p.id)",
			argIndex,
		)
		args = append(args, viewerID)
		argIndex++
	}
	args = append(args, limit, offset)
	limitPlaceholder := argIndex
	offsetPlaceholder := argIndex + 1

	rows, err := h.db.Query(fmt.Sprintf(`
		SELECT p.id, p.name, p.slug, p.description, p.icon_url, p.author_id,
			COALESCE(u.username, ''), p.emoji_count, p.subscriber_count, p.is_public,
			p.created_at, p.updated_at, %s
		FROM emoji_packs p
		JOIN users u ON u.id = p.author_id
		WHERE %s
		ORDER BY p.subscriber_count DESC, p.emoji_count DESC, p.created_at DESC
		LIMIT $%d OFFSET $%d
	`, subscribedExpr, where, limitPlaceholder, offsetPlaceholder), args...)
	if err != nil {
		httpx.ServerError(c, "database error", err)
		return
	}
	defer rows.Close()

	packs := make([]EmojiPackWithEmojis, 0)
	packIDs := make([]string, 0)
	for rows.Next() {
		var pack EmojiPackWithEmojis
		if err := rows.Scan(
			&pack.ID, &pack.Name, &pack.Slug, &pack.Description, &pack.IconURL,
			&pack.AuthorID, &pack.AuthorUsername, &pack.EmojiCount, &pack.SubscriberCount,
			&pack.IsPublic, &pack.CreatedAt, &pack.UpdatedAt, &pack.IsSubscribed,
		); err != nil {
			continue
		}
		packs = append(packs, pack)
		packIDs = append(packIDs, pack.ID)
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "database error", err)
		return
	}

	previews := loadEmojiPreviewsForPacks(h.db, packIDs, 6)
	for i := range packs {
		if emojis, ok := previews[packs[i].ID]; ok {
			packs[i].Emojis = emojis
		}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(packs))
}

// GetPackBySlug godoc
// @Summary      Get emoji pack by slug
// @Description  Get a public emoji pack with its emojis by slug
// @Tags         Emoji
// @Produce      json
// @Param        slug path string true "Emoji pack slug"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /emoji_packs/by-slug/{slug} [get]
func (h *EmojiPacksHandler) GetPackBySlug(c *gin.Context) {
	slug := c.Param("slug")
	if slug == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("slug required"))
		return
	}

	var pack EmojiPackWithEmojis
	err := h.db.QueryRow(`
		SELECT p.id, p.name, p.slug, p.description, p.icon_url, p.author_id,
			COALESCE(u.username, ''), p.emoji_count, p.subscriber_count, p.is_public,
			p.created_at, p.updated_at
		FROM emoji_packs p
		LEFT JOIN users u ON u.id = p.author_id
		WHERE p.slug = $1
	`, slug).Scan(
		&pack.ID, &pack.Name, &pack.Slug, &pack.Description, &pack.IconURL,
		&pack.AuthorID, &pack.AuthorUsername, &pack.EmojiCount, &pack.SubscriberCount, &pack.IsPublic,
		&pack.CreatedAt, &pack.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("pack not found"))
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("database error"))
		return
	}

	// Private packs are only visible to their author and subscribers; guessing
	// a slug must not expose a private pack's contents (or even its existence
	// beyond a 404) to strangers.
	if !pack.IsPublic {
		claims, ok := httpx.BearerClaims(c)
		if !ok {
			c.JSON(http.StatusNotFound, models.ErrorResponse("pack not found"))
			return
		}
		visible, visErr := packVisibleTo(h.db, pack.ID, claims.UserID)
		if visErr != nil || !visible {
			c.JSON(http.StatusNotFound, models.ErrorResponse("pack not found"))
			return
		}
	}

	rows, err := h.db.Query(`
		SELECT id, pack_id, name, image_url, is_animated, unicode_triggers
		FROM custom_emojis WHERE pack_id = $1 ORDER BY sort_order, created_at
	`, pack.ID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("database error"))
		return
	}
	defer rows.Close()

	pack.Emojis = make([]EmojiData, 0)
	for rows.Next() {
		emoji, scanErr := scanEmojiRow(rows)
		if scanErr == nil {
			pack.Emojis = append(pack.Emojis, emoji)
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(pack))
}

// GetPackByID godoc
// @Summary      Get emoji pack by id (messages embed pack ids for emoji attribution)
// @Router       /emoji_packs/by-id/{id} [get]
func (h *EmojiPacksHandler) GetPackByID(c *gin.Context) {
	packID := strings.TrimSpace(c.Param("id"))
	if _, err := uuid.Parse(packID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("invalid pack id"))
		return
	}
	var pack EmojiPackWithEmojis
	err := h.db.QueryRow(`
		SELECT p.id, p.name, p.slug, p.description, p.icon_url, p.author_id,
			COALESCE(u.username, ''), p.emoji_count, p.subscriber_count, p.is_public,
			p.created_at, p.updated_at
		FROM emoji_packs p
		LEFT JOIN users u ON u.id = p.author_id
		WHERE p.id = $1
	`, packID).Scan(
		&pack.ID, &pack.Name, &pack.Slug, &pack.Description, &pack.IconURL,
		&pack.AuthorID, &pack.AuthorUsername, &pack.EmojiCount, &pack.SubscriberCount, &pack.IsPublic,
		&pack.CreatedAt, &pack.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("pack not found"))
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("database error"))
		return
	}
	if !pack.IsPublic {
		claims, ok := httpx.BearerClaims(c)
		if !ok {
			c.JSON(http.StatusNotFound, models.ErrorResponse("pack not found"))
			return
		}
		visible, visErr := packVisibleTo(h.db, pack.ID, claims.UserID)
		if visErr != nil || !visible {
			c.JSON(http.StatusNotFound, models.ErrorResponse("pack not found"))
			return
		}
	}
	emojisByPack := loadEmojisForPacks(h.db, []string{pack.ID})
	pack.Emojis = emojisByPack[pack.ID]
	if pack.Emojis == nil {
		pack.Emojis = []EmojiData{}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(pack))
}

// GetMyPacks godoc
// @Summary      Get my emoji packs
// @Description  List emoji packs authored by the authenticated user
// @Tags         Emoji
// @Produce      json
// @Success      200 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Router       /my-emoji-packs [get]
// @Security     BearerAuth
func (h *EmojiPacksHandler) GetMyPacks(c *gin.Context) {
	claims, ok := httpx.BearerClaims(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("unauthorized"))
		return
	}

	rows, err := h.db.Query(`
		SELECT id, name, slug, description, icon_url, author_id, emoji_count, subscriber_count, is_public, created_at, updated_at
		FROM emoji_packs WHERE author_id = $1 ORDER BY created_at DESC
	`, claims.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("database error"))
		return
	}
	defer rows.Close()

	packs := make([]EmojiPackWithEmojis, 0)
	packIDs := make([]string, 0)
	for rows.Next() {
		var pack EmojiPackWithEmojis
		if err := rows.Scan(
			&pack.ID, &pack.Name, &pack.Slug, &pack.Description, &pack.IconURL,
			&pack.AuthorID, &pack.EmojiCount, &pack.SubscriberCount, &pack.IsPublic,
			&pack.CreatedAt, &pack.UpdatedAt,
		); err != nil {
			continue
		}
		packs = append(packs, pack)
		packIDs = append(packIDs, pack.ID)
	}

	// Single batched emoji query instead of one query per pack (N+1).
	emojisByPack := loadEmojisForPacks(h.db, packIDs)
	for i := range packs {
		if emojis, ok := emojisByPack[packs[i].ID]; ok {
			packs[i].Emojis = emojis
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(packs))
}

// GetMySubscriptions godoc
// @Summary      Get my emoji subscriptions
// @Description  List emoji packs subscribed to by the authenticated user
// @Tags         Emoji
// @Produce      json
// @Success      200 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Router       /my-emoji-subscriptions [get]
// @Security     BearerAuth
func (h *EmojiPacksHandler) GetMySubscriptions(c *gin.Context) {
	claims, ok := httpx.BearerClaims(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("unauthorized"))
		return
	}

	rows, err := h.db.Query(`
		SELECT p.id, p.name, p.slug, p.description, p.icon_url, p.author_id, p.emoji_count, p.subscriber_count, p.is_public, p.created_at, p.updated_at
		FROM emoji_packs p
		JOIN user_emoji_subscriptions s ON s.pack_id = p.id
		WHERE s.user_id = $1
		ORDER BY s.created_at DESC
	`, claims.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("database error"))
		return
	}
	defer rows.Close()

	packs := make([]EmojiPackWithEmojis, 0)
	packIDs := make([]string, 0)
	for rows.Next() {
		var pack EmojiPackWithEmojis
		if err := rows.Scan(
			&pack.ID, &pack.Name, &pack.Slug, &pack.Description, &pack.IconURL,
			&pack.AuthorID, &pack.EmojiCount, &pack.SubscriberCount, &pack.IsPublic,
			&pack.CreatedAt, &pack.UpdatedAt,
		); err != nil {
			continue
		}
		packs = append(packs, pack)
		packIDs = append(packIDs, pack.ID)
	}

	// Single batched emoji query instead of one query per pack (N+1).
	emojisByPack := loadEmojisForPacks(h.db, packIDs)
	for i := range packs {
		if emojis, ok := emojisByPack[packs[i].ID]; ok {
			packs[i].Emojis = emojis
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(packs))
}

type ResolveRequest struct {
	IDs []string `json:"ids"`
}

// ResolveEmojis godoc
// @Summary      Resolve emojis
// @Description  Resolve custom emoji IDs to emoji data (also exposed as POST /api/rpc/resolve_emojis)
// @Tags         Emoji
// @Accept       json
// @Produce      json
// @Param        request body ResolveRequest true "Emoji IDs to resolve (max 200)"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Router       /custom_emojis/resolve [post]
func (h *EmojiPacksHandler) ResolveEmojis(c *gin.Context) {
	var req ResolveRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("invalid request"))
		return
	}

	if len(req.IDs) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse([]EmojiData{}))
		return
	}
	if len(req.IDs) > 200 {
		req.IDs = req.IDs[:200]
	}

	// Validate, dedupe and lowercase UUIDs before they reach Postgres: a single
	// malformed id in an ANY($1::uuid[]) array would otherwise fail the whole
	// batch (the old per-id loop silently skipped bad ids).
	ids := make([]string, 0, len(req.IDs))
	seen := make(map[string]struct{}, len(req.IDs))
	for _, raw := range req.IDs {
		raw = strings.TrimSpace(raw)
		parsed, err := uuid.Parse(raw)
		if err != nil {
			continue
		}
		id := strings.ToLower(parsed.String())
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse([]EmojiData{}))
		return
	}

	// One batched query instead of N+1, and the same visibility rule as the
	// generic surface: private-pack emojis resolve only for the pack author or
	// its subscribers, never for a stranger who guessed an id.
	viewerID := httpx.AuthenticatedUserID(c)
	visibility := "ep.is_public = TRUE"
	args := []interface{}{pq.Array(ids)}
	if viewerID != "" {
		visibility = "(ep.is_public = TRUE OR ep.author_id = $2 OR EXISTS (" +
			"SELECT 1 FROM user_emoji_subscriptions s WHERE s.user_id = $2 AND s.pack_id = ep.id))"
		args = append(args, viewerID)
	}
	rows, err := h.db.Query(`
		SELECT ce.id, ce.pack_id, ce.name, ce.image_url, ce.is_animated, ce.unicode_triggers
		FROM custom_emojis ce
		JOIN emoji_packs ep ON ep.id = ce.pack_id
		WHERE ce.id = ANY($1::uuid[]) AND `+visibility, args...)
	if err != nil {
		httpx.ServerError(c, "database error", err)
		return
	}
	defer rows.Close()

	found := make(map[string]EmojiData, len(ids))
	for rows.Next() {
		emoji, scanErr := scanEmojiRow(rows)
		if scanErr == nil {
			found[emoji.ID] = emoji
		}
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "database error", err)
		return
	}

	emojis := make([]EmojiData, 0, len(found))
	for _, id := range ids {
		if emoji, ok := found[id]; ok {
			emojis = append(emojis, emoji)
		}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(emojis))
}
