package drops

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
)

func writeBotDropsError(c *gin.Context, err error) {
	var de *BotDropsError
	if errors.As(err, &de) {
		c.JSON(de.Status, models.ErrorResponse(de.Message))
		return
	}
	httpx.ServerError(c, "bot drops error", err)
}

// GetBotPayment — GET /api/v1/drops/bot-payments/:id (protected)
// Returns a pending/resolved bot payment request addressed to the current user.
func (h *DropsHandler) GetBotPayment(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if h.botDrops == nil {
		c.JSON(http.StatusServiceUnavailable, models.ErrorResponse("Bot payments unavailable"))
		return
	}
	payment, err := h.botDrops.GetPaymentForUser(c.Request.Context(), claims.UserID, c.Param("id"))
	if err != nil {
		writeBotDropsError(c, err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(payment))
}

// ConfirmBotPayment — POST /api/v1/drops/bot-payments/:id/confirm (protected)
func (h *DropsHandler) ConfirmBotPayment(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if h.botDrops == nil {
		c.JSON(http.StatusServiceUnavailable, models.ErrorResponse("Bot payments unavailable"))
		return
	}
	result, err := h.botDrops.ConfirmPayment(c.Request.Context(), claims.UserID, c.Param("id"))
	if err != nil {
		writeBotDropsError(c, err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(result))
}

// DeclineBotPayment — POST /api/v1/drops/bot-payments/:id/decline (protected)
func (h *DropsHandler) DeclineBotPayment(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	if h.botDrops == nil {
		c.JSON(http.StatusServiceUnavailable, models.ErrorResponse("Bot payments unavailable"))
		return
	}
	payment, err := h.botDrops.DeclinePayment(c.Request.Context(), claims.UserID, c.Param("id"))
	if err != nil {
		writeBotDropsError(c, err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(payment))
}
