package handlers

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/bots"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/search"
	"github.com/gomo6/backend/internal/storage"
	"github.com/gomo6/backend/internal/webapp"
)

var witchUUIDRe = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// WitchHutHandler is the management surface used by the first-party
// WitchHutBot (a BotFather-like bot). It authenticates with the WitchHutBot
// token and performs bot management on behalf of the user who is chatting
// with it.
type WitchHutHandler struct {
	db            *sql.DB
	bots          *bots.Service
	searchIndexer *search.Indexer
	storage       *storage.StorageClient
}

func NewWitchHutHandler(db *sql.DB, botsSvc *bots.Service, idx *search.Indexer) *WitchHutHandler {
	return &WitchHutHandler{db: db, bots: botsSvc, searchIndexer: idx}
}

func (h *WitchHutHandler) SetStorage(st *storage.StorageClient) { h.storage = st }

func witchUserID(c *gin.Context) (string, bool) {
	userID := strings.TrimSpace(c.Query("user_id"))
	if userID == "" {
		var body struct {
			UserID string `json:"user_id"`
		}
		_ = c.ShouldBindJSON(&body)
		userID = strings.TrimSpace(body.UserID)
	}
	if !witchUUIDRe.MatchString(userID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("valid user_id is required"))
		return "", false
	}
	return userID, true
}

func (h *WitchHutHandler) loadOwnedBot(c *gin.Context, userID, botID string) (map[string]any, error) {
	if !witchUUIDRe.MatchString(botID) {
		return nil, sql.ErrNoRows
	}
	var id, ownerID, botUserID, username, displayName, description, shortDescription, avatarURL string
	var isActive, showDropsBalance bool
	var createdAt, updatedAt time.Time
	var commandsRaw, menuButtonRaw, allowedDomainsRaw []byte
	err := h.db.QueryRow(`
		SELECT b.id::text, b.owner_id::text, b.user_id::text, b.username,
		       COALESCE(b.display_name, ''), COALESCE(b.description, ''),
		       COALESCE(b.short_description, ''), COALESCE(u.avatar_url, ''),
		       b.is_active, b.show_drops_balance, b.created_at, b.updated_at, COALESCE(b.commands, '[]'::jsonb),
		       COALESCE(b.menu_button, '{"type":"commands"}'::jsonb),
		       COALESCE(b.web_app_allowed_domains, '[]'::jsonb)
		FROM bots b JOIN users u ON u.id = b.user_id
		WHERE b.id = $1 AND b.owner_id = $2
	`, botID, userID).Scan(&id, &ownerID, &botUserID, &username, &displayName, &description, &shortDescription, &avatarURL, &isActive, &showDropsBalance, &createdAt, &updatedAt, &commandsRaw, &menuButtonRaw, &allowedDomainsRaw)
	if err != nil {
		return nil, err
	}
	var commands []bots.BotCommand
	_ = json.Unmarshal(commandsRaw, &commands)
	if commands == nil {
		commands = []bots.BotCommand{}
	}
	allowedDomains := []string{}
	_ = json.Unmarshal(allowedDomainsRaw, &allowedDomains)
	if allowedDomains == nil {
		allowedDomains = []string{}
	}
	return map[string]any{
		"id": id, "owner_id": ownerID, "user_id": botUserID, "username": username,
		"display_name": displayName, "description": description,
		"short_description": shortDescription, "avatar_url": avatarURL,
		"is_active": isActive, "show_drops_balance": showDropsBalance,
		"created_at": createdAt, "updated_at": updatedAt,
		"commands":                commands,
		"menu_button":             json.RawMessage(menuButtonRaw),
		"web_app_allowed_domains": allowedDomains,
	}, nil
}

