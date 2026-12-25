package websocket

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/logsafe"
	"github.com/gorilla/websocket"
)

const (
	// Time allowed to write a message to the peer
	writeWait = 10 * time.Second

	// Time allowed to read the next pong message from the peer
	pongWait = 60 * time.Second

	// Send pings to peer with this period (must be less than pongWait)
	pingPeriod = (pongWait * 9) / 10

	// Maximum message size allowed from peer
	maxMessageSize = 65536

	// Send buffer size
	sendBufferSize = 256

	// Time allowed for the client to authenticate after connecting
	authTimeout = 5 * time.Second
)

// Client represents a WebSocket connection
type Client struct {
	Hub           *Hub
	Conn          *websocket.Conn
	Send          chan []byte
	UserID        string
	Username      string
	SessionID     string // stable user_sessions.id from the access token's sid claim
	Rooms         map[string]bool
	authenticated bool
	authService   *auth.AuthService
	cookieToken   string
	failedSends   int
	sendMu        sync.RWMutex
	closeOnce     sync.Once
}

// trySend serializes sends with closeSend so a concurrent disconnect can never
// panic with "send on closed channel".
func (c *Client) trySend(message []byte) bool {
	c.sendMu.RLock()
	defer c.sendMu.RUnlock()
	select {
	case c.Send <- message:
		return true
	default:
		return false
	}
}

// closeSend closes the client channel exactly once. All hub removals must use
// this method rather than closing Send directly.
func (c *Client) closeSend() {
	c.closeOnce.Do(func() {
		c.sendMu.Lock()
		close(c.Send)
		c.sendMu.Unlock()
	})
}

