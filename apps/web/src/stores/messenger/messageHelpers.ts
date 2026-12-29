import type { Attachment, ConversationView, MessageType, MessageView } from "@/components/messenger/types";
import { messengerApi } from "@/services/messengerApi";
import { deleteOutbox, type OutboxEntry } from "@/components/messenger/core/outbox";
import { deleteExitDuration } from "@/components/messenger/core/deleteAnimation";
import { rememberDeletedMessage } from "./deletedJournal";
import { opaqueConversationExists } from "./notesRuntime";
import { rememberRecentMessages } from "./recentChats";
import { saveCachedMessages } from "@/utils/messengerCache";
import { messengerPlainPreview } from "@/components/messenger/messengerRichTextUtils";
import { attachmentPreviewText } from "@/components/messenger/attachmentPreview";
import { mergeMessages } from "@/components/messenger/core/messageModel";
import { getMessengerState, setMessengerState } from "./storeContext";

export function persistMessages(ownerId: string | null, conversationId: string, messages: MessageView[]): void {
  if (!ownerId) return;
  void saveCachedMessages(ownerId, conversationId, messages);
}

/**
 * Best-effort removal of a row the server created after the reader had already
 * deleted its pending bubble. The local journal keeps it out of this device
 * either way; the delete makes the peer's copy disappear too.
 */
export async function discardSentMessage(conversationId: string, messageId: string, outboxEntryKey: string): Promise<void> {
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

export function scheduleDeleteFinalize(conversationId: string, messageId: string): void {
  const existing = deleteExits.get(messageId);
  if (existing) clearTimeout(existing.timer);
  const delay = deleteExitDuration();
  const timer = window.setTimeout(() => {
    deleteExits.delete(messageId);
    getMessengerState().finalizeDeletedMessage(conversationId, messageId);
  }, delay);
  deleteExits.set(messageId, { conversationId, timer });
}

export function hasDeleteExit(messageId: string): boolean {
  return deleteExits.has(messageId);
}

export function resetDeleteExits(): void {
  for (const { timer } of deleteExits.values()) clearTimeout(timer);
  deleteExits.clear();
}

export function cancelDeleteFinalize(messageId: string): void {
  const existing = deleteExits.get(messageId);
  if (!existing) return;
  clearTimeout(existing.timer);
  deleteExits.delete(messageId);
}

/**
 * Marks a message as exiting: it stays in `messages` for the animation, but
 * every other surface (chat-list line, pin, cache) already treats it as gone.
 */
export function markMessageDeleting(conversationId: string, messageId: string): void {
  setMessengerState((s) => {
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

/** Chat-list ordering: pinned chats above all unpinned, newest pin first,
 *  then unpinned chats by latest message. */
export function compareConversations(a: ConversationView, b: ConversationView): number {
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

/**
 * Pending mail belongs in its chat the moment the reader wrote it — including
 * after a reload, when the message only exists in the outbox and not yet on the
 * server. Merge those bubbles back in (a `gaveUp` entry renders as failed, so
 * the tap-to-retry row survives a restart too).
 */
export function withOutboxEntries(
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

export function cacheCurrentMessages(ownerId: string | null, conversationId: string, messages: MessageView[]): void {
  // In-memory first: the store already holds decrypted text, and the LRU is
  // what makes a return to a recent chat synchronous.
  rememberRecentMessages(ownerId, conversationId, messages);
  // Opaque content (notes, e2e) is device-encrypted: never persist the readable
  // plaintext to the IndexedDB cache — the store is the only place it lives.
  if (messages.length > 0 && !opaqueConversationExists(conversationId)) {
    persistMessages(ownerId, conversationId, messages);
  }
}

/** Chat-list preview line for a sent/received message of any type. */
export function messagePreviewText(
  content: string,
  attachments: Attachment[] | undefined,
  type?: MessageType,
): string {
  if (type === "sticker") return "Стикер";
  if (content.trim()) return messengerPlainPreview(content, 80);
  if (attachments && attachments.length > 0) return attachmentPreviewText(attachments);
  return "";
}

export function previewAfterRemoval(messages: MessageView[]): Pick<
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

export function isGoneConversationError(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status === 403 || status === 404;
}