// ListBots GET /api/v1/witchhut/bots?user_id=...
func (h *WitchHutHandler) ListBots(c *gin.Context) {
	userID, ok := witchUserID(c)
	if !ok {
		return
	}
	rows, err := h.db.Query(`
		SELECT b.id::text, b.owner_id::text, b.user_id::text, b.username,
		       COALESCE(b.display_name, ''), COALESCE(b.description, ''),
		       COALESCE(b.short_description, ''), COALESCE(u.avatar_url, ''),
		       b.is_active, b.show_drops_balance, b.created_at, b.updated_at, COALESCE(b.commands, '[]'::jsonb),
		       COALESCE(b.menu_button, '{"type":"commands"}'::jsonb),
		       COALESCE(b.web_app_allowed_domains, '[]'::jsonb)
		FROM bots b JOIN users u ON u.id = b.user_id
		WHERE b.owner_id = $1
		ORDER BY b.created_at DESC
	`, userID)
	if err != nil {
		httpx.ServerError(c, "list bots", err)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, ownerID, botUserID, username, displayName, description, shortDescription, avatarURL string
		var isActive, showDropsBalance bool
		var createdAt, updatedAt time.Time
		var commandsRaw, menuButtonRaw, allowedDomainsRaw []byte
		if err := rows.Scan(&id, &ownerID, &botUserID, &username, &displayName, &description, &shortDescription, &avatarURL, &isActive, &showDropsBalance, &createdAt, &updatedAt, &commandsRaw, &menuButtonRaw, &allowedDomainsRaw); err != nil {
			httpx.ServerError(c, "scan bots", err)
			return
		}
		var commands []bots.BotCommand
		_ = json.Unmarshal(commandsRaw, &commands)
		if commands == nil {
			commands = []bots.BotCommand{}
		}
		allowedDomains := []string{}
		_ = json.Unmarshal(allowedDomainsRaw, &allowedDomains)
		if allowedDomains == nil {
			allowedDomains = []string{}
		}
		out = append(out, map[string]any{
			"id": id, "owner_id": ownerID, "user_id": botUserID, "username": username,
			"display_name": displayName, "description": description,
			"short_description": shortDescription, "avatar_url": avatarURL,
			"is_active": isActive, "show_drops_balance": showDropsBalance,
			"created_at": createdAt, "updated_at": updatedAt,
			"commands":                commands,
			"menu_button":             json.RawMessage(menuButtonRaw),
			"web_app_allowed_domains": allowedDomains,
		})
	}
	c.JSON(http.StatusOK, models.SuccessResponse(out))
}

// CreateBot POST /api/v1/witchhut/bots
func (h *WitchHutHandler) CreateBot(c *gin.Context) {
	var req struct {
		UserID      string  `json:"user_id" binding:"required"`
		Username    string  `json:"username" binding:"required"`
		DisplayName *string `json:"display_name"`
		Description *string `json:"description"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || !witchUUIDRe.MatchString(req.UserID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request"))
		return
	}
	req.Username = strings.TrimSpace(req.Username)
	if !botUsernameRegex.MatchString(req.Username) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Username must end with bot and contain only letters, numbers, and underscores"))
		return
	}
	var ownerExists bool
	if err := h.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)`, req.UserID).Scan(&ownerExists); err != nil || !ownerExists {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Owner user not found"))
		return
	}
	var count int
	if err := h.db.QueryRow("SELECT COUNT(*) FROM bots WHERE owner_id = $1", req.UserID).Scan(&count); err != nil {
		httpx.ServerError(c, "check bot limit", err)
		return
	}
	if count >= 5 {
		c.JSON(http.StatusConflict, models.ErrorResponse("Maximum 5 bots per account"))
		return
	}
	var exists bool
	if err := h.db.QueryRow("SELECT EXISTS(SELECT 1 FROM users WHERE username = $1)", req.Username).Scan(&exists); err != nil {
		httpx.ServerError(c, "check username", err)
		return
	}
	if exists {
		c.JSON(http.StatusConflict, models.ErrorResponse("Username already taken"))
		return
	}
	rawToken, tokenHash, err := generateBotToken()
	if err != nil {
		httpx.ServerError(c, "generate token", err)
		return
	}
	tx, err := h.db.Begin()
	if err != nil {
		httpx.ServerError(c, "begin transaction", err)
		return
	}
	defer tx.Rollback()
	displayName := req.Username
	if req.DisplayName != nil && strings.TrimSpace(*req.DisplayName) != "" {
		displayName = strings.TrimSpace(*req.DisplayName)
	}
	description := ""
	if req.Description != nil {
		description = strings.TrimSpace(*req.Description)
	}
	botEmail := req.Username + "@bot.gomo6"
	walletAddr := "GM6-" + randomBase36(4) + "-" + randomBase36(4)
	var botUserID string
	if err := tx.QueryRow(`
		INSERT INTO users (id, username, display_name, email, password_hash, domain, wallet_address, is_anonymous)
		VALUES (gen_random_uuid(), $1, $2, $3, $4, 'bot.gomo6', $5, false)
		RETURNING id::text
	`, req.Username, displayName, botEmail, randHex(32), walletAddr).Scan(&botUserID); err != nil {
		if httpx.UniqueViolationConstraint(err) != "" {
			c.JSON(http.StatusConflict, models.ErrorResponse("Username already taken"))
			return
		}
		httpx.ServerError(c, "create bot user", err)
		return
	}
	var botID string
	if err := tx.QueryRow(`
		INSERT INTO bots (id, owner_id, user_id, username, display_name, description, token_hash)
		VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)
		RETURNING id::text
	`, req.UserID, botUserID, req.Username, displayName, description, tokenHash).Scan(&botID); err != nil {
		httpx.ServerError(c, "create bot", err)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "commit bot", err)
		return
	}
	if h.searchIndexer != nil {
		h.searchIndexer.SyncUser(botUserID)
	}
	bot, _ := h.loadOwnedBot(c, req.UserID, botID)
	bot["token"] = rawToken
	c.JSON(http.StatusCreated, models.SuccessResponse(bot))
}