// readPump pumps messages from the WebSocket connection to the hub
func (c *Client) readPump() {
	defer func() {
		// A stopped hub no longer receives lifecycle events. Do not strand the
		// reader goroutine trying to send on an abandoned unregister channel.
		select {
		case c.Hub.unregister <- c:
		case <-c.Hub.ctx.Done():
		}
		_ = c.Conn.Close()
	}()

	c.Conn.SetReadLimit(maxMessageSize)
	c.Conn.SetReadDeadline(time.Now().Add(pongWait))
	c.Conn.SetPongHandler(func(string) error {
		c.Conn.SetReadDeadline(time.Now().Add(pongWait))
		return nil
	})

	// Set initial deadline for auth
	c.Conn.SetReadDeadline(time.Now().Add(authTimeout))

	for {
		_, messageBytes, err := c.Conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
				log.Printf("[WebSocket] Unexpected close error: %v", err)
			}
			break
		}

		// Parse incoming message
		var message Message
		if err := json.Unmarshal(messageBytes, &message); err != nil {
			log.Printf("[WebSocket] Error parsing message: %v", err)
			continue
		}

		// Authentication is a one-shot handshake. Re-authenticating on the
		// same connection could change UserID while leaving old room memberships
		// attached, causing cross-account event delivery.
		if message.Type == "auth" {
			if c.authenticated {
				c.sendError("Authentication already completed")
				return
			}
			if err := c.handleAuth(message.Data); err != nil {
				log.Printf("[WebSocket] Auth failed: %v", err)
				c.sendError("Authentication failed: " + err.Error())
				return
			}
			c.authenticated = true
			// Reset deadline to normal pong wait after successful auth
			c.Conn.SetReadDeadline(time.Now().Add(pongWait))

			// Send connected confirmation
			connMsg := Message{
				Type:      "connected",
				Data:      mustMarshalJSON(map[string]string{"user_id": c.UserID, "username": c.Username}),
				UserID:    c.UserID,
				Username:  c.Username,
				Timestamp: time.Now().Unix(),
			}
			if msgBytes, err := json.Marshal(connMsg); err == nil {
				c.trySend(msgBytes)
			}

			// Auto-subscribe to notification and personal messenger stream rooms
			c.Hub.SubscribeToRoom(c, fmt.Sprintf("notifications_%s", c.UserID))
			c.Hub.SubscribeToRoom(c, fmt.Sprintf("messenger_user_%s", c.UserID))
			continue
		}

		// Require authentication for all other message types
		if !c.authenticated {
			c.sendError("Authentication required — send auth message first")
			return
		}

		// Apply rate limiting (except for ping messages)
		if message.Type != MessageTypePing {
			if !c.Hub.rateLimiter.Allow(c.UserID) {
				logsafe.Printf("[WebSocket] Rate limit exceeded for user %s", c.UserID)
				c.sendError("Rate limit exceeded. Please slow down.")
				continue
			}
		}

		// Handle different message types
		switch message.Type {
		case MessageTypeSubscribe:
			if room, ok := parseRoomFromData(message.Data); ok && room != "" {
				if !c.Hub.canAccessRoom(c.UserID, room) {
					c.sendError("Not authorized for this room")
					continue
				}
				c.Hub.SubscribeToRoom(c, room)
				c.sendConfirmation(MessageTypeSubscribe, room)
				// Presence subscriptions receive an immediate snapshot of the
				// target's current online state — the viewer sees the status
				// instantly, before the first delta arrives.
				if strings.HasPrefix(room, "presence_") {
					if targetID := strings.TrimPrefix(room, "presence_"); targetID != "" {
						c.Hub.SendPresenceSnapshot(c, targetID)
					}
				}
			}

		case MessageTypeUnsubscribe:
			if room, ok := parseRoomFromData(message.Data); ok && room != "" {
				c.Hub.UnsubscribeFromRoom(c, room)
				c.sendConfirmation(MessageTypeUnsubscribe, room)
			}

		case MessageTypeTyping:
			if room, ok := parseRoomFromData(message.Data); ok && room != "" {
				if !c.Hub.canAccessRoom(c.UserID, room) {
					c.sendError("Not authorized for this room")
					continue
				}
				typingMsg := Message{
					Type: MessageTypeTyping,
					Room: room,
					Data: mustMarshalJSON(map[string]interface{}{
						"user_id":  c.UserID,
						"username": c.Username,
						"typing":   true,
					}),
					UserID:    c.UserID,
					Username:  c.Username,
					Timestamp: time.Now().Unix(),
				}

				if msgBytes, err := json.Marshal(typingMsg); err == nil {
					c.Hub.BroadcastToRoom(room, msgBytes)
				}
			}

		case MessageTypeChatTyping:
			if strings.HasPrefix(message.Room, "chat_") {
				convID := strings.TrimPrefix(message.Room, "chat_")
				if !c.Hub.isMemberOfConversation(c.UserID, convID) {
					c.sendError("Not a member of this conversation")
					continue
				}
				isTyping := true
				var typingPayload struct {
					IsTyping bool `json:"is_typing"`
				}
				if err := json.Unmarshal(message.Data, &typingPayload); err == nil {
					isTyping = typingPayload.IsTyping
				}

				// Publish via Redis for multi-server support
				c.Hub.PublishToRedis(RedisChannelChat, RealtimeEvent{
					Type: MessageTypeChatTyping,
					Payload: map[string]interface{}{
						"conversation_id": convID,
						"user_id":         c.UserID,
						"username":        c.Username,
						"is_typing":       isTyping,
					},
				})
			}

		case MessageTypePing:
			pongMsg := Message{
				Type:      "pong",
				Data:      mustMarshalJSON(map[string]string{"timestamp": fmt.Sprintf("%d", time.Now().Unix())}),
				UserID:    c.UserID,
				Username:  c.Username,
				Timestamp: time.Now().Unix(),
			}

			if msgBytes, err := json.Marshal(pongMsg); err == nil {
				c.trySend(msgBytes)
			}

			// App-level pings double as a heartbeat: refresh the global presence
			// marker and keep the per-session online marker alive so a crash
			// never leaves a ghost "online" device (the marker expires within 5
			// minutes without this).
			go c.Hub.TouchPresence(c.UserID)
			if c.SessionID != "" {
				go c.Hub.touchSessionOnline(c.UserID, c.SessionID)
			}

		default:
			logsafe.Printf("[WebSocket] Unknown message type: %s", message.Type)
		}
	}
}

