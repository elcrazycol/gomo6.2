package gifts

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"

	"github.com/gomo6/backend/internal/authz"
	"github.com/gomo6/backend/internal/httpx"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/models"
	"github.com/redis/go-redis/v9"
)

type GiftAdminHandler struct {
	db    *sql.DB
	redis *redis.Client
}

func NewGiftAdminHandler(db *sql.DB) *GiftAdminHandler {
	return &GiftAdminHandler{db: db}
}

// SetRedis wires the data cache so admin writes invalidate cached public reads
// (gift_catalog / user_gifts) immediately instead of serving stale rows.
func (h *GiftAdminHandler) SetRedis(redis *redis.Client) { h.redis = redis }

func (h *GiftAdminHandler) invalidateGiftCache() {
	if h == nil || h.redis == nil {
		return
	}
	cache.InvalidateByPattern(h.redis, "data:/api/v1/gift_catalog*")
	cache.InvalidateByPattern(h.redis, "data:/api/v1/user_gifts*")
	cache.InvalidateByPattern(h.redis, "data:/api/v1/gifts*")
	// Clean up any legacy admin entries cached before admin routes were excluded.
	cache.InvalidateByPattern(h.redis, "data:/api/v1/admin/gifts*")
}

func (h *GiftAdminHandler) isAdmin(userID string) bool {
	ok, err := authz.IsAdmin(context.Background(), h.db, userID)
	if err != nil {
		log.Printf("[Gifts] admin check failed for %s: %v", userID, err)
		return false
	}
	return ok
}

// ListGifts — GET /api/v1/admin/gifts (admin only, includes inactive)
//
// ListGifts godoc
// @Summary      List all gifts (admin)
// @Description  List all gifts including inactive ones (admin only)
// @Tags         Admin
// @Produce      json
// @Param        limit  query int false "Max results" default(100)
// @Param        offset query int false "Offset for pagination"
// @Success      200 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /admin/gifts [get]
// @Security     BearerAuth
func (h *GiftAdminHandler) ListGifts(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if !h.isAdmin(claims.UserID) {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Admin access required"))
		return
	}

	limit := 100
	offset := 0
	if l := c.Query("limit"); l != "" {
		if n, err := strconv.Atoi(l); err == nil && n > 0 && n <= 500 {
			limit = n
		}
	}
	if o := c.Query("offset"); o != "" {
		if n, err := strconv.Atoi(o); err == nil && n >= 0 {
			offset = n
		}
	}

	rows, err := h.db.Query(`
		SELECT id, name, description, image_url, price, category,
		       is_active, is_limited, max_quantity, sold_count, sort_order,
		       COALESCE(is_upgradable, FALSE), upgrade_cost,
		       created_at, updated_at
		FROM gift_catalog
		ORDER BY sort_order ASC, created_at DESC
		LIMIT $1 OFFSET $2
	`, limit, offset)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer rows.Close()

	var gifts []models.GiftCatalog
	for rows.Next() {
		var g models.GiftCatalog
		err := rows.Scan(
			&g.ID, &g.Name, &g.Description, &g.ImageURL, &g.Price, &g.Category,
			&g.IsActive, &g.IsLimited, &g.MaxQuantity, &g.SoldCount, &g.SortOrder,
			&g.IsUpgradable, &g.UpgradeCost,
			&g.CreatedAt, &g.UpdatedAt,
		)
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		gifts = append(gifts, g)
	}

	if gifts == nil {
		gifts = []models.GiftCatalog{}
	}

	c.JSON(http.StatusOK, models.SuccessResponseWithCount(gifts, len(gifts)))
}

