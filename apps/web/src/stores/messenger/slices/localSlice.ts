import { toast } from "sonner";
import type { MessageView } from "@/components/messenger/types";
import { messengerApi } from "@/services/messengerApi";
import { evictRecentConversation, readRecentMessages } from "../recentChats";
import { setNotePinnedLocally } from "../notesIndex";
import { deletedJournal, hasCancelledSend, rememberDeletedMessage } from "../deletedJournal";
import { rememberLatestEventId } from "../eventCursor";
import { e2eConversationExists, getE2EPeerKey, notesConversationExists, notesReactionsToChips, sanitizeServerPreview } from "../notesRuntime";
import { cacheCurrentMessages, compareConversations, markMessageDeleting, scheduleDeleteFinalize } from "../messageHelpers";
import type { MessengerStore } from "../storeTypes";
import { rt, TYPING_TIMEOUT_MS, typingTimers, flushPending, flushPendingReads } from "../runtimeState";
import { deleteCachedMessages } from "@/utils/messengerCache";
import { decryptNote, decryptNotesMeta, NOTES_LOCKED } from "@/utils/notesCrypto";
import { decryptE2EMessage, E2E_LOCKED, parseE2EEnvelope } from "@/utils/messengerCrypto";
import { appendMessages } from "@/components/messenger/core/messageModel";
import { deleteOutbox, listOutbox } from "@/components/messenger/core/outbox";
import type { MessengerSet, MessengerGet } from "../sliceTypes";
import { getMessengerState } from "../storeContext";

// Ephemeral bot drafts expire after 30s without an update (Telegram-like).
const BOT_DRAFT_TTL_MS = 30_000;
const botDraftExpiryTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearBotDraftTimer(conversationId: string) {
  const timer = botDraftExpiryTimers.get(conversationId);
  if (timer) clearTimeout(timer);
  botDraftExpiryTimers.delete(conversationId);
}

export function createLocalSlice(set: MessengerSet, get: MessengerGet): Partial<MessengerStore> {
  return {
  // ── Local actions ─────────────────────────────────────────────────────
  selectConversation: (id) => {
    // Invalidate in-flight cache/network responses before switching so a slow
    // previous conversation can never overwrite the newly selected one.
    rt.messageLoadGeneration++;
    rt.loadMoreRequestGeneration++;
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

  setBotDraft: (draft) => {
    clearBotDraftTimer(draft.conversationId);
    const timer = setTimeout(() => {
      botDraftExpiryTimers.delete(draft.conversationId);
      const current = get().botDrafts?.[draft.conversationId];
      if (!current || current.draftId !== draft.draftId) return;
      const next = { ...get().botDrafts };
      delete next[draft.conversationId];
      set({ botDrafts: next });
    }, BOT_DRAFT_TTL_MS);
    botDraftExpiryTimers.set(draft.conversationId, timer);
    set((s) => ({
      botDrafts: { ...s.botDrafts, [draft.conversationId]: draft },
    }));
  },

  clearBotDraft: (conversationId, draftId) => {
    set((s) => {
      const current = s.botDrafts[conversationId];
      if (!current) return s;
      if (draftId && current.draftId !== draftId) return s;
      clearBotDraftTimer(conversationId);
      const next = { ...s.botDrafts };
      delete next[conversationId];
      return { botDrafts: next };
    });
  },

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
    // Server-authored gift entries are plaintext markers: keep them as-is.
    void (async () => {
      const isGiftMessage = message.type === "gift" || message.content?.startsWith("__GIFT__");
      const content = !isGiftMessage && message.content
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
        getMessengerState().setTyping(userId, username, false, conversationId);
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
  };
}
