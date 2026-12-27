package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/achievements"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/privacy"
)

// QuestsHandler serves the quest/MVP gamification surface: one-shot progress
// for the whole catalog, idempotent reward claims and chest inventory.
//
// Design notes (agreed in the quests-MVP discussion):
//   - Everything is visible with progress — no hidden quests, no silhouettes.
//   - Completion only marks progress; rewards move exclusively through Claim.
//   - Claims are idempotent per (user, quest, level) via quest_claims.
type QuestsHandler struct {
	db     *sql.DB
	engine *achievements.Engine
}

// NewQuestsHandler builds the handler over the achievements engine.
func NewQuestsHandler(db *sql.DB, engine *achievements.Engine) *QuestsHandler {
	return &QuestsHandler{db: db, engine: engine}
}

// QuestProgressLevel is one level of a quest with its completion/claim state.
type QuestProgressLevel struct {
	Level          int                   `json:"level"`
	Threshold      int                   `json:"threshold"`
	NameKey        string                `json:"name_key"`
	DescriptionKey string                `json:"description_key"`
	Rewards        []achievements.Reward `json:"rewards"`
	Completed      bool                  `json:"completed"`
	Claimed        bool                  `json:"claimed"`
	CanClaim       bool                  `json:"can_claim"`
}

// QuestProgress is one catalog quest with the viewer's progress.
type QuestProgress struct {
	GroupKey        string               `json:"group_key"`
	TitleKey        string               `json:"title_key"`
	Category        string               `json:"category"`
	Track           string               `json:"track"`
	Icon            string               `json:"icon"`
	SortOrder       int                  `json:"sort_order"`
	CurrentLevel    int                  `json:"current_level"`
	ProgressCurrent int                  `json:"progress_current"`
	Levels          []QuestProgressLevel `json:"levels"`
}

// QuestChest is one inventory chest row. StateRarity/StateAttempts describe
// the persisted tap session (NULL session = never tapped): the modal renders
// the dots correctly on mount and resumes mid-chest sessions.
type QuestChest struct {
	ID            string  `json:"id"`
	QuestKey      string  `json:"quest_key"`
	Level         int     `json:"level"`
	Mechanic      string  `json:"mechanic"`
	CreatedAt     string  `json:"created_at"`
	OpenedAt      *string `json:"opened_at,omitempty"`
	StateRarity   string  `json:"state_rarity,omitempty"`
	StateAttempts *int    `json:"state_attempts,omitempty"`
}

// GetProgress godoc
// @Summary      Quest progress
// @Description  Whole quest catalog with the target user's progress and claim states. Own chests and claim flags are included only for the authenticated owner.
// @Tags         Quests
// @Produce      json
// @Param        user_id query string false "User UUID (defaults to self)"
// @Success      200 {object} models.APIResponse
// @Router       /quests/progress [get]
func (h *QuestsHandler) GetProgress(c *gin.Context) {
	viewerID := httpx.AuthenticatedUserID(c)
	targetID := c.Query("user_id")
	if targetID == "" {
		targetID = viewerID
	}
	if targetID == "" {
		c.JSON(http.StatusUnauthorized, models.ErrorResponse("Authentication required"))
		return
	}
	// Others' progress honors the achievements privacy flag (moderators and
	// admins bypass, like the legacy user_achievements surface).
	if targetID != viewerID {
		canView, err := privacy.CanViewUserAchievements(h.db, viewerID, targetID)
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		if !canView {
			c.JSON(http.StatusForbidden, models.ErrorResponse("Achievements are hidden"))
			return
		}
	}

	// The drops balance has its own audience (drops_visibility, default nobody).
	// Never expose someone else's wallet to a viewer who may not see it — the
	// achievements gate above is not enough.
	showDrops := targetID == viewerID
	if !showDrops {
		visibility, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, []string{targetID})
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		if vis, ok := visibility[targetID]; ok && vis.ShowDropsBalance &&
			!vis.Blocked && !vis.AnonymousFor(viewerID, targetID) {
			showDrops = true
		}
	}

	var rows *sql.Rows
	var qerr error
	rows, qerr = h.db.Query(`
SELECT a.group_key, COALESCE(a.title, a.name, ''), COALESCE(a.category, ''),
       COALESCE(a.icon, 'sparkles'), COALESCE(a.sort_order, 0),
       COALESCE(ua.current_level, 0), COALESCE(ua.progress_current, 0),
       COALESCE(a.levels, '[]'::jsonb),
       COALESCE((
         SELECT json_agg(json_build_object('level', qc.level, 'rewards', qc.rewards, 'topup', qc.topup_rewards) ORDER BY qc.level)
         FROM quest_claims qc WHERE qc.user_id = $1 AND qc.achievement_id = a.id
       ), '[]'::json)
FROM achievements a
LEFT JOIN user_achievements ua ON ua.achievement_id = a.id AND ua.user_id = $1
WHERE a.origin = 'code' AND COALESCE(a.kind, 'milestone') = 'milestone'
  AND COALESCE(a.profile_badge, FALSE) = TRUE
ORDER BY a.sort_order, a.group_key`, targetID)
	if qerr != nil {
		httpx.ServerError(c, "handler error", qerr)
		return
	}
	defer rows.Close()

	quests := []QuestProgress{}
	unclaimed := 0
	recalcAvailable := false
	for rows.Next() {
		var qp QuestProgress
		var levelsJSON []byte
		var claimedJSON []byte
		if err := rows.Scan(&qp.GroupKey, &qp.TitleKey, &qp.Category, &qp.Icon,
			&qp.SortOrder, &qp.CurrentLevel, &qp.ProgressCurrent, &levelsJSON, &claimedJSON); err != nil {
			continue
		}
		var levels []achievements.Level
		if err := json.Unmarshal(levelsJSON, &levels); err != nil {
			continue
		}
		var claimedObjs []struct {
			Level   int                   `json:"level"`
			Rewards []achievements.Reward `json:"rewards"`
			Topup   []achievements.Reward `json:"topup"`
		}
		_ = json.Unmarshal(claimedJSON, &claimedObjs)
		claimedSet := map[int]bool{}
		for _, co := range claimedObjs {
			claimedSet[co.Level] = true
		}
		qp.Levels = make([]QuestProgressLevel, 0, len(levels))
		for _, lvl := range levels {
			rewards := lvl.Rewards
			if rewards == nil {
				rewards = []achievements.Reward{}
			}
			pl := QuestProgressLevel{
				Level: lvl.Level, Threshold: lvl.Threshold,
				NameKey: lvl.NameKey, DescriptionKey: lvl.DescriptionKey,
				Rewards:   rewards,
				Completed: qp.CurrentLevel >= lvl.Level,
				Claimed:   claimedSet[lvl.Level],
			}
			// Legacy one-time quest rewards are frozen (clawed back and no
			// longer claimable); progress stays visible read-only until the
			// quests -> profile badges migration.
			pl.CanClaim = false
			qp.Levels = append(qp.Levels, pl)
		}
		// Track comes from the catalog definition, not the mirror row.
		if h.engine != nil {
			if g, ok := h.engine.Catalog().Get(qp.GroupKey); ok {
				qp.Track = string(g.Track)
				if qp.Track == "" {
					qp.Track = "main"
				}
			}
		}
		quests = append(quests, qp)
	}

	var drops *int
	if showDrops {
		var value int
		if err := h.db.QueryRow("SELECT COALESCE(drops, 0) FROM users WHERE id = $1", targetID).Scan(&value); err == nil {
			drops = &value
		}
	}

	payload := gin.H{"user_id": targetID, "drops": drops, "unclaimed_count": unclaimed,
		"recalc_available":   recalcAvailable,
		"catalog_updated_at": h.catalogUpdatedAt(), "quests": quests}
	c.JSON(http.StatusOK, models.SuccessResponse(payload))
}

