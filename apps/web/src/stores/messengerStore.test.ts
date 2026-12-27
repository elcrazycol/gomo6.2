import { describe, it, expect, beforeEach, vi } from "vitest";
import { destroyMessenger, flushReadReceipts, getConversationReadThrough, isMessageDeleted, queueMarkRead, resetMessengerSession, useMessengerStore, __resetConversationCacheForTests, __resetDeletedMessageJournalForTests, __resetRecentMessagesForTests } from "./messengerStore";
import { messengerApi } from "@/services/messengerApi";
import { loadCachedMessages, saveCachedMessages } from "@/utils/messengerCache";
import { listOutbox, outboxKey, putOutbox, __resetOutboxForTests } from "@/components/messenger/core/outbox";
import { rememberStagedBatch, takeStagedBatch, __resetStagedBatchesForTests } from "@/components/messenger/stagedSendRegistry";
import type { StagedAttachment } from "@/components/messenger/mediaStaging";
import { encryptNote, encryptNotesMeta, importNotesKey, decryptNote } from "@/utils/notesCrypto";
import type { ConversationView, MessageView } from "@/components/messenger/types";

// Mute the API module so we control responses
vi.mock("@/utils/messengerCache", () => ({
  loadCachedMessages: vi.fn().mockResolvedValue(null),
  saveCachedMessages: vi.fn().mockResolvedValue(undefined),
  deleteCachedMessages: vi.fn().mockResolvedValue(undefined),
  clearMessengerCache: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/services/messengerApi", () => ({
  messengerApi: {
    getMyProfile: vi.fn(),
    listConversations: vi.fn(),
    getMessages: vi.fn(),
    getMessagesByIds: vi.fn().mockResolvedValue([]),
    sendMessage: vi.fn(),
    editMessage: vi.fn(),
    deleteMessage: vi.fn(),
    markRead: vi.fn(),
    markDelivered: vi.fn(),
    deleteConversation: vi.fn(),
    clearConversationHistory: vi.fn(),
    setConversationPinned: vi.fn(),
    getOrCreateConversation: vi.fn(),
    getOrCreateNotes: vi.fn(),
    togglePin: vi.fn(),
    getPinnedMessages: vi.fn().mockResolvedValue([]),
    toggleReaction: vi.fn(),
    markVoiceListened: vi.fn(),
    updateNotesMeta: vi.fn(),
    getNotesKey: vi.fn().mockResolvedValue({ payload: null }),
    putNotesKey: vi.fn(),
    getReceipts: vi.fn(),
    getUnreadCount: vi.fn(),
    getUserKeys: vi.fn().mockResolvedValue([]),
    listMyKeys: vi.fn().mockResolvedValue([]),
    putDeviceKey: vi.fn(),
    deleteDeviceKey: vi.fn(),
    updateEncryptionMode: vi.fn(),
    forwardMessages: vi.fn().mockResolvedValue([]),
  },
}));

function mockConv(overrides: Partial<ConversationView> = {}): ConversationView {
  return {
    id: "conv-1",
    last_message_at: "2025-06-01T12:00:00Z",
    last_message_preview: "Hello!",
    last_message_sender_id: "u2",
    pinned_message_id: null,
    updated_at: "2025-06-01T12:00:00Z",
    unread_count: 0,
    is_muted: false,
    other_user_id: "u2",
    other_username: "alice",
    other_avatar_url: null,
    other_account_number: 1001,
    other_is_online: null,
    other_last_seen_at: null,
    is_group: false,
    group_name: null,
    group_avatar_url: null,
    member_count: 2,
    ...overrides,
  };
}

function mockMsg(overrides: Partial<MessageView> = {}): MessageView {
  // `client_id` is the canonical message identity (client_id || id) and the
  // backend enforces UNIQUE(conversation_id, client_id), so the fixture must
  // mint a distinct one per message — a shared constant would make distinct
  // messages collapse into a single row.
  const id = overrides.id ?? "msg-1";
  return {
    id,
    conversation_id: "conv-1",
    sender_user_id: "u1",
    parent_message_id: null,
    content: "Hello!",
    is_edited: false,
    is_deleted: false,
    edited_at: null,
    sent_at: "2025-06-01T12:00:00Z",
    client_id: id,
    ...overrides,
  };
}

