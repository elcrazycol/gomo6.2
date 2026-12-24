package messenger

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/crypto"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/lib/pq"
)

// parseMessageCursor reads the pagination and reconnect-delta cursor of a
// GetMessages request. The two cursor modes are deliberately mutually
// exclusive so a reconnect cannot silently turn into an unrelated backwards
// page. On invalid input it writes a 400 and returns ok=false.
func parseMessageCursor(c *gin.Context) (limit int, before string, sinceEventRaw string, sinceEventID int64, ok bool) {
	limit = 50
	before = c.Query("before")
	sinceEventRaw = c.Query("since_event_id")
	if before != "" && sinceEventRaw != "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("before and since_event_id cannot be combined"))
		return 0, "", "", 0, false
	}
	if sinceEventRaw != "" {
		var parseErr error
		sinceEventID, parseErr = strconv.ParseInt(sinceEventRaw, 10, 64)
		if parseErr != nil || sinceEventID < 0 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid since_event_id"))
			return 0, "", "", 0, false
		}
	}
	if l := c.Query("limit"); l != "" {
		if n, err := strconv.Atoi(l); err == nil && n > 0 && n <= 100 {
			limit = n
		}
	}
	return limit, before, sinceEventRaw, sinceEventID, true
}

// buildMessageSelectColumns returns the lean message projection of GetMessages.
// Notes conversations additionally carry client-encrypted metadata
// (pin/folder/tags): the column is selected only for the notes self-chat so
// regular conversations keep the lean projection. The E2E envelope version
// travels on every row (cheap ints) so clients can tell opaque blobs apart.
func buildMessageSelectColumns(isNotes bool) string {
	selectColumns := `SELECT m.event_id, m.id, m.conversation_id, m.sender_user_id, u.username AS sender_username,
			m.parent_message_id, m.content, m.type, m.payload, m.enc_v, m.enc_alg, m.is_edited, m.is_deleted,
			m.edited_at, m.sent_at, m.client_id`
	if isNotes {
		selectColumns += `, m.notes_meta`
	}
	return selectColumns
}

// fetchMessagePage runs the cursor-mode query, decodes every row (server-side
// decryption for regular conversations, verbatim forwarding for opaque ones)
// and attaches the batch-fetched attachments. Delta pages are returned in
// event_id ASC order so they can be appended directly; backward pages return
// in chronological order (sent_at DESC was reversed).
func (h *MessengerHandler) fetchMessagePage(c *gin.Context, conversationID string, isNotes, isE2E bool, limit int, before string, sinceEventID int64, delta bool) ([]MessageResponse, bool) {
	selectColumns := buildMessageSelectColumns(isNotes)

	var rows *sql.Rows
	var err error
	switch {
	case delta:
		// A deleted message is a tombstone, not history: its content is wiped,
		// the row only keeps the id so a reconnecting device learns to drop it.
		// Delta sync therefore DOES return tombstones (that is the whole point of
		// bumping their event_id on delete); every other page hides them.
		rows, err = h.dbFor(c).Query(`
			`+selectColumns+`
			FROM chat_messages m
			LEFT JOIN users u ON u.id = m.sender_user_id
			WHERE m.conversation_id = $1 AND m.event_id > $2
			ORDER BY m.event_id ASC
			LIMIT $3
		`, conversationID, sinceEventID, limit)
	case before != "":
		// The cursor subquery is deliberately unfiltered: the anchor may itself
		// be a tombstone (the reader deleted the message they were paging from),
		// and its sent_at is still the correct keyset.
		rows, err = h.dbFor(c).Query(`
			`+selectColumns+`
			FROM chat_messages m
			LEFT JOIN users u ON u.id = m.sender_user_id
			WHERE m.conversation_id = $1 AND m.is_deleted = false AND m.sent_at < (
				SELECT sent_at FROM chat_messages WHERE id = $2
			)
			ORDER BY m.sent_at DESC, m.event_id DESC
			LIMIT $3
		`, conversationID, before, limit)
	default:
		rows, err = h.dbFor(c).Query(`
			`+selectColumns+`
			FROM chat_messages m
			LEFT JOIN users u ON u.id = m.sender_user_id
			WHERE m.conversation_id = $1 AND m.is_deleted = false
			ORDER BY m.sent_at DESC, m.event_id DESC
			LIMIT $2
		`, conversationID, limit)
	}
	if err != nil {
		httpx.ServerError(c, "get messages", err)
		return nil, false
	}
	defer rows.Close()

	messages := []MessageResponse{}
	for rows.Next() {
		msg, scanErr := scanMessageRow(rows, conversationID, isNotes, isE2E)
		if scanErr != nil {
			httpx.ServerError(c, "scan message row", scanErr)
			return nil, false
		}
		messages = append(messages, *msg)
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "iterate messages", err)
		return nil, false
	}

	if !h.attachMessageExtras(c, messages) {
		return nil, false
	}

	// Backward pages are returned by sent_at DESC and must be reversed. Delta
	// pages are already event_id ASC so they can be appended directly.
	if !delta {
		for i, j := 0, len(messages)-1; i < j; i, j = i+1, j-1 {
			messages[i], messages[j] = messages[j], messages[i]
		}
	}

	return messages, true
}

