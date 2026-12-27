// Package tickets implements the support-ticket conversations ("сообщить о
// баге" and "связаться с администрацией").
//
// Two ticket kinds share one thread model:
//   - bug   — bug reports, staffed by developer/admin only.
//   - admin — contact the administration/moderation, staffed by moderator and
//     above (moderator, curator, developer, admin).
//
// Every ticket is authored by one user and contains ordered messages with
// optional image/video attachments. Attachments live in the private `uploads`
// bucket under <authorID>/tickets/ and are read-gated by AttachmentAccess.
// Closing is allowed for the staff roles that handle the kind; reopening is
// reserved for the higher staff roles (developer/admin). The handlers enforce
// every rule server-side (the REST surface is not part of the generic CRUD
// registry).
package tickets

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/authz"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/mediaurl"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/google/uuid"
)

const (
	// KindBug is the bug-report ticket kind (developer/admin).
	KindBug = "bug"
	// KindAdmin is the contact-the-administration ticket kind (moderator+).
	KindAdmin = "admin"

	statusOpen   = "open"
	statusClosed = "closed"

	maxBodyRunes       = 8000
	maxAttachments     = 10
	maxListLimit       = 100
	defaultListLimit   = 50
	maxAttachmentBytes = 50 * 1024 * 1024
)

// Attachment is one photo/video attached to a ticket message. URL (and the
// derivative keys) are storage keys in the private `uploads` bucket.
type Attachment struct {
	Type       string  `json:"type"`
	URL        string  `json:"url"`
	Name       string  `json:"name,omitempty"`
	Mime       string  `json:"mime,omitempty"`
	Size       int64   `json:"size,omitempty"`
	PreviewKey string  `json:"preview_key,omitempty"`
	PosterKey  string  `json:"poster_key,omitempty"`
	Width      int     `json:"width,omitempty"`
	Height     int     `json:"height,omitempty"`
	Duration   float64 `json:"duration,omitempty"`
	Animated   bool    `json:"animated,omitempty"`
}

// TicketSummary is one ticket row without its messages.
type TicketSummary struct {
	ID                string     `json:"id"`
	Kind              string     `json:"kind"`
	Status            string     `json:"status"`
	AuthorID          string     `json:"author_id"`
	AuthorUsername    string     `json:"author_username"`
	AuthorDisplayName string     `json:"author_display_name,omitempty"`
	AuthorAvatarURL   *string    `json:"author_avatar_url,omitempty"`
	LastMessage       string     `json:"last_message"`
	MessageCount      int        `json:"message_count"`
	CreatedAt         time.Time  `json:"created_at"`
	UpdatedAt         time.Time  `json:"updated_at"`
	ClosedAt          *time.Time `json:"closed_at,omitempty"`
	ClosedBy          string     `json:"closed_by,omitempty"`
}

// TicketMessage is one message in a ticket thread.
type TicketMessage struct {
	ID                string       `json:"id"`
	TicketID          string       `json:"ticket_id"`
	AuthorID          string       `json:"author_id"`
	AuthorUsername    string       `json:"author_username"`
	AuthorDisplayName string       `json:"author_display_name,omitempty"`
	AuthorAvatarURL   *string      `json:"author_avatar_url,omitempty"`
	IsStaff           bool         `json:"is_staff"`
	Body              string       `json:"body"`
	Attachments       []Attachment `json:"attachments"`
	CreatedAt         time.Time    `json:"created_at"`
}

// Ticket is a ticket with its thread and viewer capabilities.
type Ticket struct {
	TicketSummary
	Messages       []TicketMessage `json:"messages"`
	ViewerIsAuthor bool            `json:"viewer_is_author"`
	CanReply       bool            `json:"can_reply"`
	CanClose       bool            `json:"can_close"`
	CanReopen      bool            `json:"can_reopen"`
}

