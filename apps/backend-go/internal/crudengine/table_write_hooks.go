package crudengine

// ─── Table Write Hooks ──────────────────────────────────────────────────────
//
// Per-table write behavior referenced from the table registry
// (table_registry.go) via TableMeta.PrepareBody, TableMeta.BuildUpsert,
// TableMeta.AfterWrite and TableMeta.SoftDeleteSQL — the last block of
// per-table branch logic that used to live inline in handlePost / handlePut /
// handleDelete. The dispatchers in crud.go are now a pure template over the
// registry: pre-write body guards, the upsert statement shape, post-write
// side effects (wall notifications, WebSocket broadcasts, unified profile
// stats, dependent caches) and the delete semantics are all declared on the
// table entry, so adding a table cannot leave a hidden branch in the engine.
//
// The wall-table hooks (afterWallPostWrite, prepareWallPostBody,
// upsertProfileWallPostLikes, …) are delegated to the wall domain service via
// wall_bridge.go and are no longer implemented here.
//
// Hooks must be nil-safe: h.redis / h.hub / h.achEngine may be nil in tests and
// in degraded deployments; every optional interaction is guarded.

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/crud"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/profiles"
)

// ─── PrepareBody hooks ──────────────────────────────────────────────────────

// prepareCustomEmojisBody validates emoji assets and triggers on both POST and
// PUT, and requires the target pack to be owned by the caller on POST as well
// as whenever a PUT moves the emoji to another pack (the generic surface
// otherwise accepts any valid UUID/pack_id from the client).
func prepareCustomEmojisBody(h *Engine, c *gin.Context, tableName, method string, data map[string]interface{}) bool {
	uid := httpx.AuthenticatedUserID(c)
	if err := crud.ValidateCustomEmojiTriggers(data); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return false
	}
	if name, ok := data["name"]; ok && name != nil {
		nameString, isString := name.(string)
		if !isString || strings.TrimSpace(nameString) == "" {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("name is required"))
			return false
		}
		nameString = strings.TrimSpace(nameString)
		if len([]rune(nameString)) > 200 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("name is too long"))
			return false
		}
		data["name"] = nameString
	} else if method == "POST" {
		data["name"] = "custom emoji"
	}
	if raw, ok := data["image_url"]; ok {
		imageURL, isString := raw.(string)
		if raw == nil || (isString && strings.TrimSpace(imageURL) == "") {
			// Empty/null on update is not a usable asset — strip it so the DB
			// NOT NULL constraint cannot turn into a 500.
			delete(data, "image_url")
		}
	}
	if method == "POST" {
		if _, hasImage := data["image_url"]; !hasImage {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("image_url is required"))
			return false
		}
	}
	if err := crud.ValidateCustomEmojiAsset(data, uid); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return false
	}
	hasPackField := false
	if _, ok := data["pack_id"]; ok {
		hasPackField = true
	}
	if method == "POST" || hasPackField {
		packID, _ := data["pack_id"].(string)
		if uid == "" || strings.TrimSpace(packID) == "" {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("pack_id is required"))
			return false
		}
		if !ownsEmojiPack(h, c, packID, uid) {
			c.JSON(http.StatusForbidden, models.ErrorResponse("You can only edit your own emoji pack"))
			return false
		}
	}
	return true
}

func ownsEmojiPack(h *Engine, c *gin.Context, packID, userID string) bool {
	if h.db == nil {
		return false
	}
	var ownsPack bool
	if err := h.db.QueryRowContext(c.Request.Context(),
		"SELECT EXISTS(SELECT 1 FROM emoji_packs WHERE id = $1 AND author_id = $2)",
		packID, userID).Scan(&ownsPack); err != nil {
		return false
	}
	return ownsPack
}

