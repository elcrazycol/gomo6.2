package websocket

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gomo6/backend/internal/authz"
	"github.com/gomo6/backend/internal/bg"
	"github.com/gomo6/backend/internal/channelaccess"
	"github.com/gomo6/backend/internal/crypto"
	"github.com/gomo6/backend/internal/logsafe"
	"github.com/gomo6/backend/internal/metrics"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/gomo6/backend/internal/storyaccess"
	"github.com/redis/go-redis/v9"
)

const (
	// Message types
	MessageTypeNewPost         = "new_post"
	MessageTypeNewThread       = "new_thread"
	MessageTypeNewReply        = "new_reply"
	MessageTypeLike            = "like"
	MessageTypeUnlike          = "unlike"
	MessageTypeTyping          = "typing"
	MessageTypePresence        = "presence"
	MessageTypeSubscribe       = "subscribe"
	MessageTypeUnsubscribe     = "unsubscribe"
	MessageTypePing            = "ping"
	MessageTypeNewWallPost     = "new_wall_post"
	MessageTypeUpdateWallPost  = "update_wall_post"
	MessageTypeDeleteWallPost  = "delete_wall_post"
	MessageTypeNewChatMessage  = "new_chat_message"
	MessageTypeUserOnline      = "user_online"
	MessageTypeUserOffline     = "user_offline"
	MessageTypeNewNotification = "new_notification"
	MessageTypeNowPlaying      = "now_playing"
	// Presence: snapshot of a user's online state, sent right after
	// subscribing to their presence_<userID> room so the viewer sees the
	// status immediately (before the first delta arrives).
	MessageTypePresenceSnapshot = "presence_snapshot"
	// Messenger-specific events
	MessageTypeMessageEdited       = "message_edited"
	MessageTypeMessageDeleted      = "message_deleted"
	MessageTypeMessageReaction     = "message_reaction"
	MessageTypeVoiceListened       = "message_voice_listened"
	MessageTypeReadReceipt         = "read_receipt"
	MessageTypeDeliveryReceipt     = "delivery_receipt"
	MessageTypeChatTyping          = "chat_typing"
	MessageTypeSessionRevoked      = "session_revoked"
	MessageTypeConversationUpdated = "conversation_updated"
	// MessageTypeMessengerRefresh tells one user's clients to refetch the
	// conversation list (a relational change, not a message): blocks and
	// unblocks change avatars, previews and presence in one sweep. Routed to
	// the user's own notifications_<id> room (always subscribed while signed
	// in), never broadcast — the event carries no content.
	MessageTypeMessengerRefresh  = "messenger_refresh"
	MessageTypeBotCallbackAnswer = "bot_callback_answer"
	// Bot streaming drafts (ephemeral, never persisted): a draft update carries
	// the (encrypted) content + draft metadata, bot_draft_cleared removes it.
	MessageTypeBotMessageDraft = "bot_message_draft"
	MessageTypeBotDraftCleared = "bot_draft_cleared"
	// MessageTypeProgressUpdated is a personal, content-free hint that the
	// user's Activity Pass / daily quest state changed (XP credited, a daily
	// quest completed or claimed). Sent to the user's own notifications room;
	// clients refetch /pass/me, /quests/daily and /pass/attention.
	MessageTypeProgressUpdated = "progress_updated"

	// GomoSub text-channel (chat) events — separate from the E2E messenger
	// pipeline: this content is plaintext and moderatable by design.
	RedisChannelChannelChat = "realtime:channel_chat"

	MessageTypeNewChannelMessage     = "new_channel_message"
	MessageTypeChannelMessageEdited  = "channel_message_edited"
	MessageTypeChannelMessageDeleted = "channel_message_deleted"

	// Stories. Lifecycle events go to the owner's room (a user's peers or a
	// GomoSub's viewers); counters go only to the author's private room so a
	// stranger who can open a public profile never learns who viewed what.
	RedisChannelStories = "realtime:stories"

	MessageTypeNewStory      = "new_story"
	MessageTypeStoryUpdated  = "story_updated"
	MessageTypeStoryDeleted  = "story_deleted"
	MessageTypeStoryViewed   = "story_viewed"
	MessageTypeStoryReaction = "story_reaction"

	// Content-moderation events: a fresh report fans out to the "moderation"
	// room so open moderation screens show it immediately.
	MessageTypeNewReport = "new_report"
	// A fresh sanction appeal — same room, so the appeals queue updates live.
	MessageTypeNewAppeal = "new_appeal"
	// Support ticket events (new ticket / reply / close / reopen) — same
	// moderation room, payload carries ids and kind only, never ticket text.
	MessageTypeNewTicket     = "new_ticket"
	MessageTypeTicketUpdated = "ticket_updated"

	// A profile edit (display name, avatar, nickname style, badge...). It fans
	// out to the public feed room because a nickname can appear in any feed,
	// thread or wall, and carries only the user id — nothing private.
	MessageTypeProfileUpdated = "profile_updated"

	// A gomosub roster change (join/leave/kick/ban/timeout/role grant). The
	// payload carries only ids + action: clients refetch through audited
	// REST, so nothing membership-private leaks through the socket.
	MessageTypeGomoSubMemberChanged = "gomosub_member_changed"

	// Redis channels
	RedisChannelPosts         = "realtime:posts"
	RedisChannelThreads       = "realtime:threads"
	RedisChannelLikes         = "realtime:likes"
	RedisChannelWall          = "realtime:wall"
	RedisChannelChat          = "realtime:chat"
	RedisChannelStatus        = "realtime:status"
	RedisChannelNotifications = "realtime:notifications"
	RedisChannelSpotify       = "realtime:spotify"
	RedisChannelUserRevoke    = "user:revoke"
	RedisChannelModeration    = "realtime:moderation"
	RedisChannelProfiles      = "realtime:profiles"

	// Presence lifecycle timings
	PresenceTTL        = 60 * time.Second // how long a user stays "online" without any heartbeat
	PresenceSweepEvery = 15 * time.Second // how often the sweeper expires stale presence markers
	// Must stay below PresenceTTL: a user whose WebSocket is unavailable (or
	// between pings) is kept online by their REST activity alone, and a touch
	// throttle longer than the TTL let the marker expire while they were
	// actively using the site.
	PresenceTouchEvery = 30 * time.Second
)

// Redis keys of the presence store
const (
	redisPresenceKey         = "presence:online"       // ZSET: userID → last-heartbeat unix seconds
	redisPresenceLastSeenKey = "presence:last_seen:%s" // RFC3339 last-activity cache
	redisPresenceLastSeenTTL = 24 * time.Hour
)

// Message represents a WebSocket message
type Message struct {
	Type      string          `json:"type"`
	Room      string          `json:"room,omitempty"`
	Data      json.RawMessage `json:"data"`
	UserID    string          `json:"user_id,omitempty"`
	Username  string          `json:"username,omitempty"`
	Timestamp int64           `json:"timestamp"`
}

// RealtimeEvent represents an event published to Redis
type RealtimeEvent struct {
	Type    string      `json:"type"`
	Payload interface{} `json:"payload"`
}

// PresenceStatus carries the online state of one user as read from the Redis
// presence store (no DB involved).
type PresenceStatus struct {
	Online   bool
	LastSeen time.Time
}

// Hub maintains the set of active clients and broadcasts messages
type Hub struct {
	clients              map[*Client]bool
	broadcast            chan []byte
	register             chan *Client
	unregister           chan *Client
	rooms                map[string]map[*Client]bool
	presence             map[string]*Client
	mu                   sync.RWMutex
	redis                *redis.Client
	db                   *sql.DB
	ctx                  context.Context
	cancel               context.CancelFunc
	allowedOrigins       []string
	rateLimiter          *RateLimiter
	statusUpdateDebounce map[string]*time.Timer
	statusUpdateMu       sync.Mutex
	presencePool         *bg.Pool
	stopped              bool
}

// NewHub creates a new Hub with Redis integration
func NewHub(redisClient *redis.Client, allowedOrigins []string) *Hub {
	ctx, cancel := context.WithCancel(context.Background())
	if allowedOrigins == nil {
		allowedOrigins = []string{"http://localhost:5173", "http://localhost:8080"}
	}
	return &Hub{
		clients:              make(map[*Client]bool),
		broadcast:            make(chan []byte),
		register:             make(chan *Client),
		unregister:           make(chan *Client),
		rooms:                make(map[string]map[*Client]bool),
		presence:             make(map[string]*Client),
		redis:                redisClient,
		db:                   nil, // will be set via SetDB method
		ctx:                  ctx,
		cancel:               cancel,
		allowedOrigins:       allowedOrigins,
		rateLimiter:          NewRateLimiter(redisClient, 60, time.Minute), // 60 messages per minute, Redis-backed
		statusUpdateDebounce: make(map[string]*time.Timer),
		// Presence DB writes + status broadcasts are best-effort and must not
		// spawn a goroutine per connect/disconnect: a reconnect storm would
		// otherwise pile up thousands of them. Generous queue so drops stay rare.
		presencePool: bg.New("ws-presence", 4, 4096),
	}
}

// SetDB sets the database connection for the Hub
func (h *Hub) SetDB(db *sql.DB) {
	h.db = db
}