// GetBot GET /api/v1/witchhut/bots/:id?user_id=...
func (h *WitchHutHandler) GetBot(c *gin.Context) {
	userID, ok := witchUserID(c)
	if !ok {
		return
	}
	bot, err := h.loadOwnedBot(c, userID, c.Param("id"))
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Bot not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "load bot", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(bot))
}

// UpdateBot PUT /api/v1/witchhut/bots/:id
func (h *WitchHutHandler) UpdateBot(c *gin.Context) {
	var req struct {
		UserID           string  `json:"user_id" binding:"required"`
		DisplayName      *string `json:"display_name"`
		Description      *string `json:"description"`
		ShortDescription *string `json:"short_description"`
		ShowDropsBalance *bool   `json:"show_drops_balance"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || !witchUUIDRe.MatchString(req.UserID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request"))
		return
	}
	botID := c.Param("id")
	if !witchUUIDRe.MatchString(botID) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Bot not found"))
		return
	}
	var botUserID string
	if err := h.db.QueryRow(`SELECT user_id::text FROM bots WHERE id = $1 AND owner_id = $2`, botID, req.UserID).Scan(&botUserID); errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Bot not found"))
		return
	} else if err != nil {
		httpx.ServerError(c, "load bot", err)
		return
	}
	if req.DisplayName != nil {
		name := strings.TrimSpace(*req.DisplayName)
		if n := len([]rune(name)); n < 1 || n > 64 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("display_name must be 1..64 characters"))
			return
		}
		if _, err := h.db.Exec(`UPDATE bots SET display_name = $2, updated_at = NOW() WHERE id = $1`, botID, name); err != nil {
			httpx.ServerError(c, "update bot name", err)
			return
		}
		if _, err := h.db.Exec(`UPDATE users SET display_name = $2, updated_at = NOW() WHERE id = $1`, botUserID, name); err != nil {
			httpx.ServerError(c, "update bot user name", err)
			return
		}
	}
	if req.Description != nil {
		desc := strings.TrimSpace(*req.Description)
		if len([]rune(desc)) > 512 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("description must be at most 512 characters"))
			return
		}
		if _, err := h.db.Exec(`UPDATE bots SET description = $2, updated_at = NOW() WHERE id = $1`, botID, desc); err != nil {
			httpx.ServerError(c, "update bot description", err)
			return
		}
	}
	if req.ShortDescription != nil {
		short := strings.TrimSpace(*req.ShortDescription)
		if len([]rune(short)) > 120 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("short_description must be at most 120 characters"))
			return
		}
		if _, err := h.db.Exec(`UPDATE bots SET short_description = $2, updated_at = NOW() WHERE id = $1`, botID, short); err != nil {
			httpx.ServerError(c, "update bot short description", err)
			return
		}
	}
	if req.ShowDropsBalance != nil {
		if err := h.bots.SetShowDropsBalance(c.Request.Context(), botID, *req.ShowDropsBalance); err != nil {
			httpx.ServerError(c, "update bot balance visibility", err)
			return
		}
	}
	bot, _ := h.loadOwnedBot(c, req.UserID, botID)
	c.JSON(http.StatusOK, models.SuccessResponse(bot))
}

// ToggleBot POST /api/v1/witchhut/bots/:id/toggle
func (h *WitchHutHandler) ToggleBot(c *gin.Context) {
	var req struct {
		UserID string `json:"user_id" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || !witchUUIDRe.MatchString(req.UserID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request"))
		return
	}
	var isActive bool
	err := h.db.QueryRow(`
		UPDATE bots SET is_active = NOT is_active, updated_at = NOW()
		WHERE id = $1 AND owner_id = $2
		RETURNING is_active`, c.Param("id"), req.UserID).Scan(&isActive)
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Bot not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "toggle bot", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"is_active": isActive}))
}

