// Centralized event manager for notifications and messenger real-time updates.
// Owns WebSocket subscription lifecycle, reconnection recovery, and polling fallback.

import { wsService, type WebSocketMessage, type WebSocketMessageType } from "./websocket";

type MessageHandler = (message: WebSocketMessage) => void;

class EventManager {
  private initialized = false;
  private userId: string | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private handlers: Map<WebSocketMessageType, Set<MessageHandler>> = new Map();
  private subscribedConversations: Set<string> = new Set();
  private disconnectTimestamp: number | null = null;
  private lastSyncTime: number = 0;
  private wsUnsubs: (() => void)[] = [];

  // Store callbacks
  private onNotificationCountUpdate: ((count: number) => void) | null = null;
  private onMessengerCountUpdate: ((conversations: Array<{ id: string; unread_count: number }>) => void) | null = null;
  private onMessengerReconnect: (() => void) | null = null;

  get connected(): boolean {
    return wsService.connected;
  }

  init(userId: string): void {
    if (this.initialized && this.userId === userId) return;
    if (this.initialized) this.cleanup();

    this.userId = userId;
    this.initialized = true;
    this.lastSyncTime = Date.now();

    // Listen for WS lifecycle events
    this.wsUnsubs.push(
      wsService.on("connected", this.handleConnected),
      wsService.on("disconnected", this.handleDisconnected),
    );

    // Bridge wsService events to eventManager handlers. These bridges are
    // owned by the manager (not by the consumers): cleanup() must re-create
    // them on the next session while consumers keep their registrations.
    const forward = (type: WebSocketMessageType) => (msg: WebSocketMessage) => {
      this.emitToHandlers(type, msg);
    };
    this.wsUnsubs.push(
      wsService.on("new_notification", forward("new_notification")),
      wsService.on("progress_updated", forward("progress_updated")),
      wsService.on("connected", forward("connected")),
      wsService.on("disconnected", forward("disconnected")),
    );

    // Subscribe to user-level notification room
    wsService.subscribeToNotifications(userId);
  }

  cleanup(): void {
    this.stopPolling();

    for (const unsub of this.wsUnsubs) unsub();
    this.wsUnsubs = [];

    if (this.userId) {
      wsService.unsubscribe(`notifications_${this.userId}`);
    }

    for (const convId of this.subscribedConversations) {
      wsService.unsubscribe(`chat_${convId}`);
    }

    // Do NOT clear `handlers` here: they are owned by mounted components and
    // stores (useQuests/useDailyQuests/useActivityPass/useTrophies/overlay/
    // notification store). Clearing them on auth/layout transitions silently
    // stopped realtime updates for subscriptions that survived the transition;
    // each consumer removes its own handler in its effect cleanup.
    this.subscribedConversations.clear();
    this.onNotificationCountUpdate = null;
    this.onMessengerCountUpdate = null;
    this.onMessengerReconnect = null;
    this.userId = null;
    this.initialized = false;
    this.disconnectTimestamp = null;
  }

  // ── Subscription management ────────────────────────────────────────────────

  subscribeConversation(convId: string): void {
    if (!this.initialized || this.subscribedConversations.has(convId)) return;
    this.subscribedConversations.add(convId);
    wsService.subscribe(`chat_${convId}`);
  }

  unsubscribeConversation(convId: string): void {
    if (!this.initialized || !this.subscribedConversations.has(convId)) return;
    this.subscribedConversations.delete(convId);
    wsService.unsubscribe(`chat_${convId}`);
  }

  // ── Handler registration ───────────────────────────────────────────────────

  on(type: WebSocketMessageType, handler: MessageHandler): () => void {
    if (!this.handlers.has(type)) {
      this.handlers.set(type, new Set());
    }
    this.handlers.get(type)!.add(handler);
    return () => this.off(type, handler);
  }

  off(type: WebSocketMessageType, handler: MessageHandler): void {
    this.handlers.get(type)?.delete(handler);
  }

  private emitToHandlers(type: WebSocketMessageType, message: WebSocketMessage): void {
    const handlers = this.handlers.get(type);
    if (!handlers) return;
    for (const handler of [...handlers]) {
      try {
        handler(message);
      } catch (error) {
        console.error("[EventManager] Handler error for", type, error);
      }
    }
  }

