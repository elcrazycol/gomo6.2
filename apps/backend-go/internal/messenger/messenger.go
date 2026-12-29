// Package messenger implements the messenger domain: conversations (1:1,
// groups, personal notes), messages with client-side E2E encryption, read
// receipts, pinning, membership and group management. Extracted from the
// former api/handlers god package as part of the F1 sweep — the domain is
// self-contained (its own SQL, client-side E2E encryption layer, attachment
// validation, push delivery and WebSocket broadcast), so it lives as a leaf
// package next to socialpreview/translations/notifications and is wired into
// the router from routes.go.
package messenger

import (
	"context"
	"database/sql"
	"fmt"
	"regexp"
	"time"

	"github.com/gomo6/backend/internal/httpx"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/bg"
	"github.com/gomo6/backend/internal/bots"
	"github.com/gomo6/backend/internal/messenger/content"
	"github.com/gomo6/backend/internal/messenger/e2e"
	"github.com/gomo6/backend/internal/messenger/model"
	"github.com/gomo6/backend/internal/middleware"
	"github.com/gomo6/backend/internal/push"
	"github.com/gomo6/backend/internal/storage"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/redis/go-redis/v9"
)

var uuidRegex = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// isUUID checks if a string is a valid UUID format.
func isUUID(s string) bool {
	return uuidRegex.MatchString(s)
}

// notesContentMarker prefixes every stored message in the personal notes
// conversation ("Заметки"). Everything after the marker is a client-encrypted
// AES-256-GCM blob (see apps/web/src/utils/notesCrypto.ts). The server stores
// the blob verbatim and never attempts to decrypt it, so note plaintext never
// reaches the server.
const notesContentMarker = "e2enote1:"

// 1:1 E2E envelope constants mirror the isolated internal/messenger/e2e
// contract package (kept as aliases for the existing call sites/tests).
const (
	e2eContentMarker   = e2e.ContentMarker
	e2eEnvelopeVersion = e2e.EnvelopeVersion
	e2eAlgP256AESGCM   = e2e.AlgP256AESGCM
)

// maxE2EContentLen caps an E2E ciphertext payload: base64 of up to ~4000 runes
// of plaintext plus nonce + GCM tag + envelope overhead, with slack.
const maxE2EContentLen = 24000

// Supported encryption modes for a conversation.
const (
	encryptionModeServer = "server"
	encryptionModeE2E    = "e2e"
)

// maxNotesContentLen caps the notes ciphertext payload: base64 of up to ~4000
// runes of plaintext plus the 12-byte nonce and GCM tag, with slack.
const maxNotesContentLen = 24000

// maxNotesMetaLen caps the client-encrypted notes metadata blob (pin/folder/tags).
// The plaintext JSON is tiny (a few short strings), so this is generous slack
// for the base64 + GCM overhead.
const maxNotesMetaLen = 4096

// ─── API types (aliases to the model package) ───────────────────────────────
// The DTOs live in internal/messenger/model so the wire contract has its own
// small, dependency-free package. Aliases keep the existing handler/test code
// source-compatible during the decomposition.

type ConversationResponse = model.ConversationResponse
type MessageEnc = model.MessageEnc
type MessageResponse = model.MessageResponse
type Attachment = model.Attachment
type SendMessageRequest = model.SendMessageRequest
type AttachmentInput = model.AttachmentInput
type EditMessageRequest = model.EditMessageRequest
type ToggleReactionRequest = model.ToggleReactionRequest
type UpdateNotesMetaRequest = model.UpdateNotesMetaRequest
type MarkReadRequest = model.MarkReadRequest
type CreateGroupRequest = model.CreateGroupRequest
type UpdateGroupRequest = model.UpdateGroupRequest
type AddMembersRequest = model.AddMembersRequest
type GroupMemberResponse = model.GroupMemberResponse
type ReactionUser = model.ReactionUser
type ReactionSummary = model.ReactionSummary

// maxGroupSize caps how many members a group conversation can have.
const maxGroupSize = 100