// withUserTx runs fn inside a short transaction whose RLS binding
// (app.current_user_id) is scoped with SET LOCAL. The old approach executed
// set_config via Exec on a pooled connection: with no transaction in progress,
// set_config(..., true) persists on the session, so the setting leaked to
// unrelated queries on that connection. Scoping it to one transaction prevents
// cross-user RLS contamination.
func (h *Hub) withUserTx(userID string, fn func(tx *sql.Tx) error) error {
	if h.db == nil {
		return fmt.Errorf("websocket hub has no database")
	}
	tx, err := h.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec("SELECT set_config('app.current_user_id', $1, true)", userID); err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// Run starts the Hub and begins listening for Redis messages
func (h *Hub) Run() {
	// Start Redis subscriber in a separate goroutine
	go h.subscribeToRedis()

	// The presence sweeper expires stale online markers (users whose network
	// died without a clean WS close) and flips the DB flag in batches.
	if h.redis != nil {
		go h.runPresenceSweeper(h.ctx)
	}

	for {
		select {
		case client := <-h.register:
			h.mu.Lock()
			if h.stopped || h.ctx.Err() != nil {
				h.mu.Unlock()
				client.closeSend()
				if client.Conn != nil {
					_ = client.Conn.Close()
				}
				continue
			}
			h.clients[client] = true
			metrics.Messenger.WSConnected()
			// Only track in presence if already authenticated (post-auth message)
			if client.UserID != "" {
				h.presence[client.UserID] = client
			}
			h.mu.Unlock()

			// Only update status if the client has authenticated
			if client.UserID != "" {
				h.TouchPresence(client.UserID)
				userID, username := client.UserID, client.Username
				// One bounded task per connect (not two raw goroutines): the DB
				// status write and the presence broadcast run in order.
				h.presencePool.Go(func() {
					h.updateUserOnlineStatus(userID, true)
					h.broadcastUserStatus(userID, username, true)
				})
				log.Printf("[WebSocket] Client connected: %s (%s)", client.Username, client.UserID)
			} else {
				log.Printf("[WebSocket] Client connected (unauthenticated) — waiting for auth message")
			}

		case client := <-h.unregister:
			h.mu.Lock()
			removed := h.removeClientLocked(client)
			h.mu.Unlock()
			if removed {
				logsafe.Printf("[WebSocket] Client disconnected: %s (%s)", client.Username, client.UserID)
				// Multi-connection fix: leave the "online" state only when this was
				// the user's LAST live connection — another tab or device of the
				// same user may legitimately still be connected.
				if !h.hasLiveConnections(client.UserID) {
					userID, username := client.UserID, client.Username
					h.presencePool.Go(func() { h.markUserOffline(userID, username, true) })
				}
			}

		case message := <-h.broadcast:
			broadcastStarted := time.Now()
			// This is a write path: use Lock, never mutate clients while holding
			// RLock. trySend/closeSend serialize channel access with disconnects.
			h.mu.Lock()
			for client := range h.clients {
				if client.trySend(message) {
					client.failedSends = 0
					continue
				}
				client.failedSends++
				// A full non-blocking buffer means this client is not keeping up.
				// Disconnect immediately instead of retaining unbounded pressure.
				h.removeClientLocked(client)
			}
			h.mu.Unlock()
			metrics.Messenger.RecordBroadcast(time.Since(broadcastStarted))

		case <-h.ctx.Done():
			h.mu.Lock()
			for client := range h.clients {
				h.removeClientLocked(client)
			}
			h.mu.Unlock()
			return
		}
	}
}

// removeClientLocked removes a client from every hub index and closes its send
// channel exactly once. The caller must hold h.mu.Lock().
func (h *Hub) removeClientLocked(client *Client) bool {
	if _, ok := h.clients[client]; !ok {
		return false
	}
	delete(h.clients, client)
	metrics.Messenger.WSDisconnected()
	if current, ok := h.presence[client.UserID]; ok && current == client {
		delete(h.presence, client.UserID)
	}
	for room, roomClients := range h.rooms {
		if _, ok := roomClients[client]; !ok {
			continue
		}
		delete(roomClients, client)
		delete(client.Rooms, room)
		if len(roomClients) == 0 {
			delete(h.rooms, room)
		}
	}
	client.closeSend()
	if client.Conn != nil {
		_ = client.Conn.Close()
	}
	// Clear the per-session online marker and record the last activity time —
	// but only when no OTHER connection of the same session remains (the same
	// device may legitimately hold several tabs/connections).
	if client.SessionID != "" && !h.sessionStillConnected(client.UserID, client.SessionID) {
		go h.markSessionOffline(client.UserID, client.SessionID)
	}
	return true
}

// sessionStillConnected reports whether any other client of the same session
// is still registered. The caller must hold h.mu.
func (h *Hub) sessionStillConnected(userID, sessionID string) bool {
	for c := range h.clients {
		if c.UserID == userID && c.SessionID == sessionID {
			return true
		}
	}
	return false
}

// Stop gracefully shuts down the Hub.
func (h *Hub) Stop() {
	h.cancel()
	h.mu.Lock()
	h.stopped = true
	for client := range h.clients {
		h.removeClientLocked(client)
	}
	h.mu.Unlock()
}

// subscribeToRedis listens for messages from Redis Pub/Sub
func (h *Hub) subscribeToRedis() {
	if h.redis == nil {
		log.Println("[WebSocket] Redis not available, skipping Redis subscription")
		return
	}

	pubsub := h.redis.Subscribe(h.ctx, RedisChannelPosts, RedisChannelThreads, RedisChannelLikes, RedisChannelWall, RedisChannelChat, RedisChannelChannelChat, RedisChannelStatus, RedisChannelNotifications, RedisChannelSpotify, RedisChannelUserRevoke, RedisChannelModeration, RedisChannelProfiles, RedisChannelStories)
	defer pubsub.Close()

	log.Println("[WebSocket] Subscribed to Redis channels:", RedisChannelPosts, RedisChannelThreads, RedisChannelLikes, RedisChannelWall, RedisChannelChat, RedisChannelStatus, RedisChannelNotifications)

	ch := pubsub.Channel()

	for {
		select {
		case <-h.ctx.Done():
			log.Println("[WebSocket] Redis subscriber shutting down")
			return

		case msg := <-ch:
			if msg == nil {
				continue
			}
			if msg.Channel == RedisChannelUserRevoke {
				h.handleRevoke(msg.Payload)
				continue
			}

			var event RealtimeEvent
			if err := json.Unmarshal([]byte(msg.Payload), &event); err != nil {
				log.Printf("[WebSocket] Error unmarshaling Redis message: %v", err)
				continue
			}

			h.handleRedisEvent(event)
		}
	}
}

// handleRevoke processes a session-revocation event from Redis. The payload is
// either a JSON object {"user_id": ..., "session_id": ...} (session-scoped
// kick) or a bare user id (legacy full-user kick).
func (h *Hub) handleRevoke(payload string) {
	payload = strings.TrimSpace(payload)
	if payload == "" {
		return
	}
	var evt struct {
		UserID    string `json:"user_id"`
		SessionID string `json:"session_id"`
	}
	if err := json.Unmarshal([]byte(payload), &evt); err == nil && evt.UserID != "" {
		if evt.SessionID != "" {
			h.disconnectSession(evt.UserID, evt.SessionID)
		} else {
			h.disconnectUser(evt.UserID)
		}
		return
	}
	// Legacy payload: a bare user id.
	h.disconnectUser(payload)
}

// disconnectUser closes every local WebSocket owned by a revoked user.
// The hub lock protects all indexes; Client.closeSend is idempotent.
func (h *Hub) disconnectUser(userID string) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return
	}
	h.mu.Lock()
	for client := range h.clients {
		if client.UserID == userID {
			h.removeClientLocked(client)
		}
	}
	h.mu.Unlock()
}

// disconnectSession closes every local WebSocket belonging to one exact session
// (device). Before disconnecting, the kicked device receives a
// session_revoked message so the app can force-logout immediately instead of
// silently reconnecting with a dead token.
func (h *Hub) disconnectSession(userID, sessionID string) {
	userID = strings.TrimSpace(userID)
	sessionID = strings.TrimSpace(sessionID)
	if userID == "" || sessionID == "" {
		return
	}
	h.mu.Lock()
	for client := range h.clients {
		if client.UserID != userID || client.SessionID != sessionID {
			continue
		}
		msg := Message{
			Type:      MessageTypeSessionRevoked,
			Data:      mustMarshalJSON(map[string]string{"session_id": sessionID}),
			Timestamp: time.Now().Unix(),
		}
		if b, err := json.Marshal(msg); err == nil {
			client.trySend(b)
		}
		h.removeClientLocked(client)
	}
	h.mu.Unlock()
}

// handleRedisEvent processes events from Redis and broadcasts to clients

func (h *Hub) handleRedisEvent(event RealtimeEvent) {
	message, messageBytes, ok := marshalRealtimeMessage(event)
	if !ok {
		return
	}
	h.dispatchRealtimeBroadcast(event.Type, event.Payload, message, messageBytes)
}

// marshalRealtimeMessage wraps an event payload into a typed websocket message
// and serializes both layers. ok=false means a marshal failure was logged and
// the event must be dropped.
func marshalRealtimeMessage(event RealtimeEvent) (Message, []byte, bool) {
	data, err := json.Marshal(event.Payload)
	if err != nil {
		log.Printf("[WebSocket] Error marshaling event payload: %v", err)
		return Message{}, nil, false
	}

	message := Message{
		Type:      event.Type,
		Data:      data,
		Timestamp: time.Now().Unix(),
	}

	messageBytes, err := json.Marshal(message)
	if err != nil {
		log.Printf("[WebSocket] Error marshaling message: %v", err)
		return Message{}, nil, false
	}
	return message, messageBytes, true
}

