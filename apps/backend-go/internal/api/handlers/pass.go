package handlers

import (
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/achievements"
	"github.com/gomo6/backend/internal/activitypass"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/privacy"
)

// Activity Pass HTTP surface: season info, own progress with the reward
// ladder, idempotent claims, season leaderboard and pass-chest opening.
// Every endpoint is authenticated (the page is personal).
type PassHandler struct {
	db       *sql.DB
	svc      *activitypass.Service
	engine   *achievements.Engine
	now      func() time.Time
	onChange func(userID string)
}

func NewPassHandler(db *sql.DB, svc *activitypass.Service, engine *achievements.Engine) *PassHandler {
	return &PassHandler{db: db, svc: svc, engine: engine, now: time.Now}
}

// SetChangeNotifier wires the post-commit realtime hint for mutations that
// change pass rewards/chests or the drops balance (claims, chest opens).
func (h *PassHandler) SetChangeNotifier(fn func(userID string)) {
	h.onChange = fn
}

func (h *PassHandler) notifyChange(userID string) {
	if h != nil && h.onChange != nil && userID != "" {
		h.onChange(userID)
	}
}

// passRewardJSON is the public shape of a level reward.
type passRewardJSON struct {
	Kind     string `json:"kind"`
	Amount   int    `json:"amount,omitempty"`
	Mechanic string `json:"mechanic,omitempty"`
}

// passLevelJSON is one rung of the reward ladder.
type passLevelJSON struct {
	Level        int              `json:"level"`
	XPToNext     int              `json:"xp_to_next"`
	CumulativeXP int              `json:"cumulative_xp"`
	Rewards      []passRewardJSON `json:"rewards"`
	State        string           `json:"state,omitempty"` // locked | available | claimed
}

// passSeasonJSON is the public season description.
type passSeasonJSON struct {
	ID             string          `json:"id"`
	Number         int             `json:"number"`
	Name           string          `json:"name"`
	StartsAt       time.Time       `json:"starts_at"`
	EndsAt         time.Time       `json:"ends_at"`
	ClaimWindowEnd time.Time       `json:"claim_window_end"`
	Active         bool            `json:"active"`
	InGrace        bool            `json:"in_grace"`
	LevelCount     int             `json:"level_count"`
	BaseXP         int             `json:"base_xp"`
	StepXP         int             `json:"step_xp"`
	Levels         []passLevelJSON `json:"levels"`
}

// passProgressJSON mirrors activitypass.Progress with JSON tags for the client.
type passProgressJSON struct {
	XP         int  `json:"xp"`
	Level      int  `json:"level"`
	LevelXP    int  `json:"level_xp"`
	LevelSpan  int  `json:"level_span"`
	LevelCount int  `json:"level_count"`
	ToNext     int  `json:"to_next"`
	Maxed      bool `json:"maxed"`
}

// passChestJSON is one unopened pass chest.
type passChestJSON struct {
	ID        string `json:"id"`
	Level     int    `json:"level"`
	Mechanic  string `json:"mechanic"`
	CreatedAt string `json:"created_at"`
}

func toRewardJSON(rewards []activitypass.Reward) []passRewardJSON {
	out := make([]passRewardJSON, 0, len(rewards))
	for _, r := range rewards {
		out = append(out, passRewardJSON{Kind: r.Kind, Amount: r.Amount, Mechanic: r.Mechanic})
	}
	return out
}

// buildSeasonJSON renders the season and, when states is non-nil, the state of
// each reward level for the viewer (claimed/available/locked).
func buildSeasonJSON(season *activitypass.Season, now time.Time, stateOf func(level int) string) passSeasonJSON {
	cfg := season.Config
	levels := make([]passLevelJSON, 0, len(cfg.Rewards))
	for _, lr := range cfg.Rewards {
		lvl := passLevelJSON{
			Level:        lr.Level,
			XPToNext:     cfg.XPToNext(lr.Level),
			CumulativeXP: cfg.CumulativeXP(lr.Level),
			Rewards:      toRewardJSON(lr.Rewards),
		}
		if stateOf != nil {
			lvl.State = stateOf(lr.Level)
		}
		levels = append(levels, lvl)
	}
	return passSeasonJSON{
		ID:             season.ID,
		Number:         season.Number,
		Name:           season.Name,
		StartsAt:       season.StartsAt,
		EndsAt:         season.EndsAt,
		ClaimWindowEnd: season.ClaimWindowEnd(),
		Active:         !now.Before(season.StartsAt) && now.Before(season.EndsAt),
		InGrace:        !now.Before(season.EndsAt) && now.Before(season.ClaimWindowEnd()),
		LevelCount:     cfg.LevelCount,
		BaseXP:         cfg.BaseXP,
		StepXP:         cfg.StepXP,
		Levels:         levels,
	}
}

