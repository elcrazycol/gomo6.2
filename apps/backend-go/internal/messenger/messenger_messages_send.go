package messenger

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/logsafe"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/push"
	"github.com/gomo6/backend/internal/richmsg"
	"github.com/google/uuid"
)

// ─── Send Message ───────────────────────────────────────────────────────────
// POST /api/v1/messenger/conversations/:id/messages

// SendMessage godoc
// @Summary      Send message
// @Description  Send a message to a conversation
// @Tags         Messenger
// @Accept       json
// @Produce      json
// @Param        id path string true "Conversation ID"
// @Param        request body SendMessageRequest true "Message content"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Router       /messenger/conversations/{id}/messages [post]
// @Security     BearerAuth

// acknowledgeDroppedMessage answers a send into a chat whose owner blocked the
// caller with the same shape a real send returns, while storing and delivering
// nothing. The client replaces its optimistic bubble with this echo, so the
// composer behaves normally and the sender learns nothing from the network.
func (h *MessengerHandler) acknowledgeDroppedMessage(c *gin.Context, conversationID string, claims *auth.Claims, req SendMessageRequest, cleanContent string) {
	now := time.Now().UTC()
	echo := MessageResponse{
		ID:             uuid.NewString(),
		EventID:        "0",
		ConversationID: conversationID,
		SenderUserID:   claims.UserID,
		SenderUsername: claims.Username,
		Type:           req.Type,
		Content:        cleanContent,
		SentAt:         now.Format(time.RFC3339Nano),
		ClientID:       req.ClientID,
	}
	if echo.Type == "" {
		echo.Type = "text"
	}
	if len(req.Payload) > 0 {
		echo.Payload = req.Payload
	}
	if len(req.Attachments) > 0 {
		echo.Attachments = buildAttachmentResponse(req.Attachments)
	}
	normalizeMessageEnvelope(&echo)
	c.JSON(http.StatusOK, models.SuccessResponse(echo))
}

