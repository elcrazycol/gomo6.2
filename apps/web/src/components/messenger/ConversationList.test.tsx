import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ConversationList } from "./ConversationList";

// ─── Mock dependencies ────────────────────────────────────────────────────────

const mockConnection = { status: "connected" as "connected" | "connecting" | "offline" };

vi.mock("@/hooks/useMessengerConnection", () => ({
  useMessengerConnection: () => mockConnection.status,
}));

vi.mock("@/components/PentagramLoader", () => ({
  PentagramLoader: ({ size }: { size: string }) => <span data-testid={`loader-${size}`}>Loading...</span>,
}));

vi.mock("@/components/UserBadge", () => ({
  UserBadge: ({ username }: { username: string }) => <span data-testid="user-badge">{username}</span>,
}));

vi.mock("@/utils/storage", () => ({
  storageUrl: (_bucket: string, key?: string | null) => key || null,
}));

// ─── Mock zustand store ──────────────────────────────────────────────────────

const mockSelectConversation = vi.fn();
const mockPrefetchConversation = vi.fn().mockResolvedValue(undefined);
const mockDeleteConversation = vi.fn().mockResolvedValue(true);
const mockClearConversationHistory = vi.fn().mockResolvedValue(true);
const mockSetConversationPinned = vi.fn().mockResolvedValue(true);
const mockSetError = vi.fn();
const mockStore = {
  conversations: [] as any[],
  selectedConversationId: null as string | null,
  selectConversation: mockSelectConversation,
  prefetchConversation: mockPrefetchConversation,
  deleteConversation: mockDeleteConversation,
  clearConversationHistory: mockClearConversationHistory,
  setConversationPinned: mockSetConversationPinned,
  error: null as string | null,
  setError: mockSetError,
  isInitialLoading: false,
  me: null as { id: string } | null,
};

vi.mock("@/stores/messengerStore", () => ({
    getConversationReadThrough: () => null,
  useMessengerStore: vi.fn((selector: (s: typeof mockStore) => unknown) => {
    return selector(mockStore);
  }),
  selectSelectedConversation: (s: typeof mockStore) => s.conversations.find((c: { id: string }) => c.id === s.selectedConversationId) ?? null,
}));

// ─── Helpers ─────────────────────────────────────────────────────────────────