// Handler serves the ticket REST surface.
type Handler struct {
	db  *sql.DB
	hub *websocket.Hub
}

// NewHandler wires the ticket handler. hub may be nil (tests / no realtime).
func NewHandler(db *sql.DB, hub *websocket.Hub) *Handler {
	return &Handler{db: db, hub: hub}
}

func validKind(kind string) bool {
	return kind == KindBug || kind == KindAdmin
}

// staffAllowedForKind reports whether the role set may handle a ticket kind.
func staffAllowedForKind(kind string, roles authz.RoleSet) bool {
	if kind == KindBug {
		return roles.CanAccessBugTickets()
	}
	return roles.CanAccessAdminTickets()
}

// canAccessTicket is the single read gate: the author always sees their own
// ticket; staff see it only when their role covers the kind.
func canAccessTicket(kind, authorID, viewerID string, roles authz.RoleSet) bool {
	if viewerID != "" && viewerID == authorID {
		return true
	}
	return staffAllowedForKind(kind, roles)
}

func formatLimit(raw string, def, max int) int {
	if raw == "" {
		return def
	}
	n := 0
	for _, r := range raw {
		if r < '0' || r > '9' {
			return def
		}
		n = n*10 + int(r-'0')
		if n > max {
			return max
		}
	}
	if n <= 0 {
		return def
	}
	return n
}

// normalizeAttachments validates attachment metadata and requires every key to
// live in the author's own ticket namespace (<authorID>/tickets/...). Only
// images and videos are accepted.
func normalizeAttachments(in []Attachment, authorID string) ([]Attachment, string) {
	if len(in) > maxAttachments {
		return nil, "too many attachments"
	}
	out := make([]Attachment, 0, len(in))
	prefix := authorID + "/tickets/"
	for _, a := range in {
		a.Type = strings.ToLower(strings.TrimSpace(a.Type))
		a.URL = strings.TrimSpace(a.URL)
		a.PreviewKey = strings.TrimSpace(a.PreviewKey)
		a.PosterKey = strings.TrimSpace(a.PosterKey)
		a.Name = strings.TrimSpace(a.Name)
		a.Mime = strings.TrimSpace(a.Mime)
		if a.Type != "image" && a.Type != "video" {
			return nil, "invalid attachment type"
		}
		if a.URL == "" || !mediaurl.IsAllowed(a.URL) || !strings.HasPrefix(a.URL, prefix) {
			return nil, "invalid attachment url"
		}
		if a.PreviewKey != "" && (!mediaurl.IsAllowed(a.PreviewKey) || !strings.HasPrefix(a.PreviewKey, prefix)) {
			return nil, "invalid attachment preview"
		}
		if a.PosterKey != "" && (!mediaurl.IsAllowed(a.PosterKey) || !strings.HasPrefix(a.PosterKey, prefix)) {
			return nil, "invalid attachment poster"
		}
		if a.Size < 0 || a.Size > maxAttachmentBytes {
			a.Size = 0
		}
		if len([]rune(a.Name)) > 200 {
			a.Name = string([]rune(a.Name)[:200])
		}
		if len([]rune(a.Mime)) > 100 {
			a.Mime = string([]rune(a.Mime)[:100])
		}
		if a.Width < 0 {
			a.Width = 0
		}
		if a.Height < 0 {
			a.Height = 0
		}
		if a.Duration < 0 {
			a.Duration = 0
		}
		out = append(out, a)
	}
	return out, ""
}

func normalizeBody(raw string) (string, string) {
	body := strings.TrimSpace(raw)
	if utf8.RuneCountInString(body) > maxBodyRunes {
		return "", "message is too long"
	}
	return body, ""
}

// ──────────────────────────── User endpoints ────────────────────────────

