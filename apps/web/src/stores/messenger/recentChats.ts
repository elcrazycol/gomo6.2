import type { MessageView } from "@/components/messenger/types";

// ─── Recent chats (in-memory LRU) ───────────────────────────────────────────
// Telegram opens a chat with the messages already on screen. IndexedDB alone
// cannot do that: even a warm read is asynchronous, so the first frame would
// paint a skeleton. This small LRU keeps the last few opened chats' *decrypted*
// message arrays in memory, so switching back to a recent chat is synchronous —
// zero frames of skeleton, no flicker. The network refresh still runs and stays
// authoritative; the LRU is only the first paint.
const RECENT_CHAT_LIMIT = 5;
const recentMessages = new Map<string, MessageView[]>();
// A chat whose cache was already read once does not need another IndexedDB
// round trip on every hover. Opening the chat fills the LRU itself.
const prefetchAttempted = new Set<string>();

export function recentKey(ownerId: string | null, conversationId: string): string {
  return `${ownerId ?? "anon"}:${conversationId}`;
}

export function rememberRecentMessages(ownerId: string | null, conversationId: string, messages: MessageView[]): void {
  if (!ownerId || !conversationId || messages.length === 0) return;
  const key = recentKey(ownerId, conversationId);
  // Re-insert to refresh LRU order.
  recentMessages.delete(key);
  recentMessages.set(key, messages);
  while (recentMessages.size > RECENT_CHAT_LIMIT) {
    const oldest = recentMessages.keys().next().value;
    if (oldest === undefined) break;
    recentMessages.delete(oldest);
  }
}

export function readRecentMessages(ownerId: string | null, conversationId: string): MessageView[] | null {
  if (!ownerId || !conversationId) return null;
  const key = recentKey(ownerId, conversationId);
  const hit = recentMessages.get(key);
  if (!hit) return null;
  // A read is a use: refresh position so the oldest *unused* chat is evicted.
  recentMessages.delete(key);
  recentMessages.set(key, hit);
  return hit;
}

export function evictRecentConversation(ownerId: string | null, conversationId: string): void {
  recentMessages.delete(recentKey(ownerId, conversationId));
}

export function clearRecentChats(): void {
  // Decrypted message arrays must never outlive the session.
  recentMessages.clear();
  prefetchAttempted.clear();
}

export function hasAttemptedPrefetch(ownerId: string | null, conversationId: string): boolean {
  return prefetchAttempted.has(recentKey(ownerId, conversationId));
}

export function markPrefetchAttempted(ownerId: string | null, conversationId: string): void {
  prefetchAttempted.add(recentKey(ownerId, conversationId));
}

/** Test-only reset for the in-memory recent-chat LRU. */
export function __resetRecentMessagesForTests(): void {
  clearRecentChats();
}
