package handlers

import (
	"database/sql"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/activitypass"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/crud"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/metrics"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/privacy"
	profilepkg "github.com/gomo6/backend/internal/profiles"
	"github.com/gomo6/backend/internal/publicid"
	"github.com/google/uuid"
	"github.com/lib/pq"
)

// maxProfileSummaryIDs caps one batch. The frontend batches every author on a
// screen; 100 covers any realistic feed/thread page while keeping the URL under
// the usual 8 KB request-line limit (a UUID is 36 bytes).
const maxProfileSummaryIDs = 100

// ProfileSummary is the display projection behind every UserBadge/AdminBadge:
// identity fields, the public customization, and the one role-derived flag the
// UI needs. It deliberately carries no email, privacy toggles or owner-only
// columns.
//
// Roles is populated only for the viewer's own row (the header/menu needs the
// full role set). For everyone else is_admin is enough — returning a list of
// every author's roles would expose more than the badge ever shows.
type ProfileSummary struct {
	ID              string  `json:"id"`
	PublicID        *int64  `json:"public_id"`
	Username        string  `json:"username"`
	DisplayName     *string `json:"display_name"`
	AvatarURL       *string `json:"avatar_url"`
	NicknameEmojiID *string `json:"nickname_emoji_id"`
	// Flair is the short profile tagline (gated by flair_visibility).
	Flair         *string                `json:"flair,omitempty"`
	IsAdmin       bool                   `json:"is_admin"`
	IsBot         bool                   `json:"is_bot"`
	Roles         []string               `json:"roles,omitempty"`
	Customization map[string]interface{} `json:"customization"`
	// FeaturedBadge is the resolved display projection of the user's pinned
	// badge (nil when none is set or its audience hides it).
	FeaturedBadge *FeaturedBadgeSummary `json:"featured_badge,omitempty"`
	// Activity Pass badge data: the live season's level and XP progress.
	// Rendered as the circle left of the nickname everywhere (hover/tap shows
	// "level L/Count · XP/Next XP"). Zero/absent when no progress, no live
	// season, or privacy hides it.
	PassLevel      int `json:"pass_level,omitempty"`
	PassLevelCount int `json:"pass_level_count,omitempty"`
	PassLevelXP    int `json:"pass_level_xp,omitempty"`
	PassLevelSpan  int `json:"pass_level_span,omitempty"`
	// DropsBalance is the drops wallet balance, present only when the owner's
	// drops_visibility allows the viewer (or the bot/owner enabled it).
	DropsBalance *int `json:"drops_balance"`
	// NicknameGift is the single gift the owner selected to render inline next
	// to the nickname (right of the emoji and badges), gated by GiftsVisibility.
	NicknameGift *ProfileNicknameGift `json:"nickname_gift,omitempty"`
}

// ProfileNicknameGift is the compact display projection of a gift shown next
// to a nickname everywhere in the app.
type ProfileNicknameGift struct {
	ID                      string               `json:"id"`
	GiftID                  string               `json:"gift_id"`
	GiftName                *string              `json:"gift_name,omitempty"`
	GiftImageURL            *string              `json:"gift_image_url,omitempty"`
	IsUpgraded              bool                 `json:"is_upgraded"`
	GiftLayerName           *string              `json:"gift_layer_name,omitempty"`
	GiftLayerImageURL       *string              `json:"gift_layer_image_url,omitempty"`
	BackgroundLayerImageURL *string              `json:"background_layer_image_url,omitempty"`
	SymbolLayerImageURL     *string              `json:"symbol_layer_image_url,omitempty"`
	Backdrop                *models.GiftBackdrop `json:"backdrop,omitempty"`
}

