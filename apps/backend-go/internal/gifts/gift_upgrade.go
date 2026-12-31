package gifts

import (
	"database/sql"
	"errors"
	"log"
	"math/rand"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/achievements"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/google/uuid"
)

// UpgradeGift upgrades a static gift to a unique layered combination.
// POST /api/v1/gifts/:giftRecordID/upgrade (protected)
// UpgradeGift godoc
// @Summary      Upgrade gift
// @Description  Upgrade a static gift into a unique layered combination (costs drops)
// @Tags         Gifts
// @Produce      json
// @Param        giftRecordID path string true "User gift record ID"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      401 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /gifts/{giftRecordID}/upgrade [post]
// @Security     BearerAuth
func (h *GiftsHandler) UpgradeGift(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	giftRecordID := c.Param("giftRecordID")

	// Validate UUID
	if _, err := uuid.Parse(giftRecordID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid gift record ID"))
		return
	}

	resp, err := h.performGiftUpgrade(claims.UserID, giftRecordID)
	if err != nil {
		var uf *upgradeFailure
		if errors.As(err, &uf) {
			c.JSON(uf.status, models.ErrorResponse(uf.msg))
		} else {
			c.JSON(http.StatusInternalServerError, models.ErrorResponse("Failed to upgrade gift"))
		}
		return
	}

	// Invalidate caches
	if h.redis != nil {
		cache.InvalidateByPattern(h.redis, "data:/api/v1/user_gifts*")
		cache.InvalidateByPattern(h.redis, "data:/api/v1/gift_catalog*")
	}
	// The upgrade deducts drops and changes the gift record: refresh open
	// wallet/profile/gift views in realtime.
	h.notifyProfileChanged(claims.UserID)

	c.JSON(http.StatusOK, models.SuccessResponse(resp))
}

// upgradeFailure carries the HTTP-facing error class produced inside the
// upgrade transaction so the handler can map it onto a status. Client-class
// failures (missing/foreign gift, already upgraded, insufficient drops) keep
// their original status codes exactly.
type upgradeFailure struct {
	status int
	msg    string
}

func (e *upgradeFailure) Error() string { return e.msg }

// performGiftUpgrade runs the whole upgrade inside a transaction: ownership
// and upgradeability checks, atomic drops deduction, random layered pick and
// ledger recording. Extracted from UpgradeGift so the handler stays thin and
// the transactional core is a separable unit.
func (h *GiftsHandler) performGiftUpgrade(userID, giftRecordID string) (*models.GiftUpgradeResponse, error) {
	tx, err := h.db.Begin()
	if err != nil {
		return nil, &upgradeFailure{http.StatusInternalServerError, "Transaction error"}
	}
	defer tx.Rollback()

	// Verify ownership, check not already upgraded, and get gift catalog info
	var giftCatalogID string
	var upgradeCost int
	var alreadyUpgraded bool
	err = tx.QueryRow(`
		SELECT gc.id, gc.upgrade_cost, ug.is_upgraded
		FROM user_gifts ug
		JOIN gift_catalog gc ON gc.id = ug.gift_id
		WHERE ug.id = $1 AND ug.recipient_id = $2
		FOR UPDATE OF ug
	`, giftRecordID, userID).Scan(&giftCatalogID, &upgradeCost, &alreadyUpgraded)
	if err == sql.ErrNoRows {
		return nil, &upgradeFailure{http.StatusNotFound, "Gift not found or not yours"}
	}
	if err != nil {
		return nil, &upgradeFailure{http.StatusInternalServerError, "Failed to check gift"}
	}

	if alreadyUpgraded {
		return nil, &upgradeFailure{http.StatusBadRequest, "Gift already upgraded"}
	}

	if upgradeCost <= 0 {
		return nil, &upgradeFailure{http.StatusBadRequest, "This gift cannot be upgraded"}
	}

	// An upgrade only needs at least one model (gift layer); the backdrop comes
	// from the global palette set. Symbols/background layers are not used.
	var hasModel bool
	if err := tx.QueryRow(`
		SELECT EXISTS(SELECT 1 FROM gift_layers WHERE gift_catalog_id = $1 AND layer_type = 'gift')
	`, giftCatalogID).Scan(&hasModel); err != nil {
		return nil, &upgradeFailure{http.StatusInternalServerError, "Failed to check models"}
	}
	if !hasModel {
		return nil, &upgradeFailure{http.StatusBadRequest, "Gift has no upgrade models configured"}
	}

	// Deduct drops atomically
	result, err := tx.Exec(`
		UPDATE users SET drops = drops - $1
		WHERE id = $2 AND drops >= $1
	`, upgradeCost, userID)
	if err != nil {
		return nil, &upgradeFailure{http.StatusInternalServerError, "Failed to deduct drops"}
	}
	affected, _ := result.RowsAffected()
	if affected == 0 {
		return nil, &upgradeFailure{http.StatusBadRequest, "Insufficient drops"}
	}

	// Get new balance
	var balanceAfter int
	err = tx.QueryRow("SELECT COALESCE(drops, 0) FROM users WHERE id = $1", userID).Scan(&balanceAfter)
	if err != nil {
		return nil, &upgradeFailure{http.StatusInternalServerError, "Failed to get balance"}
	}

	model, err := pickWeightedModel(tx, giftCatalogID)
	if err != nil {
		return nil, err
	}
	backdrop, err := pickWeightedBackdrop(tx)
	if err != nil {
		return nil, err
	}

	now := time.Now()

	// Update the user_gifts record: model + backdrop only. Legacy background and
	// symbol layer columns are cleared (symbols are disabled for now).
	_, err = tx.Exec(`
		UPDATE user_gifts
		SET is_upgraded = TRUE,
		    gift_layer_id = $1,
		    background_layer_id = NULL,
		    backdrop_id = $2,
		    symbol_layer_id = NULL,
		    upgraded_at = $3
		WHERE id = $4
	`, model.id, backdrop.ID, now, giftRecordID)
	if err != nil {
		return nil, &upgradeFailure{http.StatusInternalServerError, "Failed to save upgrade"}
	}

	// Record drops transaction
	_, err = tx.Exec(`
		INSERT INTO drops_transactions (user_id, type, amount, balance_after, reference_id, reference_type, description)
		VALUES ($1, 'gift_upgrade', 0 - $2, $3, $4::uuid, 'gift_upgrade', $5)
	`, userID, upgradeCost, balanceAfter, giftRecordID,
		"Upgraded gift to unique combination")
	if err != nil {
		log.Printf("[GiftUpgrade] record transaction error: %v", err)
		// Non-fatal: gift is already upgraded
	}

	if err := tx.Commit(); err != nil {
		return nil, &upgradeFailure{http.StatusInternalServerError, "Failed to complete upgrade"}
	}

	achievements.EmitAchievement(h.achEngine, userID, achievements.EventGiftUpgraded)

	return &models.GiftUpgradeResponse{
		GiftRecordID:      giftRecordID,
		GiftLayerID:       model.id,
		GiftLayerName:     model.name,
		GiftLayerChance:   model.chance,
		GiftLayerImageURL: model.imageURL,
		Backdrop:          backdrop,
		UpgradedAt:        now.Format(time.RFC3339Nano),
	}, nil
}

