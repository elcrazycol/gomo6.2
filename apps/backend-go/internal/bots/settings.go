package bots

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/gomo6/backend/internal/media"
	"github.com/gomo6/backend/internal/storage"
	"github.com/gomo6/backend/internal/webapp"
)

// SetStorage wires the storage client used for bot avatars.
func (s *Service) SetStorage(st *storage.StorageClient) { s.storage = st }

// SetMyName updates the bot's display name (shown everywhere in the UI).
func (s *Service) SetMyName(ctx context.Context, botID, name string) error {
	name = strings.TrimSpace(name)
	if n := len([]rune(name)); n < 1 || n > 64 {
		return errors.New("name must be 1..64 characters")
	}
	var userID string
	err := s.db.QueryRowContext(ctx, `UPDATE bots SET display_name = $2, updated_at = NOW() WHERE id = $1 RETURNING user_id`, botID, name).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		return errors.New("bot not found")
	}
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `UPDATE users SET display_name = $2, updated_at = NOW() WHERE id = $1`, userID, name)
	return err
}

// SetMyDescription updates the bot's long description.
func (s *Service) SetMyDescription(ctx context.Context, botID, description string) error {
	description = strings.TrimSpace(description)
	if len([]rune(description)) > 512 {
		return errors.New("description must be at most 512 characters")
	}
	res, err := s.db.ExecContext(ctx, `UPDATE bots SET description = $2, updated_at = NOW() WHERE id = $1`, botID, description)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errors.New("bot not found")
	}
	return nil
}

// SetMyShortDescription updates the bot's short description.
func (s *Service) SetMyShortDescription(ctx context.Context, botID, short string) error {
	short = strings.TrimSpace(short)
	if len([]rune(short)) > 120 {
		return errors.New("short_description must be at most 120 characters")
	}
	res, err := s.db.ExecContext(ctx, `UPDATE bots SET short_description = $2, updated_at = NOW() WHERE id = $1`, botID, short)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errors.New("bot not found")
	}
	return nil
}

// GetMyShortDescription returns the bot's short description.
func (s *Service) GetMyShortDescription(ctx context.Context, botID string) (string, error) {
	var short string
	if err := s.db.QueryRowContext(ctx, `SELECT COALESCE(short_description, '') FROM bots WHERE id = $1`, botID).Scan(&short); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", errors.New("bot not found")
		}
		return "", err
	}
	return short, nil
}

// SetChatMenuButton stores the bot's menu button config (default | commands | web_app).
func (s *Service) SetChatMenuButton(ctx context.Context, botID string, raw json.RawMessage) error {
	normalized, err := normalizeMenuButton(raw)
	if err != nil {
		return err
	}
	if err := s.ClaimWebAppURLs(ctx, botID, webapp.ExtractWebAppURLs(normalized)); err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, `UPDATE bots SET menu_button = $2::jsonb, updated_at = NOW() WHERE id = $1`, botID, string(normalized))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errors.New("bot not found")
	}
	return nil
}

// GetChatMenuButton returns the bot's menu button config.
func (s *Service) GetChatMenuButton(ctx context.Context, botID string) (json.RawMessage, error) {
	var raw []byte
	err := s.db.QueryRowContext(ctx, `SELECT COALESCE(menu_button, '{"type":"commands"}'::jsonb) FROM bots WHERE id = $1`, botID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errors.New("bot not found")
	}
	if err != nil {
		return nil, err
	}
	if len(raw) == 0 {
		return json.RawMessage(`{"type":"commands"}`), nil
	}
	return json.RawMessage(raw), nil
}

func normalizeMenuButton(raw json.RawMessage) (json.RawMessage, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return json.RawMessage(`{"type":"default"}`), nil
	}
	var btn map[string]any
	if err := json.Unmarshal(raw, &btn); err != nil {
		return nil, errors.New("invalid menu_button")
	}
	typ, _ := btn["type"].(string)
	typ = strings.ToLower(strings.TrimSpace(typ))
	switch typ {
	case "default", "commands":
		out := map[string]any{"type": typ}
		if text, ok := btn["text"].(string); ok && strings.TrimSpace(text) != "" {
			out["text"] = strings.TrimSpace(text)
		}
		encoded, err := json.Marshal(out)
		if err != nil {
			return nil, err
		}
		return encoded, nil
	case "web_app":
		text, _ := btn["text"].(string)
		text = strings.TrimSpace(text)
		if text == "" || len([]rune(text)) > 64 {
			return nil, errors.New("menu_button text must be 1..64 characters")
		}
		rawWA, _ := btn["web_app"].(map[string]any)
		urlStr, _ := rawWA["url"].(string)
		urlStr = strings.TrimSpace(urlStr)
		if err := webapp.ValidateURL(urlStr); err != nil {
			return nil, err
		}
		out := map[string]any{
			"type":    "web_app",
			"text":    text,
			"web_app": map[string]any{"url": urlStr},
		}
		encoded, err := json.Marshal(out)
		if err != nil {
			return nil, err
		}
		return encoded, nil
	default:
		return nil, errors.New("menu_button type must be default, commands or web_app")
	}
}