// attachMessageExtras fills the page's attachments, reaction chips and
// voice-listened marks with ONE query, then normalizes each envelope.
func (h *MessengerHandler) attachMessageExtras(c *gin.Context, messages []MessageResponse) bool {
	if len(messages) == 0 {
		return true
	}
	ids := make([]string, len(messages))
	for i := range messages {
		ids[i] = messages[i].ID
	}
	viewerID := ""
	if claims := getClaims(c); claims != nil {
		viewerID = claims.UserID
	}
	attachments, reactions, voice, err := h.fetchMessageExtras(c, ids, viewerID)
	if err != nil {
		httpx.ServerError(c, "get message extras", err)
		return false
	}
	for i := range messages {
		if atts, ok := attachments[messages[i].ID]; ok {
			messages[i].Attachments = atts
		}
		if chips, ok := reactions[messages[i].ID]; ok {
			messages[i].Reactions = chips
		}
		if listeners, ok := voice[messages[i].ID]; ok {
			messages[i].VoiceListenedBy = listeners
		}
		normalizeMessageEnvelope(&messages[i])
	}
	return true
}

// maxMessagesByID caps the "specific messages" mode. It exists for the notes
// pinned strip: pinned notes may live beyond the newest page, and pulling them
// by id keeps that list cheap instead of walking the whole history.
const maxMessagesByID = 50