// ListMine — GET /api/v1/tickets?kind=bug|admin.
// Returns the authenticated user's own tickets for the requested kind (or all
// kinds when omitted), newest activity first.
func (h *Handler) ListMine(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	kind := strings.TrimSpace(c.Query("kind"))
	if kind != "" && !validKind(kind) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid kind"))
		return
	}

	ctx := c.Request.Context()
	args := []interface{}{claims.UserID}
	where := `t.author_id = $1`
	if kind != "" {
		args = append(args, kind)
		where += ` AND t.kind = $2`
	}
	limit := formatLimit(c.Query("limit"), defaultListLimit, maxListLimit)
	args = append(args, limit)

	rows, err := h.db.QueryContext(ctx, `
		SELECT t.id::text, t.kind, t.status, t.author_id::text,
		       COALESCE(u.username, ''), COALESCE(u.display_name, ''), u.avatar_url,
		       COALESCE((SELECT m.body FROM support_ticket_messages m
		                 WHERE m.ticket_id = t.id
		                 ORDER BY m.created_at DESC, m.id DESC LIMIT 1), ''),
		       (SELECT COUNT(*)::int FROM support_ticket_messages m WHERE m.ticket_id = t.id),
		       t.created_at, t.updated_at, t.closed_at, COALESCE(cb.username, '')
		FROM support_tickets t
		JOIN users u ON u.id = t.author_id
		LEFT JOIN users cb ON cb.id = t.closed_by
		WHERE `+where+`
		ORDER BY t.updated_at DESC
		LIMIT $`+itoa(len(args)), args...)
	if err != nil {
		httpx.ServerError(c, "list tickets", err)
		return
	}
	defer rows.Close()

	items := []TicketSummary{}
	for rows.Next() {
		var t TicketSummary
		if err := rows.Scan(&t.ID, &t.Kind, &t.Status, &t.AuthorID,
			&t.AuthorUsername, &t.AuthorDisplayName, &t.AuthorAvatarURL,
			&t.LastMessage, &t.MessageCount, &t.CreatedAt, &t.UpdatedAt,
			&t.ClosedAt, &t.ClosedBy); err != nil {
			httpx.ServerError(c, "scan ticket", err)
			return
		}
		items = append(items, t)
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "iterate tickets", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"items": items}))
}

// ListStaff — GET /api/v1/moderation/tickets?kind=bug|admin&status=open|closed|all.
// Staff-only list for the moderation tickets screen; the kind must be one the
// caller's role covers.
func (h *Handler) ListStaff(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	kind := strings.TrimSpace(c.Query("kind"))
	if !validKind(kind) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid kind"))
		return
	}
	ctx := c.Request.Context()
	roles, err := authz.LoadRoles(ctx, h.db, claims.UserID)
	if err != nil {
		httpx.ServerError(c, "check ticket role", err)
		return
	}
	if !staffAllowedForKind(kind, roles) {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Ticket access required"))
		return
	}

	status := strings.TrimSpace(c.Query("status"))
	if status == "" {
		status = statusOpen
	}
	if status != statusOpen && status != statusClosed && status != "all" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid status"))
		return
	}
	args := []interface{}{kind}
	where := `t.kind = $1`
	if status != "all" {
		args = append(args, status)
		where += ` AND t.status = $2`
	}
	limit := formatLimit(c.Query("limit"), defaultListLimit, maxListLimit)
	args = append(args, limit)

	rows, err := h.db.QueryContext(ctx, `
		SELECT t.id::text, t.kind, t.status, t.author_id::text,
		       COALESCE(u.username, ''), COALESCE(u.display_name, ''), u.avatar_url,
		       COALESCE((SELECT m.body FROM support_ticket_messages m
		                 WHERE m.ticket_id = t.id
		                 ORDER BY m.created_at DESC, m.id DESC LIMIT 1), ''),
		       (SELECT COUNT(*)::int FROM support_ticket_messages m WHERE m.ticket_id = t.id),
		       t.created_at, t.updated_at, t.closed_at, COALESCE(cb.username, '')
		FROM support_tickets t
		JOIN users u ON u.id = t.author_id
		LEFT JOIN users cb ON cb.id = t.closed_by
		WHERE `+where+`
		ORDER BY t.updated_at DESC
		LIMIT $`+itoa(len(args)), args...)
	if err != nil {
		httpx.ServerError(c, "list support tickets", err)
		return
	}
	defer rows.Close()

	items := []TicketSummary{}
	for rows.Next() {
		var t TicketSummary
		if err := rows.Scan(&t.ID, &t.Kind, &t.Status, &t.AuthorID,
			&t.AuthorUsername, &t.AuthorDisplayName, &t.AuthorAvatarURL,
			&t.LastMessage, &t.MessageCount, &t.CreatedAt, &t.UpdatedAt,
			&t.ClosedAt, &t.ClosedBy); err != nil {
			httpx.ServerError(c, "scan support ticket", err)
			return
		}
		items = append(items, t)
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "iterate support tickets", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"items": items}))
}

