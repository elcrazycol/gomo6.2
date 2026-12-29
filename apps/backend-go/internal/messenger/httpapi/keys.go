// Package httpapi holds thin HTTP adapters for messenger key-directory and
// notes-key endpoints: bind/validate, call service/store through the
// request-scoped DB executor, write JSON. No business logic or SQL lives here.
package httpapi

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/messenger/model"
	"github.com/gomo6/backend/internal/messenger/service"
	"github.com/gomo6/backend/internal/messenger/store"
	"github.com/gomo6/backend/internal/models"
)

// PutDeviceKey handles PUT /messenger/keys.
func PutDeviceKey(c *gin.Context, db store.Executor, userID string) {
	var req model.PutDeviceKeyRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("device_id and public_key are required"))
		return
	}
	req.DeviceID = strings.TrimSpace(req.DeviceID)
	req.PublicKey = strings.TrimSpace(req.PublicKey)
	if req.DeviceID == "" || req.PublicKey == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("device_id and public_key are required"))
		return
	}
	key, err := service.PutDeviceKey(db, userID, req.DeviceID, req.PublicKey, req.Alg)
	if err != nil {
		if strings.Contains(err.Error(), "device_id") || strings.Contains(err.Error(), "public_key") {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
			return
		}
		httpx.ServerError(c, "put device key", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(model.DeviceKeyResponse{
		UserID:    key.UserID,
		DeviceID:  key.DeviceID,
		PublicKey: key.PublicKey,
		Alg:       key.Alg,
		UpdatedAt: key.UpdatedAt,
	}))
}

// ListDeviceKeys handles GET /messenger/keys.
func ListDeviceKeys(c *gin.Context, db store.Executor, userID string) {
	keys, err := service.ListDeviceKeys(db, userID)
	if err != nil {
		httpx.ServerError(c, "list device keys", err)
		return
	}
	out := make([]model.DeviceKeyResponse, 0, len(keys))
	for _, k := range keys {
		out = append(out, model.DeviceKeyResponse{
			UserID: k.UserID, DeviceID: k.DeviceID, PublicKey: k.PublicKey, Alg: k.Alg, UpdatedAt: k.UpdatedAt,
		})
	}
	c.JSON(http.StatusOK, models.SuccessResponse(out))
}

// GetUserKeys handles GET /messenger/users/:userId/keys.
func GetUserKeys(c *gin.Context, db store.Executor, userID string) {
	if !validUUID(userID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user_id"))
		return
	}
	ListDeviceKeys(c, db, userID)
}

// DeleteDeviceKey handles DELETE /messenger/keys/:deviceId.
func DeleteDeviceKey(c *gin.Context, db store.Executor, userID, deviceID string) {
	if strings.TrimSpace(deviceID) == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid device_id"))
		return
	}
	rows, err := service.DeleteDeviceKey(db, userID, deviceID)
	if err != nil {
		httpx.ServerError(c, "delete device key", err)
		return
	}
	if rows == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Device key not found"))
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"deleted": true}))
}

// GetNotesKey handles GET /messenger/notes-key.
func GetNotesKey(c *gin.Context, db store.Executor, userID string) {
	payload, updatedAt, err := store.GetWrappedNotesKey(db, userID)
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusOK, models.SuccessResponse(model.NotesKeyResponse{}))
		return
	}
	if err != nil {
		httpx.ServerError(c, "get notes key", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(model.NotesKeyResponse{
		Payload:   &payload,
		UpdatedAt: &updatedAt,
	}))
}

// PutNotesKey handles PUT /messenger/notes-key.
func PutNotesKey(c *gin.Context, db store.Executor, userID string) {
	var req model.PutNotesKeyRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("invalid key backup payload"))
		return
	}
	payload := strings.TrimSpace(req.Payload)
	updatedAt, err := service.SaveNotesKey(db, userID, payload)
	if err != nil {
		msg := err.Error()
		if strings.HasPrefix(msg, "invalid encrypted") || strings.HasPrefix(msg, "notes key payload") {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(msg))
			return
		}
		httpx.ServerError(c, "put notes key", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"saved": true, "updated_at": updatedAt}))
}

func validUUID(s string) bool {
	if len(s) != 36 {
		return false
	}
	for i, r := range s {
		switch i {
		case 8, 13, 18, 23:
			if r != '-' {
				return false
			}
		default:
			if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F')) {
				return false
			}
		}
	}
	return true
}
