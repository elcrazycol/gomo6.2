package messenger

import (
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gomo6/backend/internal/httpx"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/messenger/realtime"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/storage"
	"github.com/gomo6/backend/internal/websocket"
)

// ─── Get Messages ───────────────────────────────────────────────────────────
// GET /api/v1/messenger/conversations/:id/messages

// GetMessages godoc
// @Summary      Get messages
// @Description  Get messages in a conversation (member only)
// @Tags         Messenger
// @Produce      json
// @Param        id path string true "Conversation ID"
// @Param        limit  query int    false "Max results (1-100)" default(50)
// @Param        before query string false "Cursor: get messages before this message ID"
// @Param        since_event_id query string false "Decimal BIGINT cursor; return messages after this monotonic event cursor"
// @Param        ids query string false "Comma-separated message IDs (max 50): return exactly those messages, chronological"
// @Success      200 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Router       /messenger/conversations/{id}/messages [get]
// @Security     BearerAuth

func (h *MessengerHandler) GetMessages(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	conversationID := c.Param("id")
	if conversationID == "" || !isUUID(conversationID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid conversation_id"))
		return
	}

	// Membership + conversation kind + encryption mode in one round trip.
	access := h.requireMember(c, conversationID, claims.UserID)
	if access == nil {
		return
	}

	// A peer block erases the chat for this viewer: the history (including the
	// pinned/notes lookup mode) reads as empty. The peer's client keeps the real
	// history — only the blocked side is cut off.
	if access.PeerBlockedMe && !access.IsGroup && !access.IsNotes {
		c.JSON(http.StatusOK, models.SuccessResponse([]MessageResponse{}))
		return
	}

	// Specific-message mode (notes pinned strip): a bounded id list instead of
	// a cursor page. It deliberately ignores the cursors.
	if idsRaw := c.Query("ids"); idsRaw != "" {
		ids, valid := parseMessageIDs(idsRaw)
		if !valid {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid ids"))
			return
		}
		messages, byIDsOK := h.fetchMessagesByIDs(c, conversationID, access.IsNotes, access.IsE2E(), ids)
		if !byIDsOK {
			return
		}
		if messages == nil {
			messages = []MessageResponse{}
		}
		c.JSON(http.StatusOK, models.SuccessResponse(messages))
		return
	}

	limit, before, sinceEventRaw, sinceEventID, ok := parseMessageCursor(c)
	if !ok {
		return
	}

	messages, ok := h.fetchMessagePage(c, conversationID, access.IsNotes, access.IsE2E(), limit, before, sinceEventID, sinceEventRaw != "")
	if !ok {
		return
	}

	if messages == nil {
		messages = []MessageResponse{}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(messages))
}

// ─── Edit Message ───────────────────────────────────────────────────────────
// PUT /api/v1/messenger/conversations/:convId/messages/:msgId

