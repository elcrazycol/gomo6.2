import type { ConversationView, MessageView } from "@/components/messenger/types";
import { messengerApi } from "@/services/messengerApi";
import { clearRecentChats, evictRecentConversation } from "./recentChats";
import { clearEventCursors } from "./eventCursor";
import { writePinnedNoteIds } from "./notesIndex";
import { clearMessengerCache, deleteCachedMessages } from "@/utils/messengerCache";
import { __resetDeletedMessageJournalForTests } from "./deletedJournal";
import { __resetMessageScrollAnchorsForTests } from "@/components/messenger/core/messageScrollAnchors";
import { clearMessageScrollAnchor } from "@/components/messenger/core/messageScrollAnchors";
import { __resetDraftsForTests } from "@/components/messenger/core/drafts";
import { deleteOutbox, listOutbox, clearOutbox } from "@/components/messenger/core/outbox";
import { __resetE2EPeerKeyCacheForTests } from "./notesRuntime";
import { isGoneConversationError, resetDeleteExits } from "./messageHelpers";
import { getMessengerState, setMessengerState } from "./storeContext";

export const rt = {
  messageLoadGeneration: 0,
  loadMoreRequestGeneration: 0,
  conversationLoadGeneration: 0,
  initInFlight: null as Promise<void> | null,
  sessionGeneration: 0,
  currentOwnerId: null as string | null,
  conversationsInFlight: null as Promise<ConversationView[]> | null,
  conversationsLoadedAt: 0,
  outboxTimer: null as ReturnType<typeof setTimeout> | null,
  outboxFlushing: false,
  outboxListenersAttached: false,
  readThroughOwner: undefined as string | null | undefined,
  readFlushTimer: null as ReturnType<typeof setTimeout> | null,
};

// Bumped on logout/account switch: an in-flight init/load from the previous
// session must never write its rows into the next account's store.
// Freshness window for the conversation list: background syncs (reconnect,
// ShareSheet open, group-updated broadcasts) reuse the snapshot instead of
// refetching. Explicit user-driven reloads pass { force: true }.
export const CONVERSATIONS_TTL_MS = 30_000;

/** Test-only reset for the conversation-list TTL/single-flight (mirrors
 * __resetOutboxForTests): each test starts with a cold cache. */
export function __resetConversationCacheForTests(): void {
  rt.conversationsInFlight = null;
  rt.conversationsLoadedAt = 0;
}

/** The outbox retry loop (one timer, one in-flight flush). */
// ── Buffered older pages ─────────────────────────────────────────────────────
// Older pages are fetched ahead of the reader but are only written into
// `messages` at a quiet moment (see flushPendingOlderMessages). Inserting a
// page above the viewport shifts the content under the reader; on iOS the
// scroll compensation for that shift is deferred until the momentum ends, so
// the shift is visible for as long as the coast lasts.
export const pendingOlderPages = new Map<string, MessageView[]>();
/** Cap on the buffered runway (~two pages). */
export const MAX_PENDING_OLDER_MESSAGES = 100;

export function canApplyMessageLoad(ownerId: string | null, conversationId: string, generation: number): boolean {
  const state = getMessengerState();
  const selected = state.selectedConversationId;
  return generation === rt.messageLoadGeneration
    && state.me?.id === ownerId
    && (selected === null || selected === conversationId);
}

export function normalizeConversationUnread(conversation: ConversationView, selectedId: string | null): ConversationView {
  hydrateReadThrough(getMessengerState().me?.id ?? null);
  if (conversation.id === selectedId) return { ...conversation, unread_count: 0 };
  const readThrough = localReadThrough.get(conversation.id);
  if (readThrough && conversation.last_message_at && Date.parse(conversation.last_message_at) <= Date.parse(readThrough)) {
    const serverReadAt = conversation.last_read_at;
    const lastReadAt = serverReadAt && Date.parse(serverReadAt) > Date.parse(readThrough) ? serverReadAt : readThrough;
    return { ...conversation, unread_count: 0, last_read_at: lastReadAt };
  }
  return conversation;
}

/** The chat-list line a conversation shows after `messages` (the open chat's
 *  list, already chronological). Deleting the newest message must update the
 *  list in the same frame instead of waiting for the server broadcast. */