// dispatchRealtimeBroadcast routes a realtime event to the room(s) that own
// it. Every event is scoped: content to thread/board/feed rooms, chat to the
// conversation room, wall/presence/now-playing to the target user's room, and
// notifications to the recipient's room. Unknown event types are DROPPED: the
// previous global fan-out fallback would leak any private payload from a typo'd
// or newly added publisher to every connected client (M2-class regression).
func (h *Hub) dispatchRealtimeBroadcast(eventType string, payload interface{}, message Message, messageBytes []byte) {
	switch eventType {
	case MessageTypeNewPost, MessageTypeNewReply:
		// Extract thread_id from payload for room-based broadcasting
		if roomID := extractRoomID(payload, "thread_id"); roomID != "" {
			h.BroadcastToRoom(fmt.Sprintf("thread_%s", roomID), messageBytes)
		}
		// Also broadcast to global feed room
		h.BroadcastToRoom("feed", messageBytes)

	case MessageTypeNewThread:
		h.broadcastNewThread(payload, messageBytes)

	case MessageTypeLike, MessageTypeUnlike:
		// Broadcast to relevant thread room
		if roomID := extractRoomID(payload, "thread_id"); roomID != "" {
			h.BroadcastToRoom(fmt.Sprintf("thread_%s", roomID), messageBytes)
		}

	case MessageTypeNewWallPost, MessageTypeUpdateWallPost, MessageTypeDeleteWallPost:
		h.broadcastWallPostEvent(payload, messageBytes)

	case MessageTypeNewChannelMessage, MessageTypeChannelMessageEdited, MessageTypeChannelMessageDeleted:
		if channelID := extractRoomID(payload, "channel_id"); channelID != "" {
			h.BroadcastToRoom(fmt.Sprintf("channel_%s", channelID), messageBytes)
		}

	case MessageTypeNewStory, MessageTypeStoryUpdated, MessageTypeStoryDeleted:
		// Lifecycle events go to the owner's room (a user's peers, or a
		// GomoSub's viewers). The payload carries no content: clients refetch
		// through the audited REST read, so a story that was made private
		// between the publish and the fetch is still enforced.
		if ownerID := extractRoomID(payload, "owner_id"); ownerID != "" {
			h.BroadcastToRoom(StoriesRoom(extractRoomID(payload, "owner_type"), ownerID), messageBytes)
		}

	case MessageTypeStoryViewed, MessageTypeStoryReaction:
		// Author-only counters. They must never reach the owner's public room:
		// on a public profile a stranger may subscribe to stories_user_<id>,
		// but who viewed a story is between the author and the viewer.
		if authorID := extractRoomID(payload, "author_id"); authorID != "" {
			h.BroadcastToRoom(StoriesOwnerRoom(authorID), messageBytes)
		}

	case MessageTypeNewChatMessage:
		recipients := extractRecipientIDs(payload)
		messageBytes = decryptChatMessage(payload, message, messageBytes, eventType)
		messageBytes = stripChatInternalFields(payload, message, messageBytes)
		h.broadcastChatEventWithRecipients(payload, recipients, messageBytes, true)

	case MessageTypeMessageEdited:
		recipients := extractRecipientIDs(payload)
		messageBytes = decryptChatMessage(payload, message, messageBytes, eventType)
		messageBytes = stripChatInternalFields(payload, message, messageBytes)
		h.broadcastChatEventWithRecipients(payload, recipients, messageBytes, false)

	case MessageTypeBotMessageDraft:
		// Ephemeral streaming draft from a bot: decrypt and fan out to the
		// conversation room (never persisted, never indexed).
		recipients := extractRecipientIDs(payload)
		messageBytes = decryptChatMessage(payload, message, messageBytes, eventType)
		messageBytes = stripChatInternalFields(payload, message, messageBytes)
		h.broadcastChatEventWithRecipients(payload, recipients, messageBytes, false)

	case MessageTypeBotDraftCleared:
		recipients := extractRecipientIDs(payload)
		messageBytes = stripChatInternalFields(payload, message, messageBytes)
		h.broadcastChatEventWithRecipients(payload, recipients, messageBytes, false)

	case MessageTypeMessageDeleted, MessageTypeMessageReaction, MessageTypeVoiceListened, MessageTypeReadReceipt, MessageTypeDeliveryReceipt, MessageTypeChatTyping, "member_left",
		// Messenger housekeeping events (conversation metadata, notes meta,
		// reactions). They carry no encrypted content and route to the
		// conversation room — a reaction delta has to reach the peer in
		// realtime, not on the next page load.
		"group_updated", "message_notes_meta", "conversation_updated":
		// These events don't carry encrypted content
		recipients := extractRecipientIDs(payload)
		messageBytes = stripChatInternalFields(payload, message, messageBytes)
		h.broadcastChatEventWithRecipients(payload, recipients, messageBytes, false)

	case MessageTypeNewNotification:
		if userID := extractRoomID(payload, "user_id"); userID != "" {
			h.BroadcastToRoom(fmt.Sprintf("notifications_%s", userID), messageBytes)
		}

	case MessageTypeMessengerRefresh:
		// Personal, content-free "refetch your conversations" hint.
		if userID := extractRoomID(payload, "user_id"); userID != "" {
			h.BroadcastToRoom(fmt.Sprintf("notifications_%s", userID), messageBytes)
		}

	case MessageTypeProgressUpdated:
		// Personal, content-free "refetch pass/daily progress" hint.
		if userID := extractRoomID(payload, "user_id"); userID != "" {
			h.BroadcastToRoom(fmt.Sprintf("notifications_%s", userID), messageBytes)
		}

	case MessageTypeBotCallbackAnswer:
		// answerCallbackQuery toast/alert goes to the user who tapped the button.
		if userID := extractRoomID(payload, "user_id"); userID != "" {
			h.BroadcastToRoom(fmt.Sprintf("messenger_user_%s", userID), messageBytes)
		}

	case MessageTypeNewReport, MessageTypeNewAppeal, MessageTypeNewTicket, MessageTypeTicketUpdated:
		// Scoped to the moderation room — only staff clients subscribe.
		h.BroadcastToRoom("moderation", messageBytes)

	case MessageTypeProfileUpdated:
		// Every authenticated client may be showing this nickname somewhere, so
		// it goes to the public feed room everyone joins. The payload is a bare
		// user id, so there is nothing private to leak.
		h.BroadcastToRoom("feed", messageBytes)

	case MessageTypeGomoSubMemberChanged:
		// Roster signal for the board room: settings member tabs and server
		// rails refetch on it (see the payload contract on
		// PublishGomoSubMemberChanged — ids and action only).
		if boardID := extractRoomID(payload, "board_id"); boardID != "" {
			h.BroadcastToRoom(fmt.Sprintf("board_%s", boardID), messageBytes)
		}

	case MessageTypeUserOnline, MessageTypeUserOffline:
		h.broadcastPresenceEvent(payload, messageBytes)

	case "now_playing":
		h.broadcastNowPlayingEvent(payload, messageBytes)

	default:
		// Scoped-only: never fall back to a global fan-out. An unrecognized type
		// is either a typo or a publisher that forgot to map its room; dropping
		// it is safe (clients refetch) and cannot leak a private payload.
		log.Printf("[WebSocket] dropping unknown realtime event type %q (no room mapping)", eventType)
	}
}

// broadcastNewThread publishes a new thread to the global feed (unless it was
// created on a private board — the feed room is subscribable by any
// authenticated client, so a private-board thread must not leak its
// title/creator to everyone online even though it is invisible via REST) and
// to the board room (it only triggers a refetch on that board's page).
func (h *Hub) broadcastNewThread(payload interface{}, messageBytes []byte) {
	if visibility := extractRoomID(payload, "visibility"); visibility != "private" {
		h.BroadcastToRoom("feed", messageBytes)
	}
	// Also broadcast to board-specific room so board pages update in realtime
	if boardID := extractRoomID(payload, "board_id"); boardID != "" {
		h.BroadcastToRoom(fmt.Sprintf("board_%s", boardID), messageBytes)
	}
}

// broadcastWallPostEvent routes wall post events to the author's profile wall
// room so the profile page updates in realtime.
func (h *Hub) broadcastWallPostEvent(payload interface{}, messageBytes []byte) {
	// Extract user_id from payload for profile wall broadcasting
	if userID := extractRoomID(payload, "user_id"); userID != "" {
		h.BroadcastToRoom(fmt.Sprintf("profile_wall_%s", userID), messageBytes)
	}
}

// decryptChatMessage replaces an encrypted chat payload with its decrypted
// form for broadcast (see decryptChatPayloadForBroadcast).
func decryptChatMessage(payload interface{}, message Message, messageBytes []byte, eventType string) []byte {
	if payloadMap, ok := payload.(map[string]interface{}); ok {
		return decryptChatPayloadForBroadcast(payloadMap, message, messageBytes, eventType)
	}
	return messageBytes
}

func (h *Hub) broadcastChatEventWithRecipients(payload interface{}, recipientIDs []string, messageBytes []byte, subscribeBots bool) {
	var rooms []string
	conversationID := extractRoomID(payload, "conversation_id")
	if conversationID != "" {
		rooms = append(rooms, fmt.Sprintf("chat_%s", conversationID))
	}
	for _, uid := range recipientIDs {
		if uid != "" {
			rooms = append(rooms, fmt.Sprintf("messenger_user_%s", uid))
		}
	}
	if len(rooms) > 0 {
		h.BroadcastToRoomsDedup(rooms, messageBytes)
	}
	if subscribeBots && conversationID != "" {
		chatRoom := fmt.Sprintf("chat_%s", conversationID)
		h.presencePool.Go(func() { h.autoSubscribeBotsToChat(conversationID, chatRoom) })
	}
}

// extractRecipientIDs reads an optional recipient_ids slice from an event payload.
func extractRecipientIDs(payload interface{}) []string {
	payloadMap, ok := payload.(map[string]interface{})
	if !ok {
		return nil
	}
	raw, exists := payloadMap["recipient_ids"]
	if !exists {
		return nil
	}
	switch v := raw.(type) {
	case []string:
		return v
	case []interface{}:
		out := make([]string, 0, len(v))
		for _, item := range v {
			if s, ok := item.(string); ok && s != "" {
				out = append(out, s)
			}
		}
		return out
	default:
		return nil
	}
}