// prepareStickersBody validates sticker rows on POST/PUT and enforces pack
// ownership whenever the pack_id is set or changed.
func prepareStickersBody(h *Engine, c *gin.Context, tableName, method string, data map[string]interface{}) bool {
	uid := httpx.AuthenticatedUserID(c)
	if name, ok := data["name"]; ok && name != nil {
		nameString, isString := name.(string)
		if !isString || strings.TrimSpace(nameString) == "" {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("name is required"))
			return false
		}
		nameString = strings.TrimSpace(nameString)
		if len([]rune(nameString)) > 200 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("name is too long"))
			return false
		}
		data["name"] = nameString
	} else if method == "POST" {
		data["name"] = "sticker"
	}
	if raw, ok := data["image_url"]; ok {
		imageURL, isString := raw.(string)
		if raw == nil || (isString && strings.TrimSpace(imageURL) == "") {
			delete(data, "image_url")
		}
	}
	if method == "POST" {
		if _, hasImage := data["image_url"]; !hasImage {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("image_url is required"))
			return false
		}
	}
	if err := crud.ValidateCustomEmojiAsset(data, uid); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return false
	}
	hasPackField := false
	if _, ok := data["pack_id"]; ok {
		hasPackField = true
	}
	if method == "POST" || hasPackField {
		packID, _ := data["pack_id"].(string)
		if uid == "" || strings.TrimSpace(packID) == "" {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("pack_id is required"))
			return false
		}
		if !ownsStickerPack(h, c, packID, uid) {
			c.JSON(http.StatusForbidden, models.ErrorResponse("You can only edit your own sticker pack"))
			return false
		}
	}
	return true
}

func ownsStickerPack(h *Engine, c *gin.Context, packID, userID string) bool {
	if h.db == nil {
		return false
	}
	var ownsPack bool
	if err := h.db.QueryRowContext(c.Request.Context(),
		"SELECT EXISTS(SELECT 1 FROM sticker_packs WHERE id = $1 AND author_id = $2)",
		packID, userID).Scan(&ownsPack); err != nil {
		return false
	}
	return ownsPack
}

// prepareEmojiPacksBody forces the author of a new emoji pack to the
// authenticated user, and validates/normalizes the pack metadata: names are
// trimmed and bounded, slugs are lowercased/sanitized (auto-generated when a
// non-Latin name slugifies to nothing), descriptions are bounded, and icon_url
// must live in the caller's own emoji storage.
func prepareEmojiPacksBody(h *Engine, c *gin.Context, tableName, method string, data map[string]interface{}) bool {
	uid := httpx.AuthenticatedUserID(c)
	if uid == "" {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Not authenticated"))
		return false
	}
	if method == "POST" {
		data["author_id"] = uid
	}

	if rawName, ok := data["name"]; ok && rawName != nil {
		name, isString := rawName.(string)
		if !isString || strings.TrimSpace(name) == "" {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("name is required"))
			return false
		}
		name = strings.TrimSpace(name)
		if len([]rune(name)) > 100 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("name is too long"))
			return false
		}
		data["name"] = name
	} else if method == "POST" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("name is required"))
		return false
	}

	rawSlug, hasSlug := data["slug"]
	if hasSlug && rawSlug != nil {
		slug, _ := rawSlug.(string)
		slug = sanitizeEmojiPackSlug(slug)
		if slug == "" {
			slug = fallbackEmojiPackSlug()
		}
		data["slug"] = slug
	} else if method == "POST" {
		name, _ := data["name"].(string)
		slug := sanitizeEmojiPackSlug(name)
		if slug == "" {
			slug = fallbackEmojiPackSlug()
		}
		data["slug"] = slug
	} else if hasSlug {
		// Explicit null on update: leave the existing slug untouched instead of
		// hitting the NOT NULL constraint.
		delete(data, "slug")
	}

	if rawDesc, ok := data["description"]; ok && rawDesc != nil {
		desc, isString := rawDesc.(string)
		if !isString {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("description must be a string"))
			return false
		}
		desc = strings.TrimSpace(desc)
		if len([]rune(desc)) > 500 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("description is too long"))
			return false
		}
		if desc == "" {
			data["description"] = nil
		} else {
			data["description"] = desc
		}
	}

	if method == "POST" {
		if _, ok := data["is_public"]; !ok {
			data["is_public"] = true
		}
	}
	if rawPublic, ok := data["is_public"]; ok {
		if rawPublic == nil {
			if method == "POST" {
				data["is_public"] = true
			} else {
				delete(data, "is_public")
			}
		} else {
			switch typed := rawPublic.(type) {
			case bool:
			case string:
				lower := strings.ToLower(strings.TrimSpace(typed))
				if lower != "true" && lower != "false" {
					c.JSON(http.StatusBadRequest, models.ErrorResponse("is_public must be a boolean"))
					return false
				}
			default:
				c.JSON(http.StatusBadRequest, models.ErrorResponse("is_public must be a boolean"))
				return false
			}
		}
	}
	if rawIcon, ok := data["icon_url"]; ok {
		if rawIcon == nil {
			// explicit null clears the icon
		} else if icon, isString := rawIcon.(string); isString && strings.TrimSpace(icon) == "" {
			data["icon_url"] = nil
		} else if err := crud.ValidateOwnedStorageImage(rawIcon, uid); err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("icon_url "+err.Error()))
			return false
		}
	}
	return true
}