// parseMessageIDs validates a comma-separated id list. On invalid input it
// writes a 400 and returns ok=false.
func parseMessageIDs(raw string) ([]string, bool) {
	parts := strings.Split(raw, ",")
	if len(parts) == 0 || len(parts) > maxMessagesByID {
		return nil, false
	}
	ids := make([]string, 0, len(parts))
	seen := make(map[string]struct{}, len(parts))
	for _, part := range parts {
		id := strings.TrimSpace(part)
		if !isUUID(id) {
			return nil, false
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	return ids, len(ids) > 0
}

// fetchMessagesByIDs returns specific messages of one conversation, in
// chronological order. Access + privacy are already answered by the caller's
// membership check; the conversation id in the WHERE clause prevents an id from
// another chat being read even if it is guessed.
func (h *MessengerHandler) fetchMessagesByIDs(c *gin.Context, conversationID string, isNotes, isE2E bool, ids []string) ([]MessageResponse, bool) {
	rows, err := h.dbFor(c).Query(`
		`+buildMessageSelectColumns(isNotes)+`
		FROM chat_messages m
		LEFT JOIN users u ON u.id = m.sender_user_id
		WHERE m.conversation_id = $1 AND m.id = ANY($2::uuid[]) AND m.is_deleted = false
		ORDER BY m.sent_at ASC, m.event_id ASC
	`, conversationID, pq.Array(ids))
	if err != nil {
		httpx.ServerError(c, "get messages by ids", err)
		return nil, false
	}
	defer rows.Close()

	messages := make([]MessageResponse, 0, len(ids))
	for rows.Next() {
		msg, scanErr := scanMessageRow(rows, conversationID, isNotes, isE2E)
		if scanErr != nil {
			httpx.ServerError(c, "scan message row", scanErr)
			return nil, false
		}
		messages = append(messages, *msg)
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "iterate messages by ids", err)
		return nil, false
	}
	if !h.attachMessageExtras(c, messages) {
		return nil, false
	}
	return messages, true
}

// scanMessageRow decodes a single chat_messages row. Regular conversations
// are decrypted server-side (per-conversation key first, then master key for
// legacy messages); a failed decryption is replaced with a placeholder — the
// encrypted blob must never be returned to the client. Opaque rows (notes and
// e2e conversations) are forwarded verbatim, the device decrypts them locally.
func scanMessageRow(rows *sql.Rows, conversationID string, isNotes, isE2E bool) (*MessageResponse, error) {
	var msg MessageResponse
	var parentID, editedAt, senderUsername sql.NullString
	var encryptedContent, msgType, encAlg sql.NullString
	var payload []byte
	var encV sql.NullInt64
	var isDeleted bool

	var notesMeta sql.NullString
	dest := []interface{}{
		&msg.EventID, &msg.ID, &msg.ConversationID, &msg.SenderUserID, &senderUsername,
		&parentID, &encryptedContent, &msgType, &payload, &encV, &encAlg, &msg.IsEdited, &isDeleted,
		&editedAt, &msg.SentAt, &msg.ClientID,
	}
	if isNotes {
		dest = append(dest, &notesMeta)
	}

	if err := rows.Scan(dest...); err != nil {
		return nil, err
	}

	if senderUsername.Valid {
		msg.SenderUsername = senderUsername.String
	}
	if msgType.Valid && msgType.String != "" {
		msg.Type = msgType.String
	}
	if len(payload) > 0 {
		msg.Payload = append(json.RawMessage(nil), payload...)
	}
	if encV.Valid && encV.Int64 > 0 {
		enc := &MessageEnc{V: int(encV.Int64)}
		if encAlg.Valid && encAlg.String != "" {
			enc.Alg = encAlg.String
		}
		msg.Enc = enc
	}

	if isNotes && notesMeta.Valid {
		// Client-encrypted pin/folder/tags blob — forward verbatim, the
		// device decrypts it locally.
		msg.NotesMeta = &notesMeta.String
	}

	opaque := isNotes || isE2E
	msg.IsDeleted = isDeleted
	if isDeleted {
		msg.Content = ""
	} else if opaque {
		// Opaque client blob: forward as-is, the device decrypts locally.
		msg.Content = encryptedContent.String
		// `enc` (from enc_v/enc_alg) is set only for real E2E envelopes. Notes
		// are identified by the conversation's is_notes flag, so they need no
		// extra envelope hint.
	} else {
		// Try per-conversation key first, fall back to master key (for legacy
		// messages). If decryption fails, replace the ciphertext with a
		// placeholder — the encrypted blob must never be returned to the client.
		decrypted, decErr := decryptContentForConversation(conversationID, encryptedContent.String)
		if decErr != nil {
			decrypted, decErr = decryptContent(encryptedContent.String)
		}
		if decErr == nil {
			msg.Content = decrypted
		} else {
			msg.Content = crypto.DecryptionFailedPlaceholder
		}
	}

	if parentID.Valid {
		msg.ParentMessageID = &parentID.String
	}
	if editedAt.Valid {
		s := editedAt.String
		msg.EditedAt = &s
	}

	return &msg, nil
}