/**
 * A conversation the server no longer lets us read (deleted bot/account, left
 * group, removed member) must disappear locally instead of looping 403s and
 * showing a "failed to load" toast. Drops pending receipts/outbox entries for
 * it and clears the open chat if it was selected.
 */
export function dropGoneConversation(conversationId: string): void {
  const state = getMessengerState();
  const ownerId = state.me?.id ?? null;
  pendingDelivered.delete(conversationId);
  pendingReadLine.delete(conversationId);
  lastSentReadLine.delete(conversationId);
  lastFlushed.delivered.delete(conversationId);
  lastReceiptsLoad.delete(conversationId);
  localReadThrough.delete(conversationId);
  persistReadThrough();
  pendingOlderPages.delete(conversationId);
  clearMessageScrollAnchor(conversationId);
  writePinnedNoteIds(conversationId, []);
  evictRecentConversation(ownerId, conversationId);
  if (ownerId) {
    void deleteCachedMessages(ownerId, conversationId);
    void listOutbox(ownerId).then((entries) => {
      for (const entry of entries) {
        if (entry.conversationId === conversationId) void deleteOutbox(entry.key);
      }
    });
  }
  setMessengerState((s) => {
    const wasSelected = s.selectedConversationId === conversationId;
    const receipts = new Map(s.receipts);
    receipts.delete(conversationId);
    return {
      conversations: s.conversations.filter((c) => c.id !== conversationId),
      receipts,
      error: null,
      ...(wasSelected
        ? {
            selectedConversationId: null,
            messages: [],
            pinnedNotes: [],
            pinnedMessages: [],
            hasMoreMessages: false,
            isLoadingMore: false,
            isMessagesLoading: false,
          }
        : {}),
    };
  });
}

// ─── Batched delivered/read receipts ─────────────────────────────────────────
// Delivered receipts stay batched (a prefix marker: receiving the newest
// message implies every older one was delivered too). Read receipts use the
// Telegram-style "read line": the UI reports the NEWEST fully-visible message
// once per scroll/layout pass, the store debounces it and the backend marks
// the whole prefix up to it in a single request. Messages below the fold are
// never reported, so they stay unread — and a scroll burst costs one request,
// not one per message.

let flushTimer: ReturnType<typeof setInterval> | null = null;
type PendingReceipt = { messageId: string; sentAt?: string };
export const pendingDelivered = new Map<string, PendingReceipt>(); // convId → latest message
export const lastFlushed = {
  delivered: new Map<string, PendingReceipt>(),
};
// convId → newest read line reported by the UI but not yet sent.
export const pendingReadLine = new Map<string, PendingReceipt>();
// convId → newest read line already confirmed sent. Read state is monotonic:
// only a line NEWER than this ever fires a request.
export const lastSentReadLine = new Map<string, PendingReceipt>();
export const localReadThrough = new Map<string, string>(); // convId → newest locally read sent_at

// The local read line is persisted per account so a reload (or a server list
// response that crossed the last mark-read request) cannot resurrect an old
// unread marker for messages the reader already saw on this device. The server
// remains authoritative on other devices; this mirror only bridges the race on
// the device that produced the read line.
export const READ_THROUGH_STORAGE_KEY = "gomo6:messenger:read-through:v1";
type StoredReadThrough = { ownerId: string; byConversation: Record<string, string> };

export function readThroughStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function hydrateReadThrough(ownerId: string | null): void {
  if (rt.readThroughOwner === ownerId) return;
  rt.readThroughOwner = ownerId;
  localReadThrough.clear();
  const storage = readThroughStorage();
  if (!storage || !ownerId) return;
  try {
    const parsed = JSON.parse(storage.getItem(READ_THROUGH_STORAGE_KEY) ?? "null") as Partial<StoredReadThrough> | null;
    if (!parsed || parsed.ownerId !== ownerId || !parsed.byConversation || typeof parsed.byConversation !== "object") return;
    for (const [conversationId, sentAt] of Object.entries(parsed.byConversation)) {
      if (typeof sentAt === "string" && sentAt) localReadThrough.set(conversationId, sentAt);
    }
  } catch {
    // Corrupt / blocked storage: the in-memory map still works for this session.
  }
}