func (h *MessengerHandler) SendMessage(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}

	conversationID := c.Param("id")
	if !isUUID(conversationID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid conversation_id"))
		return
	}

	var req SendMessageRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}

	if len(req.Payload) > 0 && !c.GetBool("is_bot") {
		var probe map[string]json.RawMessage
		if json.Unmarshal(req.Payload, &probe) == nil {
			if _, has := probe["reply_markup"]; has {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("reply_markup is only allowed for bots"))
				return
			}
		}
	}
	hasSticker := req.Type == "sticker"
	isRich := req.Type == "rich"
	if isRich {
		if !c.GetBool("is_bot") {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Rich messages are only allowed for bots"))
			return
		}
		if _, richErr := richmsg.Decode(strings.TrimSpace(req.Content)); richErr != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid rich message content"))
			return
		}
	}
	if hasSticker {
		canonicalPayload, stickerErr := h.resolveStickerPayload(c, claims.UserID, req.Payload)
		if stickerErr != nil {
			status := http.StatusBadRequest
			if errors.Is(stickerErr, sql.ErrNoRows) {
				status = http.StatusNotFound
			}
			c.JSON(status, models.ErrorResponse(stickerErr.Error()))
			return
		}
		req.Payload = canonicalPayload
		req.Content = ""
	}
	cleanContent := strings.TrimSpace(req.Content)
	if cleanContent == "" && len(req.Attachments) == 0 && len(req.Payload) == 0 {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Content or attachments required"))
		return
	}
	// If a client sends typed share payload without raw content, synthesize the
	// canonical __SHARE__ token so older clients and preview logic see it.
	if cleanContent == "" && req.Type == "share" && len(req.Payload) > 0 {
		var sharePayload struct {
			TargetType string `json:"target_type"`
			TargetID   string `json:"target_id"`
		}
		if json.Unmarshal(req.Payload, &sharePayload) == nil &&
			(sharePayload.TargetType == "thread" || sharePayload.TargetType == "wall") &&
			sharePayload.TargetID != "" {
			cleanContent = fmt.Sprintf("__SHARE__:%s:%s", sharePayload.TargetType, sharePayload.TargetID)
		}
	}
	if cleanContent == "" && len(req.Attachments) == 0 && !hasSticker {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Content or attachments required"))
		return
	}

	// Service threads are read-only; the conversation kind, encryption mode and
	// membership all come from one access query. Membership is answered first so
	// a non-member learns nothing about the conversation's kind.
	access, ok := h.loadAccess(c, conversationID, claims.UserID)
	if !ok || access == nil {
		return
	}
	inlineBot := c.GetBool("allow_bot_inline_send") && c.GetBool("is_bot")
	if !access.IsMember && !inlineBot {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Not a member of this conversation"))
		return
	}
	if inlineBot && (access.IsGroup || access.IsNotes || access.IsService) {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Inline bot messages are only allowed in private 1:1 chats"))
		return
	}
	if access.IsService {
		c.JSON(http.StatusForbidden, models.ErrorResponse("This is a notification thread and does not accept messages"))
		return
	}

	// A peer block is invisible to the sender: the message is acknowledged like
	// any other and then dropped (never stored, never delivered). The sender's
	// own view of this chat is erased anyway, so nothing reappears on reload —
	// and the blocker never receives it.
	if access.PeerBlockedMe && !access.IsGroup && !access.IsNotes {
		h.acknowledgeDroppedMessage(c, conversationID, claims, req, cleanContent)
		return
	}

	// 1:1 policy: blocks (either direction) and a friends-only inbox are
	// enforced on every send, not only when the chat is created. Inline bot
	// results are explicitly requested by the user, so the bot-vs-peer policy
	// does not apply to them.
	if !inlineBot && !h.enforceDirectWritePolicy(c, access, claims.UserID) {
		return
	}

	// Opaque conversations (notes / e2e) carry client ciphertext: the server
	// stores the blob verbatim and never holds the key.
	isNotes, isE2E := access.IsNotes, access.IsE2E()
	opaque := access.IsOpaque()

	encryptedContent, encV, encAlg, prepared := prepareOutgoingContent(c, conversationID, isNotes, isE2E, cleanContent, len(req.Attachments) > 0 || hasSticker, isRich)
	if !prepared {
		return
	}

	// Validate attachment ownership and object existence before inserting the
	// message. This prevents a failed attachment check from leaving a message
	// row behind in a middleware-owned transaction.
	if len(req.Attachments) > 0 {
		if err := h.validateAttachments(c, claims.UserID, req.Attachments); err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
			return
		}
	}

	// Use the request-scoped transaction supplied by middleware. The fallback
	// transaction is only for direct handler tests/legacy callers.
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

	// ON CONFLICT avoids aborting the transaction on an idempotent retry. That
	// matters when this handler is running inside the middleware transaction:
	// after a constraint error PostgreSQL would reject every subsequent query.
	msg, err := insertChatMessageRow(tx, conversationID, claims.UserID, req, encryptedContent, encV, encAlg)
	if err == sql.ErrNoRows {
		// Idempotent retry: read the already-persisted message in the same tx.
		msg, err = h.loadMessageForRetry(c, tx, conversationID, req.ClientID, opaque)
		if err == nil {
			c.JSON(http.StatusOK, models.SuccessResponse(msg))
			return
		}
	}
	if err != nil {
		httpx.ServerError(c, "insert message", err)
		return
	}

	// Persist only attachment references that were validated before the message
	// insert. A client cannot attach an arbitrary URL or another user's key.
	var insertedAttachments []Attachment
	if len(req.Attachments) > 0 {
		var insErr error
		insertedAttachments, insErr = h.insertAttachments(tx, msg.ID, req.Attachments)
		if insErr != nil {
			httpx.ServerError(c, "insert attachments", insErr)
			return
		}
	}

	// Return plaintext only after the server has persisted its ciphertext.
	// For opaque conversations the "plaintext" IS the client ciphertext.
	msg.Content = cleanContent
	msg.Type = req.Type
	if len(req.Payload) > 0 {
		msg.Payload = req.Payload
	}
	if encV > 0 {
		msg.Enc = &MessageEnc{V: encV, Alg: encAlg}
	}
	if len(req.Attachments) > 0 {
		if len(insertedAttachments) > 0 {
			msg.Attachments = insertedAttachments
		} else {
			msg.Attachments = buildAttachmentResponse(req.Attachments)
		}
	}
	normalizeMessageEnvelope(&msg)

	// A message whose only content is its files has blank text: preview the
	// media kind («📷 Фото», «🎬 Видео», «Голосовое сообщение»…) instead of
	// leaving the chat list looking empty, as if the send never happened.
	previewBody := cleanContent
	if hasSticker {
		previewBody = "Стикер"
	} else if isRich {
		previewBody = richmsg.PlainTextFromContent(cleanContent)
		if previewBody == "" {
			previewBody = "Сообщение"
		}
	} else if strings.TrimSpace(previewBody) == "" {
		if label := attachmentPreviewLabel(req.Attachments); label != "" {
			previewBody = label
		}
	}
	if !updateConversationPreview(c, tx, conversationID, opaque, previewBody, claims.UserID) {
		return
	}

	// Commit only a handler-owned transaction. Route middleware commits the
	// request-scoped transaction after the handler returns, so the preview and
	// message are committed atomically there.
	if ownsTx {
		if err := tx.Commit(); err != nil {
			httpx.ServerError(c, "commit transaction", err)
			return
		}
	}

	// These side effects must run only after the middleware-owned transaction
	// commits. Otherwise a client can fetch a message before PostgreSQL exposes
	// it.
	queueAfterCommit(c, func() {
		scheduleMessageSideEffects(h, conversationID, claims, msg, opaque, cleanContent, len(req.Attachments) > 0, isE2E)
	})

	c.JSON(http.StatusOK, models.SuccessResponse(msg))
}