// handleAuth validates the auth token from a client's first message.
func (c *Client) handleAuth(data json.RawMessage) error {
	var authPayload struct {
		Token string `json:"token"`
	}
	if len(data) > 0 {
		if err := json.Unmarshal(data, &authPayload); err != nil {
			return fmt.Errorf("invalid auth payload")
		}
	}
	if authPayload.Token == "" {
		authPayload.Token = c.cookieToken
	}
	if authPayload.Token == "" {
		return fmt.Errorf("invalid auth payload")
	}

	// Try bot token auth first
	if strings.HasPrefix(authPayload.Token, "gomo6_bot_") && c.Hub.db != nil {
		h := sha256.Sum256([]byte(authPayload.Token))
		tokenHash := hex.EncodeToString(h[:])

		var botID, ownerID, userID, username string
		err := c.Hub.db.QueryRow(
			`SELECT b.id, b.owner_id, b.user_id, u.username
			 FROM bots b JOIN users u ON u.id = b.user_id
			 WHERE b.token_hash = $1 AND b.is_active = true`, tokenHash,
		).Scan(&botID, &ownerID, &userID, &username)
		if err == nil {
			c.Hub.mu.Lock()
			c.UserID = userID
			c.Username = username
			c.Hub.presence[c.UserID] = c
			c.Hub.mu.Unlock()

			// Touch synchronously so the connected confirmation (and any presence
			// snapshot the client subscribes to right after it) sees the user as
			// online; the DB write and broadcast can stay asynchronous.
			c.Hub.TouchPresence(c.UserID)
			go c.Hub.updateUserOnlineStatus(c.UserID, true)
			go c.Hub.broadcastUserStatus(c.UserID, c.Username, true)

			logsafe.Printf("[WebSocket] Authenticated bot: %s (%s)", c.Username, c.UserID)

			// Auto-subscribe bot to all its chat rooms
			go c.autoSubscribeBotsChats()

			return nil
		}
		// Bot token invalid — fall through to JWT
	}

	claims, err := c.authService.ValidateToken(authPayload.Token)
	if err != nil {
		return fmt.Errorf("invalid token")
	}

	// Add identity and presence atomically so Hub lifecycle code never reads
	// partially-authenticated client fields.
	c.Hub.mu.Lock()
	c.UserID = claims.UserID
	c.Username = claims.Username
	c.SessionID = claims.SessionID
	if c.Username == "" {
		c.Username = claims.UserID
		if len(c.Username) > 8 {
			c.Username = c.Username[:8]
		}
	}
	c.Hub.presence[c.UserID] = c
	c.Hub.mu.Unlock()

	// Refresh the Redis presence marker synchronously BEFORE the connected
	// confirmation is sent: a presence_<own-id> subscription that lands right
	// after 'connected' must not race an async touch and receive an offline
	// snapshot for a user who just came online. The DB write and broadcast can
	// stay asynchronous.
	c.Hub.TouchPresence(c.UserID)
	go c.Hub.updateUserOnlineStatus(c.UserID, true)
	go c.Hub.broadcastUserStatus(c.UserID, c.Username, true)

	// Mark this exact session as online (drives the per-device indicator in
	// "Devices & sessions") and refresh its last activity timestamp.
	if c.SessionID != "" {
		go c.Hub.markSessionOnline(c.UserID, c.SessionID)
	}

	logsafe.Printf("[WebSocket] Authenticated user: %s (%s)", c.Username, c.UserID)

	// NOTE: no set_config on the pooled connection here. The old call executed
	// set_config('app.current_user_id', ...) without a transaction, which
	// persists on the session and leaks the RLS binding to unrelated queries
	// reusing that connection. Every Hub DB operation that needs RLS runs in
	// its own transaction via withUserTx (see isMemberOfConversation).

	return nil
}

// autoSubscribeBotsChats fetches all conversations for the bot user
// and subscribes to their chat rooms so the bot receives messages.
// The query runs inside a transaction scoped to the bot user so chat_members
// RLS admits the bot's own memberships.
func (c *Client) autoSubscribeBotsChats() {
	if c.Hub.db == nil {
		return
	}

	err := c.Hub.withUserTx(c.UserID, func(tx *sql.Tx) error {
		rows, err := tx.Query(`
			SELECT cm.conversation_id
			FROM chat_members cm
			WHERE cm.user_id = $1`, c.UserID)
		if err != nil {
			return err
		}
		defer rows.Close()

		for rows.Next() {
			var convID string
			if err := rows.Scan(&convID); err != nil {
				continue
			}
			room := fmt.Sprintf("chat_%s", convID)
			c.Hub.SubscribeToRoom(c, room)
		}
		return rows.Err()
	})
	if err != nil {
		log.Printf("[WebSocket] Failed to fetch bot conversations: %v", err)
		return
	}
	logsafe.Printf("[WebSocket] Bot %s auto-subscribed to chat rooms", c.Username)
}

