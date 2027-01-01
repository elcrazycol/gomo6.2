import { create } from "zustand";
import type { MessengerStore } from "./messenger/storeTypes";

export type { MessengerStore, ReactionEvent } from "./messenger/storeTypes";import { bindMessengerStore } from "./messenger/storeContext";
import { hydrateReadThrough, localReadThrough } from "./messenger/runtimeState";
import { createSyncSlice } from "./messenger/slices/syncSlice";
import { createSendSlice } from "./messenger/slices/sendSlice";
import { createMessageActionsSlice } from "./messenger/slices/messageActionsSlice";
import { createConversationLifecycleSlice } from "./messenger/slices/conversationLifecycleSlice";
import { createPinsReactionsSlice } from "./messenger/slices/pinsReactionsSlice";
import { createNotesSlice } from "./messenger/slices/notesSlice";
import { createReceiptsSlice } from "./messenger/slices/receiptsSlice";
import { createLocalSlice } from "./messenger/slices/localSlice";

export {
  resetMessengerSession,
  destroyMessenger,
  queueMarkDelivered,
  queueMarkRead,
  flushReadReceipts,
  __resetConversationCacheForTests,
} from "./messenger/runtimeState";
export { __resetRecentMessagesForTests } from "./messenger/recentChats";
export {
  __resetDeletedMessageJournalForTests,
  isMessageDeleted,
  isSendCancelled,
  useDeletedMessagesVersion,
} from "./messenger/deletedJournal";
export function __resetE2EPeerKeyCacheForTests(): void {
  // forwarded lazily to notesRuntime to preserve the public test API
  void import("./messenger/notesRuntime").then((m) => m.__resetE2EPeerKeyCacheForTests());
}

// ─── Store implementation ───────────────────────────────────────────────────
// The public store is composed from feature slices; each slice lives in
// stores/messenger/slices/*.ts and receives Zustand's set/get. Shared runtime
// state/timers live in stores/messenger/runtimeState.ts.
export const useMessengerStore = create<MessengerStore>((set, get) => ({

  me: null,
  conversations: [],
  selectedConversationId: null,
  openingUnreadCount: 0,
  messages: [],
  pinnedNotes: [],
  pinnedMessages: [],
  receipts: new Map(),
  typingUsers: {},
  botDrafts: {},
  onlineUsers: new Set(),
  isInitialLoading: true,
  isMessagesLoading: false,
  isLoadingMore: false,
  hasMoreMessages: true,
  isSending: false,
  error: null,

  // Computed (using function getters since zustand can't track derived state from get())
  selectedConversation: () => {
    const s = get();
    return s.conversations.find((c) => c.id === s.selectedConversationId) ?? null;
  },
  totalUnread: () => {
    return get().conversations.reduce((sum, c) => sum + (c.unread_count ?? 0), 0);
  },
  ...createSyncSlice(set, get),
  ...createSendSlice(set, get),
  ...createMessageActionsSlice(set, get),
  ...createConversationLifecycleSlice(set, get),
  ...createPinsReactionsSlice(set, get),
  ...createNotesSlice(set, get),
  ...createReceiptsSlice(set, get),
  ...createLocalSlice(set, get),
} as MessengerStore));

bindMessengerStore(useMessengerStore);

// ─── Exported selectors (avoid creating new refs in components) ───────────
export const selectSelectedConversation = (s: MessengerStore) =>
  s.conversations.find((c) => c.id === s.selectedConversationId) ?? null;

export const selectTotalUnread = (s: MessengerStore) =>
  s.conversations.reduce((sum, c) => sum + (c.unread_count ?? 0), 0);

export function getConversationReadThrough(conversationId: string): string | null {
  hydrateReadThrough(useMessengerStore.getState().me?.id ?? null);
  const local = localReadThrough.get(conversationId) ?? null;
  const fromServer = useMessengerStore.getState().conversations
    .find((c) => c.id === conversationId)?.last_read_at ?? null;
  if (local && fromServer) return Date.parse(local) >= Date.parse(fromServer) ? local : fromServer;
  return local ?? fromServer;
}
