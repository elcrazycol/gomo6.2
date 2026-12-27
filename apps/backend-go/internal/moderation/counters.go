package moderation

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/authz"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
)

// PendingCounters is the lightweight unresolved-work payload used by the
// navigation badges (menu entries, moderation tabs). Every field is filtered
// by the caller's roles: counts the role cannot act on are zero.
type PendingCounters struct {
	OpenReports      int `json:"open_reports"`
	OpenAppeals      int `json:"open_appeals"`
	OpenBugTickets   int `json:"open_bug_tickets"`
	OpenAdminTickets int `json:"open_admin_tickets"`
	OpenTickets      int `json:"open_tickets"`
	Total            int `json:"total"`
}

// GetCounters — GET /api/v1/moderation/counters.
// Available to any staff role that has at least one pending surface: helpers
// get reports+appeals, moderators add admin tickets, developers get bug+admin
// tickets, admins see everything. Developers with no moderation-read role may
// call this endpoint (unlike /moderation/stats) so the menu badge works.
func (h *Handler) GetCounters(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	ctx := c.Request.Context()
	roles, err := authz.LoadRoles(ctx, h.db, claims.UserID)
	if err != nil {
		httpx.ServerError(c, "check role", err)
		return
	}
	canReadMod := roles.CanReadModeration()
	canAdminTickets := roles.CanAccessAdminTickets()
	canBugTickets := roles.CanAccessBugTickets()
	if !canReadMod && !canAdminTickets && !canBugTickets {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Moderation access required"))
		return
	}

	out := PendingCounters{}
	if canReadMod {
		_ = h.db.QueryRowContext(ctx,
			`SELECT COUNT(*)::int FROM content_reports WHERE status = 'open'`).Scan(&out.OpenReports)
		_ = h.db.QueryRowContext(ctx,
			`SELECT COUNT(*)::int FROM sanction_appeals WHERE status = 'open'`).Scan(&out.OpenAppeals)
	}
	if canBugTickets {
		_ = h.db.QueryRowContext(ctx,
			`SELECT COUNT(*)::int FROM support_tickets WHERE status = 'open' AND kind = 'bug'`).Scan(&out.OpenBugTickets)
	}
	if canAdminTickets {
		_ = h.db.QueryRowContext(ctx,
			`SELECT COUNT(*)::int FROM support_tickets WHERE status = 'open' AND kind = 'admin'`).Scan(&out.OpenAdminTickets)
	}
	out.OpenTickets = out.OpenBugTickets + out.OpenAdminTickets
	out.Total = out.OpenReports + out.OpenAppeals + out.OpenTickets
	c.JSON(http.StatusOK, models.SuccessResponse(out))
}