export function persistReadThrough(): void {
  const storage = readThroughStorage();
  const ownerId = rt.readThroughOwner ?? getMessengerState().me?.id ?? null;
  if (!storage || !ownerId) return;
  try {
    const byConversation: Record<string, string> = {};
    for (const [conversationId, sentAt] of localReadThrough) byConversation[conversationId] = sentAt;
    storage.setItem(READ_THROUGH_STORAGE_KEY, JSON.stringify({ ownerId, byConversation } satisfies StoredReadThrough));
  } catch {
    // Private mode / quota: persistence is best-effort.
  }
}

export const READ_FLUSH_DELAY_MS = 400;
/** A failed read line is retried (reading is monotonic, so it never goes back). */
export const READ_RETRY_DELAY_MS = 3000;

export function isLaterReceipt(candidate: PendingReceipt, current?: PendingReceipt): boolean {
  if (!current) return true;
  if (candidate.messageId === current.messageId) return false;
  const candidateTime = candidate.sentAt ? Date.parse(candidate.sentAt) : Number.NaN;
  const currentTime = current.sentAt ? Date.parse(current.sentAt) : Number.NaN;
  if (Number.isFinite(candidateTime) && Number.isFinite(currentTime) && candidateTime !== currentTime) {
    return candidateTime > currentTime;
  }
  // Message IDs are UUIDs, so lexical comparison is not chronological. When
  // no timestamp is available, the caller's latest observation wins.
  return true;
}

export function sameReceipt(left: PendingReceipt | undefined, right: PendingReceipt): boolean {
  return left?.messageId === right.messageId && left?.sentAt === right.sentAt;
}

export function startFlushTimer(): void {
  if (flushTimer) return;
  flushTimer = setInterval(flushPending, 2000);
}

export function flushPending(): void {
  if (pendingDelivered.size === 0) {
    if (flushTimer) { clearInterval(flushTimer); flushTimer = null; }
    return;
  }

  // Detach the batch before starting requests. A failed request can safely put
  // only its own newest receipt back into the queue instead of being erased by
  // a trailing clear().
  const deliveredBatch = [...pendingDelivered.entries()];
  pendingDelivered.clear();

  for (const [convId, receipt] of deliveredBatch) {
    if (!isLaterReceipt(receipt, lastFlushed.delivered.get(convId))) continue;
    lastFlushed.delivered.set(convId, receipt);
    messengerApi.markDelivered(convId, receipt.messageId).catch((error) => {
      if (isGoneConversationError(error)) return;
      if (sameReceipt(lastFlushed.delivered.get(convId), receipt)) {
        lastFlushed.delivered.delete(convId);
        if (!getMessengerState().conversations.some((c) => c.id === convId)) return;
        pendingDelivered.set(convId, receipt);
        startFlushTimer();
      }
    });
  }
}

/** Sleep until the earliest queued message is due; no queue, no timer. */
export function scheduleOutboxFlush(delayMs: number): void {
  if (rt.outboxTimer !== null) clearTimeout(rt.outboxTimer);
  rt.outboxTimer = setTimeout(() => {
    rt.outboxTimer = null;
    void getMessengerState().flushOutbox();
  }, Math.max(250, delayMs));
}

export async function armOutbox(): Promise<void> {
  if (rt.outboxTimer !== null) {
    clearTimeout(rt.outboxTimer);
    rt.outboxTimer = null;
  }
  const owner = getMessengerState().me?.id;
  if (!owner) return;
  const pending = await listOutbox(owner);
  const active = pending.filter((entry) => !entry.gaveUp);
  if (active.length === 0) return;
  // The queue is persisted, so earliest-due is the only clock we need.
  scheduleOutboxFlush(Math.min(...active.map((entry) => entry.nextAttemptAt)) - Date.now());
}

/** Flush on the signals that mean "the network is back" (once per session). */
export function attachOutboxListeners(): void {
  if (rt.outboxListenersAttached || typeof window === "undefined") return;
  rt.outboxListenersAttached = true;
  const flush = () => {
    void getMessengerState().flushOutbox();
  };
  window.addEventListener("online", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") flush();
  });
}