// EditMessage godoc
// @Summary      Edit message
// @Description  Edit a message (sender only)
// @Tags         Messenger
// @Accept       json
// @Produce      json
// @Param        id path string true "Conversation ID"
// @Param        msgId path string true "Message ID"
// @Param        request body EditMessageRequest true "New content"
// @Success      200 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /messenger/conversations/{id}/messages/{msgId} [put]
// @Security     BearerAuth
func (h *MessengerHandler) EditMessage(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	conversationID := c.Param("id")
	messageID := c.Param("msgId")
	if !isUUID(conversationID) || !isUUID(messageID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid conversation_id or message_id"))
		return
	}

	var req EditMessageRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}

	if strings.TrimSpace(req.Content) == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("content cannot be empty"))
		return
	}

	// Membership, conversation kind and encryption mode in one round trip.
	access := h.requireMember(c, conversationID, claims.UserID)
	if access == nil {
		return
	}
	if !h.enforceDirectWritePolicy(c, access, claims.UserID) {
		return
	}
	if access.IsService {
		c.JSON(http.StatusForbidden, models.ErrorResponse("This is a notification thread and is read-only"))
		return
	}
	isNotes, isE2E := access.IsNotes, access.IsE2E()

	var encryptedContent string
	var encV int
	var encAlg string
	if isNotes {
		if !strings.HasPrefix(req.Content, notesContentMarker) {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid encrypted note payload"))
			return
		}
		if len(req.Content) > maxNotesContentLen {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("note payload too large"))
			return
		}
		encryptedContent = req.Content
	} else if isE2E {
		if err := validateE2EPayload(req.Content); err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
			return
		}
		alg, _, _ := parseE2EEnvelope(req.Content)
		encAlg = alg
		encryptedContent = req.Content
		encV = e2eEnvelopeVersion
	} else {
		cleanContent, sErr := sanitizeContent(req.Content)
		if sErr != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(sErr.Error()))
			return
		}
		req.Content = cleanContent // keep plaintext for the broadcast below
		encryptedContent, sErr = EncryptContentForConversation(conversationID, cleanContent)
		if sErr != nil {
			httpx.ServerError(c, "encrypt edit content", sErr)
			return
		}
	}

	// The UPDATE repeats membership-relevant message predicates, so a user
	// cannot edit across a conversation boundary even if a message ID is
	// guessed. membership itself was already answered by loadAccess.
	result, err := h.dbFor(c).Exec(`
		UPDATE chat_messages
		SET content = $4, enc_v = $5, enc_alg = $6, is_edited = true, edited_at = NOW(), event_id = nextval('chat_messages_event_id_seq')
		WHERE id = $1 AND conversation_id = $2 AND sender_user_id = $3 AND is_deleted = false AND type NOT IN ('sticker', 'rich')
	`, messageID, conversationID, claims.UserID, encryptedContent, encV, nullString(encAlg))
	if err != nil {
		httpx.ServerError(c, "edit message", err)
		return
	}

	rows, _ := result.RowsAffected()
	if rows == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Message not found or not editable"))
		return
	}

	// Editing the conversation's newest message changes what the chat list
	// shows. Every other edit leaves the preview alone (one indexed lookup).
	previewChanged := false
	if isNewest, checkErr := h.isNewestMessage(c, conversationID, messageID); checkErr == nil && isNewest {
		if refreshErr := h.refreshConversationPreview(c, conversationID, access.IsOpaque()); refreshErr != nil {
			httpx.ServerError(c, "refresh conversation preview", refreshErr)
			return
		}
		previewChanged = true
	}

	queueAfterCommit(c, func() {
		if !isNotes && !isE2E {
			h.enqueueBotEdited(conversationID, claims, messageID, req.Content)
		}
		if h.hub != nil {
			h.bgGo(func() {
				h.broadcastMessageEdited(messageID, req.Content, conversationID, isNotes, isE2E, encV, encAlg)
				if previewChanged {
					// The chat list mirrors the newest message; every member's
					// conversation row must pick up the edited preview (and
					// decrypt it locally for notes/E2E) without a reload.
					payload := map[string]interface{}{
						"conversation_id": conversationID,
						"preview_changed": true,
						"event":           "conversation_updated",
					}
					if memberIDs := h.listConversationMemberIDs(conversationID); len(memberIDs) > 0 {
						payload["recipient_ids"] = memberIDs
					}
					if err := h.hub.PublishToRedis(websocket.RedisChannelChat, websocket.RealtimeEvent{
						Type:    "conversation_updated",
						Payload: payload,
					}); err != nil {
						log.Printf("[Messenger] WS edit preview broadcast error: %v", err)
					}
				}
			})
		}
	})

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"updated": true}))
}

func nullString(s string) interface{} {
	if s == "" {
		return nil
	}
	return s
}

func (h *MessengerHandler) broadcastMessageEdited(msgID, newContent, conversationID string, isNotes, isE2E bool, encV int, encAlg string) {
	h.broadcastMessageEditedWith(msgID, newContent, conversationID, isNotes, isE2E, encV, encAlg, nil, nil, false, false)
}