// GetSeason godoc
// @Summary      Active Activity Pass season
// @Description  Current season: dates, level curve and the reward ladder.
// @Tags         Pass
// @Produce      json
// @Success      200 {object} models.APIResponse
// @Router       /pass/season [get]
func (h *PassHandler) GetSeason(c *gin.Context) {
	if claims := httpx.EnsureAuth(c); claims == nil {
		return
	}
	now := h.now().UTC()
	season, err := h.svc.ActiveSeason(c.Request.Context(), now)
	if errors.Is(err, activitypass.ErrSeasonNotFound) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("No active pass season"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "pass season failed", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(buildSeasonJSON(season, now, nil)))
}

// GetMe godoc
// @Summary      My Activity Pass progress
// @Description  Current (or grace-window) season with the viewer's XP, level, reward states and unopened chests.
// @Tags         Pass
// @Produce      json
// @Success      200 {object} models.APIResponse
// @Router       /pass/me [get]
func (h *PassHandler) GetMe(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	userID := claims.UserID
	now := h.now().UTC()
	ctx := c.Request.Context()

	season, err := h.svc.ClaimableSeason(ctx, now)
	if errors.Is(err, activitypass.ErrSeasonNotFound) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("No pass season"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "pass season failed", err)
		return
	}

	var xp int
	err = h.db.QueryRowContext(ctx,
		"SELECT COALESCE(xp, 0) FROM pass_progress WHERE user_id = $1 AND season_id = $2::uuid",
		userID, season.ID).Scan(&xp)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		httpx.ServerError(c, "pass progress failed", err)
		return
	}
	progress := season.Config.Progress(xp)

	claimed := map[int]bool{}
	rows, err := h.db.QueryContext(ctx,
		"SELECT level FROM pass_claims WHERE user_id = $1 AND season_id = $2::uuid",
		userID, season.ID)
	if err != nil {
		httpx.ServerError(c, "pass claims failed", err)
		return
	}
	for rows.Next() {
		var lvl int
		if err := rows.Scan(&lvl); err != nil {
			rows.Close()
			httpx.ServerError(c, "pass claims scan failed", err)
			return
		}
		claimed[lvl] = true
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		httpx.ServerError(c, "pass claims rows failed", err)
		return
	}
	rows.Close()

	unclaimed := 0
	stateOf := func(level int) string {
		if claimed[level] {
			return "claimed"
		}
		if level <= progress.Level {
			unclaimed++
			return "available"
		}
		return "locked"
	}
	seasonJSON := buildSeasonJSON(season, now, stateOf)

	var drops int
	if err := h.db.QueryRowContext(ctx,
		"SELECT COALESCE(drops, 0) FROM users WHERE id = $1", userID).Scan(&drops); err != nil && !errors.Is(err, sql.ErrNoRows) {
		httpx.ServerError(c, "pass drops failed", err)
		return
	}

	chests := []passChestJSON{}
	chestRows, err := h.db.QueryContext(ctx, `
SELECT id::text, level, mechanic, created_at
FROM pass_chests
WHERE user_id = $1 AND season_id = $2::uuid AND opened_at IS NULL
ORDER BY level, created_at`, userID, season.ID)
	if err != nil {
		httpx.ServerError(c, "pass chests failed", err)
		return
	}
	for chestRows.Next() {
		var ch passChestJSON
		var created time.Time
		if err := chestRows.Scan(&ch.ID, &ch.Level, &ch.Mechanic, &created); err != nil {
			continue
		}
		ch.CreatedAt = created.UTC().Format(time.RFC3339)
		chests = append(chests, ch)
	}
	chestRows.Close()

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"season": seasonJSON,
		"progress": passProgressJSON{
			XP: progress.XP, Level: progress.Level, LevelXP: progress.LevelXP,
			LevelSpan: progress.LevelSpan, LevelCount: progress.LevelCount,
			ToNext: progress.ToNext, Maxed: progress.Maxed,
		},
		"unclaimed_count": unclaimed,
		"drops":           drops,
		"chests":          chests,
	}))
}

// PassClaimRequest is the body of POST /pass/claim.
type PassClaimRequest struct {
	Level int `json:"level" binding:"required"`
}