// sendError sends an error message to the client and then closes the connection.
func (c *Client) sendError(msg string) {
	errMsg := Message{
		Type:      "error",
		Data:      mustMarshalJSON(map[string]string{"error": msg}),
		Timestamp: time.Now().Unix(),
	}
	if msgBytes, err := json.Marshal(errMsg); err == nil {
		// All outbound messages, including errors, go through Send. Direct
		// Conn writes here would race with writePump (Gorilla permits one writer).
		c.trySend(msgBytes)
	}
}

// writePump pumps messages from the hub to the WebSocket connection
func (c *Client) writePump() {
	ticker := time.NewTicker(pingPeriod)
	defer func() {
		ticker.Stop()
		c.Conn.Close()
	}()

	for {
		select {
		case message, ok := <-c.Send:
			c.Conn.SetWriteDeadline(time.Now().Add(writeWait))
			if !ok {
				// Hub closed the channel
				c.Conn.WriteMessage(websocket.CloseMessage, []byte{})
				return
			}

			if err := c.Conn.WriteMessage(websocket.TextMessage, message); err != nil {
				log.Printf("[WebSocket] Write error: %v", err)
				return
			}

		case <-ticker.C:
			c.Conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.Conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				log.Printf("[WebSocket] Ping error: %v", err)
				return
			}
		}
	}
}

// sendConfirmation sends a confirmation message to the client
func (c *Client) sendConfirmation(messageType string, room string) {
	confirmation := Message{
		Type:      "confirmation",
		Data:      mustMarshalJSON(map[string]string{"action": messageType, "room": room}),
		Timestamp: time.Now().Unix(),
	}

	if msgBytes, err := json.Marshal(confirmation); err == nil {
		c.trySend(msgBytes)
	}
}

// parseRoomFromData extracts room ID from message data
func parseRoomFromData(data json.RawMessage) (string, bool) {
	if len(data) == 0 {
		return "", false
	}

	// Try parsing as string
	var roomStr string
	if err := json.Unmarshal(data, &roomStr); err == nil {
		return roomStr, true
	}

	// Try parsing as object with "room" field
	var roomObj struct {
		Room string `json:"room"`
	}
	if err := json.Unmarshal(data, &roomObj); err == nil {
		return roomObj.Room, true
	}

	return "", false
}

// mustMarshalJSON marshals data to JSON or panics (used for internal data)
func mustMarshalJSON(v interface{}) json.RawMessage {
	data, err := json.Marshal(v)
	if err != nil {
		return json.RawMessage("{}")
	}
	return data
}

// upgraderConfig contains immutable defaults for WebSocket upgrades. A fresh
// upgrader is copied per request because CheckOrigin is request-specific.
var upgraderConfig = websocket.Upgrader{
	ReadBufferSize:  1024,
	WriteBufferSize: 1024,
}

// ServeWs handles WebSocket requests from the peer.
// Authentication is deferred to the first message (type: "auth").
func ServeWs(hub *Hub, w http.ResponseWriter, r *http.Request, authService *auth.AuthService) {
	// Keep the upgrader request-local: mutating a package-global CheckOrigin
	// function is a data race when upgrades happen concurrently.
	upgrader := upgraderConfig
	upgrader.CheckOrigin = func(req *http.Request) bool {
		return hub.CheckOrigin(req)
	}

	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("[WebSocket] Upgrade error: %v", err)
		return
	}

	cookieToken := ""
	if cookie, err := r.Cookie("gomo6_access_token"); err == nil {
		cookieToken = strings.TrimSpace(cookie.Value)
	}
	client := &Client{
		Hub:           hub,
		Conn:          conn,
		Send:          make(chan []byte, sendBufferSize),
		UserID:        "",
		Username:      "",
		Rooms:         make(map[string]bool),
		authenticated: false,
		authService:   authService,
		cookieToken:   cookieToken,
	}

	select {
	case client.Hub.register <- client:
	case <-client.Hub.ctx.Done():
		client.closeSend()
		_ = client.Conn.Close()
		return
	}
	// Run may have accepted the registration concurrently with Stop. Do not
	// start pumps for a client after shutdown has begun.
	if client.Hub.ctx.Err() != nil {
		client.closeSend()
		_ = client.Conn.Close()
		return
	}

	// Start goroutines for reading and writing.
	// The client must authenticate within authTimeout or be disconnected.
	go client.writePump()
	go client.readPump()
}