export function clearMessengerRuntimeState(): void {
  if (rt.outboxTimer !== null) { clearTimeout(rt.outboxTimer); rt.outboxTimer = null; }
  rt.outboxFlushing = false;
  if (flushTimer) { clearInterval(flushTimer); flushTimer = null; }
  if (rt.readFlushTimer) { clearTimeout(rt.readFlushTimer); rt.readFlushTimer = null; }
  pendingDelivered.clear();
  lastFlushed.delivered.clear();
  pendingReadLine.clear();
  lastSentReadLine.clear();
  lastReceiptsLoad.clear();
  __resetE2EPeerKeyCacheForTests();
  // Clear all typing timers
  for (const timer of typingTimers.values()) clearTimeout(timer);
  typingTimers.clear();
  clearEventCursors();
  localReadThrough.clear();
  rt.readThroughOwner = undefined;
  pendingOlderPages.clear();
  // A pending exit belongs to a row that is about to be unmounted with the rest.
  resetDeleteExits();
  // Decrypted message arrays must never outlive the session.
  clearRecentChats();
}

/** Synchronously drops in-memory messenger state and device-local messenger
 * caches for a logout/account switch. Never leaves one account's chats for the
 * next one; async IndexedDB wipes are kicked off as best-effort. */
export function clearMessengerDataSync(bumpSession = true): void {
  if (bumpSession) {
    rt.sessionGeneration += 1;
    rt.initInFlight = null;
  }
  rt.currentOwnerId = null;
  rt.messageLoadGeneration += 1;
  rt.loadMoreRequestGeneration += 1;
  rt.conversationLoadGeneration += 1;
  rt.conversationsInFlight = null;
  rt.conversationsLoadedAt = 0;
  clearMessengerRuntimeState();
  __resetDeletedMessageJournalForTests();
  __resetDraftsForTests();
  __resetMessageScrollAnchorsForTests();
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem("gomo6:deleted-messages:v1");
      localStorage.removeItem("gomo6:notes-pins:v1");
      localStorage.removeItem("gomo6:favorite-notes:v1");
      localStorage.removeItem("gomo6:messenger:read-through:v1");
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("gomo6:draft:")) localStorage.removeItem(key);
      }
    }
    if (typeof sessionStorage !== "undefined") {
      for (const key of Object.keys(sessionStorage)) {
        if (key.startsWith("gomo6:msg-anchor:")) sessionStorage.removeItem(key);
      }
    }
  } catch {
    // Storage may be unavailable; the in-memory wipe above already ran.
  }
  // Drop every queued send and cached message row for all owners — a shared
  // device must not keep the previous account's data in IndexedDB.
  void clearOutbox();
  void clearMessengerCache();
  setMessengerState({
    me: null,
    conversations: [],
    selectedConversationId: null,
    openingUnreadCount: 0,
    messages: [],
    pinnedNotes: [],
    pinnedMessages: [],
    receipts: new Map(),
    typingUsers: {},
    botDrafts: {},
    onlineUsers: new Set(),
    isInitialLoading: true,
    isMessagesLoading: false,
    isLoadingMore: false,
    hasMoreMessages: true,
    isSending: false,
    error: null,
  });
}

/** Full logout/account-switch wipe of messenger state and caches. */
export function resetMessengerSession(): void {
  clearMessengerDataSync(true);
}

/** Test-only teardown: stops timers/buffers and drops session tracking. */
export function  destroyMessenger(): void {
  rt.sessionGeneration += 1;
  rt.initInFlight = null;
  rt.currentOwnerId = null;
  void clearOutbox(getMessengerState().me?.id);
  clearMessengerRuntimeState();
}

export function queueMarkDelivered(conversationId: string, messageId: string, sentAt?: string): void {
  const receipt = { messageId, sentAt };
  const existing = pendingDelivered.get(conversationId);
  if (isLaterReceipt(receipt, existing)) pendingDelivered.set(conversationId, receipt);
  startFlushTimer();
}