// ─── Handler ────────────────────────────────────────────────────────────────

// MessengerHandler handles all messenger REST endpoints.
// Content is encrypted at rest with AES-256-GCM (when MESSENGER_ENCRYPTION_KEY is set).
// Security: TLS in transit, encryption at rest, RLS on tables, plaintext-only content filter.
type MessengerHandler struct {
	db      *sql.DB
	hub     *websocket.Hub
	storage *storage.StorageClient
	push    *push.Service
	// systemDB is the privileged maintenance/system pool used for background
	// fan-out lookups and Bot API in-process handler invocations (explicit
	// access predicates still run in code). Nil in unit tests -> falls back to db.
	systemDB *sql.DB
	// workers bounds best-effort background work (realtime fan-out, storage
	// cleanup, bot updates) spawned after a request commits. Injected per
	// handler instead of a package-level pool so tests/instances can own it.
	workers *bg.Pool
	// redis backs the data-cache invalidation a block needs: profile/status
	// responses are cached per viewer, and a block flips several of them at
	// once. Nil disables invalidation (tests, Redis-less deployments).
	redis *redis.Client
	// botUpdates is the Bot API update queue (nil in unit tests / Bot API off).
	botUpdates *bots.Service
}

func NewMessengerHandler(db *sql.DB, hub *websocket.Hub) *MessengerHandler {
	return &MessengerHandler{
		db:      db,
		hub:     hub,
		workers: bg.New("messenger-publish", 8, 4096),
	}
}

// SetWorkers overrides the bounded background pool (tests / custom wiring).
func (h *MessengerHandler) SetWorkers(pool *bg.Pool) { h.workers = pool }

// bgGo schedules best-effort work on the handler's bounded pool. A manually
// constructed handler without a pool (tests) still works: it runs the task on
// a plain goroutine rather than panicking.
func (h *MessengerHandler) bgGo(fn func()) {
	if h != nil && h.workers != nil {
		h.workers.Go(fn)
		return
	}
	go fn()
}

// SetSystemDB injects the privileged pool used for server-side lookups that
// have no per-user RLS context (member fan-out, push recipients, bot bridge,
// storage reference checks). Request-scoped handlers keep using h.db/tx RLS.
func (h *MessengerHandler) SetSystemDB(db *sql.DB) { h.systemDB = db }

// lookupDB returns the privileged system pool when configured, otherwise the
// regular pool (tests / single-role deployments).
func (h *MessengerHandler) lookupDB() *sql.DB {
	if h != nil && h.systemDB != nil {
		return h.systemDB
	}
	if h == nil {
		return nil
	}
	return h.db
}

func (h *MessengerHandler) SetStorage(s *storage.StorageClient) { h.storage = s }
func (h *MessengerHandler) SetPushService(p *push.Service)      { h.push = p }
func (h *MessengerHandler) SetRedis(r *redis.Client)            { h.redis = r }

// ─── Helpers ────────────────────────────────────────────────────────────────

func getClaims(c *gin.Context) *auth.Claims {
	return httpx.AuthenticatedClaims(c)
}

func ensureAuth(c *gin.Context) *auth.Claims {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return nil
	}
	if required, _ := c.Get("messenger_tx_required"); required == true {
		if tx, ok := c.Value("messenger_tx").(*sql.Tx); !ok || tx == nil {
			httpx.ServerError(c, "missing request transaction", fmt.Errorf("messenger transaction is missing"))
			return nil
		}
	}
	return claims
}

// dbExecutor is implemented by both *sql.DB and *sql.Tx. Messenger handlers
// always use the request-scoped transaction when the route middleware provides one.
type dbExecutor interface {
	Exec(query string, args ...interface{}) (sql.Result, error)
	Query(query string, args ...interface{}) (*sql.Rows, error)
	QueryRow(query string, args ...interface{}) *sql.Row
}

