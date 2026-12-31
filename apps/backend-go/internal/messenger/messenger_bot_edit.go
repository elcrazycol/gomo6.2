package messenger

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/richmsg"
)

// internalGinContext builds a minimal gin context for calling messenger
// handlers/helpers from Bot API internals (no middleware transaction: dbFor
// falls back to h.db when the tx marker is absent).
func internalGinContext(ctx context.Context) *gin.Context {
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	req := httptest.NewRequest(http.MethodPost, "/", nil).WithContext(ctx)
	c.Request = req
	return c
}

type botEditPatch struct {
	// Content, when non-nil, replaces the message text/caption. An empty
	// string is allowed for editMessageCaption (clears the caption).
	Content *string
	// RichContent, when non-nil, replaces the content with a canonical rich
	// message document (editMessageText with rich_message).
	RichContent *string
	// Markup, when MarkupSet is true, replaces reply_markup. Nil/empty removes
	// it. An empty inline_keyboard is stored as-is (renders no keyboard).
	Markup    json.RawMessage
	MarkupSet bool
	// Attachments, when MediaChanged is true, replaces the message media.
	Attachments  []AttachmentInput
	MediaChanged bool
	// RequireMedia rejects edits on non-media messages (editMessageCaption).
	RequireMedia bool
}

func mergeReplyMarkupPayload(current []byte, markup json.RawMessage) (json.RawMessage, error) {
	obj := map[string]json.RawMessage{}
	if len(current) > 0 && string(current) != "null" {
		if err := json.Unmarshal(current, &obj); err != nil {
			obj = map[string]json.RawMessage{}
		}
	}
	if len(markup) == 0 || string(markup) == "null" {
		delete(obj, "reply_markup")
	} else {
		obj["reply_markup"] = markup
	}
	if len(obj) == 0 {
		return nil, nil
	}
	encoded, err := json.Marshal(obj)
	if err != nil {
		return nil, err
	}
	return encoded, nil
}

// botEditMessage applies a bot edit to one of the bot's own messages in a
// private 1:1 chat and broadcasts the change.
func (h *MessengerHandler) botEditMessage(ctx context.Context, botUserID, botUsername, conversationID, messageID string, patch botEditPatch) (*MessageResponse, error) {
	if !isUUID(conversationID) || !isUUID(messageID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id or message_id"}
	}
	if err := h.checkBotPrivateChat(ctx, botUserID, conversationID); err != nil {
		return nil, err
	}
	if patch.Content == nil && patch.RichContent == nil && !patch.MarkupSet && !patch.MediaChanged {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "nothing to edit"}
	}

	tx, err := h.lookupDB().BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var msgType string
	var contentRaw string
	var payloadRaw []byte
	var isDeleted bool
	err = tx.QueryRowContext(ctx, `
		SELECT type, content, payload, is_deleted
		FROM chat_messages
		WHERE id = $1 AND conversation_id = $2 AND sender_user_id = $3
		FOR UPDATE
	`, messageID, conversationID, botUserID).Scan(&msgType, &contentRaw, &payloadRaw, &isDeleted)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "message to edit not found"}
	}
	if err != nil {
		return nil, err
	}
	if isDeleted {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "message to edit not found"}
	}
	if msgType == "rich" {
		if patch.RichContent == nil && patch.Content != nil {
			return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "rich messages must be edited with rich_message"}
		}
	}
	if patch.RequireMedia && msgType != "media" {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "there is no caption in the message to edit"}
	}

	contentChanged := patch.Content != nil || patch.RichContent != nil
	contentParam := contentRaw
	if patch.RichContent != nil {
		doc, decErr := richmsg.Decode(strings.TrimSpace(*patch.RichContent))
		if decErr != nil {
			return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid rich_message"}
		}
		canonical, mErr := json.Marshal(doc)
		if mErr != nil {
			return nil, mErr
		}
		encrypted, encErr := EncryptContentForConversation(conversationID, string(canonical))
		if encErr != nil {
			return nil, encErr
		}
		contentParam = encrypted
		msgType = "rich"
	} else if patch.Content != nil {
		encrypted, encErr := EncryptContentForConversation(conversationID, *patch.Content)
		if encErr != nil {
			return nil, encErr
		}
		contentParam = encrypted
	}

	payloadParam := payloadRaw
	if patch.MarkupSet {
		merged, mergeErr := mergeReplyMarkupPayload(payloadRaw, patch.Markup)
		if mergeErr != nil {
			return nil, mergeErr
		}
		payloadParam = merged
	}

	var oldKeys []string
	var insertedAttachments []Attachment
	if patch.MediaChanged {
		rows, loadErr := tx.QueryContext(ctx, `SELECT url, meta FROM message_attachments WHERE message_id = $1`, messageID)
		if loadErr != nil {
			return nil, loadErr
		}
		for rows.Next() {
			var row attachmentKeyRow
			var meta sql.NullString
			if scanErr := rows.Scan(&row.URL, &meta); scanErr != nil {
				_ = rows.Close()
				return nil, scanErr
			}
			if meta.Valid {
				v := meta.String
				row.Meta = &v
			}
			oldKeys = append(oldKeys, row.URL)
			if row.Meta != nil {
				var m struct {
					PreviewKey string `json:"preview_key"`
				}
				if json.Unmarshal([]byte(*row.Meta), &m) == nil && m.PreviewKey != "" && m.PreviewKey != row.URL {
					oldKeys = append(oldKeys, m.PreviewKey)
				}
			}
		}
		_ = rows.Close()
		if _, delErr := tx.ExecContext(ctx, `DELETE FROM message_attachments WHERE message_id = $1`, messageID); delErr != nil {
			return nil, delErr
		}
		if len(patch.Attachments) > 0 {
			inserted, insErr := h.insertAttachments(tx, messageID, patch.Attachments)
			if insErr != nil {
				return nil, insErr
			}
			insertedAttachments = inserted
			msgType = "media"
		} else {
			msgType = "text"
		}
	}

	var payloadValue interface{}
	if len(payloadParam) > 0 && string(payloadParam) != "null" {
		payloadValue = string(payloadParam)
	}
	markEdited := contentChanged || patch.MediaChanged
	if _, err := tx.ExecContext(ctx, `
		UPDATE chat_messages
		SET content = $4,
		    enc_v = CASE WHEN $5 THEN 0 ELSE enc_v END,
		    enc_alg = CASE WHEN $5 THEN NULL ELSE enc_alg END,
		    payload = $6::jsonb,
		    type = $7,
		    is_edited = CASE WHEN $8 THEN true ELSE is_edited END,
		    edited_at = CASE WHEN $8 THEN NOW() ELSE edited_at END,
		    event_id = nextval('chat_messages_event_id_seq')
		WHERE id = $1 AND conversation_id = $2 AND sender_user_id = $3 AND is_deleted = false
	`, messageID, conversationID, botUserID, contentParam, contentChanged, payloadValue, msgType, markEdited); err != nil {
		return nil, err
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	c := internalGinContext(ctx)
	if isNewest, checkErr := h.isNewestMessage(c, conversationID, messageID); checkErr == nil && isNewest {
		_ = h.refreshConversationPreview(c, conversationID, false)
	}
	if h.hub != nil {
		var broadcastPayload []byte
		if payloadValue != nil {
			broadcastPayload = []byte(payloadValue.(string))
		}
		var plainContent string
		if patch.RichContent != nil {
			plainContent = *patch.RichContent
		} else if patch.Content != nil {
			plainContent = *patch.Content
		} else {
			plainContent = contentRaw
			if dec, decErr := decryptContentForConversation(conversationID, contentRaw); decErr == nil {
				plainContent = dec
			}
		}
		var newAttachments []Attachment
		if patch.MediaChanged {
			if len(insertedAttachments) > 0 {
				newAttachments = insertedAttachments
			} else {
				newAttachments = buildAttachmentResponse(patch.Attachments)
			}
		}
		h.broadcastMessageEditedWith(messageID, plainContent, conversationID, false, false, 0, "", json.RawMessage(broadcastPayload), newAttachments, true, patch.MediaChanged)
	}
	if len(oldKeys) > 0 {
		h.bgGo(func() { h.deleteStorageObjects(oldKeys) })
	}

	return h.BotGetMessage(ctx, botUserID, botUsername, conversationID, messageID)
}

