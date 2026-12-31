import type {
  Attachment,
  BotDraft,
  ConversationView,
  MessageView,
  ReceiptRow,
  TypingUser,
} from "@/components/messenger/types";
import type { NotesMeta } from "@/utils/notesCrypto";

/** The realtime delta a peer's reaction arrives as. */
export type ReactionEvent = {
  message_id: string;
  conversation_id?: string;
  emoji: string;
  user_id: string;
  username: string;
  action: "add" | "remove";
};

export type MessengerStore = {
  // ── Data ──────────────────────────────────────────────────────────────
  me: { id: string; username: string } | null;
  conversations: ConversationView[];
  selectedConversationId: string | null;
  openingUnreadCount: number;
  messages: MessageView[];
  /** Pinned notes that are beyond the loaded page, hydrated by id. The pinned
   *  strip renders these plus the pinned items already in `messages`. */
  pinnedNotes: MessageView[];
  /** Pinned messages of the open regular/group conversation (multi-pin),
   *  newest pin first. Notes keep their own device-local pin index. */
  pinnedMessages: MessageView[];
  receipts: Map<string, ReceiptRow[]>; // conversation_id → receipts
  typingUsers: Record<string, TypingUser>; // user_id → typing info
  /** Ephemeral streaming drafts of 1:1 bot chats, keyed by conversation id. */
  botDrafts: Record<string, BotDraft>;
  onlineUsers: Set<string>;

  // ── UI state ──────────────────────────────────────────────────────────
  isInitialLoading: boolean;
  isMessagesLoading: boolean;
  isLoadingMore: boolean;
  hasMoreMessages: boolean;
  isSending: boolean;
  error: string | null;

  // ── Computed helpers ──────────────────────────────────────────────────
  selectedConversation: () => ConversationView | null;
  totalUnread: () => number;

  // ── Actions (API) ─────────────────────────────────────────────────────
  init: () => Promise<void>;
  loadConversations: (opts?: { force?: boolean }) => Promise<ConversationView[]>;
  ensureConversation: (conversationId: string) => Promise<void>;
  loadMessages: (conversationId: string) => Promise<void>;
  /** Warms the in-memory LRU for a chat the user is about to open (hover/focus
   *  on a conversation row). Reads IndexedDB, decrypts opaque payloads and
   *  stops there — no network request until the chat is actually opened. */
  prefetchConversation: (conversationId: string) => Promise<void>;
  syncMessages: (conversationId: string) => Promise<void>;
  /** Fetches the previous page. With `{ postpone: true }` the page is buffered
   *  instead of inserted — the caller decides when it is safe to show it. */
  loadMoreMessages: (conversationId: string, options?: { postpone?: boolean }) => Promise<void>;
  /** Inserts a buffered page. Call only while the scroller is at rest. */
  flushPendingOlderMessages: (conversationId: string) => boolean;
  /** Sends a message. When `conversationId` is omitted the currently open
   *  conversation is used; the explicit override lets the share sheet send
   *  into a chat without opening the messenger. */
  sendMessage: (
    content: string,
    clientId: string,
    parentMessageId?: string,
    attachments?: Attachment[],
    conversationId?: string,
    options?: { type?: import("@/components/messenger/types").MessageType; payload?: Record<string, unknown> },
  ) => Promise<string>;
  /**
   * Inserts a local-only bubble before its files are uploaded (the staged-send
   * flow). No network and no outbox yet: the bubble carries local preview URLs
   * and per-file progress, and `sendMessage` takes over once the uploads end.
   */
  insertPendingMessage: (params: {
    conversationId: string;
    clientId: string;
    content: string;
    attachments: Attachment[];
    parentMessageId?: string;
  }) => void;
  /** Updates one attachment's byte progress in the optimistic bubble. */
  updateAttachmentProgress: (conversationId: string, clientId: string, index: number, percent: number) => void;
  /** Turns the optimistic bubble into the failed state (tap-to-retry). */
  failPendingMessage: (conversationId: string, clientId: string) => void;
  /** Retries every queued message of the signed-in account, oldest first. */
  flushOutbox: () => Promise<void>;
  /** Forwards `messageIds` from one conversation into target conversations.
   * Resolves with the forwarded copies created in the target. */
  forwardMessages: (
    sourceConversationId: string,
    targetConversationId: string,
    messageIds: string[],
  ) => Promise<MessageView[]>;
  editMessage: (messageId: string, content: string) => Promise<void>;
  deleteMessage: (messageId: string) => Promise<void>;
  /** Drops a row whose delete exit has finished (see `core/deleteAnimation`). */
  finalizeDeletedMessage: (conversationId: string, messageId: string) => void;
  markRead: (messageId: string) => Promise<void>;
  markDelivered: (messageId: string) => Promise<void>;
  createConversation: (userId: string) => Promise<string | null>;
  ensureNotesConversation: () => Promise<string | null>;
  /** Deletes the conversation for every member (gone from both sides). */
  deleteConversation: (conversationId: string) => Promise<boolean>;
  /** Removes all messages of a conversation but keeps the chat row (empty). */
  clearConversationHistory: (conversationId: string) => Promise<boolean>;
  togglePin: (messageId: string) => Promise<void>;
  /** Loads the authoritative pinned list of a conversation (newest pin first). */
  loadPinnedMessages: (conversationId: string) => Promise<void>;
  /** Toggles my reaction on a message: optimistic chips, then the server's list. */
  toggleReaction: (messageId: string, emoji: string) => Promise<void>;
  /** Folds a peer's reaction delta from the realtime hub into the open chat. */
  applyReactionEvent: (event: ReactionEvent) => void;
  /** The reader played an incoming voice note: drops its "unheard" dot. */
  markVoiceListened: (messageId: string) => Promise<void>;
  /** A peer played a note (realtime): the sender's dot disappears too. */
  applyVoiceListenedEvent: (event: { message_id: string; user_id: string }) => void;
  /** Updates a note's encrypted metadata (pin / reaction tags) and syncs it. */
  setNotesMeta: (messageId: string, meta: NotesMeta) => Promise<void>;
  /** Flips the pin flag of a note. */
  toggleNotesPin: (messageId: string) => Promise<void>;
  /** Toggles an emoji reaction (= tag) on a note, stored in encrypted meta. */
  toggleNotesReaction: (messageId: string, emoji: string) => Promise<void>;
  /** Re-encrypts notes previously encrypted with `previousRawKey` under the
   *  active device key. Returns how many notes were migrated and how many
   *  still cannot be decrypted with either key. */
  reencryptNotesWithActiveKey: (
    conversationId: string,
    previousRawKey: string,
  ) => Promise<{ migrated: number; stillLocked: number }>;
  /** Rehydrates the notes pinned strip (ids beyond the loaded page). */
  loadPinnedNotes: (conversationId: string) => Promise<void>;
  /** Mirrors a favorited post/thread into the notes chat as a note. Best-effort
   *  (issue #509); returns the note id, or null on failure. Never disturbs the
   *  currently open chat and never depends on `me` being loaded. */
  createFavoriteNote: (content: string, meta: NotesMeta) => Promise<string | null>;
  /** Removes the note mirroring an unfavorited item, matched by its decrypted
   *  content. Best-effort; never creates a notes chat just to delete. */
  deleteFavoriteNote: (content: string) => Promise<void>;
  loadReceipts: (conversationId: string) => Promise<void>;
  /** Applies a realtime read_receipt event in O(1) without a GET /receipts round-trip. */
  applyReadReceiptEvent: (event: { conversation_id: string; user_id: string; message_id: string; read_at?: string }) => void;
  /** Applies a realtime delivery_receipt event in O(1) without a GET /receipts round-trip. */
  applyDeliveryReceiptEvent: (event: { conversation_id: string; user_id: string; message_id: string; delivered_at?: string }) => void;

  /** Applies a realtime conversation_updated event (encryption switch or a
   *  deleted/edited last message changing the chat-list preview). */
  applyConversationUpdatedEvent: (event: { conversation_id: string; encryption_mode?: string; preview_changed?: boolean; pins_changed?: boolean }) => void;

  // ── Actions (local) ───────────────────────────────────────────────────
  selectConversation: (id: string | null) => void;
  setError: (error: string | null) => void;
  addMessage: (message: MessageView) => void;
  updateMessage: (id: string, updates: Partial<MessageView>) => void;
  removeMessage: (id: string) => void;
  setTyping: (userId: string, username: string, isTyping: boolean, conversationId?: string) => void;
  /** Upserts an ephemeral bot draft (streaming reply) for a 1:1 chat. */
  setBotDraft: (draft: BotDraft) => void;
  /** Clears the active draft of a conversation (final message / «Стоп»). */
  clearBotDraft: (conversationId: string, draftId?: string) => void;
  /** Live presence for a 1:1 conversation partner: updates onlineUsers and
   * patches the matching conversation's other_is_online / other_last_seen_at
   * so the sidebar dot and the chat header react instantly. */
  setUserPresence: (userId: string, online: boolean, lastSeen?: string | null) => void;
  updateConversationFromWs: (convId: string, updates: Partial<ConversationView>, incrementUnread?: boolean) => void;
  /** Optimistic local mute state for a conversation (server is updated by the
   *  caller through messengerApi.setMuted). */
  setConversationMuted: (conversationId: string, muted: boolean) => void;
  /** Pins or unpins a chat in the caller's list (optimistic; max 3). */
  setConversationPinned: (conversationId: string, pinned: boolean) => Promise<boolean>;
  /** Optimistic block flag: flips the composer to the unblock panel (or back)
   *  the moment the block API answers, without waiting for a list refetch. */
  setConversationBlockedByMe: (conversationId: string, blocked: boolean) => void;
  /** The peer blocked me: an open chat empties itself, its local cache and
   *  its outbox are dropped. Local only — the server already stopped serving
   *  the history. */
  applyPeerBlocked: (conversationId: string) => void;
};
