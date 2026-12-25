package messenger

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
)

// ─── Notes key backup ───────────────────────────────────────────────────────
// The personal notes self-chat is encrypted client-side with a random data key
// (DEK). To make the same notes readable on another device without copying a
// 64-char hex string, the client wraps that DEK with a key derived from a
// passphrase (and a separate recovery code) and stores only the opaque wrapped
// blob here. The server never sees the passphrase, recovery code or DEK.

// notesKeyMarker prefixes the opaque client-encrypted key backup blob.
const notesKeyMarker = "e2ekey1:"

// maxNotesKeyLen caps the wrapped key backup. The payload is a small JSON
// object wrapped with base64 + AES-GCM overhead — this is generous slack.
const maxNotesKeyLen = 8192

// NotesKeyResponse is the caller's wrapped notes key backup.
type NotesKeyResponse struct {
	Payload   *string `json:"payload"`
	UpdatedAt *string `json:"updated_at,omitempty"`
}

// PutNotesKeyRequest is the PUT body for saving a wrapped notes key backup.
type PutNotesKeyRequest struct {
	Payload string `json:"payload" binding:"required,max=8192"`
}

// GetNotesKey returns the caller's wrapped notes key backup.
// GET /api/v1/messenger/notes-key
func (h *MessengerHandler) GetNotesKey(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	var payload, updatedAt string
	err := h.dbFor(c).QueryRow(`
		SELECT payload, updated_at
		FROM messenger_notes_keys
		WHERE user_id = $1
	`, claims.UserID).Scan(&payload, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusOK, models.SuccessResponse(NotesKeyResponse{}))
		return
	}
	if err != nil {
		httpx.ServerError(c, "get notes key", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(NotesKeyResponse{
		Payload:   &payload,
		UpdatedAt: &updatedAt,
	}))
}

// PutNotesKey stores (upserts) the caller's wrapped notes key backup.
// PUT /api/v1/messenger/notes-key
func (h *MessengerHandler) PutNotesKey(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	var req PutNotesKeyRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("invalid key backup payload"))
		return
	}
	payload := strings.TrimSpace(req.Payload)
	if !strings.HasPrefix(payload, notesKeyMarker) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid encrypted notes key payload"))
		return
	}
	if len(payload) > maxNotesKeyLen {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("notes key payload too large"))
		return
	}

	var updatedAt string
	err := h.dbFor(c).QueryRow(`
		INSERT INTO messenger_notes_keys (user_id, payload, updated_at)
		VALUES ($1, $2, NOW())
		ON CONFLICT (user_id)
		DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()
		RETURNING updated_at
	`, claims.UserID, payload).Scan(&updatedAt)
	if err != nil {
		httpx.ServerError(c, "put notes key", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"saved": true, "updated_at": updatedAt}))
}