// GetProfileSummaries returns the public display data for up to 100 users in
// one request. It replaces the per-author triple of
// /profiles?id=eq.… + /user_roles?user_id=eq.… + /users/:id/customization that
// every rendered badge used to issue (an HTTP N+1 measured at ~70% of the
// production request volume).
//
// ids accepts a comma-separated list of UUIDs and/or public numbers, so a
// /profile/<n> link batches exactly like a UUID author. Unknown ids are simply
// absent from the response; malformed tokens are a 400.
//
// GetProfileSummaries godoc
// @Summary      Batch profile display data
// @Description  Public profile + customization + admin flag for up to 100 users
// @Tags         Profiles
// @Produce      json
// @Param        ids query string true "Comma-separated UUIDs or public ids"
// @Success      200 {object} models.APIResponse{data=[]ProfileSummary}
// @Router       /profiles/summary [get]
func (h *ProfilesHandler) GetProfileSummaries(c *gin.Context) {
	// OptionalAuth marks a presented-but-expired/invalid credential with
	// auth_invalid. Never downgrade it to a guest summary: a guest row omits
	// is_admin/roles/pass_level, which made every inline badge blink out until
	// the client refreshed and refetched. Answer 401 so the client refreshes
	// and retries (same contract as the feed handler).
	if c.GetBool("auth_invalid") {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Token expired"))
		return
	}
	raw := strings.TrimSpace(c.Query("ids"))
	if raw == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("ids parameter required"))
		return
	}

	parts := strings.Split(raw, ",")
	if len(parts) > maxProfileSummaryIDs {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("too many ids (max 100)"))
		return
	}

	uuids := make([]string, 0, len(parts))
	publicIDs := make([]int64, 0, len(parts))
	seenUUID := make(map[string]struct{}, len(parts))
	seenPublic := make(map[int64]struct{}, len(parts))

	for _, part := range parts {
		token := strings.TrimSpace(part)
		if token == "" {
			continue
		}
		if parsed, err := uuid.Parse(token); err == nil {
			normalized := parsed.String()
			if _, dup := seenUUID[normalized]; !dup {
				seenUUID[normalized] = struct{}{}
				uuids = append(uuids, normalized)
			}
			continue
		}
		if n, ok := publicid.Parse(token); ok {
			if _, dup := seenPublic[n]; !dup {
				seenPublic[n] = struct{}{}
				publicIDs = append(publicIDs, n)
			}
			continue
		}
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user id: "+token))
		return
	}

	if len(uuids) == 0 && len(publicIDs) == 0 {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("ids parameter required"))
		return
	}

	rows, err := h.db.Query(`
		SELECT u.id::text, u.public_id, u.username, u.display_name, u.avatar_url, u.nickname_emoji_id, u.flair,
		       COALESCE(u.drops, 0) AS drops,
		       EXISTS(SELECT 1 FROM bots b WHERE b.user_id = u.id AND b.is_active = true) AS is_bot
		FROM users u
		WHERE u.id = ANY($1::uuid[]) OR u.public_id = ANY($2::bigint[])
		LIMIT $3`,
		pq.Array(uuids), pq.Array(publicIDs), maxProfileSummaryIDs)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer rows.Close()

	summaries := make([]ProfileSummary, 0, len(uuids)+len(publicIDs))
	resolvedIDs := make([]string, 0, len(uuids)+len(publicIDs))
	for rows.Next() {
		var s ProfileSummary
		var publicID sql.NullInt64
		var drops sql.NullInt64
		var displayName, avatarURL, nicknameEmojiID, flair sql.NullString
		if err := rows.Scan(&s.ID, &publicID, &s.Username, &displayName, &avatarURL, &nicknameEmojiID, &flair, &drops, &s.IsBot); err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		if drops.Valid {
			v := int(drops.Int64)
			s.DropsBalance = &v
		}
		if publicID.Valid {
			v := publicID.Int64
			s.PublicID = &v
		}
		if displayName.Valid {
			v := displayName.String
			s.DisplayName = &v
		}
		if avatarURL.Valid {
			v := avatarURL.String
			s.AvatarURL = &v
		}
		if nicknameEmojiID.Valid {
			v := nicknameEmojiID.String
			s.NicknameEmojiID = &v
		}
		if flair.Valid {
			v := flair.String
			s.Flair = &v
		}
		summaries = append(summaries, s)
		resolvedIDs = append(resolvedIDs, s.ID)
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	// The caller may have mixed UUIDs and public numbers, and a private profile
	// can hide its avatar. Resolve visibility in one batch (the same helper
	// GetProfiles uses) rather than leaking a hidden avatar through the badge.
	var viewerID string
	if claims, exists := c.Get("claims"); exists {
		if uc, ok := claims.(*auth.Claims); ok {
			viewerID = uc.UserID
		}
	}

	visibility, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, resolvedIDs)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	for i := range summaries {
		vis, ok := visibility[summaries[i].ID]
		if !ok {
			continue
		}
		if vis.AnonymousFor(viewerID, summaries[i].ID) {
			summaries[i].Username = "anon"
			summaries[i].DisplayName = nil
			summaries[i].AvatarURL = nil
			summaries[i].NicknameEmojiID = nil
			summaries[i].Flair = nil
			summaries[i].PublicID = nil
			summaries[i].IsAdmin = false
			summaries[i].IsBot = false
			summaries[i].Roles = nil
			continue
		}
		summaries[i].AvatarURL = vis.AvatarFor(viewerID, summaries[i].ID, summaries[i].AvatarURL)
		if vis.Blocked || !vis.AllowsFor(vis.Config.BadgesVisibility, viewerID, summaries[i].ID) {
			summaries[i].NicknameEmojiID = nil
		}
		// A blocked profile is an empty shell. A profile the viewer may not
		// open loses its appearance too (but keeps the bare identity badge).
		if vis.Blocked || !vis.AllowsFor(vis.Config.ProfileVisibility, viewerID, summaries[i].ID) {
			summaries[i].IsAdmin = false
			summaries[i].Roles = nil
		}
		if vis.Blocked || !vis.AllowsFor(vis.Config.FlairVisibility, viewerID, summaries[i].ID) {
			summaries[i].Flair = nil
		}
	}

	// Drops balance is private by default: only expose it to viewers allowed by
	// the owner's drops_visibility (or a bot's profile toggle). Blocked and
	// anonymous profiles never leak it.
	for i := range summaries {
		id := summaries[i].ID
		vis := visibility[id]
		if vis.Blocked || vis.AnonymousFor(viewerID, id) || !vis.ShowDropsBalance {
			summaries[i].DropsBalance = nil
		}
	}

	// Activity Pass level for the live season. Best-effort: a failure here
	// must never take down the whole badge batch (every surface degrades to
	// "no level circle").
	if len(resolvedIDs) > 0 {
		if levelRows, err := h.db.Query(`
			SELECT p.user_id::text, p.xp, s.config
			FROM pass_progress p
			JOIN pass_seasons s ON s.id = p.season_id
			WHERE p.user_id = ANY($1::uuid[])
			  AND s.starts_at <= NOW() AND s.ends_at > NOW()`, pq.Array(resolvedIDs)); err == nil {
			type passBadge struct {
				level, count, levelXP, span int
			}
			levels := make(map[string]passBadge, len(resolvedIDs))
			var cfg activitypass.Config
			haveCfg := false
			for levelRows.Next() {
				var uid string
				var xp int
				var raw []byte
				if err := levelRows.Scan(&uid, &xp, &raw); err != nil {
					continue
				}
				parsed, perr := activitypass.ParseConfig(raw)
				if perr != nil {
					continue
				}
				cfg = parsed
				haveCfg = true
				pr := cfg.Progress(xp)
				if pr.Level <= 0 {
					continue
				}
				levels[uid] = passBadge{level: pr.Level, count: pr.LevelCount, levelXP: pr.LevelXP, span: pr.LevelSpan}
			}
			levelRows.Close()
			if haveCfg {
				for i := range summaries {
					b, ok := levels[summaries[i].ID]
					if !ok {
						continue
					}
					id := summaries[i].ID
					vis := visibility[id]
					if vis.AnonymousFor(viewerID, id) || vis.Blocked ||
						!vis.Config.ShowPassLevel ||
						!vis.AllowsFor(vis.Config.ProfileVisibility, viewerID, id) {
						continue
					}
					summaries[i].PassLevel = b.level
					summaries[i].PassLevelCount = b.count
					summaries[i].PassLevelXP = b.levelXP
					summaries[i].PassLevelSpan = b.span
				}
			}
		}
	}

	// Guests see no admin badge today (the old per-user roles request was
	// skipped for them), so skip the query entirely and leave is_admin=false.
	if viewerID != "" && len(resolvedIDs) > 0 {
		rolesByUser := make(map[string][]string, len(resolvedIDs))
		roleRows, err := h.db.Query(
			`SELECT user_id::text, role FROM user_roles WHERE user_id = ANY($1::uuid[])`,
			pq.Array(resolvedIDs),
		)
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		for roleRows.Next() {
			var uid, role string
			if err := roleRows.Scan(&uid, &role); err != nil {
				roleRows.Close()
				httpx.ServerError(c, "handler error", err)
				return
			}
			rolesByUser[uid] = append(rolesByUser[uid], role)
		}
		if err := roleRows.Err(); err != nil {
			roleRows.Close()
			httpx.ServerError(c, "handler error", err)
			return
		}
		roleRows.Close()

		for i := range summaries {
			roles := rolesByUser[summaries[i].ID]
			for _, role := range roles {
				if role == "admin" {
					summaries[i].IsAdmin = true
					break
				}
			}
			// Only the viewer may learn their own full role set; everyone else
			// gets the boolean the badge needs.
			if summaries[i].ID == viewerID {
				summaries[i].Roles = roles
			}
		}
	}

	if len(resolvedIDs) > 0 {
		customizationByUser, err := h.loadPublicCustomizations(resolvedIDs)
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		for i := range summaries {
			custom := customizationByUser[summaries[i].ID]
			vis := visibility[summaries[i].ID]
			id := summaries[i].ID
			if vis.Blocked || vis.AnonymousFor(viewerID, id) {
				// A blocked/anonymous profile is an empty shell: no appearance.
				custom = map[string]interface{}{}
			} else if custom != nil {
				// Each appearance field follows its own v2 audience; a
				// friends-only profile does not wipe a banner/theme/badge that
				// was explicitly opened to everyone.
				applyCustomizationAudience(custom, vis, viewerID, id)
			}
			summaries[i].Customization = custom
		}
	}

	// Resolve the pinned badge into a render-ready summary in the same batch,
	// so every inline UserBadge can draw it without a second achievements
	// request. Privacy was already applied above: a hidden badge ref was
	// deleted from the customization map and therefore never reaches here.
	badgeRefs := make(map[string]string)
	for i := range summaries {
		if summaries[i].Customization == nil {
			continue
		}
		if ref, ok := summaries[i].Customization["featured_badge"].(string); ok && strings.TrimSpace(ref) != "" {
			badgeRefs[summaries[i].ID] = strings.TrimSpace(ref)
		}
	}
	if len(badgeRefs) > 0 {
		resolvedBadges, err := h.resolveFeaturedBadges(badgeRefs)
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		for i := range summaries {
			if badge := resolvedBadges[summaries[i].ID]; badge != nil {
				summaries[i].FeaturedBadge = badge
			}
		}
	}

	// Nickname gift: one gift the owner selected to render inline next to the
	// nickname. Fetched in one batch query and gated by the same GiftsVisibility
	// audience as the profile gifts tab.
	if len(resolvedIDs) > 0 {
		nicknameGifts, err := h.loadNicknameGifts(resolvedIDs)
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		for i := range summaries {
			id := summaries[i].ID
			gift, ok := nicknameGifts[id]
			if !ok {
				continue
			}
			vis := visibility[id]
			if vis.Blocked || vis.AnonymousFor(viewerID, id) {
				continue
			}
			if !vis.AllowsFor(vis.Config.GiftsVisibility, viewerID, id) {
				continue
			}
			summaries[i].NicknameGift = gift
		}
	}

	metrics.App.ProfileSummaryRequested(len(summaries))
	c.JSON(http.StatusOK, models.SuccessResponse(summaries))
}

