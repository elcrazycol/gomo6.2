import { create } from "zustand";
import { toast } from "sonner";
import type {
  Attachment,
  ConversationView,
  MessageView,
  MessageType,
  ReactionSummary,
  ReactionUser,
  ReceiptRow,
} from "@/components/messenger/types";
import { applyReaction, MAX_MY_REACTIONS, noteReactionUsed, replaceChips } from "@/components/messenger/reactions";
import { messengerApi } from "@/services/messengerApi";
export { __resetRecentMessagesForTests } from "./messenger/recentChats";
import {
  clearRecentChats,
  evictRecentConversation,
  hasAttemptedPrefetch,
  markPrefetchAttempted,
  readRecentMessages,
  rememberRecentMessages,
} from "./messenger/recentChats";
import {
  forgetFavoriteNoteId,
  readFavoriteNoteId,
  readPinnedNoteIds,
  rememberFavoriteNoteId,
  setNotePinnedLocally,
  syncNotesPinIndex,
  writePinnedNoteIds,
} from "./messenger/notesIndex";
import {
  __resetDeletedMessageJournalForTests,
  consumeCancelledSend,
  deletedJournal,
  isMessageDeleted,
  hasCancelledSend,
  markSendCancelled,
  rememberDeletedMessage,
  withoutDeletedMessages,
} from "./messenger/deletedJournal";
export {
  __resetDeletedMessageJournalForTests,
  isMessageDeleted,
  isSendCancelled,
  useDeletedMessagesVersion,
} from "./messenger/deletedJournal";
import { clearEventCursors, getLatestEventId, rememberLatestEventId } from "./messenger/eventCursor";
import { clearMessageScrollAnchor, __resetMessageScrollAnchorsForTests } from "@/components/messenger/core/messageScrollAnchors";
import { __resetDraftsForTests } from "@/components/messenger/core/drafts";
import { serializeSend } from "./messenger/sendQueue";
import type { MessengerStore } from "./messenger/storeTypes";
export type { MessengerStore, ReactionEvent } from "./messenger/storeTypes";
import { eventManager } from "@/services/eventManager";
import { clearMessengerCache, deleteCachedMessages, loadCachedMessages, saveCachedMessages } from "@/utils/messengerCache";
import {
  decryptNote,
  decryptNoteWithRawKey,
  decryptNotesMeta,
  decryptNotesMetaWithRawKey,
  encryptNote,
  encryptNotesMeta,
  hasNotesKey,
  NOTES_LOCKED,
  NOTES_MARKER_PREFIX,
} from "@/utils/notesCrypto";
import {
  decryptE2EMessage,
  E2E_LOCKED,
  encryptE2EMessage,
  ensureE2EDevice,
  parseE2EEnvelope,
} from "@/utils/messengerCrypto";
import type { NotesMeta } from "@/utils/notesCrypto";
import { messengerPlainPreview, messengerTextToPlain, stripDanglingTagFragment } from "@/components/messenger/messengerRichTextUtils";
import { parseRichMessageContent, richMessagePlainText } from "@/components/messenger/core/richMessage";
import { attachmentPreviewText } from "@/components/messenger/attachmentPreview";
import { appendMessages, mergeMessages, prependOlder, sortBySentAt } from "@/components/messenger/core/messageModel";
import { deleteExitDuration } from "@/components/messenger/core/deleteAnimation";
import { releaseStagedBatch } from "@/components/messenger/stagedSendRegistry";
import {
  deleteOutbox,
  isPermanentSendError,
  listOutbox,
  outboxKey,
  outboxRetryDelay,
  putOutbox,
  clearOutbox,
  OUTBOX_LEASE_MS,
  OUTBOX_MAX_ATTEMPTS,
  type OutboxEntry,
} from "@/components/messenger/core/outbox";


let messageLoadGeneration = 0;
let loadMoreRequestGeneration = 0;
let conversationLoadGeneration = 0;
let initInFlight: Promise<void> | null = null;
// Bumped on logout/account switch: an in-flight init/load from the previous
// session must never write its rows into the next account's store.
let sessionGeneration = 0;
let currentOwnerId: string | null = null;
// Freshness window for the conversation list: background syncs (reconnect,
// ShareSheet open, group-updated broadcasts) reuse the snapshot instead of
// refetching. Explicit user-driven reloads pass { force: true }.
const CONVERSATIONS_TTL_MS = 30_000;
let conversationsInFlight: Promise<ConversationView[]> | null = null;
let conversationsLoadedAt = 0;

/** Test-only reset for the conversation-list TTL/single-flight (mirrors
 * __resetOutboxForTests): each test starts with a cold cache. */
export function __resetConversationCacheForTests(): void {
  conversationsInFlight = null;
  conversationsLoadedAt = 0;
}

/** The outbox retry loop (one timer, one in-flight flush). */
let outboxTimer: ReturnType<typeof setTimeout> | null = null;
let outboxFlushing = false;
let outboxListenersAttached = false;
// ── Buffered older pages ─────────────────────────────────────────────────────
// Older pages are fetched ahead of the reader but are only written into
// `messages` at a quiet moment (see flushPendingOlderMessages). Inserting a
// page above the viewport shifts the content under the reader; on iOS the
// scroll compensation for that shift is deferred until the momentum ends, so
// the shift is visible for as long as the coast lasts.
const pendingOlderPages = new Map<string, MessageView[]>();
/** Cap on the buffered runway (~two pages). */
const MAX_PENDING_OLDER_MESSAGES = 100;

function persistMessages(ownerId: string | null, conversationId: string, messages: MessageView[]): void {
  if (!ownerId) return;
  void saveCachedMessages(ownerId, conversationId, messages);
}

/**
 * Best-effort removal of a row the server created after the reader had already
 * deleted its pending bubble. The local journal keeps it out of this device
 * either way; the delete makes the peer's copy disappear too.
 */
async function discardSentMessage(conversationId: string, messageId: string, outboxEntryKey: string): Promise<void> {
  await deleteOutbox(outboxEntryKey);
  try {
    await messengerApi.deleteMessage(conversationId, messageId);
    rememberDeletedMessage(messageId);
  } catch {
    // A failed cleanup only leaves a row this device never shows.
  }
}

// ─── Delete exit (the row stays mounted while it crumbles) ──────────────────
// The store owns the removal timing: the bubble must be able to play its exit
// (see components/messenger/core/deleteAnimation.ts) before the row is dropped.
// One timer per message, keyed by id, cleared on failure and on teardown.
const deleteExits = new Map<string, { conversationId: string; timer: number }>();

function scheduleDeleteFinalize(conversationId: string, messageId: string): void {
  const existing = deleteExits.get(messageId);
  if (existing) clearTimeout(existing.timer);
  const delay = deleteExitDuration();
  const timer = window.setTimeout(() => {
    deleteExits.delete(messageId);
    useMessengerStore.getState().finalizeDeletedMessage(conversationId, messageId);
  }, delay);
  deleteExits.set(messageId, { conversationId, timer });
}

function cancelDeleteFinalize(messageId: string): void {
  const existing = deleteExits.get(messageId);
  if (!existing) return;
  clearTimeout(existing.timer);
  deleteExits.delete(messageId);
}

/**
 * Marks a message as exiting: it stays in `messages` for the animation, but
 * every other surface (chat-list line, pin, cache) already treats it as gone.
 */
function markMessageDeleting(conversationId: string, messageId: string): void {
  useMessengerStore.setState((s) => {
    if (s.selectedConversationId !== conversationId) return s;
    const target = s.messages.find((m) => m.id === messageId);
    if (!target || target.deleting) return s;
    const messages = s.messages.map((m) => (m.id === messageId ? { ...m, deleting: true } : m));
    const survivors = messages.filter((m) => m.id !== messageId);
    // The cache is written from the survivors: a reload must never replay the
    // exit of a message the server no longer has.
    cacheCurrentMessages(s.me?.id ?? null, conversationId, survivors);
    const pinnedMessages = s.pinnedMessages.filter((m) => m.id !== messageId);
    return {
      messages,
      pinnedNotes: s.pinnedNotes.filter((m) => m.id !== messageId),
      pinnedMessages,
      conversations: s.conversations.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              ...previewAfterRemoval(survivors),
              pinned_message_id: c.pinned_message_id === messageId
                ? (pinnedMessages[0]?.id ?? null)
                : c.pinned_message_id,
            }
          : c,
      ),
    };
  });
}


// ─── Notes (client-side E2E self-chat) helpers ───────────────────────────────

function notesConversationExists(conversationId: string | null | undefined): boolean {
  if (!conversationId) return false;
  return useMessengerStore.getState().conversations.some((c) => c.id === conversationId && c.is_notes);
}

function e2eConversationExists(conversationId: string | null | undefined): boolean {
  if (!conversationId) return false;
  return useMessengerStore.getState().conversations.some(
    (c) => c.id === conversationId && c.encryption_mode === "e2e" && !c.is_notes,
  );
}

function opaqueConversationExists(conversationId: string | null | undefined): boolean {
  return notesConversationExists(conversationId) || e2eConversationExists(conversationId);
}

// Peer public-key cache for E2E 1:1 chats (user id → public JWK). Fetched
// lazily from the key directory; entries are small and safe to keep in memory.
const e2ePeerKeyCache = new Map<string, JsonWebKey>();

async function getE2EPeerKey(userId: string): Promise<JsonWebKey | null> {
  const cached = e2ePeerKeyCache.get(userId);
  if (cached) return cached;
  try {
    const keys = await messengerApi.getUserKeys(userId);
    const jwk = keys.length > 0 ? (JSON.parse(keys[0].public_key) as JsonWebKey) : null;
    if (jwk) e2ePeerKeyCache.set(userId, jwk);
    return jwk;
  } catch {
    return null;
  }
}

export function __resetE2EPeerKeyCacheForTests(): void {
  e2ePeerKeyCache.clear();
}

// Decrypts a batch of messages for an E2E 1:1 conversation. The peer key comes
// from the key directory; without it (or without a local device identity) the
// message shows the locked placeholder instead of opaque ciphertext.
async function decryptE2EMessages(conversationId: string, messages: MessageView[]): Promise<MessageView[]> {
  if (!e2eConversationExists(conversationId) || messages.length === 0) return messages;
  const conv = useMessengerStore.getState().conversations.find((c) => c.id === conversationId);
  const peerId = conv?.other_user_id;
  if (!peerId) return messages;
  const peerKey = await getE2EPeerKey(peerId);
  if (!peerKey) {
    return messages.map((m) =>
      m.content && !m.is_deleted && parseE2EEnvelope(m.content) ? { ...m, content: E2E_LOCKED } : m,
    );
  }
  return Promise.all(
    messages.map(async (message) => {
      if (!message.content || message.is_deleted || !parseE2EEnvelope(message.content)) return message;
      const decrypted = await decryptE2EMessage(message.content, peerKey, conversationId, message.sender_user_id);
      if (decrypted === null) {
        if (message.content !== E2E_LOCKED) return { ...message, content: E2E_LOCKED };
        return message;
      }
      return { ...message, content: decrypted };
    }),
  );
}

function notesReactionsToChips(
  reactions: string[] | undefined,
  viewer: { id: string; username: string } | null,
): ReactionSummary[] {
  if (!reactions || reactions.length === 0) return [];
  const viewerId = viewer?.id ?? "";
  return reactions.map((emoji) => ({
    emoji,
    count: 1,
    mine: Boolean(viewerId),
    users: viewerId ? [{ id: viewerId, username: viewer?.username ?? "" }] : [],
  }));
}

// Decrypts a batch of messages for the notes conversation. The store only ever
// holds readable plaintext; the IndexedDB cache keeps what the server stores.
// Notes metadata (pin / emoji reaction tags) is decrypted alongside the body;
// reaction tags are also mirrored into `reactions` so the shared reaction
// bar/chips UI renders them exactly like chat reactions.
async function decryptNotesMessages(conversationId: string, messages: MessageView[]): Promise<MessageView[]> {
  if (!notesConversationExists(conversationId) || messages.length === 0) return messages;
  const viewer = useMessengerStore.getState().me;
  return Promise.all(
    messages.map(async (message) => {
      let next: MessageView = message;
      if (message.content && !message.is_deleted) {
        const decrypted = await decryptNote(message.content, conversationId);
        if (decrypted === null) {
          if (message.content !== NOTES_LOCKED) next = { ...next, content: NOTES_LOCKED };
        } else {
          next = { ...next, content: decrypted };
        }
      }
      let reactions: string[] = [];
      let pinned = false;
      if (message.notes_meta) {
        const meta = await decryptNotesMeta(message.notes_meta, conversationId);
        if (meta) {
          reactions = meta.reactions ?? [];
          pinned = Boolean(meta.pinned);
        }
      }
      next = {
        ...next,
        notesPinned: pinned,
        notesReactions: reactions,
        reactions: notesReactionsToChips(reactions, viewer),
      };
      return next;
    }),
  );
}

// The server computes previews by truncating the raw wire content (BBCode +
// [e:…] tokens) to 80 chars. Strip the markup so the conversation list shows
// readable plain text — a truncated preview may also end mid-tag, which
// messengerTextToPlain's dangling-fragment strip handles. Emoji tokens are
// dropped WITHOUT the ◆ placeholder (a one-line list preview must not fill
// with diamonds); special-message markers (__GIFT__/__SHARE__) are kept
// verbatim so the list can decorate them with their real labels/names.
function sanitizeServerPreview(preview: string | null | undefined): string {
  if (!preview) return "";
  const richDoc = parseRichMessageContent(preview);
  const base = richDoc
    ? richMessagePlainText(richDoc)
    : messengerTextToPlain(stripDanglingTagFragment(preview));
  return base
    .replace(/◆/g, "")
    .replace(/[ \t]+/g, " ")
    .trim()
    .slice(0, 80);
}

