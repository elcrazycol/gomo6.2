package messenger

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/richmsg"
	"github.com/google/uuid"
	"github.com/lib/pq"
)

// ForwardMessagesRequest is the POST body for forwarding messages into the
// conversation in the route path.
type ForwardMessagesRequest struct {
	SourceConversationID string   `json:"source_conversation_id" binding:"required"`
	MessageIDs           []string `json:"message_ids" binding:"required"`
	// ClientIDs is optional and aligned with MessageIDs; missing entries fall
	// back to fresh UUIDs. Supplying them keeps a retried request idempotent.
	ClientIDs []string `json:"client_ids"`
}

type sourceForwardMessage struct {
	ID                  string
	Content             string
	Type                string
	Payload             []byte
	SentAt              time.Time
	SenderID            string
	SenderUsername      string
	SenderDisplayName   string
	SenderIsBot         bool
	ShowForwardUsername bool
	AttachmentInputs    []AttachmentInput
}

// ForwardMessages godoc
// @Summary      Forward messages
// @Description  Forward one or more messages from a source conversation into this conversation
// @Tags         Messenger
// @Accept       json
// @Produce      json
// @Param        id path string true "Target conversation ID"
// @Param        request body ForwardMessagesRequest true "Source conversation and message ids"
// @Success      200 {object} models.APIResponse
// @Router       /messenger/conversations/{id}/messages/forward [post]
func (h *MessengerHandler) ForwardMessages(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	targetID := c.Param("id")
	if !isUUID(targetID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid conversation_id"))
		return
	}

	var req ForwardMessagesRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}
	sourceID := strings.TrimSpace(req.SourceConversationID)
	if !isUUID(sourceID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid source_conversation_id"))
		return
	}
	if len(req.MessageIDs) == 0 || len(req.MessageIDs) > 100 {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("message_ids must contain 1..100 ids"))
		return
	}
	if len(req.ClientIDs) > 0 && len(req.ClientIDs) != len(req.MessageIDs) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("client_ids must match message_ids length"))
		return
	}

	// Normalize ids (trim, validate UUID, dedupe preserving selection order).
	messageIDs := make([]string, 0, len(req.MessageIDs))
	clientIDs := make([]string, 0, len(req.MessageIDs))
	seen := make(map[string]bool, len(req.MessageIDs))
	for i, raw := range req.MessageIDs {
		id := strings.TrimSpace(raw)
		if !isUUID(id) {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid message id"))
			return
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		messageIDs = append(messageIDs, id)
		if len(req.ClientIDs) > 0 && strings.TrimSpace(req.ClientIDs[i]) != "" {
			clientIDs = append(clientIDs, strings.TrimSpace(req.ClientIDs[i]))
		} else {
			clientIDs = append(clientIDs, uuid.NewString())
		}
	}

	sourceAccess, ok := h.loadAccess(c, sourceID, claims.UserID)
	if !ok || sourceAccess == nil {
		return
	}
	if !sourceAccess.IsMember {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Not a member of the source conversation"))
		return
	}
	// A block erases the 1:1 chat for the blocked side: no history, no media
	// and no forwarding from it. Return the same "not found" shape as erasing
	// the messages, so the block stays invisible.
	if sourceAccess.PeerBlockedMe && !sourceAccess.IsGroup && !sourceAccess.IsNotes {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Message not found"))
		return
	}
	if sourceAccess.IsOpaque() {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Encrypted chats cannot be forwarded yet"))
		return
	}

	targetAccess, ok := h.loadAccess(c, targetID, claims.UserID)
	if !ok || targetAccess == nil {
		return
	}
	if !targetAccess.IsMember {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Not a member of this conversation"))
		return
	}
	if targetAccess.IsService {
		c.JSON(http.StatusForbidden, models.ErrorResponse("This is a notification thread and does not accept messages"))
		return
	}
	if targetAccess.IsOpaque() {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Forwarding into encrypted chats is not supported yet"))
		return
	}
	if !h.enforceDirectWritePolicy(c, targetAccess, claims.UserID) {
		return
	}

	sourceMessages, err := h.loadForwardSourceMessages(c, sourceID, messageIDs)
	if err != nil {
		httpx.ServerError(c, "load source messages", err)
		return
	}
	// Every requested id must resolve to a live message in the source chat.
	ordered := make([]*sourceForwardMessage, 0, len(messageIDs))
	for _, id := range messageIDs {
		msg, found := sourceMessages[id]
		if !found {
			c.JSON(http.StatusNotFound, models.ErrorResponse("Message not found"))
			return
		}
		ordered = append(ordered, msg)
	}

	// Validate/decrypt + encrypt everything BEFORE opening/in the transaction so
	// an invalid message can never leave a half-forwarded batch behind.
	type preparedForward struct {
		source           *sourceForwardMessage
		plainContent     string
		encryptedContent string
		payload          json.RawMessage
		clientID         string
		attachmentInputs []AttachmentInput
		previewBody      string
		hasAttachments   bool
	}
	prepared := make([]preparedForward, 0, len(ordered))
	for i, src := range ordered {
		plainContent := src.Content
		if dec, decErr := decryptContentForConversation(sourceID, src.Content); decErr == nil {
			plainContent = dec
		} else if dec, decErr = decryptContent(src.Content); decErr == nil {
			plainContent = dec
		}
		if src.Type == "rich" {
			if len([]rune(plainContent)) > maxRichContentRunes {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("rich content is too large"))
				return
			}
		} else {
			if len([]rune(plainContent)) > 4000 {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("content exceeds 4000 characters"))
				return
			}
			if hasHTML(plainContent) {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("HTML content is not allowed"))
				return
			}
		}
		if strings.TrimSpace(plainContent) == "" && len(src.AttachmentInputs) == 0 && len(src.Payload) == 0 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Content or attachments required"))
			return
		}

		payloadObj := map[string]json.RawMessage{}
		if len(src.Payload) > 0 {
			var existing map[string]json.RawMessage
			if json.Unmarshal(src.Payload, &existing) == nil {
				for key, value := range existing {
					// Never forward bot keyboards or nested forward metadata as-is.
					if key == "reply_markup" || key == "forward_from" || key == "forward_from_message_id" ||
						key == "forward_from_chat_id" || key == "forward_date" || key == "forward_sender_name" {
						continue
					}
					payloadObj[key] = value
				}
			}
		}
		if src.ShowForwardUsername {
			from := map[string]any{
				"id":       src.SenderID,
				"username": src.SenderUsername,
				"is_bot":   src.SenderIsBot,
				"first_name": func() string {
					if strings.TrimSpace(src.SenderDisplayName) != "" {
						return src.SenderDisplayName
					}
					return src.SenderUsername
				}(),
			}
			fromRaw, _ := json.Marshal(from)
			msgIDRaw, _ := json.Marshal(src.ID)
			convRaw, _ := json.Marshal(sourceID)
			dateRaw, _ := json.Marshal(src.SentAt.UTC().Unix())
			payloadObj["forward_from"] = fromRaw
			payloadObj["forward_from_message_id"] = msgIDRaw
			payloadObj["forward_from_chat_id"] = convRaw
			payloadObj["forward_date"] = dateRaw
		} else {
			// Privacy snapshot: the original author hid their @username in
			// forwards. Later setting changes must not rewrite this message.
			hiddenRaw, _ := json.Marshal(true)
			payloadObj["forward_sender_hidden"] = hiddenRaw
		}
		payloadBytes, encErr := json.Marshal(payloadObj)
		if encErr != nil {
			httpx.ServerError(c, "encode forward payload", encErr)
			return
		}

		encryptedContent, encErr := EncryptContentForConversation(targetID, plainContent)
		if encErr != nil {
			httpx.ServerError(c, "encrypt forwarded content", encErr)
			return
		}

		previewBody := plainContent
		if src.Type == "sticker" {
			previewBody = "Стикер"
		} else if src.Type == "rich" {
			previewBody = richmsg.PlainTextFromContent(plainContent)
			if previewBody == "" {
				previewBody = "Сообщение"
			}
		} else if strings.TrimSpace(previewBody) == "" {
			if label := attachmentPreviewLabel(src.AttachmentInputs); label != "" {
				previewBody = label
			}
		}
		prepared = append(prepared, preparedForward{
			source:           src,
			plainContent:     plainContent,
			encryptedContent: encryptedContent,
			payload:          payloadBytes,
			clientID:         clientIDs[i],
			attachmentInputs: src.AttachmentInputs,
			previewBody:      previewBody,
			hasAttachments:   len(src.AttachmentInputs) > 0,
		})
	}

	tx, ownsTx, err := h.txFor(c)
	if err != nil {
		httpx.ServerError(c, "begin transaction", err)
		return
	}
	defer func() {
		if ownsTx {
			_ = tx.Rollback()
		}
	}()

	type forwardedResult struct {
		msg            MessageResponse
		plainContent   string
		hasAttachments bool
	}
	results := make([]MessageResponse, 0, len(prepared))
	sideEffects := make([]forwardedResult, 0, len(prepared))

	for _, item := range prepared {
		// Normalize the persisted type to the allow-list computed above.
		msgType := item.source.Type
		switch msgType {
		case "text", "media", "voice", "gift", "share", "sticker", "rich":
		default:
			if len(item.attachmentInputs) > 0 {
				msgType = "media"
			} else {
				msgType = "text"
			}
		}
		sendReq := SendMessageRequest{
			Type:     msgType,
			Content:  item.plainContent,
			Payload:  item.payload,
			ClientID: item.clientID,
		}

		msg, err := insertChatMessageRow(tx, targetID, claims.UserID, sendReq, item.encryptedContent, 0, "")
		if errors.Is(err, sql.ErrNoRows) {
			msg, err = h.loadMessageForRetry(c, tx, targetID, item.clientID, false)
			if err != nil {
				httpx.ServerError(c, "load forwarded retry", err)
				return
			}
			msg.SenderUsername = claims.Username
			results = append(results, msg)
			continue
		}
		if err != nil {
			httpx.ServerError(c, "insert forwarded message", err)
			return
		}

		var insertedAttachments []Attachment
		if len(item.attachmentInputs) > 0 {
			insertedAttachments, err = h.insertAttachments(tx, msg.ID, item.attachmentInputs)
			if err != nil {
				httpx.ServerError(c, "insert forwarded attachments", err)
				return
			}
		}

		msg.Content = item.plainContent
		msg.Type = msgType
		msg.Payload = item.payload
		if len(insertedAttachments) > 0 {
			msg.Attachments = insertedAttachments
		}
		msg.SenderUsername = claims.Username
		normalizeMessageEnvelope(&msg)
		results = append(results, msg)
		sideEffects = append(sideEffects, forwardedResult{
			msg:            msg,
			plainContent:   item.plainContent,
			hasAttachments: item.hasAttachments,
		})
	}

	if len(prepared) > 0 {
		if !updateConversationPreview(c, tx, targetID, false, prepared[len(prepared)-1].previewBody, claims.UserID) {
			return
		}
	}

	if ownsTx {
		if err := tx.Commit(); err != nil {
			httpx.ServerError(c, "commit transaction", err)
			return
		}
	}

	queueAfterCommit(c, func() {
		for _, item := range sideEffects {
			scheduleMessageSideEffects(h, targetID, claims, item.msg, false, item.plainContent, item.hasAttachments, false)
		}
	})

	c.JSON(http.StatusOK, models.SuccessResponse(results))
}