function mockConversation(overrides: Record<string, unknown> = {}) {
  return {
    id: "conv-1",
    last_message_at: "2025-06-01T12:00:00Z",
    last_message_preview: "Hello!",
    last_message_sender_id: "u2",
    pinned_message_id: null,
    updated_at: "2025-06-01T12:00:00Z",
    unread_count: 0,
    other_user_id: "other-1",
    other_username: "alice",
    other_avatar_url: null,
    other_account_number: 1001,
    other_is_online: null,
    other_last_seen_at: null,
    ...overrides,
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("ConversationList", () => {
  it("warms a chat on hover so opening it needs no skeleton frame", () => {
    mockStore.conversations = [mockConversation({ id: "conv-7" })];
    render(<ConversationList />);

    const row = screen.getByRole("button", { name: /alice/i });
    fireEvent.pointerEnter(row);

    expect(mockPrefetchConversation).toHaveBeenCalledWith("conv-7");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockConnection.status = "connected";
    mockStore.conversations = [];
    mockStore.selectedConversationId = null;
    mockStore.error = null;
    mockStore.isInitialLoading = false;
  });

  describe("header", () => {
    it("does not render the old sidebar search/new-chat row", () => {
      const { container } = render(<ConversationList />);
      expect(container.querySelector(".sidebar-top")).toBeNull();
      expect(screen.queryByRole("searchbox", { name: "Поиск диалогов" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Новый чат" })).not.toBeInTheDocument();
    });

    it("does not render a global unread badge in the header", () => {
      mockStore.conversations = [mockConversation({ id: "conv-1", unread_count: 5 })];
      render(<ConversationList />);
      expect(document.querySelector(".header-unread-badge")).not.toBeInTheDocument();
    });
  });

  describe("entry motion", () => {
    it("renders conversation rows immediately without cascade wrappers or hidden styles", () => {
      mockStore.conversations = [
        mockConversation({ id: "conv-1", other_username: "alice" }),
        mockConversation({ id: "conv-2", other_username: "bob", other_user_id: "other-2" }),
      ];
      const { container } = render(<ConversationList />);
      const rows = container.querySelectorAll(".conversation-native-row");
      expect(rows).toHaveLength(3);
      rows.forEach((row) => {
        expect((row as HTMLElement).style.opacity).toBe("");
        expect((row as HTMLElement).style.transform).toBe("");
      });
    });
  });

  describe("connection state", () => {
    it("shows no banner and no pill while the socket is live", () => {
      mockConnection.status = "connected";
      render(<ConversationList />);
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      expect(document.querySelector(".error-banner")).not.toBeInTheDocument();
    });

    it("shows a quiet connecting pill instead of an error banner", () => {
      mockConnection.status = "connecting";
      render(<ConversationList />);
      expect(screen.getByRole("status")).toHaveTextContent("Соединение…");
      expect(document.querySelector(".error-banner")).not.toBeInTheDocument();
    });

    it("distinguishes a missing network from a reconnecting socket", () => {
      mockConnection.status = "offline";
      render(<ConversationList />);
      expect(screen.getByRole("status")).toHaveTextContent("Нет соединения");
    });
  });

  describe("loading state", () => {
    it("shows skeleton when loading and no conversations", () => {
      mockStore.isInitialLoading = true;
      render(<ConversationList />);
      expect(screen.getByTestId("conversation-list-skeleton")).toBeInTheDocument();
      expect(screen.queryByTestId("conversation-list")).not.toBeInTheDocument();
    });

    it("does not show skeleton when conversations exist", () => {
      mockStore.conversations = [mockConversation()];
      mockStore.isInitialLoading = true;
      render(<ConversationList />);
      expect(screen.queryByTestId("conversation-list-skeleton")).not.toBeInTheDocument();
      expect(screen.getByTestId("conversation-list")).toBeInTheDocument();
    });
  });

  describe("empty state", () => {
    it("shows empty message when no conversations", () => {
      render(<ConversationList />);
      expect(screen.getByText("Диалогов пока нет.")).toBeInTheDocument();
    });

    it("shows 'Открыть диалог' button when targetUserId is set", () => {
      const onStartChat = vi.fn();
      render(<ConversationList onStartChat={onStartChat} targetUserId="other-1" />);
      expect(screen.getByText("Открыть диалог")).toBeInTheDocument();
    });

    it("shows loader on button when startingChat is true", () => {
      render(<ConversationList onStartChat={vi.fn()} targetUserId="other-1" startingChat={true} />);
      expect(screen.getByTestId("loader-sm")).toBeInTheDocument();
      expect(screen.queryByText("Открыть диалог")).not.toBeInTheDocument();
    });

    it("calls onStartChat on button click", async () => {
      const onStartChat = vi.fn();
      render(<ConversationList onStartChat={onStartChat} targetUserId="other-1" />);
      await userEvent.click(screen.getByText("Открыть диалог"));
      expect(onStartChat).toHaveBeenCalledWith("other-1");
    });
  });

  describe("conversation cards", () => {
    const conversations = [
      mockConversation({
        id: "conv-1",
        other_username: "alice",
        other_user_id: "other-1",
      }),
      mockConversation({
        id: "conv-2",
        other_username: "bob",
        other_user_id: "other-2",
        other_avatar_url: "avatar.jpg",
        other_is_online: true,
      }),
    ];

    it("renders conversation cards", () => {
      mockStore.conversations = conversations;
      render(<ConversationList />);
      expect(screen.getByText("alice")).toBeInTheDocument();
      expect(screen.getByText("bob")).toBeInTheDocument();
    });

    it("highlights selected conversation", () => {
      mockStore.conversations = conversations;
      mockStore.selectedConversationId = "conv-1";
      const { container } = render(<ConversationList />);
      const cards = container.querySelectorAll(".conversation-card:not(.notes-card)");
      expect(cards[0]!.className).toContain("is-active");
      expect(cards[1]!.className).not.toContain("is-active");
    });

    it("sorts notes among conversations by last message instead of pinning it on top", () => {
      mockStore.conversations = [
        mockConversation({ id: "notes-1", is_notes: true, last_message_at: "2025-06-02T12:00:00Z" }),
        mockConversation({ id: "conv-new", other_username: "newbie", last_message_at: "2025-06-03T12:00:00Z" }),
        mockConversation({ id: "conv-old", other_username: "oldie", last_message_at: "2025-06-01T12:00:00Z" }),
      ];
      const { container } = render(<ConversationList />);
      const cards = [...container.querySelectorAll(".conversation-card")];
      expect(cards).toHaveLength(3);
      expect(cards[0]!.textContent).toContain("newbie");
      expect(cards[1]!.classList.contains("notes-card")).toBe(true);
      expect(cards[2]!.textContent).toContain("oldie");
    });

    it("shows unread count badge", () => {
      mockStore.conversations = [mockConversation({ id: "conv-1", unread_count: 3 })];
      render(<ConversationList />);
      expect(screen.getByText("3")).toBeInTheDocument();
    });

    it("shows the last message preview under a 1:1 chat", () => {
      mockStore.conversations = [mockConversation({
        id: "conv-1",
        other_username: "alice",
        last_message_preview: "Hello!",
      })];
      render(<ConversationList />);
      expect(screen.getByText("Hello!")).toBeInTheDocument();
      expect(screen.queryByText("@alice")).not.toBeInTheDocument();
    });

    it("shows a friendly fallback when the 1:1 chat has no messages yet", () => {
      mockStore.conversations = [mockConversation({
        id: "conv-1",
        other_username: "alice",
        last_message_preview: null,
        other_is_online: false,
        other_last_seen_at: "2025-06-01T12:00:00Z",
      })];
      render(<ConversationList />);
      expect(screen.queryByText("@alice")).not.toBeInTheDocument();
      expect(screen.getByText(/был\(а\)/)).toBeInTheDocument();
    });

    it("renders a gift last message prettily (no raw token)", () => {
      mockStore.conversations = [mockConversation({
        id: "conv-1",
        other_username: "alice",
        last_message_preview: "__GIFT__:g-1:Роза:gifts/rose.png",
      })];
      render(<ConversationList />);
      expect(screen.getByText("Подарок · Роза")).toBeInTheDocument();
      expect(screen.queryByText(/__GIFT__/)).not.toBeInTheDocument();
    });

    it("renders the notes card share preview prettily (no raw token)", () => {
      mockStore.conversations = [mockConversation({
        id: "notes-1",
        is_notes: true,
        last_message_preview: "__SHARE__:thread:t-1",
      })];
      render(<ConversationList />);
      expect(screen.getByText("Поделился записью")).toBeInTheDocument();
      expect(screen.queryByText(/__SHARE__/)).not.toBeInTheDocument();
    });

    it("shows a single tick for my message the peer has not read", () => {
      mockStore.me = { id: "u2" };
      mockStore.conversations = [mockConversation({ other_last_read_at: null })];
      const { container } = render(<ConversationList />);
      const tick = container.querySelector(".conversation-status")!;
      expect(tick.className).toContain("status-check");
      expect(tick.className).not.toContain("is-read");
      expect(tick.textContent).toBe("✓");
    });

    it("shows double blue ticks once the peer read my last message", () => {
      mockStore.me = { id: "u2" };
      // other_last_read_at == last_message_at → read through my message.
      mockStore.conversations = [mockConversation({ other_last_read_at: "2025-06-01T12:00:00Z" })];
      const { container } = render(<ConversationList />);
      const tick = container.querySelector(".conversation-status")!;
      expect(tick.className).toContain("status-double-check");
      expect(tick.className).toContain("is-read");
      expect(tick.textContent).toBe("✓✓");
    });

    it("shows a single grey tick while the peer has not read it yet", () => {
      mockStore.me = { id: "u2" };
      mockStore.conversations = [mockConversation({ other_last_read_at: "2025-05-01T12:00:00Z" })];
      const { container } = render(<ConversationList />);
      const tick = container.querySelector(".conversation-status")!;
      // Two states only: unread is one grey tick, read is two in the accent.
      expect(tick.className).toContain("status-check");
      expect(tick.className).not.toContain("status-double-check");
      expect(tick.textContent).toBe("✓");
    });

    it("keeps the last message preview and 'Нет сообщений' for groups", () => {
      mockStore.conversations = [
        mockConversation({ id: "conv-1", last_message_preview: "Hello!", is_group: true, other_last_seen_at: null }),
        mockConversation({ id: "conv-2", last_message_preview: null, is_group: true, other_last_seen_at: null }),
      ];
      render(<ConversationList />);
      expect(screen.getByText("Hello!")).toBeInTheDocument();
      expect(screen.getByText("Нет сообщений")).toBeInTheDocument();
    });

    it("selects conversation on card click", async () => {
      mockStore.conversations = conversations;
      render(<ConversationList />);
      await userEvent.click(screen.getByText("alice"));
      expect(mockSelectConversation).toHaveBeenCalledWith("conv-1");
    });

    it("renders username in UserBadge", () => {
      mockStore.conversations = conversations;
      render(<ConversationList />);
      const badges = screen.getAllByTestId("user-badge");
      expect(badges).toHaveLength(2);
    });

    it("opens the actions menu on long press and clears history", async () => {
      vi.useFakeTimers();
      try {
        mockStore.conversations = conversations;
        const { container } = render(<ConversationList />);
        const card = container.querySelector<HTMLElement>(".conversation-card:not(.notes-card)")!;

        fireEvent.pointerDown(card, { pointerType: "touch", clientX: 10, clientY: 10, button: 0 });
        act(() => { vi.advanceTimersByTime(500); });

        const clearButton = screen.getByRole("menuitem", { name: "Очистить историю" });
        const deleteButton = screen.getByRole("menuitem", { name: "Удалить чат" });
        expect(deleteButton).toBeInTheDocument();

        await act(async () => { fireEvent.click(clearButton); });
        expect(mockClearConversationHistory).toHaveBeenCalledWith("conv-1");
        expect(mockDeleteConversation).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("deletes a chat from the long-press actions menu", async () => {
      vi.useFakeTimers();
      try {
        mockStore.conversations = conversations;
        const { container } = render(<ConversationList />);
        const card = container.querySelector<HTMLElement>(".conversation-card:not(.notes-card)")!;

        fireEvent.pointerDown(card, { pointerType: "touch", clientX: 10, clientY: 10, button: 0 });
        act(() => { vi.advanceTimersByTime(500); });
        await act(async () => {
          fireEvent.click(screen.getByRole("menuitem", { name: "Удалить чат" }));
        });

        expect(mockDeleteConversation).toHaveBeenCalledWith("conv-1");
        expect(mockClearConversationHistory).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not re-open or jump the menu when mobile contextmenu fires after long press", () => {
      vi.useFakeTimers();
      try {
        mockStore.conversations = conversations;
        const { container } = render(<ConversationList />);
        const card = container.querySelector<HTMLElement>(".conversation-card:not(.notes-card)")!;

        fireEvent.pointerDown(card, { pointerType: "touch", clientX: 30, clientY: 40, button: 0 });
        act(() => { vi.advanceTimersByTime(500); });
        const menu = screen.getByRole("menu", { name: "Действия с чатом" });
        expect(menu.style.left).toBe("30px");
        expect(menu.style.top).toBe("40px");

        // The browser's native contextmenu arrives right after our timer.
        fireEvent.contextMenu(card, { clientX: 300, clientY: 500 });
        expect(screen.getByRole("menu", { name: "Действия с чатом" })).toBe(menu);
        expect(menu.style.left).toBe("30px");
        expect(menu.style.top).toBe("40px");
      } finally {
        vi.useRealTimers();
      }
    });

    it("opens an anchored context menu on right-click without a centered dialog", () => {
      mockStore.conversations = conversations;
      render(<ConversationList />);
      const card = document.querySelector<HTMLElement>(".conversation-card:not(.notes-card)")!;

      fireEvent.contextMenu(card, { clientX: 120, clientY: 90 });

      const menu = screen.getByRole("menu", { name: "Действия с чатом" });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Отмена" })).not.toBeInTheDocument();
      expect(menu.style.left).toBe("120px");
      expect(menu.style.top).toBe("90px");
      expect(screen.getAllByRole("menuitem")).toHaveLength(3);
    });

    it("clamps and flips the context menu near the viewport edges", () => {
      mockStore.conversations = conversations;
      render(<ConversationList />);
      const card = document.querySelector<HTMLElement>(".conversation-card:not(.notes-card)")!;

      fireEvent.contextMenu(card, { clientX: 1000, clientY: 760 });

      const menu = screen.getByRole("menu", { name: "Действия с чатом" });
      expect(menu.style.left).toBe("776px");
      expect(menu.style.top).toBe("632px");
      expect(menu.style.transformOrigin).toBe("bottom right");
    });

    it("closes the context menu on outside click or Escape", () => {
      mockStore.conversations = conversations;
      render(<ConversationList />);
      const card = document.querySelector<HTMLElement>(".conversation-card:not(.notes-card)")!;

      fireEvent.contextMenu(card, { clientX: 120, clientY: 90 });
      expect(screen.getByRole("menu")).toBeInTheDocument();
      fireEvent.pointerDown(document.body);
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();

      fireEvent.contextMenu(card, { clientX: 120, clientY: 90 });
      expect(screen.getByRole("menu")).toBeInTheDocument();
      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });

    it("pins a chat from the context menu", async () => {
      mockStore.conversations = conversations;
      render(<ConversationList />);
      const card = document.querySelector<HTMLElement>(".conversation-card:not(.notes-card)")!;

      fireEvent.contextMenu(card, { clientX: 120, clientY: 90 });
      fireEvent.click(screen.getByRole("menuitem", { name: "Закрепить" }));
      await act(async () => {});
      expect(mockSetConversationPinned).toHaveBeenCalledWith("conv-1", true);
    });

    it("unpins a pinned chat from the context menu", async () => {
      mockStore.conversations = [mockConversation({ id: "conv-1", is_pinned: true, pinned_at: "2026-01-01T00:00:00Z" })];
      render(<ConversationList />);
      const pinnedCard = document.querySelector<HTMLElement>(".conversation-card:not(.notes-card)")!;
      fireEvent.contextMenu(pinnedCard, { clientX: 120, clientY: 90 });
      expect(screen.getByRole("menuitem", { name: "Открепить" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("menuitem", { name: "Открепить" }));
      await act(async () => {});
      expect(mockSetConversationPinned).toHaveBeenCalledWith("conv-1", false);
    });

    it("sorts pinned chats above unpinned and shows the pin marker", () => {
      mockStore.conversations = [
        mockConversation({ id: "unpinned", other_username: "zzz", last_message_at: "2026-06-01T12:00:00Z" }),
        mockConversation({ id: "pin-old", other_username: "aaa", is_pinned: true, pinned_at: "2026-01-01T00:00:00Z", last_message_at: "2026-01-01T00:00:00Z" }),
        mockConversation({ id: "pin-new", other_username: "bbb", is_pinned: true, pinned_at: "2026-05-01T00:00:00Z", last_message_at: "2026-02-01T00:00:00Z" }),
      ];
      const { container } = render(<ConversationList />);
      const names = [...container.querySelectorAll(".conversation-card:not(.notes-card) .conversation-name")]
        .map((node) => node.textContent);
      expect(names).toEqual(["bbb", "aaa", "zzz"]);
      expect(screen.getAllByLabelText("Закреплён")).toHaveLength(2);
    });

    it("does not open the menu on a short tap", async () => {
      vi.useFakeTimers();
      try {
        mockStore.conversations = conversations;
        const { container } = render(<ConversationList />);
        const card = container.querySelector<HTMLElement>(".conversation-card:not(.notes-card)")!;

        fireEvent.pointerDown(card, { pointerType: "touch", clientX: 10, clientY: 10, button: 0 });
        act(() => { vi.advanceTimersByTime(200); });
        fireEvent.pointerUp(card, { pointerType: "touch", clientX: 10, clientY: 10, button: 0 });
        act(() => { vi.advanceTimersByTime(400); });

        expect(screen.queryByRole("menuitem", { name: "Удалить чат" })).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
