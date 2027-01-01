// WebSocket service for real-time updates
// Connects to Go backend WebSocket endpoint for live post/thread notifications

// Relative WebSocket URL (works through Vite proxy in dev, Caddy in Docker).
// Override with VITE_WS_URL for custom setups.
import { apiClient } from "@/integrations/api/client";
import { sanitizeLog } from "@/lib/logSanitize";

const WS_BASE_URL = import.meta.env.VITE_WS_URL || '/ws';

// Ensure URL has correct format
function getWebSocketUrl(): string {
  const baseUrl = WS_BASE_URL;
  
  // If URL doesn't end with /ws, add it
  if (!baseUrl.endsWith('/ws')) {
    return baseUrl.replace(/\/?$/, '/ws');
  }
  
  return baseUrl;
}

export type WebSocketMessageType =
  | 'new_post'
  | 'new_thread'
  // Stories: lifecycle goes to the owner's room, counters to stories_owner_<id>.
  | 'new_story'
  | 'story_updated'
  | 'story_deleted'
  | 'story_viewed'
  | 'story_reaction'
  | 'new_reply'
  | 'like'
  | 'unlike'
  | 'typing'
  | 'presence'
  | 'connected'
  | 'error'
  | 'confirmation'
  | 'ping'
  | 'pong'
  | 'subscribe'
  | 'unsubscribe'
  | 'new_wall_post'
  | 'update_wall_post'
  | 'delete_wall_post'
  | 'user_online'
  | 'user_offline'
  | 'presence_snapshot'
  | 'new_notification'
  | 'new_chat_message'
  | 'new_channel_message'
  | 'channel_message_edited'
  | 'channel_message_deleted'
  | 'message_edited'
  | 'message_notes_meta'
  | 'message_deleted'
  | 'message_reaction'
  | 'message_voice_listened'
  | 'read_receipt'
  | 'delivery_receipt'
  | 'conversation_updated'
  | 'member_left'
  | 'messenger_refresh'
  | 'progress_updated'
  | 'chat_typing'
  | 'group_updated'
  | 'now_playing'
  | 'session_revoked'
  | 'new_report'
  | 'new_appeal'
  | 'new_ticket'
  | 'ticket_updated'
  | 'profile_updated'
  | 'gomosub_member_changed'
  | 'bot_callback_answer'
  | 'bot_message_draft'
  | 'bot_draft_cleared'
  | 'disconnected';

export interface WebSocketMessage {
  type: WebSocketMessageType;
  room?: string;
  data: unknown;
  user_id?: string;
  username?: string;
  timestamp: number;
}

export type MessageHandler = (message: WebSocketMessage) => void;

/**
 * Explicit transport lifecycle. UI maps this to the three user-facing states
 * (connected / connecting / offline) while diagnostics and recovery logic can
 * tell a fresh dial from an in-flight auth or a backoff retry.
 */
export type SocketConnectionState =
  | 'idle'
  | 'connecting'
  | 'authenticating'
  | 'connected'
  | 'reconnecting'
  | 'failed'
  | 'closed';

class WebSocketService {
  private ws: WebSocket | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;
  private reconnectDelay = 1000; // Start with 1 second
  private maxReconnectDelay = 30000; // Max 30 seconds
  private pingInterval: NodeJS.Timeout | null = null;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private messageHandlers: Map<WebSocketMessageType, Set<MessageHandler>> = new Map();
  private subscribedRooms: Set<string> = new Set();
  // Reference counts for rooms subscribed via subscribeShared. The room is
  // removed (and the unsubscribe message sent) only when the LAST consumer
  // releases it — presence rooms are subscribed by many components at once
  // (profile page, hover cards, status widgets) and a naive subscribe/
  // unsubscribe pair would tear the room down while another consumer still
  // needs it.
  private roomRefCounts: Map<string, number> = new Map();
  private currentUserId: string | null = null;
  private isConnected = false;
  private isConnecting = false;
  private lastConnectAttempt = 0;
  private minConnectInterval = 1000; // Minimum 1 second between connect attempts
  private pendingConnect: ReturnType<typeof setTimeout> | null = null;
  private connectTimeout: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimeout: ReturnType<typeof setTimeout> | null = null;
  private socketState: SocketConnectionState = 'idle';
  private connectionListeners: Set<() => void> = new Set();

