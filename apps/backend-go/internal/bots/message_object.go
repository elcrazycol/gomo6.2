package bots

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/gomo6/backend/internal/crypto"
	"github.com/gomo6/backend/internal/richmsg"
)

// loadReplyMessageObject loads a referenced message as a full Bot API Message
// object (one level deep; the nested message does not carry its own reply).
func (s *Service) loadReplyMessageObject(ctx context.Context, conversationID, messageID string) map[string]any {
	var content, msgType string
	var payloadRaw []byte
	var sentAt time.Time
	var senderID, username, displayName string
	var isBot bool
	err := s.db.QueryRowContext(ctx, `
		SELECT m.content, m.type, m.payload, m.sent_at, m.sender_user_id::text,
		       COALESCE(u.username, ''), COALESCE(u.display_name, ''),
		       EXISTS(SELECT 1 FROM bots b WHERE b.user_id = u.id AND b.is_active = true)
		FROM chat_messages m
		LEFT JOIN users u ON u.id = m.sender_user_id
		WHERE m.id = $1 AND m.conversation_id = $2 AND m.is_deleted = false
	`, messageID, conversationID).Scan(&content, &msgType, &payloadRaw, &sentAt, &senderID, &username, &displayName, &isBot)
	if err != nil {
		return nil
	}
	plain := content
	if dec, decErr := crypto.DecryptMessageContent(conversationID, "", content); decErr == nil {
		plain = dec
	} else if dec, decErr = crypto.DecryptMaster(content); decErr == nil {
		plain = dec
	}
	if msgType == "rich" {
		if richText := richmsg.PlainTextFromContent(plain); richText != "" {
			plain = richText
		}
	}
	atts := s.loadBotAttachmentObjects(ctx, messageID)
	return BuildMessageObject(MessageObjectInput{
		ID:             messageID,
		ConversationID: conversationID,
		SenderID:       senderID,
		SenderUsername: username,
		Text:           plain,
		Type:           msgType,
		SentAt:         sentAt,
		IsBotSender:    isBot,
		ReplyMarkup:    ReplyMarkupFromPayload(payloadRaw),
		Attachments:    atts,
		Payload:        payloadRaw,
	})
}

func (s *Service) loadBotAttachmentObjects(ctx context.Context, messageID string) []map[string]any {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id::text, url, type, name, size, mime, meta
		FROM message_attachments WHERE message_id = $1 ORDER BY sort_order, created_at
	`, messageID)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []map[string]any
	for rows.Next() {
		var id, url, typ, name, mime string
		var size int64
		var meta sql.NullString
		if err := rows.Scan(&id, &url, &typ, &name, &size, &mime, &meta); err != nil {
			continue
		}
		att := map[string]any{
			"file_id": id, "type": typ, "name": name, "size": size, "mime": mime,
		}
		if meta.Valid && meta.String != "" {
			var parsed map[string]any
			if json.Unmarshal([]byte(meta.String), &parsed) == nil {
				if w, ok := parsed["width"]; ok {
					att["width"] = w
				}
				if h, ok := parsed["height"]; ok {
					att["height"] = h
				}
				if d, ok := parsed["duration"]; ok {
					att["duration"] = d
				}
			}
		}
		out = append(out, att)
	}
	return out
}