// Decrypts conversation previews. Notes and E2E 1:1 conversations carry
// opaque client ciphertext that the server passes through verbatim, so the
// device decrypts them locally.
async function decryptNotesPreviews(conversations: ConversationView[]): Promise<ConversationView[]> {
  return Promise.all(
    conversations.map(async (c) => {
      if (c.is_notes) {
        const preview = c.last_message_preview;
        if (!preview) return c;
        // Attachments/stickers carry a plaintext kind preview ("Стикер",
        // "Голосовое сообщение") while text notes are ciphertext. Only a
        // ciphertext marker needs decrypting; otherwise the label stays visible.
        if (!preview.startsWith(NOTES_MARKER_PREFIX)) {
          return { ...c, last_message_preview: sanitizeServerPreview(preview) };
        }
        const decrypted = await decryptNote(preview, c.id);
        return { ...c, last_message_preview: sanitizeServerPreview(decrypted ?? NOTES_LOCKED) };
      }
      if (c.encryption_mode === "e2e" && c.last_message_preview && c.other_user_id) {
        const peerKey = await getE2EPeerKey(c.other_user_id);
        if (!peerKey) return { ...c, last_message_preview: E2E_LOCKED.slice(0, 80) };
        if (!parseE2EEnvelope(c.last_message_preview)) {
          // Not an envelope (e.g. a legacy row) — show it as-is.
          return { ...c, last_message_preview: sanitizeServerPreview(c.last_message_preview) };
        }
        // The AAD binds the SENDER, so decrypt as whoever wrote the last row:
        // the peer, or me. Try the recorded sender first, then both parties.
        const meId = useMessengerStore.getState().me?.id ?? "";
        const candidates = [c.last_message_sender_id, c.other_user_id, meId].filter(
          (id): id is string => Boolean(id),
        );
        let plain: string | null = null;
        for (const senderId of candidates) {
          plain = await decryptE2EMessage(c.last_message_preview, peerKey, c.id, senderId).catch(() => null);
          if (plain !== null) break;
        }
        return { ...c, last_message_preview: sanitizeServerPreview(plain ?? E2E_LOCKED) };
      }
      return { ...c, last_message_preview: sanitizeServerPreview(c.last_message_preview) };
    }),
  );
}

/** Chat-list ordering: pinned chats above all unpinned, newest pin first,
 *  then unpinned chats by latest message. */
function compareConversations(a: ConversationView, b: ConversationView): number {
  const aPinned = Boolean(a.is_pinned);
  const bPinned = Boolean(b.is_pinned);
  if (aPinned !== bPinned) return aPinned ? -1 : 1;
  if (aPinned) {
    const at = a.pinned_at ? Date.parse(a.pinned_at) : 0;
    const bt = b.pinned_at ? Date.parse(b.pinned_at) : 0;
    const av = Number.isFinite(at) ? at : 0;
    const bv = Number.isFinite(bt) ? bt : 0;
    if (av !== bv) return bv - av;
  }
  const ta = a.last_message_at ? Date.parse(a.last_message_at) : 0;
  const tb = b.last_message_at ? Date.parse(b.last_message_at) : 0;
  const av = Number.isFinite(ta) ? ta : 0;
  const bv = Number.isFinite(tb) ? tb : 0;
  return bv - av;
}

function canApplyMessageLoad(ownerId: string | null, conversationId: string, generation: number): boolean {
  const state = useMessengerStore.getState();
  const selected = state.selectedConversationId;
  return generation === messageLoadGeneration
    && state.me?.id === ownerId
    && (selected === null || selected === conversationId);
}

/**
 * Pending mail belongs in its chat the moment the reader wrote it — including
 * after a reload, when the message only exists in the outbox and not yet on the
 * server. Merge those bubbles back in (a `gaveUp` entry renders as failed, so
 * the tap-to-retry row survives a restart too).
 */
function withOutboxEntries(
  messages: MessageView[],
  entries: OutboxEntry[],
  conversationId: string,
  ownerId: string,
): MessageView[] {
  const queued = entries.filter((entry) => entry.conversationId === conversationId);
  if (queued.length === 0) return messages;
  const present = new Set(messages.map((m) => m.client_id || m.id));
  const missing: MessageView[] = queued
    .filter((entry) => !present.has(entry.clientId))
    .map((entry) => ({
      id: `temp_${entry.clientId}`,
      conversation_id: conversationId,
      sender_user_id: ownerId,
      parent_message_id: entry.parentMessageId ?? null,
      content: entry.content,
      is_edited: false,
      is_deleted: false,
      edited_at: null,
      sent_at: new Date(entry.createdAt).toISOString(),
      client_id: entry.clientId,
      localStatus: entry.gaveUp ? "failed" : "sending",
      ...(entry.attachments.length > 0 ? { attachments: entry.attachments } : {}),
    }));
  if (missing.length === 0) return messages;
  return mergeMessages(messages, missing);
}

function cacheCurrentMessages(ownerId: string | null, conversationId: string, messages: MessageView[]): void {
  // In-memory first: the store already holds decrypted text, and the LRU is
  // what makes a return to a recent chat synchronous.
  rememberRecentMessages(ownerId, conversationId, messages);
  // Opaque content (notes, e2e) is device-encrypted: never persist the readable
  // plaintext to the IndexedDB cache — the store is the only place it lives.
  if (messages.length > 0 && !opaqueConversationExists(conversationId)) {
    persistMessages(ownerId, conversationId, messages);
  }
}

