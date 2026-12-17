package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"

	"github.com/gomo6/backend/internal/httpx"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/google/uuid"
)

// PrivacyHandler exposes the profile-visibility flags of any user to any
// viewer. The generic privacy_settings CRUD surface is viewer-scoped (a user
// may only read their own row), which left the profile page blind to foreign
// private profiles — it rendered every tab and the misleading "empty wall"
// state instead of the "private profile" notice. The flags below are NOT
// content: they are the exact rules the server already enforces when serving
// the user's wall, threads, friends, achievements and gifts, so returning them
// leaks nothing that was hidden.
type PrivacyHandler struct {
	db *sql.DB
}

func NewPrivacyHandler(db *sql.DB) *PrivacyHandler {
	return &PrivacyHandler{db: db}
}

// UserPrivacyResponse is the viewer-agnostic visibility subset of
// privacy_settings that the profile page needs to render tabs and the
// private-profile notice, plus the stats-visibility toggles the stats page
// needs (show_profile_stats / show_detailed_stats / stats_visibility). These
// are all *rules* the server already enforces when serving the user's content
// — the response contains no content itself.
type UserPrivacyResponse struct {
	PrivateProfile           bool            `json:"private_profile"`
	PrivateHideAvatar        bool            `json:"private_hide_avatar"`
	PrivateHideWall          bool            `json:"private_hide_wall"`
	PrivateHideThreads       bool            `json:"private_hide_threads"`
	PrivateHideStats         bool            `json:"private_hide_stats"`
	PrivateHideFriends       bool            `json:"private_hide_friends"`
	PrivateHideGifts         bool            `json:"private_hide_gifts"`
	PrivateHideAchievements  bool            `json:"private_hide_achievements"`
	ShowProfileWall          bool            `json:"show_profile_wall"`
	AllowWallPostsFromOthers bool            `json:"allow_wall_posts_from_others"`
	ShowProfileStats         bool            `json:"show_profile_stats"`
	ShowDetailedStats        bool            `json:"show_detailed_stats"`
	ShowLastSeen             bool            `json:"show_last_seen"`
	StatsVisibility          json.RawMessage `json:"stats_visibility"`
	/** v2 wall post audience ("everyone" | "friends" | "nobody"): lets the
	  profile page decide whether THIS viewer may write on the wall. */
	WallPostsPolicy string `json:"wall_posts_policy"`
}

// GetUserPrivacy returns the privacy-visibility flags for a user.
//
// # GetUserPrivacy godoc
//
// @Summary      Get profile visibility flags
// @Description  Returns what sections of a user's profile are hidden from
//
//	non-friends (private_profile + private_hide_*) plus the stats
//	visibility toggles. These are the same flags the server enforces
//	when serving the user's content — the response contains no
//	content itself.
//
// @Tags         Users
// @Produce      json
// @Param        id path string true "User ID"
// @Success      200 {object} models.APIResponse
// @Router       /users/{id}/privacy [get]
func (h *PrivacyHandler) GetUserPrivacy(c *gin.Context) {
	userID := c.Param("id")
	if userID == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("user_id required"))
		return
	}
	if _, err := uuid.Parse(userID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user_id"))
		return
	}

	// All flags are derived from the authoritative v2 Config (folding legacy
	// columns when the visibility JSON predates v2) so the page's section gates
	// match the server's per-field audiences exactly.
	cfg, err := privacy.GetUserVisibilityConfig(h.db, userID)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	resp := UserPrivacyResponse{
		PrivateProfile:           cfg.ProfileVisibility != privacy.AudienceEveryone,
		PrivateHideAvatar:        cfg.AvatarVisibility != privacy.AudienceEveryone,
		PrivateHideWall:          cfg.WallVisibility != privacy.AudienceEveryone,
		PrivateHideThreads:       cfg.ThreadsVisibility != privacy.AudienceEveryone,
		PrivateHideStats:         cfg.StatsVisibility != privacy.AudienceEveryone,
		PrivateHideFriends:       cfg.FriendsVisibility != privacy.AudienceEveryone,
		PrivateHideGifts:         cfg.GiftsVisibility != privacy.AudienceEveryone,
		PrivateHideAchievements:  cfg.AchievementsVisibility != privacy.AudienceEveryone,
		ShowProfileWall:          cfg.WallVisibility != privacy.AudienceNobody,
		AllowWallPostsFromOthers: cfg.WallPostsPolicy != privacy.AudienceNobody,
		ShowProfileStats:         cfg.StatsVisibility != privacy.AudienceNobody,
		ShowDetailedStats:        cfg.ShowDetailedStats,
		ShowLastSeen:             cfg.LastSeenVisibility != privacy.AudienceNobody,
		StatsVisibility:          json.RawMessage(cfg.StatsVisibilityJSON()),
		WallPostsPolicy:          string(cfg.WallPostsPolicy),
	}

	c.JSON(http.StatusOK, models.SuccessResponse(resp))
}