// CreateGift — POST /api/v1/admin/gifts (admin only)
//
// CreateGift godoc
// @Summary      Create gift (admin)
// @Description  Create a new gift in the catalog (admin only)
// @Tags         Admin
// @Accept       json
// @Produce      json
// @Param        request body object true "Gift data"
// @Success      201 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /admin/gifts [post]
// @Security     BearerAuth
func (h *GiftAdminHandler) CreateGift(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if !h.isAdmin(claims.UserID) {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Admin access required"))
		return
	}

	var req struct {
		Name         string `json:"name" binding:"required"`
		Description  string `json:"description"`
		ImageURL     string `json:"image_url" binding:"required"`
		Price        int    `json:"price" binding:"required,gt=0"`
		Category     string `json:"category"`
		IsActive     *bool  `json:"is_active"`
		IsLimited    *bool  `json:"is_limited"`
		MaxQuantity  *int   `json:"max_quantity"`
		SortOrder    *int   `json:"sort_order"`
		IsUpgradable *bool  `json:"is_upgradable"`
		UpgradeCost  *int   `json:"upgrade_cost"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}

	isActive := true
	if req.IsActive != nil {
		isActive = *req.IsActive
	}
	isLimited := false
	if req.IsLimited != nil {
		isLimited = *req.IsLimited
	}
	sortOrder := 0
	if req.SortOrder != nil {
		sortOrder = *req.SortOrder
	}
	category := req.Category
	if category == "" {
		category = "general"
	}

	isUpgradable := false
	if req.IsUpgradable != nil {
		isUpgradable = *req.IsUpgradable
	}
	var g models.GiftCatalog
	err := h.db.QueryRow(`
		INSERT INTO gift_catalog (name, description, image_url, price, category, is_active, is_limited, max_quantity, sort_order, is_upgradable, upgrade_cost)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
		RETURNING id, name, description, image_url, price, category, is_active, is_limited, max_quantity, sold_count, sort_order, COALESCE(is_upgradable, FALSE), upgrade_cost, created_at, updated_at
	`, req.Name, req.Description, req.ImageURL, req.Price, category, isActive, isLimited, req.MaxQuantity, sortOrder, isUpgradable, req.UpgradeCost).Scan(
		&g.ID, &g.Name, &g.Description, &g.ImageURL, &g.Price, &g.Category,
		&g.IsActive, &g.IsLimited, &g.MaxQuantity, &g.SoldCount, &g.SortOrder,
		&g.IsUpgradable, &g.UpgradeCost,
		&g.CreatedAt, &g.UpdatedAt,
	)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	h.invalidateGiftCache()

	c.JSON(http.StatusCreated, models.SuccessResponse(g))
}

// UpdateGift — PUT /api/v1/admin/gifts/:id (admin only)
//
// UpdateGift godoc
// @Summary      Update gift (admin)
// @Description  Update a gift in the catalog (admin only)
// @Tags         Admin
// @Accept       json
// @Produce      json
// @Param        id path string true "Gift ID"
// @Param        request body object true "Fields to update"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /admin/gifts/{id} [put]
// @Security     BearerAuth
func (h *GiftAdminHandler) UpdateGift(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if !h.isAdmin(claims.UserID) {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Admin access required"))
		return
	}

	giftID := c.Param("id")

	var req struct {
		Name         *string `json:"name"`
		Description  *string `json:"description"`
		ImageURL     *string `json:"image_url"`
		Price        *int    `json:"price"`
		Category     *string `json:"category"`
		IsActive     *bool   `json:"is_active"`
		IsLimited    *bool   `json:"is_limited"`
		MaxQuantity  *int    `json:"max_quantity"`
		SortOrder    *int    `json:"sort_order"`
		IsUpgradable *bool   `json:"is_upgradable"`
		UpgradeCost  *int    `json:"upgrade_cost"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}

	query := "UPDATE gift_catalog SET updated_at = NOW()"
	var args []interface{}
	argIndex := 1

	if req.Name != nil {
		query += ", name = $" + strconv.Itoa(argIndex)
		args = append(args, *req.Name)
		argIndex++
	}
	if req.Description != nil {
		query += ", description = $" + strconv.Itoa(argIndex)
		args = append(args, *req.Description)
		argIndex++
	}
	if req.ImageURL != nil {
		query += ", image_url = $" + strconv.Itoa(argIndex)
		args = append(args, *req.ImageURL)
		argIndex++
	}
	if req.Price != nil {
		query += ", price = $" + strconv.Itoa(argIndex)
		args = append(args, *req.Price)
		argIndex++
	}
	if req.Category != nil {
		query += ", category = $" + strconv.Itoa(argIndex)
		args = append(args, *req.Category)
		argIndex++
	}
	if req.IsActive != nil {
		query += ", is_active = $" + strconv.Itoa(argIndex)
		args = append(args, *req.IsActive)
		argIndex++
	}
	if req.IsLimited != nil {
		query += ", is_limited = $" + strconv.Itoa(argIndex)
		args = append(args, *req.IsLimited)
		argIndex++
	}
	if req.MaxQuantity != nil {
		query += ", max_quantity = $" + strconv.Itoa(argIndex)
		args = append(args, *req.MaxQuantity)
		argIndex++
	}
	if req.SortOrder != nil {
		query += ", sort_order = $" + strconv.Itoa(argIndex)
		args = append(args, *req.SortOrder)
		argIndex++
	}
	if req.IsUpgradable != nil {
		query += ", is_upgradable = $" + strconv.Itoa(argIndex)
		args = append(args, *req.IsUpgradable)
		argIndex++
	}
	if req.UpgradeCost != nil {
		query += ", upgrade_cost = $" + strconv.Itoa(argIndex)
		args = append(args, *req.UpgradeCost)
		argIndex++
	}

	query += " WHERE id = $" + strconv.Itoa(argIndex)
	args = append(args, giftID)

	_, err := h.db.Exec(query, args...)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	// Return updated gift
	var g models.GiftCatalog
	err = h.db.QueryRow(`
		SELECT id, name, description, image_url, price, category,
		       is_active, is_limited, max_quantity, sold_count, sort_order,
		       COALESCE(is_upgradable, FALSE), upgrade_cost,
		       created_at, updated_at
		FROM gift_catalog WHERE id = $1
	`, giftID).Scan(
		&g.ID, &g.Name, &g.Description, &g.ImageURL, &g.Price, &g.Category,
		&g.IsActive, &g.IsLimited, &g.MaxQuantity, &g.SoldCount, &g.SortOrder,
		&g.IsUpgradable, &g.UpgradeCost,
		&g.CreatedAt, &g.UpdatedAt,
	)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	h.invalidateGiftCache()

	c.JSON(http.StatusOK, models.SuccessResponse(g))
}

