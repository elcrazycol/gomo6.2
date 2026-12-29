import type { Attachment, MessageView, MessageType } from "@/components/messenger/types";
import { messengerApi } from "@/services/messengerApi";
import { consumeCancelledSend } from "../deletedJournal";
import { rememberLatestEventId } from "../eventCursor";
import { serializeSend } from "../sendQueue";
import { e2eConversationExists, getE2EPeerKey, notesConversationExists } from "../notesRuntime";
import { cacheCurrentMessages, discardSentMessage, messagePreviewText } from "../messageHelpers";
import type { MessengerStore } from "../storeTypes";
import { rt, scheduleOutboxFlush, armOutbox } from "../runtimeState";
import { decryptNote, encryptNote } from "@/utils/notesCrypto";
import { decryptE2EMessage, encryptE2EMessage, ensureE2EDevice } from "@/utils/messengerCrypto";
import { messengerPlainPreview } from "@/components/messenger/messengerRichTextUtils";
import { attachmentPreviewText } from "@/components/messenger/attachmentPreview";
import { mergeMessages, sortBySentAt } from "@/components/messenger/core/messageModel";
import { deleteOutbox, isPermanentSendError, listOutbox, outboxKey, outboxRetryDelay, putOutbox, OUTBOX_LEASE_MS, OUTBOX_MAX_ATTEMPTS, type OutboxEntry } from "@/components/messenger/core/outbox";
import type { MessengerSet, MessengerGet } from "../sliceTypes";

export function createSendSlice(set: MessengerSet, get: MessengerGet): Partial<MessengerStore> {
  return {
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
    if (!me || rt.outboxFlushing) return;
    rt.outboxFlushing = true;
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
      rt.outboxFlushing = false;
      void armOutbox();
    }
  },
  };
}