// broadcastPresenceEvent routes online/offline transitions to the target
// user's presence room — there is NO global presence feed. The previous
// behavior broadcast every user's transition to all connected clients (M2);
// now a client only receives events for users it actually follows/views.
//
// Delivery is also filtered per subscriber against online_visibility /
// last_seen_visibility: room access only checks online visibility at subscribe
// time, while an offline delta carries last_seen which may be friends-only or
// hidden even when online state is public.
func (h *Hub) broadcastPresenceEvent(payload interface{}, messageBytes []byte) {
	targetID := extractRoomID(payload, "user_id")
	if targetID == "" {
		return
	}
	room := fmt.Sprintf("presence_%s", targetID)
	h.mu.RLock()
	roomClients := make([]*Client, 0, len(h.rooms[room]))
	for client := range h.rooms[room] {
		roomClients = append(roomClients, client)
	}
	h.mu.RUnlock()
	if len(roomClients) == 0 {
		return
	}

	payloadMap, _ := payload.(map[string]interface{})
	_, hasLastSeen := payloadMap["last_seen"]
	var filteredBytes []byte
	if hasLastSeen {
		filteredBytes = stripPresenceLastSeen(messageBytes)
	}

	var cfg privacy.Config
	if h.db != nil {
		var cfgErr error
		cfg, cfgErr = privacy.GetUserVisibilityConfig(h.db, targetID)
		if cfgErr != nil {
			// Fail closed on a privacy lookup failure.
			return
		}
	}
	for _, client := range roomClients {
		onlineAllowed := true
		lastSeenAllowed := true
		if h.db != nil {
			if client.UserID != targetID {
				if blocked, err := privacy.BlockedBy(h.db, targetID, client.UserID); err != nil || blocked {
					continue
				}
				isFriend := false
				if cfg.OnlineVisibility == privacy.AudienceFriends || cfg.LastSeenVisibility == privacy.AudienceFriends {
					isFriend = h.areFriends(client.UserID, targetID)
				}
				isOwner := false // client != targetID here
				guest := client.UserID == ""
				onlineAllowed = !cfg.Anonymous &&
					privacy.Allows(cfg.OnlineVisibility, isOwner, isFriend, guest)
				lastSeenAllowed = onlineAllowed && !cfg.Anonymous &&
					privacy.Allows(cfg.LastSeenVisibility, isOwner, isFriend, guest)
			}
		}
		if !onlineAllowed {
			continue
		}
		out := messageBytes
		if hasLastSeen && !lastSeenAllowed && filteredBytes != nil {
			out = filteredBytes
		}
		h.mu.Lock()
		if _, ok := h.rooms[room][client]; ok {
			if !client.trySend(out) {
				client.failedSends++
				log.Printf("[WebSocket] Client %s send buffer full, disconnecting", client.Username)
				h.removeClientLocked(client)
			} else {
				client.failedSends = 0
			}
		}
		h.mu.Unlock()
	}
}

// stripPresenceLastSeen removes the sensitive last_seen field from a
// user_offline envelope while keeping every other field intact.
func stripPresenceLastSeen(messageBytes []byte) []byte {
	var envelope map[string]json.RawMessage
	if err := json.Unmarshal(messageBytes, &envelope); err != nil {
		return messageBytes
	}
	var data map[string]interface{}
	if err := json.Unmarshal(envelope["data"], &data); err != nil {
		return messageBytes
	}
	delete(data, "last_seen")
	rawData, err := json.Marshal(data)
	if err != nil {
		return messageBytes
	}
	envelope["data"] = rawData
	out, err := json.Marshal(envelope)
	if err != nil {
		return messageBytes
	}
	return out
}

// broadcastNowPlayingEvent routes now-playing updates to the user's profile
// room so visitors see live updates.
func (h *Hub) broadcastNowPlayingEvent(payload interface{}, messageBytes []byte) {
	if userID := extractRoomID(payload, "user_id"); userID != "" {
		room := fmt.Sprintf("profile_now_playing_%s", userID)
		h.BroadcastToRoom(room, messageBytes)
	}
} // decryptChatPayloadForBroadcast tries to decrypt a chat payload's
// encrypted_content using the per-conversation key, falling back to the master
// key for legacy messages. It returns updated message bytes with the decrypted
// content and the encrypted_content key removed. If decryption fails, the
// content is replaced with crypto.DecryptionFailedPlaceholder — the raw
// ciphertext must never be forwarded to clients.
func decryptChatPayloadForBroadcast(payload map[string]interface{}, message Message, messageBytes []byte, eventType string) []byte {
	enc, ok := payload["encrypted_content"].(string)
	if !ok || enc == "" {
		return messageBytes
	}

	conversationID := extractRoomID(payload, "conversation_id")
	if conversationID == "" {
		log.Printf("[WebSocket] WARNING: encrypted %s missing conversation_id, falling back to master key decryption", eventType)
	}

	decrypted := ""
	var err error
	if conversationID != "" {
		decrypted, err = crypto.DecryptMessageContent(conversationID, "", enc)
	}
	if err != nil {
		decrypted, err = crypto.DecryptMaster(enc)
	}
	if err != nil {
		// Server-authored chat entries delivered to the opaque notes chat are
		// stored as plaintext gift markers (the client leaves them untouched).
		if t, _ := payload["type"].(string); t == "gift" && strings.HasPrefix(enc, "__GIFT__:") {
			decrypted = enc
		} else {
			// Do not leak ciphertext: forward a neutral placeholder instead.
			decrypted = crypto.DecryptionFailedPlaceholder
		}
	}

	payload["content"] = decrypted
	delete(payload, "encrypted_content")
	delete(payload, "recipient_ids")
	if newData, err := json.Marshal(payload); err == nil {
		message.Data = newData
		if newMessageBytes, err := json.Marshal(message); err == nil {
			return newMessageBytes
		}
	}
	return messageBytes
}

// stripChatInternalFields removes routing-only keys (like recipient_ids) before
// marshaling a non-encrypted chat payload for WebSocket delivery.
func stripChatInternalFields(payload interface{}, message Message, messageBytes []byte) []byte {
	payloadMap, ok := payload.(map[string]interface{})
	if !ok {
		return messageBytes
	}
	if _, has := payloadMap["recipient_ids"]; !has {
		return messageBytes
	}
	cleaned := make(map[string]interface{}, len(payloadMap))
	for k, v := range payloadMap {
		if k != "recipient_ids" {
			cleaned[k] = v
		}
	}
	if newData, err := json.Marshal(cleaned); err == nil {
		message.Data = newData
		if newMessageBytes, err := json.Marshal(message); err == nil {
			return newMessageBytes
		}
	}
	return messageBytes
}

// extractRoomID extracts a room ID from event payload
func extractRoomID(payload interface{}, key string) string {
	if payloadMap, ok := payload.(map[string]interface{}); ok {
		if roomID, ok := payloadMap[key].(string); ok {
			return roomID
		}
	}
	return ""
}

// autoSubscribeBotsToChat finds bot users who are members of a conversation
// and subscribes their connected clients to the chat room.
//
// The lookup runs through a SECURITY DEFINER function because it is a
// system-level operation: the Redis event handler has no per-request user
// context, and chat_members is FORCE RLS, so a plain query would be filtered
// out (current_setting returns NULL outside a bound transaction).
func (h *Hub) autoSubscribeBotsToChat(conversationID, chatRoom string) {
	if h.db == nil {
		return
	}

	// Bounded: this runs on the chat fan-out path; a stalled DB must not pin the
	// connection (and the goroutine) indefinitely.
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	rows, err := h.db.QueryContext(ctx,
		"SELECT user_id FROM get_active_bot_members($1)", conversationID)
	if err != nil {
		log.Printf("[WebSocket] failed to query active bot members: %v", err)
		return
	}
	defer rows.Close()

	// Collect bot user IDs first, then subscribe outside the query loop
	var botUserIDs []string
	for rows.Next() {
		var userID string
		if err := rows.Scan(&userID); err != nil {
			continue
		}
		botUserIDs = append(botUserIDs, userID)
	}

	for _, userID := range botUserIDs {
		h.mu.RLock()
		client, ok := h.presence[userID]
		needsSubscribe := ok && !client.Rooms[chatRoom]
		h.mu.RUnlock()

		if needsSubscribe {
			h.SubscribeToRoom(client, chatRoom)
		}
	}
}

// isServiceAccount reports whether the user is the notification account.
// Only consulted for chat-room gates (rare: once per subscription).
func (h *Hub) isServiceAccount(userID string) bool {
	if h.db == nil || userID == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	ok, err := authz.IsServiceAccount(ctx, h.db, userID)
	return err == nil && ok
}

// isMemberOfConversation checks if a user is a member of a chat conversation.
// The query runs inside a transaction scoped to userID so the chat_members RLS
// policy (which reads app.current_user_id) admits the row without leaking the
// setting to pooled connections. Returns false if DB is unavailable (fail-closed).
func (h *Hub) isMemberOfConversation(userID, conversationID string) bool {
	if h.db == nil {
		return false
	}
	var ok bool
	err := h.withUserTx(userID, func(tx *sql.Tx) error {
		return tx.QueryRow(
			"SELECT EXISTS(SELECT 1 FROM chat_members WHERE conversation_id = $1 AND user_id = $2)",
			conversationID, userID,
		).Scan(&ok)
	})
	if err != nil {
		log.Printf("[WebSocket] membership check error: %v", err)
		return false
	}
	return ok
}

// canAccessRoom is the single authorization gate for client-requested rooms.
// Public realtime rooms remain intentionally narrow; user-specific and chat
// rooms are always bound to the authenticated identity.
func (h *Hub) canAccessRoom(userID, room string) bool {
	room = strings.TrimSpace(room)
	if room == "" || userID == "" {
		return false
	}
	// The notification account never holds a chat subscription — even with a
	// hypothetically valid session, no chat room may be joined by it.
	if (strings.HasPrefix(room, "chat_") || strings.HasPrefix(room, "messenger_user_")) && h.isServiceAccount(userID) {
		return false
	}
	switch {
	case strings.HasPrefix(room, "notifications_"):
		return strings.TrimPrefix(room, "notifications_") == userID
	case strings.HasPrefix(room, "messenger_user_"):
		return strings.TrimPrefix(room, "messenger_user_") == userID
	case strings.HasPrefix(room, "chat_"):
		conversationID := strings.TrimPrefix(room, "chat_")
		return conversationID != "" && h.isMemberOfConversation(userID, conversationID)
	case strings.HasPrefix(room, "channel_"):
		channelID := strings.TrimPrefix(room, "channel_")
		return channelID != "" && h.canAccessChannelRoom(userID, channelID)
	case room == "feed":
		return true
	case room == "moderation":
		// Only platform staff receive moderation events — reports carry
		// reporter identities and content excerpts; ticket events carry ids.
		return h.hasModerationRoomAccess(userID)
	case strings.HasPrefix(room, "profile_wall_"):
		targetID := strings.TrimPrefix(room, "profile_wall_")
		return targetID != "" && h.canViewWallRoom(userID, targetID)
	case strings.HasPrefix(room, "profile_now_playing_"):
		targetID := strings.TrimPrefix(room, "profile_now_playing_")
		return targetID != "" && h.canViewNowPlayingRoom(userID, targetID)
	case strings.HasPrefix(room, "presence_"):
		targetID := strings.TrimPrefix(room, "presence_")
		return targetID != "" && h.canViewPresenceRoom(userID, targetID)
	case strings.HasPrefix(room, "stories_owner_"):
		// Private counters room: only the author's own clients.
		return strings.TrimPrefix(room, "stories_owner_") == userID
	case strings.HasPrefix(room, "stories_user_"):
		targetID := strings.TrimPrefix(room, "stories_user_")
		return targetID != "" && h.canViewUserStories(userID, targetID)
	case strings.HasPrefix(room, "stories_board_"):
		boardID := strings.TrimPrefix(room, "stories_board_")
		return boardID != "" && h.canViewBoardStories(userID, boardID)
	default:
		// Thread/board rooms are public realtime content, but arbitrary room
		// names must not become an implicit broadcast subscription primitive.
		return isPublicRoom(room)
	}
}

