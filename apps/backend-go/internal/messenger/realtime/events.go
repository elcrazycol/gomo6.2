// Package realtime holds typed builders for messenger realtime payloads so
// event shapes stay consistent across handlers (and remain easy to audit).
package realtime

// WithRecipients attaches routing ids when present.
func WithRecipients(payload map[string]interface{}, recipientIDs []string) map[string]interface{} {
	if len(recipientIDs) > 0 {
		payload["recipient_ids"] = recipientIDs
	}
	return payload
}

// MessageDeleted builds the message_deleted event payload.
func MessageDeleted(conversationID, messageID string, recipientIDs []string) map[string]interface{} {
	return WithRecipients(map[string]interface{}{
		"id":              messageID,
		"conversation_id": conversationID,
		"event":           "message_deleted",
	}, recipientIDs)
}

// ConversationUpdated builds the conversation_updated payload with the given
// extra fields (preview_changed, pins_changed, encryption_mode, ...).
func ConversationUpdated(conversationID string, extra map[string]interface{}, recipientIDs []string) map[string]interface{} {
	payload := map[string]interface{}{
		"conversation_id": conversationID,
		"event":           "conversation_updated",
	}
	for k, v := range extra {
		payload[k] = v
	}
	return WithRecipients(payload, recipientIDs)
}

// MessageNotesMeta builds the message_notes_meta payload.
func MessageNotesMeta(conversationID, messageID, meta string, recipientIDs []string) map[string]interface{} {
	return WithRecipients(map[string]interface{}{
		"id":              messageID,
		"conversation_id": conversationID,
		"notes_meta":      meta,
		"event":           "message_notes_meta",
	}, recipientIDs)
}