// DeleteGift — DELETE /api/v1/admin/gifts/:id (admin only, soft delete)
//
// DeleteGift godoc
// @Summary      Delete gift (admin)
// @Description  Soft-delete a gift by setting is_active=false (admin only)
// @Tags         Admin
// @Produce      json
// @Param        id path string true "Gift ID"
// @Success      200 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /admin/gifts/{id} [delete]
// @Security     BearerAuth
func (h *GiftAdminHandler) DeleteGift(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if !h.isAdmin(claims.UserID) {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Admin access required"))
		return
	}

	giftID := c.Param("id")

	_, err := h.db.Exec(`UPDATE gift_catalog SET is_active = false, updated_at = NOW() WHERE id = $1`, giftID)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	h.invalidateGiftCache()

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"ok": true}))
}

// ---- Layer CRUD ----

// ListLayers — GET /api/v1/admin/gifts/:id/layers (admin only)
// ListLayers godoc
// @Summary      List gift layers (admin)
// @Description  List all layers of a gift with usage counts (admin only)
// @Tags         Admin
// @Produce      json
// @Param        id path string true "Gift catalog ID"
// @Success      200 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /admin/gifts/{id}/layers [get]
// @Security     BearerAuth
func (h *GiftAdminHandler) ListLayers(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if !h.isAdmin(claims.UserID) {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Admin access required"))
		return
	}

	giftID := c.Param("id")

	rows, err := h.db.Query(`
		SELECT gl.id, gl.gift_catalog_id, gl.layer_type, gl.image_url,
		       COALESCE(gl.name, ''), gl.sort_order, gl.drop_chance, gl.chance_locked, gl.created_at,
		       (SELECT COUNT(*) FROM user_gifts ug WHERE (
		           ug.gift_layer_id = gl.id OR
		           ug.background_layer_id = gl.id OR
		           ug.symbol_layer_id = gl.id
		       ) AND ug.is_upgraded = TRUE)
		FROM gift_layers gl
		WHERE gl.gift_catalog_id = $1
		ORDER BY gl.layer_type, gl.sort_order, gl.created_at
	`, giftID)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer rows.Close()

	var layers []models.GiftLayer
	for rows.Next() {
		var l models.GiftLayer
		var name string
		err := rows.Scan(&l.ID, &l.GiftCatalogID, &l.LayerType, &l.ImageURL,
			&name, &l.SortOrder, &l.DropChance, &l.ChanceLocked, &l.CreatedAt, &l.UsageCount)
		if err != nil {
			continue
		}
		if name != "" {
			l.Name = &name
		}
		layers = append(layers, l)
	}

	if layers == nil {
		layers = []models.GiftLayer{}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(layers))
}