function normalizeConversationUnread(conversation: ConversationView, selectedId: string | null): ConversationView {
  hydrateReadThrough(useMessengerStore.getState().me?.id ?? null);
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
function isGoneConversationError(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status === 403 || status === 404;
}

/**
 * A conversation the server no longer lets us read (deleted bot/account, left
 * group, removed member) must disappear locally instead of looping 403s and
 * showing a "failed to load" toast. Drops pending receipts/outbox entries for
 * it and clears the open chat if it was selected.
 */
function dropGoneConversation(conversationId: string): void {
  const state = useMessengerStore.getState();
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
  useMessengerStore.setState((s) => {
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

/** Chat-list preview line for a sent/received message of any type. */
function messagePreviewText(
  content: string,
  attachments: Attachment[] | undefined,
  type?: MessageType,
): string {
  if (type === "sticker") return "Стикер";
  if (content.trim()) return messengerPlainPreview(content, 80);
  if (attachments && attachments.length > 0) return attachmentPreviewText(attachments);
  return "";
}

function previewAfterRemoval(messages: MessageView[]): Pick<
  ConversationView,
  "last_message_at" | "last_message_preview" | "last_message_sender_id"
> {
  const last = messages[messages.length - 1] ?? null;
  if (!last) {
    return { last_message_at: null, last_message_preview: null, last_message_sender_id: null };
  }
  const preview = messagePreviewText(last.content, last.attachments, last.type);
  return {
    last_message_at: last.sent_at,
    last_message_preview: preview,
    last_message_sender_id: last.sender_user_id,
  };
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
const pendingDelivered = new Map<string, PendingReceipt>(); // convId → latest message
const lastFlushed = {
  delivered: new Map<string, PendingReceipt>(),
};
// convId → newest read line reported by the UI but not yet sent.
const pendingReadLine = new Map<string, PendingReceipt>();
// convId → newest read line already confirmed sent. Read state is monotonic:
// only a line NEWER than this ever fires a request.
const lastSentReadLine = new Map<string, PendingReceipt>();
const localReadThrough = new Map<string, string>(); // convId → newest locally read sent_at

// The local read line is persisted per account so a reload (or a server list
// response that crossed the last mark-read request) cannot resurrect an old
// unread marker for messages the reader already saw on this device. The server
// remains authoritative on other devices; this mirror only bridges the race on
// the device that produced the read line.
const READ_THROUGH_STORAGE_KEY = "gomo6:messenger:read-through:v1";
type StoredReadThrough = { ownerId: string; byConversation: Record<string, string> };
let readThroughOwner: string | null | undefined; // undefined = not hydrated yet

function readThroughStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function hydrateReadThrough(ownerId: string | null): void {
  if (readThroughOwner === ownerId) return;
  readThroughOwner = ownerId;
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

function persistReadThrough(): void {
  const storage = readThroughStorage();
  const ownerId = readThroughOwner ?? useMessengerStore.getState().me?.id ?? null;
  if (!storage || !ownerId) return;
  try {
    const byConversation: Record<string, string> = {};
    for (const [conversationId, sentAt] of localReadThrough) byConversation[conversationId] = sentAt;
    storage.setItem(READ_THROUGH_STORAGE_KEY, JSON.stringify({ ownerId, byConversation } satisfies StoredReadThrough));
  } catch {
    // Private mode / quota: persistence is best-effort.
  }
}

let readFlushTimer: ReturnType<typeof setTimeout> | null = null;
const READ_FLUSH_DELAY_MS = 400;
/** A failed read line is retried (reading is monotonic, so it never goes back). */
const READ_RETRY_DELAY_MS = 3000;

function isLaterReceipt(candidate: PendingReceipt, current?: PendingReceipt): boolean {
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

function sameReceipt(left: PendingReceipt | undefined, right: PendingReceipt): boolean {
  return left?.messageId === right.messageId && left?.sentAt === right.sentAt;
}

function startFlushTimer(): void {
  if (flushTimer) return;
  flushTimer = setInterval(flushPending, 2000);
}

function flushPending(): void {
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
        if (!useMessengerStore.getState().conversations.some((c) => c.id === convId)) return;
        pendingDelivered.set(convId, receipt);
        startFlushTimer();
      }
    });
  }
}

/** Sleep until the earliest queued message is due; no queue, no timer. */
function scheduleOutboxFlush(delayMs: number): void {
  if (outboxTimer !== null) clearTimeout(outboxTimer);
  outboxTimer = setTimeout(() => {
    outboxTimer = null;
    void useMessengerStore.getState().flushOutbox();
  }, Math.max(250, delayMs));
}

async function armOutbox(): Promise<void> {
  if (outboxTimer !== null) {
    clearTimeout(outboxTimer);
    outboxTimer = null;
  }
  const owner = useMessengerStore.getState().me?.id;
  if (!owner) return;
  const pending = await listOutbox(owner);
  const active = pending.filter((entry) => !entry.gaveUp);
  if (active.length === 0) return;
  // The queue is persisted, so earliest-due is the only clock we need.
  scheduleOutboxFlush(Math.min(...active.map((entry) => entry.nextAttemptAt)) - Date.now());
}

/** Flush on the signals that mean "the network is back" (once per session). */
function attachOutboxListeners(): void {
  if (outboxListenersAttached || typeof window === "undefined") return;
  outboxListenersAttached = true;
  const flush = () => {
    void useMessengerStore.getState().flushOutbox();
  };
  window.addEventListener("online", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") flush();
  });
}

function clearMessengerRuntimeState(): void {
  if (outboxTimer !== null) { clearTimeout(outboxTimer); outboxTimer = null; }
  outboxFlushing = false;
  if (flushTimer) { clearInterval(flushTimer); flushTimer = null; }
  if (readFlushTimer) { clearTimeout(readFlushTimer); readFlushTimer = null; }
  pendingDelivered.clear();
  lastFlushed.delivered.clear();
  pendingReadLine.clear();
  lastSentReadLine.clear();
  lastReceiptsLoad.clear();
  e2ePeerKeyCache.clear();
  // Clear all typing timers
  for (const timer of typingTimers.values()) clearTimeout(timer);
  typingTimers.clear();
  clearEventCursors();
  localReadThrough.clear();
  readThroughOwner = undefined;
  pendingOlderPages.clear();
  // A pending exit belongs to a row that is about to be unmounted with the rest.
  for (const { timer } of deleteExits.values()) clearTimeout(timer);
  deleteExits.clear();
  // Decrypted message arrays must never outlive the session.
  clearRecentChats();
}

/** Synchronously drops in-memory messenger state and device-local messenger
 * caches for a logout/account switch. Never leaves one account's chats for the
 * next one; async IndexedDB wipes are kicked off as best-effort. */
function clearMessengerDataSync(bumpSession = true): void {
  if (bumpSession) {
    sessionGeneration += 1;
    initInFlight = null;
  }
  currentOwnerId = null;
  messageLoadGeneration += 1;
  loadMoreRequestGeneration += 1;
  conversationLoadGeneration += 1;
  conversationsInFlight = null;
  conversationsLoadedAt = 0;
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
  useMessengerStore.setState({
    me: null,
    conversations: [],
    selectedConversationId: null,
    openingUnreadCount: 0,
    messages: [],
    pinnedNotes: [],
    pinnedMessages: [],
    receipts: new Map(),
    typingUsers: {},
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
  sessionGeneration += 1;
  initInFlight = null;
  currentOwnerId = null;
  void clearOutbox(useMessengerStore.getState().me?.id);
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
  hydrateReadThrough(useMessengerStore.getState().me?.id ?? null);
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
  const conv = useMessengerStore.getState().conversations.find((c) => c.id === conversationId);
  if (conv && (conv.unread_count ?? 0) > 0) {
    useMessengerStore.setState((s) => ({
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

function scheduleReadFlush(delay = READ_FLUSH_DELAY_MS): void {
  if (readFlushTimer) clearTimeout(readFlushTimer);
  readFlushTimer = setTimeout(flushPendingReads, delay);
}

function flushPendingReads(): void {
  if (readFlushTimer) {
    clearTimeout(readFlushTimer);
    readFlushTimer = null;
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
      if (!useMessengerStore.getState().conversations.some((c) => c.id === convId)) return;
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
const TYPING_TIMEOUT_MS = 5000;
const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const lastReceiptsLoad = new Map<string, number>(); // convId → timestamp
const RECEIPTS_COOLDOWN_MS = 3000;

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

// ─── Store shape ────────────────────────────────────────────────────────────


// ─── Store implementation ───────────────────────────────────────────────────

export const useMessengerStore = create<MessengerStore>((set, get) => ({
  me: null,
  conversations: [],
  selectedConversationId: null,
  openingUnreadCount: 0,
  messages: [],
  pinnedNotes: [],
  pinnedMessages: [],
  receipts: new Map(),
  typingUsers: {},
  onlineUsers: new Set(),
  isInitialLoading: true,
  isMessagesLoading: false,
  isLoadingMore: false,
  hasMoreMessages: true,
  isSending: false,
  error: null,

  // Computed (using function getters since zustand can't track derived state from get())
  selectedConversation: () => {
    const s = get();
    return s.conversations.find((c) => c.id === s.selectedConversationId) ?? null;
  },
  totalUnread: () => {
    return get().conversations.reduce((sum, c) => sum + (c.unread_count ?? 0), 0);
  },

  // ── Init ──────────────────────────────────────────────────────────────
  init: () => {
    if (initInFlight) return initInFlight;
    let generation = sessionGeneration;
    initInFlight = (async () => {
      try {
      const profile = await messengerApi.getMyProfile();
      if (generation !== sessionGeneration) return;
      // A different account took over the tab without a full reload: drop
      // every trace of the previous owner before loading this account.
      const previousOwner = currentOwnerId ?? get().me?.id ?? null;
      if (previousOwner && previousOwner !== profile.id) {
        clearMessengerDataSync(false);
        generation = sessionGeneration;
      }
      currentOwnerId = profile.id;
      set({ me: { id: profile.id, username: profile.username } });
      hydrateReadThrough(profile.id);
      await get().loadConversations();
      if (generation !== sessionGeneration) return;
      // Pending messages from the previous session go out as soon as we can,
      // and the triggers for "the network is back" are armed once.
      attachOutboxListeners();
      void get().flushOutbox();

      // Register callback for EventManager conversation updates (reconnection recovery)
      eventManager.setMessengerCallbacks({
        onCountUpdate: (convs) => {
          const { selectedConversationId } = useMessengerStore.getState();
          void (async () => {
            const decrypted = await decryptNotesPreviews(convs as ConversationView[]);
            const updated = decrypted.map((c) => normalizeConversationUnread(c, selectedConversationId));
            // EventManager already fetched this snapshot. Invalidate any older
            // list request before applying it, while preserving a local read
            // marker that the server response may not have observed yet.
            conversationLoadGeneration += 1;
            useMessengerStore.setState({ conversations: updated });
          })();
        },
        onReconnect: () => {
          const activeConversationId = useMessengerStore.getState().selectedConversationId;
          if (activeConversationId) {
            void useMessengerStore.getState().syncMessages(activeConversationId);
            void useMessengerStore.getState().loadReceipts(activeConversationId);
          }
        },
      });

      // Trigger initial sync now that all callbacks are registered
      eventManager.startSync();
    } catch (e) {
        if (generation === sessionGeneration) {
          set({ error: "Не удалось загрузить профиль", isInitialLoading: false });
        }
        return;
      }
      // `loadConversations` has its own request generation. The single-flight
      // promise is the authoritative init lifecycle, so never leave the app
      // stuck loading just because that nested request advanced the counter.
      if (generation === sessionGeneration) set({ isInitialLoading: false });
    })().finally(() => {
      if (generation === sessionGeneration) initInFlight = null;
    });
    return initInFlight;
  },

  // ── Load conversations ────────────────────────────────────────────────
  // Returns the current snapshot (freshly fetched or TTL-cached) so background
  // syncs can feed it straight into their callbacks without a second read.
  loadConversations: async (opts?: { force?: boolean }) => {
    if (!opts?.force && Date.now() - conversationsLoadedAt < CONVERSATIONS_TTL_MS) {
      return get().conversations;
    }
    if (conversationsInFlight) return conversationsInFlight;
    const generation = ++conversationLoadGeneration;
    conversationsInFlight = (async () => {
      const raw = await messengerApi.listConversations();
      const convs = await decryptNotesPreviews(raw);
      if (generation !== conversationLoadGeneration) return get().conversations;
      const selectedId = get().selectedConversationId;
      // The open conversation is considered read locally immediately. This
      // prevents a reconnect/poll response that crossed the mark-read request
      // from flashing the old server counter back into the UI.
      const updated = convs
        .map((conversation) => normalizeConversationUnread(conversation, selectedId))
        .sort(compareConversations);
      set({ conversations: updated });
      conversationsLoadedAt = Date.now();
      return updated;
    })();
    try {
      return await conversationsInFlight;
    } finally {
      conversationsInFlight = null;
    }
  },

  // ── Ensure single conversation exists in list (for WS first-message case)
  ensureConversation: async (conversationId: string) => {
    const { conversations } = get();
    if (conversations.some((c) => c.id === conversationId)) return;
    // Not found — reload full list (server has correct unread_count)
    const generation = ++conversationLoadGeneration;
    const raw = await messengerApi.listConversations();
    const convs = await decryptNotesPreviews(raw);
    if (generation !== conversationLoadGeneration) return;
    const selectedId = get().selectedConversationId;
    set({
      conversations: convs
        .map((conversation) => normalizeConversationUnread(conversation, selectedId))
        .sort(compareConversations),
    });
    conversationsLoadedAt = Date.now();
  },

  // ── Load messages ─────────────────────────────────────────────────────
  loadMessages: async (conversationId: string) => {
    const generation = ++messageLoadGeneration;
    // A full (re)load supersedes any page that was waiting to be shown.
    pendingOlderPages.delete(conversationId);
    let hasCachedMessages = false;
    const ownerId = get().me?.id ?? null;
    // A warm chat is already on screen: refreshing it must not replace the
    // messages with a skeleton even for a frame.
    const warm = readRecentMessages(ownerId, conversationId);
    set({ isMessagesLoading: !warm, error: null });

    // Render the last local snapshot first. The network request below still
    // runs immediately and remains authoritative when it succeeds.
    try {
      const cached = ownerId ? await loadCachedMessages(ownerId, conversationId) : null;
      const cachedNotes = cached ? await decryptNotesMessages(conversationId, cached) : null;
      const cachedDecrypted = cachedNotes ? await decryptE2EMessages(conversationId, cachedNotes) : null;
      // A cache written before a delete still holds the message: the journal
      // drops it so a warm chat never flashes a bubble that no longer exists.
      const cachedView = cachedDecrypted ? withoutDeletedMessages(cachedDecrypted) : null;
      if (cachedView && cachedView.length > 0 && canApplyMessageLoad(ownerId, conversationId, generation)) {
        hasCachedMessages = true;
        const queued = ownerId ? await listOutbox(ownerId) : [];
        const view = ownerId
          ? withOutboxEntries(cachedView, queued, conversationId, ownerId)
          : cachedView;
        rememberLatestEventId(conversationId, view);
        set({ messages: view, hasMoreMessages: cachedView.length >= 50 });
      }
    } catch {
      // IndexedDB is an optional optimization; never block the network path.
    }

    try {
      // Notes open exactly like any other chat: one page, then "load more".
      // The pinned strip is hydrated separately by id (loadPinnedNotes), so
      // opening notes no longer downloads up to 200 pages of history.
      const raw = await messengerApi.getMessages(conversationId);
      const rawMsgsNotes = await decryptNotesMessages(conversationId, raw);
      const rawDecrypted = await decryptE2EMessages(conversationId, rawMsgsNotes);
      // History pages never carry tombstones (the backend filters them), but a
      // delta/legacy page might: a deleted message is not history.
      const rawMsgs = withoutDeletedMessages(rawDecrypted);
      if (!canApplyMessageLoad(ownerId, conversationId, generation)) return;
      const queued = ownerId ? await listOutbox(ownerId) : [];
      const msgs = ownerId
        ? withOutboxEntries(rawMsgs, queued, conversationId, ownerId)
        : rawMsgs;
      if (ownerId) {
        // A message whose send response was lost is on the server already: the
        // page proves it, so the stale queue entry must not linger forever.
        const confirmed = new Set(rawMsgs.map((m) => m.client_id).filter(Boolean));
        queued
          .filter((entry) => confirmed.has(entry.clientId))
          .forEach((entry) => void deleteOutbox(entry.key));
      }
      rememberRecentMessages(ownerId, conversationId, msgs);
      set({
        messages: msgs,
        isMessagesLoading: false,
        // Pagination is a property of the server page, not of pending bubbles.
        // Notes/E2E pages decrypt locally on the client just like plaintext
        // ones, so their older history must stay reachable too.
        hasMoreMessages: rawMsgs.length >= 50,
      });
      rememberLatestEventId(conversationId, msgs);
      // Opaque (notes / e2e) content is device-encrypted: never persist it to
      // the IndexedDB cache (the store already holds the readable plaintext).
      // Cache only what the server confirmed: pending bubbles are re-attached
      // from the outbox on the next load.
      if (!opaqueConversationExists(conversationId)) persistMessages(ownerId, conversationId, rawMsgs);
      if (notesConversationExists(conversationId)) {
        syncNotesPinIndex(conversationId, rawMsgs);
        void get().loadPinnedNotes(conversationId);
      }
      // Read marking is owned by MessageList's visibility tracking: only the
      // messages actually on screen get a read receipt (each with its own real
      // read_at). Loading a conversation must not auto-read its whole history.
    } catch (error) {
      if (!canApplyMessageLoad(ownerId, conversationId, generation)) return;
      if (isGoneConversationError(error)) {
        dropGoneConversation(conversationId);
        return;
      }
      set({
        error: hasCachedMessages ? null : "Не удалось загрузить сообщения",
        isMessagesLoading: false,
      });
    }
  },

  // ── Warm a chat before it is opened ───────────────────────────────────
  // Called on hover/focus of a conversation row. It only reads the local cache
  // and decrypts opaque payloads, so it costs no network request; by the time
  // the user taps, selectConversation can seed the message list synchronously.
  prefetchConversation: async (conversationId) => {
    if (!conversationId) return;
    const ownerId = get().me?.id ?? null;
    if (!ownerId) return;
    if (readRecentMessages(ownerId, conversationId)) return;
    if (hasAttemptedPrefetch(ownerId, conversationId)) return;
    markPrefetchAttempted(ownerId, conversationId);
    try {
      const cached = await loadCachedMessages(ownerId, conversationId);
      if (!cached?.length) return;
      const decryptedNotes = await decryptNotesMessages(conversationId, cached);
      const view = await decryptE2EMessages(conversationId, decryptedNotes);
      rememberRecentMessages(ownerId, conversationId, view);
    } catch {
      // A cache miss is never an error: the network path still loads the chat.
    }
  },

  // ── Reconnect delta sync ──────────────────────────────────────────────
  syncMessages: async (conversationId: string) => {
    const ownerId = get().me?.id ?? null;
    const startCursor = getLatestEventId(conversationId);
    try {
      const rawAll: MessageView[] = [];
      let cursor = startCursor;
      // The server caps a delta page (default 50). While offline a chat can miss
      // more than one page, so keep paging by the event cursor until a short
      // page arrives (bounded so a runaway cursor cannot loop forever).
      const MAX_DELTA_PAGES = 20;
      for (let page = 0; page < MAX_DELTA_PAGES; page += 1) {
        const raw = await messengerApi.getMessages(conversationId, undefined, cursor);
        if (raw.length === 0) break;
        rawAll.push(...raw);
        // Advance the persistent cursor page by page: even if the tab dies
        // mid-catch-up the next reconnect resumes where this one stopped.
        rememberLatestEventId(conversationId, raw);
        const nextCursor = getLatestEventId(conversationId);
        if (raw.length < 50) break;
        if (!nextCursor || nextCursor === cursor) break;
        cursor = nextCursor;
      }
      if (rawAll.length === 0) return;
      const deltaNotes = await decryptNotesMessages(conversationId, rawAll);
      const deltaDecrypted = await decryptE2EMessages(conversationId, deltaNotes);
      if (get().selectedConversationId !== conversationId || get().me?.id !== ownerId) return;
      // A tombstone in the delta is a deletion instruction, not history: the
      // row carries no content, only the id the device must forget.
      for (const message of deltaDecrypted) {
        if (message.is_deleted) rememberDeletedMessage(message.id);
      }
      const delta = withoutDeletedMessages(deltaDecrypted);
      set((s) => {
        const messages = withoutDeletedMessages(mergeMessages(s.messages, delta));
        cacheCurrentMessages(s.me?.id ?? null, conversationId, messages);
        // The cursor advances over the tombstone too — otherwise every
        // reconnect would replay the same deletion.
        rememberLatestEventId(conversationId, deltaDecrypted);
        return { messages };
      });
    } catch {
      // Reconnect recovery is best effort; polling/full open remains available.
    }
  },

  // ── Load older messages (pagination) ──────────────────────────────────
  // `postpone` fetches the page but leaves it in the buffer instead of writing
  // it into `messages` (see flushPendingOlderMessages). The list uses that so a
  // page can be *requested* early — while the reader is still far from the top
  // — without *inserting* it while they are coasting.
  loadMoreMessages: async (conversationId: string, options?: { postpone?: boolean }) => {
    const postpone = options?.postpone === true;
    const { messages, isLoadingMore } = get();
    if (isLoadingMore || messages.length === 0) return;
    const buffered = postpone ? pendingOlderPages.get(conversationId) : undefined;
    if (postpone && (buffered?.length ?? 0) >= MAX_PENDING_OLDER_MESSAGES) return;
    const generation = messageLoadGeneration;
    const requestGeneration = ++loadMoreRequestGeneration;
    const ownerId = get().me?.id ?? null;

    // With a buffered page already fetched, the cursor is that page's oldest
    // message — `messages` has not moved yet.
    const oldest = buffered?.[0] ?? messages[0];
    set({ isLoadingMore: true });
    try {
      const raw = await messengerApi.getMessages(conversationId, oldest.id);
      const olderNotes = await decryptNotesMessages(conversationId, raw);
      const older = await decryptE2EMessages(conversationId, olderNotes);
      if (!canApplyMessageLoad(ownerId, conversationId, generation)) {
        if (requestGeneration === loadMoreRequestGeneration) {
          set({ isLoadingMore: false });
        }
        return;
      }
      if (older.length === 0) {
        set({ hasMoreMessages: false, isLoadingMore: false });
        return;
      }
      if (postpone) {
        set({ hasMoreMessages: older.length >= 50, isLoadingMore: false });
        pendingOlderPages.set(conversationId, prependOlder(buffered ?? [], older));
        return;
      }
      set((s) => {
        // Merge older history without duplicates. Pagination is keyed on the
        // oldest message's sent_at (strictly exclusive server-side), but a
        // message that arrived mid-request can still land on both pages — the
        // model dedupes by identity and keeps the copy already on screen (it
        // may carry a local edit/status the re-fetched page lacks).
        const messages = prependOlder(s.messages, older);
        rememberLatestEventId(conversationId, messages);
        cacheCurrentMessages(ownerId, conversationId, messages);
        return {
          messages,
          hasMoreMessages: older.length >= 50,
          isLoadingMore: false,
        };
      });
    } catch {
      if (requestGeneration === loadMoreRequestGeneration) {
        set({ isLoadingMore: false });
      }
    }
  },

  // ── Insert a buffered page ────────────────────────────────────────────
  // Returns true when a page was inserted. The caller is the list, and it only
  // calls this at a moment when the scroller is at rest: inserting a page above
  // the viewport shifts the content the reader is looking at, and on iOS the
  // scroll compensation for that shift is deferred until the momentum ends —
  // which is exactly the "thrown thousands of pixels" behaviour.
  flushPendingOlderMessages: (conversationId: string) => {
    const page = pendingOlderPages.get(conversationId);
    if (!page || page.length === 0) return false;
    pendingOlderPages.delete(conversationId);
    if (get().selectedConversationId !== conversationId) return false;
    const ownerId = get().me?.id ?? null;
    set((s) => {
      const messages = prependOlder(s.messages, page);
      rememberLatestEventId(conversationId, messages);
      cacheCurrentMessages(ownerId, conversationId, messages);
      return { messages };
    });
    return true;
  },

  // ── Staged send (optimistic bubble before the files are uploaded) ─────
  insertPendingMessage: ({ conversationId, clientId, content, attachments, parentMessageId }) => {
    const me = get().me;
    if (!me) return;
    // A retry of the same message replaces its bubble instead of stacking a
    // second row with the same identity.
    const previous = get().messages.find((m) => m.client_id === clientId);
    const optimistic: MessageView = {
      id: previous?.id ?? `temp_${clientId}`,
      conversation_id: conversationId,
      sender_user_id: me.id,
      parent_message_id: parentMessageId ?? previous?.parent_message_id ?? null,
      content,
      is_edited: false,
      is_deleted: false,
      edited_at: null,
      sent_at: previous?.sent_at ?? new Date().toISOString(),
      client_id: clientId,
      localStatus: "sending",
      attachments,
    };
    set((s) => {
      const target = s.conversations.find((c) => c.id === conversationId);
      const previewText = content.trim()
        ? messengerPlainPreview(content, 80)
        : attachmentPreviewText(attachments);
      const conversations = target
        ? [
            {
              ...target,
              last_message_at: optimistic.sent_at,
              last_message_preview: previewText,
              last_message_sender_id: me.id,
              unread_count: 0,
            },
            ...s.conversations.filter((c) => c.id !== conversationId),
          ]
        : s.conversations;
      // `messages` belongs to the open chat. A pending bubble is never written
      // to the cache: its previews are `blob:` URLs that die with the tab.
      const isOpen = s.selectedConversationId === conversationId;
      const messages = !isOpen
        ? s.messages
        : previous
          ? sortBySentAt(s.messages.map((m) => (m.client_id === clientId ? optimistic : m)))
          : mergeMessages(s.messages, [optimistic]);
      return { messages, conversations };
    });
  },

  updateAttachmentProgress: (conversationId, clientId, index, percent) => {
    set((s) => {
      if (s.selectedConversationId !== conversationId) return s;
      let changed = false;
      const messages = s.messages.map((message) => {
        if (message.client_id !== clientId || !message.attachments?.[index]) return message;
        changed = true;
        return {
          ...message,
          attachments: message.attachments.map((attachment, i) =>
            i === index ? { ...attachment, uploadProgress: percent } : attachment,
          ),
        };
      });
      return changed ? { messages } : s;
    });
  },

  failPendingMessage: (conversationId, clientId) => {
    set((s) => ({
      messages: s.selectedConversationId === conversationId
        ? s.messages.map((message) => message.client_id === clientId
            ? {
                ...message,
                localStatus: "failed" as const,
                // The ring stops at its last percent; a failed tile shows the
                // local picture with the tap-to-retry menu instead.
                attachments: message.attachments?.map((attachment) => ({
                  ...attachment,
                  uploadProgress: undefined,
                })),
              }
            : message)
        : s.messages,
      // The caller shows a specific toast (the file's name). Setting the
      // global error here too would double the notification.
    }));
  },

  // ── Send message ──────────────────────────────────────────────────────
  sendMessage: async (
    content: string,
    clientId: string,
    parentMessageId?: string,
    attachments?: Attachment[],
    conversationId?: string,
    options?: { type?: MessageType; payload?: Record<string, unknown> },
  ) => {
    const { selectedConversationId } = get();
    const convId = conversationId ?? selectedConversationId;
    if (!convId) return "";

    // Notes: encrypt plaintext locally before it ever leaves the device. The
    // server stores the ciphertext verbatim and never holds the key.
    // E2E 1:1 chats use the same verbatim rule with the shared ECDH key.
    const isNotes = notesConversationExists(convId);
    const isE2E = !isNotes && e2eConversationExists(convId);
    let wireContent = content;
    if (isNotes && content.trim()) {
      try {
        wireContent = await encryptNote(content, convId);
      } catch {
        set({ error: "Не удалось зашифровать заметку" });
        return "";
      }
    } else if (isE2E && content.trim()) {
      try {
        const conv = get().conversations.find((c) => c.id === convId);
        const peerId = conv?.other_user_id;
        const meId = get().me?.id ?? "";
        const peerKey = peerId ? await getE2EPeerKey(peerId) : null;
        if (!peerKey) {
          set({ error: "Нет ключа собеседника для E2E" });
          return "";
        }
        await ensureE2EDevice();
        wireContent = await encryptE2EMessage(content, peerKey, convId, meId);
      } catch {
        set({ error: "Не удалось зашифровать сообщение" });
        return "";
      }
    }

    // Optimistic insert. A retry of the same message must replace its bubble,
    // not stack a second one with the same identity (and the same row key).
    const tempId = `temp_${clientId}`;
    const previous = get().messages.find((m) => m.client_id === clientId);
    const messageType = options?.type ?? previous?.type;
    const messagePayload = options?.payload ?? previous?.payload;
    const optimistic: MessageView = {
      id: previous?.id ?? tempId,
      conversation_id: convId,
      sender_user_id: get().me!.id,
      parent_message_id: parentMessageId ?? previous?.parent_message_id ?? null,
      content,
      is_edited: false,
      is_deleted: false,
      edited_at: null,
      // Keep the original timestamp so a retried message stays where the reader
      // wrote it instead of jumping under newer replies.
      sent_at: previous?.sent_at ?? new Date().toISOString(),
      client_id: clientId,
      localStatus: "sending",
      ...(messageType ? { type: messageType } : {}),
      ...(messagePayload ? { payload: messagePayload } : {}),
      ...(((attachments && attachments.length > 0 ? attachments : previous?.attachments) ?? []) as Attachment[]).length > 0
        ? { attachments: (attachments && attachments.length > 0 ? attachments : previous?.attachments)! }
        : {},
    };
    set((s) => {
      // The chat list reflects the message immediately: Telegram shows the
      // pending text there, not the previous one until the server answers.
      const target = s.conversations.find((c) => c.id === convId);
      const previewText = messagePreviewText(content, attachments, messageType);
      const conversations = target
        ? [
            {
              ...target,
              last_message_at: optimistic.sent_at,
              last_message_preview: previewText,
              last_message_sender_id: optimistic.sender_user_id,
              unread_count: 0,
            },
            ...s.conversations.filter((c) => c.id !== convId),
          ]
        : s.conversations;
      // `messages` belongs to the open chat: a background send leaves it alone
      // and lets the realtime echo place the message.
      const isOpen = s.selectedConversationId === convId;
      const messages = !isOpen
        ? s.messages
        : previous
          ? sortBySentAt(s.messages.map((m) => (m.client_id === clientId ? optimistic : m)))
          : mergeMessages(s.messages, [optimistic]);
      return { messages, isSending: true, conversations };
    });

    // Outbox first: the message is the reader's from the moment they pressed
    // send. If the tab dies here, the next launch retries it (Telegram's clock,
    // not a lost message and not a toast).
    const outboxEntry: OutboxEntry = {
      key: outboxKey(get().me?.id ?? "", convId, clientId),
      ownerId: get().me?.id ?? "",
      conversationId: convId,
      content,
      clientId,
      parentMessageId,
      attachments: attachments ?? [],
      ...(messageType ? { type: messageType } : {}),
      ...(messagePayload ? { payload: messagePayload } : {}),
      createdAt: Date.now(),
      attempts: 0,
      // Lease: the inline attempt below owns this entry, so a concurrent flush
      // must not send it too. If the tab dies mid-request the lease expires and
      // the queue takes over.
      nextAttemptAt: Date.now() + OUTBOX_LEASE_MS,
    };
    await putOutbox(outboxEntry);

    return serializeSend(convId, async () => {
      try {
        const msg: MessageView = await messengerApi.sendMessage(
          convId,
          wireContent,
          clientId,
          parentMessageId,
          attachments,
          options?.type || options?.payload ? { type: options.type, payload: options.payload } : undefined,
        );
        if (consumeCancelledSend(clientId)) {
          // The reader deleted the bubble while this request was in flight: the
          // server created the row anyway, so it goes too. No state update — the
          // message must not flash back into the chat or the list preview.
          await discardSentMessage(convId, msg.id, outboxEntry.key);
          return msg.id;
        }
        const sentAt = msg.sent_at;
        // For opaque conversations the server echoes the client ciphertext;
        // decrypt it back to plaintext so the store only ever holds readable
        // content.
        let displayContent = msg.content;
        if (isNotes) {
          const decrypted = await decryptNote(msg.content, convId);
          displayContent = decrypted ?? content;
        } else if (isE2E) {
          const conv = get().conversations.find((c) => c.id === convId);
          const peerId = conv?.other_user_id;
          const peerKey = peerId ? await getE2EPeerKey(peerId) : null;
          const meId = get().me?.id ?? "";
          const decrypted = peerKey ? await decryptE2EMessage(msg.content, peerKey, convId, meId) : null;
          displayContent = decrypted ?? content;
        }
        set((s) => {
          // Update message from optimistic to real — preserve attachments from optimistic if server doesn't return them
          const messages = s.messages.map((m) => {
            if (m.client_id !== clientId) return m;
            const serverAttachments = msg.attachments && msg.attachments.length > 0 ? msg.attachments : m.attachments;
            return { ...msg, content: displayContent, attachments: serverAttachments, localStatus: "sent" as const };
          });
          // Optimistically update conversation: move to top with new preview
          const target = s.conversations.find((c) => c.id === convId);
          let conversations = s.conversations;
          if (target) {
            const previewText = messagePreviewText(content, attachments, messageType);
            const updated = {
              ...target,
              last_message_at: sentAt,
              last_message_preview: previewText,
              last_message_sender_id: s.me!.id,
              unread_count: 0,
            };
            conversations = [updated, ...s.conversations.filter((c) => c.id !== convId)];
          }
          if (s.selectedConversationId === convId) {
            rememberLatestEventId(convId, messages);
            cacheCurrentMessages(s.me?.id ?? null, convId, messages);
          }
          return { messages, conversations, isSending: false };
        });
        void deleteOutbox(outboxEntry.key);
        return msg.id;
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (isPermanentSendError(status) || OUTBOX_MAX_ATTEMPTS <= 0) {
          // A 400/403/404 will never succeed: the bubble becomes "failed" with a
          // retry button, and the queue forgets it.
          void deleteOutbox(outboxEntry.key);
          set((s) => ({
            messages: s.messages.map((m) =>
              m.client_id === clientId ? { ...m, localStatus: "failed" as const } : m,
            ),
            isSending: false,
            error: "Не удалось отправить сообщение",
          }));
          return "";
        }

        // Network / 5xx / rate limit: stay "sending" (the clock), retry by itself.
        const attempts = outboxEntry.attempts + 1;
        set((s) => ({
          messages: s.messages.map((m) =>
            m.client_id === clientId ? { ...m, localStatus: "sending" as const } : m,
          ),
          isSending: false,
        }));
        await putOutbox({
          ...outboxEntry,
          attempts,
          nextAttemptAt: Date.now() + outboxRetryDelay(attempts),
          lastError: e instanceof Error ? e.message : "network",
        });
        scheduleOutboxFlush(outboxRetryDelay(attempts));
        // The clock is a delivery promise, not a failure: callers treat a queued
        // message as sent (the composer clears, the album moves on).
        return optimistic.id;
      }
    });
  },

  flushOutbox: async () => {
    const { me } = get();
    if (!me || outboxFlushing) return;
    outboxFlushing = true;
    try {
      const pending = (await listOutbox(me.id)).filter((entry) => !entry.gaveUp);
      const now = Date.now();
      // An entry that failed blocks the rest of ITS chat (order is per chat, not
      // global): other conversations must not wait for a dead one.
      const blocked = new Set<string>();

      for (const entry of pending) {
        if (blocked.has(entry.conversationId)) continue;
        if (entry.nextAttemptAt > now) {
          blocked.add(entry.conversationId);
          continue;
        }

        const isNotes = notesConversationExists(entry.conversationId);
        const isE2E = !isNotes && e2eConversationExists(entry.conversationId);
        let wireContent = entry.content;
        if (isNotes && entry.content.trim()) {
          try {
            wireContent = await encryptNote(entry.content, entry.conversationId);
          } catch {
            // Cannot encrypt on this device (notes key gone): keep it queued.
            blocked.add(entry.conversationId);
            continue;
          }
        } else if (isE2E && entry.content.trim()) {
          try {
            const conv = get().conversations.find((c) => c.id === entry.conversationId);
            const peerKey = conv?.other_user_id ? await getE2EPeerKey(conv.other_user_id) : null;
            if (!peerKey) {
              blocked.add(entry.conversationId);
              continue;
            }
            await ensureE2EDevice();
            wireContent = await encryptE2EMessage(entry.content, peerKey, entry.conversationId, me.id);
          } catch {
            blocked.add(entry.conversationId);
            continue;
          }
        }

        try {
          const msg = await messengerApi.sendMessage(
            entry.conversationId,
            wireContent,
            entry.clientId,
            entry.parentMessageId,
            entry.attachments.length > 0 ? entry.attachments : undefined,
            entry.type || entry.payload ? { type: entry.type, payload: entry.payload } : undefined,
          );
          if (consumeCancelledSend(entry.clientId)) {
            // Deleted while this retry was in flight: drop the row the server
            // just created and never materialize the bubble.
            await discardSentMessage(entry.conversationId, msg.id, entry.key);
            continue;
          }
          let displayContent = msg.content;
          if (isNotes) {
            displayContent = (await decryptNote(msg.content, entry.conversationId)) ?? entry.content;
          } else if (isE2E) {
            const conv = get().conversations.find((c) => c.id === entry.conversationId);
            const peerKey = conv?.other_user_id ? await getE2EPeerKey(conv.other_user_id) : null;
            displayContent = peerKey
              ? (await decryptE2EMessage(msg.content, peerKey, entry.conversationId, me.id)) ?? entry.content
              : entry.content;
          }
          const delivered: MessageView = {
            ...msg,
            content: displayContent,
            attachments: msg.attachments && msg.attachments.length > 0 ? msg.attachments : entry.attachments,
            localStatus: "sent",
          };

          set((s) => {
            const isOpen = s.selectedConversationId === entry.conversationId;
            // The bubble may be missing (the app restarted while the message was
            // queued and the chat was never opened): materialize it on arrival.
            const messages = isOpen
              ? mergeMessages(s.messages, [delivered])
              : s.messages;
            const target = s.conversations.find((c) => c.id === entry.conversationId);
            let conversations = s.conversations;
            if (target) {
              const previewText = messagePreviewText(
                entry.content,
                entry.attachments.length > 0 ? entry.attachments : undefined,
                entry.type,
              );
              conversations = [
                {
                  ...target,
                  last_message_at: msg.sent_at,
                  last_message_preview: previewText,
                  last_message_sender_id: s.me!.id,
                  unread_count: 0,
                },
                ...s.conversations.filter((c) => c.id !== entry.conversationId),
              ];
            }
            // `s.messages` holds the OPEN chat only: caching it under another
            // conversation id would overwrite that chat's history.
            if (isOpen) {
              rememberLatestEventId(entry.conversationId, messages);
              cacheCurrentMessages(s.me?.id ?? null, entry.conversationId, messages);
            }
            return { messages, conversations };
          });
          await deleteOutbox(entry.key);
        } catch (e) {
          const status = (e as { status?: number }).status;
          const attempts = entry.attempts + 1;
          const refused = isPermanentSendError(status);
          if (refused || attempts >= OUTBOX_MAX_ATTEMPTS) {
            // Telegram keeps a refused message in the chat until the reader
            // deletes or resends it — so the entry stays, flagged as given up.
            await putOutbox({
              ...entry,
              attempts,
              gaveUp: true,
              lastError: e instanceof Error ? e.message : "network",
            });
            set((s) => ({
              messages: s.messages.map((m) =>
                m.client_id === entry.clientId && m.conversation_id === entry.conversationId
                  ? { ...m, localStatus: "failed" as const }
                  : m,
              ),
            }));
            continue;
          }
          await putOutbox({
            ...entry,
            attempts,
            nextAttemptAt: Date.now() + outboxRetryDelay(attempts),
            lastError: e instanceof Error ? e.message : "network",
          });
          blocked.add(entry.conversationId);
        }
      }
    } finally {
      outboxFlushing = false;
      void armOutbox();
    }
  },

  // ── Forward messages ──────────────────────────────────────────────────
  forwardMessages: async (sourceConversationId: string, targetConversationId: string, messageIds: string[]) => {
    if (!sourceConversationId || !targetConversationId || messageIds.length === 0) return [];

    // Notes are client-side E2E: the server cannot read their ciphertext, so
    // forwarding re-sends the locally decrypted content through the normal
    // send path (which encrypts for the target conversation as needed).
    const sourceConv = get().conversations.find((c) => c.id === sourceConversationId);
    if (sourceConv?.is_notes) {
      const known = new Map(
        get().messages
          .filter((m) => m.conversation_id === sourceConversationId)
          .map((m) => [m.id, m] as const),
      );
      const missing = messageIds.filter((id) => !known.has(id));
      if (missing.length > 0) {
        try {
          const raw = await messengerApi.getMessagesByIds(sourceConversationId, missing);
          const decrypted = await decryptNotesMessages(sourceConversationId, raw);
          for (const msg of decrypted) known.set(msg.id, msg);
        } catch {
          // Missing ids cannot be forwarded; fall through with what we have.
        }
      }
      const selected = messageIds
        .map((id) => known.get(id))
        .filter((m): m is MessageView => Boolean(m && !m.is_deleted));
      if (selected.length === 0) return [];
      const me = get().me;
      const meId = me?.id ?? "";
      const username = me?.username ?? "";
      const results: MessageView[] = [];
      for (const msg of selected) {
        const clientId = `f${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        const forwardPayload = {
          ...(msg.payload ?? {}),
          forward_from: { id: meId, username, is_bot: false, first_name: username },
          forward_from_message_id: msg.id,
          forward_from_chat_id: sourceConversationId,
          forward_date: Math.floor(Date.parse(msg.sent_at) / 1000) || Math.floor(Date.now() / 1000),
        };
        const sent = await get().sendMessage(
          msg.content,
          clientId,
          undefined,
          msg.attachments,
          targetConversationId,
          { type: msg.type, payload: forwardPayload },
        );
        if (sent) {
          const created = get().messages.find((m) => m.client_id === clientId || m.id === sent);
          results.push(created ?? { ...msg, id: sent, client_id: clientId, localStatus: "sent" });
        }
      }
      return results;
    }

    const stamp = Date.now().toString(36);
    const clientIds = messageIds.map((_, index) => `f${stamp}_${index}_${Math.random().toString(36).slice(2, 8)}`);
    const forwarded = await messengerApi.forwardMessages(
      targetConversationId,
      sourceConversationId,
      messageIds,
      clientIds,
    );
    if (forwarded.length === 0) return [];

    set((s) => {
      if (s.selectedConversationId !== targetConversationId) return s;
      let messages = s.messages;
      for (const message of forwarded) {
        if (
          messages.some((m) => m.id === message.id || (message.client_id && m.client_id === message.client_id))
        ) continue;
        messages = appendMessages(messages, [message]);
      }
      if (messages === s.messages) return s;
      rememberLatestEventId(targetConversationId, messages);
      cacheCurrentMessages(s.me?.id ?? null, targetConversationId, messages);
      return { messages };
    });

    // Keep the chat-list preview authoritative even when the target chat is a
    // background one (the WS event normally does this; this covers WS-down).
    const last = forwarded[forwarded.length - 1];
    if (last && get().selectedConversationId !== targetConversationId) {
      const preview = messagePreviewText(last.content, last.attachments, last.type);
      get().updateConversationFromWs(
        targetConversationId,
        {
          last_message_at: last.sent_at,
          last_message_sender_id: last.sender_user_id,
          last_message_preview: preview,
        },
        false,
      );
    }
    return forwarded;
  },

  // ── Edit message ──────────────────────────────────────────────────────
  editMessage: async (messageId: string, content: string) => {
    const { selectedConversationId } = get();
    if (!selectedConversationId) return;

    // Notes: encrypt the new content locally before the edit request.
    // E2E 1:1 chats use the shared ECDH key with the same verbatim rule.
    let wireContent = content;
    if (notesConversationExists(selectedConversationId) && content.trim()) {
      try {
        wireContent = await encryptNote(content, selectedConversationId);
      } catch {
        set({ error: "Не удалось зашифровать заметку" });
        return;
      }
    } else if (e2eConversationExists(selectedConversationId) && content.trim()) {
      try {
        const conv = get().conversations.find((c) => c.id === selectedConversationId);
        const meId = get().me?.id ?? "";
        const peerKey = conv?.other_user_id ? await getE2EPeerKey(conv.other_user_id) : null;
        if (!peerKey) {
          set({ error: "Нет ключа собеседника для E2E" });
          return;
        }
        await ensureE2EDevice();
        wireContent = await encryptE2EMessage(content, peerKey, selectedConversationId, meId);
      } catch {
        set({ error: "Не удалось зашифровать сообщение" });
        return;
      }
    }

    // Save original content for rollback
    const original = get().messages.find((m) => m.id === messageId);
    const originalContent = original?.content ?? content;
    const isLastMessage = get().messages[get().messages.length - 1]?.id === messageId;
    const originalConvPreview =
      get().conversations.find((c) => c.id === selectedConversationId)?.last_message_preview ?? null;
    const optimisticPreview = isLastMessage ? messengerPlainPreview(content, 80) : null;

    // Optimistic update (and the recent-chat snapshot, so a switch back shows
    // the edited text rather than the pre-edit one).
    set((s) => {
      const messages = s.messages.map((m) =>
        m.id === messageId ? { ...m, content, is_edited: true, edited_at: new Date().toISOString() } : m,
      );
      cacheCurrentMessages(s.me?.id ?? null, selectedConversationId, messages);
      const conversations =
        optimisticPreview !== null
          ? s.conversations.map((c) =>
              c.id === selectedConversationId
                ? { ...c, last_message_preview: optimisticPreview }
                : c,
            )
          : s.conversations;
      return { messages, conversations };
    });

    try {
      await messengerApi.editMessage(selectedConversationId, messageId, wireContent);
    } catch {
      // Revert to original content on failure
      set((s) => {
        const messages = s.messages.map((m) =>
          m.id === messageId ? { ...m, content: originalContent, is_edited: original?.is_edited ?? false, edited_at: original?.edited_at ?? null } : m,
        );
        const stillLast = s.messages[s.messages.length - 1]?.id === messageId;
        const conversations =
          optimisticPreview !== null && stillLast
            ? s.conversations.map((c) =>
                c.id === selectedConversationId
                  ? { ...c, last_message_preview: originalConvPreview }
                  : c,
              )
            : s.conversations;
        return {
          messages,
          conversations,
          error: "Не удалось отредактировать сообщение",
        };
      });
    }
  },

  // ── Delete message ────────────────────────────────────────────────────
  deleteMessage: async (messageId: string) => {
    const { selectedConversationId, me } = get();
    if (!selectedConversationId) return;
    const conversationId = selectedConversationId;

    // A queued message has no server row yet: deleting it must drop it from the
    // outbox, otherwise the retry would resurrect it after the bubble is gone.
    const local = get().messages.find(
      (m) => m.id === messageId && (m.localStatus === "sending" || m.localStatus === "failed"),
    );
    if (local?.client_id) {
      // A failed upload keeps its local files for «Повторить»; deleting the
      // bubble means they will never be sent, so free them now.
      releaseStagedBatch(local.client_id);
      if (me) void deleteOutbox(outboxKey(me.id, local.conversation_id, local.client_id));
      // The request may already be on the wire: the send response will delete
      // the row the server just created instead of showing it again.
      markSendCancelled(local.client_id);
      set((s) => {
        const wasLast = s.messages[s.messages.length - 1]?.id === messageId;
        const messages = s.messages.filter((m) => m.id !== messageId);
        const conversations =
          wasLast && s.selectedConversationId === local.conversation_id
            ? s.conversations.map((c) =>
                c.id === local.conversation_id
                  ? { ...c, ...previewAfterRemoval(messages) }
                  : c,
              )
            : s.conversations;
        return { messages, conversations };
      });
      return;
    }

    const removed = get().messages.find((m) => m.id === messageId) ?? null;
    // Already gone (a double tap, or another device was faster): nothing to
    // animate and nothing to ask the server twice.
    if (!removed || removed.deleting) return;

    const pinnedBefore = get().conversations.find((c) => c.id === conversationId)?.pinned_message_id ?? null;

    // Telegram-fast, still graceful: the bubble starts crumbling in this frame
    // and the row disappears when the exit ends (≈200ms), so the list closes the
    // gap smoothly instead of jumping. The chat-list line and the pin go at
    // once — the reader never waits for either.
    setNotePinnedLocally(conversationId, messageId, false);
    markMessageDeleting(conversationId, messageId);
    scheduleDeleteFinalize(conversationId, messageId);

    try {
      await messengerApi.deleteMessage(conversationId, messageId);
      // Only a confirmed delete is remembered: a failure must be able to bring
      // the message back (the journal would otherwise hide it forever).
      rememberDeletedMessage(messageId);
    } catch {
      // A failed delete must never eat the message. The exit is already on
      // screen, so the row is re-created after it finishes — resurrecting the
      // same DOM node would keep the dead exit styles on it.
      if (!deletedJournal().has(messageId)) {
        const restore = () => {
          if (get().selectedConversationId !== conversationId) return;
          if (deletedJournal().has(messageId)) return;
          const existing = get().messages.find((m) => m.id === messageId);
          if (existing) {
            // Another path already brought it back: only clear the flag.
            set((s) => ({
              messages: s.messages.map((m) => (m.id === messageId ? { ...m, deleting: false } : m)),
            }));
            return;
          }
          if (removed.notesPinned) setNotePinnedLocally(conversationId, messageId, true);
          set((s) => {
            const messages = sortBySentAt([...s.messages, removed]);
            cacheCurrentMessages(s.me?.id ?? null, conversationId, messages);
            return {
              messages,
              conversations: s.conversations.map((c) =>
                c.id === conversationId
                  ? {
                      ...c,
                      ...previewAfterRemoval(messages),
                      pinned_message_id: pinnedBefore === messageId ? messageId : c.pinned_message_id,
                    }
                  : c,
              ),
            };
          });
        };
        if (deleteExits.has(messageId)) {
          // Let the exit finish first (it owns the row's DOM).
          window.setTimeout(restore, deleteExitDuration() + 60);
        } else {
          cancelDeleteFinalize(messageId);
          restore();
        }
        void get().loadPinnedMessages(conversationId);
      }
      set({ error: "Не удалось удалить сообщение" });
    }
  },

  /** The exit finished: the row leaves the list (and the cache) for good. */
  finalizeDeletedMessage: (conversationId, messageId) => {
    set((s) => {
      if (!s.messages.some((m) => m.id === messageId)) return s;
      const messages = s.messages.filter((m) => m.id !== messageId);
      cacheCurrentMessages(s.me?.id ?? null, conversationId, messages);
      return { messages };
    });
  },

  // ── Mark read ─────────────────────────────────────────────────────────
  markRead: async (messageId: string) => {
    const { selectedConversationId } = get();
    if (!selectedConversationId) return;
    try {
      await messengerApi.markRead(selectedConversationId, messageId);
      set((s) => ({
        conversations: s.conversations.map((c) =>
          c.id === selectedConversationId ? { ...c, unread_count: 0 } : c,
        ),
      }));
    } catch {
      // Ignore — non-critical
    }
  },

  // ── Mark delivered ────────────────────────────────────────────────────
  markDelivered: async (messageId: string) => {
    const { selectedConversationId } = get();
    if (!selectedConversationId) return;
    try {
      await messengerApi.markDelivered(selectedConversationId, messageId);
    } catch {
      // Ignore
    }
  },

  // ── Create/find conversation ──────────────────────────────────────────
  createConversation: async (userId: string) => {
    try {
      const resp = await messengerApi.getOrCreateConversation(userId);
      const convId = resp.conversation_id;
      // The list cache is TTL-fresh, so a brand-new 1:1 chat may be missing
      // from it. Reload past the TTL and, if a stale in-flight request won,
      // ensure the newly created conversation is present before selecting it —
      // otherwise `?user=` deep links land on the list with no open chat.
      await get().loadConversations({ force: true });
      if (!get().conversations.some((c) => c.id === convId)) {
        await get().ensureConversation(convId);
      }
      return convId;
    } catch (e) {
      set({ error: "Не удалось открыть диалог" });
      return null;
    }
  },

  // ── Get or create the personal notes chat ─────────────────────────────
  ensureNotesConversation: async () => {
    try {
      const resp = await messengerApi.getOrCreateNotes();
      // The notes chat may have just been created on the server: a cached list
      // (30s TTL) predates it, and selecting an id missing from `conversations`
      // leaves ChatView showing the empty state. Force a fresh list.
      await get().loadConversations({ force: true });
      if (!get().conversations.some((c) => c.id === resp.conversation_id)) {
        await get().ensureConversation(resp.conversation_id);
      }
      return resp.conversation_id;
    } catch (e) {
      set({ error: "Не удалось открыть Заметки" });
      return null;
    }
  },

  // ── Delete chat / clear history (chat-list long-press menu) ───────────
  deleteConversation: async (conversationId) => {
    try {
      await messengerApi.deleteConversation(conversationId);
      dropGoneConversation(conversationId);
      return true;
    } catch {
      set({ error: "Не удалось удалить чат" });
      return false;
    }
  },

  clearConversationHistory: async (conversationId) => {
    try {
      await messengerApi.clearConversationHistory(conversationId);
      const ownerId = get().me?.id ?? null;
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
      set((s) => {
        const receipts = new Map(s.receipts);
        receipts.delete(conversationId);
        const isOpen = s.selectedConversationId === conversationId;
        return {
          conversations: s.conversations.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  last_message_at: null,
                  last_message_preview: null,
                  last_message_sender_id: null,
                  pinned_message_id: null,
                  unread_count: 0,
                  last_read_at: null,
                }
              : c,
          ),
          receipts,
          ...(isOpen
            ? {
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
      return true;
    } catch {
      set({ error: "Не удалось очистить историю" });
      return false;
    }
  },

  // ── Toggle pin ────────────────────────────────────────────────────────
  togglePin: async (messageId: string) => {
    const { selectedConversationId, messages, pinnedMessages } = get();
    if (!selectedConversationId) return;
    const target = messages.find((m) => m.id === messageId)
      ?? pinnedMessages.find((m) => m.id === messageId)
      ?? null;
    // Optimistic strip: the tap answers in the same frame; the server response
    // then carries the authoritative ordered ids.
    const wasPinned = pinnedMessages.some((m) => m.id === messageId);
    const optimistic = wasPinned
      ? pinnedMessages.filter((m) => m.id !== messageId)
      : (target ? [target, ...pinnedMessages.filter((m) => m.id !== messageId)] : pinnedMessages);
    set((s) => ({
      pinnedMessages: optimistic,
      conversations: s.conversations.map((c) =>
        c.id === selectedConversationId
          ? { ...c, pinned_message_id: optimistic[0]?.id ?? null }
          : c,
      ),
    }));
    try {
      const resp = await messengerApi.togglePin(selectedConversationId, messageId);
      if (get().selectedConversationId !== selectedConversationId) return;
      set((s) => ({
        conversations: s.conversations.map((c) =>
          c.id === selectedConversationId ? { ...c, pinned_message_id: resp.pinned_message_id ?? null } : c,
        ),
      }));
      if (resp.pinned_message_ids) {
        const ids = new Set(resp.pinned_message_ids);
        // Drop unpinned locally, then let the authoritative fetch restore any
        // pinned message outside the loaded window (or edited text).
        set((s) => ({ pinnedMessages: s.pinnedMessages.filter((m) => ids.has(m.id)) }));
      }
      await get().loadPinnedMessages(selectedConversationId);
    } catch {
      // Roll back the optimistic state.
      set((s) => ({
        pinnedMessages,
        conversations: s.conversations.map((c) =>
          c.id === selectedConversationId
            ? { ...c, pinned_message_id: pinnedMessages[0]?.id ?? null }
            : c,
        ),
        error: "Не удалось закрепить сообщение",
      }));
    }
  },

  loadPinnedMessages: async (conversationId) => {
    if (!conversationId) return;
    const conv = get().conversations.find((c) => c.id === conversationId);
    // Notes keep their own encrypted, device-local pin index.
    if (conv?.is_notes) {
      if (get().selectedConversationId === conversationId) set({ pinnedMessages: [] });
      return;
    }
    try {
      const pins = await messengerApi.getPinnedMessages(conversationId);
      if (get().selectedConversationId !== conversationId) return;
      const visible = pins.filter((m) => !m.is_deleted && !isMessageDeleted(m.id));
      set((s) => ({
        pinnedMessages: visible,
        conversations: s.conversations.map((c) =>
          c.id === conversationId ? { ...c, pinned_message_id: visible[0]?.id ?? null } : c,
        ),
      }));
    } catch {
      // Keep whatever strip state we already have; pins are non-critical.
    }
  },

  // ── Reactions ────────────────────────────────────────────────────────
  toggleReaction: async (messageId, emoji) => {
    const { me, selectedConversationId, messages } = get();
    if (!me || !selectedConversationId) return;
    const message = messages.find((entry) => entry.id === messageId);
    if (!message) return;

    // Optimistic: the chip flips under the finger. The server's answer replaces
    // the whole list, so a lost race cannot leave a wrong count behind.
    const before = message.reactions;
    const viewer: ReactionUser = { id: me.id, username: me.username };
    get().updateMessage(messageId, {
      reactions: applyReaction(before, emoji, viewer, "toggle", me.id),
    });
    noteReactionUsed(emoji);

    try {
      const result = await messengerApi.toggleReaction(selectedConversationId, messageId, emoji);
      get().updateMessage(messageId, { reactions: replaceChips(result.reactions) });
    } catch {
      // Silent rollbacks are how the first version of this looked "broken":
      // the chip flipped back and nothing said why.
      get().updateMessage(messageId, { reactions: before });
      toast.error("Не удалось поставить реакцию");
    }
  },

  applyReactionEvent: (event) => {
    const { me, messages } = get();
    const message = messages.find((entry) => entry.id === event.message_id);
    if (!message) return;
    const viewerId = me?.id ?? "";
    const user: ReactionUser = { id: event.user_id, username: event.username };
    get().updateMessage(event.message_id, {
      reactions: applyReaction(message.reactions, event.emoji, user, event.action, viewerId),
    });
  },

  // ── Voice notes ─────────────────────────────────────────────────────
  markVoiceListened: async (messageId) => {
    const { me, selectedConversationId, messages } = get();
    if (!me || !selectedConversationId) return;
    const message = messages.find((entry) => entry.id === messageId);
    if (!message) return;
    const listeners = message.voiceListenedBy ?? [];
    if (listeners.includes(me.id)) return;

    // Optimistic: the dot goes away under the finger, then the server confirms
    // and the peer's device learns about it over the conversation room.
    get().updateMessage(messageId, { voiceListenedBy: [...listeners, me.id] });
    try {
      await messengerApi.markVoiceListened(selectedConversationId, messageId);
    } catch {
      get().updateMessage(messageId, { voiceListenedBy: listeners });
    }
  },

  applyVoiceListenedEvent: (event) => {
    const message = get().messages.find((entry) => entry.id === event.message_id);
    if (!message) return;
    const listeners = message.voiceListenedBy ?? [];
    if (listeners.includes(event.user_id)) return;
    get().updateMessage(event.message_id, { voiceListenedBy: [...listeners, event.user_id] });
  },

  // ── Notes metadata (pin / reaction tags, client-side E2E) ────────────
  setNotesMeta: async (messageId, meta) => {
    const { selectedConversationId, me } = get();
    if (!selectedConversationId) return;
    const original = get().messages.find((m) => m.id === messageId);
    if (!original) return;
    const seen = new Set<string>();
    const reactions = (meta.reactions ?? [])
      .map((emoji) => emoji.trim())
      .filter((emoji) => {
        if (!emoji || seen.has(emoji)) return false;
        seen.add(emoji);
        return true;
      });
    const normalized: NotesMeta = {
      pinned: Boolean(meta.pinned),
      ...(reactions.length > 0 ? { reactions } : {}),
    };
    const apply = (patch: Partial<MessageView>) =>
      set((s) => ({
        messages: s.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)),
      }));
    const conversationId = selectedConversationId;
    // Optimistic update — the notes chat feels instant.
    apply({
      notesPinned: normalized.pinned,
      notesReactions: reactions,
      reactions: notesReactionsToChips(reactions, me),
    });
    setNotePinnedLocally(conversationId, messageId, normalized.pinned);
    if (!normalized.pinned) {
      set((s) => ({ pinnedNotes: s.pinnedNotes.filter((m) => m.id !== messageId) }));
    }
    try {
      const wire = await encryptNotesMeta(normalized, conversationId);
      await messengerApi.updateNotesMeta(conversationId, messageId, wire);
    } catch {
      // Revert on failure so the UI never shows state the server lacks.
      apply({
        notesPinned: original.notesPinned ?? false,
        notesReactions: original.notesReactions ?? [],
        reactions: original.reactions ?? [],
      });
      setNotePinnedLocally(conversationId, messageId, Boolean(original.notesPinned));
      set({ error: "Не удалось сохранить настройки заметки" });
    }
  },

  toggleNotesPin: async (messageId) => {
    const message = get().messages.find((m) => m.id === messageId);
    if (!message) return;
    if (!hasNotesKey()) {
      toast.error("Сначала открой заметки по парольной фразе");
      return;
    }
    await get().setNotesMeta(messageId, {
      pinned: !message.notesPinned,
      reactions: message.notesReactions ?? [],
    });
  },

  toggleNotesReaction: async (messageId, emoji) => {
    const emojiTrimmed = emoji.trim();
    if (!emojiTrimmed) return;
    const message = get().messages.find((m) => m.id === messageId);
    if (!message) return;
    if (!hasNotesKey()) {
      toast.error("Сначала открой заметки по парольной фразе");
      return;
    }
    const current = message.notesReactions ?? [];
    let reactions: string[];
    if (current.includes(emojiTrimmed)) {
      reactions = current.filter((entry) => entry !== emojiTrimmed);
    } else {
      reactions = [...current, emojiTrimmed];
      if (reactions.length > MAX_MY_REACTIONS) {
        reactions = reactions.slice(reactions.length - MAX_MY_REACTIONS);
      }
    }
    await get().setNotesMeta(messageId, {
      pinned: Boolean(message.notesPinned),
      reactions,
    });
  },

  reencryptNotesWithActiveKey: async (conversationId, previousRawKey) => {
    const all: MessageView[] = [];
    const seen = new Set<string>();
    let before: string | undefined;
    for (let page = 0; page < 200; page += 1) {
      const batch = await messengerApi.getMessages(conversationId, before);
      if (!batch || batch.length === 0) break;
      for (const message of batch) {
        if (seen.has(message.id)) continue;
        seen.add(message.id);
        all.push(message);
      }
      if (batch.length < 50) break;
      const oldest = batch.reduce((a, b) =>
        Date.parse(a.sent_at) <= Date.parse(b.sent_at) ? a : b,
      );
      if (!oldest?.id || oldest.id === before) break;
      before = oldest.id;
    }

    let migrated = 0;
    let stillLocked = 0;
    for (const raw of all) {
      if (raw.is_deleted) continue;
      if (raw.content && raw.content.startsWith("e2enote1:")) {
        const activePlain = await decryptNote(raw.content, conversationId);
        if (activePlain === null) {
          const oldPlain = await decryptNoteWithRawKey(raw.content, conversationId, previousRawKey);
          if (oldPlain === null) {
            stillLocked += 1;
          } else {
            const nextWire = await encryptNote(oldPlain, conversationId);
            await messengerApi.editMessage(conversationId, raw.id, nextWire);
            migrated += 1;
          }
        }
      }
      if (raw.notes_meta) {
        const activeMeta = await decryptNotesMeta(raw.notes_meta, conversationId);
        if (!activeMeta) {
          const oldMeta = await decryptNotesMetaWithRawKey(
            raw.notes_meta,
            conversationId,
            previousRawKey,
          );
          if (oldMeta) {
            const nextMeta = await encryptNotesMeta(
              { pinned: oldMeta.pinned, reactions: oldMeta.reactions },
              conversationId,
            );
            await messengerApi.updateNotesMeta(conversationId, raw.id, nextMeta);
          }
        }
      }
    }

    if (get().selectedConversationId === conversationId) {
      await get().loadMessages(conversationId);
    }
    await get().loadConversations({ force: true });
    return { migrated, stillLocked };
  },

  // ── Notes pinned strip ────────────────────────────────────────────────
  // Pins live in the client-encrypted meta, so the server cannot list them. The
  // device keeps the ids; this hydrates the ones beyond the loaded page with a
  // single bounded request. Deleted/unpinned notes are pruned from the index.
  loadPinnedNotes: async (conversationId) => {
    const ids = readPinnedNoteIds(conversationId);
    if (ids.length === 0) {
      set({ pinnedNotes: [] });
      return;
    }

    const loadedPinned = new Set(
      get().selectedConversationId === conversationId
        ? get().messages.filter((m) => m.notesPinned && !m.is_deleted).map((m) => m.id)
        : [],
    );
    const missing = ids.filter((id) => !loadedPinned.has(id));
    if (missing.length === 0) {
      set({ pinnedNotes: [] });
      return;
    }

    try {
      const raw = await messengerApi.getMessagesByIds(conversationId, missing.slice(0, 50));
      const decrypted = await decryptNotesMessages(conversationId, raw);
      const view = decrypted.filter((m) => m.notesPinned && !m.is_deleted);
      // A pinned id the server no longer returns (or that reports pinned=false)
      // is stale — drop it from the device index for good.
      const fresh = new Set(view.map((m) => m.id));
      writePinnedNoteIds(
        conversationId,
        ids.filter((id) => !missing.includes(id) || fresh.has(id)),
      );
      if (get().selectedConversationId !== conversationId) return;
      set({ pinnedNotes: view });
    } catch {
      // Best-effort: the strip simply shows the pins already in the page.
    }
  },

  // ── Favorite → notes mirror (issue #509) ──────────────────────────────
  // These run in the BACKGROUND, from the feed/wall, where the messenger may
  // not be initialized and a different chat may be open. So they deliberately
  // avoid sendMessage's optimistic insert into `s.messages` (the selected
  // conversation) and never touch `me`.
  createFavoriteNote: async (content, meta) => {
    try {
      const convId = await get().ensureNotesConversation();
      if (!convId) return null;

      // Idempotency: if the notes chat is open and already shows this note
      // (e.g. a WS echo landed first), don't create a second one.
      if (get().selectedConversationId === convId && get().messages.some((m) => m.content === content)) {
        return null;
      }

      // Encrypting is a write, so this may mint the device key on first use —
      // intended for the first favorite note on a fresh device.
      const wireContent = await encryptNote(content, convId);
      const clientId = `fav_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const msg = await messengerApi.sendMessage(convId, wireContent, clientId);

      // Meta is separate from the body: a meta failure must not lose the note.
      try {
        const wireMeta = await encryptNotesMeta(meta, convId);
        await messengerApi.updateNotesMeta(convId, msg.id, wireMeta);
      } catch {
        // Note created without organization meta — leave it visible.
      }

      // Hash → id, so a later unfavorite is O(1) instead of a 200-page scan.
      rememberFavoriteNoteId(content, msg.id);
      if (meta.pinned) setNotePinnedLocally(convId, msg.id, true);
      set((s) => {
        // Only ever touch the OPEN conversation's list — never leak the note
        // into a different chat that happens to be selected.
        if (s.selectedConversationId !== convId) return s;
        if (s.messages.some((m) => m.id === msg.id || m.client_id === clientId)) return s;
        const optimistic: MessageView = {
          ...msg,
          content,
          notesPinned: Boolean(meta.pinned),
          notesReactions: meta.reactions ?? [],
          reactions: notesReactionsToChips(meta.reactions, get().me),
        };
        const messages = [...s.messages, optimistic].sort(
          (a, b) => new Date(a.sent_at).getTime() - new Date(b.sent_at).getTime(),
        );
        rememberLatestEventId(convId, messages);
        // Notes are device-encrypted — never persisted to IndexedDB.
        return { messages };
      });
      return msg.id;
    } catch {
      return null;
    }
  },

  deleteFavoriteNote: async (content) => {
    try {
      let convId = get().conversations.find((c) => c.is_notes)?.id ?? null;
      if (!convId) {
        // Discover the notes chat without creating it (POST /notes would).
        await get().loadConversations();
        convId = get().conversations.find((c) => c.is_notes)?.id ?? null;
      }
      if (!convId) return;

      // Fast path: the open notes chat already holds decrypted plaintext.
      let messageId: string | null = null;
      if (get().selectedConversationId === convId) {
        const hit = get().messages.find((m) => !m.is_deleted && m.content === content);
        if (hit) messageId = hit.id;
      }

      // O(1) path: the device remembered which note mirrored this favorite.
      if (!messageId) messageId = readFavoriteNoteId(content);
      // Fallback: a recently opened notes chat is already decrypted in memory.
      // Neither path walks history — the old one paged up to 200 times.
      if (!messageId) {
        const recent = readRecentMessages(get().me?.id ?? null, convId);
        const hit = recent?.find((m) => !m.is_deleted && m.content === content);
        if (hit) messageId = hit.id;
      }
      if (!messageId) return;

      await messengerApi.deleteMessage(convId, messageId);
      rememberDeletedMessage(messageId);
      forgetFavoriteNoteId(content);
      setNotePinnedLocally(convId, messageId, false);
      const ownerId = get().me?.id ?? null;
      set((s) => {
        const pinnedMessages = s.pinnedMessages.filter((m) => m.id !== messageId);
        const pinnedNotes = s.pinnedNotes.filter((m) => m.id !== messageId);
        if (s.selectedConversationId !== convId) {
          // Background delete: drop the in-memory warm snapshot so opening the
          // notes chat never paints the message again (the journal also keeps
          // the persisted cache filtered).
          evictRecentConversation(ownerId, convId);
          return { pinnedMessages, pinnedNotes };
        }
        const wasLast = s.messages[s.messages.length - 1]?.id === messageId;
        const messages = s.messages.filter((m) => m.id !== messageId);
        cacheCurrentMessages(ownerId, convId, messages);
        const conversations = wasLast
          ? s.conversations.map((c) =>
              c.id === convId ? { ...c, ...previewAfterRemoval(messages) } : c,
            )
          : s.conversations;
        return { messages, pinnedNotes, pinnedMessages, conversations };
      });
    } catch {
      // Best-effort — the unfavorite already succeeded.
    }
  },

  // ── Load receipts (debounced) ─────────────────────────────────────────
  loadReceipts: async (conversationId: string) => {
    const now = Date.now();
    const last = lastReceiptsLoad.get(conversationId) ?? 0;
    if (now - last < RECEIPTS_COOLDOWN_MS) return;
    lastReceiptsLoad.set(conversationId, now);

    try {
      const rows = await messengerApi.getReceipts(conversationId);
      set((s) => {
        const next = new Map(s.receipts);
        next.set(conversationId, rows);
        return { receipts: next };
      });
    } catch {
      // Ignore
    }
  },

  applyReadReceiptEvent: (event) => {
    const { me } = get();
    if (!event.conversation_id || !event.user_id) return;
    if (me?.id && event.user_id === me.id) return;
    const readAt = event.read_at || new Date().toISOString();

    set((s) => {
      // 1. Update conversation's other_last_read_at for the 1:1 list checkmark.
      const conversations = s.conversations.map((c) => {
        if (c.id !== event.conversation_id) return c;
        if (c.other_last_read_at && Date.parse(c.other_last_read_at) > Date.parse(readAt)) {
          return c;
        }
        return { ...c, other_last_read_at: readAt };
      });

      // 2. If this conversation is open, update receipts in O(1) for all messages up to message_id.
      if (s.selectedConversationId !== event.conversation_id) {
        return { conversations };
      }

      const targetMsg = s.messages.find((m) => m.id === event.message_id);
      const existing = s.receipts.get(event.conversation_id) ?? [];
      const byMsg = new Map<string, ReceiptRow>();
      for (const r of existing) {
        byMsg.set(`${r.message_id}:${r.user_id}`, r);
      }

      // Bulk-apply only when the read-line target is in the loaded window: its
      // sent_at is the prefix boundary. When the target is outside the window
      // (older history not loaded yet), falling back to the event timestamp
      // would mark every newer loaded message as read — false receipts.
      if (targetMsg) {
        const cutoffMs = Date.parse(targetMsg.sent_at);
        for (const m of s.messages) {
          if (m.sender_user_id === event.user_id || m.is_deleted) continue;
          if (Number.isFinite(cutoffMs) && Date.parse(m.sent_at) > cutoffMs && m.id !== event.message_id) {
            continue;
          }
          const key = `${m.id}:${event.user_id}`;
          const prev = byMsg.get(key);
          byMsg.set(key, {
            message_id: m.id,
            user_id: event.user_id,
            delivered_at: prev?.delivered_at ?? readAt,
            read_at: prev?.read_at ?? readAt,
          });
        }
      }
      // Also ensure the explicit message_id has a receipt even if not in the current window
      if (event.message_id) {
        const key = `${event.message_id}:${event.user_id}`;
        const prev = byMsg.get(key);
        byMsg.set(key, {
          message_id: event.message_id,
          user_id: event.user_id,
          delivered_at: prev?.delivered_at ?? readAt,
          read_at: prev?.read_at ?? readAt,
        });
      }

      const nextReceipts = new Map(s.receipts);
      nextReceipts.set(event.conversation_id, [...byMsg.values()]);
      return { conversations, receipts: nextReceipts };
    });
  },

  applyDeliveryReceiptEvent: (event) => {
    const { me } = get();
    if (!event.conversation_id || !event.user_id) return;
    if (me?.id && event.user_id === me.id) return;
    const deliveredAt = event.delivered_at || new Date().toISOString();

    set((s) => {
      const conversations = s.conversations.map((c) => {
        if (c.id !== event.conversation_id) return c;
        if (c.other_last_delivered_at && Date.parse(c.other_last_delivered_at) > Date.parse(deliveredAt)) {
          return c;
        }
        return { ...c, other_last_delivered_at: deliveredAt };
      });

      if (s.selectedConversationId !== event.conversation_id) {
        return { conversations };
      }

      const targetMsg = s.messages.find((m) => m.id === event.message_id);
      const existing = s.receipts.get(event.conversation_id) ?? [];
      const byMsg = new Map<string, ReceiptRow>();
      for (const r of existing) {
        byMsg.set(`${r.message_id}:${r.user_id}`, r);
      }

      if (targetMsg) {
        const cutoffMs = Date.parse(targetMsg.sent_at);
        for (const m of s.messages) {
          if (m.sender_user_id === event.user_id || m.is_deleted) continue;
          if (Number.isFinite(cutoffMs) && Date.parse(m.sent_at) > cutoffMs && m.id !== event.message_id) {
            continue;
          }
          const key = `${m.id}:${event.user_id}`;
          const prev = byMsg.get(key);
          byMsg.set(key, {
            message_id: m.id,
            user_id: event.user_id,
            delivered_at: prev?.delivered_at ?? deliveredAt,
            read_at: prev?.read_at ?? null,
          });
        }
      }
      if (event.message_id) {
        const key = `${event.message_id}:${event.user_id}`;
        const prev = byMsg.get(key);
        byMsg.set(key, {
          message_id: event.message_id,
          user_id: event.user_id,
          delivered_at: prev?.delivered_at ?? deliveredAt,
          read_at: prev?.read_at ?? null,
        });
      }

      const nextReceipts = new Map(s.receipts);
      nextReceipts.set(event.conversation_id, [...byMsg.values()]);
      return { conversations, receipts: nextReceipts };
    });
  },

  applyConversationUpdatedEvent: (event) => {
    if (!event.conversation_id) return;
    if (event.pins_changed && get().selectedConversationId === event.conversation_id) {
      void get().loadPinnedMessages(event.conversation_id);
    }
    // Both cases need the authoritative snapshot: the encryption mode is
    // security-relevant, and a preview change carries ciphertext the device
    // must decrypt (an event payload would leak the server's stored blob into
    // the list). One refetch covers either.
    const securityRelevant =
      event.encryption_mode === "server" || event.encryption_mode === "e2e";
    if (securityRelevant || event.preview_changed) {
      void get().loadConversations({ force: true });
    }
  },

  // ── Local actions ─────────────────────────────────────────────────────
  selectConversation: (id) => {
    // Invalidate in-flight cache/network responses before switching so a slow
    // previous conversation can never overwrite the newly selected one.
    messageLoadGeneration++;
    loadMoreRequestGeneration++;
    // Flush pending reads/delivered before switching so DB stays in sync
    flushPending();
    flushPendingReads();
    // Clear messages immediately to prevent stale messages from previous conversation
    const openingUnreadCount = id
      ? get().conversations.find((conversation) => conversation.id === id)?.unread_count ?? 0
      : 0;
    // Recent chats paint in this very commit: no skeleton, no empty frame.
    // The network refresh below stays authoritative and replaces this snapshot.
    const warm = id ? readRecentMessages(get().me?.id ?? null, id) : null;
    set({
      selectedConversationId: id,
      openingUnreadCount,
      messages: warm ?? [],
      pinnedNotes: [],
      pinnedMessages: [],
      hasMoreMessages: true,
      isLoadingMore: false,
      isMessagesLoading: !warm && !!id,
      conversations: get().conversations.map((conversation) =>
        conversation.id === id ? { ...conversation, unread_count: 0 } : conversation,
      ),
    });
    if (id) {
      const conv = get().conversations.find((c) => c.id === id);
      if (!conv?.is_notes) void get().loadPinnedMessages(id);
      get().loadMessages(id);
      get().loadReceipts(id);
    }
  },

  setError: (error) => set({ error }),

  addMessage: (message) => {
    // A deleted message must never come back: not from a stale cache, not from
    // an echo that was already in flight when the reader deleted it.
    if (message.is_deleted || deletedJournal().has(message.id)) return;
    if (message.client_id && hasCancelledSend(message.client_id)) return;
    const apply = (finalMessage: MessageView) => {
      set((s) => {
        // Dedup
        if (s.messages.some((m) => m.id === message.id || m.client_id === message.client_id)) return s;
        // Only the conversation on screen may take the arrival. A background
        // chat updates its list preview elsewhere; appending here would write
        // `messages` — the *open* chat's rows, or nothing at all — into the
        // arrival's LRU snapshot. Opening that chat then seeded its window from
        // a one-message cache and showed only that message.
        if (s.selectedConversationId !== message.conversation_id) return s;
        // Fast in-order append (no full re-sort); falls back to a merge on
        // clock skew.
        const messages = appendMessages(s.messages, [finalMessage]);
        rememberLatestEventId(message.conversation_id, messages);
        cacheCurrentMessages(s.me?.id ?? null, message.conversation_id, messages);
        return { messages };
      });
    };
    if (!notesConversationExists(message.conversation_id)) {
      if (!e2eConversationExists(message.conversation_id)) {
        apply(message);
        return;
      }
      // E2E WS payloads carry opaque ciphertext — decrypt before showing.
      void (async () => {
        if (!message.content || !parseE2EEnvelope(message.content)) {
          apply(message);
          return;
        }
        const conv = get().conversations.find((c) => c.id === message.conversation_id);
        const peerKey = conv?.other_user_id ? await getE2EPeerKey(conv.other_user_id) : null;
        const content = peerKey
          ? (await decryptE2EMessage(message.content, peerKey, message.conversation_id, message.sender_user_id)) ?? E2E_LOCKED
          : E2E_LOCKED;
        apply({ ...message, content });
      })();
      return;
    }
    // Notes WS payloads carry the client ciphertext — decrypt before showing.
    void (async () => {
      const content = message.content
        ? (await decryptNote(message.content, message.conversation_id)) ?? NOTES_LOCKED
        : message.content;
      apply({ ...message, content });
    })();
  },

  updateMessage: (id, updates) => {
    const apply = (finalUpdates: Partial<MessageView>) => {
      set((s) => {
        const messages = s.messages.map((m) => (m.id === id ? { ...m, ...finalUpdates } : m));
        const changed = messages.some((m, index) => m !== s.messages[index]);
        const pinnedMessages = s.pinnedMessages.some((m) => m.id === id)
          ? s.pinnedMessages.map((m) => (m.id === id ? { ...m, ...finalUpdates } : m))
          : s.pinnedMessages;
        if (changed && s.selectedConversationId) cacheCurrentMessages(s.me?.id ?? null, s.selectedConversationId, messages);
        return { messages, pinnedMessages };
      });
    };
    const content = updates.content;
    const conversationId = get().selectedConversationId;
    if (conversationId && notesConversationExists(conversationId)) {
      if (updates.notes_meta !== undefined) {
        // WS notes-meta events carry the client ciphertext — decrypt first and
        // never keep the wire blob on the readable message.
        void (async () => {
          const meta = await decryptNotesMeta(updates.notes_meta, conversationId);
          if (!meta) {
            apply({
              ...updates,
              notes_meta: undefined,
              notesPinned: false,
              notesReactions: [],
              reactions: [],
            });
            return;
          }
          const reactions = meta.reactions ?? [];
          apply({
            ...updates,
            notes_meta: undefined,
            notesPinned: meta.pinned ?? false,
            notesReactions: reactions,
            reactions: notesReactionsToChips(reactions, get().me),
          });
        })();
        return;
      }
      if (content !== undefined) {
        // WS edit events for notes carry the client ciphertext — decrypt first.
        void (async () => {
          const decrypted = (await decryptNote(content, conversationId)) ?? NOTES_LOCKED;
          apply({ ...updates, content: decrypted });
        })();
        return;
      }
    }
    if (conversationId && e2eConversationExists(conversationId) && content !== undefined) {
      // WS edit events for E2E chats carry opaque ciphertext — decrypt first.
      void (async () => {
        if (!parseE2EEnvelope(content)) {
          apply(updates);
          return;
        }
        const target = get().messages.find((m) => m.id === id);
        const conv = get().conversations.find((c) => c.id === conversationId);
        const peerKey = conv?.other_user_id ? await getE2EPeerKey(conv.other_user_id) : null;
        const senderId = target?.sender_user_id ?? "";
        const decrypted = peerKey ? await decryptE2EMessage(content, peerKey, conversationId, senderId) : null;
        apply({ ...updates, content: decrypted ?? E2E_LOCKED });
      })();
      return;
    }
    apply(updates);
  },

  removeMessage: (id) => {
    // A message deleted anywhere is deleted everywhere: the id is journaled so
    // no local cache (LRU or IndexedDB) can paint it again.
    rememberDeletedMessage(id);
    const target = get().messages.find((m) => m.id === id);
    if (target && target.conversation_id === get().selectedConversationId) {
      // The peer deleted it: the bubble breaks apart here too, then the row
      // leaves. A local delete already owns the timer — never restart it.
      if (!target.deleting) {
        setNotePinnedLocally(target.conversation_id, id, false);
        markMessageDeleting(target.conversation_id, id);
        scheduleDeleteFinalize(target.conversation_id, id);
      }
      return;
    }
    // Not the open chat: the server's `preview_changed` refresh owns the list
    // line; only the pinned strips need an immediate answer.
    set((s) => ({
      pinnedNotes: s.pinnedNotes.filter((m) => m.id !== id),
      pinnedMessages: s.pinnedMessages.filter((m) => m.id !== id),
    }));
  },

  setTyping: (userId, username, isTyping, conversationId) => {
    const timerKey = `${conversationId ?? ""}:${userId}`;
    if (isTyping) {
      // Clear any existing timer for this user in this conversation
      const existing = typingTimers.get(timerKey);
      if (existing) clearTimeout(existing);

      // Set new auto-clear timer
      const timer = setTimeout(() => {
        typingTimers.delete(timerKey);
        useMessengerStore.getState().setTyping(userId, username, false, conversationId);
      }, TYPING_TIMEOUT_MS);
      typingTimers.set(timerKey, timer);

      set((s) => ({
        typingUsers: {
          ...s.typingUsers,
          [userId]: {
            user_id: userId,
            username,
            is_typing: true,
            timestamp: Date.now(),
            conversation_id: conversationId ?? null,
          },
        },
      }));
    } else {
      // Clear timer and remove typing state (for this conversation, or any if
      // the caller did not identify one)
      for (const [key, timer] of typingTimers) {
        if (key.endsWith(`:${userId}`) && (!conversationId || key.startsWith(`${conversationId}:`))) {
          clearTimeout(timer);
          typingTimers.delete(key);
        }
      }
      set((s) => {
        const current = s.typingUsers[userId];
        if (
          conversationId &&
          current?.conversation_id &&
          current.conversation_id !== conversationId
        ) {
          // A stale stop from another chat must not clear the current one.
          return s;
        }
        return {
          typingUsers: Object.fromEntries(
            Object.entries(s.typingUsers).filter(([id]) => id !== userId),
          ),
        };
      });
    }
  },

  setUserPresence: (userId, online, lastSeen) => {
    set((s) => {
      // A blocked pair hides presence server-side. An online delta for such a
      // peer is stale by definition: ignore it completely (not even the
      // global online set).
      const presenceHidden = s.conversations.some(
        (c) => !c.is_group && !c.is_notes && c.other_user_id === userId && c.presence_hidden,
      );
      if (presenceHidden && online) return s;
      const onlineUsers = new Set(s.onlineUsers);
      if (online) onlineUsers.add(userId);
      else onlineUsers.delete(userId);
      // Patch only the 1:1 conversation(s) with this peer. When a delta
      // carries no last_seen, keep the last known value (from the snapshot or
      // the REST-loaded conversation) instead of stamping the arrival time.
      const conversations = s.conversations.map((c) => {
        if (c.is_group || c.is_notes || c.other_user_id !== userId) return c;
        // A blocked pair hides presence on the server; a live "online" delta
        // must not resurrect the dot or the header status.
        if (c.presence_hidden && online) return c;
        return {
          ...c,
          other_is_online: online,
          other_last_seen_at: lastSeen ?? c.other_last_seen_at,
        };
      });
      return { onlineUsers, conversations };
    });
  },

  setConversationMuted: (conversationId, muted) => {
    set((s) => ({
      conversations: s.conversations.map((conversation) =>
        conversation.id === conversationId ? { ...conversation, is_muted: muted } : conversation,
      ),
    }));
  },

  setConversationPinned: async (conversationId, pinned) => {
    const current = get().conversations.find((c) => c.id === conversationId);
    if (!current) return false;
    if (Boolean(current.is_pinned) === pinned) return true;
    if (pinned && get().conversations.filter((c) => c.is_pinned).length >= 3) {
      toast.error("Можно закрепить не больше 3 чатов");
      return false;
    }
    const optimisticPinnedAt = pinned ? new Date().toISOString() : null;
    const apply = (isPinned: boolean, pinnedAt: string | null) => {
      set((s) => ({
        conversations: s.conversations
          .map((conversation) =>
            conversation.id === conversationId
              ? { ...conversation, is_pinned: isPinned, pinned_at: pinnedAt }
              : conversation,
          )
          .sort(compareConversations),
      }));
    };
    apply(pinned, optimisticPinnedAt);
    try {
      const resp = await messengerApi.setConversationPinned(conversationId, pinned);
      apply(
        Boolean(resp.pinned),
        resp.pinned_at ?? (resp.pinned ? optimisticPinnedAt : null),
      );
      return true;
    } catch (e) {
      apply(Boolean(current.is_pinned), current.pinned_at ?? null);
      const msg = e instanceof Error ? e.message : "";
      if (/pin limit|limit reached/i.test(msg)) toast.error("Можно закрепить не больше 3 чатов");
      else toast.error(pinned ? "Не удалось закрепить чат" : "Не удалось открепить чат");
      return false;
    }
  },

  setConversationBlockedByMe: (conversationId, blocked) => {
    // As in Telegram, blocking changes nothing about what the blocker sees of
    // the peer: their avatar, history and real presence stay exactly as they
    // were. Only the composer becomes the unblock panel.
    set((s) => ({
      conversations: s.conversations.map((conversation) =>
        conversation.id === conversationId
          ? { ...conversation, blocked_by_me: blocked }
          : conversation,
      ),
    }));
  },

  applyPeerBlocked: (conversationId) => {
    if (!conversationId) return;
    const ownerId = get().me?.id ?? "";
    // Local traces go too: the in-memory LRU, the IndexedDB page and any
    // queued sends for this chat. The peer's content must not survive in a
    // cache the blocked viewer can still open.
    evictRecentConversation(ownerId || null, conversationId);
    void deleteCachedMessages(ownerId, conversationId);
    if (ownerId) {
      void listOutbox(ownerId).then((entries) => {
        for (const entry of entries) {
          if (entry.conversationId === conversationId) void deleteOutbox(entry.key);
        }
      });
    }
    set((s) =>
      s.selectedConversationId === conversationId
        ? { messages: [], hasMoreMessages: false, pinnedNotes: [], pinnedMessages: [] }
        : s,
    );
  },

  updateConversationFromWs: (convId, updates, incrementUnread = false) => {
    const s = get();
    const found = s.conversations.some((c) => c.id === convId);
    if (!found) {
      // Conversation doesn't exist locally yet — fetch it
      s.ensureConversation(convId);
      return;
    }
    set((s2) => {
      const updatedConversations = s2.conversations.map((c) => {
        if (c.id !== convId) return c;
        // WS previews carry the raw (possibly BBCode) wire text — clean it
        // before it reaches the conversation list.
        const updates2 = updates.last_message_preview !== undefined
          ? { ...updates, last_message_preview: sanitizeServerPreview(updates.last_message_preview) }
          : updates;
        const updated = { ...c, ...updates2 };
        if (incrementUnread && s2.selectedConversationId !== convId) {
          updated.unread_count = (c.unread_count ?? 0) + 1;
        } else if (s2.selectedConversationId === convId) {
          // User is viewing this conversation — force unread to 0
          updated.unread_count = 0;
        }
        return updated;
      });
      // Pinned chats stay above the rest; unpinned sort by last message.
      updatedConversations.sort(compareConversations);
      return { conversations: updatedConversations };
    });
  },
}));

// ─── Exported selectors (avoid creating new refs in components) ───────────
export const selectSelectedConversation = (s: MessengerStore) =>
  s.conversations.find((c) => c.id === s.selectedConversationId) ?? null;

export const selectTotalUnread = (s: MessengerStore) =>
  s.conversations.reduce((sum, c) => sum + (c.unread_count ?? 0), 0);

/**
 * The boundary of "unread" for a conversation: the newest timestamp that is known
 * to have been read. The local marker wins when it is later than the server's
 * `last_read_at`, because reading advances locally long before the server
 * confirms it. The unread marker is captured from this value when a chat is
 * opened and stays put for that session (Telegram's rule): it belongs to the
 * moment the reader left off, and the next open — with the read line advanced —
 * simply has no marker to place.
 *
 * Returns `null` when nothing is known to be read (everything is unread).
 */
export function getConversationReadThrough(conversationId: string): string | null {
  hydrateReadThrough(useMessengerStore.getState().me?.id ?? null);
  const local = localReadThrough.get(conversationId) ?? null;
  const fromServer = useMessengerStore.getState().conversations
    .find((c) => c.id === conversationId)?.last_read_at ?? null;
  if (local && fromServer) return Date.parse(local) >= Date.parse(fromServer) ? local : fromServer;
  return local ?? fromServer;
}