  constructor() {
    // Bind methods
    this.connect = this.connect.bind(this);
    this.disconnect = this.disconnect.bind(this);
    this.handleMessage = this.handleMessage.bind(this);
    this.handleClose = this.handleClose.bind(this);
    this.handleError = this.handleError.bind(this);
    this.handleOpen = this.handleOpen.bind(this);

    // Listen for forced logout (token expired, refresh failed)
    if (typeof window !== 'undefined') {
      window.addEventListener('auth:expired', this.disconnect);
    }

    // Resubscribe to rooms after server confirms auth
    this.on('connected', () => {
      this.resubscribeRooms();
    });

    // The server closed this connection because the session was revoked from
    // the "Devices & sessions" page (or via logout elsewhere). Force the app
    // to log out immediately instead of silently reconnecting with a dead token.
    this.on('session_revoked', () => {
      window.dispatchEvent(new CustomEvent('auth:expired'));
    });
  }

  /** Legacy bearer token injected by API clients; browser sessions use cookies. */
  private getToken(): string | null {
    return apiClient.getToken();
  }

  private hasCookieSession(): boolean {
    return document.cookie.split('; ').some((part) => part.startsWith('gomo6_csrf='));
  }

  /**
   * Notify UI consumers whenever the live-socket state changes (open, close,
   * explicit disconnect). The messenger connection pill and chat header use
   * this instead of guessing from a handful of server events, so an explicit
   * teardown or a stuck dial is reflected immediately.
   */
  subscribeConnectionState(listener: () => void): () => void {
    this.connectionListeners.add(listener);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }

  get connectionState(): SocketConnectionState {
    return this.socketState;
  }

  /** Consecutive failed dials since the last successful open (read by the UI
   *  connection pill to stop showing "connecting" forever when WS is blocked). */
  get connectionAttempts(): number {
    return this.reconnectAttempts;
  }

  private setSocketState(next: SocketConnectionState): void {
    if (this.socketState === next) return;
    this.socketState = next;
    this.notifyConnectionState();
  }

  private notifyConnectionState(): void {
    for (const listener of this.connectionListeners) {
      try {
        listener();
      } catch (error) {
        console.error("[WebSocket] Connection listener error:", error);
      }
    }
  }

  private clearConnectTimeout(): void {
    if (this.connectTimeout) {
      clearTimeout(this.connectTimeout);
      this.connectTimeout = null;
    }
  }

  private clearPendingConnect(): void {
    if (this.pendingConnect) {
      clearTimeout(this.pendingConnect);
      this.pendingConnect = null;
    }
  }

  /**
   * Connect to WebSocket server
   */
  async connect(): Promise<void> {
    if (this.isConnected || this.isConnecting) {
      return;
    }

    // Debounce: prevent multiple rapid connect attempts. A call that lands
    // inside the window is replayed once the window expires instead of being
    // silently dropped — dropping it after a fresh login / disconnect could
    // leave the app with no socket until the next reload.
    const now = Date.now();
    const elapsed = now - this.lastConnectAttempt;
    if (elapsed < this.minConnectInterval) {
      if (!this.pendingConnect) {
        this.pendingConnect = setTimeout(() => {
          this.pendingConnect = null;
          void this.connect();
        }, this.minConnectInterval - elapsed);
      }
      return;
    }
    this.lastConnectAttempt = now;

    this.isConnecting = true;

    try {
      const token = this.getToken();
      if (!token && !this.hasCookieSession()) {
        this.isConnecting = false;
        return;
      }
      this.setSocketState(this.reconnectAttempts > 0 ? "reconnecting" : "connecting");

      // Build WebSocket URL (no token — auth happens via first message)
      const wsBase = getWebSocketUrl();
      const wsUrl = wsBase;

      const socket = new WebSocket(wsUrl);
      this.ws = socket;

      // A handshake can hang in CONNECTING on a dying network or a stalled
      // proxy. Without a watchdog `isConnecting` stays true forever and every
      // later connect()/ensureConnected() becomes a no-op. Bound the dial and
      // hand the failure to the normal reconnect path.
      this.connectTimeout = setTimeout(() => {
        this.connectTimeout = null;
        if (this.ws !== socket || socket.readyState !== WebSocket.CONNECTING) return;
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        try {
          socket.close();
        } catch {
          // Ignore: the socket is already unusable.
        }
        this.ws = null;
        this.isConnecting = false;
        this.setSocketState("reconnecting");
        this.scheduleReconnect();
      }, 10000);

      socket.onopen = this.handleOpen;
      socket.onmessage = this.handleMessage;
      socket.onclose = this.handleClose;
      socket.onerror = this.handleError;

    } catch {
      this.isConnecting = false;
      this.setSocketState("reconnecting");
      this.scheduleReconnect();
    }
  }

