package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/logsafe"
	"github.com/gomo6/backend/internal/mediaurl"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/gomo6/backend/internal/search"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/redis/go-redis/v9"
)

// PrivacySettingsHandler serves the standalone privacy page. The generic
// privacy_settings CRUD remains for compatibility, but this endpoint owns the
// v2 preset + visibility model and keeps the legacy columns in sync so every
// existing read path honors the new controls.
type PrivacySettingsHandler struct {
	db            *sql.DB
	redis         *redis.Client
	hub           *websocket.Hub
	searchIndexer *search.Indexer
}

func NewPrivacySettingsHandler(db *sql.DB) *PrivacySettingsHandler {
	return &PrivacySettingsHandler{db: db}
}

func (h *PrivacySettingsHandler) SetRedis(redis *redis.Client)         { h.redis = redis }
func (h *PrivacySettingsHandler) SetHub(hub *websocket.Hub)            { h.hub = hub }
func (h *PrivacySettingsHandler) SetSearchIndexer(idx *search.Indexer) { h.searchIndexer = idx }

type privacySettingsPayload struct {
	Preset   string          `json:"preset"`
	Settings *privacy.Config `json:"settings,omitempty"`
}

// Get handles GET /api/v1/privacy/settings.
func (h *PrivacySettingsHandler) Get(c *gin.Context) {
	userID := httpx.AuthenticatedUserID(c)
	if userID == "" {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Authentication required"))
		return
	}

	cfg := privacy.PublicPreset()
	var preset string
	var anonymous bool
	var raw []byte
	err := h.db.QueryRow(`
		SELECT COALESCE(preset, 'public'), COALESCE(anonymous_mode, false),
		       COALESCE(visibility, '{}'::jsonb)
		FROM privacy_settings WHERE user_id = $1`, userID,
	).Scan(&preset, &anonymous, &raw)
	if err == nil {
		cfg = privacy.ParseConfig(preset, anonymous, raw)
	} else if err != sql.ErrNoRows {
		httpx.ServerError(c, "handler error", err)
		return
	}

	// The public avatar is media served to other viewers; a value that did not
	// come through this handler (the generic privacy_settings CRUD writes the
	// same blob) must not be echoed back as something usable.
	if !mediaurl.IsAllowed(cfg.PublicAvatarURL) {
		cfg.PublicAvatarURL = ""
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"preset":         cfg.Preset,
		"anonymous_mode": cfg.Anonymous,
		"settings":       cfg,
	}))
}