// RegenerateToken POST /api/v1/witchhut/bots/:id/regenerate-token
func (h *WitchHutHandler) RegenerateToken(c *gin.Context) {
	var req struct {
		UserID string `json:"user_id" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || !witchUUIDRe.MatchString(req.UserID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request"))
		return
	}
	rawToken, tokenHash, err := generateBotToken()
	if err != nil {
		httpx.ServerError(c, "generate token", err)
		return
	}
	res, err := h.db.Exec(`UPDATE bots SET token_hash = $1, updated_at = NOW() WHERE id = $2 AND owner_id = $3`, tokenHash, c.Param("id"), req.UserID)
	if err != nil {
		httpx.ServerError(c, "regenerate token", err)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Bot not found"))
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"token": rawToken}))
}

// DeleteBot DELETE /api/v1/witchhut/bots/:id?user_id=...
func (h *WitchHutHandler) DeleteBot(c *gin.Context) {
	userID, ok := witchUserID(c)
	if !ok {
		return
	}
	botID := c.Param("id")
	if !witchUUIDRe.MatchString(botID) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Bot not found"))
		return
	}
	tx, err := h.db.Begin()
	if err != nil {
		httpx.ServerError(c, "begin transaction", err)
		return
	}
	defer tx.Rollback()
	var botUserID string
	err = tx.QueryRow(`SELECT user_id::text FROM bots WHERE id = $1 AND owner_id = $2`, botID, userID).Scan(&botUserID)
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Bot not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "load bot", err)
		return
	}
	if _, err := tx.Exec(`DELETE FROM bots WHERE id = $1 AND owner_id = $2`, botID, userID); err != nil {
		httpx.ServerError(c, "delete bot", err)
		return
	}
	if _, err := tx.Exec(`DELETE FROM users WHERE id = $1`, botUserID); err != nil {
		httpx.ServerError(c, "delete bot user", err)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "commit delete", err)
		return
	}
	if h.searchIndexer != nil {
		h.searchIndexer.SyncUser(botUserID)
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"ok": true}))
}

// SetCommands PUT /api/v1/witchhut/bots/:id/commands
func (h *WitchHutHandler) SetCommands(c *gin.Context) {
	var req struct {
		UserID   string            `json:"user_id" binding:"required"`
		Commands []bots.BotCommand `json:"commands"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || !witchUUIDRe.MatchString(req.UserID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request"))
		return
	}
	var exists bool
	if err := h.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM bots WHERE id = $1 AND owner_id = $2)`, c.Param("id"), req.UserID).Scan(&exists); err != nil || !exists {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Bot not found"))
		return
	}
	if err := h.bots.SetMyCommands(c.Request.Context(), c.Param("id"), req.Commands); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}
	commands, _ := h.bots.GetMyCommands(c.Request.Context(), c.Param("id"))
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"commands": commands}))
}

// SetAvatar POST /api/v1/witchhut/bots/:id/avatar
func (h *WitchHutHandler) SetAvatar(c *gin.Context) {
	var req struct {
		UserID       string `json:"user_id" binding:"required"`
		AttachmentID string `json:"attachment_id" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || !witchUUIDRe.MatchString(req.UserID) || !witchUUIDRe.MatchString(req.AttachmentID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request"))
		return
	}
	var botUserID string
	err := h.db.QueryRow(`SELECT user_id::text FROM bots WHERE id = $1 AND owner_id = $2`, c.Param("id"), req.UserID).Scan(&botUserID)
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Bot not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "load bot", err)
		return
	}
	if h.storage == nil {
		c.JSON(http.StatusServiceUnavailable, models.ErrorResponse("Storage unavailable"))
		return
	}
	witchUserID := c.GetString("bot_user_id")
	var key, name string
	err = h.db.QueryRow(`
		SELECT a.url, a.name
		FROM message_attachments a
		JOIN chat_messages m ON m.id = a.message_id AND m.is_deleted = false
		JOIN chat_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = $2
		WHERE a.id = $1 AND a.type = 'image'
		LIMIT 1
	`, req.AttachmentID, witchUserID).Scan(&key, &name)
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Photo not found in WitchHutBot chat"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "load attachment", err)
		return
	}
	data, _, err := h.storage.GetFileEncrypted("uploads", key)
	if err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Failed to read photo"))
		return
	}
	avatarKey, err := h.bots.SetBotAvatar(c.Request.Context(), c.Param("id"), botUserID, data, name)
	if err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"avatar_url": avatarKey}))
}