  /**
   * Handle WebSocket open
   */
  private handleOpen(): void {
    this.isConnected = true;
    this.isConnecting = false;
    // Do NOT reset the reconnect budget here: the TCP/WebSocket upgrade can
    // succeed while authentication still fails (expired cookie, revoked
    // session, proxy closing the stream). Resetting on open made such a
    // connection loop forever at "authenticating" with 1s retries and the
    // messenger pill stuck on «Соединение…». The budget resets only once the
    // server confirms `connected` below.
    this.clearConnectTimeout();
    this.clearPendingConnect();

    // Start ping interval
    this.startPing();
    this.setSocketState("authenticating");
    // Any server frame proves the link; if auth never answers within the same
    // watchdog window, drop it and retry instead of sitting in "connecting".
    this.armLivenessWatchdog();

    // Send auth as the first message. With browser cookie auth the token is
    // intentionally omitted; the backend reads the HttpOnly access cookie.
    const token = this.getToken();
    this.send({
      type: 'auth' as WebSocketMessageType,
      data: token ? { token } : {},
      timestamp: Date.now(),
    });
    // DON'T resubscribe here — wait for 'connected' event from server
  }

  /**
   * Handle incoming WebSocket message
   */
  private handleMessage(event: MessageEvent): void {
    try {
      const message: WebSocketMessage = JSON.parse(event.data);
      // Any frame proves the link is alive (pong or normal traffic).
      this.markServerAlive();
      if (message.type === 'connected') {
        // A live, authenticated socket is the only point where the retry
        // budget resets.
        this.reconnectAttempts = 0;
        this.reconnectDelay = 1000;
        this.setSocketState("connected");
      }
      if (message.type === 'error') {
        const payload = message.data as { error?: unknown } | null;
        const text = typeof payload?.error === 'string' ? payload.error : '';
        // An expired/blacklisted access token is the common cause of an
        // upgrade that opens but immediately fails auth. Try to rotate the
        // session now so the next dial (backoff) succeeds with the fresh
        // token/cookie instead of burning the whole retry budget.
        if (/auth/i.test(text)) {
          void apiClient.tryRefreshToken(true).catch(() => {});
        }
      }
      if (message.type === 'pong') {
        return;
      }
      this.emit(message.type, message);
    } catch (error) {
      console.error('[WebSocket] Error parsing message:', error);
    }
  }

  /**
   * Handle WebSocket close
   */
  private handleClose(event: CloseEvent): void {
    this.isConnected = false;
    this.isConnecting = false;
    this.clearConnectTimeout();
    this.clearPendingConnect();
    
    this.stopPing();
    this.setSocketState(event.code === 1000 || event.code === 1001 ? "closed" : "reconnecting");
    this.emit('disconnected', { type: 'disconnected', data: {}, timestamp: Date.now() });
    
    // Attempt to reconnect unless it was a clean close
    if (event.code !== 1000 && event.code !== 1001) {
      this.scheduleReconnect();
    }
  }

  /**
   * Handle WebSocket error
   */
  private handleError(_error: Event): void {
    // Don't log — 401 auth errors are normal and handled by close event.
    // Close event checks for auth failure and stops reconnection.
  }

  /**
   * Schedule reconnection with exponential backoff
   */
  private scheduleReconnect(): void {
    // Browser sessions use an HttpOnly access cookie; the readable CSRF
    // cookie is only a session-presence hint for reconnect scheduling.
    if (!this.getToken() && !this.hasCookieSession()) return;

    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.setSocketState("failed");
      return;
    }