// resolveStickerPayload validates a sticker message payload and returns the
// canonical snapshot stored on the message. The client only names the sticker
// id; the server resolves the image from the sticker table (enforcing pack
// visibility), so a crafted payload can never inject an arbitrary URL.
func (h *MessengerHandler) resolveStickerPayload(c *gin.Context, userID string, raw json.RawMessage) (json.RawMessage, error) {
	var probe struct {
		StickerID string `json:"sticker_id"`
	}
	if len(raw) == 0 || json.Unmarshal(raw, &probe) != nil || strings.TrimSpace(probe.StickerID) == "" {
		return nil, fmt.Errorf("sticker_id is required")
	}
	stickerID := strings.TrimSpace(probe.StickerID)
	if !isUUID(stickerID) {
		return nil, fmt.Errorf("invalid sticker_id")
	}
	var stickerIDOut, packID, name, imageURL string
	var isAnimated bool
	err := h.dbFor(c).QueryRow(`
		SELECT s.id, s.pack_id, s.name, s.image_url, s.is_animated
		FROM stickers s
		JOIN sticker_packs p ON p.id = s.pack_id
		WHERE s.id = $1 AND (
			p.is_public = TRUE OR p.author_id = $2 OR EXISTS (
				SELECT 1 FROM user_sticker_subscriptions us
				WHERE us.user_id = $2 AND us.pack_id = p.id
			)
		)
	`, stickerID, userID).Scan(&stickerIDOut, &packID, &name, &imageURL, &isAnimated)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, fmt.Errorf("sticker not found: %w", sql.ErrNoRows)
		}
		return nil, err
	}
	canonical := map[string]interface{}{
		"sticker_id":  stickerIDOut,
		"pack_id":     packID,
		"image_url":   imageURL,
		"name":        name,
		"is_animated": isAnimated,
	}
	// Forwarded/copied stickers carry server-owned forward metadata (and bots
	// may attach reply_markup). Keep only those known keys around the canonical
	// sticker snapshot; any other client-supplied payload fields are discarded.
	if len(raw) > 0 {
		var existing map[string]json.RawMessage
		if json.Unmarshal(raw, &existing) == nil {
			for _, key := range []string{
				"forward_from", "forward_from_message_id", "forward_from_chat_id",
				"forward_date", "forward_sender_hidden", "reply_markup",
			} {
				if value, ok := existing[key]; ok && len(value) > 0 {
					canonical[key] = value
				}
			}
		}
	}
	payload, mErr := json.Marshal(canonical)
	if mErr != nil {
		return nil, mErr
	}
	return payload, nil
}

// prepareOutgoingContent validates and encrypts the outgoing message content.
// Notes conversations require the client-E2E marker and enforce a generous cap
// (base64 of up to ~4k runes of plaintext); the blob is stored verbatim — the
// server must never attempt to decrypt it. E2E 1:1 conversations require the
// `e2e1:<alg>:...` envelope with the same verbatim rule (an attachment-only
// message has no envelope, exactly like a regular attachment-only message).
// Regular conversations validate the plaintext before server-side encryption.
// On any rejection it writes the error response and returns ok=false.
const maxRichContentRunes = 30000