// BotEditMessage edits the text (or media caption) of a bot message, optionally
// replacing its inline keyboard.
func (h *MessengerHandler) BotEditMessage(ctx context.Context, botUserID, botUsername, conversationID, messageID, content string, replyMarkup json.RawMessage, markupSet bool) (*MessageResponse, error) {
	patch := botEditPatch{Content: &content, Markup: replyMarkup, MarkupSet: markupSet}
	return h.botEditMessage(ctx, botUserID, botUsername, conversationID, messageID, patch)
}

// BotEditMessageCaption edits the caption of a media message.
func (h *MessengerHandler) BotEditMessageCaption(ctx context.Context, botUserID, botUsername, conversationID, messageID, caption string, replyMarkup json.RawMessage, markupSet bool) (*MessageResponse, error) {
	patch := botEditPatch{Content: &caption, Markup: replyMarkup, MarkupSet: markupSet, RequireMedia: true}
	return h.botEditMessage(ctx, botUserID, botUsername, conversationID, messageID, patch)
}

// BotEditMessageReplyMarkup replaces (or removes) the inline keyboard.
func (h *MessengerHandler) BotEditMessageReplyMarkup(ctx context.Context, botUserID, botUsername, conversationID, messageID string, replyMarkup json.RawMessage) (*MessageResponse, error) {
	patch := botEditPatch{Markup: replyMarkup, MarkupSet: true}
	return h.botEditMessage(ctx, botUserID, botUsername, conversationID, messageID, patch)
}

// BotEditRichMessage replaces the content of a bot message with a canonical
// rich-message document (editMessageText with rich_message).
func (h *MessengerHandler) BotEditRichMessage(ctx context.Context, botUserID, botUsername, conversationID, messageID, content string, replyMarkup json.RawMessage, markupSet bool) (*MessageResponse, error) {
	return h.botEditMessage(ctx, botUserID, botUsername, conversationID, messageID, botEditPatch{
		RichContent: &content,
		Markup:      replyMarkup,
		MarkupSet:   markupSet,
	})
}