// SetMenuButton PUT /api/v1/witchhut/bots/:id/menu-button
// Lets the owner enable/disable a Web App (Mini App) menu button and set its
// URL + label from WitchHutBot.
func (h *WitchHutHandler) SetMenuButton(c *gin.Context) {
	var req struct {
		UserID     string          `json:"user_id" binding:"required"`
		MenuButton json.RawMessage `json:"menu_button"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || !witchUUIDRe.MatchString(req.UserID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request"))
		return
	}
	var exists bool
	if err := h.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM bots WHERE id = $1 AND owner_id = $2)`, c.Param("id"), req.UserID).Scan(&exists); err != nil || !exists {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Bot not found"))
		return
	}
	if err := h.bots.SetChatMenuButton(c.Request.Context(), c.Param("id"), req.MenuButton); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}
	menu, _ := h.bots.GetChatMenuButton(c.Request.Context(), c.Param("id"))
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"menu_button": menu}))
}

// SetWebAppDomains PUT /api/v1/witchhut/bots/:id/webapp-domains
// Sets or clears the optional Web App hostname allowlist for the bot. An
// empty list removes the restriction.
func (h *WitchHutHandler) SetWebAppDomains(c *gin.Context) {
	var req struct {
		UserID  string   `json:"user_id" binding:"required"`
		Domains []string `json:"domains"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || !witchUUIDRe.MatchString(req.UserID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request"))
		return
	}
	botID := c.Param("id")
	if !witchUUIDRe.MatchString(botID) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Bot not found"))
		return
	}
	domains, err := webapp.NormalizeAllowedDomains(req.Domains)
	if err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
		return
	}
	encoded, err := json.Marshal(domains)
	if err != nil {
		httpx.ServerError(c, "marshal allowed domains", err)
		return
	}
	res, err := h.db.Exec(`
		UPDATE bots SET web_app_allowed_domains = $3::jsonb, updated_at = NOW()
		WHERE id = $1 AND owner_id = $2
	`, botID, req.UserID, string(encoded))
	if err != nil {
		httpx.ServerError(c, "update allowed domains", err)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Bot not found"))
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"web_app_allowed_domains": domains}))
}

// RequireBotUsername restricts a group to the configured first-party bot.
func RequireBotUsername(username string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.GetString("bot_username") != username {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
				"ok": false, "error_code": http.StatusForbidden,
				"description": "This API is only available to the WitchHutBot",
			})
			return
		}
		c.Next()
	}
}