func (h *MessengerHandler) broadcastMessageEditedWith(
	msgID, newContent, conversationID string,
	isNotes, isE2E bool,
	encV int, encAlg string,
	msgPayload json.RawMessage,
	attachments []Attachment,
	includePayload, includeAttachments bool,
) {
	var payload map[string]interface{}
	if isNotes || isE2E {
		// Forward the client ciphertext verbatim — the hub passes payloads
		// without "encrypted_content" through unchanged, and the device
		// decrypts locally.
		payload = map[string]interface{}{
			"id":              msgID,
			"content":         newContent,
			"conversation_id": conversationID,
			"edited_at":       time.Now().UTC().Format(time.RFC3339),
			"event":           "message_edited",
		}
		if encV > 0 {
			payload["enc"] = map[string]interface{}{"v": encV, "alg": encAlg}
		}
	} else {
		// Encrypt content before Redis broadcast. If encryption fails, drop the
		// event instead of publishing plaintext as if it were ciphertext — the
		// recipient decrypt path would otherwise replace it with a placeholder
		// anyway, and plaintext must never travel over Redis.
		encrypted, err := EncryptContentForConversation(conversationID, newContent)
		if err != nil {
			log.Printf("[Messenger] encrypt edit broadcast: %v — skipping broadcast", err)
			return
		}
		payload = map[string]interface{}{
			"id":                msgID,
			"encrypted_content": encrypted,
			"conversation_id":   conversationID,
			"edited_at":         time.Now().UTC().Format(time.RFC3339),
			"event":             "message_edited",
		}
	}
	if includePayload {
		if len(msgPayload) > 0 && string(msgPayload) != "null" {
			payload["payload"] = msgPayload
		} else {
			payload["payload"] = map[string]interface{}{}
		}
	}
	if includeAttachments {
		if attachments == nil {
			attachments = []Attachment{}
		}
		payload["attachments"] = attachments
	}
	if memberIDs := h.listConversationMemberIDs(conversationID); len(memberIDs) > 0 {
		payload["recipient_ids"] = memberIDs
	}
	if err := h.hub.PublishToRedis(websocket.RedisChannelChat, websocket.RealtimeEvent{
		Type:    "message_edited",
		Payload: payload,
	}); err != nil {
		log.Printf("[Messenger] WS edit broadcast error: %v", err)
	}
}

// ─── Update Notes Meta ───────────────────────────────────────────────────────
// PUT /api/v1/messenger/conversations/:convId/messages/:msgId/notes-meta

// UpdateNotesMeta godoc
// @Summary      Update notes message metadata (pin/folder/tags)
// @Description  Stores the client-encrypted metadata blob for a note verbatim.
// @Tags         Messenger
// @Accept       json
// @Produce      json
// @Param        id path string true "Conversation ID"
// @Param        msgId path string true "Message ID"
// @Param        request body UpdateNotesMetaRequest true "Encrypted metadata blob"
// @Success      200 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /messenger/conversations/{id}/messages/{msgId}/notes-meta [put]
// @Security     BearerAuth
func (h *MessengerHandler) UpdateNotesMeta(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	conversationID := c.Param("id")
	messageID := c.Param("msgId")
	if !isUUID(conversationID) || !isUUID(messageID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid conversation_id or message_id"))
		return
	}

	var req UpdateNotesMetaRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}
	req.Meta = strings.TrimSpace(req.Meta)
	if req.Meta == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("meta is required"))
		return
	}

	// Notes metadata exists only in the personal notes self-chat.
	access := h.requireMember(c, conversationID, claims.UserID)
	if access == nil {
		return
	}
	if !access.IsNotes {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Notes metadata is only available in the notes chat"))
		return
	}

	// Client E2E payload: require the marker and enforce a cap. The blob is
	// stored verbatim — the server must never attempt to decrypt it.
	if !strings.HasPrefix(req.Meta, notesContentMarker) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid encrypted notes metadata"))
		return
	}
	if len(req.Meta) > maxNotesMetaLen {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("notes metadata too large"))
		return
	}

	// Only the author of the note can update its metadata; the UPDATE repeats
	// the message predicates so a guessed message id cannot escape the chat.
	result, err := h.dbFor(c).Exec(`
		UPDATE chat_messages
		SET notes_meta = $1
		WHERE id = $2 AND conversation_id = $3 AND sender_user_id = $4 AND is_deleted = false
	`, req.Meta, messageID, conversationID, claims.UserID)
	if err != nil {
		httpx.ServerError(c, "update notes meta", err)
		return
	}

	rows, _ := result.RowsAffected()
	if rows == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Message not found or not editable"))
		return
	}

	queueAfterCommit(c, func() {
		if h.hub != nil {
			h.bgGo(func() { h.broadcastMessageNotesMeta(messageID, conversationID, req.Meta) })
		}
	})

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"updated": true}))
}