// canAccessChannelRoom reports whether userID may receive realtime events of
// a gomosub text channel: the same read predicate as the REST history path, so
// a private channel's chat stream is never leaked via websocket subscriptions.
func (h *Hub) canAccessChannelRoom(userID, channelID string) bool {
	if h.db == nil {
		return false
	}
	ok, err := channelaccess.CanReadChannel(h.db, userID, channelID)
	if err != nil {
		log.Printf("[WebSocket] channel room access check error: %v", err)
		return false
	}
	return ok
}

// canViewUserStories is the room gate for stories_user_<id>: the same profile
// visibility rule the REST read applies, so a stranger can never subscribe to a
// private profile's story stream. Per-story audiences (friends / close_friends /
// only_me) still filter every payload at read time.
func (h *Hub) canViewUserStories(userID, targetID string) bool {
	if h.db == nil {
		return false
	}
	ok, err := storyaccess.CanViewUserStories(h.db, userID, targetID)
	if err != nil {
		log.Printf("[WebSocket] stories user room access check error: %v", err)
		return false
	}
	return ok
}

// canViewBoardStories is the room gate for stories_board_<id>: public board ⇒
// any authenticated user, private board ⇒ owner or member.
func (h *Hub) canViewBoardStories(userID, boardID string) bool {
	if h.db == nil {
		return false
	}
	ok, err := storyaccess.CanViewBoardStories(h.db, userID, boardID)
	if err != nil {
		log.Printf("[WebSocket] stories board room access check error: %v", err)
		return false
	}
	return ok
}

// canViewWallRoom reports whether userID may receive realtime events for a
// profile wall. Walls of public profiles are open to any authenticated user
// unless the owner hid the wall (private_hide_wall); private walls require
// ownership or a mutual friendship. The rule lives in privacy.CanViewWall — the
// same predicate the REST read/write paths and the media route use — so a
// stranger cannot subscribe to hidden or private wall events (new/update/delete
// posts carry full content + image URLs).
func (h *Hub) canViewWallRoom(userID, targetID string) bool {
	if h.db == nil {
		return false
	}
	canView, err := privacy.CanViewWall(h.db, userID, targetID)
	if err != nil {
		return false
	}
	return canView
}

// canViewPresenceRoom reports whether userID may subscribe to the realtime
// presence of targetID: the owner always; any authenticated user for a public
// profile; mutual friends only for a private profile. The rule is identical to
// now-playing visibility, so presence events never leak private profiles to
// strangers (M2/M3).
func (h *Hub) canViewPresenceRoom(userID, targetID string) bool {
	if userID == targetID {
		return true
	}
	if h.db == nil {
		return false
	}
	// A block held by the target hides their live presence unconditionally —
	// even from a mutual friend, and even on a public profile.
	if blocked, err := privacy.BlockedBy(h.db, targetID, userID); err == nil && blocked {
		return false
	}
	cfg, err := privacy.GetUserVisibilityConfig(h.db, targetID)
	if err != nil {
		return false
	}
	switch cfg.OnlineVisibility {
	case privacy.AudienceEveryone, "":
		if cfg.Anonymous {
			return false
		}
		return true
	case privacy.AudienceFriends:
		return userID != "" && h.areFriends(userID, targetID)
	default:
		return false
	}
}

// canViewNowPlayingRoom reports whether userID may receive realtime Spotify
// now-playing events for targetID. The owner is always allowed; other users
// may subscribe while the target profile is public, and friends of a private
// profile stay allowed (mirroring wall visibility). A stranger must not be
// able to track the music listening of a private-profile user in real time.
func (h *Hub) canViewNowPlayingRoom(userID, targetID string) bool {
	if h.db == nil {
		return false
	}
	if userID == targetID {
		return true
	}
	// A block held by the target erases now-playing (and presence, which shares
	// this predicate) for the blocked viewer on every surface.
	if blocked, err := privacy.BlockedBy(h.db, targetID, userID); err == nil && blocked {
		return false
	}
	var private bool
	err := h.db.QueryRow(
		"SELECT COALESCE(private_profile, false) FROM privacy_settings WHERE user_id = $1", targetID,
	).Scan(&private)
	if err != nil {
		if err == sql.ErrNoRows {
			// No privacy settings row means the profile is public.
			return true
		}
		return false
	}
	if !private {
		return true
	}
	return h.areFriends(userID, targetID)
}

// areFriends reports whether a bidirectional friendship exists between userID
// and targetID. Returns false on DB error or nil DB (fail-closed). Shared by
// the wall and now-playing room visibility rules so friendship semantics stay
// consistent in both.
func (h *Hub) areFriends(userID, targetID string) bool {
	if h.db == nil {
		return false
	}
	var friend bool
	err := h.db.QueryRow(`SELECT EXISTS(
		SELECT 1 FROM friendships
		WHERE (user1_id = $1 AND user2_id = $2) OR (user1_id = $2 AND user2_id = $1)
	)`, userID, targetID).Scan(&friend)
	if err != nil {
		return false
	}
	return friend
}

// hasModerationRoomAccess reports whether userID is platform staff allowed to
// receive moderation-room events (helper/moderator/curator/developer/admin).
// Gates the moderation realtime room; nil DB fails closed.
func (h *Hub) hasModerationRoomAccess(userID string) bool {
	if h.db == nil || userID == "" {
		return false
	}
	// Bounded: this runs on the websocket event path, a stalled DB must not
	// pin the connection indefinitely.
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	roles, err := authz.LoadRoles(ctx, h.db, userID)
	if err != nil {
		log.Printf("[WebSocket] moderation role check error: %v", err)
		return false
	}
	return roles.IsStaff()
}

// StoriesRoom is the public lifecycle room of a story owner: the personal room
// of a user (gated by profile visibility) or the room of a GomoSub board.
func StoriesRoom(ownerType, ownerID string) string {
	if ownerType == "gosub" {
		return "stories_board_" + ownerID
	}
	return "stories_user_" + ownerID
}

// StoriesOwnerRoom is the author-only counters room (views, reactions). It is
// subscribed only by the author's own clients; see canAccessRoom.
func StoriesOwnerRoom(userID string) string {
	return "stories_owner_" + userID
}

func isPublicRoom(room string) bool {
	if room == "" {
		return false
	}
	for _, prefix := range []string{"board_", "thread_"} {
		if strings.HasPrefix(room, prefix) && len(strings.TrimPrefix(room, prefix)) > 0 {
			return true
		}
	}
	return false
}

// SubscribeToRoom adds a client to a room
func (h *Hub) SubscribeToRoom(client *Client, room string) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if h.stopped || h.ctx.Err() != nil {
		return
	}
	if h.rooms[room] == nil {
		h.rooms[room] = make(map[*Client]bool)
	}
	h.rooms[room][client] = true
	client.Rooms[room] = true

	logsafe.Printf("[WebSocket] Client %s subscribed to room %s", client.Username, room)
}

// UnsubscribeFromRoom removes a client from a room
func (h *Hub) UnsubscribeFromRoom(client *Client, room string) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if roomClients, ok := h.rooms[room]; ok {
		delete(roomClients, client)
		delete(client.Rooms, room)

		// Clean up empty rooms
		if len(roomClients) == 0 {
			delete(h.rooms, room)
		}
	}

	logsafe.Printf("[WebSocket] Client %s unsubscribed from room %s", client.Username, room)
}

// ForceUnsubscribeFromWallRooms revokes every live subscription of viewerID to
// the private wall rooms of targetID (profile_wall_<targetID>). A wall-room
// subscription is authorized once at subscribe time based on the friendship
// that existed then; when that friendship is destroyed (RemoveFriend) the
// subscription must be torn down, otherwise the ex-friend keeps receiving
// new/update/delete wall events with full content and image URLs.
func (h *Hub) ForceUnsubscribeFromWallRooms(viewerID, targetID string) {
	if viewerID == "" || targetID == "" {
		return
	}
	room := fmt.Sprintf("profile_wall_%s", targetID)
	h.mu.Lock()
	defer h.mu.Unlock()

	roomClients, ok := h.rooms[room]
	if !ok {
		return
	}
	for client := range roomClients {
		if client.UserID != viewerID {
			continue
		}
		delete(roomClients, client)
		delete(client.Rooms, room)
		logsafe.Printf("[WebSocket] Client %s force-unsubscribed from %s (friendship revoked)", client.Username, room)
	}
	if len(roomClients) == 0 {
		delete(h.rooms, room)
	}
}

// ForceUnsubscribeFromNowPlayingRooms revokes every live subscription of
// viewerID to the now-playing room of targetID (profile_now_playing_<targetID>).
// A now-playing subscription is authorized once at subscribe time based on the
// friendship that existed then; when that friendship is destroyed (RemoveFriend)
// the subscription must be torn down, otherwise the ex-friend keeps receiving
// realtime Spotify now-playing events of a private-profile user until they
// reconnect.
func (h *Hub) ForceUnsubscribeFromNowPlayingRooms(viewerID, targetID string) {
	if viewerID == "" || targetID == "" {
		return
	}
	room := fmt.Sprintf("profile_now_playing_%s", targetID)
	h.mu.Lock()
	defer h.mu.Unlock()

	roomClients, ok := h.rooms[room]
	if !ok {
		return
	}
	for client := range roomClients {
		if client.UserID != viewerID {
			continue
		}
		delete(roomClients, client)
		delete(client.Rooms, room)
		logsafe.Printf("[WebSocket] Client %s force-unsubscribed from %s (friendship revoked)", client.Username, room)
	}
	if len(roomClients) == 0 {
		delete(h.rooms, room)
	}
}

