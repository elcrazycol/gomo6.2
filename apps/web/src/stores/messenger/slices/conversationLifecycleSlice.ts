import { messengerApi } from "@/services/messengerApi";
import { evictRecentConversation } from "../recentChats";
import { writePinnedNoteIds } from "../notesIndex";
import { clearMessageScrollAnchor } from "@/components/messenger/core/messageScrollAnchors";
import type { MessengerStore } from "../storeTypes";
import { pendingOlderPages, lastReceiptsLoad, pendingDelivered, pendingReadLine, lastSentReadLine, lastFlushed, localReadThrough, dropGoneConversation, persistReadThrough } from "../runtimeState";
import { deleteCachedMessages } from "@/utils/messengerCache";
import { deleteOutbox, listOutbox } from "@/components/messenger/core/outbox";
import type { MessengerSet, MessengerGet } from "../sliceTypes";

export function createConversationLifecycleSlice(set: MessengerSet, get: MessengerGet): Partial<MessengerStore> {
  return {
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
  };
}