// CreateLayer — POST /api/v1/admin/gifts/:id/layers (admin only)
// CreateLayer godoc
// @Summary      Create gift layer (admin)
// @Description  Add a layer (gift/background/symbol) to a gift (admin only)
// @Tags         Admin
// @Accept       json
// @Produce      json
// @Param        id path string true "Gift catalog ID"
// @Param        request body object true "Layer data: layer_type (gift|background|symbol), image_url, optional name/sort_order"
// @Success      201 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /admin/gifts/{id}/layers [post]
// @Security     BearerAuth
func (h *GiftAdminHandler) CreateLayer(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if !h.isAdmin(claims.UserID) {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Admin access required"))
		return
	}

	giftID := c.Param("id")

	var req struct {
		LayerType string  `json:"layer_type" binding:"required"`
		ImageURL  string  `json:"image_url" binding:"required"`
		Name      *string `json:"name"`
		SortOrder *int    `json:"sort_order"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}

	// Validate layer type
	if req.LayerType != "gift" && req.LayerType != "background" && req.LayerType != "symbol" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("layer_type must be 'gift', 'background', or 'symbol'"))
		return
	}

	// Check gift exists
	var exists bool
	h.db.QueryRow("SELECT EXISTS(SELECT 1 FROM gift_catalog WHERE id = $1)", giftID).Scan(&exists)
	if !exists {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Gift not found"))
		return
	}

	sortOrder := 0
	if req.SortOrder != nil {
		sortOrder = *req.SortOrder
	}

	var l models.GiftLayer
	var nameVal string
	err := h.db.QueryRow(`
		INSERT INTO gift_layers (gift_catalog_id, layer_type, image_url, name, sort_order)
		VALUES ($1, $2, $3, $4, $5)
		RETURNING id, gift_catalog_id, layer_type, image_url, COALESCE(name, ''), sort_order, created_at
	`, giftID, req.LayerType, req.ImageURL, req.Name, sortOrder).Scan(
		&l.ID, &l.GiftCatalogID, &l.LayerType, &l.ImageURL,
		&nameVal, &l.SortOrder, &l.CreatedAt,
	)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	if nameVal != "" {
		l.Name = &nameVal
	}
	l.UsageCount = new(int)

	// New layers join the automatic pool; pinned models keep their chance and
	// only the automatic ones re-split the remainder.
	h.rebalanceLayers(giftID, req.LayerType)
	h.updateUpgradableFlag(giftID)
	h.db.QueryRow(`SELECT drop_chance, chance_locked FROM gift_layers WHERE id = $1`, l.ID).Scan(&l.DropChance, &l.ChanceLocked)
	h.invalidateGiftCache()

	c.JSON(http.StatusCreated, models.SuccessResponse(l))
}

// UpdateLayer — PUT /api/v1/admin/gifts/:id/layers/:layerId
// Renames/edits metadata of one upgrade model.
func (h *GiftAdminHandler) UpdateLayer(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if !h.isAdmin(claims.UserID) {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Admin access required"))
		return
	}

	giftID := c.Param("id")
	layerID := c.Param("layerId")

	var req struct {
		Name      *string `json:"name"`
		SortOrder *int    `json:"sort_order"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}

	sets := ""
	args := []interface{}{}
	argIndex := 1
	if req.Name != nil {
		name := strings.TrimSpace(*req.Name)
		if name == "" || len([]rune(name)) > 100 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("name must be 1..100 characters"))
			return
		}
		sets += "name = $" + strconv.Itoa(argIndex)
		args = append(args, name)
		argIndex++
	}
	if req.SortOrder != nil {
		if sets != "" {
			sets += ", "
		}
		sets += "sort_order = $" + strconv.Itoa(argIndex)
		args = append(args, *req.SortOrder)
		argIndex++
	}
	if sets == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("nothing to update"))
		return
	}
	query := "UPDATE gift_layers SET " + sets + " WHERE id = $" + strconv.Itoa(argIndex) + " AND gift_catalog_id = $" + strconv.Itoa(argIndex+1)
	args = append(args, layerID, giftID)
	res, err := h.db.Exec(query, args...)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Layer not found"))
		return
	}
	h.invalidateGiftCache()
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"ok": true}))
}

