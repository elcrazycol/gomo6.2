package handlers

import (
	"encoding/json"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/crud"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/privacy"
	profilepkg "github.com/gomo6/backend/internal/profiles"
	"github.com/google/uuid"
)

// publicCustomizationColumns is the display subset of profile_customization:
// the fields every viewer needs to render this user's nickname style, badge and
// profile background. Owner-only columns are deliberately absent — custom_css
// and language are settings, not appearance, and nothing outside the owner's own
// screens ever reads them.
const publicCustomizationColumns = `username_css, flair_css, profile_badge_text, profile_badge_css,
	background_url, background_variant, background_color, card_background,
	text_color, theme_color, theme_enabled, theme_tokens, font_family,
	font_size, layout_type, qr_color, qr_emoji_id, featured_badge`

// applyCustomizationAudience removes every appearance field whose own v2
// audience denies the viewer. Shared by GetUserCustomization and the batched
// ProfileSummary response so the two filtering lists can never drift apart.
func applyCustomizationAudience(row map[string]interface{}, vis privacy.ProfileVisibility, viewerID, userID string) {
	if row == nil {
		return
	}
	if !vis.AllowsFor(vis.Config.BannerVisibility, viewerID, userID) {
		delete(row, "background_url")
		delete(row, "background_variant")
	}
	if !vis.AllowsFor(vis.Config.BadgesVisibility, viewerID, userID) {
		delete(row, "profile_badge_text")
		delete(row, "profile_badge_css")
		delete(row, "featured_badge")
		delete(row, "username_css")
	}
	if !vis.AllowsFor(vis.Config.FlairVisibility, viewerID, userID) {
		delete(row, "flair_css")
	}
	if !vis.AllowsFor(vis.Config.ThemeVisibility, viewerID, userID) {
		delete(row, "theme_enabled")
		delete(row, "theme_tokens")
		delete(row, "background_color")
		delete(row, "card_background")
		delete(row, "text_color")
		delete(row, "theme_color")
		delete(row, "font_family")
		delete(row, "font_size")
		delete(row, "layout_type")
		delete(row, "qr_color")
		delete(row, "qr_emoji_id")
	}
}

// GetUserCustomization returns the public (display) part of a user's profile
// customization: nickname CSS, badge, and the profile appearance tokens.
//
// Public by design — a guest must be able to render another user's nickname
// styling, and the generic /profile_customization endpoint cannot serve it
// because TableMeta.UserScopedRead forces every read to the caller's own
// user_id. That scoping is why a foreign viewer always received an empty row and
// never saw anyone else's nickname colour (the same gap /users/:id/privacy
// closes for the viewer-scoped privacy_settings table).
//
// User-supplied CSS is run through the same profiles.SanitizeProfileCustomizationRow
// the owner's own read path uses, so a visitor can never be served more than the
// owner sees, and rows written before the write-path sanitizer existed come out
// neutralized.
func (h *ProfilesHandler) GetUserCustomization(c *gin.Context) {
	userID := c.Param("id")
	if userID == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("user_id required"))
		return
	}
	if _, err := uuid.Parse(userID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user_id"))
		return
	}

	// A block held by the profile owner erases the whole appearance: the badge,
	// nickname styling and especially the background image must not leak to the
	// blocked viewer. Answered as "nothing customized" (the same null payload the
	// frontend already handles), not as an error.
	var viewerID string
	if claims, exists := c.Get("claims"); exists {
		if uc, ok := claims.(*auth.Claims); ok && uc != nil {
			viewerID = uc.UserID
		}
	}
	visibility, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, []string{userID})
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	vis := visibility[userID]
	if vis.Blocked || vis.AnonymousFor(viewerID, userID) {
		// A blocked or anonymous account has no public appearance.
		c.JSON(http.StatusOK, models.SuccessResponse(json.RawMessage("null")))
		return
	}
	// Each appearance field follows its own v2 audience — a friends-only
	// profile does not hide a banner/theme/badge set to everyone. If none of
	// the appearance groups is allowed there is nothing to return.
	if !vis.AllowsFor(vis.Config.BannerVisibility, viewerID, userID) &&
		!vis.AllowsFor(vis.Config.BadgesVisibility, viewerID, userID) &&
		!vis.AllowsFor(vis.Config.ThemeVisibility, viewerID, userID) &&
		!vis.AllowsFor(vis.Config.FlairVisibility, viewerID, userID) {
		c.JSON(http.StatusOK, models.SuccessResponse(json.RawMessage("null")))
		return
	}

	rows, err := h.db.Query(
		`SELECT `+publicCustomizationColumns+` FROM profile_customization WHERE user_id = $1`,
		userID,
	)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer rows.Close()

	if !rows.Next() {
		// No row: the user never customized anything. 200 + an explicit null
		// payload matches what the owner-scoped single-row read returned for
		// "nothing saved" (json.RawMessage because APIResponse.Data is
		// omitempty and would otherwise drop the key entirely), so the
		// frontend renders the neutral defaults with no special case.
		c.JSON(http.StatusOK, models.SuccessResponse(json.RawMessage("null")))
		return
	}

	row, err := crud.ScanRowToMap(rows)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	profilepkg.SanitizeProfileCustomizationRow(row)
	// The public appearance is granular now: the banner, badge, theme, flair
	// each follow their own audience. The owner always passes.
	applyCustomizationAudience(row, vis, viewerID, userID)

	c.JSON(http.StatusOK, models.SuccessResponse(row))
}