func sanitizeEmojiPackSlug(input string) string {
	var b strings.Builder
	lastDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(input)) {
		isAlphaNum := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9')
		if isAlphaNum {
			b.WriteRune(r)
			lastDash = false
			continue
		}
		if !lastDash && b.Len() > 0 {
			b.WriteByte('-')
			lastDash = true
		}
	}
	slug := strings.Trim(b.String(), "-")
	if len(slug) > 96 {
		slug = strings.TrimRight(slug[:96], "-")
	}
	return slug
}

func fallbackEmojiPackSlug() string {
	return "pack-" + strconv.FormatInt(time.Now().UnixNano(), 36)
}

// prepareUserEmojiSubscriptionsBody prevents installing a private pack just by
// guessing its UUID: a subscriber row grants visibility in the generic emoji
// visibility predicate, so only public packs (or packs the caller owns) may be
// subscribed to.
func prepareUserEmojiSubscriptionsBody(h *Engine, c *gin.Context, tableName, method string, data map[string]interface{}) bool {
	if method != "POST" {
		return true
	}
	uid := httpx.AuthenticatedUserID(c)
	packID, _ := data["pack_id"].(string)
	packID = strings.TrimSpace(packID)
	if uid == "" || packID == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("pack_id is required"))
		return false
	}
	if h.db == nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("database error"))
		return false
	}
	var isPublic bool
	var authorID string
	err := h.db.QueryRowContext(c.Request.Context(),
		"SELECT is_public, author_id::text FROM emoji_packs WHERE id = $1", packID).Scan(&isPublic, &authorID)
	if err != nil {
		c.JSON(http.StatusNotFound, models.ErrorResponse("emoji pack not found"))
		return false
	}
	if !isPublic && authorID != uid {
		c.JSON(http.StatusForbidden, models.ErrorResponse("This emoji pack is private"))
		return false
	}
	return true
}

// prepareUserStickerSubscriptionsBody prevents installing a private sticker
// pack by guessing its UUID.
func prepareUserStickerSubscriptionsBody(h *Engine, c *gin.Context, tableName, method string, data map[string]interface{}) bool {
	if method != "POST" {
		return true
	}
	uid := httpx.AuthenticatedUserID(c)
	packID, _ := data["pack_id"].(string)
	packID = strings.TrimSpace(packID)
	if uid == "" || packID == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("pack_id is required"))
		return false
	}
	if h.db == nil {
		c.JSON(http.StatusInternalServerError, models.ErrorResponse("database error"))
		return false
	}
	var isPublic bool
	var authorID string
	err := h.db.QueryRowContext(c.Request.Context(),
		"SELECT is_public, author_id::text FROM sticker_packs WHERE id = $1", packID).Scan(&isPublic, &authorID)
	if err != nil {
		c.JSON(http.StatusNotFound, models.ErrorResponse("sticker pack not found"))
		return false
	}
	if !isPublic && authorID != uid {
		c.JSON(http.StatusForbidden, models.ErrorResponse("This sticker pack is private"))
		return false
	}
	return true
}

