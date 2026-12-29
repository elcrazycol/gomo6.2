import { toast } from "sonner";
import type { ReactionUser } from "@/components/messenger/types";
import { applyReaction, noteReactionUsed, replaceChips } from "@/components/messenger/reactions";
import { messengerApi } from "@/services/messengerApi";
import { isMessageDeleted } from "../deletedJournal";
import type { MessengerStore } from "../storeTypes";
import type { MessengerSet, MessengerGet } from "../sliceTypes";

export function createPinsReactionsSlice(set: MessengerSet, get: MessengerGet): Partial<MessengerStore> {
  return {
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
  };
}