// RevokeProfileRoomSubscriptionsFromNonFriends revokes live subscriptions to
// targetID's profile_wall_ and/or profile_now_playing_ rooms from every viewer
// who is not the owner and not a mutual friend. Called when privacy settings
// make those rooms friends-only (private_profile / private_hide_wall), so
// viewers who subscribed while the profile was public stop receiving wall /
// now-playing events without reconnecting — a subscription authorized once at
// subscribe time must not outlive the privacy change. The caller (privacy
// settings write handler) invokes this only after the privacy change has
// committed, so any viewer who (re)subscribes concurrently is already denied
// by canAccessRoom at subscribe time. Rooms that carry no such viewers are
// left untouched; the method is a no-op when the hub has no DB or no matching
// rooms.
func (h *Hub) RevokeProfileRoomSubscriptionsFromNonFriends(targetID string, revokeWall, revokeNowPlaying bool) {
	if targetID == "" || (!revokeWall && !revokeNowPlaying) {
		return
	}
	rooms := make([]string, 0, 3)
	if revokeWall {
		rooms = append(rooms, fmt.Sprintf("profile_wall_%s", targetID))
	}
	if revokeNowPlaying {
		rooms = append(rooms, fmt.Sprintf("profile_now_playing_%s", targetID))
		// Presence visibility mirrors now-playing (public or mutual friends),
		// so a profile becoming private must also cut non-friends off the
		// target's live presence stream without reconnecting.
		rooms = append(rooms, fmt.Sprintf("presence_%s", targetID))
	}

	// Phase 1: snapshot candidate viewers (excluding the owner) under a short
	// read lock.
	h.mu.RLock()
	type roomClient struct {
		room   string
		client *Client
	}
	var candidates []roomClient
	for _, room := range rooms {
		for client := range h.rooms[room] {
			if client.UserID != "" && client.UserID != targetID {
				candidates = append(candidates, roomClient{room: room, client: client})
			}
		}
	}
	h.mu.RUnlock()

	if len(candidates) == 0 {
		return
	}

	// Phase 2: decide friendship outside the hub lock (DB round trips).
	keep := make(map[*Client]bool, len(candidates))
	for _, rc := range candidates {
		if h.areFriends(rc.client.UserID, targetID) {
			keep[rc.client] = true
		}
	}

	// Phase 3: remove the non-friends under the write lock. A viewer who was
	// already removed (disconnect/re-subscribe race) is skipped.
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, rc := range candidates {
		if keep[rc.client] {
			continue
		}
		roomClients, ok := h.rooms[rc.room]
		if !ok {
			continue
		}
		if _, present := roomClients[rc.client]; !present {
			continue
		}
		delete(roomClients, rc.client)
		delete(rc.client.Rooms, rc.room)
		log.Printf("[WebSocket] Client %s force-unsubscribed from %s (privacy settings restrict this content)", rc.client.Username, rc.room)
		if len(roomClients) == 0 {
			delete(h.rooms, rc.room)
		}
	}
}

// ForceUnsubscribeFromChatRooms revokes the live subscription of userID to the
// chat room chat_<conversationID>. A chat-room subscription is authorized once
// at subscribe time based on membership in chat_members; when that membership
// is destroyed (LeaveConversation / RemoveGroupMember) the subscription must be
// torn down, otherwise the ex-member keeps receiving new decrypted chat
// messages with full content until they reconnect.
func (h *Hub) ForceUnsubscribeFromChatRooms(userID, conversationID string) {
	if userID == "" || conversationID == "" {
		return
	}
	room := fmt.Sprintf("chat_%s", conversationID)
	h.mu.Lock()
	defer h.mu.Unlock()

	roomClients, ok := h.rooms[room]
	if !ok {
		return
	}
	for client := range roomClients {
		if client.UserID != userID {
			continue
		}
		delete(roomClients, client)
		delete(client.Rooms, room)
		logsafe.Printf("[WebSocket] Client %s force-unsubscribed from %s (membership revoked)", client.Username, room)
	}
	if len(roomClients) == 0 {
		delete(h.rooms, room)
	}
}

// BroadcastToRoom sends a message to all clients in a specific room
func (h *Hub) BroadcastToRoom(room string, message []byte) {
	h.BroadcastToRoomsDedup([]string{room}, message)
}

// BroadcastToRoomsDedup sends a message to all clients across the given rooms,
// delivering at most once per client connection even if the client is subscribed
// to multiple target rooms (e.g. messenger_user_<id> and chat_<convId>).
func (h *Hub) BroadcastToRoomsDedup(rooms []string, message []byte) {
	started := time.Now()
	defer func() { metrics.Messenger.RecordBroadcast(time.Since(started)) }()
	h.mu.Lock()
	defer h.mu.Unlock()

	var seen map[*Client]bool
	if len(rooms) > 1 {
		seen = make(map[*Client]bool)
	}
	for _, room := range rooms {
		roomClients, ok := h.rooms[room]
		if !ok {
			continue
		}
		for client := range roomClients {
			if seen != nil {
				if seen[client] {
					continue
				}
				seen[client] = true
			}
			if client.trySend(message) {
				client.failedSends = 0
				continue
			}
			client.failedSends++
			log.Printf("[WebSocket] Client %s send buffer full, disconnecting", client.Username)
			h.removeClientLocked(client)
		}
	}
}

// PublishToRedis publishes an event to Redis for cross-server communication
func (h *Hub) PublishToRedis(channel string, event RealtimeEvent) error {
	if h.redis == nil {
		return nil // Redis not available, skip
	}

	data, err := json.Marshal(event)
	if err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	return h.redis.Publish(ctx, channel, data).Err()
}

// PublishProfileUpdated tells every connected client that a user's profile
// changed (display name, avatar, nickname style, badge...), so each client can
// drop its cached copy. Without it the "profile-cache:invalidate" event is
// local to the editor's own browser, and every other viewer keeps showing the
// old nickname until its cache entry happens to expire.
func (h *Hub) PublishProfileUpdated(userID string) error {
	event := RealtimeEvent{
		Type:    MessageTypeProfileUpdated,
		Payload: map[string]string{"user_id": userID},
	}
	return h.PublishToRedis(RedisChannelProfiles, event)
}

// PublishGomoSubMemberChanged tells board-room subscribers that the roster
// changed. Payload contract: {board_id, user_id, action} where action is one
// of joined|left|kicked|banned|unbanned|timed_out|untimeout|roles_changed.
// No membership data travels on the socket — clients refetch via REST. Like
// new_thread, this reaches board-room subscribers (board rooms are public by
// design); the payload is deliberately ids-only.
func (h *Hub) PublishGomoSubMemberChanged(boardID, userID, action string) error {
	event := RealtimeEvent{
		Type: MessageTypeGomoSubMemberChanged,
		Payload: map[string]string{
			"board_id": boardID,
			"user_id":  userID,
			"action":   action,
		},
	}
	return h.PublishToRedis(RedisChannelThreads, event)
}

// PublishNewPost publishes a new post event to Redis
func (h *Hub) PublishNewPost(post interface{}) error {
	event := RealtimeEvent{
		Type:    MessageTypeNewPost,
		Payload: post,
	}
	return h.PublishToRedis(RedisChannelPosts, event)
}

// PublishNewThread publishes a new thread event to Redis
func (h *Hub) PublishNewThread(thread interface{}) error {
	event := RealtimeEvent{
		Type:    MessageTypeNewThread,
		Payload: thread,
	}
	return h.PublishToRedis(RedisChannelThreads, event)
}

// PublishNewWallPost publishes a new wall post event to Redis
func (h *Hub) PublishNewWallPost(post interface{}) error {
	event := RealtimeEvent{
		Type:    MessageTypeNewWallPost,
		Payload: post,
	}
	return h.PublishToRedis(RedisChannelWall, event)
}

// PublishUpdateWallPost publishes an update wall post event to Redis
func (h *Hub) PublishUpdateWallPost(post interface{}) error {
	event := RealtimeEvent{
		Type:    MessageTypeUpdateWallPost,
		Payload: post,
	}
	return h.PublishToRedis(RedisChannelWall, event)
}

// PublishDeleteWallPost publishes a delete wall post event to Redis
func (h *Hub) PublishDeleteWallPost(post interface{}) error {
	event := RealtimeEvent{
		Type:    MessageTypeDeleteWallPost,
		Payload: post,
	}
	return h.PublishToRedis(RedisChannelWall, event)
}

// PublishNewNotification publishes a notification event to Redis
func (h *Hub) PublishNewNotification(notification interface{}) error {
	event := RealtimeEvent{
		Type:    MessageTypeNewNotification,
		Payload: notification,
	}
	return h.PublishToRedis(RedisChannelNotifications, event)
}

// PublishNewChatMessage publishes a new chat message event to Redis
func (h *Hub) PublishNewChatMessage(message interface{}) error {
	event := RealtimeEvent{
		Type:    MessageTypeNewChatMessage,
		Payload: message,
	}
	return h.PublishToRedis(RedisChannelChat, event)
}

// PublishNewReport publishes a fresh content-moderation report to Redis. It
// fans out to the "moderation" room so open moderation screens update in
// realtime (nil-Redis safe — no-op).
func (h *Hub) PublishNewReport(report interface{}) error {
	event := RealtimeEvent{
		Type:    MessageTypeNewReport,
		Payload: report,
	}
	return h.PublishToRedis(RedisChannelModeration, event)
}

// PublishNewAppeal publishes a fresh sanction appeal to Redis. Same moderation
// room as reports, so open appeals queues update in realtime (nil-safe).
func (h *Hub) PublishNewAppeal(appeal interface{}) error {
	event := RealtimeEvent{
		Type:    MessageTypeNewAppeal,
		Payload: appeal,
	}
	return h.PublishToRedis(RedisChannelModeration, event)
}

// PublishNewTicket announces a freshly created support ticket to staff.
func (h *Hub) PublishNewTicket(ticket interface{}) error {
	event := RealtimeEvent{
		Type:    MessageTypeNewTicket,
		Payload: ticket,
	}
	return h.PublishToRedis(RedisChannelModeration, event)
}

// PublishTicketUpdated announces a ticket reply/close/reopen to staff.
func (h *Hub) PublishTicketUpdated(ticket interface{}) error {
	event := RealtimeEvent{
		Type:    MessageTypeTicketUpdated,
		Payload: ticket,
	}
	return h.PublishToRedis(RedisChannelModeration, event)
}