func prepareOutgoingContent(c *gin.Context, conversationID string, isNotes, isE2E bool, cleanContent string, hasAttachments bool, isRich bool) (encrypted string, encV int, encAlg string, ok bool) {
	if isNotes {
		// Client E2E payload: require the marker and enforce a generous cap
		// (base64 of up to ~4k runes of plaintext). Stored verbatim — the
		// server must never attempt to decrypt it.
		if cleanContent != "" {
			if !strings.HasPrefix(cleanContent, notesContentMarker) {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid encrypted note payload"))
				return "", 0, "", false
			}
			if len(cleanContent) > maxNotesContentLen {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("note payload too large"))
				return "", 0, "", false
			}
		}
		return cleanContent, 0, "", true
	}
	if isE2E {
		// Opaque 1:1 E2E payload: require the versioned envelope, enforce the
		// cap, and record the envelope version for clients. Stored verbatim —
		// the server must never attempt to decrypt it. An attachment-only
		// message (no caption) is allowed and carries no envelope.
		if cleanContent == "" {
			if !hasAttachments {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("Content required"))
				return "", 0, "", false
			}
			return "", 0, "", true
		}
		if err := validateE2EPayload(cleanContent); err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
			return "", 0, "", false
		}
		alg, _, _ := parseE2EEnvelope(cleanContent)
		return cleanContent, e2eEnvelopeVersion, alg, true
	}

	// Regular server-encrypted message: validate plaintext before encryption.
	if isRich {
		if len([]rune(cleanContent)) > maxRichContentRunes {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("rich content is too large"))
			return "", 0, "", false
		}
	} else {
		if len([]rune(cleanContent)) > 4000 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("content exceeds 4000 characters"))
			return "", 0, "", false
		}
		if hasHTML(cleanContent) {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("HTML content is not allowed"))
			return "", 0, "", false
		}
	}
	encryptedContent, err := EncryptContentForConversation(conversationID, cleanContent)
	if err != nil {
		httpx.ServerError(c, "encrypt content", err)
		return "", 0, "", false
	}
	return encryptedContent, 0, "", true
}

// insertChatMessageRow persists a message with ON CONFLICT DO NOTHING so an
// idempotent retry cannot abort the middleware-owned transaction. ErrNoRows
// from the RETURNING clause signals that the row already existed — the caller
// must read it back instead.
func insertChatMessageRow(tx *sql.Tx, conversationID, userID string, req SendMessageRequest, encryptedContent string, encV int, encAlg string) (MessageResponse, error) {
	var msg MessageResponse
	msg.EncryptedContent = encryptedContent
	var parentID, editedAt sql.NullString
	msgType := req.Type
	if msgType == "" {
		msgType = "text"
	}
	var payloadParam interface{}
	if len(req.Payload) > 0 && string(req.Payload) != "null" {
		payloadParam = string(req.Payload)
	}
	var encAlgParam interface{}
	if encAlg != "" {
		encAlgParam = encAlg
	}
	var encVScan sql.NullInt64
	var encAlgScan sql.NullString
	var payloadScan []byte
	err := tx.QueryRow(`
		INSERT INTO chat_messages (conversation_id, sender_user_id, content, client_id, parent_message_id, type, payload, enc_v, enc_alg)
		VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
		ON CONFLICT (conversation_id, client_id) DO NOTHING
		RETURNING event_id, id, conversation_id, sender_user_id, parent_message_id,
			content, type, payload, enc_v, enc_alg, is_edited, is_deleted, edited_at, sent_at, client_id
	`, conversationID, userID, encryptedContent, req.ClientID, req.ParentMessageID, msgType, payloadParam, encV, encAlgParam).Scan(
		&msg.EventID, &msg.ID, &msg.ConversationID, &msg.SenderUserID, &parentID,
		&msg.Content, &msg.Type, &payloadScan, &encVScan, &encAlgScan, &msg.IsEdited, &msg.IsDeleted,
		&editedAt, &msg.SentAt, &msg.ClientID,
	)
	if err != nil {
		return msg, err
	}
	if len(payloadScan) > 0 {
		msg.Payload = append(json.RawMessage(nil), payloadScan...)
	}
	setMessageEnc(&msg, encVScan, encAlgScan)
	if parentID.Valid {
		msg.ParentMessageID = &parentID.String
	}
	if editedAt.Valid {
		s := editedAt.String
		msg.EditedAt = &s
	}
	return msg, nil
}

