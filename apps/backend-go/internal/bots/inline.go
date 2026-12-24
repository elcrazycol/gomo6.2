package bots

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
)

type inlineMessageContent struct {
	MessageText string `json:"message_text"`
	ParseMode   string `json:"parse_mode,omitempty"`
}

// InlineQueryResult is the normalized article result the Bot API accepts.
type InlineQueryResult struct {
	Type                string               `json:"type"`
	ID                  string               `json:"id"`
	Title               string               `json:"title"`
	Description         string               `json:"description,omitempty"`
	ThumbURL            string               `json:"thumb_url,omitempty"`
	InputMessageContent inlineMessageContent `json:"input_message_content"`
	ReplyMarkup         json.RawMessage      `json:"reply_markup,omitempty"`
}

// ValidateInlineResults validates and normalizes an answerInlineQuery results
// array. Phase 1 supports article results only (max 50).
func ValidateInlineResults(raw json.RawMessage) (json.RawMessage, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return json.RawMessage(`[]`), nil
	}
	// Accept results as a JSON-encoded string too (form/query transport).
	if len(raw) > 0 && raw[0] == '"' {
		var encoded string
		if err := json.Unmarshal(raw, &encoded); err == nil {
			raw = json.RawMessage(encoded)
		}
	}
	var results []InlineQueryResult
	if err := json.Unmarshal(raw, &results); err != nil {
		return nil, errors.New("invalid results")
	}
	if len(results) > 50 {
		return nil, errors.New("too many inline results (max 50)")
	}
	seen := map[string]bool{}
	out := make([]InlineQueryResult, 0, len(results))
	for _, res := range results {
		res.Type = strings.ToLower(strings.TrimSpace(res.Type))
		if res.Type == "" {
			res.Type = "article"
		}
		if res.Type != "article" {
			return nil, fmt.Errorf("unsupported inline result type %q (supported: article)", res.Type)
		}
		res.ID = strings.TrimSpace(res.ID)
		if res.ID == "" || len(res.ID) > 64 {
			return nil, errors.New("inline result id must be 1..64 characters")
		}
		if seen[res.ID] {
			return nil, fmt.Errorf("duplicate inline result id %q", res.ID)
		}
		seen[res.ID] = true
		res.Title = strings.TrimSpace(res.Title)
		if res.Title == "" || len([]rune(res.Title)) > 256 {
			return nil, errors.New("inline result title must be 1..256 characters")
		}
		res.Description = strings.TrimSpace(res.Description)
		if len([]rune(res.Description)) > 512 {
			res.Description = string([]rune(res.Description)[:512])
		}
		res.ThumbURL = strings.TrimSpace(res.ThumbURL)
		if res.ThumbURL != "" {
			lower := strings.ToLower(res.ThumbURL)
			if !strings.HasPrefix(lower, "https://") && !strings.HasPrefix(lower, "http://") {
				return nil, errors.New("inline result thumb_url must be http(s)")
			}
		}
		content, err := FormatOutgoing(res.InputMessageContent.MessageText, res.InputMessageContent.ParseMode)
		if err != nil {
			return nil, fmt.Errorf("inline result %q: %v", res.ID, err)
		}
		// Keep the original text/parse_mode for the client preview; the final
		// wire conversion happens on selection.
		res.InputMessageContent.MessageText = content
		res.InputMessageContent.ParseMode = ""
		if len(res.ReplyMarkup) > 0 && string(res.ReplyMarkup) != "null" {
			normalized, err := ValidateReplyMarkup(res.ReplyMarkup)
			if err != nil {
				return nil, fmt.Errorf("inline result %q reply_markup: %v", res.ID, err)
			}
			res.ReplyMarkup = normalized
		} else {
			res.ReplyMarkup = nil
		}
		out = append(out, res)
	}
	encoded, err := json.Marshal(out)
	if err != nil {
		return nil, err
	}
	return encoded, nil
}

// EnqueueInlineQuery records a pending inline query and appends an inline_query
// update for the bot.
func (s *Service) EnqueueInlineQuery(ctx context.Context, botID, queryID, userID, username, query, offset string) error {
	var botUserID, botUsername, webhookURL, webhookSecret string
	var allowedRaw []byte
	err := s.db.QueryRowContext(ctx, `
		SELECT b.user_id, b.username, COALESCE(b.webhook_url, ''), COALESCE(b.webhook_secret, ''), COALESCE(b.allowed_updates, '[]'::jsonb)
		FROM bots b WHERE b.id = $1 AND b.is_active = true
	`, botID).Scan(&botUserID, &botUsername, &webhookURL, &webhookSecret, &allowedRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return errors.New("bot not found or inactive")
	}
	if err != nil {
		return err
	}
	allowed := parseAllowedUpdates(allowedRaw)
	if !allowsUpdate(allowed, "inline_query") {
		return errors.New("bot does not accept inline_query updates")
	}
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO bot_inline_queries (id, bot_id, user_id, query, offset_val)
		VALUES ($1, $2, $3, $4, $5)
	`, queryID, botID, userID, query, offset); err != nil {
		return err
	}
	payload := map[string]any{
		"inline_query": map[string]any{
			"id":     queryID,
			"from":   map[string]any{"id": userID, "is_bot": false, "username": username, "first_name": username},
			"query":  query,
			"offset": offset,
		},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	var updateID int64
	if err := s.db.QueryRowContext(ctx, `
		INSERT INTO bot_updates (bot_id, update_type, payload, expires_at)
		VALUES ($1, 'inline_query', $2::jsonb, NOW() + ($3 * INTERVAL '1 second'))
		RETURNING id
	`, botID, string(body), int64(UpdateRetention.Seconds())).Scan(&updateID); err != nil {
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

// AnswerInlineQuery stores the bot's answer for a pending inline query.
func (s *Service) AnswerInlineQuery(ctx context.Context, botID, queryID string, results json.RawMessage, nextOffset string, cacheTime int, isPersonal bool) error {
	if queryID == "" {
		return errors.New("inline_query_id is required")
	}
	normalized, err := ValidateInlineResults(results)
	if err != nil {
		return err
	}
	if cacheTime < 0 || cacheTime > 86400 {
		return errors.New("cache_time must be 0..86400")
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE bot_inline_queries
		SET results = $3::jsonb, next_offset = $4, cache_time = $5, is_personal = $6, answered_at = NOW()
		WHERE id = $1 AND bot_id = $2 AND answered_at IS NULL
	`, queryID, botID, string(normalized), nextOffset, cacheTime, isPersonal)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errors.New("inline query not found or already answered")
	}
	return nil
}