// PublishNowPlaying publishes a Spotify now-playing event to Redis
func (h *Hub) PublishNowPlaying(payload interface{}) error {
	event := RealtimeEvent{
		Type:    MessageTypeNowPlaying,
		Payload: payload,
	}
	return h.PublishToRedis(RedisChannelSpotify, event)
}

// GetOnlineUsers returns a list of online user IDs
func (h *Hub) GetOnlineUsers() []string {
	h.mu.RLock()
	defer h.mu.RUnlock()

	users := make([]string, 0, len(h.presence))
	for userID := range h.presence {
		users = append(users, userID)
	}
	return users
}

// OnlineCount returns the number of authenticated clients currently connected
// to this instance. Cheap (an in-memory map length) so it can back a gauge on
// every /metrics scrape.
func (h *Hub) OnlineCount() int {
	if h == nil {
		return 0
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.presence)
}

// GetClientByUserID returns a client by user ID
func (h *Hub) GetClientByUserID(userID string) *Client {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.presence[userID]
}

// ─── Presence store (Redis-backed) ───────────────────────────────────────────

// TouchPresence refreshes the user's presence marker: their score in the
// presence:online ZSET (last activity time) and the last_seen cache. Called on
// WS connect, app-level pings and authenticated REST activity (throttled by
// the PresenceActivity middleware). A nil Redis client makes it a no-op.
func (h *Hub) TouchPresence(userID string) {
	if h.redis == nil || userID == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	now := time.Now().UTC()
	pipe := h.redis.Pipeline()
	pipe.ZAdd(ctx, redisPresenceKey, redis.Z{Score: float64(now.Unix()), Member: userID})
	pipe.Set(ctx, fmt.Sprintf(redisPresenceLastSeenKey, userID), now.Format(time.RFC3339), redisPresenceLastSeenTTL)
	if _, err := pipe.Exec(ctx); err != nil {
		logsafe.Printf("[Presence] touch failed for %s: %v", userID, err)
	}
}

// MarkBotOnline refreshes a bot's presence while its script is actively
// polling/calling the Bot API (or its webhook answers successfully). Bots have
// no WebSocket connection, so their online state is driven by this heartbeat;
// the normal presence sweeper expires them after PresenceTTL when they stop.
func (h *Hub) MarkBotOnline(userID, username string) {
	if h == nil || userID == "" {
		return
	}
	wasOnline, _ := h.GetPresenceStatus(userID)
	h.TouchPresence(userID)
	if h.db != nil {
		if _, err := h.db.Exec(
			`UPDATE users SET is_online = true, last_seen_at = NOW() WHERE id = $1`, userID,
		); err != nil {
			logsafe.Printf("[Presence] failed to mark bot online %s: %v", userID, err)
		}
	}
	if !wasOnline {
		if h.presencePool != nil {
			h.presencePool.Go(func() { h.broadcastUserStatus(userID, username, true) })
		} else {
			h.broadcastUserStatus(userID, username, true)
		}
	}
}

// GetPresenceStatus returns the online state of userID straight from Redis
// (no DB involved): online when the presence score is fresher than
// PresenceTTL; otherwise the cached last activity time (zero when the user was
// never seen). Redis errors fail closed to "offline".
func (h *Hub) GetPresenceStatus(userID string) (online bool, lastSeen time.Time) {
	if h.redis == nil || userID == "" {
		return false, time.Time{}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	score, err := h.redis.ZScore(ctx, redisPresenceKey, userID).Result()
	if err == nil {
		lastSeen = time.Unix(int64(score), 0).UTC()
		return time.Since(lastSeen) <= PresenceTTL, lastSeen
	}
	if err != redis.Nil {
		return false, time.Time{}
	}
	// Member absent — fall back to the cached last activity time.
	if v, gerr := h.redis.Get(ctx, fmt.Sprintf(redisPresenceLastSeenKey, userID)).Result(); gerr == nil {
		if t, perr := time.Parse(time.RFC3339, v); perr == nil {
			return false, t
		}
	}
	return false, time.Time{}
}

// GetPresenceStatuses resolves presence for many users in a single pipeline.
// Users absent from both the set and the last-seen cache are omitted from the
// result (callers treat that as "not covered" and fall back to SQL).
func (h *Hub) GetPresenceStatuses(userIDs []string) map[string]PresenceStatus {
	out := make(map[string]PresenceStatus, len(userIDs))
	if h.redis == nil || len(userIDs) == 0 {
		return out
	}
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()

	pipe := h.redis.Pipeline()
	scores := make([]*redis.FloatCmd, len(userIDs))
	cached := make([]*redis.StringCmd, len(userIDs))
	for i, id := range userIDs {
		scores[i] = pipe.ZScore(ctx, redisPresenceKey, id)
		cached[i] = pipe.Get(ctx, fmt.Sprintf(redisPresenceLastSeenKey, id))
	}
	// Per-command errors (redis.Nil for missing members/keys) surface in the
	// command results, not in Exec, so the pipeline error alone is not a reason
	// to bail out.
	_, _ = pipe.Exec(ctx)

	for i, id := range userIDs {
		var st PresenceStatus
		if score, err := scores[i].Result(); err == nil {
			st.LastSeen = time.Unix(int64(score), 0).UTC()
			st.Online = time.Since(st.LastSeen) <= PresenceTTL
		} else if v, err := cached[i].Result(); err == nil {
			if t, perr := time.Parse(time.RFC3339, v); perr == nil {
				st.LastSeen = t
			}
		}
		if !st.LastSeen.IsZero() {
			out[id] = st
		}
	}
	return out
}

// markUserOffline removes userID from the presence set, caches its last
// activity, flips the DB flag and (optionally) broadcasts user_offline to the
// presence room. Idempotent — safe when the user is already offline.
func (h *Hub) markUserOffline(userID, username string, broadcast bool) {
	if userID == "" {
		return
	}
	// The unregister path races a reconnect: between the hasLiveConnections
	// check in Run and this goroutine actually running, a fresh connection of
	// the same user may have registered. Skipping here prevents ZRem from
	// deleting the just-added marker and the user_offline event from leaving
	// the UI stuck offline until the next reconnect.
	if h.hasLiveConnections(userID) {
		return
	}
	lastSeen := time.Now().UTC()
	if h.redis != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		defer cancel()
		if score, err := h.redis.ZScore(ctx, redisPresenceKey, userID).Result(); err == nil {
			lastSeen = time.Unix(int64(score), 0).UTC()
		}
		// Keep the last activity visible to REST readers after the member is gone.
		h.redis.Set(ctx, fmt.Sprintf(redisPresenceLastSeenKey, userID), lastSeen.Format(time.RFC3339), redisPresenceLastSeenTTL)
		h.redis.ZRem(ctx, redisPresenceKey, userID)
	}
	h.flushOfflineToDB(userID, lastSeen)
	if broadcast {
		h.presencePool.Go(func() { h.broadcastUserStatus(userID, username, false) })
	}
}

// flushOfflineToDB writes is_online=false with the real last activity time.
// Guarded by the presence store (skip when the user already came back online)
// and by the current DB value (skip when already offline).
func (h *Hub) flushOfflineToDB(userID string, lastSeen time.Time) {
	if h.db == nil || userID == "" {
		return
	}
	if online, _ := h.GetPresenceStatus(userID); online {
		return
	}
	if _, err := h.db.Exec(
		`UPDATE users SET is_online = false, last_seen_at = $1 WHERE id = $2 AND is_online = true`,
		lastSeen, userID,
	); err != nil {
		logsafe.Printf("[Presence] failed to flush offline status for %s: %v", userID, err)
	}
}

// hasLiveConnections reports whether ANY registered client of the same user
// remains (any session/device). The caller must have already removed the
// closing client, so a true result means another connection is still alive.
func (h *Hub) hasLiveConnections(userID string) bool {
	if userID == "" {
		return false
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	for c := range h.clients {
		if c.UserID == userID {
			return true
		}
	}
	return false
}

// ─── Presence sweeper ────────────────────────────────────────────────────────

// runPresenceSweeper periodically expires stale presence markers: a user whose
// network died without a clean WS close is marked offline after PresenceTTL,
// independently of the WebSocket pong timeout. Stops when ctx is cancelled
// (hub shutdown); on restart the fresh instance heals any leftover markers.
func (h *Hub) runPresenceSweeper(ctx context.Context) {
	ticker := time.NewTicker(PresenceSweepEvery)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			h.sweepExpiredPresence(time.Now())
		}
	}
}

// sweepExpiredPresence marks every user whose presence score is older than
// PresenceTTL as offline: Redis removal, last-seen cache, DB flag, room event.
func (h *Hub) sweepExpiredPresence(now time.Time) {
	for _, userID := range h.expirePresenceUsers(now, PresenceTTL) {
		h.markUserOffline(userID, "", true)
	}
}

// expirePresenceUsers returns the user IDs whose presence score is older than
// ttl — i.e. their heartbeat stopped (network drop, crashed client).
func (h *Hub) expirePresenceUsers(now time.Time, ttl time.Duration) []string {
	if h.redis == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	cutoff := strconv.FormatFloat(float64(now.Add(-ttl).Unix()), 'f', 0, 64)
	members, err := h.redis.ZRangeByScore(ctx, redisPresenceKey, &redis.ZRangeBy{Min: "-inf", Max: cutoff}).Result()
	if err != nil {
		log.Printf("[Presence] sweep query failed: %v", err)
		return nil
	}
	return members
}

// blockedPresenceAge is the fake last-seen served for a user who blocked the
// viewer. It must stay above the client's «был(а) давно» threshold (7 days).
const blockedPresenceAge = 30 * 24 * time.Hour

