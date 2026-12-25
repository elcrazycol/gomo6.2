package crudengine

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/models"
)

// prepareGomosubUpdateScope makes board membership of a GomoSub management
// row immutable: the permission check is bound to the board_id query parameter,
// so a PUT body must never be able to move the row (role, membership, channel,
// category, permission overwrite) into another board. A body board_id equal to
// the scoped board is accepted and stripped; a different one is rejected.
//
// It also validates cross-table board references (channel category / channel
// permission targets) so a manager of board A cannot attach a row to a channel
// or role of board B.
func (h *Engine) prepareGomosubUpdateScope(c *gin.Context, tableName string, data map[string]interface{}) bool {
	scopeBoard := strings.TrimPrefix(c.Query("board_id"), "eq.")
	if scopeBoard == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("board_id is required"))
		return false
	}
	if raw, exists := data["board_id"]; exists {
		if raw == nil || fmt.Sprint(raw) != scopeBoard {
			c.JSON(http.StatusForbidden, models.ErrorResponse("Cannot move a record to another board"))
			return false
		}
		delete(data, "board_id")
	}
	return h.validateGomosubBoardReferences(c, tableName, scopeBoard, data)
}

// validateGomosubCreateRefs validates cross-table board references on POST
// (the permission check already binds board_id from the body for creation).
func (h *Engine) validateGomosubCreateRefs(c *gin.Context, tableName string, data map[string]interface{}) bool {
	scopeBoard, _ := data["board_id"].(string)
	scopeBoard = strings.TrimPrefix(scopeBoard, "eq.")
	if scopeBoard == "" {
		return true
	}
	return h.validateGomosubBoardReferences(c, tableName, scopeBoard, data)
}

// validateGomosubBoardReferences verifies that client-supplied foreign keys
// targeting another board-scoped table reference rows of the same board.
func (h *Engine) validateGomosubBoardReferences(c *gin.Context, tableName, scopeBoard string, data map[string]interface{}) bool {
	check := func(column, refTable string) bool {
		raw, exists := data[column]
		if !exists || raw == nil {
			return true
		}
		id := fmt.Sprint(raw)
		if id == "" || id == "<nil>" {
			return true
		}
		var ok bool
		err := h.db.QueryRowContext(c.Request.Context(),
			"SELECT EXISTS(SELECT 1 FROM "+refTable+" WHERE id = $1 AND board_id = $2)",
			id, scopeBoard).Scan(&ok)
		if err != nil || !ok {
			c.JSON(http.StatusForbidden, models.ErrorResponse(column+" does not belong to this board"))
			return false
		}
		return true
	}

	switch tableName {
	case "channels":
		return check("category_id", "channel_categories")
	case "channel_permissions":
		if !check("channel_id", "channels") {
			return false
		}
		return check("role_id", "gomosub_roles")
	}
	return true
}