func (h *MessengerHandler) broadcastMessageNotesMeta(msgID, conversationID, meta string) {
	// Forward the client ciphertext verbatim — the hub passes payloads without
	// "encrypted_content" through unchanged, and other devices of the owner
	// decrypt it locally.
	payload := realtime.MessageNotesMeta(conversationID, msgID, meta, h.listConversationMemberIDs(conversationID))
	if err := h.hub.PublishToRedis(websocket.RedisChannelChat, websocket.RealtimeEvent{
		Type:    "message_notes_meta",
		Payload: payload,
	}); err != nil {
		log.Printf("[Messenger] WS notes meta broadcast error: %v", err)
	}
}

// ─── Delete Message ─────────────────────────────────────────────────────────
// DELETE /api/v1/messenger/conversations/:convId/messages/:msgId

// DeleteMessage godoc
// @Summary      Delete message
// @Description  Soft-delete any message in a conversation the caller belongs to (own or peer's)
// @Tags         Messenger
// @Produce      json
// @Param        id path string true "Conversation ID"
// @Param        msgId path string true "Message ID"
// @Success      200 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /messenger/conversations/{id}/messages/{msgId} [delete]
// @Security     BearerAuth
func (h *MessengerHandler) DeleteMessage(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	messageID := c.Param("msgId")
	conversationID := c.Param("id")
	if !isUUID(conversationID) || !isUUID(messageID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid conversation_id or message_id"))
		return
	}

	// Membership is required first. In a private 1:1 / E2E chat only the
	// author may delete a message for everyone: a recipient cannot silently
	// destroy the sender's history (the composer UI does not offer that either).
	// Groups keep the moderation-style rule (any member may remove a message),
	// and notes/service threads are single-account/system surfaces.
	access := h.requireMember(c, conversationID, claims.UserID)
	if access == nil {
		return
	}
	if !access.IsGroup && !access.IsNotes && !access.IsService {
		var isAuthor bool
		err := h.dbFor(c).QueryRow(`
			SELECT sender_user_id = $3
			FROM chat_messages
			WHERE id = $1 AND conversation_id = $2 AND is_deleted = false
		`, messageID, conversationID, claims.UserID).Scan(&isAuthor)
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, models.ErrorResponse("Message not found or already deleted"))
			return
		}
		if err != nil {
			httpx.ServerError(c, "check message author", err)
			return
		}
		if !isAuthor {
			c.JSON(http.StatusForbidden, models.ErrorResponse("Only the sender can delete this message"))
			return
		}
	}

	var canDelete bool
	if err := h.dbFor(c).QueryRow(`
		SELECT EXISTS(
			SELECT 1 FROM chat_messages
			WHERE id = $1 AND conversation_id = $2 AND is_deleted = false
		)
	`, messageID, conversationID).Scan(&canDelete); err != nil {
		httpx.ServerError(c, "check message exists", err)
		return
	}
	if !canDelete {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Message not found or already deleted"))
		return
	}

	// Collect the storage keys BEFORE the rows disappear: after the transaction
	// there is nothing left to tell us which S3 objects to remove.
	attachments, err := h.loadAttachmentKeys(c, messageID)
	if err != nil {
		httpx.ServerError(c, "load attachment keys", err)
		return
	}
	storageKeys := attachmentStorageKeys(attachments)

	// Soft-delete + wipe every recoverable payload. The opaque ciphertext, the
	// structured payload, the notes metadata and even the type/reply hints all
	// go; the row keeps nothing but its identity and the new event_id that
	// tells reconnecting devices to drop the message. No client ever renders a
	// tombstone — history pages filter these rows out entirely.
	result, err := h.dbFor(c).Exec(`
		UPDATE chat_messages
		SET is_deleted = true,
		    content = '',
		    notes_meta = NULL,
		    enc_v = 0,
		    enc_alg = NULL,
		    payload = NULL,
		    type = 'text',
		    is_edited = false,
		    edited_at = NULL,
		    parent_message_id = NULL,
		    event_id = nextval('chat_messages_event_id_seq'),
		    deleted_at = NOW()
		WHERE id = $1
		  AND is_deleted = false
		  AND conversation_id = $2
	`, messageID, conversationID)
	if err != nil {
		httpx.ServerError(c, "delete message", err)
		return
	}
	rows, _ := result.RowsAffected()
	if rows == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Message not found or already deleted"))
		return
	}

	// Cascade the message's satellites (attachments/reactions/voice/receipts)
	// and drop the pin if it pointed here.
	if err := h.deleteMessageArtifacts(c, conversationID, messageID); err != nil {
		httpx.ServerError(c, "delete message artifacts", err)
		return
	}

	// The insert trigger only increments unread counters: without a recompute a
	// deleted message would keep counting in the peer's badge.
	if err := h.recomputeUnreadForOthers(c, conversationID, claims.UserID); err != nil {
		httpx.ServerError(c, "recompute unread", err)
		return
	}

	// The chat list mirrors the newest message: recompute it now that this one
	// is gone (clears the fields when the conversation is now empty).
	if err := h.refreshConversationPreview(c, conversationID, access.IsOpaque()); err != nil {
		httpx.ServerError(c, "refresh conversation preview", err)
		return
	}

	queueAfterCommit(c, func() {
		h.enqueueBotDeleted(conversationID, claims, messageID)
		// Storage cleanup is bounded and best-effort: the message is already
		// gone, and a failed object delete only leaves an unreachable file.
		if len(storageKeys) > 0 {
			h.bgGo(func() { h.deleteStorageObjects(storageKeys) })
		}
		if h.hub == nil {
			return
		}
		h.bgGo(func() {
			memberIDs := h.listConversationMemberIDs(conversationID)
			payload := realtime.MessageDeleted(conversationID, messageID, memberIDs)
			if err := h.hub.PublishToRedis(websocket.RedisChannelChat, websocket.RealtimeEvent{
				Type:    "message_deleted",
				Payload: payload,
			}); err != nil {
				log.Printf("[Messenger] WS delete broadcast error: %v", err)
				return
			}
			// The conversation list must drop the deleted preview too.
			updated := realtime.ConversationUpdated(conversationID, map[string]interface{}{"preview_changed": true}, memberIDs)
			if err := h.hub.PublishToRedis(websocket.RedisChannelChat, websocket.RealtimeEvent{
				Type:    "conversation_updated",
				Payload: updated,
			}); err != nil {
				log.Printf("[Messenger] WS conversation preview broadcast error: %v", err)
			}
		})
	})

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"deleted": true}))
}