// pickWeightedModel rolls one upgrade model (gift layer) of the catalog item
// using its configured drop_chance. A single model (or all-zero weights)
// falls back to uniform picking.
func pickWeightedModel(tx *sql.Tx, giftCatalogID string) (layerPick, error) {
	rows, err := tx.Query(`
		SELECT id, COALESCE(name, ''), image_url, drop_chance
		FROM gift_layers
		WHERE gift_catalog_id = $1 AND layer_type = 'gift'
		ORDER BY sort_order, created_at, id
	`, giftCatalogID)
	if err != nil {
		return layerPick{}, &upgradeFailure{http.StatusInternalServerError, "Failed to load models"}
	}
	type modelRow struct {
		id     string
		name   string
		url    string
		weight int
	}
	var list []modelRow
	total := 0
	for rows.Next() {
		var m modelRow
		if err := rows.Scan(&m.id, &m.name, &m.url, &m.weight); err != nil {
			rows.Close()
			return layerPick{}, &upgradeFailure{http.StatusInternalServerError, "Failed to load models"}
		}
		list = append(list, m)
		if m.weight > 0 {
			total += m.weight
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return layerPick{}, &upgradeFailure{http.StatusInternalServerError, "Failed to load models"}
	}
	rows.Close()
	if len(list) == 0 {
		return layerPick{}, &upgradeFailure{http.StatusBadRequest, "Gift has no upgrade models configured"}
	}
	if total <= 0 {
		// No weights configured: uniform fallback.
		pick := list[rand.Intn(len(list))]
		chance := 100 / len(list)
		return layerPick{id: pick.id, name: pick.name, imageURL: pick.url, chance: chance}, nil
	}
	roll := rand.Intn(total)
	for _, m := range list {
		if m.weight <= 0 {
			continue
		}
		roll -= m.weight
		if roll < 0 {
			return layerPick{id: m.id, name: m.name, imageURL: m.url, chance: m.weight}, nil
		}
	}
	last := list[len(list)-1]
	return layerPick{id: last.id, name: last.name, imageURL: last.url, chance: last.weight}, nil
}

// pickWeightedBackdrop rolls one active backdrop palette by its drop weight.
func pickWeightedBackdrop(tx *sql.Tx) (*models.GiftBackdrop, error) {
	rows, err := tx.Query(`
		SELECT id, name, center_color, edge_color, pattern_color, text_color, weight
		FROM gift_backdrops
		WHERE is_active = TRUE AND weight > 0
		ORDER BY sort_order, name
	`)
	if err != nil {
		return nil, &upgradeFailure{http.StatusInternalServerError, "Failed to load backdrops"}
	}
	defer rows.Close()

	var list []models.GiftBackdrop
	total := 0
	for rows.Next() {
		var b models.GiftBackdrop
		if err := rows.Scan(&b.ID, &b.Name, &b.CenterColor, &b.EdgeColor, &b.PatternColor, &b.TextColor, &b.Weight); err != nil {
			return nil, &upgradeFailure{http.StatusInternalServerError, "Failed to load backdrops"}
		}
		list = append(list, b)
		total += b.Weight
	}
	if err := rows.Err(); err != nil {
		return nil, &upgradeFailure{http.StatusInternalServerError, "Failed to load backdrops"}
	}
	if len(list) == 0 || total <= 0 {
		return nil, &upgradeFailure{http.StatusBadRequest, "No backdrops configured"}
	}
	roll := rand.Intn(total)
	for i := range list {
		roll -= list[i].Weight
		if roll < 0 {
			chosen := list[i]
			return &chosen, nil
		}
	}
	chosen := list[len(list)-1]
	return &chosen, nil
}

// layerPick is one randomly chosen layer for a catalog entry.
type layerPick struct {
	id       string
	name     string
	imageURL string
	chance   int
}
