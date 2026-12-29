import type { MessageView } from "@/components/messenger/types";
import { messengerApi } from "@/services/messengerApi";
import { setNotePinnedLocally } from "../notesIndex";
import { deletedJournal, markSendCancelled, rememberDeletedMessage } from "../deletedJournal";
import { rememberLatestEventId } from "../eventCursor";
import { decryptNotesMessages, e2eConversationExists, getE2EPeerKey, notesConversationExists } from "../notesRuntime";
import { cacheCurrentMessages, cancelDeleteFinalize, hasDeleteExit, markMessageDeleting, messagePreviewText, previewAfterRemoval, scheduleDeleteFinalize } from "../messageHelpers";
import type { MessengerStore } from "../storeTypes";
import { encryptNote } from "@/utils/notesCrypto";
import { encryptE2EMessage, ensureE2EDevice } from "@/utils/messengerCrypto";
import { messengerPlainPreview } from "@/components/messenger/messengerRichTextUtils";
import { appendMessages, sortBySentAt } from "@/components/messenger/core/messageModel";
import { deleteExitDuration } from "@/components/messenger/core/deleteAnimation";
import { releaseStagedBatch } from "@/components/messenger/stagedSendRegistry";
import { deleteOutbox, outboxKey } from "@/components/messenger/core/outbox";
import type { MessengerSet, MessengerGet } from "../sliceTypes";

export function createMessageActionsSlice(set: MessengerSet, get: MessengerGet): Partial<MessengerStore> {
  return {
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
        if (hasDeleteExit(messageId)) {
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
  };
}