// getAttachmentsByMessageIDs fetches attachments for multiple messages in one query
func (h *MessengerHandler) getAttachmentsByMessageIDs(c *gin.Context, messageIDs []string) (map[string][]Attachment, error) {
	if len(messageIDs) == 0 {
		return nil, nil
	}

	// Build IN clause
	placeholders := make([]string, len(messageIDs))
	args := make([]interface{}, len(messageIDs))
	for i, id := range messageIDs {
		placeholders[i] = "$" + strconv.Itoa(i+1)
		args[i] = id
	}

	query := `
		SELECT id, message_id, url, type, name, size, mime, meta, sort_order
		FROM message_attachments
		WHERE message_id IN (` + strings.Join(placeholders, ",") + `)
		ORDER BY message_id, sort_order
	`

	rows, err := h.dbFor(c).Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	result := make(map[string][]Attachment)
	for rows.Next() {
		var att Attachment
		var msgID string
		var meta sql.NullString
		if err := rows.Scan(&att.ID, &msgID, &att.URL, &att.Type, &att.Name, &att.Size, &att.Mime, &meta, &att.SortOrder); err != nil {
			return nil, err
		}
		if meta.Valid {
			att.Meta = &meta.String
		}
		result[msgID] = append(result[msgID], att)
	}
	return result, nil
}