export function queueMarkRead(conversationId: string, messageId: string, sentAt?: string): void {
  const receipt = { messageId, sentAt };
  hydrateReadThrough(getMessengerState().me?.id ?? null);
  // Keep only the newest read line. The backend marks the whole prefix up to
  // it, so older lines are subsumed — no reason to ever send them.
  const existing = pendingReadLine.get(conversationId);
  // This is called on EVERY scroll event (MessageList reports the visible
  // read line on every pass). When the line did not advance, nothing changed
  // — bail out before touching the store. An unconditional setState here used
  // to build a NEW conversation object per scroll event, which re-rendered
  // the whole chat (ChatView → renderMessage → MessageList) on every scroll.
  if (existing?.messageId === receipt.messageId) return;
  if (!isLaterReceipt(receipt, existing)) return;
  pendingReadLine.set(conversationId, receipt);
  let readThrough: string | undefined;
  if (sentAt) {
    const previous = localReadThrough.get(conversationId);
    if (!previous || Date.parse(sentAt) >= Date.parse(previous)) {
      localReadThrough.set(conversationId, sentAt);
      readThrough = sentAt;
      persistReadThrough();
    } else {
      readThrough = previous;
    }
  }
  // Reset the UI immediately — the conversation the user is looking at is
  // read from their perspective even before the server confirms. The server
  // recomputes the true unread_count from the read line on the next fetch.
  // Only write the store when unread_count actually flips, so the steady-state
  // scroll path (already read) costs zero store writes.
  const conv = getMessengerState().conversations.find((c) => c.id === conversationId);
  if (conv && (conv.unread_count ?? 0) > 0) {
    setMessengerState((s) => ({
      conversations: s.conversations.map((c) => {
        if (c.id !== conversationId) return c;
        const serverReadAt = c.last_read_at;
        const lastReadAt = readThrough && (!serverReadAt || Date.parse(readThrough) >= Date.parse(serverReadAt))
          ? readThrough
          : serverReadAt ?? null;
        return { ...c, unread_count: 0, last_read_at: lastReadAt };
      }),
    }));
  }
  scheduleReadFlush();
}

/**
 * Apply the newest queued read line right now instead of waiting for the
 * debounce. The chat calls this when it is being torn down, hidden or unloaded:
 * a reader who has already seen the messages must never leave the chat unread.
 */
export function flushReadReceipts(): void {
  flushPendingReads();
}

export function scheduleReadFlush(delay = READ_FLUSH_DELAY_MS): void {
  if (rt.readFlushTimer) clearTimeout(rt.readFlushTimer);
  rt.readFlushTimer = setTimeout(flushPendingReads, delay);
}

export function flushPendingReads(): void {
  if (rt.readFlushTimer) {
    clearTimeout(rt.readFlushTimer);
    rt.readFlushTimer = null;
  }
  if (pendingReadLine.size === 0) return;

  // Detach the batch before sending. Only lines NEWER than the last confirmed
  // one are worth a request (scrolling up must never re-mark anything).
  const batch = [...pendingReadLine.entries()];
  pendingReadLine.clear();

  for (const [convId, receipt] of batch) {
    if (!isLaterReceipt(receipt, lastSentReadLine.get(convId))) continue;
    lastSentReadLine.set(convId, receipt);
    messengerApi.markRead(convId, receipt.messageId).catch((error) => {
      // Drop the confirmed marker so the next attempt is allowed…
      const newestAttempt = sameReceipt(lastSentReadLine.get(convId), receipt);
      if (newestAttempt) lastSentReadLine.delete(convId);
      if (isGoneConversationError(error)) return;
      if (!getMessengerState().conversations.some((c) => c.id === convId)) return;
      // A newer line was already sent (or queued) while this one was in flight
      // — it supersedes this receipt; never let a stale failure resurrect it or
      // postpone the newer line's flush.
      if (!newestAttempt) return;
      // …and put the line back, so a failed request cannot leave a chat unread
      // until the reader happens to scroll again. A newer line queued in the
      // meantime subsumes this one (the marker is monotonic).
      const pending = pendingReadLine.get(convId);
      if (pending && isLaterReceipt(pending, receipt)) return;
      pendingReadLine.set(convId, receipt);
      scheduleReadFlush(READ_RETRY_DELAY_MS);
    });
  }
}

// ─── Typing indicator auto-clear ────────────────────────────────────────────
export const TYPING_TIMEOUT_MS = 5000;
export const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
export const lastReceiptsLoad = new Map<string, number>(); // convId → timestamp
export const RECEIPTS_COOLDOWN_MS = 3000;

// A failed/retried receipt must still leave the page reliably. `keepalive` is
// set on the request itself; pagehide also starts the final pending attempt.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    flushPending();
    flushPendingReads();
  });
  window.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushPending();
      flushPendingReads();
    }
  });
}

