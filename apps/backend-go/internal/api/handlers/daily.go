package handlers

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/achievements"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
)

// Daily quest surface: the rotating server-day set. Self only — every read
// settles yesterday (auto-grant + streak), so reads write and there is
// nothing to show another user.

// GetDaily godoc
// @Summary      Daily quests
// @Description  Today's three quests with progress, the streak and unopened daily chests. Settles yesterday first (completed-but-unclaimed auto-grants).
// @Tags         Quests
// @Produce      json
// @Router       /quests/daily [get]
// @Security     BearerAuth
func (h *QuestsHandler) GetDaily(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if h.engine == nil {
		c.JSON(http.StatusServiceUnavailable, models.ErrorResponse("Quests unavailable"))
		return
	}
	progress, err := h.engine.GetDailyProgress(c.Request.Context(), claims.UserID)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(progress))
}

// DailyClaimRequest is the body of POST /quests/daily/claim.
type DailyClaimRequest struct {
	QuestKey string `json:"quest_key" binding:"required"`
}

// ClaimDaily godoc
// @Summary      Claim a daily quest reward
// @Description  Grants one completed quest of today. Closing the set drops the day's chest in the same transaction. Idempotent per (user, day, quest): repeats return 409.
// @Tags         Quests
// @Accept       json
// @Produce      json
// @Param        request body DailyClaimRequest true "Daily quest key"
// @Router       /quests/daily/claim [post]
// @Security     BearerAuth
func (h *QuestsHandler) ClaimDaily(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	var req DailyClaimRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("quest_key is required"))
		return
	}
	if h.engine == nil {
		c.JSON(http.StatusServiceUnavailable, models.ErrorResponse("Quests unavailable"))
		return
	}
	granted, err := h.engine.ClaimDaily(c.Request.Context(), claims.UserID, req.QuestKey)
	switch err {
	case nil:
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"granted": granted}))
	case achievements.ErrQuestUnknown:
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
	case achievements.ErrQuestNotCompleted:
		c.JSON(http.StatusUnprocessableEntity, models.ErrorResponse(err.Error()))
	case achievements.ErrQuestClaimed:
		c.JSON(http.StatusConflict, models.ErrorResponse(err.Error()))
	default:
		httpx.ServerError(c, "claim failed", err)
	}
}