// CreateTicket — POST /api/v1/tickets {kind, body, attachments}.
// Any authenticated user opens a ticket; the initial body becomes the first
// message of the thread and must contain text and/or at least one attachment.
func (h *Handler) CreateTicket(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	var body struct {
		Kind        string       `json:"kind"`
		Body        string       `json:"body"`
		Attachments []Attachment `json:"attachments"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}
	kind := strings.TrimSpace(body.Kind)
	if !validKind(kind) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid ticket kind"))
		return
	}
	text, msg := normalizeBody(body.Body)
	if msg != "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(msg))
		return
	}
	attachments, msg := normalizeAttachments(body.Attachments, claims.UserID)
	if msg != "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(msg))
		return
	}
	if text == "" && len(attachments) == 0 {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Message cannot be empty"))
		return
	}
	rawAttachments, err := json.Marshal(attachments)
	if err != nil {
		httpx.ServerError(c, "encode attachments", err)
		return
	}

	ctx := c.Request.Context()
	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		httpx.ServerError(c, "begin ticket tx", err)
		return
	}
	defer tx.Rollback()

	ticket := TicketSummary{
		Kind:           kind,
		Status:         statusOpen,
		AuthorID:       claims.UserID,
		AuthorUsername: claims.Username,
		LastMessage:    text,
		MessageCount:   1,
	}
	if err := tx.QueryRowContext(ctx, `
		INSERT INTO support_tickets (kind, author_id)
		VALUES ($1, $2)
		RETURNING id::text, created_at, updated_at`, kind, claims.UserID).
		Scan(&ticket.ID, &ticket.CreatedAt, &ticket.UpdatedAt); err != nil {
		httpx.ServerError(c, "create ticket", err)
		return
	}
	message := TicketMessage{
		TicketID:       ticket.ID,
		AuthorID:       claims.UserID,
		AuthorUsername: claims.Username,
		IsStaff:        false,
		Body:           text,
		Attachments:    attachments,
	}
	if err := tx.QueryRowContext(ctx, `
		INSERT INTO support_ticket_messages (ticket_id, author_id, body, attachments)
		VALUES ($1, $2, $3, $4)
		RETURNING id::text, created_at`, ticket.ID, claims.UserID, text, string(rawAttachments)).
		Scan(&message.ID, &message.CreatedAt); err != nil {
		httpx.ServerError(c, "create ticket message", err)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "commit ticket", err)
		return
	}

	out := Ticket{
		TicketSummary:  ticket,
		Messages:       []TicketMessage{message},
		ViewerIsAuthor: true,
		CanReply:       true,
		CanClose:       false,
		CanReopen:      false,
	}
	h.publishTicket(websocket.MessageTypeNewTicket, map[string]interface{}{
		"id":     ticket.ID,
		"kind":   ticket.Kind,
		"status": ticket.Status,
	})
	c.JSON(http.StatusCreated, models.SuccessResponse(out))
}

// loadTicketRow loads one ticket summary (without messages).
func (h *Handler) loadTicketRow(ctx context.Context, id string) (*TicketSummary, error) {
	var t TicketSummary
	err := h.db.QueryRowContext(ctx, `
		SELECT t.id::text, t.kind, t.status, t.author_id::text,
		       COALESCE(u.username, ''), COALESCE(u.display_name, ''), u.avatar_url,
		       COALESCE((SELECT m.body FROM support_ticket_messages m
		                 WHERE m.ticket_id = t.id
		                 ORDER BY m.created_at DESC, m.id DESC LIMIT 1), ''),
		       (SELECT COUNT(*)::int FROM support_ticket_messages m WHERE m.ticket_id = t.id),
		       t.created_at, t.updated_at, t.closed_at, COALESCE(cb.username, '')
		FROM support_tickets t
		JOIN users u ON u.id = t.author_id
		LEFT JOIN users cb ON cb.id = t.closed_by
		WHERE t.id = $1`, id).
		Scan(&t.ID, &t.Kind, &t.Status, &t.AuthorID,
			&t.AuthorUsername, &t.AuthorDisplayName, &t.AuthorAvatarURL,
			&t.LastMessage, &t.MessageCount, &t.CreatedAt, &t.UpdatedAt,
			&t.ClosedAt, &t.ClosedBy)
	if err != nil {
		return nil, err
	}
	return &t, nil
}

// loadMessages loads a full ticket thread, oldest first.
func (h *Handler) loadMessages(ctx context.Context, ticketID string) ([]TicketMessage, error) {
	rows, err := h.db.QueryContext(ctx, `
		SELECT m.id::text, m.ticket_id::text, m.author_id::text,
		       COALESCE(u.username, ''), COALESCE(u.display_name, ''), u.avatar_url,
		       EXISTS (
		         SELECT 1 FROM user_roles r
		         WHERE r.user_id = m.author_id
		           AND r.role IN ('helper', 'moderator', 'curator', 'developer', 'admin')
		       ),
		       m.body, m.attachments, m.created_at
		FROM support_ticket_messages m
		LEFT JOIN users u ON u.id = m.author_id
		WHERE m.ticket_id = $1
		ORDER BY m.created_at ASC, m.id ASC`, ticketID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	messages := []TicketMessage{}
	for rows.Next() {
		var m TicketMessage
		var raw []byte
		if err := rows.Scan(&m.ID, &m.TicketID, &m.AuthorID,
			&m.AuthorUsername, &m.AuthorDisplayName, &m.AuthorAvatarURL,
			&m.IsStaff, &m.Body, &raw, &m.CreatedAt); err != nil {
			return nil, err
		}
		m.Attachments = []Attachment{}
		if len(raw) > 0 {
			_ = json.Unmarshal(raw, &m.Attachments)
			if m.Attachments == nil {
				m.Attachments = []Attachment{}
			}
		}
		messages = append(messages, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return messages, nil
}

// GetTicket — GET /api/v1/tickets/:id.
// Author or staff whose role covers the kind. Non-authorized callers get 404
// so the existence of someone else's ticket is not disclosed.
func (h *Handler) GetTicket(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if _, err := uuid.Parse(id); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid ticket id"))
		return
	}
	ctx := c.Request.Context()
	roles, err := authz.LoadRoles(ctx, h.db, claims.UserID)
	if err != nil {
		httpx.ServerError(c, "check ticket role", err)
		return
	}
	t, err := h.loadTicketRow(ctx, id)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Ticket not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "load ticket", err)
		return
	}
	isAuthor := claims.UserID == t.AuthorID
	if !canAccessTicket(t.Kind, t.AuthorID, claims.UserID, roles) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Ticket not found"))
		return
	}
	messages, err := h.loadMessages(ctx, id)
	if err != nil {
		httpx.ServerError(c, "load ticket messages", err)
		return
	}
	staffAllowed := staffAllowedForKind(t.Kind, roles)
	out := Ticket{
		TicketSummary:  *t,
		Messages:       messages,
		ViewerIsAuthor: isAuthor,
		CanReply:       t.Status == statusOpen && (isAuthor || staffAllowed),
		CanClose:       t.Status == statusOpen && staffAllowed,
		CanReopen:      t.Status == statusClosed && staffAllowed && roles.CanReopenTickets(),
	}
	c.JSON(http.StatusOK, models.SuccessResponse(out))
}

// AddMessage — POST /api/v1/tickets/:id/messages {body, attachments}.
// Both the author and covering staff may reply while the ticket is open.
func (h *Handler) AddMessage(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if _, err := uuid.Parse(id); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid ticket id"))
		return
	}
	var body struct {
		Body        string       `json:"body"`
		Attachments []Attachment `json:"attachments"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}
	text, msg := normalizeBody(body.Body)
	if msg != "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(msg))
		return
	}
	attachments, msg := normalizeAttachments(body.Attachments, claims.UserID)
	if msg != "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse(msg))
		return
	}
	if text == "" && len(attachments) == 0 {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Message cannot be empty"))
		return
	}
	rawAttachments, err := json.Marshal(attachments)
	if err != nil {
		httpx.ServerError(c, "encode attachments", err)
		return
	}

	ctx := c.Request.Context()
	roles, err := authz.LoadRoles(ctx, h.db, claims.UserID)
	if err != nil {
		httpx.ServerError(c, "check ticket role", err)
		return
	}
	t, err := h.loadTicketRow(ctx, id)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Ticket not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "load ticket", err)
		return
	}
	if !canAccessTicket(t.Kind, t.AuthorID, claims.UserID, roles) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Ticket not found"))
		return
	}
	if t.Status != statusOpen {
		c.JSON(http.StatusConflict, gin.H{
			"success": false, "error": "Ticket is closed", "code": "ticket_closed",
		})
		return
	}

	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		httpx.ServerError(c, "begin message tx", err)
		return
	}
	defer tx.Rollback()
	message := TicketMessage{
		TicketID:       id,
		AuthorID:       claims.UserID,
		AuthorUsername: claims.Username,
		IsStaff:        roles.IsStaff(),
		Body:           text,
		Attachments:    attachments,
	}
	if err := tx.QueryRowContext(ctx, `
		INSERT INTO support_ticket_messages (ticket_id, author_id, body, attachments)
		VALUES ($1, $2, $3, $4)
		RETURNING id::text, created_at`, id, claims.UserID, text, string(rawAttachments)).
		Scan(&message.ID, &message.CreatedAt); err != nil {
		httpx.ServerError(c, "create ticket message", err)
		return
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE support_tickets SET updated_at = NOW() WHERE id = $1`, id); err != nil {
		httpx.ServerError(c, "touch ticket", err)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "commit ticket message", err)
		return
	}
	h.publishTicket(websocket.MessageTypeTicketUpdated, map[string]interface{}{
		"id":     id,
		"kind":   t.Kind,
		"status": t.Status,
	})
	c.JSON(http.StatusCreated, models.SuccessResponse(message))
}

// CloseTicket — POST /api/v1/tickets/:id/close.
// Covering staff close an open ticket; the author loses the reply composer.
func (h *Handler) CloseTicket(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if _, err := uuid.Parse(id); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid ticket id"))
		return
	}
	ctx := c.Request.Context()
	roles, err := authz.LoadRoles(ctx, h.db, claims.UserID)
	if err != nil {
		httpx.ServerError(c, "check ticket role", err)
		return
	}
	t, err := h.loadTicketRow(ctx, id)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Ticket not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "load ticket", err)
		return
	}
	if !staffAllowedForKind(t.Kind, roles) {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Ticket access required"))
		return
	}
	if t.Status == statusClosed {
		c.JSON(http.StatusConflict, gin.H{
			"success": false, "error": "Ticket is already closed", "code": "ticket_already_closed",
		})
		return
	}
	if _, err := h.db.ExecContext(ctx, `
		UPDATE support_tickets
		SET status = 'closed', closed_at = NOW(), closed_by = $2, updated_at = NOW()
		WHERE id = $1`, id, claims.UserID); err != nil {
		httpx.ServerError(c, "close ticket", err)
		return
	}
	h.publishTicket(websocket.MessageTypeTicketUpdated, map[string]interface{}{
		"id": id, "kind": t.Kind, "status": statusClosed,
	})
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"id": id, "status": statusClosed}))
}

// ReopenTicket — POST /api/v1/tickets/:id/reopen.
// Higher staff (developer/admin) reopen a closed ticket.
func (h *Handler) ReopenTicket(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if _, err := uuid.Parse(id); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid ticket id"))
		return
	}
	ctx := c.Request.Context()
	roles, err := authz.LoadRoles(ctx, h.db, claims.UserID)
	if err != nil {
		httpx.ServerError(c, "check ticket role", err)
		return
	}
	t, err := h.loadTicketRow(ctx, id)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Ticket not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "load ticket", err)
		return
	}
	if !staffAllowedForKind(t.Kind, roles) || !roles.CanReopenTickets() {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false, "error": "Not allowed to reopen tickets", "code": "ticket_reopen_forbidden",
		})
		return
	}
	if t.Status == statusOpen {
		c.JSON(http.StatusConflict, gin.H{
			"success": false, "error": "Ticket is already open", "code": "ticket_already_open",
		})
		return
	}
	if _, err := h.db.ExecContext(ctx, `
		UPDATE support_tickets
		SET status = 'open', closed_at = NULL, closed_by = NULL, updated_at = NOW()
		WHERE id = $1`, id); err != nil {
		httpx.ServerError(c, "reopen ticket", err)
		return
	}
	h.publishTicket(websocket.MessageTypeTicketUpdated, map[string]interface{}{
		"id": id, "kind": t.Kind, "status": statusOpen,
	})
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"id": id, "status": statusOpen}))
}

func (h *Handler) publishTicket(eventType string, payload map[string]interface{}) {
	if h.hub == nil {
		return
	}
	if eventType == websocket.MessageTypeNewTicket {
		_ = h.hub.PublishNewTicket(payload)
		return
	}
	_ = h.hub.PublishTicketUpdated(payload)
}

// AttachmentAccess is the storage read gate for keys under the private
// `uploads` bucket used by ticket attachments. It resolves the ticket that
// references the key and applies the same access rule as GetTicket.
//
// found=false means no ticket message references the key yet (upload preview
// window / orphan); callers then fall back to the uploader-prefix rule.
func AttachmentAccess(db *sql.DB, viewerID, key string) (found bool, allowed bool) {
	if db == nil || viewerID == "" || key == "" {
		return false, false
	}
	ctx := context.Background()
	var authorID, kind string
	err := db.QueryRowContext(ctx, `
		SELECT t.author_id::text, t.kind
		FROM support_ticket_messages m
		JOIN support_tickets t ON t.id = m.ticket_id
		WHERE EXISTS (
			SELECT 1 FROM jsonb_array_elements(m.attachments) a
			WHERE a->>'url' = $1 OR a->>'poster_key' = $1 OR a->>'preview_key' = $1
		)
		LIMIT 1`, key, key).Scan(&authorID, &kind)
	if err == sql.ErrNoRows {
		return false, false
	}
	if err != nil {
		return false, false
	}
	if viewerID == authorID {
		return true, true
	}
	roles, err := authz.LoadRoles(ctx, db, viewerID)
	if err != nil {
		return true, false
	}
	return true, staffAllowedForKind(kind, roles)
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