// loadMessageForRetry reloads the message an idempotent replay hit
// (ON CONFLICT DO NOTHING) and — for regular conversations — resolves its
// plaintext so the client sees decryptable content instead of raw ciphertext.
func (h *MessengerHandler) loadMessageForRetry(c *gin.Context, tx *sql.Tx, conversationID, clientID string, opaque bool) (MessageResponse, error) {
	var msg MessageResponse
	var parentID, editedAt sql.NullString
	var encVScan sql.NullInt64
	var encAlgScan sql.NullString
	var payloadScan []byte
	err := tx.QueryRow(`
		SELECT event_id, id, conversation_id, sender_user_id, parent_message_id,
			content, type, payload, enc_v, enc_alg, is_edited, is_deleted, edited_at, sent_at, client_id
		FROM chat_messages
		WHERE conversation_id = $1 AND client_id = $2
	`, conversationID, clientID).Scan(
		&msg.EventID, &msg.ID, &msg.ConversationID, &msg.SenderUserID, &parentID,
		&msg.Content, &msg.Type, &payloadScan, &encVScan, &encAlgScan, &msg.IsEdited, &msg.IsDeleted,
		&editedAt, &msg.SentAt, &msg.ClientID,
	)
	if err != nil {
		return msg, err
	}
	if len(payloadScan) > 0 {
		msg.Payload = append(json.RawMessage(nil), payloadScan...)
	}
	setMessageEnc(&msg, encVScan, encAlgScan)
	if !opaque {
		decryptMessageContent(conversationID, &msg)
	}
	if parentID.Valid {
		msg.ParentMessageID = &parentID.String
	}
	if editedAt.Valid {
		s := editedAt.String
		msg.EditedAt = &s
	}
	atts, _ := h.getAttachmentsByMessageIDs(c, []string{msg.ID})
	if a, ok := atts[msg.ID]; ok {
		msg.Attachments = a
	}
	return msg, nil
}

// buildAttachmentResponse mirrors the validated attachment inputs into the
// response shape, keeping the client-supplied sort order.
func buildAttachmentResponse(attachments []AttachmentInput) []Attachment {
	out := make([]Attachment, len(attachments))
	for i, att := range attachments {
		out[i] = Attachment{
			Type:      att.Type,
			URL:       att.URL,
			Name:      att.Name,
			Size:      att.Size,
			Mime:      att.Mime,
			Meta:      att.Meta,
			SortOrder: i,
		}
	}
	return out
}

// updateConversationPreview refreshes the conversation's last-message preview
// in the same transaction as the message. This keeps the request-scoped RLS
// binding intact and avoids using a closed tx from a background goroutine.
// For opaque conversations (notes / e2e) the preview must be the full client
// ciphertext — truncating it would break local decryption (GCM
// authentication); the device decrypts the preview locally.
func updateConversationPreview(c *gin.Context, tx *sql.Tx, conversationID string, opaque bool, cleanContent, userID string) bool {
	previewContent := cleanContent
	if !opaque {
		previewContent = truncatePreview(cleanContent)
	}
	var encryptedPreview string
	if opaque {
		encryptedPreview = previewContent
	} else {
		var encErr error
		encryptedPreview, encErr = EncryptContentForConversation(conversationID, previewContent)
		if encErr != nil {
			httpx.ServerError(c, "encrypt preview", encErr)
			return false
		}
	}
	if _, err := tx.Exec(`
		UPDATE chat_conversations
		SET last_message_preview = $1, last_message_sender_id = $2, updated_at = NOW()
		WHERE id = $3
	`, encryptedPreview, userID, conversationID); err != nil {
		httpx.ServerError(c, "update conversation preview", err)
		return false
	}
	return true
}

// scheduleMessageSideEffects registers the post-commit side effects of a sent
// message: the realtime broadcast and — outside opaque conversations — the Web
// Push (PWA) delivery. Notes (self-chat) have no other members, so nothing is
// sent. E2E conversations get a generic push body: the server cannot read the
// opaque ciphertext and must never put it into a notification.
//
// There is deliberately NO data-cache invalidation here: the shared
// DataCacheMiddleware skips every /messenger path (real-time contract), so the
// old Redis SCAN on each message only walked the whole keyspace to delete
// nothing.
func scheduleMessageSideEffects(h *MessengerHandler, conversationID string, claims *auth.Claims, msg MessageResponse, opaque bool, cleanContent string, hasAttachments bool, isE2E bool) {
	if !opaque {
		h.enqueueBotMessage(conversationID, claims, msg, cleanContent)
	}
	if h.hub != nil {
		publishPool.Go(func() { h.broadcastNewMessage(conversationID, msg, claims, opaque) })
	}
	if opaque && !isE2E {
		return
	}
	pushContent := cleanContent
	if msg.Type == "sticker" {
		pushContent = "Стикер"
	} else if msg.Type == "rich" {
		if richText := richmsg.PlainTextFromContent(cleanContent); richText != "" {
			pushContent = richText
		} else {
			pushContent = "Сообщение"
		}
	}
	body := messagePushBody(pushContent, hasAttachments)
	if isE2E && msg.Type != "sticker" {
		// Never leak opaque ciphertext into a push notification.
		body = messagePushBody("", hasAttachments)
	}
	publishPool.Go(func() {
		h.deliverMessagePush(context.Background(), conversationID, claims.UserID, claims.Username, body)
	})
} // messagePushBody builds the short human-readable push body for a message:
// the plaintext when present, otherwise a placeholder for an attachment-only
// message. Truncated so a long message never floods the OS notification.
func messagePushBody(content string, hasAttachments bool) string {
	const max = 140
	trimmed := strings.TrimSpace(content)
	runes := []rune(trimmed)
	if len(runes) > max {
		trimmed = string(runes[:max]) + "…"
	}
	if trimmed == "" && hasAttachments {
		return "📎 Вложение"
	}
	if trimmed == "" {
		return "Новое сообщение"
	}
	return trimmed
}

