package messenger

import (
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/messenger/httpapi"
	"github.com/gomo6/backend/internal/messenger/model"
	"github.com/gomo6/backend/internal/messenger/service"
)

type NotesKeyResponse = model.NotesKeyResponse
type PutNotesKeyRequest = model.PutNotesKeyRequest

// ─── Notes key backup ───────────────────────────────────────────────────────
// The personal notes self-chat is encrypted client-side with a random data key
// (DEK). To make the same notes readable on another device without copying a
// 64-char hex string, the client wraps that DEK with a key derived from a
// passphrase (and a separate recovery code) and stores only the opaque wrapped
// blob here. The server never sees the passphrase, recovery code or DEK.

// notesKeyMarker prefixes the opaque client-encrypted key backup blob.
const notesKeyMarker = service.NotesKeyMarker

// maxNotesKeyLen caps the wrapped key backup. The payload is a small JSON
// object wrapped with base64 + AES-GCM overhead — this is generous slack.
const maxNotesKeyLen = service.MaxNotesKeyLen

// NotesKeyResponse is the caller's wrapped notes key backup.

// PutNotesKeyRequest is the PUT body for saving a wrapped notes key backup.

// GetNotesKey returns the caller's wrapped notes key backup.
// GET /api/v1/messenger/notes-key
func (h *MessengerHandler) GetNotesKey(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}
	httpapi.GetNotesKey(c, h.dbFor(c), claims.UserID)
}

// PutNotesKey stores (upserts) the caller's wrapped notes key backup.
// PUT /api/v1/messenger/notes-key
func (h *MessengerHandler) PutNotesKey(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}
	httpapi.PutNotesKey(c, h.dbFor(c), claims.UserID)
}