func (h *MessengerHandler) validateAttachments(c *gin.Context, userID string, attachments []AttachmentInput) error {
	if len(attachments) > 10 {
		return fmt.Errorf("too many attachments")
	}
	if h.storage == nil {
		return fmt.Errorf("attachment storage unavailable")
	}
	for _, att := range attachments {
		// The upload endpoint caps a stored object at 50 MB; the message row
		// must accept exactly what could be uploaded, otherwise a large PDF or
		// archive uploads successfully and then fails to send.
		if att.Size <= 0 || att.Size > 50*1024*1024 {
			return fmt.Errorf("invalid attachment size")
		}
		if att.Type == "image" {
			// New image messages must reference the derivative generated by the
			// upload endpoint. Existing rows are read-only legacy data and are
			// handled by the frontend without revalidating them here.
			if att.Meta == nil || strings.TrimSpace(*att.Meta) == "" {
				return fmt.Errorf("image preview metadata is required")
			}
			if len(*att.Meta) > 128*1024 {
				return fmt.Errorf("image metadata is too large")
			}
			var meta struct {
				PreviewKey string `json:"preview_key"`
				LQIP       string `json:"lqip"`
				ThumbHash  string `json:"thumb_hash"`
				Width      int    `json:"width"`
				Height     int    `json:"height"`
			}
			if err := json.Unmarshal([]byte(*att.Meta), &meta); err != nil {
				return fmt.Errorf("invalid image metadata")
			}
			if meta.PreviewKey != att.URL+".preview.jpg" {
				return fmt.Errorf("invalid image preview key")
			}
			// New uploads carry a ThumbHash placeholder (~30 bytes of base64);
			// clients on an older web build still send an inline LQIP data URL.
			// Accept either — never both-empty, never oversized/garbage.
			if meta.ThumbHash != "" {
				if len(meta.ThumbHash) > 128 {
					return fmt.Errorf("invalid image placeholder")
				}
				if _, err := base64.StdEncoding.DecodeString(meta.ThumbHash); err != nil {
					return fmt.Errorf("invalid image placeholder")
				}
			} else if !strings.HasPrefix(meta.LQIP, "data:image/jpeg;base64,") || len(meta.LQIP) > 16*1024 {
				return fmt.Errorf("invalid image placeholder")
			}
			if meta.Width <= 0 || meta.Height <= 0 || meta.Width > 12000 || meta.Height > 12000 {
				return fmt.Errorf("invalid image dimensions")
			}
			previewExists, err := h.storage.ObjectExists(c.Request.Context(), "uploads", meta.PreviewKey)
			if err != nil {
				return fmt.Errorf("image preview validation failed")
			}
			if !previewExists {
				return fmt.Errorf("image preview not found")
			}
		}
		if att.Type == "audio" && att.Meta != nil && strings.TrimSpace(*att.Meta) != "" {
			if err := validateAudioMeta(*att.Meta); err != nil {
				return err
			}
		}
		allowForeign := c.GetBool("allow_bot_forward_attachments")
		if att.URL == "" || strings.Contains(att.URL, "://") ||
			(!allowForeign && !strings.HasPrefix(att.URL, userID+"/messenger/")) {
			return fmt.Errorf("attachment is not owned by the sender")
		}
		if err := storage.ValidateObjectKey(att.URL); err != nil {
			return fmt.Errorf("invalid attachment URL")
		}
		exists, err := h.storage.ObjectExists(c.Request.Context(), "uploads", att.URL)
		if err != nil {
			return fmt.Errorf("attachment validation failed")
		}
		if !exists {
			return fmt.Errorf("attachment not found")
		}
	}
	return nil
}

// insertAttachments inserts attachments for a message in a transaction
func (h *MessengerHandler) insertAttachments(tx *sql.Tx, messageID string, attachments []AttachmentInput) ([]Attachment, error) {
	out := make([]Attachment, 0, len(attachments))
	for i, att := range attachments {
		var id string
		err := tx.QueryRow(`
			INSERT INTO message_attachments (message_id, url, type, name, size, mime, meta, sort_order)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
			RETURNING id
		`, messageID, att.URL, att.Type, att.Name, att.Size, att.Mime, att.Meta, i).Scan(&id)
		if err != nil {
			return nil, err
		}
		out = append(out, Attachment{
			ID: id, URL: att.URL, Type: att.Type, Name: att.Name, Size: att.Size,
			Mime: att.Mime, Meta: att.Meta, SortOrder: i,
		})
	}
	return out, nil
}