// catalogUpdatedAt is the newest code-catalog mirror write — the frontend
// compares it with the seen version to show the "quests reworked" banner.
// Sync bumps it only when a definition hash actually changes, so restarts
// alone never move it.
func (h *QuestsHandler) catalogUpdatedAt() string {
	var ts string
	if err := h.db.QueryRow(
		"SELECT COALESCE(MAX(updated_at)::text, '') FROM achievements WHERE origin = 'code' AND COALESCE(profile_badge, FALSE) = TRUE").Scan(&ts); err != nil {
		return ""
	}
	return ts
}

// ClaimRequest is the body of POST /quests/claim.
type ClaimRequest struct {
	QuestKey string `json:"quest_key" binding:"required"`
	Level    int    `json:"level" binding:"required"`
}

// Claim godoc
// @Summary      Claim a quest reward
// @Description  Grants the rewards of one completed quest level. Idempotent per (user, quest, level): repeats return 409 with no side effects.
// @Tags         Quests
// @Accept       json
// @Produce      json
// @Param        request body ClaimRequest true "Quest and level"
// @Success      200 {object} models.APIResponse
// @Router       /quests/claim [post]
// @Security     BearerAuth
func (h *QuestsHandler) Claim(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	var req ClaimRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("quest_key and level are required"))
		return
	}
	// Legacy one-time quest rewards are frozen: the clawback removed the
	// quest-minted drops/gems, and the catalog is kept read-only until the
	// quests -> profile badges migration lands.
	c.JSON(http.StatusGone, models.ErrorResponse(achievements.ErrQuestsFrozen.Error()))
}

// Reconcile godoc
// @Summary      Top up reworked quest rewards
// @Description  Grants the positive difference for every already-claimed level whose catalog rewards grew ("добрать заслуженное"). Idempotent: repeats grant nothing.
// @Tags         Quests
// @Produce      json
// @Success      200 {object} models.APIResponse
// @Router       /quests/reconcile [post]
// @Security     BearerAuth
func (h *QuestsHandler) Reconcile(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	c.JSON(http.StatusGone, models.ErrorResponse(achievements.ErrQuestsFrozen.Error()))
}

// OpenChest godoc
// @Summary      Open a quest chest
// @Description  Plays the full chest session server-side the moment the modal opens (credited at once, no backing out), and returns the outcome with the tap-by-tap trace the client replays. One chest opens exactly once.
// @Tags         Quests
// @Produce      json
// @Param        id path string true "Chest UUID"
// @Success      200 {object} models.APIResponse
// @Router       /quests/chests/{id}/open [post]
// @Security     BearerAuth
func (h *QuestsHandler) OpenChest(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	c.JSON(http.StatusGone, models.ErrorResponse(achievements.ErrQuestsFrozen.Error()))
}