// Put handles PUT /api/v1/privacy/settings.
//
// Body is either {"preset":"private"} (apply a preset) or
// {"preset":"custom","settings":{...}} (save individual toggles).
func (h *PrivacySettingsHandler) Put(c *gin.Context) {
	userID := httpx.AuthenticatedUserID(c)
	if userID == "" {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Authentication required"))
		return
	}

	var body privacySettingsPayload
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid privacy settings payload"))
		return
	}

	presetName := body.Preset
	if presetName == "" && body.Settings != nil {
		presetName = privacy.PresetCustom
	}

	var cfg privacy.Config
	if presetName != privacy.PresetCustom {
		applied, ok := privacy.PresetByName(presetName)
		if !ok {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Unknown preset"))
			return
		}
		cfg = applied
		// A preset describes audiences, not assets: applying one must not throw
		// away the public avatar the owner uploaded for strangers.
		var existing string
		switch err := h.db.QueryRow(`
			SELECT COALESCE(visibility->>'public_avatar_url', '')
			FROM privacy_settings WHERE user_id = $1`, userID,
		).Scan(&existing); err {
		case nil, sql.ErrNoRows:
			cfg.PublicAvatarURL = existing
		default:
			httpx.ServerError(c, "handler error", err)
			return
		}
	} else {
		if body.Settings == nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("settings are required for a custom preset"))
			return
		}
		cfg = *body.Settings
		cfg.Preset = privacy.PresetCustom
		// Older clients do not send the new drops-balance toggle; it defaults
		// to "nobody" (closed) rather than failing validation or turning public.
		if cfg.DropsVisibility == "" {
			cfg.DropsVisibility = privacy.AudienceNobody
		}
		// Validate the client payload before Normalize silently repairs it, so
		// a malformed audience is a 400 instead of a quiet "everyone".
		if err := cfg.Validate(); err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
			return
		}
		cfg.Normalize()
	}

	// The public avatar becomes an image every other viewer's browser loads:
	// it must be our own storage, never an external URL (that would hand the
	// remote server every viewer's IP — the mediaurl contract).
	if !mediaurl.IsAllowed(cfg.PublicAvatarURL) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(mediaurl.ErrExternalMedia.Error()))
		return
	}

	if err := cfg.Validate(); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}

	raw, err := json.Marshal(cfg.VisibilityMap())
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	stats, err := json.Marshal(cfg.StatsMetrics)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	legacy := cfg.LegacyColumns()

	_, err = h.db.Exec(`
		INSERT INTO privacy_settings (
			user_id, preset, anonymous_mode, visibility,
			private_profile, private_hide_avatar, private_hide_wall, private_hide_threads,
			private_hide_stats, private_hide_friends, private_hide_gifts, private_hide_achievements,
			show_online_status, show_last_seen, show_profile_wall, allow_wall_posts_from_others,
			show_profile_stats, show_detailed_stats, allow_direct_messages, allow_private_messages,
			hide_profile_from_search, allow_search_by_username, allow_search_by_id,
			allow_search_by_secondary_id, visibility_profile, remove_image_metadata,
			stats_visibility, updated_at
		) VALUES (
			$1, $2, $3, $4::jsonb,
			$5, $6, $7, $8,
			$9, $10, $11, $12,
			$13, $14, $15, $16,
			$17, $18, $19, $20,
			$21, $22, $23,
			$24, $25, $26,
			$27::jsonb, NOW()
		)
		ON CONFLICT (user_id) DO UPDATE SET
			preset = EXCLUDED.preset,
			anonymous_mode = EXCLUDED.anonymous_mode,
			visibility = EXCLUDED.visibility,
			private_profile = EXCLUDED.private_profile,
			private_hide_avatar = EXCLUDED.private_hide_avatar,
			private_hide_wall = EXCLUDED.private_hide_wall,
			private_hide_threads = EXCLUDED.private_hide_threads,
			private_hide_stats = EXCLUDED.private_hide_stats,
			private_hide_friends = EXCLUDED.private_hide_friends,
			private_hide_gifts = EXCLUDED.private_hide_gifts,
			private_hide_achievements = EXCLUDED.private_hide_achievements,
			show_online_status = EXCLUDED.show_online_status,
			show_last_seen = EXCLUDED.show_last_seen,
			show_profile_wall = EXCLUDED.show_profile_wall,
			allow_wall_posts_from_others = EXCLUDED.allow_wall_posts_from_others,
			show_profile_stats = EXCLUDED.show_profile_stats,
			show_detailed_stats = EXCLUDED.show_detailed_stats,
			allow_direct_messages = EXCLUDED.allow_direct_messages,
			allow_private_messages = EXCLUDED.allow_private_messages,
			hide_profile_from_search = EXCLUDED.hide_profile_from_search,
			allow_search_by_username = EXCLUDED.allow_search_by_username,
			allow_search_by_id = EXCLUDED.allow_search_by_id,
			allow_search_by_secondary_id = EXCLUDED.allow_search_by_secondary_id,
			visibility_profile = EXCLUDED.visibility_profile,
			remove_image_metadata = EXCLUDED.remove_image_metadata,
			stats_visibility = EXCLUDED.stats_visibility,
			updated_at = NOW()`,
		userID,
		cfg.Preset,
		cfg.Anonymous,
		string(raw),
		legacy["private_profile"], legacy["private_hide_avatar"], legacy["private_hide_wall"], legacy["private_hide_threads"],
		legacy["private_hide_stats"], legacy["private_hide_friends"], legacy["private_hide_gifts"], legacy["private_hide_achievements"],
		legacy["show_online_status"], legacy["show_last_seen"], legacy["show_profile_wall"], legacy["allow_wall_posts_from_others"],
		legacy["show_profile_stats"], legacy["show_detailed_stats"], legacy["allow_direct_messages"], legacy["allow_private_messages"],
		legacy["hide_profile_from_search"], legacy["allow_search_by_username"], legacy["allow_search_by_id"],
		legacy["allow_search_by_secondary_id"], legacy["visibility_profile"], legacy["remove_image_metadata"],
		string(stats),
	)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	h.invalidate(userID)
	if h.searchIndexer != nil {
		h.searchIndexer.SyncUser(userID)
	}
	if h.hub != nil {
		// Every open client holds this profile row (avatar, banner, badges) in
		// its own cache; the server-side invalidation above only helps the next
		// request. Broadcast the change so connected viewers drop it now — the
		// client turns "profile_updated" into the same cache reset a profile
		// edit performs locally.
		if err := h.hub.PublishProfileUpdated(userID); err != nil {
			logsafe.Printf("[privacy] failed to publish profile_updated for %s: %v", userID, err)
		}
		if cfg.ProfileVisibility != privacy.AudienceEveryone || cfg.Anonymous {
			h.hub.RevokeProfileRoomSubscriptionsFromNonFriends(userID, true, true)
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"preset":         cfg.Preset,
		"anonymous_mode": cfg.Anonymous,
		"settings":       cfg,
	}))
}

func (h *PrivacySettingsHandler) invalidate(userID string) {
	if h.redis == nil || userID == "" {
		return
	}
	patterns := []string{
		"data:/api/v1/privacy/settings*",
		"data:/api/v1/privacy_settings*user_id=eq." + userID + "*",
		// Profiles are cached under several shapes: /profiles?..., /profiles/<uuid>,
		// /profiles/<public_id> and the batched /profiles/summary?ids=...
		"data:/api/v1/profiles*",
		"data:/api/v1/profile_customization*",
		"data:/api/v1/threads*",
		"data:/api/v1/posts*",
		"data:/api/v1/feed*",
		"data:/api/v1/profile_wall_posts*",
		"data:/api/v1/profile_wall_post_comments*",
		"data:/api/v1/friends*",
		"data:/api/v1/user_gifts*",
		"data:/api/v1/user_achievements*",
		"data:/api/v1/user_awards*",
		"data:/api/v1/search*",
		"data:/api/v1/random*",
		"data:/api/v1/history*",
		"data:/api/v1/gomosubchat*",
		"data:/api/v1/users/" + userID + "*",
		"data:/api/v1/users/online*",
	}
	for _, pattern := range patterns {
		cache.InvalidateByPattern(h.redis, pattern)
	}
	logsafe.Printf("[privacy] invalidated caches for %s", userID)
}