// RevokeProfileVisibility removes the viewer's live connections from every room
// that carries the target's profile content (presence, wall, now-playing,
// stories). Called when the target blocks the viewer: an already-open profile
// or chat must stop receiving deltas immediately, not on the next reload.
func (h *Hub) RevokeProfileVisibility(viewerID, targetID string) {
	if viewerID == "" || targetID == "" || viewerID == targetID {
		return
	}
	rooms := []string{
		fmt.Sprintf("presence_%s", targetID),
		fmt.Sprintf("profile_wall_%s", targetID),
		fmt.Sprintf("profile_now_playing_%s", targetID),
		fmt.Sprintf("stories_user_%s", targetID),
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, room := range rooms {
		roomClients, ok := h.rooms[room]
		if !ok {
			continue
		}
		for client := range roomClients {
			if client.UserID != viewerID {
				continue
			}
			delete(roomClients, client)
			delete(client.Rooms, room)
		}
		if len(roomClients) == 0 {
			delete(h.rooms, room)
		}
	}
}

// filterPresenceForViewer applies the target's privacy audiences, anonymous
// mode and a block held by the target to a presence pair. It is the single
// gate for direct presence snapshots so they can never bypass the REST rules.
// A block returns the «был(а) давно» disguise; lookup errors fail closed.
func (h *Hub) filterPresenceForViewer(viewerID, targetID string, online bool, lastSeen time.Time) (bool, time.Time) {
	if h.db == nil || targetID == "" {
		return online, lastSeen
	}
	blocked, err := privacy.BlockedBy(h.db, targetID, viewerID)
	if err != nil {
		return false, time.Time{}
	}
	if blocked {
		return false, time.Now().UTC().Add(-blockedPresenceAge)
	}
	cfg, err := privacy.GetUserVisibilityConfig(h.db, targetID)
	if err != nil {
		return false, time.Time{}
	}
	isOwner := viewerID != "" && viewerID == targetID
	friend := false
	if !isOwner && (cfg.OnlineVisibility == privacy.AudienceFriends || cfg.LastSeenVisibility == privacy.AudienceFriends) {
		friend = h.areFriends(viewerID, targetID)
	}
	guest := viewerID == ""
	anonymous := cfg.Anonymous && !isOwner
	onlineAllowed := !anonymous && privacy.Allows(cfg.OnlineVisibility, isOwner, friend, guest)
	lastSeenAllowed := onlineAllowed && privacy.Allows(cfg.LastSeenVisibility, isOwner, friend, guest)
	if !onlineAllowed {
		online = false
	}
	if !lastSeenAllowed {
		lastSeen = time.Time{}
	}
	return online, lastSeen
}

// SendPresenceSnapshotToUser delivers a presence_snapshot for targetID to every
// live connection of viewerID. Used right after a block/unblock flips what the
// viewer may see, so an open chat header/profile updates without navigation.
// A zero lastSeen omits the field (the client then keeps its previous value).
func (h *Hub) SendPresenceSnapshotToUser(viewerID, targetID string, online bool, lastSeen time.Time) {
	if h == nil || viewerID == "" || targetID == "" {
		return
	}
	// The unblock path used to pass the raw presence straight through, which
	// leaked online/last_seen even when the target's privacy hid them.
	online, lastSeen = h.filterPresenceForViewer(viewerID, targetID, online, lastSeen)
	data := map[string]interface{}{
		"user_id":   targetID,
		"is_online": online,
	}
	if !lastSeen.IsZero() {
		data["last_seen"] = lastSeen.Format(time.RFC3339)
	}
	msg := Message{
		Type:      MessageTypePresenceSnapshot,
		Data:      mustMarshalJSON(data),
		Timestamp: time.Now().Unix(),
	}
	msgBytes, err := json.Marshal(msg)
	if err != nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for client := range h.clients {
		if client.UserID == viewerID {
			client.trySend(msgBytes)
		}
	}
}

// PublishMessengerRefresh asks one user's clients to refetch the conversation
// list. Ids only — no content, no reason.
func (h *Hub) PublishMessengerRefresh(userID string) error {
	if userID == "" {
		return nil
	}
	return h.PublishToRedis(RedisChannelChat, RealtimeEvent{
		Type:    MessageTypeMessengerRefresh,
		Payload: map[string]string{"user_id": userID},
	})
}

// PublishProgressUpdated tells one user's clients that their Activity Pass /
// daily quest state changed, so open pages refetch immediately instead of
// waiting for the next mount, visibility change or cache TTL. Payload carries
// only the user id — no progress data.
func (h *Hub) PublishProgressUpdated(userID string) error {
	if h == nil || userID == "" {
		return nil
	}
	return h.PublishToRedis(RedisChannelNotifications, RealtimeEvent{
		Type:    MessageTypeProgressUpdated,
		Payload: map[string]string{"user_id": userID},
	})
}

// SendPresenceSnapshot pushes the current online state of userID to one
// client. Called right after a successful presence_<userID> subscription so
// the viewer sees the status immediately, before any delta arrives. The
// show_online_status privacy flag hides both the online state and last_seen.
func (h *Hub) SendPresenceSnapshot(client *Client, userID string) {
	if client == nil || userID == "" {
		return
	}
	online, lastSeen := h.GetPresenceStatus(userID)
	online, lastSeen = h.filterPresenceForViewer(client.UserID, userID, online, lastSeen)
	data := map[string]interface{}{
		"user_id":   userID,
		"is_online": online,
	}
	if !lastSeen.IsZero() {
		data["last_seen"] = lastSeen.Format(time.RFC3339)
	}
	msg := Message{
		Type:      MessageTypePresenceSnapshot,
		Data:      mustMarshalJSON(data),
		Timestamp: time.Now().Unix(),
	}
	if msgBytes, err := json.Marshal(msg); err == nil {
		client.trySend(msgBytes)
	}
}

// markSessionOnline flags this exact session as online in Redis and refreshes
// its last_active_at. The marker carries a 5-minute TTL which is refreshed by
// app-level pings, so a server crash never leaves a ghost "online" device.
func (h *Hub) markSessionOnline(userID, sessionID string) {
	if sessionID == "" {
		return
	}
	if h.redis != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		h.redis.Set(ctx, fmt.Sprintf("ws:online:%s:%s", userID, sessionID), "1", 5*time.Minute)
		cancel()
	}
	h.touchSessionActivity(userID, sessionID)
}

// touchSessionOnline refreshes the TTL of the per-session online marker.
func (h *Hub) touchSessionOnline(userID, sessionID string) {
	if h.redis == nil || sessionID == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	h.redis.Expire(ctx, fmt.Sprintf("ws:online:%s:%s", userID, sessionID), 5*time.Minute)
	cancel()
}

// markSessionOffline clears the per-session online marker and records the last
// activity time ("последняя активность" in the devices list).
func (h *Hub) markSessionOffline(userID, sessionID string) {
	if sessionID == "" {
		return
	}
	if h.redis != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		h.redis.Del(ctx, fmt.Sprintf("ws:online:%s:%s", userID, sessionID))
		cancel()
	}
	h.touchSessionActivity(userID, sessionID)
}

// touchSessionActivity bumps user_sessions.last_active_at for a session.
func (h *Hub) touchSessionActivity(userID, sessionID string) {
	if h.db == nil || sessionID == "" {
		return
	}
	if _, err := h.db.Exec(`UPDATE user_sessions SET last_active_at = NOW() WHERE id = $1 AND user_id = $2`, sessionID, userID); err != nil {
		log.Printf("[WebSocket] failed to update session activity: %v", err)
	}
}

// updateUserOnlineStatus updates user's online status in database with debouncing
func (h *Hub) updateUserOnlineStatus(userID string, isOnline bool) {
	if h.db == nil {
		return
	}

	// Debounce status updates to prevent rapid DB writes
	h.statusUpdateMu.Lock()

	// Cancel existing timer for this user
	if timer, exists := h.statusUpdateDebounce[userID]; exists {
		timer.Stop()
	}

	// Create new debounced update
	h.statusUpdateDebounce[userID] = time.AfterFunc(500*time.Millisecond, func() {
		query := "UPDATE users SET is_online = $1, last_seen_at = NOW() WHERE id = $2"
		_, err := h.db.Exec(query, isOnline, userID)
		if err != nil {
			log.Printf("[WebSocket] Error updating user online status: %v", err)
		}

		// Clean up timer
		h.statusUpdateMu.Lock()
		delete(h.statusUpdateDebounce, userID)
		h.statusUpdateMu.Unlock()
	})

	h.statusUpdateMu.Unlock()
}

// broadcastUserStatus publishes a user_online / user_offline event for the
// target user. Delivery is scoped to subscribers of the target's presence room
// (presence_<userID>); the private-profile ACL on that room replaces the old
// global broadcast suppression, so friends of a private-profile user now see
// their status while strangers cannot even subscribe. Users who hid their
// online status (show_online_status=false) produce no events at all — their
// REST status reports offline as well.
func (h *Hub) broadcastUserStatus(userID, username string, isOnline bool) {
	if userID == "" {
		return
	}
	if h.db != nil {
		if cfg, err := privacy.GetUserVisibilityConfig(h.db, userID); err == nil {
			if cfg.Anonymous || cfg.OnlineVisibility == privacy.AudienceNobody {
				return
			}
		}
	}

	messageType := MessageTypeUserOffline
	if isOnline {
		messageType = MessageTypeUserOnline
	}

	payload := map[string]interface{}{
		"user_id":   userID,
		"username":  username,
		"is_online": isOnline,
		"timestamp": time.Now().Unix(),
	}
	if !isOnline {
		// Carry the real offline timestamp so clients can start the
		// yellow→orange→red fade from the moment the user went offline.
		if _, lastSeen := h.GetPresenceStatus(userID); !lastSeen.IsZero() {
			payload["last_seen"] = lastSeen.Format(time.RFC3339)
		}
	}

	event := RealtimeEvent{
		Type:    messageType,
		Payload: payload,
	}

	// Publish to Redis for cross-server communication
	if err := h.PublishToRedis(RedisChannelStatus, event); err != nil {
		log.Printf("[WebSocket] Error publishing user status: %v", err)
	}
}

// CheckOrigin validates WebSocket origin against allowed origins
func (h *Hub) CheckOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		// Allow requests without Origin header (e.g., non-browser clients)
		return true
	}

	// Check if origin is in allowed list
	trimmedOrigin := strings.TrimRight(origin, "/")
	for _, allowed := range h.allowedOrigins {
		if trimmedOrigin == strings.TrimRight(allowed, "/") {
			return true
		}
	}

	logsafe.Printf("[WebSocket] Rejected connection from unauthorized origin: %s", origin)
	return false
}