// SetBotAvatar validates, strips metadata, stores a public avatar image and
// points the bot's user account at it.
func (s *Service) SetBotAvatar(ctx context.Context, botID, userID string, data []byte, filename string) (string, error) {
	if s.storage == nil {
		return "", errors.New("avatar storage is unavailable")
	}
	if len(data) == 0 || len(data) > 5*1024*1024 {
		return "", errors.New("avatar file is empty or too large (max 5MB)")
	}
	ext := strings.ToLower(filepath.Ext(filename))
	if ext == "" {
		ext = ".png"
	}
	contentTypes := map[string]string{
		".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
		".gif": "image/gif", ".webp": "image/webp",
	}
	contentType, ok := contentTypes[ext]
	if !ok {
		return "", errors.New("avatar file type not allowed (jpg, png, gif, webp)")
	}
	if err := media.ValidateImageShape(data); err != nil {
		return "", errors.New("invalid avatar image")
	}
	stripped, err := media.StripImageMetadata(data, ext)
	if err != nil {
		return "", errors.New("invalid avatar image")
	}
	key := fmt.Sprintf("%s/avatar_%d%s", userID, time.Now().UnixMilli(), ext)
	if _, err := s.storage.UploadFile("post-images", key, stripped, contentType); err != nil {
		return "", fmt.Errorf("upload avatar: %w", err)
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE users SET avatar_url = $2, avatar_animated = false, updated_at = NOW() WHERE id = $1`, userID, key); err != nil {
		return "", err
	}
	return key, nil
}

// RemoveBotAvatar clears the bot's avatar.
func (s *Service) RemoveBotAvatar(ctx context.Context, botID, userID string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE users SET avatar_url = NULL, avatar_animated = false, updated_at = NOW() WHERE id = $1`, userID)
	return err
}

// HTTPStatusForBotError maps validation errors for callers that need a code.
func HTTPStatusForBotError(err error) int {
	if err == nil {
		return http.StatusOK
	}
	return http.StatusBadRequest
}

// GetShowDropsBalance returns whether the bot's drops balance is shown in its
// public profile and messenger chat card.
func (s *Service) GetShowDropsBalance(ctx context.Context, botID string) (bool, error) {
	var show bool
	err := s.db.QueryRowContext(ctx, `SELECT show_drops_balance FROM bots WHERE id = $1`, botID).Scan(&show)
	if errors.Is(err, sql.ErrNoRows) {
		return false, errors.New("bot not found")
	}
	if err != nil {
		return false, err
	}
	return show, nil
}

// SetShowDropsBalance toggles the bot's public balance visibility. The flag
// lives on bots.show_drops_balance and is mirrored into the bot user's privacy
// settings (drops_visibility everyone/nobody) so every profile/messenger read
// path applies the same privacy gate. Publishes profile_updated so open
// profiles and chat cards refetch immediately.
func (s *Service) SetShowDropsBalance(ctx context.Context, botID string, show bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var userID string
	err = tx.QueryRowContext(ctx, `
UPDATE bots SET show_drops_balance = $2, updated_at = NOW()
WHERE id = $1
RETURNING user_id::text`, botID, show).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		return errors.New("bot not found")
	}
	if err != nil {
		return err
	}
	audience := "nobody"
	if show {
		audience = "everyone"
	}
	if _, err := tx.ExecContext(ctx, `
INSERT INTO privacy_settings (user_id, preset, visibility, updated_at)
VALUES ($1, 'custom', jsonb_build_object('drops_visibility', $2::text), NOW())
ON CONFLICT (user_id) DO UPDATE SET
	preset = 'custom',
	visibility = COALESCE(privacy_settings.visibility, '{}'::jsonb) || jsonb_build_object('drops_visibility', $2::text),
	updated_at = NOW()`, userID, audience); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if s.hub != nil {
		if err := s.hub.PublishProfileUpdated(userID); err != nil {
			log.Printf("[bots] publish profile_updated for %s: %v", userID, err)
		}
	}
	return nil
}
