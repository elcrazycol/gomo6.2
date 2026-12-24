import { create } from "zustand";
import type { MessageView } from "@/components/messenger/types";

// ─── Deleted-message journal (device-local) ─────────────────────────────────
// A deleted message must not survive anywhere the device can read from. The
// server keeps only a contentless tombstone (its id is the sync marker), so a
// cached copy in the LRU / IndexedDB would resurrect the message — a warm chat
// would paint it for a frame, and an offline open would keep it for good. The
// journal remembers the ids this device has seen deleted and filters every
// list read, so the message is gone even before the authoritative page lands.
const DELETED_MESSAGES_KEY = "gomo6:deleted-messages:v1";
/** Bounded: ids are UUIDs, and the server never returns them again anyway. */
const DELETED_MESSAGES_LIMIT = 500;

let deletedMessageIds: Set<string> | null = null;

/**
 * The journal itself is not reactive (it is read from caches on hot paths), so
 * a component that must react to an erasure—the reply banner pointing at a
 * message that just vanished—subscribes to this tick instead.
 */
const useDeletedJournal = create<{ version: number }>(() => ({ version: 0 }));

/** Bumps every time this device learns about another deleted message. */
export function useDeletedMessagesVersion(): number {
  return useDeletedJournal((s) => s.version);
}

export function deletedJournal(): Set<string> {
  if (deletedMessageIds) return deletedMessageIds;
  deletedMessageIds = new Set<string>();
  try {
    const raw = localStorage.getItem(DELETED_MESSAGES_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (Array.isArray(parsed)) {
      for (const id of parsed) if (typeof id === "string") deletedMessageIds.add(id);
    }
  } catch {
    // Storage may be unavailable (private mode): the journal still works in-session.
  }
  return deletedMessageIds;
}

export function rememberDeletedMessage(messageId: string): void {
  const journal = deletedJournal();
  if (journal.has(messageId)) return;
  journal.add(messageId);
  // Subscribers (the reply banner, the editor) drop the target in this frame.
  useDeletedJournal.setState((s) => ({ version: s.version + 1 }));
  try {
    // Keep the newest ids: Set iteration order is insertion order.
    const ids = [...journal];
    const kept = ids.slice(Math.max(0, ids.length - DELETED_MESSAGES_LIMIT));
    if (kept.length !== ids.length) {
      deletedMessageIds = new Set(kept);
      localStorage.setItem(DELETED_MESSAGES_KEY, JSON.stringify(kept));
    } else {
      localStorage.setItem(DELETED_MESSAGES_KEY, JSON.stringify(ids));
    }
  } catch {
    // A failed persist only costs a resurrected frame after a reload.
  }
}

/** Drops messages this device knows are deleted (see the journal above). */
export function withoutDeletedMessages(messages: MessageView[]): MessageView[] {
  if (messages.length === 0) return messages;
  const journal = deletedJournal();
  const kept = messages.filter((message) => !message.is_deleted && !journal.has(message.id));
  return kept.length === messages.length ? messages : kept;
}

/** True when this device knows the message was deleted (see the journal above). */
export function isMessageDeleted(messageId: string): boolean {
  return deletedJournal().has(messageId);
}

/**
 * Client ids the reader deleted while their send was still in flight. The
 * server may still have created the row, so the send response must delete it
 * instead of re-adding a bubble (and the realtime echo of it is ignored).
 */
const cancelledSends = new Set<string>();

/** True when the reader deleted this pending message before its send landed. */
export function isSendCancelled(clientId: string): boolean {
  return cancelledSends.has(clientId);
}

export function hasCancelledSend(clientId: string): boolean {
  return cancelledSends.has(clientId);
}

export function markSendCancelled(clientId: string): void {
  cancelledSends.add(clientId);
}

/** Removes and reports whether the client id was cancelled (send response path). */
export function consumeCancelledSend(clientId: string): boolean {
  return cancelledSends.delete(clientId);
}

/** Test-only reset for the deleted-message journal. */
export function __resetDeletedMessageJournalForTests(): void {
  deletedMessageIds = new Set<string>();
  cancelledSends.clear();
  useDeletedJournal.setState({ version: 0 });
}
