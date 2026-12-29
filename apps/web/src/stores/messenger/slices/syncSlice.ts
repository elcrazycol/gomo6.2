import type { ConversationView, MessageView } from "@/components/messenger/types";
import { messengerApi } from "@/services/messengerApi";
import { hasAttemptedPrefetch, markPrefetchAttempted, readRecentMessages, rememberRecentMessages } from "../recentChats";
import { syncNotesPinIndex } from "../notesIndex";
import { rememberDeletedMessage, withoutDeletedMessages } from "../deletedJournal";
import { getLatestEventId, rememberLatestEventId } from "../eventCursor";
import { decryptE2EMessages, decryptNotesMessages, decryptNotesPreviews, notesConversationExists, opaqueConversationExists } from "../notesRuntime";
import { cacheCurrentMessages, compareConversations, isGoneConversationError, persistMessages, withOutboxEntries } from "../messageHelpers";
import type { MessengerStore } from "../storeTypes";
import { rt, CONVERSATIONS_TTL_MS, MAX_PENDING_OLDER_MESSAGES, pendingOlderPages, canApplyMessageLoad, normalizeConversationUnread, dropGoneConversation, hydrateReadThrough, clearMessengerDataSync, attachOutboxListeners } from "../runtimeState";
import { eventManager } from "@/services/eventManager";
import { loadCachedMessages } from "@/utils/messengerCache";
import { mergeMessages, prependOlder } from "@/components/messenger/core/messageModel";
import { deleteOutbox, listOutbox } from "@/components/messenger/core/outbox";
import type { MessengerSet, MessengerGet } from "../sliceTypes";
import { getMessengerState, setMessengerState } from "../storeContext";

export function createSyncSlice(set: MessengerSet, get: MessengerGet): Partial<MessengerStore> {
  return {
  // ── Init ──────────────────────────────────────────────────────────────
  init: () => {
    if (rt.initInFlight) return rt.initInFlight;
    let generation = rt.sessionGeneration;
    rt.initInFlight = (async () => {
      try {
      const profile = await messengerApi.getMyProfile();
      if (generation !== rt.sessionGeneration) return;
      // A different account took over the tab without a full reload: drop
      // every trace of the previous owner before loading this account.
      const previousOwner = rt.currentOwnerId ?? get().me?.id ?? null;
      if (previousOwner && previousOwner !== profile.id) {
        clearMessengerDataSync(false);
        generation = rt.sessionGeneration;
      }
      rt.currentOwnerId = profile.id;
      set({ me: { id: profile.id, username: profile.username } });
      hydrateReadThrough(profile.id);
      await get().loadConversations();
      if (generation !== rt.sessionGeneration) return;
      // Pending messages from the previous session go out as soon as we can,
      // and the triggers for "the network is back" are armed once.
      attachOutboxListeners();
      void get().flushOutbox();

      // Register callback for EventManager conversation updates (reconnection recovery)
      eventManager.setMessengerCallbacks({
        onCountUpdate: (convs) => {
          const { selectedConversationId } = getMessengerState();
          void (async () => {
            const decrypted = await decryptNotesPreviews(convs as ConversationView[]);
            const updated = decrypted.map((c) => normalizeConversationUnread(c, selectedConversationId));
            // EventManager already fetched this snapshot. Invalidate any older
            // list request before applying it, while preserving a local read
            // marker that the server response may not have observed yet.
            rt.conversationLoadGeneration += 1;
            setMessengerState({ conversations: updated });
          })();
        },
        onReconnect: () => {
          const activeConversationId = getMessengerState().selectedConversationId;
          if (activeConversationId) {
            void getMessengerState().syncMessages(activeConversationId);
            void getMessengerState().loadReceipts(activeConversationId);
          }
        },
      });

      // Trigger initial sync now that all callbacks are registered
      eventManager.startSync();
    } catch (e) {
        if (generation === rt.sessionGeneration) {
          set({ error: "Не удалось загрузить профиль", isInitialLoading: false });
        }
        return;
      }
      // `loadConversations` has its own request generation. The single-flight
      // promise is the authoritative init lifecycle, so never leave the app
      // stuck loading just because that nested request advanced the counter.
      if (generation === rt.sessionGeneration) set({ isInitialLoading: false });
    })().finally(() => {
      if (generation === rt.sessionGeneration) rt.initInFlight = null;
    });
    return rt.initInFlight;
  },

  // ── Load conversations ────────────────────────────────────────────────
  // Returns the current snapshot (freshly fetched or TTL-cached) so background
  // syncs can feed it straight into their callbacks without a second read.
  loadConversations: async (opts?: { force?: boolean }) => {
    if (!opts?.force && Date.now() - rt.conversationsLoadedAt < CONVERSATIONS_TTL_MS) {
      return get().conversations;
    }
    if (rt.conversationsInFlight) return rt.conversationsInFlight;
    const generation = ++rt.conversationLoadGeneration;
    rt.conversationsInFlight = (async () => {
      const raw = await messengerApi.listConversations();
      const convs = await decryptNotesPreviews(raw);
      if (generation !== rt.conversationLoadGeneration) return get().conversations;
      const selectedId = get().selectedConversationId;
      // The open conversation is considered read locally immediately. This
      // prevents a reconnect/poll response that crossed the mark-read request
      // from flashing the old server counter back into the UI.
      const updated = convs
        .map((conversation) => normalizeConversationUnread(conversation, selectedId))
        .sort(compareConversations);
      set({ conversations: updated });
      rt.conversationsLoadedAt = Date.now();
      return updated;
    })();
    try {
      return await rt.conversationsInFlight;
    } finally {
      rt.conversationsInFlight = null;
    }
  },

  // ── Ensure single conversation exists in list (for WS first-message case)
  ensureConversation: async (conversationId: string) => {
    const { conversations } = get();
    if (conversations.some((c) => c.id === conversationId)) return;
    // Not found — reload full list (server has correct unread_count)
    const generation = ++rt.conversationLoadGeneration;
    const raw = await messengerApi.listConversations();
    const convs = await decryptNotesPreviews(raw);
    if (generation !== rt.conversationLoadGeneration) return;
    const selectedId = get().selectedConversationId;
    set({
      conversations: convs
        .map((conversation) => normalizeConversationUnread(conversation, selectedId))
        .sort(compareConversations),
    });
    rt.conversationsLoadedAt = Date.now();
  },

  // ── Load messages ─────────────────────────────────────────────────────
  loadMessages: async (conversationId: string) => {
    const generation = ++rt.messageLoadGeneration;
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
    const generation = rt.messageLoadGeneration;
    const requestGeneration = ++rt.loadMoreRequestGeneration;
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
        if (requestGeneration === rt.loadMoreRequestGeneration) {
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
      if (requestGeneration === rt.loadMoreRequestGeneration) {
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
  };
}