// prepareGomosubMembershipsBody guards both membership write paths: a
// self-join (POST) cannot assign itself a role (a client-supplied role_id
// would let anyone promote themselves to a privileged role or inherit
// another board's permission set), and a PUT role_id must belong to the board
// of the membership being modified (a cross-board role reference would
// inherit another board's permission set).
func prepareGomosubMembershipsBody(h *Engine, c *gin.Context, tableName, method string, data map[string]interface{}) bool {
	if method == "POST" {
		if uid, _ := data["user_id"].(string); uid != "" && uid == httpx.AuthenticatedUserID(c) {
			if rid, ok := data["role_id"]; ok && rid != nil && fmt.Sprint(rid) != "" {
				c.JSON(http.StatusForbidden, models.ErrorResponse("Joining a board cannot assign a role"))
				return false
			}
			// Self-join is only allowed for public boards. Private gomosubs
			// require an invite (AcceptInvite) or a manager adding the member;
			// this path bypasses the management-permission check, so without
			// the visibility check anyone who knows a private board UUID could
			// join it. Banned users cannot rejoin either (the ban row survives
			// the membership delete by design).
			if bid, _ := data["board_id"].(string); bid != "" {
				var visibility string
				var banned bool
				err := h.db.QueryRow(`
					SELECT COALESCE(b.visibility, 'public'),
					       EXISTS(SELECT 1 FROM gomosub_bans gb
					              WHERE gb.board_id = b.id AND gb.user_id = $2
					                AND (gb.expires_at IS NULL OR gb.expires_at > NOW()))
					FROM boards b WHERE b.id = $1`, bid, uid).Scan(&visibility, &banned)
				if err != nil {
					c.JSON(http.StatusNotFound, models.ErrorResponse("Board not found"))
					return false
				}
				if visibility == "private" {
					c.JSON(http.StatusForbidden, models.ErrorResponse("Private gomosubs require an invite"))
					return false
				}
				if banned {
					c.JSON(http.StatusForbidden, models.ErrorResponse("You are banned from this gomosub"))
					return false
				}
			} else {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("board_id is required"))
				return false
			}
		}
		return true
	}
	if method == "PUT" {
		if rid, ok := data["role_id"]; ok && rid != nil && fmt.Sprint(rid) != "" {
			if boardID := gomosubBoardIDFromRequest(c); boardID != "" {
				var valid bool
				if err := h.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM gomosub_roles WHERE id = $1 AND board_id = $2)`, fmt.Sprint(rid), boardID).Scan(&valid); err != nil || !valid {
					c.JSON(http.StatusForbidden, models.ErrorResponse("Role does not belong to this board"))
					return false
				}
			}
		}
	}
	return true
}

// stripChannelPermissionsBoardID removes the request board_id before the
// statement build: channel_permissions has no board_id column — the value is
// only consumed by the permission check and the board scope, never stored.
func stripChannelPermissionsBoardID(h *Engine, c *gin.Context, tableName, method string, data map[string]interface{}) bool {
	delete(data, "board_id")
	return true
}

// ─── Upsert statement builders ──────────────────────────────────────────────
//
// Transferred from the upsertInsertQuery switch (crud.go). Each builder owns
// the ON CONFLICT semantics of its table; ok=false lets the dispatcher fall
// through to a plain INSERT. The wall post-likes upsert builder lives in the
// wall domain service (wall_bridge.go).

// upsertUserDailyVisits is a plain UNIQUE(user_id, visit_date) upsert.
func upsertUserDailyVisits(data map[string]interface{}) (query string, args []interface{}, ok bool) {
	uid, hasUID := data["user_id"]
	if !hasUID {
		return "", nil, false
	}
	vd := data["visit_date"]
	if vd == nil || vd == "" {
		vd = time.Now().UTC().Format("2006-01-02")
	}
	q := `INSERT INTO user_daily_visits (user_id, visit_date) VALUES ($1, $2::date)
ON CONFLICT (user_id, visit_date) DO UPDATE SET user_id = EXCLUDED.user_id
RETURNING *`
	return q, []interface{}{uid, vd}, true
}

// upsertUserTermsAcceptance must be idempotent: the client fires the insert
// on every TermsOfService accept, and multiple tabs / retries race on the
// UNIQUE(user_id) constraint — a plain INSERT 500'd on the second write, so a
// user could "accept" forever without a stored row.
func upsertUserTermsAcceptance(data map[string]interface{}) (query string, args []interface{}, ok bool) {
	uid, hasUID := data["user_id"]
	if !hasUID {
		return "", nil, false
	}
	termsVersion := data["terms_version"]
	if termsVersion == nil || termsVersion == "" {
		// Базовая версия: так помечены записи без явной версии (см.
		// migrations/120_terms_version_baseline.sql). Актуальные версии
		// присылает клиент из apps/web/src/lib/legal/config.ts.
		termsVersion = "0.1"
	}
	q := `INSERT INTO user_terms_acceptance (user_id, terms_version) VALUES ($1, $2)
ON CONFLICT (user_id) DO UPDATE SET terms_version = EXCLUDED.terms_version
RETURNING *`
	return q, []interface{}{uid, termsVersion}, true
}

// upsertUserSessionTime accumulates time atomically: flushes fire from timers
// + visibility/unload handlers and can overlap — a plain INSERT 500'd on the
// duplicate key, and a naive read-then-write raced into lost updates.
func upsertUserSessionTime(data map[string]interface{}) (query string, args []interface{}, ok bool) {
	uid, hasUID := data["user_id"]
	if !hasUID {
		return "", nil, false
	}
	sd := data["session_date"]
	if sd == nil || sd == "" {
		sd = time.Now().UTC().Format("2006-01-02")
	}
	minutes := int64(0)
	switch v := data["total_minutes"].(type) {
	case float64:
		minutes = int64(v)
	case int:
		minutes = int64(v)
	case int64:
		minutes = v
	case string:
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			minutes = n
		}
	}
	q := `INSERT INTO user_session_time (user_id, session_date, total_minutes, updated_at)
VALUES ($1, $2::date, $3, NOW())
ON CONFLICT (user_id, session_date) DO UPDATE SET
  total_minutes = user_session_time.total_minutes + EXCLUDED.total_minutes,
  updated_at = NOW()
RETURNING *`
	return q, []interface{}{uid, sd, minutes}, true
}

// upsertThreadCustomMessageVisits tracks per-thread custom message
// acknowledgements.
func upsertThreadCustomMessageVisits(data map[string]interface{}) (query string, args []interface{}, ok bool) {
	uid, uok := data["user_id"]
	tid, tok := data["thread_id"]
	if !uok || !tok {
		return "", nil, false
	}
	hcm := false
	switch v := data["has_custom_message"].(type) {
	case bool:
		hcm = v
	case string:
		hcm = v == "true" || v == "1"
	}
	q := `INSERT INTO thread_custom_message_visits (user_id, thread_id, has_custom_message) VALUES ($1, $2, $3)
ON CONFLICT (user_id, thread_id) DO UPDATE SET
  has_custom_message = EXCLUDED.has_custom_message,
  updated_at = NOW()
RETURNING *`
	return q, []interface{}{uid, tid, hcm}, true
}

// upsertGomosubRulesAcceptance refreshes accepted_at on the same
// UNIQUE(user_id, board_id) row.
func upsertGomosubRulesAcceptance(data map[string]interface{}) (query string, args []interface{}, ok bool) {
	uid, hasUID := data["user_id"]
	bid, hasBID := data["board_id"]
	if !hasUID || !hasBID {
		return "", nil, false
	}
	acceptedAt := data["accepted_at"]
	if acceptedAt == nil || acceptedAt == "" {
		acceptedAt = time.Now().UTC().Format(time.RFC3339)
	}
	q := `INSERT INTO gomosub_rules_acceptance (user_id, board_id, accepted_at) VALUES ($1, $2, $3)
ON CONFLICT (user_id, board_id) DO UPDATE SET
  accepted_at = EXCLUDED.accepted_at,
  updated_at = NOW()
RETURNING *`
	return q, []interface{}{uid, bid, acceptedAt}, true
}

// upsertProfileCustomization is a PARTIAL upsert: only the fields present in
// the request body are updated. The frontend fires separate .upsert() calls
// for the background, the theme toggle and the CSS editors — a naive
// full-row upsert would NULL-out every omitted column on each toggle,
// silently destroying the profile styling. All user-supplied CSS/background/
// theme values are sanitized here, before they reach the DB (the sanitizers
// live in the profiles domain package).
func upsertProfileCustomization(data map[string]interface{}) (query string, args []interface{}, ok bool) {
	uid, hasUID := data["user_id"]
	if !hasUID {
		return "", nil, false
	}
	cols := []string{"user_id"}
	vals := []interface{}{uid}
	var sets []string
	arg := 2
	add := func(column string, value interface{}, cast string) {
		cols = append(cols, column)
		vals = append(vals, value)
		s := column + " = $" + strconv.Itoa(arg)
		arg++
		if cast != "" {
			s += cast
		}
		sets = append(sets, s)
	}
	if v, ok := data["username_css"]; ok {
		s, _ := v.(string)
		add("username_css", profiles.SanitizeProfileCSS(s), "")
	}
	if v, ok := data["flair_css"]; ok {
		s, _ := v.(string)
		add("flair_css", profiles.SanitizeProfileCSS(s), "")
	}
	if v, ok := data["profile_badge_text"]; ok {
		s, _ := v.(string)
		add("profile_badge_text", profiles.SanitizeProfileBadgeText(s), "")
	}
	if v, ok := data["profile_badge_css"]; ok {
		s, _ := v.(string)
		add("profile_badge_css", profiles.SanitizeProfileCSS(s), "")
	}
	if v, ok := data["background_url"]; ok {
		s, _ := v.(string)
		add("background_url", profiles.SanitizeProfileBackgroundURL(s), "")
	}
	if v, ok := data["background_variant"]; ok {
		s, _ := v.(string)
		add("background_variant", profiles.SanitizeProfileBackgroundVariant(s), "")
	}
	if v, ok := data["theme_enabled"]; ok {
		b, _ := v.(bool)
		add("theme_enabled", b, "")
	}
	if v, ok := data["theme_tokens"]; ok {
		themeTokens := profiles.SanitizeProfileThemeTokens(v)
		themeTokensJSON := "{}"
		if len(themeTokens) > 0 {
			if b, err := json.Marshal(themeTokens); err == nil {
				themeTokensJSON = string(b)
			}
		}
		add("theme_tokens", themeTokensJSON, "::jsonb")
	}
	if v, ok := data["qr_color"]; ok {
		s, _ := v.(string)
		add("qr_color", profiles.SanitizeProfileQRColor(s), "")
	}
	if v, ok := data["qr_emoji_id"]; ok {
		// NULL clears the wallpaper (the picker's «убрать», or a deleted emoji).
		if id := profiles.SanitizeProfileQREmojiID(v); id != "" {
			add("qr_emoji_id", id, "::uuid")
		} else {
			add("qr_emoji_id", nil, "::uuid")
		}
	}
	if v, ok := data["featured_badge"]; ok {
		s, _ := v.(string)
		sanitized := profiles.SanitizeFeaturedBadge(s)
		if sanitized == "" {
			// Clearing the featured badge writes NULL so the cosmetic joins can
			// treat "not set" the same as a missing row.
			add("featured_badge", nil, "")
		} else {
			add("featured_badge", sanitized, "")
		}
	}
	if v, ok := data["language"]; ok {
		language, _ := v.(string)
		language = strings.TrimSpace(language)
		if language != "" {
			add("language", language, "")
		}
	}
	if len(sets) == 0 {
		return "", nil, false
	}
	placeholders := make([]string, len(cols))
	for i := range cols {
		placeholders[i] = "$" + strconv.Itoa(i+1)
	}
	q := "INSERT INTO profile_customization (" + strings.Join(cols, ", ") + ", updated_at) VALUES (" + strings.Join(placeholders, ", ") + ", NOW()) " +
		"ON CONFLICT (user_id) DO UPDATE SET " + strings.Join(sets, ", ") + ", updated_at = NOW() " +
		"RETURNING *"
	return q, vals, true
}

// ─── AfterWrite hooks ───────────────────────────────────────────────────────

// afterPrivacySettingsWrite tears down live WebSocket subscriptions when a
// privacy_settings write restricts previously-public content (see
// revokeSubscriptionsAfterPrivacyChange — the wall/now-playing room teardown
// belongs to the generic write surface, which is why it stays here while the
// wall write domain lives in the wall service).
func afterPrivacySettingsWrite(h *Engine, c *gin.Context, method string, result map[string]interface{}) {
	h.revokeSubscriptionsAfterPrivacyChange("privacy_settings", result)
	// A privacy flip adds or removes the user from search: private profiles are
	// never indexed, so turning the flag on must delete the document and
	// turning it off must add it back. The indexer re-reads the row, so the
	// same call covers both directions.
	if uid := profiles.RowUserID(result["user_id"]); uid != "" {
		h.searchIndexer.SyncUser(uid)
	}
}

// afterProfileCustomizationWrite broadcasts the new nickname style (and badge)
// over the websocket. The client-side "profile-cache:invalidate" event only
// reaches the browser of the person editing, so without this fan-out every
// other viewer keeps rendering the cached nickname until its entry expires.
func afterProfileCustomizationWrite(h *Engine, c *gin.Context, method string, result map[string]interface{}) {
	if h.hub == nil {
		return
	}
	uid := profiles.RowUserID(result["user_id"])
	if uid == "" {
		return
	}
	if err := h.hub.PublishProfileUpdated(uid); err != nil {
		log.Printf("[profile] failed to publish profile_updated for %s: %v", uid, err)
	}
}
