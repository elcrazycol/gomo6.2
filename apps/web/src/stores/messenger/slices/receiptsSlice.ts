import type { ReceiptRow } from "@/components/messenger/types";
import { messengerApi } from "@/services/messengerApi";
import type { MessengerStore } from "../storeTypes";
import { RECEIPTS_COOLDOWN_MS, lastReceiptsLoad } from "../runtimeState";
import type { MessengerSet, MessengerGet } from "../sliceTypes";

export function createReceiptsSlice(set: MessengerSet, get: MessengerGet): Partial<MessengerStore> {
  return {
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
  };
}