// deliverMessagePush sends a Web Push to every conversation member except the
// sender and muted members. push.Service.SendToUser additionally honors the
// recipient's per-type push preferences (notifType "message"), so a user who
// turned off message pushes receives nothing here even though they still get
// the in-app unread badge. Best-effort: failures are logged, never propagated
// (the message is already committed and delivered over WebSocket).
func (h *MessengerHandler) deliverMessagePush(ctx context.Context, conversationID, senderID, senderUsername, body string) {
	if h.push == nil {
		return
	}

	// Other, non-muted members only. The sender gets nothing (they already see
	// the message); muted conversations stay quiet for the recipient.
	rows, err := h.db.QueryContext(ctx, `
		SELECT user_id FROM chat_members
		WHERE conversation_id = $1 AND user_id != $2 AND COALESCE(is_muted, false) = false
	`, conversationID, senderID)
	if err != nil {
		logsafe.Printf("[Messenger] list push recipients %s: %v", conversationID, err)
		return
	}
	defer rows.Close()

	var recipients []string
	for rows.Next() {
		var uid string
		if err := rows.Scan(&uid); err != nil {
			log.Printf("[Messenger] scan push recipient: %v", err)
			return
		}
		recipients = append(recipients, uid)
	}
	if err := rows.Err(); err != nil {
		log.Printf("[Messenger] push recipients rows error: %v", err)
		return
	}

	for _, recipientID := range recipients {
		h.push.SendToUser(ctx, recipientID, "message", push.Notification{
			Title: "@" + senderUsername,
			Body:  body,
			URL:   "/messages",
			Icon:  "/pwa-192x192.png",
		})
	}
}

func (h *MessengerHandler) broadcastNewMessage(convID string, msg MessageResponse, claims *auth.Claims, opaque bool) {
	// Broadcast encrypted content, not decrypted — Redis sees ciphertext only.
	// For opaque conversations the "ciphertext" is the client-side E2E blob the
	// client sent; it is forwarded verbatim under the plain "content" key so
	// the hub passes it through unchanged and the owning device decrypts it
	// locally.
	payload := gin.H{
		"id":                msg.ID,
		"event_id":          msg.EventID,
		"conversation_id":   msg.ConversationID,
		"sender_user_id":    msg.SenderUserID,
		"parent_message_id": msg.ParentMessageID,
		"type":              msg.Type,
		"is_edited":         msg.IsEdited,
		"is_deleted":        msg.IsDeleted,
		"edited_at":         msg.EditedAt,
		"sent_at":           msg.SentAt,
		"client_id":         msg.ClientID,
		"sender_username":   claims.Username,
	}
	if len(msg.Payload) > 0 {
		payload["payload"] = msg.Payload
	}
	if msg.Enc != nil {
		payload["enc"] = gin.H{"v": msg.Enc.V, "alg": msg.Enc.Alg}
	}
	if opaque {
		payload["content"] = msg.Content
	} else {
		payload["encrypted_content"] = msg.EncryptedContent
	}
	if len(msg.Attachments) > 0 {
		payload["attachments"] = msg.Attachments
	}
	if memberIDs := h.listConversationMemberIDs(convID); len(memberIDs) > 0 {
		payload["recipient_ids"] = memberIDs
	}
	if err := h.hub.PublishNewChatMessage(payload); err != nil {
		log.Printf("[Messenger] WS broadcast error: %v", err)
	}
}