    this.reconnectAttempts++;
    const delay = Math.min(this.reconnectDelay * Math.pow(2, this.reconnectAttempts - 1), this.maxReconnectDelay);
    this.setSocketState("reconnecting");
    // The state may already be "reconnecting" from the close handler; notify
    // anyway so the UI can react to the incremented failure count and leave
    // the endless "connecting" label when WS is blocked.
    this.notifyConnectionState();

    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      void this.connect();
    }, delay);
  }

  /**
   * Start ping interval to keep connection alive
   */
  private startPing(): void {
    this.stopPing();
    this.pingInterval = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        const sent = this.send({ type: 'ping', data: {}, timestamp: Date.now() });
        if (sent) this.armLivenessWatchdog();
      }
    }, 30000); // Ping every 30 seconds
  }

  /**
   * Stop ping interval and the liveness watchdog.
   */
  private stopPing(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
    this.clearLivenessWatchdog();
  }

  private clearLivenessWatchdog(): void {
    if (this.heartbeatTimeout) {
      clearTimeout(this.heartbeatTimeout);
      this.heartbeatTimeout = null;
    }
  }

  private markServerAlive(): void {
    this.clearLivenessWatchdog();
  }

  /**
   * Arm the heartbeat/ack watchdog: if the peer does not answer the ping (or
   * the auth handshake) within 10s, the socket is a half-open link. Close it
   * so the normal reconnect path dials a fresh one.
   */
  private armLivenessWatchdog(): void {
    this.clearLivenessWatchdog();
    this.heartbeatTimeout = setTimeout(() => {
      this.heartbeatTimeout = null;
      const socket = this.ws;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      try {
        socket.close(4000, 'heartbeat timeout');
      } catch {
        // The browser will emit close/error; nothing else to do.
      }
    }, 10000);
  }

  /**
   * Send message to WebSocket server
   */
  private send(message: Partial<WebSocketMessage>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('[WebSocket] Cannot send, not connected');
      return false;
    }

    try {
      this.ws.send(JSON.stringify(message));
      return true;
    } catch (error) {
      console.error('[WebSocket] Send error:', error);
      return false;
    }
  }

  /**
   * Subscribe to a room (feed, thread_id, etc.)
   */
  subscribe(room: string): void {
    if (!room) return;
    
    this.subscribedRooms.add(room);
    
    if (this.isConnected) {
      this.send({
        type: 'subscribe',
        data: room,
        timestamp: Date.now()
      });
    }
  }

  /**
   * Unsubscribe from a room
   */
  unsubscribe(room: string): void {
    if (!room) return;
    
    this.subscribedRooms.delete(room);
    
    if (this.isConnected) {
      this.send({
        type: 'unsubscribe',
        data: room,
        timestamp: Date.now()
      });
    }
  }

  /**
   * Subscribe to a room with reference counting. Repeated subscribeShared
   * calls for the same room increment a counter; the room is released only
   * when unsubscribeShared has been called the same number of times. This is
   * the right primitive for presence rooms, which several independent
   * components may hold open for the same user simultaneously.
   */
  subscribeShared(room: string): void {
    if (!room) return;
    const count = (this.roomRefCounts.get(room) ?? 0) + 1;
    this.roomRefCounts.set(room, count);
    // Send the subscribe (and get the server's presence snapshot) only on the
    // first reference — repeated consumers of the same room (profile page +
    // its status widget + hover cards) must not cause duplicate subscribe
    // messages and duplicate server snapshots.
    if (count === 1) this.subscribe(room);
  }

  /**
   * Release one reference to a shared room. The room stays subscribed while
   * other consumers still hold it; the unsubscribe message is sent only when
   * the last reference is released.
   */
  unsubscribeShared(room: string): void {
    if (!room) return;
    const count = (this.roomRefCounts.get(room) ?? 0) - 1;
    if (count > 0) {
      this.roomRefCounts.set(room, count);
      return;
    }
    this.roomRefCounts.delete(room);
    this.unsubscribe(room);
  }

  /**
   * Send an arbitrary message (used by messengerWs for typing indicators etc.)
   */
  sendRaw(message: Partial<WebSocketMessage>): boolean {
    return this.send(message);
  }

  /**
   * Re-subscribe to all previously subscribed rooms after reconnection
   */
  private resubscribeRooms(): void {
    for (const room of this.subscribedRooms) {
      this.send({
        type: 'subscribe',
        data: room,
        timestamp: Date.now()
      });
    }
  }


  /**
   * Subscribe to notifications room for a user
   */
  subscribeToNotifications(userId: string): void {
    if (!userId) return;
    this.currentUserId = userId;
    this.subscribe(`notifications_${userId}`);
  }

  /**
   * Subscribe to feed for new posts
   */
  subscribeToFeed(): void {
    this.subscribe('feed');
  }

  /**
   * Subscribe to a specific thread
   */
  subscribeToThread(threadId: string): void {
    if (threadId) {
      this.subscribe(`thread_${threadId}`);
    }
  }

  /**
   * Send typing indicator
   */
  sendTyping(room: string): void {
    if (!this.isConnected || !room) return;
    
    this.send({
      type: 'typing',
      data: { room },
      timestamp: Date.now()
    });
  }

  /**
   * Register a handler for a specific message type
   */
  on(type: WebSocketMessageType, handler: MessageHandler): () => void {
    if (!this.messageHandlers.has(type)) {
      this.messageHandlers.set(type, new Set());
    }
    
    this.messageHandlers.get(type)!.add(handler);
    
    // Return unsubscribe function
    return () => {
      this.off(type, handler);
    };
  }

  /**
   * Remove a handler for a specific message type
   */
  off(type: WebSocketMessageType, handler: MessageHandler): void {
    const handlers = this.messageHandlers.get(type);
    if (handlers) {
      handlers.delete(handler);
    }
  }

  /**
   * Emit message to all registered handlers
   */
  private emit(type: WebSocketMessageType, message: WebSocketMessage): void {
    const handlers = this.messageHandlers.get(type);
    if (handlers) {
      handlers.forEach(handler => {
        try {
          handler(message);
        } catch (error) {
          // `type` comes from the server's message payload, so it is stripped
          // of CR/LF before it reaches the console (CWE-117). `error` is kept
          // as an object so devtools still shows its stack.
          console.error("[WebSocket] Handler error for", sanitizeLog(type), error);
        }
      });
    }
  }

  /**
   * Check if connected
   */
  get connected(): boolean {
    return this.isConnected;
  }

  /**
   * Get list of subscribed rooms
   */
  get rooms(): string[] {
    return Array.from(this.subscribedRooms);
  }

  /**
   * Re-establish the connection if it is down and a session is available.
   *
   * Recovery entry point for the conditions that leave the socket permanently
   * dead: auth:expired tears it down (disconnect() closes the socket, drops the
   * room list and disables reconnection), and scheduleReconnect() gives up after
   * maxReconnectAttempts. A tab that slept through a deploy, or that outlived
   * one failed token refresh, therefore never received another realtime event —
   * including another user's profile update — until the page was reloaded.
   *
   * Deliberately bypasses the connect debounce and the give-up counter: this is
   * an explicit repair attempt, not a race.
   */
  ensureConnected(): void {
    if (!this.getToken() && !this.hasCookieSession()) return;
    if (this.isConnected || this.isConnecting) return;
    this.clearPendingConnect();
    this.clearConnectTimeout();
    this.lastConnectAttempt = 0;
    this.reconnectAttempts = 0;
    void this.connect();
  }

  /**
   * Disconnect from WebSocket server
   */
  disconnect(): void {
    this.stopPing();
    this.clearLivenessWatchdog();
    this.clearConnectTimeout();
    this.clearPendingConnect();
    
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    
    this.subscribedRooms.clear();
    this.roomRefCounts.clear();
    
    if (this.ws) {
      // Remove listeners before closing to prevent reconnection
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.onopen = null;
      
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close(1000, 'Client disconnect');
      }
      
      this.ws = null;
    }
    
    this.isConnected = false;
    this.isConnecting = false;
    this.reconnectAttempts = 0;
    this.lastConnectAttempt = 0;
    this.socketState = "closed";
    this.notifyConnectionState();
    
    console.log('[WebSocket] Disconnected by client');
  }
}

// Export singleton instance
export const wsService = new WebSocketService();
export default wsService;