// Claim godoc
// @Summary      Claim an Activity Pass level reward
// @Description  Grants the reward of a reached level. Idempotent per (user, season, level); repeats return 409.
// @Tags         Pass
// @Accept       json
// @Produce      json
// @Router       /pass/claim [post]
func (h *PassHandler) Claim(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	var req PassClaimRequest
	if err := c.ShouldBindJSON(&req); err != nil || req.Level < 1 {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("level is required"))
		return
	}
	ctx := c.Request.Context()
	now := h.now().UTC()
	season, err := h.svc.ClaimableSeason(ctx, now)
	if errors.Is(err, activitypass.ErrSeasonNotFound) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("No pass season"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "pass season failed", err)
		return
	}
	granted, err := h.svc.Claim(ctx, claims.UserID, season.ID, req.Level)
	switch {
	case err == nil:
		h.notifyChange(claims.UserID)
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
			"granted":   granted,
			"season_id": season.ID,
			"level":     req.Level,
		}))
	case errors.Is(err, activitypass.ErrAlreadyClaimed):
		c.JSON(http.StatusConflict, models.ErrorResponse(err.Error()))
	case errors.Is(err, activitypass.ErrLevelNotReached):
		c.JSON(http.StatusUnprocessableEntity, models.ErrorResponse(err.Error()))
	case errors.Is(err, activitypass.ErrClaimClosed), errors.Is(err, activitypass.ErrSeasonNotFound):
		c.JSON(http.StatusNotFound, models.ErrorResponse(err.Error()))
	case errors.Is(err, activitypass.ErrLevelOutOfRange), errors.Is(err, activitypass.ErrNoReward):
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
	default:
		httpx.ServerError(c, "pass claim failed", err)
	}
}

// passLeaderboardEntry is one row of the season leaderboard.
type passLeaderboardEntry struct {
	Rank           int     `json:"rank"`
	UserID         string  `json:"user_id"`
	Username       string  `json:"username"`
	DisplayName    string  `json:"display_name"`
	AvatarURL      *string `json:"avatar_url"`
	XP             int     `json:"xp"`
	Level          int     `json:"level"`
	HiddenIdentity bool    `json:"hidden_identity,omitempty"`
}

