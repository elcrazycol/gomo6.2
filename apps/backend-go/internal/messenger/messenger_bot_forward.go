package messenger

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

// BotCopyMessage copies a message from one private bot chat to another. When
// asForward is true, forward metadata is attached to the payload so the client
// can show the original author.
func (h *MessengerHandler) BotCopyMessage(ctx context.Context, botUserID, botUsername, targetConversationID, sourceConversationID, messageID string, asForward bool, replyMarkup json.RawMessage) (*MessageResponse, error) {
	if !isUUID(targetConversationID) || !isUUID(sourceConversationID) || !isUUID(messageID) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id or message_id"}
	}
	if err := h.checkBotPrivateChat(ctx, botUserID, targetConversationID); err != nil {
		return nil, err
	}
	if err := h.checkBotPrivateChat(ctx, botUserID, sourceConversationID); err != nil {
		return nil, err
	}

	var contentRaw, msgType string
	var payloadRaw []byte
	var sentAt sql.NullTime
	var senderID, senderUsername, senderDisplayName string
	var senderIsBot, senderShowForward bool
	err := h.lookupDB().QueryRowContext(ctx, `
		SELECT m.content, m.type, m.payload, m.sent_at,
		       m.sender_user_id::text, u.username, COALESCE(u.display_name, ''),
		       EXISTS(SELECT 1 FROM bots b WHERE b.user_id = u.id AND b.is_active = true),
		       COALESCE((SELECT ps.visibility->>'show_forward_username'
		                 FROM privacy_settings ps WHERE ps.user_id = m.sender_user_id), 'true')::boolean
		FROM chat_messages m
		JOIN users u ON u.id = m.sender_user_id
		WHERE m.id = $1 AND m.conversation_id = $2 AND m.is_deleted = false
	`, messageID, sourceConversationID).Scan(&contentRaw, &msgType, &payloadRaw, &sentAt, &senderID, &senderUsername, &senderDisplayName, &senderIsBot, &senderShowForward)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, &BotAPIError{Status: http.StatusBadRequest, Description: "message to forward not found"}
	}
	if err != nil {
		return nil, err
	}

	plainContent := contentRaw
	if dec, decErr := decryptContentForConversation(sourceConversationID, contentRaw); decErr == nil {
		plainContent = dec
	} else if dec, decErr = decryptContent(contentRaw); decErr == nil {
		plainContent = dec
	}

	rows, err := h.lookupDB().QueryContext(ctx, `
		SELECT url, type, name, size, mime, meta
		FROM message_attachments
		WHERE message_id = $1
		ORDER BY sort_order, created_at
	`, messageID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	attachments := make([]AttachmentInput, 0, 2)
	for rows.Next() {
		var att AttachmentInput
		var meta sql.NullString
		if scanErr := rows.Scan(&att.URL, &att.Type, &att.Name, &att.Size, &att.Mime, &meta); scanErr != nil {
			return nil, scanErr
		}
		if meta.Valid {
			v := meta.String
			att.Meta = &v
		}
		attachments = append(attachments, att)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// Unknown/internal message types degrade to text (or media when files are
	// present) because the send handler validates the type allow-list.
	allowedType := map[string]bool{"text": true, "media": true, "voice": true, "gift": true, "share": true, "sticker": true, "rich": true}
	outType := msgType
	if !allowedType[outType] {
		outType = "text"
	}
	if len(attachments) > 0 && outType != "voice" {
		outType = "media"
	}

	payloadObj := map[string]json.RawMessage{}
	// Preserve the source message payload (sticker snapshot, share target, gift
	// metadata), but never carry old bot keyboards or nested forward headers.
	if len(payloadRaw) > 0 {
		var existing map[string]json.RawMessage
		if json.Unmarshal(payloadRaw, &existing) == nil {
			for key, value := range existing {
				if key == "reply_markup" || strings.HasPrefix(key, "forward_") {
					continue
				}
				payloadObj[key] = value
			}
		}
	}
	if asForward {
		if senderShowForward {
			from := map[string]any{
				"id":       senderID,
				"username": senderUsername,
				"is_bot":   senderIsBot,
			}
			if senderDisplayName != "" {
				from["first_name"] = senderDisplayName
			} else {
				from["first_name"] = senderUsername
			}
			fromRaw, _ := json.Marshal(from)
			payloadObj["forward_from"] = fromRaw
			msgIDRaw, _ := json.Marshal(messageID)
			payloadObj["forward_from_message_id"] = msgIDRaw
			convRaw, _ := json.Marshal(sourceConversationID)
			payloadObj["forward_from_chat_id"] = convRaw
			if sentAt.Valid {
				dateRaw, _ := json.Marshal(sentAt.Time.Unix())
				payloadObj["forward_date"] = dateRaw
			}
		} else {
			hiddenRaw, _ := json.Marshal(true)
			payloadObj["forward_sender_hidden"] = hiddenRaw
		}
	}
	if len(replyMarkup) > 0 && string(replyMarkup) != "null" {
		payloadObj["reply_markup"] = replyMarkup
	}
	var payloadBytes json.RawMessage
	if len(payloadObj) > 0 {
		encoded, encErr := json.Marshal(payloadObj)
		if encErr != nil {
			return nil, encErr
		}
		payloadBytes = encoded
	}

	body := SendMessageRequest{
		Type:        outType,
		Content:     plainContent,
		ClientID:    uuid.NewString(),
		Attachments: attachments,
		Payload:     payloadBytes,
	}
	resp, _, err := h.invokeBotHandlerOpts(ctx, h.SendMessage, http.MethodPost,
		"/api/v1/messenger/conversations/"+targetConversationID+"/messages",
		gin.Params{{Key: "id", Value: targetConversationID}}, body, botUserID, botUsername,
		map[string]bool{"allow_bot_forward_attachments": true})
	if err != nil {
		return nil, err
	}
	msg, err := decodeMessageResponse(resp)
	if err != nil {
		return nil, err
	}
	msg.SenderUsername = botUsername
	return msg, nil
}

// BotDeleteMessages deletes several messages previously sent by the bot.
func (h *MessengerHandler) BotDeleteMessages(ctx context.Context, botUserID, botUsername, conversationID string, messageIDs []string) error {
	if !isUUID(conversationID) {
		return &BotAPIError{Status: http.StatusBadRequest, Description: "invalid chat_id"}
	}
	if len(messageIDs) == 0 || len(messageIDs) > 100 {
		return &BotAPIError{Status: http.StatusBadRequest, Description: "message_ids must contain 1..100 ids"}
	}
	seen := map[string]bool{}
	clean := make([]string, 0, len(messageIDs))
	for _, id := range messageIDs {
		id = strings.TrimSpace(id)
		if !isUUID(id) {
			return &BotAPIError{Status: http.StatusBadRequest, Description: "invalid message_id"}
		}
		if !seen[id] {
			seen[id] = true
			clean = append(clean, id)
		}
	}
	for _, id := range clean {
		if err := h.BotDeleteMessage(ctx, botUserID, botUsername, conversationID, id); err != nil {
			return err
		}
	}
	return nil
}
