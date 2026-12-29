package handlers

import (
	"database/sql"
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

type StickerPacksHandler struct {
	db *sql.DB
}

func NewStickerPacksHandler(db *sql.DB) *StickerPacksHandler {
	return &StickerPacksHandler{db: db}
}

type StickerData struct {
	ID         string `json:"id"`
	PackID     string `json:"pack_id"`
	Name       string `json:"name"`
	ImageURL   string `json:"image_url"`
	IsAnimated bool   `json:"is_animated"`
}

type StickerPackWithStickers struct {
	ID              string        `json:"id"`
	Name            string        `json:"name"`
	Slug            string        `json:"slug"`
	Description     *string       `json:"description"`
	IconURL         *string       `json:"icon_url"`
	AuthorID        string        `json:"author_id"`
	AuthorUsername  string        `json:"author_username,omitempty"`
	StickerCount    int           `json:"sticker_count"`
	SubscriberCount int           `json:"subscriber_count"`
	IsPublic        bool          `json:"is_public"`
	IsSubscribed    bool          `json:"is_subscribed,omitempty"`
	CreatedAt       string        `json:"created_at"`
	UpdatedAt       string        `json:"updated_at"`
	Stickers        []StickerData `json:"stickers,omitempty"`
}

func scanStickerRow(scanner interface{ Scan(...any) error }) (StickerData, error) {
	var sticker StickerData
	err := scanner.Scan(&sticker.ID, &sticker.PackID, &sticker.Name, &sticker.ImageURL, &sticker.IsAnimated)
	return sticker, err
}

func loadStickersForPacks(db *sql.DB, packIDs []string) map[string][]StickerData {
	result := make(map[string][]StickerData, len(packIDs))
	if len(packIDs) == 0 {
		return result
	}
	rows, err := db.Query(`
		SELECT id, pack_id, name, image_url, is_animated
		FROM stickers WHERE pack_id = ANY($1::uuid[])
		ORDER BY pack_id, sort_order, created_at, id
	`, pq.Array(packIDs))
	if err != nil {
		return result
	}
	defer rows.Close()
	for rows.Next() {
		sticker, scanErr := scanStickerRow(rows)
		if scanErr != nil {
			continue
		}
		result[sticker.PackID] = append(result[sticker.PackID], sticker)
	}
	return result
}

func loadStickerPreviewsForPacks(db *sql.DB, packIDs []string, limit int) map[string][]StickerData {
	result := make(map[string][]StickerData, len(packIDs))
	if len(packIDs) == 0 || limit <= 0 {
		return result
	}
	rows, err := db.Query(`
		SELECT id, pack_id, name, image_url, is_animated
		FROM (
			SELECT s.id, s.pack_id, s.name, s.image_url, s.is_animated,
				ROW_NUMBER() OVER (PARTITION BY s.pack_id ORDER BY s.sort_order, s.created_at, s.id) AS rn
			FROM stickers s
			WHERE s.pack_id = ANY($1::uuid[])
		) ranked
		WHERE rn <= $2
		ORDER BY pack_id, rn
	`, pq.Array(packIDs), limit)
	if err != nil {
		return result
	}
	defer rows.Close()
	for rows.Next() {
		sticker, scanErr := scanStickerRow(rows)
		if scanErr != nil {
			continue
		}
		result[sticker.PackID] = append(result[sticker.PackID], sticker)
	}
	return result
}

func stickerPackVisibleTo(db *sql.DB, packID, viewerID string) (bool, error) {
	if viewerID == "" {
		return false, nil
	}
	var visible bool
	err := db.QueryRow(`
		SELECT EXISTS(
			SELECT 1 FROM sticker_packs WHERE id = $1 AND author_id = $2
		) OR EXISTS(
			SELECT 1 FROM user_sticker_subscriptions WHERE user_id = $2 AND pack_id = $1
		)
	`, packID, viewerID).Scan(&visible)
	return visible, err
}

// GetCatalog godoc
// @Summary      Sticker pack catalog
// @Router       /sticker_packs/catalog [get]
func (h *StickerPacksHandler) GetCatalog(c *gin.Context) {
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
			"EXISTS (SELECT 1 FROM user_sticker_subscriptions s WHERE s.user_id = $%d AND s.pack_id = p.id)",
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
			COALESCE(u.username, ''), p.sticker_count, p.subscriber_count, p.is_public,
			p.created_at, p.updated_at, %s
		FROM sticker_packs p
		JOIN users u ON u.id = p.author_id
		WHERE %s
		ORDER BY p.subscriber_count DESC, p.sticker_count DESC, p.created_at DESC
		LIMIT $%d OFFSET $%d
	`, subscribedExpr, where, limitPlaceholder, offsetPlaceholder), args...)
	if err != nil {
		httpx.ServerError(c, "database error", err)
		return
	}
	defer rows.Close()

	packs := make([]StickerPackWithStickers, 0)
	packIDs := make([]string, 0)
	for rows.Next() {
		var pack StickerPackWithStickers
		if err := rows.Scan(
			&pack.ID, &pack.Name, &pack.Slug, &pack.Description, &pack.IconURL,
			&pack.AuthorID, &pack.AuthorUsername, &pack.StickerCount, &pack.SubscriberCount,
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

	previews := loadStickerPreviewsForPacks(h.db, packIDs, 6)
	for i := range packs {
		if stickers, ok := previews[packs[i].ID]; ok {
			packs[i].Stickers = stickers
		}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(packs))
}

// GetPackBySlug godoc
// @Summary      Get sticker pack by slug
// @Router       /sticker_packs/by-slug/{slug} [get]
func (h *StickerPacksHandler) GetPackBySlug(c *gin.Context) {
	slug := c.Param("slug")
	if slug == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("slug required"))
		return
	}

	var pack StickerPackWithStickers
	err := h.db.QueryRow(`
		SELECT p.id, p.name, p.slug, p.description, p.icon_url, p.author_id,
			COALESCE(u.username, ''), p.sticker_count, p.subscriber_count, p.is_public,
			p.created_at, p.updated_at
		FROM sticker_packs p
		LEFT JOIN users u ON u.id = p.author_id
		WHERE p.slug = $1
	`, slug).Scan(
		&pack.ID, &pack.Name, &pack.Slug, &pack.Description, &pack.IconURL,
		&pack.AuthorID, &pack.AuthorUsername, &pack.StickerCount, &pack.SubscriberCount, &pack.IsPublic,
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
		visible, visErr := stickerPackVisibleTo(h.db, pack.ID, claims.UserID)
		if visErr != nil || !visible {
			c.JSON(http.StatusNotFound, models.ErrorResponse("pack not found"))
			return
		}
	}

	rows, err := h.db.Query(`
		SELECT id, pack_id, name, image_url, is_animated
		FROM stickers WHERE pack_id = $1 ORDER BY sort_order, created_at, id
	`, pack.ID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("database error"))
		return
	}
	defer rows.Close()

	pack.Stickers = make([]StickerData, 0)
	for rows.Next() {
		sticker, scanErr := scanStickerRow(rows)
		if scanErr == nil {
			pack.Stickers = append(pack.Stickers, sticker)
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(pack))
}

// GetPackByID godoc
// @Summary      Get sticker pack by id (sticker messages embed pack_id)
// @Router       /sticker_packs/by-id/{id} [get]
func (h *StickerPacksHandler) GetPackByID(c *gin.Context) {
	packID := strings.TrimSpace(c.Param("id"))
	if _, err := uuid.Parse(packID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("invalid pack id"))
		return
	}
	var pack StickerPackWithStickers
	err := h.db.QueryRow(`
		SELECT p.id, p.name, p.slug, p.description, p.icon_url, p.author_id,
			COALESCE(u.username, ''), p.sticker_count, p.subscriber_count, p.is_public,
			p.created_at, p.updated_at
		FROM sticker_packs p
		LEFT JOIN users u ON u.id = p.author_id
		WHERE p.id = $1
	`, packID).Scan(
		&pack.ID, &pack.Name, &pack.Slug, &pack.Description, &pack.IconURL,
		&pack.AuthorID, &pack.AuthorUsername, &pack.StickerCount, &pack.SubscriberCount, &pack.IsPublic,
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
		visible, visErr := stickerPackVisibleTo(h.db, pack.ID, claims.UserID)
		if visErr != nil || !visible {
			c.JSON(http.StatusNotFound, models.ErrorResponse("pack not found"))
			return
		}
	}
	stickersByPack := loadStickersForPacks(h.db, []string{pack.ID})
	pack.Stickers = stickersByPack[pack.ID]
	if pack.Stickers == nil {
		pack.Stickers = []StickerData{}
	}
	c.JSON(http.StatusOK, models.SuccessResponse(pack))
}

// GetMyPacks godoc
// @Summary      Get my sticker packs
// @Router       /my-sticker-packs [get]
func (h *StickerPacksHandler) GetMyPacks(c *gin.Context) {
	claims, ok := httpx.BearerClaims(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("unauthorized"))
		return
	}

	rows, err := h.db.Query(`
		SELECT id, name, slug, description, icon_url, author_id, sticker_count, subscriber_count, is_public, created_at, updated_at
		FROM sticker_packs WHERE author_id = $1 ORDER BY created_at DESC
	`, claims.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("database error"))
		return
	}
	defer rows.Close()

	packs := make([]StickerPackWithStickers, 0)
	packIDs := make([]string, 0)
	for rows.Next() {
		var pack StickerPackWithStickers
		if err := rows.Scan(
			&pack.ID, &pack.Name, &pack.Slug, &pack.Description, &pack.IconURL,
			&pack.AuthorID, &pack.StickerCount, &pack.SubscriberCount, &pack.IsPublic,
			&pack.CreatedAt, &pack.UpdatedAt,
		); err != nil {
			continue
		}
		packs = append(packs, pack)
		packIDs = append(packIDs, pack.ID)
	}

	stickersByPack := loadStickersForPacks(h.db, packIDs)
	for i := range packs {
		if stickers, ok := stickersByPack[packs[i].ID]; ok {
			packs[i].Stickers = stickers
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(packs))
}

// GetMySubscriptions godoc
// @Summary      Get my sticker subscriptions
// @Router       /my-sticker-subscriptions [get]
func (h *StickerPacksHandler) GetMySubscriptions(c *gin.Context) {
	claims, ok := httpx.BearerClaims(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("unauthorized"))
		return
	}

	rows, err := h.db.Query(`
		SELECT p.id, p.name, p.slug, p.description, p.icon_url, p.author_id,
			p.sticker_count, p.subscriber_count, p.is_public, p.created_at, p.updated_at
		FROM sticker_packs p
		JOIN user_sticker_subscriptions s ON s.pack_id = p.id
		WHERE s.user_id = $1
		ORDER BY s.created_at DESC
	`, claims.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("database error"))
		return
	}
	defer rows.Close()

	packs := make([]StickerPackWithStickers, 0)
	packIDs := make([]string, 0)
	for rows.Next() {
		var pack StickerPackWithStickers
		if err := rows.Scan(
			&pack.ID, &pack.Name, &pack.Slug, &pack.Description, &pack.IconURL,
			&pack.AuthorID, &pack.StickerCount, &pack.SubscriberCount, &pack.IsPublic,
			&pack.CreatedAt, &pack.UpdatedAt,
		); err != nil {
			continue
		}
		packs = append(packs, pack)
		packIDs = append(packIDs, pack.ID)
	}

	stickersByPack := loadStickersForPacks(h.db, packIDs)
	for i := range packs {
		if stickers, ok := stickersByPack[packs[i].ID]; ok {
			packs[i].Stickers = stickers
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(packs))
}