// GetLeaderboard godoc
// @Summary      Activity Pass season leaderboard
// @Description  Top users by XP for the current season, with the viewer's own place. Honors profile visibility and anonymous mode.
// @Tags         Pass
// @Produce      json
// @Param        limit query int false "Max entries (1-100)" default(50)
// @Success      200 {object} models.APIResponse
// @Router       /pass/leaderboard [get]
func (h *PassHandler) GetLeaderboard(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	viewerID := claims.UserID
	limit := 50
	if v := c.Query("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			limit = n
		}
	}
	if limit > 100 {
		limit = 100
	}
	ctx := c.Request.Context()
	now := h.now().UTC()

	season, err := h.svc.ClaimableSeason(ctx, now)
	if errors.Is(err, activitypass.ErrSeasonNotFound) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("No pass season"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "pass season failed", err)
		return
	}

	// Users who turned off «Показываться в лидерборде» (or are in anonymous
	// mode) are excluded from the ranking entirely.
	rows, err := h.db.QueryContext(ctx, `
SELECT p.user_id::text, p.xp, p.level, COALESCE(u.username, ''), COALESCE(u.display_name, ''), u.avatar_url
FROM pass_progress p
JOIN users u ON u.id = p.user_id
LEFT JOIN privacy_settings ps ON ps.user_id = p.user_id
WHERE p.season_id = $1::uuid AND p.xp > 0
  AND COALESCE(ps.visibility->>'show_in_leaderboard', 'true') <> 'false'
  AND COALESCE(ps.anonymous_mode, false) = false
ORDER BY p.xp DESC, p.updated_at ASC
LIMIT $2`, season.ID, limit)
	if err != nil {
		httpx.ServerError(c, "pass leaderboard failed", err)
		return
	}
	entries := make([]passLeaderboardEntry, 0, limit)
	ids := make([]string, 0, limit)
	avatars := make([]*string, 0, limit)
	for rows.Next() {
		var e passLeaderboardEntry
		if err := rows.Scan(&e.UserID, &e.XP, &e.Level, &e.Username, &e.DisplayName, &e.AvatarURL); err != nil {
			continue
		}
		e.Rank = len(entries) + 1
		entries = append(entries, e)
		ids = append(ids, e.UserID)
		avatars = append(avatars, e.AvatarURL)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		httpx.ServerError(c, "pass leaderboard rows failed", err)
		return
	}
	rows.Close()

	// Privacy: avatars go through the one resolver, and anonymous/blocked
	// identities are redacted on the leaderboard too.
	if len(ids) > 0 {
		vis, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, ids)
		if err != nil {
			httpx.ServerError(c, "pass leaderboard privacy failed", err)
			return
		}
		for i := range entries {
			e := &entries[i]
			v := vis[e.UserID]
			if v.AnonymousFor(viewerID, e.UserID) || v.Blocked {
				e.HiddenIdentity = true
				e.Username = "anon"
				e.DisplayName = "Аноним"
				e.AvatarURL = nil
				continue
			}
			e.AvatarURL = v.AvatarFor(viewerID, e.UserID, avatars[i])
		}
	}

	// Viewer's own rank (only when they have earned XP this season).
	var me *struct {
		Rank  int `json:"rank"`
		XP    int `json:"xp"`
		Level int `json:"level"`
	}
	var myXP, myLevel int
	err = h.db.QueryRowContext(ctx,
		"SELECT xp, level FROM pass_progress WHERE user_id = $1 AND season_id = $2::uuid",
		viewerID, season.ID).Scan(&myXP, &myLevel)
	if err == nil && myXP > 0 {
		// Hidden users get no personal rank either.
		hidden := false
		if vcfg, cerr := privacy.GetUserVisibilityConfig(h.db, viewerID); cerr == nil {
			hidden = !vcfg.ShowInLeaderboard || vcfg.Anonymous
		}
		if !hidden {
			var better int
			if qerr := h.db.QueryRowContext(ctx, `
SELECT COUNT(*) FROM pass_progress p
LEFT JOIN privacy_settings ps ON ps.user_id = p.user_id
WHERE p.season_id = $1::uuid AND p.xp > $2
  AND COALESCE(ps.visibility->>'show_in_leaderboard', 'true') <> 'false'
  AND COALESCE(ps.anonymous_mode, false) = false`,
				season.ID, myXP).Scan(&better); qerr != nil {
				httpx.ServerError(c, "pass rank failed", qerr)
				return
			}
			me = &struct {
				Rank  int `json:"rank"`
				XP    int `json:"xp"`
				Level int `json:"level"`
			}{Rank: better + 1, XP: myXP, Level: myLevel}
		}
	} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
		httpx.ServerError(c, "pass me rank failed", err)
		return
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"season_id": season.ID,
		"entries":   entries,
		"me":        me,
	}))
}

// OpenChest godoc
// @Summary      Open an Activity Pass chest
// @Description  Plays a full chest session server-side and credits the rolled drops. One chest opens exactly once.
// @Tags         Pass
// @Produce      json
// @Param        id path string true "Pass chest ID"
// @Router       /pass/chests/{id}/open [post]
func (h *PassHandler) OpenChest(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if h.engine == nil {
		c.JSON(http.StatusServiceUnavailable, models.ErrorResponse("Pass unavailable"))
		return
	}
	res, err := h.engine.OpenPassChest(c.Request.Context(), claims.UserID, c.Param("id"))
	switch err {
	case nil:
		h.notifyChange(claims.UserID)
		c.JSON(http.StatusOK, models.SuccessResponse(res))
	case achievements.ErrChestUnknown, achievements.ErrChestOpened:
		c.JSON(http.StatusConflict, models.ErrorResponse(err.Error()))
	default:
		httpx.ServerError(c, "open failed", err)
	}
}

// GetAttention godoc
// @Summary      Pending Activity Pass attention count
// @Description  Counts claimable things for the header/menu badge: completed daily quests that can be claimed plus reached but unclaimed pass rewards.
// @Tags         Pass
// @Produce      json
// @Success      200 {object} models.APIResponse
// @Router       /pass/attention [get]
func (h *PassHandler) GetAttention(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	ctx := c.Request.Context()
	userID := claims.UserID

	dailyReady := 0
	if h.engine != nil {
		if dp, err := h.engine.GetDailyProgress(ctx, userID); err == nil && dp != nil {
			for _, q := range dp.Quests {
				if q.CanClaim {
					dailyReady++
				}
			}
		}
	}

	passReady := 0
	if season, err := h.svc.ClaimableSeason(ctx, h.now().UTC()); err == nil && season != nil {
		if n, err := h.svc.UnclaimedCount(ctx, userID, season); err == nil {
			passReady = n
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"daily_ready": dailyReady,
		"pass_ready":  passReady,
		"total":       dailyReady + passReady,
	}))
}
