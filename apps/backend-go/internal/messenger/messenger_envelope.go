package messenger

import (
	"database/sql"
	"encoding/json"
	"strings"

	"github.com/gomo6/backend/internal/crypto"
)

// normalizeMessageEnvelope ensures a message has a canonical Type and Payload.
// For legacy or token-encoded messages (__GIFT__:..., __SHARE__:...) or
// attachment-only messages, it populates Type and Payload so any client can
// inspect msg.Type + msg.Payload directly without regex-parsing msg.Content.
func normalizeMessageEnvelope(msg *MessageResponse) {
	if msg.IsDeleted {
		if msg.Type == "" {
			msg.Type = "text"
		}
		return
	}
	if strings.HasPrefix(msg.Content, "__GIFT__:") {
		parts := strings.SplitN(strings.TrimPrefix(msg.Content, "__GIFT__:"), ":", 3)
		if len(parts) == 3 {
			msg.Type = "gift"
			if len(msg.Payload) == 0 {
				b, _ := json.Marshal(map[string]string{
					"gift_id":   parts[0],
					"gift_name": parts[1],
					"image_url": parts[2],
				})
				msg.Payload = b
			}
		}
	} else if strings.HasPrefix(msg.Content, "__SHARE__:") {
		parts := strings.SplitN(strings.TrimPrefix(msg.Content, "__SHARE__:"), ":", 2)
		if len(parts) == 2 && (parts[0] == "thread" || parts[0] == "wall") {
			msg.Type = "share"
			if len(msg.Payload) == 0 {
				b, _ := json.Marshal(map[string]string{
					"target_type": parts[0],
					"target_id":   parts[1],
				})
				msg.Payload = b
			}
		}
	}

	if msg.Type == "" || msg.Type == "text" {
		if len(msg.Attachments) == 1 && msg.Attachments[0].Type == "audio" && msg.Attachments[0].Meta != nil {
			var meta struct {
				Voice bool `json:"voice"`
			}
			if json.Unmarshal([]byte(*msg.Attachments[0].Meta), &meta) == nil && meta.Voice {
				msg.Type = "voice"
			}
		}
		if (msg.Type == "" || msg.Type == "text") && len(msg.Attachments) > 0 && strings.TrimSpace(msg.Content) == "" {
			msg.Type = "media"
		}
	}
	if msg.Type == "" {
		msg.Type = "text"
	}
}

// setMessageEnc attaches the scanned envelope version to a message.
func setMessageEnc(msg *MessageResponse, encV sql.NullInt64, encAlg sql.NullString) {
	if encV.Valid && encV.Int64 > 0 {
		enc := &MessageEnc{V: int(encV.Int64)}
		if encAlg.Valid && encAlg.String != "" {
			enc.Alg = encAlg.String
		}
		msg.Enc = enc
	}
}

// decryptMessageContent decrypts a single message's content if encrypted.
// Tries the per-conversation key first, then falls back to the master key for
// legacy messages written before per-conversation encryption was introduced.
// If decryption fails, the ciphertext is replaced with a neutral placeholder
// so the encrypted blob is never returned to the client.
func decryptMessageContent(conversationID string, msg *MessageResponse) {
	if msg.Content == "" || msg.IsDeleted {
		normalizeMessageEnvelope(msg)
		return
	}
	decrypted, err := decryptAndVerifyContent(conversationID, msg.Content)
	if err == nil {
		msg.Content = decrypted
		normalizeMessageEnvelope(msg)
		return
	}
	msg.Content = crypto.DecryptionFailedPlaceholder
	normalizeMessageEnvelope(msg)
}