func (h *MessengerHandler) dbFor(c *gin.Context) dbExecutor {
	if tx, ok := c.Value("messenger_tx").(*sql.Tx); ok && tx != nil {
		return tx
	}
	// Direct handler tests and legacy internal callers may still exercise a
	// handler without route middleware. Public messenger routes always set this
	// marker, making a missing transaction fail closed instead of silently using
	// a pooled connection without SET LOCAL.
	if required, _ := c.Get("messenger_tx_required"); required == true {
		return nil
	}
	if c != nil && c.GetBool("messenger_system_db") && h.systemDB != nil {
		return h.systemDB
	}
	return h.db
}

func queueAfterCommit(c *gin.Context, hook func()) {
	middleware.QueueMessengerAfterCommit(c, hook)
}

func (h *MessengerHandler) txFor(c *gin.Context) (*sql.Tx, bool, error) {
	if tx, ok := c.Value("messenger_tx").(*sql.Tx); ok && tx != nil {
		return tx, false, nil
	}
	if required, _ := c.Get("messenger_tx_required"); required == true {
		return nil, false, fmt.Errorf("messenger transaction is missing")
	}
	base := h.db
	if c != nil && c.GetBool("messenger_system_db") && h.systemDB != nil {
		base = h.systemDB
	}
	tx, err := base.BeginTx(c.Request.Context(), nil)
	return tx, true, err
}

// isMember checks if a user is a member of a conversation.
func (h *MessengerHandler) isMember(c *gin.Context, conversationID, userID string) (bool, error) {
	var ok bool
	err := h.dbFor(c).QueryRow(
		"SELECT EXISTS(SELECT 1 FROM chat_members WHERE conversation_id = $1 AND user_id = $2)",
		conversationID, userID,
	).Scan(&ok)
	return ok, err
}

// listConversationMemberIDs returns the user IDs of all members in a
// conversation for background WebSocket fan-out to messenger_user_<id> rooms.
// Best-effort: returns nil on any error or when the database is unavailable.
func (h *MessengerHandler) listConversationMemberIDs(conversationID string) []string {
	db := h.lookupDB()
	if db == nil || conversationID == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1*time.Second)
	defer cancel()
	rows, err := db.QueryContext(ctx,
		"SELECT user_id FROM chat_members WHERE conversation_id = $1",
		conversationID,
	)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil && id != "" {
			ids = append(ids, id)
		}
	}
	return ids
}

// areFriends reports whether two users have a confirmed friendship.
func (h *MessengerHandler) areFriends(c *gin.Context, user1, user2 string) (bool, error) {
	var ok bool
	err := h.dbFor(c).QueryRow(`
		SELECT EXISTS(
			SELECT 1 FROM friendships
			WHERE (user1_id = $1 AND user2_id = $2) OR (user1_id = $2 AND user2_id = $1)
		)`, user1, user2).Scan(&ok)
	return ok, err
}

// validateAudioMeta / hasHTML / sanitizeContent delegate to the pure content
// package; wrappers keep the historical package-internal call sites/tests.
func validateAudioMeta(meta string) error { return content.ValidateAudioMeta(meta) }

func hasHTML(s string) bool { return content.HasHTML(s) }

func sanitizeContent(s string) (string, error) { return content.Sanitize(s) }

// generateClientID creates a client-side idempotency key.
func GenerateClientID() string {
	return fmt.Sprintf("c%d", time.Now().UnixNano())
}

// FindOrCreateConversation atomically finds or creates a regular 1:1
// conversation. The database function is deliberately called through the
// request-scoped executor so RLS and the user binding remain in force.
func (h *MessengerHandler) FindOrCreateConversation(c *gin.Context, user1, user2 string) (string, error) {
	var convID string
	if err := h.dbFor(c).QueryRow(
		"SELECT find_or_create_conversation($1, $2)", user1, user2,
	).Scan(&convID); err != nil {
		return "", fmt.Errorf("find_or_create_conversation: %w", err)
	}
	return convID, nil
}

// voicePreviewLabel returns the conversation-list label for a message that
// carries only a voice note: its content is blank, and a blank preview in the
// chat list reads like a bug.
