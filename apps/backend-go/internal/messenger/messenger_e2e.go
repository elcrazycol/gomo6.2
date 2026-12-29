package messenger

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/messenger/e2e"
	"github.com/gomo6/backend/internal/messenger/httpapi"
	"github.com/gomo6/backend/internal/messenger/model"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/websocket"
)

// requireE2EExperimental writes 403 and returns false when the experimental
// 1:1 E2E endpoints are disabled (see e2e.ExperimentalEnabled).
func requireE2EExperimental(c *gin.Context) bool {
	if e2e.ExperimentalEnabled() {
		return true
	}
	c.JSON(http.StatusForbidden, models.ErrorResponse("E2E encryption is experimental and disabled"))
	return false
}

// parseE2EEnvelope / validateE2EPayload wrap the isolated e2e contract.
func parseE2EEnvelope(content string) (alg, body string, ok bool) {
	return e2e.ParseEnvelope(content)
}

func validateE2EPayload(content string) error {
	return e2e.ValidatePayload(content)
}

type DeviceKeyResponse = model.DeviceKeyResponse
type PutDeviceKeyRequest = model.PutDeviceKeyRequest

// UpdateEncryptionModeRequest toggles a 1:1 conversation between server-side
// and client-side E2E encryption.
type UpdateEncryptionModeRequest struct {
	Mode string `json:"mode" binding:"required,oneof=server e2e"`
}

var (
	errInvalidE2EPayload  = e2e.ErrInvalidPayload
	errE2EPayloadTooLarge = e2e.ErrPayloadTooLarge
)

type errMsg string

func (e errMsg) Error() string { return string(e) }

// validateDeviceKey checks shape constraints not covered by binding tags.
func validateDeviceKey(deviceID, publicKey string) error {
	if strings.TrimSpace(deviceID) == "" || strings.TrimSpace(publicKey) == "" {
		return errMsg("device_id and public_key are required")
	}
	if strings.ContainsAny(deviceID, " \t\n\r") {
		return errMsg("invalid device_id")
	}
	return nil
}

// PutDeviceKey publishes (upserts) the caller's device public key.
// PUT /api/v1/messenger/keys
func (h *MessengerHandler) PutDeviceKey(c *gin.Context) {
	if !requireE2EExperimental(c) {
		return
	}
	claims := ensureAuth(c)
	if claims == nil {
		return
	}
	httpapi.PutDeviceKey(c, h.dbFor(c), claims.UserID)
}

// ListMyKeys returns the caller's own published device keys.
// GET /api/v1/messenger/keys
func (h *MessengerHandler) ListMyKeys(c *gin.Context) {
	if !requireE2EExperimental(c) {
		return
	}
	claims := ensureAuth(c)
	if claims == nil {
		return
	}
	httpapi.ListDeviceKeys(c, h.dbFor(c), claims.UserID)
}

// GetUserKeys returns the public device keys of another user (handshake).
// GET /api/v1/messenger/users/:userId/keys
func (h *MessengerHandler) GetUserKeys(c *gin.Context) {
	if !requireE2EExperimental(c) {
		return
	}
	claims := ensureAuth(c)
	if claims == nil {
		return
	}
	httpapi.GetUserKeys(c, h.dbFor(c), c.Param("userId"))
}

// DeleteDeviceKey removes one of the caller's device keys.
// DELETE /api/v1/messenger/keys/:deviceId
func (h *MessengerHandler) DeleteDeviceKey(c *gin.Context) {
	if !requireE2EExperimental(c) {
		return
	}
	claims := ensureAuth(c)
	if claims == nil {
		return
	}
	httpapi.DeleteDeviceKey(c, h.dbFor(c), claims.UserID, c.Param("deviceId"))
}

// UpdateEncryptionMode switches a 1:1 conversation between server-side and
// client-side E2E encryption. Groups, notes self-chats and service threads
// are rejected: E2E is a 1:1-only mode in this contract.
// POST /api/v1/messenger/conversations/:id/encryption
func (h *MessengerHandler) UpdateEncryptionMode(c *gin.Context) {
	if !requireE2EExperimental(c) {
		return
	}
	claims := ensureAuth(c)
	if claims == nil {
		return
	}
	conversationID := c.Param("id")
	if !isUUID(conversationID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid conversation_id"))
		return
	}
	var req UpdateEncryptionModeRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("mode must be 'server' or 'e2e'"))
		return
	}
	access, accessOK := h.loadAccess(c, conversationID, claims.UserID)
	if !accessOK || access == nil {
		return
	}
	if !access.IsMember {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Not a member of this conversation"))
		return
	}
	if access.IsGroup || access.IsNotes || access.IsService {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("E2E is only available for 1:1 conversations"))
		return
	}
	if !h.enforceDirectWritePolicy(c, access, claims.UserID) {
		return
	}
	if _, err := h.dbFor(c).Exec(
		`UPDATE chat_conversations SET encryption_mode = $2, updated_at = NOW() WHERE id = $1`,
		conversationID, req.Mode,
	); err != nil {
		httpx.ServerError(c, "update encryption mode", err)
		return
	}
	queueAfterCommit(c, func() {
		if h.hub == nil {
			return
		}
		payload := map[string]interface{}{
			"conversation_id": conversationID,
			"encryption_mode": req.Mode,
			"event":           "conversation_updated",
		}
		if memberIDs := h.listConversationMemberIDs(conversationID); len(memberIDs) > 0 {
			payload["recipient_ids"] = memberIDs
		}
		_ = h.hub.PublishToRedis(websocket.RedisChannelChat, websocket.RealtimeEvent{
			Type:    "conversation_updated",
			Payload: payload,
		})
	})
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"encryption_mode": req.Mode}))
}