describe("messengerStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    destroyMessenger();
    __resetConversationCacheForTests();
    __resetRecentMessagesForTests();
    __resetDeletedMessageJournalForTests();
    localStorage.clear();
    vi.mocked(loadCachedMessages).mockResolvedValue(null);
    vi.mocked(saveCachedMessages).mockResolvedValue(undefined);
    // loadMessages marks the freshly loaded conversation as read on open.
    vi.mocked(messengerApi.markRead).mockResolvedValue({ ok: true });
    // Reset store to initial state
    useMessengerStore.setState({
      me: null,
      conversations: [],
      selectedConversationId: null,
      openingUnreadCount: 0,
      messages: [],
      receipts: new Map(),
      typingUsers: {},
      onlineUsers: new Set(),
      isInitialLoading: true,
      isMessagesLoading: false,
      isLoadingMore: false,
      hasMoreMessages: true,
      isSending: false,
      error: null,
    });
  });

  describe("init", () => {
    it("loads profile and conversations on init", async () => {
      vi.mocked(messengerApi.getMyProfile).mockResolvedValue({ id: "u1", username: "testuser" });
      vi.mocked(messengerApi.listConversations).mockResolvedValue([mockConv()]);

      await useMessengerStore.getState().init();

      const state = useMessengerStore.getState();
      expect(state.me).toEqual({ id: "u1", username: "testuser" });
      expect(state.conversations).toHaveLength(1);
      expect(state.isInitialLoading).toBe(false);
    });

    it("sets error when profile fetch fails", async () => {
      vi.mocked(messengerApi.getMyProfile).mockRejectedValue(new Error("fail"));

      await useMessengerStore.getState().init();

      const state = useMessengerStore.getState();
      expect(state.error).toBe("Не удалось загрузить профиль");
      expect(state.isInitialLoading).toBe(false);
    });

    it("drops the previous owner's chats when another account signs in", async () => {
      vi.mocked(messengerApi.getMyProfile).mockResolvedValueOnce({ id: "u1", username: "old" });
      vi.mocked(messengerApi.listConversations).mockResolvedValueOnce([
        mockConv({ id: "conv-old", other_user_id: "u-old" }),
      ]);
      await useMessengerStore.getState().init();

      useMessengerStore.setState({ selectedConversationId: "conv-old", messages: [mockMsg({ id: "old-msg" })] });

      vi.mocked(messengerApi.getMyProfile).mockResolvedValueOnce({ id: "u2", username: "new" });
      vi.mocked(messengerApi.listConversations).mockResolvedValueOnce([
        mockConv({ id: "conv-new", other_user_id: "u-new" }),
      ]);
      await useMessengerStore.getState().init();

      const state = useMessengerStore.getState();
      expect(state.me?.id).toBe("u2");
      expect(state.conversations.map((c) => c.id)).toEqual(["conv-new"]);
      expect(state.selectedConversationId).toBeNull();
      expect(state.messages).toEqual([]);
    });
  });

  describe("resetMessengerSession", () => {
    it("wipes in-memory chats and device-local messenger caches on logout", () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "alice" },
        conversations: [mockConv({ id: "conv-1" })],
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "msg-1" })],
        receipts: new Map([["conv-1", []]]),
      });
      localStorage.setItem("gomo6:draft:conv-1", "secret draft");
      localStorage.setItem("gomo6:notes-pins:v1", JSON.stringify({ "conv-1": ["m1"] }));
      localStorage.setItem("gomo6:favorite-notes:v1", "{}");
      localStorage.setItem("gomo6:messenger:read-through:v1", "{}");
      sessionStorage.setItem("gomo6:msg-anchor:conv-1", "{}");

      resetMessengerSession();

      const state = useMessengerStore.getState();
      expect(state.me).toBeNull();
      expect(state.conversations).toEqual([]);
      expect(state.selectedConversationId).toBeNull();
      expect(state.messages).toEqual([]);
      expect(state.receipts.size).toBe(0);
      expect(state.isInitialLoading).toBe(true);
      expect(localStorage.getItem("gomo6:draft:conv-1")).toBeNull();
      expect(localStorage.getItem("gomo6:notes-pins:v1")).toBeNull();
      expect(localStorage.getItem("gomo6:favorite-notes:v1")).toBeNull();
      expect(localStorage.getItem("gomo6:messenger:read-through:v1")).toBeNull();
      expect(sessionStorage.getItem("gomo6:msg-anchor:conv-1")).toBeNull();
    });
  });

  describe("loadConversations", () => {
    it("replaces conversations list", async () => {
      vi.mocked(messengerApi.listConversations).mockResolvedValue([mockConv({ id: "conv-a" }), mockConv({ id: "conv-b" })]);

      await useMessengerStore.getState().loadConversations();

      expect(useMessengerStore.getState().conversations).toHaveLength(2);
    });

    it("reuses the fresh snapshot for background reloads", async () => {
      vi.mocked(messengerApi.listConversations).mockResolvedValue([mockConv({ id: "conv-a" })]);

      const first = await useMessengerStore.getState().loadConversations();
      const second = await useMessengerStore.getState().loadConversations();

      expect(vi.mocked(messengerApi.listConversations)).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
    });

    it("refetches when forced", async () => {
      vi.mocked(messengerApi.listConversations).mockResolvedValue([mockConv({ id: "conv-a" })]);
      await useMessengerStore.getState().loadConversations();

      vi.mocked(messengerApi.listConversations).mockResolvedValue([mockConv({ id: "conv-b" })]);
      const second = await useMessengerStore.getState().loadConversations({ force: true });

      expect(vi.mocked(messengerApi.listConversations)).toHaveBeenCalledTimes(2);
      expect(second.map((c) => c.id)).toEqual(["conv-b"]);
    });
  });

  describe("recent chats (in-memory LRU)", () => {
    function signedIn(conversations: ConversationView[] = [mockConv({ id: "conv-1" })]) {
      useMessengerStore.setState({
        me: { id: "u1", username: "testuser" },
        conversations,
        isInitialLoading: false,
      });
    }

    it("paints a recent chat synchronously, without a skeleton", async () => {
      signedIn();
      vi.mocked(loadCachedMessages).mockResolvedValue([mockMsg({ id: "msg-1" })]);
      vi.mocked(messengerApi.getMessages).mockResolvedValue([]);

      await useMessengerStore.getState().prefetchConversation("conv-1");
      // Prefetch is local-only: it must never hit the network.
      expect(messengerApi.getMessages).not.toHaveBeenCalled();

      useMessengerStore.getState().selectConversation("conv-1");

      // Asserted synchronously, before loadMessages' first await resolves: the
      // messages are already in state, so the first frame is the chat itself.
      const state = useMessengerStore.getState();
      expect(state.messages.map((m) => m.id)).toEqual(["msg-1"]);
      expect(state.isMessagesLoading).toBe(false);
    });

    it("cold chats still show the skeleton and load from the network", () => {
      signedIn();
      vi.mocked(messengerApi.getMessages).mockResolvedValue([]);

      useMessengerStore.getState().selectConversation("conv-1");

      const state = useMessengerStore.getState();
      expect(state.messages).toEqual([]);
      expect(state.isMessagesLoading).toBe(true);
    });

    it("prefetches a chat only once", async () => {
      signedIn();
      vi.mocked(loadCachedMessages).mockResolvedValue([mockMsg({ id: "msg-1" })]);

      await useMessengerStore.getState().prefetchConversation("conv-1");
      await useMessengerStore.getState().prefetchConversation("conv-1");

      expect(loadCachedMessages).toHaveBeenCalledTimes(1);
    });

    it("keeps only the five most recently used chats", async () => {
      const conversations = Array.from({ length: 6 }, (_, index) =>
        mockConv({ id: `conv-${index + 1}` }),
      );
      signedIn(conversations);
      vi.mocked(loadCachedMessages).mockImplementation(async (_owner, conversationId) => [
        mockMsg({ id: `msg-${conversationId}`, conversation_id: conversationId }),
      ]);

      for (const conversation of conversations) {
        await useMessengerStore.getState().prefetchConversation(conversation.id);
      }

      // The first (least recently used) chat fell out of the LRU…
      vi.mocked(messengerApi.getMessages).mockResolvedValue([]);
      useMessengerStore.getState().selectConversation("conv-1");
      expect(useMessengerStore.getState().messages).toEqual([]);
      expect(useMessengerStore.getState().isMessagesLoading).toBe(true);

      // …while the newest one still paints synchronously.
      useMessengerStore.getState().selectConversation("conv-6");
      expect(useMessengerStore.getState().messages.map((m) => m.id)).toEqual(["msg-conv-6"]);
    });

    it("drops the cache on logout", async () => {
      signedIn();
      vi.mocked(loadCachedMessages).mockResolvedValue([mockMsg({ id: "msg-1" })]);
      await useMessengerStore.getState().prefetchConversation("conv-1");

      destroyMessenger();
      vi.mocked(messengerApi.getMessages).mockResolvedValue([]);
      useMessengerStore.getState().selectConversation("conv-1");

      expect(useMessengerStore.getState().messages).toEqual([]);
    });
  });

  describe("loadMessages", () => {
    it("renders cached messages before the network response", async () => {
      const cached = [mockMsg({ id: "cached-1", content: "Offline copy" })];
      vi.mocked(loadCachedMessages).mockResolvedValue(cached);
      vi.mocked(messengerApi.getMessages).mockResolvedValue([mockMsg({ id: "fresh-1", content: "Fresh copy" })]);

      useMessengerStore.setState({ me: { id: "u1", username: "testuser" } });
      await useMessengerStore.getState().loadMessages("conv-1");

      expect(loadCachedMessages).toHaveBeenCalledWith("u1", "conv-1");
      expect(useMessengerStore.getState().messages[0].id).toBe("fresh-1");
      expect(saveCachedMessages).toHaveBeenCalledWith("u1", "conv-1", expect.any(Array));
    });

    it("never paints a cached copy of a message deleted on this device", async () => {
      useMessengerStore.setState({ me: { id: "u1", username: "testuser" } });
      // The chat cache still holds the message; the journal already knows it is
      // gone (this device deleted it, or another device told us so).
      useMessengerStore.getState().removeMessage("cached-1");
      vi.mocked(loadCachedMessages).mockResolvedValue([mockMsg({ id: "cached-1", content: "секрет" })]);
      let release: (messages: MessageView[]) => void = () => {};
      vi.mocked(messengerApi.getMessages).mockImplementation(
        () => new Promise<MessageView[]>((resolve) => { release = resolve; }) as never,
      );

      const pending = useMessengerStore.getState().loadMessages("conv-1");
      // The network request starts AFTER the warm cache paint, so at this point
      // the deleted message must already be filtered out of the frame.
      await vi.waitFor(() => expect(messengerApi.getMessages).toHaveBeenCalled());
      expect(useMessengerStore.getState().messages).toHaveLength(0);

      release([]);
      await pending;
    });

    it("filters tombstones out of a server page", async () => {
      vi.mocked(messengerApi.getMessages).mockResolvedValue([
        mockMsg({ id: "alive", content: "ok" }),
        mockMsg({ id: "gone", is_deleted: true, content: "" }),
      ]);

      useMessengerStore.setState({ me: { id: "u1", username: "testuser" } });
      await useMessengerStore.getState().loadMessages("conv-1");

      // A deletion marker is not history: nothing renders it.
      expect(useMessengerStore.getState().messages.map((m) => m.id)).toEqual(["alive"]);
    });

    it("loads messages and sets loading state", async () => {
      vi.mocked(messengerApi.getMessages).mockResolvedValue([mockMsg(), mockMsg({ id: "msg-2" })]);

      useMessengerStore.setState({ me: { id: "u1", username: "testuser" } });
      await useMessengerStore.getState().loadMessages("conv-1");

      const state = useMessengerStore.getState();
      expect(state.messages).toHaveLength(2);
      expect(state.isMessagesLoading).toBe(false);
    });

    it("does not auto-mark read on open (visibility tracking owns read receipts)", async () => {
      vi.mocked(messengerApi.getMessages).mockResolvedValue([
        mockMsg({ id: "older", sent_at: "2025-06-01T11:00:00Z" }),
        mockMsg({ id: "newest", sent_at: "2025-06-01T12:00:00Z", sender_user_id: "u1" }),
      ]);

      useMessengerStore.setState({ me: { id: "u1", username: "testuser" } });
      await useMessengerStore.getState().loadMessages("conv-1");

      // Read marking is visibility-based (MessageList), so loading a
      // conversation must not auto-read its history.
      expect(messengerApi.markRead).not.toHaveBeenCalled();
    });

    it("keeps a queued message visible after a reload, before the server has it", async () => {
      // The socket died mid-send: the message lives only in the outbox, so the
      // fresh server page does not contain it — it must still open in the chat.
      vi.mocked(messengerApi.getMessages).mockResolvedValue([
        mockMsg({ id: "server-1", content: "старое" }),
      ]);
      await putOutbox({
        key: outboxKey("u1", "conv-1", "client-queued"),
        ownerId: "u1",
        conversationId: "conv-1",
        content: "висит в очереди",
        clientId: "client-queued",
        attachments: [],
        createdAt: Date.parse("2025-06-01T12:05:00Z"),
        attempts: 2,
        nextAttemptAt: Date.now() + 5000,
      });

      useMessengerStore.setState({ me: { id: "u1", username: "testuser" } });
      await useMessengerStore.getState().loadMessages("conv-1");

      const queued = useMessengerStore.getState().messages.find((m) => m.client_id === "client-queued");
      expect(queued?.content).toBe("висит в очереди");
      expect(queued?.localStatus).toBe("sending");
      // The server page is what gets cached; pending mail is re-attached from
      // the outbox instead of being mistaken for history.
      expect(saveCachedMessages).toHaveBeenCalledWith("u1", "conv-1", [expect.objectContaining({ id: "server-1" })]);
    });

    it("renders a given-up message as failed so it can be retried", async () => {
      vi.mocked(messengerApi.getMessages).mockResolvedValue([]);
      await putOutbox({
        key: outboxKey("u1", "conv-1", "client-dead"),
        ownerId: "u1",
        conversationId: "conv-1",
        content: "не ушло",
        clientId: "client-dead",
        attachments: [],
        createdAt: Date.now(),
        attempts: 6,
        nextAttemptAt: 0,
        gaveUp: true,
      });

      useMessengerStore.setState({ me: { id: "u1", username: "testuser" } });
      await useMessengerStore.getState().loadMessages("conv-1");

      expect(useMessengerStore.getState().messages[0].localStatus).toBe("failed");
    });

    it("sets error on failure", async () => {
      vi.mocked(messengerApi.getMessages).mockRejectedValue(new Error("fail"));

      useMessengerStore.setState({ me: { id: "u1", username: "testuser" } });
      await useMessengerStore.getState().loadMessages("conv-1");

      expect(useMessengerStore.getState().error).toBe("Не удалось загрузить сообщения");
      expect(useMessengerStore.getState().isMessagesLoading).toBe(false);
    });
  });

  describe("loadMoreMessages", () => {
    it("prepends older history without duplicates, keeping chronological order", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "conv-1",
        messages: [
          mockMsg({ id: "m2", sent_at: "2025-06-01T12:00:00Z" }),
          mockMsg({ id: "m3", sent_at: "2025-06-01T13:00:00Z" }),
        ],
      });
      // The paginated page overlaps with an existing message (a message that
      // arrived mid-request). A duplicated key would shift the virtualized
      // item windows and jump the layout while scrolling through history.
      vi.mocked(messengerApi.getMessages).mockResolvedValue([
        mockMsg({ id: "m1", sent_at: "2025-06-01T11:00:00Z" }),
        mockMsg({ id: "m2", sent_at: "2025-06-01T12:00:00Z" }),
      ]);

      await useMessengerStore.getState().loadMoreMessages("conv-1");

      const ids = useMessengerStore.getState().messages.map((m) => m.id);
      expect(ids).toEqual(["m1", "m2", "m3"]);
      expect(useMessengerStore.getState().isLoadingMore).toBe(false);
    });

    it("does nothing when already loading or no messages", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "conv-1",
        messages: [],
        isLoadingMore: true,
      });

      await useMessengerStore.getState().loadMoreMessages("conv-1");

      expect(messengerApi.getMessages).not.toHaveBeenCalled();
    });

    it("buffers a postponed page instead of inserting it", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "m3", sent_at: "2025-06-01T13:00:00Z" })],
      });
      vi.mocked(messengerApi.getMessages).mockResolvedValue([
        mockMsg({ id: "m1", sent_at: "2025-06-01T11:00:00Z" }),
        mockMsg({ id: "m2", sent_at: "2025-06-01T12:00:00Z" }),
      ]);

      await useMessengerStore.getState().loadMoreMessages("conv-1", { postpone: true });

      // Nothing was inserted: a page that lands above the viewport moves the
      // content under the reader, and on iOS the compensation for that shift is
      // deferred until the momentum ends.
      expect(useMessengerStore.getState().messages.map((m) => m.id)).toEqual(["m3"]);
      expect(useMessengerStore.getState().isLoadingMore).toBe(false);

      // ...and the list inserts it at the moment it chooses.
      expect(useMessengerStore.getState().flushPendingOlderMessages("conv-1")).toBe(true);
      expect(useMessengerStore.getState().messages.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);

      // The buffer is emptied, so a second flush is a no-op.
      expect(useMessengerStore.getState().flushPendingOlderMessages("conv-1")).toBe(false);
    });

    it("uses the buffered page as the cursor for the next request", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "m3", sent_at: "2025-06-01T13:00:00Z" })],
      });
      vi.mocked(messengerApi.getMessages).mockResolvedValue([
        mockMsg({ id: "m1", sent_at: "2025-06-01T11:00:00Z" }),
      ]);

      await useMessengerStore.getState().loadMoreMessages("conv-1", { postpone: true });
      await useMessengerStore.getState().loadMoreMessages("conv-1", { postpone: true });

      // The second page is fetched *older* than the buffered one — asking for
      // the same cursor twice would return the same page forever.
      expect(messengerApi.getMessages).toHaveBeenNthCalledWith(1, "conv-1", "m3");
      expect(messengerApi.getMessages).toHaveBeenNthCalledWith(2, "conv-1", "m1");
    });

    it("drops a buffered page when the conversation moves on", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "m3", sent_at: "2025-06-01T13:00:00Z" })],
      });
      vi.mocked(messengerApi.getMessages).mockResolvedValue([
        mockMsg({ id: "m1", sent_at: "2025-06-01T11:00:00Z" }),
      ]);
      await useMessengerStore.getState().loadMoreMessages("conv-1", { postpone: true });

      // The reader switched chats: the page belongs to the old one and must not
      // be prepended into the new conversation's list.
      useMessengerStore.setState({
        selectedConversationId: "conv-2",
        messages: [mockMsg({ id: "n1", sent_at: "2025-06-01T13:00:00Z" })],
      });
      expect(useMessengerStore.getState().flushPendingOlderMessages("conv-1")).toBe(false);
      expect(useMessengerStore.getState().messages.map((m) => m.id)).toEqual(["n1"]);
    });
  });

  describe("staged send", () => {
    const staged = (id: string, type: StagedAttachment["type"] = "image"): StagedAttachment => ({
      id,
      file: new File(["x"], `${id}.jpg`, { type: "image/jpeg" }),
      type,
      previewUrl: `blob:${id}`,
    });

    beforeEach(() => {
      __resetStagedBatchesForTests();
    });

    it("inserts the optimistic bubble with local previews and the clock", () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        conversations: [mockConv()],
        selectedConversationId: "conv-1",
      });

      useMessengerStore.getState().insertPendingMessage({
        conversationId: "conv-1",
        clientId: "client-stage",
        content: "смотрите",
        attachments: [
          {
            url: "local:st_1",
            type: "image",
            name: "a.jpg",
            size: 10,
            mime: "image/jpeg",
            localPreviewUrl: "blob:a",
            uploadProgress: 0,
          },
        ],
      });

      const state = useMessengerStore.getState();
      expect(state.messages).toHaveLength(1);
      expect(state.messages[0]).toMatchObject({
        id: "temp_client-stage",
        client_id: "client-stage",
        localStatus: "sending",
        content: "смотрите",
      });
      expect(state.messages[0].attachments?.[0].localPreviewUrl).toBe("blob:a");
      expect(state.messages[0].attachments?.[0].uploadProgress).toBe(0);
      // The chat-list line reflects the pending message immediately.
      expect(state.conversations[0].last_message_preview).toBe("смотрите");
      // Blob URLs die with the tab: the optimistic row is never cached.
      expect(saveCachedMessages).not.toHaveBeenCalled();
    });

    it("updates only the matching attachment's progress", () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        conversations: [mockConv()],
        selectedConversationId: "conv-1",
      });
      useMessengerStore.getState().insertPendingMessage({
        conversationId: "conv-1",
        clientId: "client-progress",
        content: "",
        attachments: [
          { url: "local:a", type: "image", name: "a.jpg", size: 1, mime: "image/jpeg", uploadProgress: 0 },
          { url: "local:b", type: "image", name: "b.jpg", size: 1, mime: "image/jpeg", uploadProgress: 0 },
        ],
      });

      useMessengerStore.getState().updateAttachmentProgress("conv-1", "client-progress", 1, 42);

      const attachments = useMessengerStore.getState().messages[0].attachments!;
      expect(attachments[0].uploadProgress).toBe(0);
      expect(attachments[1].uploadProgress).toBe(42);
    });

    it("turns the bubble into the failed state and drops the ring", () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        conversations: [mockConv()],
        selectedConversationId: "conv-1",
      });
      useMessengerStore.getState().insertPendingMessage({
        conversationId: "conv-1",
        clientId: "client-fail",
        content: "",
        attachments: [
          { url: "local:a", type: "image", name: "a.jpg", size: 1, mime: "image/jpeg", uploadProgress: 63 },
        ],
      });

      useMessengerStore.getState().failPendingMessage("conv-1", "client-fail");

      const state = useMessengerStore.getState();
      expect(state.messages[0].localStatus).toBe("failed");
      expect(state.messages[0].attachments?.[0].uploadProgress).toBeUndefined();
      // The caller owns the notification (it can name the file); the store does
      // not raise a second, generic error toast.
      expect(state.error).toBeNull();
    });

    it("deleting a failed bubble frees its staged batch", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        conversations: [mockConv()],
        selectedConversationId: "conv-1",
      });
      useMessengerStore.getState().insertPendingMessage({
        conversationId: "conv-1",
        clientId: "client-delete",
        content: "",
        attachments: [{ url: "local:a", type: "image", name: "a.jpg", size: 1, mime: "image/jpeg" }],
      });
      useMessengerStore.getState().failPendingMessage("conv-1", "client-delete");
      rememberStagedBatch("client-delete", [staged("st_1")]);

      await useMessengerStore.getState().deleteMessage("temp_client-delete");

      expect(useMessengerStore.getState().messages).toHaveLength(0);
      expect(takeStagedBatch("client-delete")).toBeNull();
    });
  });

  describe("sendMessage", () => {
    it("adds optimistic message then replaces with server response", async () => {
      useMessengerStore.setState({ me: { id: "u1", username: "test" }, selectedConversationId: "conv-1" });
      const sent = mockMsg({ id: "server-id", client_id: "client-abc" });
      vi.mocked(messengerApi.sendMessage).mockResolvedValue(sent);
      vi.mocked(messengerApi.listConversations).mockResolvedValue([]);

      const msgId = await useMessengerStore.getState().sendMessage("Hello!", "client-abc");

      expect(msgId).toBe("server-id");
      const state = useMessengerStore.getState();
      expect(state.messages[0].id).toBe("server-id");
      expect(state.messages[0].localStatus).toBe("sent");
    });

    it("keeps a network failure queued and shows the clock", async () => {
      useMessengerStore.setState({ me: { id: "u1", username: "test" }, selectedConversationId: "conv-1" });
      vi.mocked(messengerApi.sendMessage).mockRejectedValue(new Error("network down"));

      const msgId = await useMessengerStore.getState().sendMessage("Hello!", "client-net");

      // A queued message counts as sent for the caller (the composer clears,
      // the album moves on); only a refusal keeps the draft.
      expect(msgId).toBe("temp_client-net");
      const state = useMessengerStore.getState();
      // Still the reader's message, still on its way: the outbox retries it.
      expect(state.messages[0].localStatus).toBe("sending");
      expect(state.error).toBeNull();
      const queued = await listOutbox("u1");
      expect(queued.map((entry) => entry.clientId)).toContain("client-net");
    });

    it("keeps sticker type, payload and reply in the outbox and retries them intact", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        conversations: [mockConv({ last_message_preview: "Hello!" })],
        selectedConversationId: "conv-1",
      });
      const payload = {
        sticker_id: "30000000-0000-0000-0000-000000000001",
        pack_id: "40000000-0000-0000-0000-000000000001",
        image_url: "u1/p/cat.webp",
        name: "cat",
        is_animated: false,
      };
      vi.mocked(messengerApi.sendMessage).mockRejectedValueOnce(new Error("network down"));

      const msgId = await useMessengerStore.getState().sendMessage(
        "",
        "client-sticker",
        "parent-1",
        undefined,
        undefined,
        { type: "sticker", payload },
      );

      expect(msgId).toBe("temp_client-sticker");
      let state = useMessengerStore.getState();
      expect(state.messages[0]).toMatchObject({
        id: "temp_client-sticker",
        type: "sticker",
        payload,
        parent_message_id: "parent-1",
        localStatus: "sending",
      });
      expect(state.conversations[0].last_message_preview).toBe("Стикер");
      const queued = await listOutbox("u1");
      expect(queued).toHaveLength(1);
      expect(queued[0]).toMatchObject({
        type: "sticker",
        payload,
        parentMessageId: "parent-1",
        content: "",
      });

      // A later retry must send the same envelope and replace the optimistic
      // bubble with the server's canonical sticker message.
      await putOutbox({ ...queued[0], nextAttemptAt: 0 });
      vi.mocked(messengerApi.sendMessage).mockResolvedValueOnce(
        mockMsg({
          id: "srv-sticker",
          client_id: "client-sticker",
          content: "",
          type: "sticker",
          payload,
          parent_message_id: "parent-1",
        }),
      );
      await useMessengerStore.getState().flushOutbox();

      expect(messengerApi.sendMessage).toHaveBeenLastCalledWith(
        "conv-1",
        "",
        "client-sticker",
        "parent-1",
        undefined,
        { type: "sticker", payload },
      );
      state = useMessengerStore.getState();
      expect(state.messages).toHaveLength(1);
      expect(state.messages[0]).toMatchObject({
        id: "srv-sticker",
        type: "sticker",
        payload,
        localStatus: "sent",
      });
      expect(await listOutbox("u1")).toHaveLength(0);
    });

    it("marks a permanently refused message as failed and drops it from the queue", async () => {
      useMessengerStore.setState({ me: { id: "u1", username: "test" }, selectedConversationId: "conv-1" });
      const refused = Object.assign(new Error("bad request"), { status: 400 });
      vi.mocked(messengerApi.sendMessage).mockRejectedValue(refused);

      const msgId = await useMessengerStore.getState().sendMessage("Hello!", "client-bad");

      expect(msgId).toBe("");
      const state = useMessengerStore.getState();
      expect(state.messages[0].localStatus).toBe("failed");
      expect(state.error).toBe("Не удалось отправить сообщение");
      expect(await listOutbox("u1")).toHaveLength(0);
    });

    it("delivers a burst one at a time, in the order it was written", async () => {
      useMessengerStore.setState({ me: { id: "u1", username: "test" }, selectedConversationId: "conv-1" });
      const wire: string[] = [];
      let releaseFirst: () => void = () => {};
      const firstInFlight = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      vi.mocked(messengerApi.sendMessage).mockImplementation(async (_conv, content, clientId) => {
        wire.push(clientId);
        if (clientId === "client-a") await firstInFlight;
        return mockMsg({ id: `msg-${clientId}`, client_id: clientId, content });
      });

      // Telegram's model: the composer never waits, so both go out at once…
      const first = useMessengerStore.getState().sendMessage("первое", "client-a");
      const second = useMessengerStore.getState().sendMessage("второе", "client-b");

      await vi.waitFor(() => expect(wire).toEqual(["client-a"]));
      // …both bubbles are already in the chat with a clock…
      expect(
        useMessengerStore.getState().messages.filter((m) => m.localStatus === "sending"),
      ).toHaveLength(2);
      // …and the second request waits for the first: order beats parallelism.
      expect(wire).toEqual(["client-a"]);

      releaseFirst();
      await Promise.all([first, second]);
      expect(wire).toEqual(["client-a", "client-b"]);
      const sent = useMessengerStore.getState().messages.filter((m) => m.localStatus === "sent");
      expect(sent.map((m) => m.content)).toEqual(["первое", "второе"]);
    });

    it("leases an in-flight message so a concurrent flush cannot send it twice", async () => {
      useMessengerStore.setState({ me: { id: "u1", username: "test" }, selectedConversationId: "conv-1" });
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.mocked(messengerApi.sendMessage).mockImplementation(async (_conv, _content, clientId) => {
        await gate;
        return mockMsg({ id: `msg-${clientId}`, client_id: clientId });
      });

      const pending = useMessengerStore.getState().sendMessage("не дублируй", "client-lease");
      await vi.waitFor(async () => expect(await listOutbox("u1")).toHaveLength(1));

      const [entry] = await listOutbox("u1");
      expect(entry.nextAttemptAt).toBeGreaterThan(Date.now());

      // The periodic flush sees the entry but leaves it to its owner.
      await useMessengerStore.getState().flushOutbox();
      expect(messengerApi.sendMessage).toHaveBeenCalledTimes(1);

      release();
      await pending;
      expect(await listOutbox("u1")).toHaveLength(0);
    });

    it("flushes a queued message when the network is back", async () => {
      const optimistic = mockMsg({ id: "temp_client-1", client_id: "client-1", localStatus: "sending" });
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "conv-1",
        messages: [optimistic],
      });
      await putOutbox({
        key: outboxKey("u1", "conv-1", "client-1"),
        ownerId: "u1",
        conversationId: "conv-1",
        content: "Hello",
        clientId: "client-1",
        attachments: [],
        createdAt: Date.now() - 5000,
        attempts: 0,
        nextAttemptAt: 0,
      });
      vi.mocked(messengerApi.sendMessage).mockResolvedValue(
        mockMsg({ id: "msg-real", client_id: "client-1", content: "Hello" }),
      );

      await useMessengerStore.getState().flushOutbox();

      expect(messengerApi.sendMessage).toHaveBeenCalledTimes(1);
      expect(await listOutbox("u1")).toHaveLength(0);
      expect(useMessengerStore.getState().messages[0].localStatus).toBe("sent");
    });

    it("returns empty if no conversation selected", async () => {
      const msgId = await useMessengerStore.getState().sendMessage("Hello!", "c1");
      expect(msgId).toBe("");
    });
  });

  describe("editMessage", () => {
    it("optimistically updates message content", async () => {
      useMessengerStore.setState({
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "msg-1", content: "Old" })],
      });
      vi.mocked(messengerApi.editMessage).mockResolvedValue({ updated: true });

      await useMessengerStore.getState().editMessage("msg-1", "New content");

      const msg = useMessengerStore.getState().messages[0];
      expect(msg.content).toBe("New content");
      expect(msg.is_edited).toBe(true);
    });

    it("updates the conversation preview when the newest message is edited", async () => {
      useMessengerStore.setState({
        selectedConversationId: "conv-1",
        conversations: [mockConv({ id: "conv-1", last_message_preview: "Old" })],
        messages: [mockMsg({ id: "msg-1", content: "Old" })],
      });
      vi.mocked(messengerApi.editMessage).mockResolvedValue({ updated: true });

      await useMessengerStore.getState().editMessage("msg-1", "New content");

      expect(useMessengerStore.getState().conversations[0].last_message_preview).toBe("New content");
    });

    it("sets error on failure", async () => {
      useMessengerStore.setState({ selectedConversationId: "conv-1", messages: [mockMsg()] });
      vi.mocked(messengerApi.editMessage).mockRejectedValue(new Error("fail"));

      await useMessengerStore.getState().editMessage("msg-1", "New");

      expect(useMessengerStore.getState().error).toBe("Не удалось отредактировать сообщение");
    });
  });

  it("drops a queued message from the outbox when the reader deletes it", async () => {
    useMessengerStore.setState({
      me: { id: "u1", username: "test" },
      selectedConversationId: "conv-1",
      messages: [mockMsg({ id: "temp_client-1", client_id: "client-1", localStatus: "sending" })],
    });
    await putOutbox({
      key: outboxKey("u1", "conv-1", "client-1"),
      ownerId: "u1",
      conversationId: "conv-1",
      content: "не хочу",
      clientId: "client-1",
      attachments: [],
      createdAt: Date.now(),
      attempts: 1,
      nextAttemptAt: Date.now(),
    });

    await useMessengerStore.getState().deleteMessage("temp_client-1");
    await Promise.resolve();

    // No server row exists, and the retry must not resurrect the bubble.
    expect(messengerApi.deleteMessage).not.toHaveBeenCalled();
    expect(useMessengerStore.getState().messages).toHaveLength(0);
    expect(await listOutbox("u1")).toHaveLength(0);
  });

  it("recomputes the chat preview when a queued message is deleted", async () => {
    useMessengerStore.setState({
      me: { id: "u1", username: "test" },
      selectedConversationId: "conv-1",
      conversations: [mockConv({ id: "conv-1", last_message_preview: "черновик" })],
      messages: [mockMsg({ id: "temp_client-2", client_id: "client-2", localStatus: "sending", content: "черновик" })],
    });

    await useMessengerStore.getState().deleteMessage("temp_client-2");

    expect(useMessengerStore.getState().messages).toHaveLength(0);
    expect(useMessengerStore.getState().conversations[0].last_message_preview).toBeNull();
  });

  describe("deleteMessage", () => {
    it("updates the chat list line to the surviving message", async () => {
      vi.mocked(messengerApi.deleteMessage).mockResolvedValue({ deleted: true });
      useMessengerStore.setState({
        selectedConversationId: "conv-1",
        conversations: [mockConv({ id: "conv-1", last_message_preview: "второе", last_message_sender_id: "u1" })],
        messages: [
          mockMsg({ id: "m1", content: "первое", sent_at: "2025-06-01T12:00:00Z", sender_user_id: "u1" }),
          mockMsg({ id: "m2", content: "второе", sent_at: "2025-06-01T12:01:00Z", sender_user_id: "u1" }),
        ],
      });

      await useMessengerStore.getState().deleteMessage("m2");

      // No wait for the server broadcast: the list already shows «первое».
      const conversation = useMessengerStore.getState().conversations[0];
      expect(conversation.last_message_preview).toBe("первое");
      expect(conversation.last_message_at).toBe("2025-06-01T12:00:00Z");
    });

    it("clears the chat list line when the chat becomes empty", async () => {
      vi.mocked(messengerApi.deleteMessage).mockResolvedValue({ deleted: true });
      useMessengerStore.setState({
        selectedConversationId: "conv-1",
        conversations: [mockConv({ id: "conv-1" })],
        messages: [mockMsg({ id: "only", content: "последнее" })],
      });

      await useMessengerStore.getState().deleteMessage("only");

      const conversation = useMessengerStore.getState().conversations[0];
      expect(conversation.last_message_preview).toBeNull();
      expect(conversation.last_message_at).toBeNull();
      expect(conversation.last_message_sender_id).toBeNull();
    });

    it("starts the exit at once and drops the row when it ends", async () => {
      useMessengerStore.setState({
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "msg-1", content: "Hello" })],
      });
      let release: (value: unknown) => void = () => {};
      vi.mocked(messengerApi.deleteMessage).mockImplementation(
        () => new Promise((resolve) => { release = resolve as (value: unknown) => void; }) as never,
      );

      const pending = useMessengerStore.getState().deleteMessage("msg-1");

      // The row stays mounted for the animation, but it is already leaving…
      const during = useMessengerStore.getState().messages;
      expect(during).toHaveLength(1);
      expect(during[0].deleting).toBe(true);
      // …and the request does not wait for it.
      expect(messengerApi.deleteMessage).toHaveBeenCalledWith("conv-1", "msg-1");

      release({ deleted: true });
      await pending;
      expect(isMessageDeleted("msg-1")).toBe(true);

      // …until the exit ends and the store removes it for good.
      await vi.waitFor(() => expect(useMessengerStore.getState().messages).toHaveLength(0));
    });

    it("puts the message back when the delete fails", async () => {
      useMessengerStore.setState({
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "msg-1", content: "Hello" })],
      });
      vi.mocked(messengerApi.deleteMessage).mockRejectedValue(new Error("offline"));

      await useMessengerStore.getState().deleteMessage("msg-1");

      // The exit plays out, then the row is re-created (a fresh node, so no
      // half-finished exit styles can hide it).
      await vi.waitFor(() => {
        const messages = useMessengerStore.getState().messages;
        expect(messages).toHaveLength(1);
        expect(messages[0].deleting).toBeFalsy();
      }, { timeout: 2000 });
      const messages = useMessengerStore.getState().messages;
      expect(messages[0].id).toBe("msg-1");
      expect(messages[0].content).toBe("Hello");
      // A failed delete is not remembered as a deletion.
      expect(isMessageDeleted("msg-1")).toBe(false);
      expect(useMessengerStore.getState().error).toBe("Не удалось удалить сообщение");
    });

    it("deleting a bubble whose send is still in flight erases the row the server creates", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "conv-1",
      });
      let release: (message: MessageView) => void = () => {};
      vi.mocked(messengerApi.sendMessage).mockImplementation(
        () => new Promise<MessageView>((resolve) => { release = resolve; }) as never,
      );
      vi.mocked(messengerApi.deleteMessage).mockResolvedValue({ deleted: true });

      const sending = useMessengerStore.getState().sendMessage("исчезни", "client-gone");
      // The bubble is optimistic, but the request starts after the outbox write:
      // wait for the send to be genuinely in flight before deleting it.
      await vi.waitFor(() => expect(messengerApi.sendMessage).toHaveBeenCalled());

      await useMessengerStore.getState().deleteMessage("temp_client-gone");
      expect(useMessengerStore.getState().messages).toHaveLength(0);

      // The request was already on the wire: the row it creates is deleted, and
      // the bubble never flashes back.
      release(mockMsg({ id: "server-gone", client_id: "client-gone", content: "исчезни" }));
      const msgId = await sending;

      expect(msgId).toBe("server-gone");
      expect(messengerApi.deleteMessage).toHaveBeenCalledWith("conv-1", "server-gone");
      expect(useMessengerStore.getState().messages).toHaveLength(0);
      expect(await listOutbox("u1")).toHaveLength(0);
    });
  });

  describe("removeMessage (realtime deletion)", () => {
    it("plays the same exit as a local delete, then drops the row", async () => {
      useMessengerStore.setState({
        selectedConversationId: "conv-1",
        conversations: [mockConv({ id: "conv-1", last_message_preview: "исчезнет" })],
        pinnedNotes: [mockMsg({ id: "m1", notesPinned: true, content: "пин" })],
        messages: [
          mockMsg({ id: "m0", content: "первое", sent_at: "2025-06-01T11:00:00Z" }),
          mockMsg({ id: "m1", content: "исчезнет", sent_at: "2025-06-01T12:00:00Z" }),
        ],
      });

      useMessengerStore.getState().removeMessage("m1");

      const state = useMessengerStore.getState();
      // The peer's message crumbles here too: the row is still mounted, flagged.
      expect(state.messages.map((m) => m.id)).toEqual(["m0", "m1"]);
      expect(state.messages[1].deleting).toBe(true);
      expect(state.pinnedNotes).toHaveLength(0);
      expect(state.conversations[0].last_message_preview).toBe("первое");
      // Journaled at once: a cache read (warm first frame, offline open) cannot
      // bring it back while the exit plays.
      expect(isMessageDeleted("m1")).toBe(true);

      await vi.waitFor(() =>
        expect(useMessengerStore.getState().messages.map((m) => m.id)).toEqual(["m0"]),
      );
    });

    it("never resurrects the message from a late echo", async () => {
      useMessengerStore.setState({ selectedConversationId: "conv-1", messages: [] });

      useMessengerStore.getState().removeMessage("m1");
      useMessengerStore.getState().addMessage(mockMsg({ id: "m1", content: "исчезнет" }));

      expect(useMessengerStore.getState().messages).toHaveLength(0);
    });

    it("does not restart the exit of a message the reader is already deleting", async () => {
      vi.mocked(messengerApi.deleteMessage).mockResolvedValue({ deleted: true });
      useMessengerStore.setState({
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "m1" })],
      });

      await useMessengerStore.getState().deleteMessage("m1");
      // The server's echo of the same delete must not push the row back.
      useMessengerStore.getState().removeMessage("m1");

      expect(useMessengerStore.getState().messages).toHaveLength(1);
      await vi.waitFor(() => expect(useMessengerStore.getState().messages).toHaveLength(0));
    });
  });

  describe("toggleReaction", () => {
    it("flips my chip optimistically and takes the server's list", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "testuser" },
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "msg-1", reactions: [] })],
      });
      let release: (value: unknown) => void = () => {};
      vi.mocked(messengerApi.toggleReaction).mockImplementation(
        () => new Promise((resolve) => { release = resolve as (value: unknown) => void; }) as never,
      );

      const pending = useMessengerStore.getState().toggleReaction("msg-1", "❤️");

      // Optimistic: the chip exists before the network answered.
      expect(useMessengerStore.getState().messages[0].reactions).toEqual([
        {
          emoji: "❤️",
          count: 1,
          mine: true,
          users: [{ id: "u1", username: "testuser" }],
          mineAt: expect.any(String),
        },
      ]);

      release({
        message_id: "msg-1",
        action: "add",
        reactions: [
          { emoji: "❤️", count: 2, mine: true, users: [{ id: "u1", username: "testuser" }, { id: "u2", username: "bob" }] },
          { emoji: "🔥", count: 1, mine: false, users: [{ id: "u2", username: "bob" }] },
        ],
      });
      await pending;

      expect(useMessengerStore.getState().messages[0].reactions?.map((c) => c.emoji)).toEqual(["❤️", "🔥"]);
      expect(useMessengerStore.getState().messages[0].reactions?.[0].count).toBe(2);
      expect(localStorage.getItem("gomo6:reactions:recent")).toBe("❤️");
    });

    it("rolls the optimistic chip back when the request fails", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "testuser" },
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "msg-1", reactions: [] })],
      });
      vi.mocked(messengerApi.toggleReaction).mockRejectedValue(new Error("offline"));

      await useMessengerStore.getState().toggleReaction("msg-1", "🔥");

      expect(useMessengerStore.getState().messages[0].reactions).toEqual([]);
    });

    it("ignores a message that is not in the open chat", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "testuser" },
        selectedConversationId: "conv-1",
        messages: [],
      });

      await useMessengerStore.getState().toggleReaction("msg-404", "❤️");

      expect(messengerApi.toggleReaction).not.toHaveBeenCalled();
    });
  });

  describe("voice listened state", () => {
    it("adds me to the listeners optimistically and calls the server", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "testuser" },
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "msg-1", voiceListenedBy: [] })],
      });
      vi.mocked(messengerApi.markVoiceListened).mockResolvedValue({ listened: true });

      await useMessengerStore.getState().markVoiceListened("msg-1");

      expect(useMessengerStore.getState().messages[0].voiceListenedBy).toEqual(["u1"]);
      expect(messengerApi.markVoiceListened).toHaveBeenCalledWith("conv-1", "msg-1");
    });

    it("rolls the optimistic listener back when the server refuses", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "testuser" },
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "msg-1", voiceListenedBy: [] })],
      });
      vi.mocked(messengerApi.markVoiceListened).mockRejectedValue(new Error("offline"));

      await useMessengerStore.getState().markVoiceListened("msg-1");

      expect(useMessengerStore.getState().messages[0].voiceListenedBy).toEqual([]);
    });

    it("is idempotent for me and folds a peer's realtime delta", () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "testuser" },
        messages: [mockMsg({ id: "msg-1", voiceListenedBy: ["u1"] })],
      });
      useMessengerStore.getState().applyVoiceListenedEvent({ message_id: "msg-1", user_id: "u1" });
      expect(useMessengerStore.getState().messages[0].voiceListenedBy).toEqual(["u1"]);

      useMessengerStore.getState().applyVoiceListenedEvent({ message_id: "msg-1", user_id: "u2" });
      expect(useMessengerStore.getState().messages[0].voiceListenedBy).toEqual(["u1", "u2"]);
    });
  });

  describe("applyReactionEvent", () => {
    it("folds a peer's delta into the chips", () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "testuser" },
        messages: [mockMsg({ id: "msg-1", reactions: [] })],
      });

      useMessengerStore.getState().applyReactionEvent({
        message_id: "msg-1",
        emoji: "😂",
        user_id: "u2",
        username: "bob",
        action: "add",
      });

      expect(useMessengerStore.getState().messages[0].reactions).toEqual([
        { emoji: "😂", count: 1, mine: false, users: [{ id: "u2", username: "bob" }] },
      ]);
    });

    it("ignores a delta for a message the client does not hold", () => {
      useMessengerStore.setState({ me: { id: "u1", username: "testuser" }, messages: [] });

      useMessengerStore.getState().applyReactionEvent({
        message_id: "msg-404",
        emoji: "❤️",
        user_id: "u2",
        username: "bob",
        action: "add",
      });

      expect(useMessengerStore.getState().messages).toEqual([]);
    });
  });

  describe("markRead", () => {
    it("resets unread_count for conversation", async () => {
      useMessengerStore.setState({
        selectedConversationId: "conv-1",
        conversations: [mockConv({ id: "conv-1", unread_count: 5 })],
      });
      vi.mocked(messengerApi.markRead).mockResolvedValue({ ok: true });

      await useMessengerStore.getState().markRead("msg-1");

      expect(useMessengerStore.getState().conversations[0].unread_count).toBe(0);
    });

    it("collapses a scroll burst into ONE debounced read-line request (newest message)", async () => {
      vi.useFakeTimers();
      try {
        useMessengerStore.setState({
          conversations: [mockConv({ id: "conv-1", unread_count: 2 })],
        });
        vi.mocked(messengerApi.markRead).mockResolvedValue({ ok: true });

        // A single scroll pass reports many visible messages; the backend
        // marks the whole prefix up to the newest one, so only the newest
        // line ever fires a request.
        queueMarkRead("conv-1", "00000000-0000-0000-0000-000000000001", "2025-06-01T12:00:00Z");
        queueMarkRead("conv-1", "00000000-0000-0000-0000-000000000002", "2025-06-01T12:01:00Z");
        // Older line reported again — subsumed by the pending newest line.
        queueMarkRead("conv-1", "00000000-0000-0000-0000-000000000001", "2025-06-01T12:00:00Z");
        // The debounce has not fired yet — nothing was sent.
        expect(messengerApi.markRead).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(500);

        expect(messengerApi.markRead).toHaveBeenCalledTimes(1);
        expect(messengerApi.markRead).toHaveBeenCalledWith(
          "conv-1",
          "00000000-0000-0000-0000-000000000002",
        );
        expect(useMessengerStore.getState().conversations[0].unread_count).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it("retries a failed read line instead of leaving the chat unread", async () => {
      vi.useFakeTimers();
      try {
        useMessengerStore.setState({
          conversations: [mockConv({ id: "conv-1", unread_count: 5 })],
        });
        vi.mocked(messengerApi.markRead).mockRejectedValueOnce(new Error("offline"));

        queueMarkRead("conv-1", "00000000-0000-0000-0000-000000000004", "2025-06-01T12:04:00Z");
        await vi.advanceTimersByTimeAsync(500);
        expect(messengerApi.markRead).toHaveBeenCalledTimes(1);

        // The request failed; the line must come back and be tried again, not be
        // dropped until the reader happens to scroll once more.
        vi.mocked(messengerApi.markRead).mockResolvedValue({ ok: true });
        await vi.advanceTimersByTimeAsync(3500);

        expect(messengerApi.markRead).toHaveBeenCalledTimes(2);
        expect(messengerApi.markRead).toHaveBeenLastCalledWith(
          "conv-1",
          "00000000-0000-0000-0000-000000000004",
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("never sends a read line older than the last confirmed one (scrolling up)", async () => {
      vi.useFakeTimers();
      try {
        useMessengerStore.setState({
          conversations: [mockConv({ id: "conv-1", unread_count: 2 })],
        });
        vi.mocked(messengerApi.markRead).mockResolvedValue({ ok: true });

        // User is at the bottom — the newest message is the read line.
        queueMarkRead("conv-1", "00000000-0000-0000-0000-000000000005", "2025-06-01T12:05:00Z");
        await vi.advanceTimersByTimeAsync(500);
        expect(messengerApi.markRead).toHaveBeenCalledTimes(1);

        // Scrolling up reveals older messages — they are already covered by
        // the prefix, so no second request may fire.
        queueMarkRead("conv-1", "00000000-0000-0000-0000-000000000003", "2025-06-01T12:03:00Z");
        await vi.advanceTimersByTimeAsync(500);

        expect(messengerApi.markRead).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not touch the store when the read line does not advance (steady-state scroll)", () => {
      useMessengerStore.setState({
        conversations: [mockConv({ id: "conv-1", unread_count: 0 })],
      });
      const conversationsBefore = useMessengerStore.getState().conversations;
      const convBefore = conversationsBefore[0];

      // Same line reported again (scroll events while already read) and an
      // older line (scrolling up) must not create new conversation objects —
      // that used to re-render the whole chat on every scroll event.
      queueMarkRead("conv-1", "00000000-0000-0000-0000-000000000001", "2025-06-01T12:00:00Z");
      queueMarkRead("conv-1", "00000000-0000-0000-0000-000000000001", "2025-06-01T12:00:00Z");
      queueMarkRead("conv-1", "00000000-0000-0000-0000-000000000000", "2025-06-01T11:00:00Z");

      expect(useMessengerStore.getState().conversations).toBe(conversationsBefore);
      expect(useMessengerStore.getState().conversations[0]).toBe(convBefore);
    });

    it("flushes the pending read line immediately without waiting for the debounce", () => {
      vi.useFakeTimers();
      try {
        useMessengerStore.setState({
          me: { id: "u1", username: "testuser" },
          conversations: [mockConv({ id: "conv-1", unread_count: 2 })],
        });
        vi.mocked(messengerApi.markRead).mockResolvedValue({ ok: true });

        queueMarkRead("conv-1", "00000000-0000-0000-0000-000000000010", "2025-06-01T12:10:00Z");
        expect(messengerApi.markRead).not.toHaveBeenCalled();

        flushReadReceipts();

        expect(messengerApi.markRead).toHaveBeenCalledTimes(1);
        expect(messengerApi.markRead).toHaveBeenCalledWith(
          "conv-1",
          "00000000-0000-0000-0000-000000000010",
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("persists the read line across a reload so a stale server counter cannot bring back an old unread marker", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "testuser" },
        conversations: [mockConv({ id: "conv-1", unread_count: 2, last_message_at: "2025-06-01T12:00:00Z", last_read_at: "2025-06-01T11:00:00Z" })],
      });
      vi.mocked(messengerApi.markRead).mockResolvedValue({ ok: true });

      queueMarkRead("conv-1", "00000000-0000-0000-0000-000000000011", "2025-06-01T12:00:00Z");
      flushReadReceipts();

      // Simulate a full reload: in-memory state is gone, only localStorage and
      // the (possibly stale) server list response remain.
      destroyMessenger();
      useMessengerStore.setState({ me: { id: "u1", username: "testuser" }, conversations: [] });
      vi.mocked(messengerApi.listConversations).mockResolvedValue([
        mockConv({
          id: "conv-1",
          unread_count: 2,
          last_message_at: "2025-06-01T12:00:00Z",
          last_read_at: "2025-06-01T11:00:00Z",
        }),
      ]);

      await useMessengerStore.getState().loadConversations();

      expect(getConversationReadThrough("conv-1")).toBe("2025-06-01T12:00:00Z");
      const conv = useMessengerStore.getState().conversations[0];
      expect(conv.unread_count).toBe(0);
      expect(conv.last_read_at).toBe("2025-06-01T12:00:00Z");
    });

    it("sends a new request when the read line advances further down", async () => {
      vi.useFakeTimers();
      try {
        useMessengerStore.setState({
          conversations: [mockConv({ id: "conv-1", unread_count: 2 })],
        });
        vi.mocked(messengerApi.markRead).mockResolvedValue({ ok: true });

        queueMarkRead("conv-1", "00000000-0000-0000-0000-000000000001", "2025-06-01T12:00:00Z");
        await vi.advanceTimersByTimeAsync(500);
        // The user keeps scrolling down — the line advances, one more request.
        queueMarkRead("conv-1", "00000000-0000-0000-0000-000000000002", "2025-06-01T12:01:00Z");
        await vi.advanceTimersByTimeAsync(500);

        expect(messengerApi.markRead).toHaveBeenCalledTimes(2);
        expect(messengerApi.markRead).toHaveBeenNthCalledWith(
          1,
          "conv-1",
          "00000000-0000-0000-0000-000000000001",
        );
        expect(messengerApi.markRead).toHaveBeenNthCalledWith(
          2,
          "conv-1",
          "00000000-0000-0000-0000-000000000002",
        );
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("conversation lifecycle actions", () => {
    it("deleteConversation calls the API and removes the chat locally (both sides)", async () => {
      vi.mocked(messengerApi.deleteConversation).mockResolvedValue({ deleted: true });
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        conversations: [mockConv({ id: "conv-1" }), mockConv({ id: "conv-2" })],
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "msg-1" })],
        hasMoreMessages: true,
      });

      const ok = await useMessengerStore.getState().deleteConversation("conv-1");

      expect(ok).toBe(true);
      expect(messengerApi.deleteConversation).toHaveBeenCalledWith("conv-1");
      const state = useMessengerStore.getState();
      expect(state.conversations.map((c) => c.id)).toEqual(["conv-2"]);
      expect(state.selectedConversationId).toBeNull();
      expect(state.messages).toEqual([]);
    });

    it("pins a chat optimistically above the rest and persists the server order", async () => {
      vi.mocked(messengerApi.setConversationPinned).mockResolvedValue({
        pinned: true,
        pinned_at: "2026-06-02T12:00:00Z",
      });
      useMessengerStore.setState({
        conversations: [
          mockConv({ id: "conv-1", last_message_at: "2026-06-01T12:00:00Z" }),
          mockConv({ id: "conv-2", last_message_at: "2026-05-01T12:00:00Z", is_pinned: true, pinned_at: "2026-05-02T00:00:00Z" }),
        ],
      });

      const ok = await useMessengerStore.getState().setConversationPinned("conv-1", true);

      expect(ok).toBe(true);
      expect(messengerApi.setConversationPinned).toHaveBeenCalledWith("conv-1", true);
      const conversations = useMessengerStore.getState().conversations;
      expect(conversations.map((c) => c.id)).toEqual(["conv-1", "conv-2"]);
      expect(conversations[0]).toMatchObject({ is_pinned: true, pinned_at: "2026-06-02T12:00:00Z" });
    });

    it("refuses a fourth pinned chat and reverts on failure", async () => {
      useMessengerStore.setState({
        conversations: [
          mockConv({ id: "p1", is_pinned: true, pinned_at: "2026-01-03T00:00:00Z" }),
          mockConv({ id: "p2", is_pinned: true, pinned_at: "2026-01-02T00:00:00Z" }),
          mockConv({ id: "p3", is_pinned: true, pinned_at: "2026-01-01T00:00:00Z" }),
          mockConv({ id: "p4" }),
        ],
      });
      expect(await useMessengerStore.getState().setConversationPinned("p4", true)).toBe(false);
      expect(messengerApi.setConversationPinned).not.toHaveBeenCalled();

      vi.mocked(messengerApi.setConversationPinned).mockRejectedValueOnce(new Error("boom"));
      useMessengerStore.setState({ conversations: [mockConv({ id: "p4" })] });
      expect(await useMessengerStore.getState().setConversationPinned("p4", true)).toBe(false);
      expect(messengerApi.setConversationPinned).toHaveBeenCalledWith("p4", true);
      expect(useMessengerStore.getState().conversations.find((c) => c.id === "p4")?.is_pinned).toBeFalsy();
    });

    it("clearConversationHistory keeps the chat row but empties its messages and preview", async () => {
      vi.mocked(messengerApi.clearConversationHistory).mockResolvedValue({ cleared: true });
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        conversations: [mockConv({ id: "conv-1", unread_count: 2, last_message_preview: "old" })],
        selectedConversationId: "conv-1",
        messages: [mockMsg({ id: "msg-1" })],
        pinnedMessages: [mockMsg({ id: "msg-1" })],
        hasMoreMessages: true,
      });

      const ok = await useMessengerStore.getState().clearConversationHistory("conv-1");

      expect(ok).toBe(true);
      expect(messengerApi.clearConversationHistory).toHaveBeenCalledWith("conv-1");
      const state = useMessengerStore.getState();
      expect(state.conversations).toHaveLength(1);
      expect(state.conversations[0]).toMatchObject({
        id: "conv-1",
        last_message_at: null,
        last_message_preview: null,
        last_message_sender_id: null,
        pinned_message_id: null,
        unread_count: 0,
        last_read_at: null,
      });
      expect(state.messages).toEqual([]);
      expect(state.pinnedMessages).toEqual([]);
      expect(state.hasMoreMessages).toBe(false);
    });
  });

  describe("createConversation", () => {
    it("creates conversation and refreshes list", async () => {
      vi.mocked(messengerApi.getOrCreateConversation).mockResolvedValue({ conversation_id: "conv-new" });
      vi.mocked(messengerApi.listConversations).mockResolvedValue([mockConv({ id: "conv-new" })]);

      const id = await useMessengerStore.getState().createConversation("u2");

      expect(id).toBe("conv-new");
    });

    it("forces a fresh list and ensures a new chat is present despite the list cache TTL", async () => {
      vi.mocked(messengerApi.listConversations).mockResolvedValueOnce([
        mockConv({ id: "conv-old", other_user_id: "u-old" }),
      ]);
      await useMessengerStore.getState().loadConversations();

      vi.mocked(messengerApi.getOrCreateConversation).mockResolvedValue({ conversation_id: "conv-new" });
      vi.mocked(messengerApi.listConversations).mockResolvedValueOnce([
        mockConv({ id: "conv-new", other_user_id: "u2" }),
        mockConv({ id: "conv-old", other_user_id: "u-old" }),
      ]);

      const id = await useMessengerStore.getState().createConversation("u2");

      expect(id).toBe("conv-new");
      expect(messengerApi.listConversations).toHaveBeenCalledTimes(2);
      expect(useMessengerStore.getState().conversations.some((c) => c.id === "conv-new")).toBe(true);
    });

    it("returns null on failure", async () => {
      vi.mocked(messengerApi.getOrCreateConversation).mockRejectedValue(new Error("fail"));

      const id = await useMessengerStore.getState().createConversation("u2");

      expect(id).toBeNull();
      expect(useMessengerStore.getState().error).toBe("Не удалось открыть диалог");
    });
  });

  describe("notes (E2E self-chat)", () => {
    function notesConv(): ConversationView {
      return mockConv({
        id: "notes-1",
        is_notes: true,
        other_user_id: null,
        other_username: "",
        member_count: 1,
        last_message_preview: null,
      });
    }

    it("creates the notes conversation via API", async () => {
      vi.mocked(messengerApi.getOrCreateNotes).mockResolvedValue({ conversation_id: "notes-1" });
      vi.mocked(messengerApi.listConversations).mockResolvedValue([notesConv()]);

      const id = await useMessengerStore.getState().ensureNotesConversation();

      expect(id).toBe("notes-1");
      expect(useMessengerStore.getState().conversations[0].is_notes).toBe(true);
    });

    it("forces a fresh conversation list after creating the notes chat", async () => {
      // Prime the 30s list TTL with a snapshot that predates the notes chat.
      vi.mocked(messengerApi.listConversations).mockResolvedValueOnce([mockConv({ id: "conv-other" })]);
      await useMessengerStore.getState().loadConversations();

      vi.mocked(messengerApi.getOrCreateNotes).mockResolvedValue({ conversation_id: "notes-1" });
      vi.mocked(messengerApi.listConversations).mockResolvedValueOnce([
        mockConv({ id: "conv-other" }),
        notesConv(),
      ]);

      const id = await useMessengerStore.getState().ensureNotesConversation();

      expect(id).toBe("notes-1");
      expect(useMessengerStore.getState().conversations.some((c) => c.id === "notes-1")).toBe(true);
    });

    it("keeps older notes history reachable (hasMoreMessages true on a full page)", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "notes-1",
        conversations: [notesConv()],
      });
      vi.mocked(messengerApi.getMessages).mockResolvedValue(
        Array.from({ length: 50 }, (_, index) =>
          mockMsg({ id: `note-${index}`, conversation_id: "notes-1", content: "заметка" }),
        ),
      );

      await useMessengerStore.getState().loadMessages("notes-1");

      expect(useMessengerStore.getState().hasMoreMessages).toBe(true);
    });

    it("encrypts content before sending and decrypts the echoed ciphertext", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "notes-1",
        conversations: [notesConv()],
      });
      // The server echoes the client ciphertext verbatim (it cannot decrypt it).
      vi.mocked(messengerApi.sendMessage).mockImplementation(
        async (_convId, content) => mockMsg({ id: "server-id", client_id: "c-notes", content }),
      );
      vi.mocked(messengerApi.listConversations).mockResolvedValue([]);

      const msgId = await useMessengerStore.getState().sendMessage("Моя секретная заметка", "c-notes");

      expect(msgId).toBe("server-id");
      const wireContent = vi.mocked(messengerApi.sendMessage).mock.calls[0]![1];
      // Only ciphertext may leave the device.
      expect(wireContent.startsWith("e2enote1:")).toBe(true);
      expect(wireContent.includes("секретная")).toBe(false);
      // The store shows the readable plaintext.
      expect(useMessengerStore.getState().messages[0].content).toBe("Моя секретная заметка");
    });

    it("sends stickers in notes and keeps the sticker snapshot", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "notes-1",
        conversations: [notesConv()],
      });
      const stickerPayload = {
        sticker_id: "30000000-0000-0000-0000-000000000001",
        pack_id: "pack-1",
        image_url: "u/p/sticker.webp",
        name: "Кот",
        is_animated: false,
      };
      vi.mocked(messengerApi.sendMessage).mockResolvedValue(
        mockMsg({ id: "srv-sticker", client_id: "c-sticker", type: "sticker", content: "", payload: stickerPayload }),
      );
      vi.mocked(messengerApi.listConversations).mockResolvedValue([]);

      const msgId = await useMessengerStore.getState().sendMessage(
        "",
        "c-sticker",
        undefined,
        undefined,
        undefined,
        { type: "sticker", payload: stickerPayload },
      );

      expect(msgId).toBe("srv-sticker");
      expect(vi.mocked(messengerApi.sendMessage).mock.calls[0]![1]).toBe("");
      expect(vi.mocked(messengerApi.sendMessage).mock.calls[0]![5]).toEqual({
        type: "sticker",
        payload: stickerPayload,
      });
      expect(useMessengerStore.getState().messages[0]).toMatchObject({
        type: "sticker",
        payload: stickerPayload,
      });
    });

    it("forwards a decrypted note into a regular chat with forward metadata", async () => {
      const target = mockConv({ id: "conv-target", is_notes: false, other_user_id: "u2", other_username: "bob" });
      useMessengerStore.setState({
        me: { id: "u1", username: "alice" },
        selectedConversationId: "notes-1",
        conversations: [notesConv(), target],
        messages: [
          mockMsg({
            id: "note-msg-1",
            conversation_id: "notes-1",
            sender_user_id: "u1",
            content: "секретная мысль",
            sent_at: "2026-01-02T03:04:05Z",
          }),
        ],
      });
      vi.mocked(messengerApi.sendMessage).mockImplementation(
        async (convId, content, clientId, parentId, attachments, options) =>
          mockMsg({
            id: "srv-forwarded",
            conversation_id: convId!,
            client_id: clientId!,
            content,
            type: options?.type,
            payload: options?.payload,
            attachments,
          }),
      );

      const forwarded = await useMessengerStore.getState().forwardMessages("notes-1", "conv-target", ["note-msg-1"]);

      expect(messengerApi.forwardMessages).not.toHaveBeenCalled();
      expect(messengerApi.sendMessage).toHaveBeenCalledTimes(1);
      const call = vi.mocked(messengerApi.sendMessage).mock.calls[0]!;
      expect(call[0]).toBe("conv-target");
      expect(call[1]).toBe("секретная мысль");
      expect(call[5]).toMatchObject({
        payload: expect.objectContaining({
          forward_from: expect.objectContaining({ id: "u1", username: "alice" }),
          forward_from_chat_id: "notes-1",
          forward_from_message_id: "note-msg-1",
        }),
      });
      expect(forwarded).toHaveLength(1);
    });

    it("keeps plaintext attachment/sticker previews in notes without showing locked", async () => {
      vi.mocked(messengerApi.listConversations).mockResolvedValue([
        { ...notesConv(), last_message_preview: "Стикер" },
      ]);
      await useMessengerStore.getState().loadConversations({ force: true });
      expect(useMessengerStore.getState().conversations[0].last_message_preview).toBe("Стикер");
    });

    it("decrypts notes messages on load", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "notes-1",
        conversations: [notesConv()],
      });
      const payload = await encryptNote("старая заметка", "notes-1");
      vi.mocked(messengerApi.getMessages).mockResolvedValue([mockMsg({ id: "msg-n", content: payload })]);

      await useMessengerStore.getState().loadMessages("notes-1");

      expect(useMessengerStore.getState().messages[0].content).toBe("старая заметка");
    });

    it("decrypts notes metadata (pin / reaction tags) on load", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "notes-1",
        conversations: [notesConv()],
      });
      const payload = await encryptNote("заметка с тегами", "notes-1");
      const metaPayload = await encryptNotesMeta(
        { pinned: true, reactions: ["❤️", "🔥"] },
        "notes-1",
      );
      vi.mocked(messengerApi.getMessages).mockResolvedValue([
        mockMsg({ id: "msg-n", content: payload, notes_meta: metaPayload }),
      ]);

      await useMessengerStore.getState().loadMessages("notes-1");

      const msg = useMessengerStore.getState().messages[0];
      expect(msg.content).toBe("заметка с тегами");
      expect(msg.notesPinned).toBe(true);
      expect(msg.notesReactions).toEqual(["❤️", "🔥"]);
      expect(msg.reactions?.map((chip) => chip.emoji)).toEqual(["❤️", "🔥"]);
      expect(msg.reactions?.[0].mine).toBe(true);
    });

    it("setNotesMeta encrypts metadata and syncs it, updating state optimistically", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "notes-1",
        conversations: [notesConv()],
        messages: [mockMsg({ id: "msg-n", content: "заметка" })],
      });
      vi.mocked(messengerApi.updateNotesMeta).mockResolvedValue({ updated: true });

      await useMessengerStore.getState().setNotesMeta("msg-n", {
        pinned: true,
        reactions: ["❤️"],
      });

      const msg = useMessengerStore.getState().messages[0];
      expect(msg.notesPinned).toBe(true);
      expect(msg.notesReactions).toEqual(["❤️"]);
      expect(msg.reactions?.[0].emoji).toBe("❤️");
      // Only ciphertext may leave the device — tags never appear.
      const wire = vi.mocked(messengerApi.updateNotesMeta).mock.calls[0]![2];
      expect(wire.startsWith("e2enote1:")).toBe(true);
      expect(wire.includes("❤️")).toBe(false);
    });

    it("setNotesMeta reverts the optimistic update on failure", async () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "notes-1",
        conversations: [notesConv()],
        messages: [mockMsg({ id: "msg-n", content: "заметка", notesReactions: ["🔥"] })],
      });
      vi.mocked(messengerApi.updateNotesMeta).mockRejectedValue(new Error("fail"));

      await useMessengerStore.getState().setNotesMeta("msg-n", { pinned: false, reactions: ["❤️"] });

      const msg = useMessengerStore.getState().messages[0];
      expect(msg.notesReactions).toEqual(["🔥"]);
      expect(useMessengerStore.getState().error).toBe("Не удалось сохранить настройки заметки");
    });

    it("toggleNotesReaction toggles a tag and keeps at most three", async () => {
      expect(await importNotesKey("33".repeat(32))).toBe(true);
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "notes-1",
        conversations: [notesConv()],
        messages: [mockMsg({ id: "msg-n", content: "заметка", notesPinned: false, notesReactions: [] })],
      });
      vi.mocked(messengerApi.updateNotesMeta).mockResolvedValue({ updated: true });

      await useMessengerStore.getState().toggleNotesReaction("msg-n", "❤️");
      expect(useMessengerStore.getState().messages[0].notesReactions).toEqual(["❤️"]);

      await useMessengerStore.getState().toggleNotesReaction("msg-n", "🔥");
      await useMessengerStore.getState().toggleNotesReaction("msg-n", "😂");
      await useMessengerStore.getState().toggleNotesReaction("msg-n", "👍");
      expect(useMessengerStore.getState().messages[0].notesReactions).toEqual(["🔥", "😂", "👍"]);

      await useMessengerStore.getState().toggleNotesReaction("msg-n", "😂");
      expect(useMessengerStore.getState().messages[0].notesReactions).toEqual(["🔥", "👍"]);
    });

    it("reencrypts notes from an old key under the active key", async () => {
      const OLD_KEY = "11".repeat(32);
      const NEW_KEY = "22".repeat(32);
      expect(await importNotesKey(OLD_KEY)).toBe(true);
      const oldContent = await encryptNote("старая заметка", "notes-1");
      const oldMeta = await encryptNotesMeta({ pinned: true, reactions: ["🔥"] }, "notes-1");
      expect(await importNotesKey(NEW_KEY)).toBe(true);

      const notes = notesConv();
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "notes-1",
        conversations: [notes],
        messages: [],
      });
      vi.mocked(messengerApi.getMessages).mockResolvedValue([
        mockMsg({ id: "old-1", conversation_id: "notes-1", content: oldContent, notes_meta: oldMeta }),
      ]);
      vi.mocked(messengerApi.editMessage).mockResolvedValue({ updated: true });
      vi.mocked(messengerApi.updateNotesMeta).mockResolvedValue({ updated: true });
      vi.mocked(messengerApi.listConversations).mockResolvedValue([notes]);

      const result = await useMessengerStore.getState().reencryptNotesWithActiveKey("notes-1", OLD_KEY);

      expect(result).toEqual({ migrated: 1, stillLocked: 0 });
      const newWire = vi.mocked(messengerApi.editMessage).mock.calls[0]![2];
      expect(newWire.startsWith("e2enote1:")).toBe(true);
      expect(await decryptNote(newWire, "notes-1")).toBe("старая заметка");
      expect(messengerApi.updateNotesMeta).toHaveBeenCalled();
    });

    it("toggleNotesPin flips the pin flag", async () => {
      expect(await importNotesKey("33".repeat(32))).toBe(true);
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "notes-1",
        conversations: [notesConv()],
        messages: [mockMsg({ id: "msg-n", content: "заметка", notesPinned: false })],
      });
      vi.mocked(messengerApi.updateNotesMeta).mockResolvedValue({ updated: true });

      await useMessengerStore.getState().toggleNotesPin("msg-n");

      expect(useMessengerStore.getState().messages[0].notesPinned).toBe(true);
      const wire = vi.mocked(messengerApi.updateNotesMeta).mock.calls[0]![2];
      expect(wire.startsWith("e2enote1:")).toBe(true);
    });

    // ── favorite → notes mirror (issue #509) ──────────────────────────────
    describe("favorite notes", () => {
      const CONTENT = "__SHARE__:thread:t-1";

      it("creates an encrypted note in the notes chat with reaction-tag meta", async () => {
        vi.mocked(messengerApi.getOrCreateNotes).mockResolvedValue({ conversation_id: "notes-1" });
        vi.mocked(messengerApi.listConversations).mockResolvedValue([notesConv()]);
        vi.mocked(messengerApi.sendMessage).mockImplementation(
          async (_convId, content) => mockMsg({ id: "fav-1", client_id: "fav", content }),
        );
        vi.mocked(messengerApi.updateNotesMeta).mockResolvedValue({ updated: true });

        const id = await useMessengerStore.getState().createFavoriteNote(CONTENT, {
          reactions: ["🔖"],
        });

        expect(id).toBe("fav-1");
        // The note body leaves the device only as ciphertext.
        const wire = vi.mocked(messengerApi.sendMessage).mock.calls[0]![1];
        expect(wire.startsWith("e2enote1:")).toBe(true);
        expect(wire.includes("__SHARE__")).toBe(false);
        // Meta is written to the created note, also encrypted.
        const meta = vi.mocked(messengerApi.updateNotesMeta).mock.calls[0]![2];
        expect(meta.startsWith("e2enote1:")).toBe(true);
      });

      it("does not leak the note into a different open conversation", async () => {
        useMessengerStore.setState({
          selectedConversationId: "conv-other",
          conversations: [mockConv({ id: "conv-other" })],
          messages: [mockMsg({ id: "other-1", conversation_id: "conv-other" })],
        });
        vi.mocked(messengerApi.getOrCreateNotes).mockResolvedValue({ conversation_id: "notes-1" });
        vi.mocked(messengerApi.listConversations).mockResolvedValue([mockConv({ id: "conv-other" }), notesConv()]);
        vi.mocked(messengerApi.sendMessage).mockImplementation(
          async (_convId, content) => mockMsg({ id: "fav-1", client_id: "fav", content }),
        );
        vi.mocked(messengerApi.updateNotesMeta).mockResolvedValue({ updated: true });

        await useMessengerStore.getState().createFavoriteNote(CONTENT, { reactions: ["🔖"] });

        // The open (non-notes) chat is untouched.
        const messages = useMessengerStore.getState().messages;
        expect(messages).toHaveLength(1);
        expect(messages[0].id).toBe("other-1");
      });

      it("inserts the note into the open notes chat and skips a duplicate", async () => {
        useMessengerStore.setState({
          selectedConversationId: "notes-1",
          conversations: [notesConv()],
          messages: [],
        });
        vi.mocked(messengerApi.getOrCreateNotes).mockResolvedValue({ conversation_id: "notes-1" });
        vi.mocked(messengerApi.listConversations).mockResolvedValue([notesConv()]);
        vi.mocked(messengerApi.sendMessage).mockImplementation(
          async (_convId, content) => mockMsg({ id: "fav-1", client_id: "fav", content }),
        );
        vi.mocked(messengerApi.updateNotesMeta).mockResolvedValue({ updated: true });

        await useMessengerStore.getState().createFavoriteNote(CONTENT, { reactions: ["🔖"] });

        const msg = useMessengerStore.getState().messages[0];
        expect(msg.id).toBe("fav-1");
        expect(msg.content).toBe(CONTENT);
        expect(msg.notesReactions).toEqual(["🔖"]);

        // Second call for the same item must not create another note.
        await useMessengerStore.getState().createFavoriteNote(CONTENT, { reactions: ["🔖"] });
        expect(useMessengerStore.getState().messages).toHaveLength(1);
        expect(messengerApi.sendMessage).toHaveBeenCalledTimes(1);
      });

      it("deletes a favorite note via the device index without scanning history", async () => {
        useMessengerStore.setState({
          me: { id: "u1", username: "test" },
          selectedConversationId: null,
          conversations: [notesConv()],
          messages: [],
        });
        vi.mocked(messengerApi.sendMessage).mockImplementation(
          async (_convId, content) => mockMsg({ id: "m-fav", client_id: "c-fav", content }),
        );
        vi.mocked(messengerApi.deleteMessage).mockResolvedValue({ deleted: true });

        await useMessengerStore.getState().createFavoriteNote(CONTENT, { reactions: ["🔖"] });
        // The user closed the chat: no messages are loaded anywhere.
        useMessengerStore.setState({ selectedConversationId: null, messages: [] });

        await useMessengerStore.getState().deleteFavoriteNote(CONTENT);

        expect(messengerApi.deleteMessage).toHaveBeenCalledWith("notes-1", "m-fav");
        // The old implementation paged through the whole history, decrypting
        // every note; the index makes it a single delete.
        expect(messengerApi.getMessages).not.toHaveBeenCalled();
      });

      it("does not create a notes chat when deleting and none exists", async () => {
        useMessengerStore.setState({ conversations: [mockConv({ id: "conv-other" })], messages: [] });
        vi.mocked(messengerApi.listConversations).mockResolvedValue([mockConv({ id: "conv-other" })]);

        await useMessengerStore.getState().deleteFavoriteNote(CONTENT);

        expect(messengerApi.getOrCreateNotes).not.toHaveBeenCalled();
        expect(messengerApi.deleteMessage).not.toHaveBeenCalled();
      });

      it("no-ops delete when no note matches and never scans history", async () => {
        useMessengerStore.setState({ conversations: [notesConv()], messages: [] });

        await useMessengerStore.getState().deleteFavoriteNote("нет такой заметки");

        expect(messengerApi.deleteMessage).not.toHaveBeenCalled();
        expect(messengerApi.getMessages).not.toHaveBeenCalled();
      });

      it("removes an unfavorited note from the open chat instead of leaving a tombstone", async () => {
        useMessengerStore.setState({
          me: { id: "u1", username: "test" },
          selectedConversationId: "notes-1",
          conversations: [notesConv()],
          messages: [mockMsg({ id: "m-fav-open", conversation_id: "notes-1", content: CONTENT })],
        });
        vi.mocked(messengerApi.deleteMessage).mockResolvedValue({ deleted: true });

        await useMessengerStore.getState().deleteFavoriteNote(CONTENT);

        const messages = useMessengerStore.getState().messages;
        expect(messages.some((m) => m.id === "m-fav-open" || m.is_deleted)).toBe(false);
      });
    });
  });

  describe("notes pagination and the pinned strip", () => {
    function notesConversation(): ConversationView {
      return mockConv({
        id: "notes-1",
        is_notes: true,
        other_user_id: null,
        other_username: "",
        member_count: 1,
        last_message_preview: null,
      });
    }

    function signedIntoNotes() {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "notes-1",
        conversations: [notesConversation()],
        messages: [],
      });
    }

    it("opens notes with a single page, not the whole history", async () => {
      signedIntoNotes();
      vi.mocked(messengerApi.getMessages).mockResolvedValue([]);

      await useMessengerStore.getState().loadMessages("notes-1");

      // One ordinary page: no `before` cursor loop, no explicit 100-page size.
      expect(messengerApi.getMessages).toHaveBeenCalledTimes(1);
      expect(messengerApi.getMessages).toHaveBeenCalledWith("notes-1");
    });

    it("records pins from a loaded page in the device index", async () => {
      signedIntoNotes();
      const wireMeta = await encryptNotesMeta({ pinned: true, reactions: [] }, "notes-1");
      vi.mocked(messengerApi.getMessages).mockResolvedValue([
        mockMsg({ id: "m-pinned", content: await encryptNote("важное", "notes-1"), notes_meta: wireMeta }),
      ]);

      await useMessengerStore.getState().loadMessages("notes-1");

      const stored = JSON.parse(localStorage.getItem("gomo6:notes-pins:v1") ?? "{}");
      expect(stored["notes-1"]).toContain("m-pinned");
    });

    it("hydrates a pinned note that is beyond the loaded page by id", async () => {
      signedIntoNotes();
      localStorage.setItem("gomo6:notes-pins:v1", JSON.stringify({ "notes-1": ["m-old"] }));
      const wireMeta = await encryptNotesMeta({ pinned: true, reactions: ["🔥"] }, "notes-1");
      const wireContent = await encryptNote("старая заметка", "notes-1");
      vi.mocked(messengerApi.getMessagesByIds).mockResolvedValue([
        mockMsg({ id: "m-old", content: wireContent, notes_meta: wireMeta }),
      ]);

      await useMessengerStore.getState().loadPinnedNotes("notes-1");

      const pinned = useMessengerStore.getState().pinnedNotes;
      expect(pinned).toHaveLength(1);
      expect(pinned[0].id).toBe("m-old");
      expect(pinned[0].content).toBe("старая заметка");
      expect(pinned[0].notesPinned).toBe(true);
      // A single bounded request, and only for the missing id.
      expect(messengerApi.getMessagesByIds).toHaveBeenCalledWith("notes-1", ["m-old"]);
    });

    it("does not fetch pins that the loaded page already shows", async () => {
      signedIntoNotes();
      useMessengerStore.setState({
        messages: [mockMsg({ id: "m-pinned", notesPinned: true })],
      });
      localStorage.setItem("gomo6:notes-pins:v1", JSON.stringify({ "notes-1": ["m-pinned"] }));

      await useMessengerStore.getState().loadPinnedNotes("notes-1");

      expect(messengerApi.getMessagesByIds).not.toHaveBeenCalled();
      expect(useMessengerStore.getState().pinnedNotes).toEqual([]);
    });

    it("prunes ids the server no longer reports as pinned", async () => {
      signedIntoNotes();
      localStorage.setItem("gomo6:notes-pins:v1", JSON.stringify({ "notes-1": ["m-gone", "m-live"] }));
      const wireMeta = await encryptNotesMeta({ pinned: true, reactions: [] }, "notes-1");
      // Only one of the two ids comes back — the other was deleted.
      vi.mocked(messengerApi.getMessagesByIds).mockResolvedValue([
        mockMsg({ id: "m-live", content: await encryptNote("живая", "notes-1"), notes_meta: wireMeta }),
      ]);

      await useMessengerStore.getState().loadPinnedNotes("notes-1");

      const stored = JSON.parse(localStorage.getItem("gomo6:notes-pins:v1") ?? "{}");
      expect(stored["notes-1"]).toEqual(["m-live"]);
      expect(useMessengerStore.getState().pinnedNotes.map((m) => m.id)).toEqual(["m-live"]);
    });

    it("unpinning removes the note from the device index", async () => {
      expect(await importNotesKey("33".repeat(32))).toBe(true);
      signedIntoNotes();
      localStorage.setItem("gomo6:notes-pins:v1", JSON.stringify({ "notes-1": ["m-pinned"] }));
      useMessengerStore.setState({ messages: [mockMsg({ id: "m-pinned", notesPinned: true })] });
      vi.mocked(messengerApi.updateNotesMeta).mockResolvedValue({ updated: true });

      await useMessengerStore.getState().toggleNotesPin("m-pinned");

      const stored = JSON.parse(localStorage.getItem("gomo6:notes-pins:v1") ?? "{}");
      expect(stored["notes-1"]).toBeUndefined();
    });
  });

  describe("local actions", () => {
    it("addMessage inserts and deduplicates", () => {
      useMessengerStore.setState({ selectedConversationId: "conv-1" });
      const msg = mockMsg({ id: "msg-1" });
      useMessengerStore.getState().addMessage(msg);
      useMessengerStore.getState().addMessage(msg); // should be deduplicated

      expect(useMessengerStore.getState().messages).toHaveLength(1);
    });

    it("addMessage sorts by sent_at", () => {
      useMessengerStore.setState({ selectedConversationId: "conv-1" });
      const older = mockMsg({ id: "older", sent_at: "2025-01-01T00:00:00Z", client_id: "cold" });
      const newer = mockMsg({ id: "newer", sent_at: "2025-06-01T00:00:00Z", client_id: "cnew" });

      useMessengerStore.getState().addMessage(newer);
      useMessengerStore.getState().addMessage(older);

      const ids = useMessengerStore.getState().messages.map((m) => m.id);
      expect(ids).toEqual(["older", "newer"]);
    });

    it("ignores an arrival for a chat that is not on screen", () => {
      // The reader sits on the list (or in another chat) when the message lands:
      // the open list must not take the row, and — the bug this guards — the
      // arrival must not be cached as that chat's history. A one-message cache
      // made the chat open with only that message mounted.
      useMessengerStore.setState({ selectedConversationId: "conv-1", messages: [mockMsg({ id: "open-1" })] });

      useMessengerStore.getState().addMessage(mockMsg({ id: "bg-1", conversation_id: "conv-2" }));

      expect(useMessengerStore.getState().messages.map((m) => m.id)).toEqual(["open-1"]);

      useMessengerStore.setState({ selectedConversationId: null, messages: [] });
      useMessengerStore.getState().addMessage(mockMsg({ id: "bg-2", conversation_id: "conv-2" }));

      expect(useMessengerStore.getState().messages).toHaveLength(0);
    });

    it("updateMessage modifies a message in place", () => {
      useMessengerStore.setState({ messages: [mockMsg({ id: "msg-1", content: "old" })] });

      useMessengerStore.getState().updateMessage("msg-1", { content: "new", is_edited: true });

      const msg = useMessengerStore.getState().messages[0];
      expect(msg.content).toBe("new");
      expect(msg.is_edited).toBe(true);
    });

    it("removeMessage drops the message for good (no tombstone)", async () => {
      useMessengerStore.setState({ selectedConversationId: "conv-1", messages: [mockMsg({ id: "msg-1" })] });

      useMessengerStore.getState().removeMessage("msg-1");

      // The id is journaled immediately, so no cache read can bring the bubble
      // back; the row itself leaves when its exit ends.
      expect(isMessageDeleted("msg-1")).toBe(true);
      await vi.waitFor(() => expect(useMessengerStore.getState().messages).toHaveLength(0));
    });

    it("setTyping adds and removes typing users", () => {
      useMessengerStore.getState().setTyping("u2", "alice", true);
      expect(useMessengerStore.getState().typingUsers["u2"]).toBeDefined();
      expect(useMessengerStore.getState().typingUsers["u2"].is_typing).toBe(true);

      useMessengerStore.getState().setTyping("u2", "alice", false);
      expect(useMessengerStore.getState().typingUsers["u2"]).toBeUndefined();
    });

    it("setUserPresence patches the matching 1:1 conversation and onlineUsers", () => {
      useMessengerStore.setState({
        conversations: [
          mockConv({ id: "conv-1", other_user_id: "u2", other_is_online: null, other_last_seen_at: null }),
          mockConv({ id: "conv-group", is_group: true, other_user_id: null }),
          mockConv({ id: "notes", is_notes: true, other_user_id: null }),
        ],
      });

      useMessengerStore.getState().setUserPresence("u2", true, "2025-06-01T12:00:00Z");

      expect(useMessengerStore.getState().onlineUsers.has("u2")).toBe(true);
      const conv = useMessengerStore.getState().conversations.find((c) => c.id === "conv-1")!;
      expect(conv.other_is_online).toBe(true);
      expect(conv.other_last_seen_at).toBe("2025-06-01T12:00:00Z");
      // Groups and notes conversations are never touched.
      expect(useMessengerStore.getState().conversations.find((c) => c.id === "conv-group")!.other_is_online).toBeNull();
      expect(useMessengerStore.getState().conversations.find((c) => c.id === "notes")!.other_is_online).toBeNull();
    });

    it("setUserPresence offline keeps the last known last_seen when the delta has none", () => {
      useMessengerStore.setState({
        conversations: [
          mockConv({ id: "conv-1", other_user_id: "u2", other_is_online: true, other_last_seen_at: "2025-06-01T12:00:00Z" }),
        ],
      });

      useMessengerStore.getState().setUserPresence("u2", false);

      const conv = useMessengerStore.getState().conversations.find((c) => c.id === "conv-1")!;
      expect(conv.other_is_online).toBe(false);
      expect(conv.other_last_seen_at).toBe("2025-06-01T12:00:00Z");
      expect(useMessengerStore.getState().onlineUsers.has("u2")).toBe(false);
    });

    it("ignores a live online delta for a blocked pair (presence hidden)", () => {
      useMessengerStore.setState({
        conversations: [
          mockConv({ id: "conv-1", other_user_id: "u2", other_is_online: false, presence_hidden: true }),
        ],
      });

      useMessengerStore.getState().setUserPresence("u2", true, "2026-01-01T00:00:00Z");

      const conv = useMessengerStore.getState().conversations.find((c) => c.id === "conv-1")!;
      // The peer must keep looking offline: the server hid the presence, and a
      // stray WS delta cannot undock it.
      expect(conv.other_is_online).toBe(false);
      expect(useMessengerStore.getState().onlineUsers.has("u2")).toBe(false);
    });

    it("blocking only flips the composer flag — the peer stays exactly as before", () => {
      useMessengerStore.setState({
        conversations: [
          mockConv({
            id: "conv-1",
            other_user_id: "u2",
            other_is_online: true,
            other_last_seen_at: "2026-01-01T00:00:00Z",
            presence_hidden: false,
            blocked_by_me: false,
          }),
        ],
      });

      useMessengerStore.getState().setConversationBlockedByMe("conv-1", true);

      const conv = useMessengerStore.getState().conversations.find((c) => c.id === "conv-1")!;
      expect(conv.blocked_by_me).toBe(true);
      // As in Telegram: the blocked user keeps their avatar, history and real
      // presence for the blocker. Only the composer turns into the panel.
      expect(conv.presence_hidden).toBe(false);
      expect(conv.other_is_online).toBe(true);
      expect(conv.other_last_seen_at).toBe("2026-01-01T00:00:00Z");
    });

    it("applyPeerBlocked empties the open chat", () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "me" } as never,
        conversations: [mockConv({ id: "conv-1", other_user_id: "u2", presence_hidden: true })],
        selectedConversationId: "conv-1",
        messages: [{ id: "m1", conversation_id: "conv-1", content: "secret" } as never],
        hasMoreMessages: true,
      });

      useMessengerStore.getState().applyPeerBlocked("conv-1");

      const state = useMessengerStore.getState();
      expect(state.messages).toHaveLength(0);
      expect(state.hasMoreMessages).toBe(false);
    });

    it("updateConversationFromWs updates conversation fields", () => {
      useMessengerStore.setState({ conversations: [mockConv({ id: "conv-1", unread_count: 0 })] });

      useMessengerStore.getState().updateConversationFromWs("conv-1", {
        last_message_preview: "New message",
        unread_count: 1,
      });

      const c = useMessengerStore.getState().conversations[0];
      expect(c.last_message_preview).toBe("New message");
      expect(c.unread_count).toBe(1);
    });

    it("updateConversationFromWs strips BBCode from the preview", () => {
      useMessengerStore.setState({ conversations: [mockConv({ id: "conv-1", unread_count: 0 })] });

      // The server truncates the raw wire text to 80 chars — tags and even
      // mid-tag cuts must never leak into the conversation list.
      useMessengerStore.getState().updateConversationFromWs("conv-1", {
        last_message_preview: "[b]Привет[/b] [e:abc123] как дела [col=#ff00",
      });

      const c = useMessengerStore.getState().conversations[0];
      expect(c.last_message_preview).toBe("Привет как дела");
    });

    it("applyReadReceiptEvent updates other_last_read_at and open chat receipts in O(1) without network fetch", () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "conv-1",
        conversations: [mockConv({ id: "conv-1", other_user_id: "u2", other_last_read_at: null })],
        messages: [
          mockMsg({ id: "m1", sender_user_id: "u1", sent_at: "2025-06-01T12:00:00Z" }),
          mockMsg({ id: "m2", sender_user_id: "u1", sent_at: "2025-06-01T12:01:00Z" }),
          mockMsg({ id: "m3", sender_user_id: "u1", sent_at: "2025-06-01T12:02:00Z" }),
        ],
      });

      useMessengerStore.getState().applyReadReceiptEvent({
        conversation_id: "conv-1",
        user_id: "u2",
        message_id: "m2",
        read_at: "2025-06-01T12:01:30Z",
      });

      const conv = useMessengerStore.getState().conversations[0];
      expect(conv.other_last_read_at).toBe("2025-06-01T12:01:30Z");

      const receipts = useMessengerStore.getState().receipts.get("conv-1") ?? [];
      const readMsgIds = receipts.filter((r) => r.read_at != null).map((r) => r.message_id);
      expect(readMsgIds).toContain("m1");
      expect(readMsgIds).toContain("m2");
      expect(readMsgIds).not.toContain("m3");
      expect(messengerApi.getReceipts).not.toHaveBeenCalled();
    });

    it("does not mark loaded messages read when the read-line target is outside the window", () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "conv-1",
        conversations: [mockConv({ id: "conv-1", other_user_id: "u2", other_last_read_at: null })],
        messages: [
          mockMsg({ id: "m1", sender_user_id: "u1", sent_at: "2025-06-01T12:00:00Z" }),
          mockMsg({ id: "m2", sender_user_id: "u1", sent_at: "2025-06-01T12:01:00Z" }),
        ],
      });

      useMessengerStore.getState().applyReadReceiptEvent({
        conversation_id: "conv-1",
        user_id: "u2",
        message_id: "older-not-loaded",
        read_at: "2025-06-01T12:05:00Z",
      });

      const receipts = useMessengerStore.getState().receipts.get("conv-1") ?? [];
      expect(receipts.filter((r) => r.message_id !== "older-not-loaded" && r.read_at != null)).toHaveLength(0);
    });

    it("applyDeliveryReceiptEvent updates other_last_delivered_at in O(1) without network fetch", () => {
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "conv-1",
        conversations: [mockConv({ id: "conv-1", other_user_id: "u2", other_last_delivered_at: null })],
        messages: [
          mockMsg({ id: "m1", sender_user_id: "u1", sent_at: "2025-06-01T12:00:00Z" }),
          mockMsg({ id: "m2", sender_user_id: "u1", sent_at: "2025-06-01T12:01:00Z" }),
        ],
      });

      useMessengerStore.getState().applyDeliveryReceiptEvent({
        conversation_id: "conv-1",
        user_id: "u2",
        message_id: "m1",
        delivered_at: "2025-06-01T12:00:30Z",
      });

      const conv = useMessengerStore.getState().conversations[0];
      expect(conv.other_last_delivered_at).toBe("2025-06-01T12:00:30Z");
      const receipts = useMessengerStore.getState().receipts.get("conv-1") ?? [];
      expect(receipts.find((r) => r.message_id === "m1")?.delivered_at).toBe("2025-06-01T12:00:30Z");
      expect(receipts.find((r) => r.message_id === "m2")?.delivered_at ?? null).toBeNull();
      expect(messengerApi.getReceipts).not.toHaveBeenCalled();
    });

    it("applyConversationUpdatedEvent refetches when the preview changed (deleted last message)", async () => {
      vi.mocked(messengerApi.listConversations).mockResolvedValue([
        mockConv({ id: "conv-1", last_message_preview: "предыдущее" }),
      ]);
      useMessengerStore.setState({
        conversations: [mockConv({ id: "conv-1", last_message_preview: "удалённое" })],
      });

      useMessengerStore.getState().applyConversationUpdatedEvent({
        conversation_id: "conv-1",
        preview_changed: true,
      });
      await vi.waitFor(() =>
        expect(useMessengerStore.getState().conversations[0].last_message_preview).toBe("предыдущее"),
      );
    });

    it("applyConversationUpdatedEvent ignores an event with nothing actionable", () => {
      vi.mocked(messengerApi.listConversations).mockClear();
      useMessengerStore.setState({ conversations: [mockConv({ id: "conv-1" })] });

      useMessengerStore.getState().applyConversationUpdatedEvent({ conversation_id: "conv-1" });

      expect(messengerApi.listConversations).not.toHaveBeenCalled();
    });

    it("applyConversationUpdatedEvent reloads pins when pins_changed arrives for the open chat", async () => {
      vi.mocked(messengerApi.getPinnedMessages).mockResolvedValueOnce([
        mockMsg({ id: "pinned-1" }),
      ]);
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "conv-1",
        conversations: [mockConv({ id: "conv-1" })],
      });

      useMessengerStore.getState().applyConversationUpdatedEvent({
        conversation_id: "conv-1",
        pins_changed: true,
      });

      await vi.waitFor(() =>
        expect(useMessengerStore.getState().pinnedMessages.map((m) => m.id)).toEqual(["pinned-1"]),
      );
    });

    it("applyConversationUpdatedEvent refetches the list on an encryption mode switch", async () => {
      vi.mocked(messengerApi.listConversations).mockResolvedValue([mockConv({ id: "conv-1", encryption_mode: "e2e" })]);
      useMessengerStore.setState({ conversations: [mockConv({ id: "conv-1", encryption_mode: "server" })] });

      useMessengerStore.getState().applyConversationUpdatedEvent({ conversation_id: "conv-1", encryption_mode: "e2e" });
      await vi.waitFor(() => expect(useMessengerStore.getState().conversations[0].encryption_mode).toBe("e2e"));

      expect(messengerApi.listConversations).toHaveBeenCalled();
    });
  });

  describe("e2e 1:1 conversations", () => {
    function e2eConv(): ConversationView {
      return mockConv({ id: "e2e-1", other_user_id: "u2", other_username: "alice", encryption_mode: "e2e" });
    }

    async function mintPeerKey(): Promise<{ mine: JsonWebKey; peer: JsonWebKey }> {
      const { ensureE2EDevice, getE2EDevicePublicJwk } = await import("@/utils/messengerCrypto");
      const mine = (await ensureE2EDevice())!.publicJwk;
      const storedMine = localStorage.getItem("gomo6:e2e:device:v1");
      localStorage.clear();
      const peer = (await ensureE2EDevice())!.publicJwk;
      localStorage.setItem("gomo6:e2e:device:v1", storedMine!);
      void getE2EDevicePublicJwk;
      return { mine, peer };
    }

    it("decrypts e2e messages on load via the key directory", async () => {
      const { encryptE2EMessage } = await import("@/utils/messengerCrypto");
      const { peer } = await mintPeerKey();
      vi.mocked(messengerApi.getUserKeys).mockResolvedValue([
        { user_id: "u2", device_id: "d", public_key: JSON.stringify(peer), alg: "p256-aesgcm", updated_at: "2025-01-01T00:00:00Z" },
      ]);
      const wire = await encryptE2EMessage("секрет e2e", peer, "e2e-1", "u2");

      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "e2e-1",
        conversations: [e2eConv()],
      });
      vi.mocked(messengerApi.getMessages).mockResolvedValue([mockMsg({ id: "e1", conversation_id: "e2e-1", sender_user_id: "u2", content: wire })]);

      await useMessengerStore.getState().loadMessages("e2e-1");

      expect(useMessengerStore.getState().messages[0].content).toBe("секрет e2e");
      expect(messengerApi.getUserKeys).toHaveBeenCalledWith("u2");
    });

    it("shows the locked placeholder when the peer key is unknown", async () => {
      vi.mocked(messengerApi.getUserKeys).mockResolvedValue([]);
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "e2e-1",
        conversations: [e2eConv()],
      });
      vi.mocked(messengerApi.getMessages).mockResolvedValue([
        mockMsg({ id: "e1", conversation_id: "e2e-1", sender_user_id: "u2", content: "e2e1:p256-aesgcm:QUJD" }),
      ]);

      await useMessengerStore.getState().loadMessages("e2e-1");

      expect(useMessengerStore.getState().messages[0].content).toContain("🔒");
    });

    it("never persists decrypted e2e content to the IndexedDB cache", async () => {
      const { encryptE2EMessage } = await import("@/utils/messengerCrypto");
      const { peer } = await mintPeerKey();
      vi.mocked(messengerApi.getUserKeys).mockResolvedValue([
        { user_id: "u2", device_id: "d", public_key: JSON.stringify(peer), alg: "p256-aesgcm", updated_at: "2025-01-01T00:00:00Z" },
      ]);
      const wire = await encryptE2EMessage("очень секретно", peer, "e2e-1", "u2");
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "e2e-1",
        conversations: [e2eConv()],
      });
      vi.mocked(messengerApi.getMessages).mockResolvedValue([
        mockMsg({ id: "e1", conversation_id: "e2e-1", sender_user_id: "u2", content: wire }),
      ]);

      await useMessengerStore.getState().loadMessages("e2e-1");

      expect(useMessengerStore.getState().messages[0].content).toBe("очень секретно");
      expect(saveCachedMessages).not.toHaveBeenCalled();
    });

    it("decrypts an e2e list preview written by either party", async () => {
      const { encryptE2EMessage } = await import("@/utils/messengerCrypto");
      const { peer } = await mintPeerKey();
      vi.mocked(messengerApi.getUserKeys).mockResolvedValue([
        { user_id: "u2", device_id: "d", public_key: JSON.stringify(peer), alg: "p256-aesgcm", updated_at: "2025-01-01T00:00:00Z" },
      ]);

      // Preview written by ME (sender id = u1).
      const mine = await encryptE2EMessage("последнее слово", peer, "e2e-1", "u1");
      vi.mocked(messengerApi.listConversations).mockResolvedValue([
        mockConv({
          id: "e2e-1",
          other_user_id: "u2",
          encryption_mode: "e2e",
          last_message_preview: mine,
          last_message_sender_id: "u1",
        }),
      ]);
      useMessengerStore.setState({ me: { id: "u1", username: "test" } });

      await useMessengerStore.getState().loadConversations({ force: true });

      expect(useMessengerStore.getState().conversations[0].last_message_preview).toBe("последнее слово");
    });

    it("encrypts outgoing messages with the shared ECDH key, never sending plaintext", async () => {
      const { peer } = await mintPeerKey();
      vi.mocked(messengerApi.getUserKeys).mockResolvedValue([
        { user_id: "u2", device_id: "d", public_key: JSON.stringify(peer), alg: "p256-aesgcm", updated_at: "2025-01-01T00:00:00Z" },
      ]);
      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "e2e-1",
        conversations: [e2eConv()],
      });
      vi.mocked(messengerApi.sendMessage).mockImplementation(
        async (_convId, content, clientId) => mockMsg({ id: "srv-1", conversation_id: "e2e-1", sender_user_id: "u1", client_id: clientId, content }),
      );

      const msgId = await useMessengerStore.getState().sendMessage("тайна", "client-e2e-1");

      expect(msgId).toBe("srv-1");
      const wire = vi.mocked(messengerApi.sendMessage).mock.calls[0]![1];
      expect(wire.startsWith("e2e1:")).toBe(true);
      expect(wire.includes("тайна")).toBe(false);
      expect(useMessengerStore.getState().messages[0].content).toBe("тайна");
    });
  });

  describe("syncMessages", () => {
    it("drains every delta page after a reconnect instead of stopping at 50", async () => {
      const base = mockMsg({ id: "base", event_id: "100" });
      const page1 = Array.from({ length: 50 }, (_, index) =>
        mockMsg({ id: `d1-${index}`, client_id: `d1-${index}`, event_id: String(101 + index), sent_at: "2025-06-01T12:02:00Z" }),
      );
      const page2 = [
        mockMsg({ id: "d2-0", client_id: "d2-0", event_id: "151", sent_at: "2025-06-01T12:03:00Z" }),
        mockMsg({ id: "d2-1", client_id: "d2-1", event_id: "152", sent_at: "2025-06-01T12:03:01Z" }),
      ];
      vi.mocked(messengerApi.getMessages)
        .mockResolvedValueOnce([base])
        .mockResolvedValueOnce(page1)
        .mockResolvedValueOnce(page2);

      useMessengerStore.setState({
        me: { id: "u1", username: "test" },
        selectedConversationId: "conv-1",
        conversations: [mockConv({ id: "conv-1" })],
      });
      await useMessengerStore.getState().loadMessages("conv-1");
      await useMessengerStore.getState().syncMessages("conv-1");

      expect(messengerApi.getMessages).toHaveBeenCalledTimes(3);
      expect(messengerApi.getMessages).toHaveBeenNthCalledWith(2, "conv-1", undefined, "100");
      expect(messengerApi.getMessages).toHaveBeenNthCalledWith(3, "conv-1", undefined, "150");
      expect(useMessengerStore.getState().messages).toHaveLength(53);
    });
  });

  describe("computed", () => {
    it("selectedConversation returns the active conversation", () => {
      useMessengerStore.setState({
        conversations: [mockConv({ id: "conv-1" }), mockConv({ id: "conv-2" })],
        selectedConversationId: "conv-2",
      });

      const selected = useMessengerStore.getState().selectedConversation();
      expect(selected?.id).toBe("conv-2");
    });

    it("selectedConversation returns null when none selected", () => {
      useMessengerStore.setState({
        conversations: [mockConv()],
        selectedConversationId: null,
      });

      expect(useMessengerStore.getState().selectedConversation()).toBeNull();
    });

    it("totalUnread sums all unread counts", () => {
      useMessengerStore.setState({
        conversations: [
          mockConv({ id: "a", unread_count: 3 }),
          mockConv({ id: "b", unread_count: 0 }),
          mockConv({ id: "c", unread_count: 7 }),
        ],
      });

      expect(useMessengerStore.getState().totalUnread()).toBe(10);
    });

    it("totalUnread returns 0 with no conversations", () => {
      useMessengerStore.setState({ conversations: [] });
      expect(useMessengerStore.getState().totalUnread()).toBe(0);
    });
  });
});