// loadNicknameGifts reads the selected nickname gift for a batch of users in
// one query. Returns a map keyed by recipient user id.
func (h *ProfilesHandler) loadNicknameGifts(userIDs []string) (map[string]*ProfileNicknameGift, error) {
	rows, err := h.db.Query(`
		SELECT ug.recipient_id::text, ug.id::text, ug.gift_id::text,
		       gc.name, gc.image_url,
		       COALESCE(ug.is_upgraded, FALSE),
		       gl.name, gl.image_url,
		       bgl.image_url, sl.image_url,
		       ug.backdrop_id::text, gb.name, gb.center_color, gb.edge_color, gb.pattern_color, gb.text_color, gb.weight
		FROM user_gifts ug
		JOIN gift_catalog gc ON gc.id = ug.gift_id
		LEFT JOIN gift_layers gl ON gl.id = ug.gift_layer_id
		LEFT JOIN gift_layers bgl ON bgl.id = ug.background_layer_id
		LEFT JOIN gift_layers sl ON sl.id = ug.symbol_layer_id
		LEFT JOIN gift_backdrops gb ON gb.id = ug.backdrop_id
		WHERE ug.recipient_id = ANY($1::uuid[]) AND COALESCE(ug.in_nickname, FALSE) = TRUE
		ORDER BY ug.created_at DESC
	`, pq.Array(userIDs))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	toPtr := func(ns sql.NullString) *string {
		if !ns.Valid {
			return nil
		}
		v := ns.String
		return &v
	}

	result := make(map[string]*ProfileNicknameGift)
	for rows.Next() {
		var recipientID string
		var g ProfileNicknameGift
		var giftName, giftImageURL sql.NullString
		var giftLayerName, giftLayerURL, bgLayerURL, symLayerURL sql.NullString
		var backdropID, bdName, bdCenter, bdEdge, bdPattern, bdText sql.NullString
		var bdWeight sql.NullInt64
		if err := rows.Scan(
			&recipientID, &g.ID, &g.GiftID,
			&giftName, &giftImageURL,
			&g.IsUpgraded,
			&giftLayerName, &giftLayerURL,
			&bgLayerURL, &symLayerURL,
			&backdropID, &bdName, &bdCenter, &bdEdge, &bdPattern, &bdText, &bdWeight,
		); err != nil {
			return nil, err
		}
		g.GiftName = toPtr(giftName)
		g.GiftImageURL = toPtr(giftImageURL)
		g.GiftLayerName = toPtr(giftLayerName)
		g.GiftLayerImageURL = toPtr(giftLayerURL)
		g.BackgroundLayerImageURL = toPtr(bgLayerURL)
		g.SymbolLayerImageURL = toPtr(symLayerURL)
		if bdName.Valid {
			g.Backdrop = &models.GiftBackdrop{
				ID:           backdropID.String,
				Name:         bdName.String,
				CenterColor:  bdCenter.String,
				EdgeColor:    bdEdge.String,
				PatternColor: bdPattern.String,
				TextColor:    bdText.String,
				Weight:       int(bdWeight.Int64),
			}
		}
		if _, exists := result[recipientID]; !exists {
			giftCopy := g
			result[recipientID] = &giftCopy
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return result, nil
}

// loadPublicCustomizations reads and sanitizes the public display columns for a
// batch of users in one query. Sanitization is the same path GetUserCustomization
// uses, so a legacy row with hostile CSS is neutralized identically here.
func (h *ProfilesHandler) loadPublicCustomizations(userIDs []string) (map[string]map[string]interface{}, error) {
	rows, err := h.db.Query(
		`SELECT user_id::text, `+publicCustomizationColumns+`
		 FROM profile_customization WHERE user_id = ANY($1::uuid[])`,
		pq.Array(userIDs),
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	result := make(map[string]map[string]interface{}, len(userIDs))
	for rows.Next() {
		row, err := crud.ScanRowToMap(rows)
		if err != nil {
			return nil, err
		}
		uid, _ := row["user_id"].(string)
		delete(row, "user_id")
		profilepkg.SanitizeProfileCustomizationRow(row)
		if uid != "" {
			result[uid] = row
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return result, nil
}