// PendingInlineQuery is the answer snapshot returned to the client.
type PendingInlineQuery struct {
	ID          string
	BotID       string
	BotUserID   string
	BotUsername string
	Results     json.RawMessage
	NextOffset  string
	CacheTime   int
	IsPersonal  bool
	Answered    bool
}

func (s *Service) GetInlineQuery(ctx context.Context, queryID string) (*PendingInlineQuery, error) {
	var q PendingInlineQuery
	var results []byte
	var nextOffset sql.NullString
	err := s.db.QueryRowContext(ctx, `
		SELECT q.id::text, q.bot_id::text, b.user_id::text, b.username,
		       q.results, q.next_offset, q.cache_time, q.is_personal, q.answered_at IS NOT NULL
		FROM bot_inline_queries q
		JOIN bots b ON b.id = q.bot_id
		WHERE q.id = $1
	`, queryID).Scan(&q.ID, &q.BotID, &q.BotUserID, &q.BotUsername, &results, &nextOffset, &q.CacheTime, &q.IsPersonal, &q.Answered)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errors.New("inline query not found")
	}
	if err != nil {
		return nil, err
	}
	q.Results = json.RawMessage(results)
	q.NextOffset = nextOffset.String
	return &q, nil
}

// FindCachedInlineQuery returns a recently answered query for the same bot,
// user, query and offset whose cache_time has not expired. Returns (nil, nil)
// when there is no usable cached answer.
func (s *Service) FindCachedInlineQuery(ctx context.Context, botID, userID, query, offset string) (*PendingInlineQuery, error) {
	var q PendingInlineQuery
	var results []byte
	var nextOffset sql.NullString
	err := s.db.QueryRowContext(ctx, `
		SELECT q.id::text, q.bot_id::text, b.user_id::text, b.username,
		       q.results, q.next_offset, q.cache_time, q.is_personal
		FROM bot_inline_queries q
		JOIN bots b ON b.id = q.bot_id
		WHERE q.bot_id = $1 AND q.user_id = $2 AND q.query = $3 AND q.offset_val = $4
		  AND q.answered_at IS NOT NULL
		  AND q.cache_time > 0
		  AND q.answered_at + (q.cache_time * INTERVAL '1 second') > NOW()
		  AND q.created_at > NOW() - INTERVAL '1 hour'
		ORDER BY q.answered_at DESC
		LIMIT 1
	`, botID, userID, query, offset).Scan(&q.ID, &q.BotID, &q.BotUserID, &q.BotUsername, &results, &nextOffset, &q.CacheTime, &q.IsPersonal)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	q.Results = json.RawMessage(results)
	q.NextOffset = nextOffset.String
	q.Answered = true
	return &q, nil
}

// InlineQueryID returns a fresh query id.
func InlineQueryID() string { return uuid.NewString() }

// InlineQueryWait is the maximum time the client long-polls for an answer.
const InlineQueryWait = 2500 * time.Millisecond

// CleanupInlineQueries drops old query rows (best effort).
func (s *Service) CleanupInlineQueries(ctx context.Context) {
	_, _ = s.db.ExecContext(ctx, `DELETE FROM bot_inline_queries WHERE created_at < NOW() - INTERVAL '1 hour'`)
}

// EnqueueChosenInlineResult notifies the bot that the user picked one of its
// inline results and the message was sent.
func (s *Service) EnqueueChosenInlineResult(ctx context.Context, botID, resultID, userID, username, query, conversationID, messageID string) error {
	var botUserID, botUsername, webhookURL, webhookSecret string
	var allowedRaw []byte
	err := s.db.QueryRowContext(ctx, `
		SELECT b.user_id, b.username, COALESCE(b.webhook_url, ''), COALESCE(b.webhook_secret, ''), COALESCE(b.allowed_updates, '[]'::jsonb)
		FROM bots b WHERE b.id = $1 AND b.is_active = true
	`, botID).Scan(&botUserID, &botUsername, &webhookURL, &webhookSecret, &allowedRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return errors.New("bot not found or inactive")
	}
	if err != nil {
		return err
	}
	allowed := parseAllowedUpdates(allowedRaw)
	if !allowsUpdate(allowed, "chosen_inline_result") {
		return nil
	}
	payload := map[string]any{
		"chosen_inline_result": map[string]any{
			"result_id":       resultID,
			"from":            map[string]any{"id": userID, "is_bot": false, "username": username, "first_name": username},
			"query":           query,
			"message_id":      messageID,
			"conversation_id": conversationID,
		},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	var updateID int64
	if err := s.db.QueryRowContext(ctx, `
		INSERT INTO bot_updates (bot_id, update_type, payload, expires_at)
		VALUES ($1, 'chosen_inline_result', $2::jsonb, NOW() + ($3 * INTERVAL '1 second'))
		RETURNING id
	`, botID, string(body), int64(UpdateRetention.Seconds())).Scan(&updateID); err != nil {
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