// loadForwardSourceMessages reads the requested live messages (with sender
// identity and ordered attachment rows) from the source conversation. It also
// enforces membership indirectly through the already verified source access
// and explicit conversation_id predicate.
func (h *MessengerHandler) loadForwardSourceMessages(c *gin.Context, sourceID string, messageIDs []string) (map[string]*sourceForwardMessage, error) {
	rows, err := h.dbFor(c).Query(`
		SELECT m.id, m.content, m.type, m.payload, m.sent_at,
		       m.sender_user_id::text, u.username, COALESCE(u.display_name, ''),
		       EXISTS(SELECT 1 FROM bots b WHERE b.user_id = u.id AND b.is_active = true),
		       COALESCE(ps.visibility->>'show_forward_username', 'true')::boolean
		FROM chat_messages m
		JOIN users u ON u.id = m.sender_user_id
		LEFT JOIN privacy_settings ps ON ps.user_id = m.sender_user_id
		WHERE m.conversation_id = $1 AND m.id = ANY($2) AND m.is_deleted = false
	`, sourceID, pq.Array(messageIDs))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]*sourceForwardMessage, len(messageIDs))
	for rows.Next() {
		msg := &sourceForwardMessage{}
		var payload []byte
		if err := rows.Scan(
			&msg.ID, &msg.Content, &msg.Type, &payload, &msg.SentAt,
			&msg.SenderID, &msg.SenderUsername, &msg.SenderDisplayName, &msg.SenderIsBot,
			&msg.ShowForwardUsername,
		); err != nil {
			return nil, err
		}
		if len(payload) > 0 {
			msg.Payload = append([]byte(nil), payload...)
		}
		out[msg.ID] = msg
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	attRows, err := h.dbFor(c).Query(`
		SELECT message_id, url, type, name, size, mime, meta
		FROM message_attachments
		WHERE message_id = ANY($1)
		ORDER BY sort_order, created_at
	`, pq.Array(messageIDs))
	if err != nil {
		return nil, err
	}
	defer attRows.Close()
	for attRows.Next() {
		var messageID string
		var att AttachmentInput
		var meta sql.NullString
		if err := attRows.Scan(&messageID, &att.URL, &att.Type, &att.Name, &att.Size, &att.Mime, &meta); err != nil {
			return nil, err
		}
		if meta.Valid {
			value := meta.String
			att.Meta = &value
		}
		if msg, found := out[messageID]; found {
			msg.AttachmentInputs = append(msg.AttachmentInputs, att)
		}
	}
	if err := attRows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}