  // ── Store callbacks ────────────────────────────────────────────────────────

  setNotificationCallbacks(opts: {
    onCountUpdate?: (count: number) => void;
  }): void {
    if (opts.onCountUpdate) this.onNotificationCountUpdate = opts.onCountUpdate;
  }

  setMessengerCallbacks(opts: {
    onCountUpdate?: (conversations: Array<{ id: string; unread_count: number }>) => void;
    onReconnect?: () => void;
  }): void {
    if (opts.onCountUpdate) this.onMessengerCountUpdate = opts.onCountUpdate;
    if (opts.onReconnect) this.onMessengerReconnect = opts.onReconnect;
  }

  // ── Initial sync trigger ───────────────────────────────────────────────────
  // Call AFTER all stores have registered their callbacks.

  startSync(): void {
    void this.syncAll(false);
  }

  // ── Internal: WS lifecycle ────────────────────────────────────────────────

  private handleDisconnected = (): void => {
    this.disconnectTimestamp ??= Date.now();
    this.startPolling();
  };

  private handleConnected = (): void => {
    this.stopPolling();

    // Resubscribe conversation rooms
    for (const convId of this.subscribedConversations) {
      wsService.subscribe(`chat_${convId}`);
    }

    // Re-subscribe notification room
    if (this.userId) {
      wsService.subscribeToNotifications(this.userId);
    }

    // Recovery: refetch missed data. Every reconnect is forced so a short
    // drop does not leave the 15s unread TTL skipping the missed badge update
    // or the notification list stale.
    void this.syncAll(true).then(() => {
      // The current conversation is refreshed after the connection is restored.
      // The API has no event cursor yet, so this full active-chat fetch is the
      // authoritative gap recovery path and avoids inventing a client cursor.
      this.onMessengerReconnect?.();
    });
    this.disconnectTimestamp = null;
  };

  // ── Internal: Sync ─────────────────────────────────────────────────────────

  private syncInFlight: Promise<void> | null = null;
  private syncNeedsForce = false;

  private async syncAll(force = false): Promise<void> {
    if (force) this.syncNeedsForce = true;
    if (this.syncInFlight) return this.syncInFlight;

    this.syncInFlight = (async () => {
      try {
        do {
          const runForce = this.syncNeedsForce;
          this.syncNeedsForce = false;
          await this.doSync(runForce);
        } while (this.syncNeedsForce);
      } finally {
        this.syncInFlight = null;
      }
    })();
    return this.syncInFlight;
  }

  private async doSync(force: boolean): Promise<void> {
    this.lastSyncTime = Date.now();

    try {
      // Single source of truth for the badge and list: the notification store
      // owns the requests (in-flight dedupe + 15s TTL), so the bell's own init
      // fetch and this sync never hit the network twice. Dynamic import: the
      // store already imports this manager statically, so a static import back
      // would be a module cycle.
      const { useNotificationStore } = await import("../stores/notificationStore");
      await useNotificationStore.getState().syncFromServer(force);
    } catch {
      // Silent
    }

    try {
      // TTL-guarded inside the store: right after init (or a recent sync) this
      // reuses the snapshot instead of refetching, but the count callback
      // still fires so badges stay correct. A reconnect forces a fresh read
      // so conversations created/read while the socket was down land at once.
      const { useMessengerStore } = await import("../stores/messengerStore");
      const convs = await useMessengerStore
        .getState()
        .loadConversations(force ? { force: true } : undefined);
      this.onMessengerCountUpdate?.(convs);
    } catch {
      // Silent
    }

    if (!wsService.connected) {
      this.startPolling();
    }
  }

  // ── Internal: Polling fallback ─────────────────────────────────────────────

  private startPolling(): void {
    if (this.pollTimer) return;
    this.schedulePoll();
  }

  private schedulePoll(): void {
    this.pollTimer = setTimeout(async () => {
      if (wsService.connected) {
        this.stopPolling();
        return;
      }
      await this.syncAll(false);
      this.schedulePoll();
    }, 30000);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }
}

export const eventManager = new EventManager();