// chanceRow is one layer's probability state inside a rebalance transaction.
type chanceRow struct {
	id     string
	chance int
	locked bool
}

var errChanceOverflow = errors.New("locked chances sum exceeds 100%")

func fetchChanceRows(tx *sql.Tx, giftID, layerType string) ([]chanceRow, error) {
	rows, err := tx.Query(`
		SELECT id, drop_chance, chance_locked FROM gift_layers
		WHERE gift_catalog_id = $1 AND layer_type = $2
		ORDER BY sort_order, created_at, id
		FOR UPDATE
	`, giftID, layerType)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []chanceRow
	for rows.Next() {
		var r chanceRow
		if err := rows.Scan(&r.id, &r.chance, &r.locked); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// applyChanceDistribution splits what remains after the pinned (locked) models
// evenly across the automatic (unlocked) ones. Pinned chances are never touched.
func applyChanceDistribution(tx *sql.Tx, rows []chanceRow) error {
	lockedSum := 0
	var unlocked []string
	for _, r := range rows {
		if r.locked {
			lockedSum += r.chance
		} else {
			unlocked = append(unlocked, r.id)
		}
	}
	if lockedSum > 100 {
		return errChanceOverflow
	}
	if len(unlocked) == 0 {
		return nil
	}
	remaining := 100 - lockedSum
	base := remaining / len(unlocked)
	rem := remaining % len(unlocked)
	for i, id := range unlocked {
		share := base
		if i < rem {
			share++
		}
		if _, err := tx.Exec(`UPDATE gift_layers SET drop_chance = $1 WHERE id = $2`, share, id); err != nil {
			return err
		}
	}
	return nil
}

// rebalanceLayers redistributes drop_chance evenly across the automatic
// (unlocked) layers of one type; pinned layers keep their chance.
func (h *GiftAdminHandler) rebalanceLayers(giftID, layerType string) {
	tx, err := h.db.Begin()
	if err != nil {
		log.Printf("[Gifts] rebalance layers begin failed for %s/%s: %v", giftID, layerType, err)
		return
	}
	defer tx.Rollback()
	rows, err := fetchChanceRows(tx, giftID, layerType)
	if err != nil {
		log.Printf("[Gifts] rebalance layers query failed for %s/%s: %v", giftID, layerType, err)
		return
	}
	if err := applyChanceDistribution(tx, rows); err != nil {
		log.Printf("[Gifts] rebalance layers failed for %s/%s: %v", giftID, layerType, err)
		return
	}
	if err := tx.Commit(); err != nil {
		log.Printf("[Gifts] rebalance layers commit failed for %s/%s: %v", giftID, layerType, err)
	}
}

// UpdateLayerChance — PUT /api/v1/admin/gifts/:id/layers/:layerId/chance
// Locks the selected model at the requested chance; the remaining percent is
// split evenly between the still-automatic models (pinned ones stay intact).
// Passing {"auto": true} returns the model to the automatic pool.
func (h *GiftAdminHandler) UpdateLayerChance(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if !h.isAdmin(claims.UserID) {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Admin access required"))
		return
	}

	giftID := c.Param("id")
	layerID := c.Param("layerId")

	var req struct {
		DropChance *int  `json:"drop_chance"`
		Auto       *bool `json:"auto"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("invalid request body"))
		return
	}
	auto := req.Auto != nil && *req.Auto
	if !auto {
		if req.DropChance == nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("drop_chance is required"))
			return
		}
		if *req.DropChance < 0 || *req.DropChance > 100 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("drop_chance must be between 0 and 100"))
			return
		}
	}

	tx, err := h.db.Begin()
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer tx.Rollback()

	var layerType string
	err = tx.QueryRow(`SELECT layer_type FROM gift_layers WHERE id = $1 AND gift_catalog_id = $2 FOR UPDATE`, layerID, giftID).Scan(&layerType)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Layer not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	rows, err := fetchChanceRows(tx, giftID, layerType)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	targetIdx := -1
	for i := range rows {
		if rows[i].id == layerID {
			targetIdx = i
			break
		}
	}
	if targetIdx < 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Layer not found"))
		return
	}

	if auto {
		rows[targetIdx].locked = false
		if _, err := tx.Exec(`UPDATE gift_layers SET chance_locked = FALSE WHERE id = $1`, layerID); err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
	} else {
		rows[targetIdx].locked = true
		rows[targetIdx].chance = *req.DropChance
		if _, err := tx.Exec(`UPDATE gift_layers SET drop_chance = $1, chance_locked = TRUE WHERE id = $2`, *req.DropChance, layerID); err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
	}

	if err := applyChanceDistribution(tx, rows); err != nil {
		if errors.Is(err, errChanceOverflow) {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Сумма зафиксированных шансов не может превышать 100%"))
			return
		}
		httpx.ServerError(c, "handler error", err)
		return
	}

	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	h.invalidateGiftCache()
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"ok": true}))
}

// DeleteLayer — DELETE /api/v1/admin/gifts/:id/layers/:layerId (admin only)
// DeleteLayer godoc
// @Summary      Delete gift layer (admin)
// @Description  Delete a layer if it is not used in any upgraded gift (admin only)
// @Tags         Admin
// @Produce      json
// @Param        id path string true "Gift catalog ID"
// @Param        layerId path string true "Layer ID"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /admin/gifts/{id}/layers/{layerId} [delete]
// @Security     BearerAuth
func (h *GiftAdminHandler) DeleteLayer(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if !h.isAdmin(claims.UserID) {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Admin access required"))
		return
	}

	layerID := c.Param("layerId")

	// Verify layer exists
	var giftCatalogID, layerType string
	err := h.db.QueryRow("SELECT gift_catalog_id, layer_type FROM gift_layers WHERE id = $1", layerID).Scan(&giftCatalogID, &layerType)
	if err != nil {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Layer not found"))
		return
	}

	// Check not used in upgraded gift
	var usageCount int
	h.db.QueryRow(`
		SELECT COUNT(*) FROM user_gifts WHERE
		  (gift_layer_id = $1 OR background_layer_id = $1 OR symbol_layer_id = $1)
		  AND is_upgraded = TRUE
	`, layerID).Scan(&usageCount)
	if usageCount > 0 {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(
			fmt.Sprintf("Layer is used in %d upgraded gift(s). Delete those first or use another image.", usageCount)))
		return
	}

	_, err = h.db.Exec("DELETE FROM gift_layers WHERE id = $1", layerID)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	// Rebalance the remaining layers of the same type and refresh is_upgradable.
	h.rebalanceLayers(giftCatalogID, layerType)
	h.updateUpgradableFlag(giftCatalogID)
	h.invalidateGiftCache()

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"ok": true}))
}

// updateUpgradableFlag sets is_upgradable = true when at least one model
// (gift layer) exists; backdrops are global and symbols are disabled for now.
func (h *GiftAdminHandler) updateUpgradableFlag(giftID string) {
	var giftCount int
	h.db.QueryRow(`SELECT COUNT(*) FROM gift_layers WHERE gift_catalog_id = $1 AND layer_type = 'gift'`, giftID).Scan(&giftCount)
	isUpgradable := giftCount > 0
	h.db.Exec(`
		UPDATE gift_catalog
		SET is_upgradable = $1,
		    upgrade_cost = CASE WHEN $1 AND upgrade_cost IS NULL THEN 20 ELSE upgrade_cost END,
		    updated_at = NOW()
		WHERE id = $2
	`, isUpgradable, giftID)
}
