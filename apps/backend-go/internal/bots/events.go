package bots

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

// EnqueueMessageReaction emits a message_reaction update to the bot in a 1:1
// chat when the human adds or removes a reaction.
func (s *Service) EnqueueMessageReaction(ctx context.Context, conversationID, messageID, userID, username, emoji string, added bool) error {
	if s == nil || s.db == nil {
		return nil
	}
	var botID, botUserID, botUsername, webhookURL, webhookSecret string
	var allowedRaw []byte
	err := s.db.QueryRowContext(ctx, `
		SELECT b.id, b.user_id, b.username, COALESCE(b.webhook_url, ''), COALESCE(b.webhook_secret, ''), COALESCE(b.allowed_updates, '[]'::jsonb)
		FROM chat_members cm
		JOIN bots b ON b.user_id = cm.user_id
		JOIN chat_conversations c ON c.id = cm.conversation_id
		WHERE cm.conversation_id = $1
		  AND cm.user_id <> $2
		  AND b.is_active = true
		  AND COALESCE(c.is_group, false) = false
		  AND COALESCE(c.is_notes, false) = false
		  AND COALESCE(c.is_service, false) = false
		LIMIT 1
	`, conversationID, userID).Scan(&botID, &botUserID, &botUsername, &webhookURL, &webhookSecret, &allowedRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	allowed := parseAllowedUpdates(allowedRaw)
	if !allowsUpdate(allowed, "message_reaction") {
		return nil
	}
	reaction := []map[string]any{{"type": "emoji", "emoji": emoji}}
	oldReaction := []map[string]any{}
	newReaction := reaction
	if !added {
		oldReaction = reaction
		newReaction = []map[string]any{}
	}
	payload := map[string]any{
		"message_reaction": map[string]any{
			"chat":         map[string]any{"id": conversationID, "type": "private"},
			"message_id":   messageID,
			"user":         map[string]any{"id": userID, "is_bot": false, "username": username, "first_name": username},
			"date":         time.Now().UTC().Unix(),
			"old_reaction": oldReaction,
			"new_reaction": newReaction,
		},
	}
	return s.enqueueRawUpdate(ctx, botID, botUserID, botUsername, webhookURL, webhookSecret, "message_reaction", payload)
}

// EnqueueMyChatMember emits my_chat_member when a user starts or leaves a 1:1
// chat with a bot.
func (s *Service) EnqueueMyChatMember(ctx context.Context, conversationID, botUserID, userID, username string, joined bool) error {
	if s == nil || s.db == nil {
		return nil
	}
	var botID, botUsername, webhookURL, webhookSecret string
	var allowedRaw []byte
	err := s.db.QueryRowContext(ctx, `
		SELECT id, username, COALESCE(webhook_url, ''), COALESCE(webhook_secret, ''), COALESCE(allowed_updates, '[]'::jsonb)
		FROM bots WHERE user_id = $1 AND is_active = true
	`, botUserID).Scan(&botID, &botUsername, &webhookURL, &webhookSecret, &allowedRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	allowed := parseAllowedUpdates(allowedRaw)
	if !allowsUpdate(allowed, "my_chat_member") {
		return nil
	}
	botUser := map[string]any{"id": botUserID, "is_bot": true, "username": botUsername}
	human := map[string]any{"id": userID, "is_bot": false, "username": username, "first_name": username}
	oldStatus, newStatus := "left", "member"
	if !joined {
		oldStatus, newStatus = "member", "left"
	}
	payload := map[string]any{
		"my_chat_member": map[string]any{
			"chat":            map[string]any{"id": conversationID, "type": "private", "user": human},
			"from":            human,
			"date":            time.Now().UTC().Unix(),
			"old_chat_member": map[string]any{"user": botUser, "status": oldStatus},
			"new_chat_member": map[string]any{"user": botUser, "status": newStatus},
		},
	}
	return s.enqueueRawUpdate(ctx, botID, botUserID, botUsername, webhookURL, webhookSecret, "my_chat_member", payload)
}

// EnqueueGenerationStopped tells the bot that the user stopped a streaming
// draft (or the generation behind it). The draft is identified by draft_id;
// the update is delivered through the regular update queue (long polling or
// webhook) and respects allowed_updates.
func (s *Service) EnqueueGenerationStopped(ctx context.Context, conversationID, userID, username, draftID string) error {
	if s == nil || s.db == nil || conversationID == "" || userID == "" {
		return nil
	}
	var botID, botUserID, botUsername, webhookURL, webhookSecret string
	var allowedRaw []byte
	err := s.db.QueryRowContext(ctx, `
		SELECT b.id, b.user_id, b.username, COALESCE(b.webhook_url, ''), COALESCE(b.webhook_secret, ''), COALESCE(b.allowed_updates, '[]'::jsonb)
		FROM chat_members cm
		JOIN bots b ON b.user_id = cm.user_id
		JOIN chat_conversations c ON c.id = cm.conversation_id
		WHERE cm.conversation_id = $1
		  AND cm.user_id <> $2
		  AND b.is_active = true
		  AND COALESCE(c.is_group, false) = false
		  AND COALESCE(c.is_notes, false) = false
		  AND COALESCE(c.is_service, false) = false
		LIMIT 1
	`, conversationID, userID).Scan(&botID, &botUserID, &botUsername, &webhookURL, &webhookSecret, &allowedRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return errors.New("bot not found in this chat")
	}
	if err != nil {
		return err
	}
	if !allowsUpdate(parseAllowedUpdates(allowedRaw), "message_generation_stopped") {
		return errors.New("bot does not accept message_generation_stopped updates")
	}
	payload := map[string]any{
		"message_generation_stopped": map[string]any{
			"chat":     map[string]any{"id": conversationID, "type": "private"},
			"user":     map[string]any{"id": userID, "is_bot": false, "username": username, "first_name": username},
			"draft_id": draftID,
			"date":     time.Now().UTC().Unix(),
		},
	}
	return s.enqueueRawUpdate(ctx, botID, botUserID, botUsername, webhookURL, webhookSecret, "message_generation_stopped", payload)
}

func (s *Service) enqueueRawUpdate(ctx context.Context, botID, botUserID, botUsername, webhookURL, webhookSecret, updateType string, payload map[string]any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	var updateID int64
	if err := s.db.QueryRowContext(ctx, `
		INSERT INTO bot_updates (bot_id, update_type, payload, expires_at)
		VALUES ($1, $2, $3::jsonb, NOW() + ($4 * INTERVAL '1 second'))
		RETURNING id
	`, botID, updateType, string(body), int64(UpdateRetention.Seconds())).Scan(&updateID); err != nil {
		return err
	}
	update := map[string]any{"update_id": updateID}
	for k, v := range payload {
		update[k] = v
	}
	if webhookURL != "" {
		go s.deliverWebhook(context.Background(), botID, botUserID, botUsername, webhookURL, webhookSecret, update)
	}
	return nil
}

// EnqueueWebAppData delivers data sent from a Web App (Telegram-compatible
// WebApp.sendData) to the bot as a `message` update carrying `web_app_data`.
// The service message itself is persisted by the messenger handler; this only
// builds the Bot API update and enqueues it.
func (s *Service) EnqueueWebAppData(ctx context.Context, conversationID, userID, username, messageID, data, buttonText string, sentAt time.Time) error {
	if s == nil || s.db == nil || conversationID == "" || userID == "" {
		return nil
	}
	var botID, botUserID, botUsername, webhookURL, webhookSecret string
	var allowedRaw []byte
	err := s.db.QueryRowContext(ctx, `
		SELECT b.id, b.user_id, b.username, COALESCE(b.webhook_url, ''), COALESCE(b.webhook_secret, ''), COALESCE(b.allowed_updates, '[]'::jsonb)
		FROM chat_members cm
		JOIN bots b ON b.user_id = cm.user_id
		JOIN chat_conversations c ON c.id = cm.conversation_id
		WHERE cm.conversation_id = $1
		  AND cm.user_id <> $2
		  AND b.is_active = true
		  AND COALESCE(c.is_group, false) = false
		  AND COALESCE(c.is_notes, false) = false
		  AND COALESCE(c.is_service, false) = false
		LIMIT 1
	`, conversationID, userID).Scan(&botID, &botUserID, &botUsername, &webhookURL, &webhookSecret, &allowedRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return errors.New("bot not found in this chat")
	}
	if err != nil {
		return err
	}
	if !allowsUpdate(parseAllowedUpdates(allowedRaw), "message") {
		return nil
	}
	msg := BuildMessageObject(MessageObjectInput{
		ID:             messageID,
		ConversationID: conversationID,
		SenderID:       userID,
		SenderUsername: username,
		Type:           "web_app_data",
		SentAt:         sentAt,
		WebAppData: map[string]any{
			"data":        data,
			"button_text": buttonText,
		},
	})
	return s.enqueueRawUpdate(ctx, botID, botUserID, botUsername, webhookURL, webhookSecret, "message", map[string]any{"message": msg})
}
