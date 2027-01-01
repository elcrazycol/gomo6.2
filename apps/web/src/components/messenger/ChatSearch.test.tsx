import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChatTopbar } from "./ChatTopbar";
import { PinnedMessagesBar } from "./PinnedMessagesBar";
import { ChatSearchHeader, ChatSearchResults, useChatSearch } from "./ChatSearch";
import { searchConversationMessages } from "@/services/messengerSearch";
import type { ConversationView, MessageView } from "./types";

vi.mock("@/services/messengerSearch", () => ({
  searchConversationMessages: vi.fn(),
}));
vi.mock("@/components/UserBadge", () => ({
  UserBadge: ({ username, disableHoverCard }: { username: string; disableHoverCard?: boolean }) => (
    <span data-hovercard={disableHoverCard ? "off" : "on"}>{username}</span>
  ),
}));
vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: () => <span data-testid="avatar" />,
}));
vi.mock("./utils", () => ({
  formatPresence: () => "онлайн",
  formatTime: () => "12:00",
  getInitials: (name: string) => name.slice(0, 2),
  getGroupInitials: (name: string | null) => name ?? "GR",
}));

const mockedSearch = vi.mocked(searchConversationMessages);

const conversation = {
  id: "c1",
  other_user_id: "u2",
  other_username: "alice",
  other_display_name: "Alice",
  other_avatar_url: null,
  other_is_online: true,
  other_last_seen_at: null,
  is_group: false,
  is_notes: false,
  member_count: 1,
  encryption_mode: "server",
} as unknown as ConversationView;

function message(id: string, content: string, sender = "u2"): MessageView {
  return {
    id,
    conversation_id: "c1",
    sender_user_id: sender,
    sender_username: sender === "me" ? "me" : "alice",
    content,
    parent_message_id: null,
    is_edited: false,
    is_deleted: false,
    edited_at: null,
    sent_at: "2026-01-01T10:00:00Z",
    client_id: `c-${id}`,
  };
}

describe("ChatTopbar long-press search", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function renderTopbar(overrides: Partial<Parameters<typeof ChatTopbar>[0]> = {}) {
    const props = {
      conversation,
      connection: "connected" as const,
      typingUsername: null,
      onBack: vi.fn(),
      onOpenInfo: vi.fn(),
      onOpenSearch: vi.fn(),
      ...overrides,
    };
    render(<ChatTopbar {...props} />);
    return props;
  }

  it("turns into search after a long press on the capsule", () => {
    const props = renderTopbar();
    const pill = document.querySelector(".chat-topbar-pill") as HTMLElement;
    fireEvent.pointerDown(pill, { pointerType: "touch", clientX: 10, clientY: 10 });
    act(() => { vi.advanceTimersByTime(450); });
    expect(props.onOpenSearch).toHaveBeenCalledOnce();

    // Releasing after the long press must not also open the info panel.
    fireEvent.pointerUp(pill);
    fireEvent.click(pill);
    expect(props.onOpenInfo).not.toHaveBeenCalled();
  });

  it("still opens the info panel on a normal click", () => {
    const props = renderTopbar();
    fireEvent.click(document.querySelector(".chat-topbar-pill") as HTMLElement);
    expect(props.onOpenInfo).toHaveBeenCalledOnce();
    expect(props.onOpenSearch).not.toHaveBeenCalled();
  });

  it("shows the topbar nickname without the mini-profile hover card", () => {
    renderTopbar();
    expect(document.querySelector(".chat-topbar-username [data-hovercard='off']")).not.toBeNull();
  });

  it("cancels the long press when the finger moves away", () => {
    const props = renderTopbar();
    const pill = document.querySelector(".chat-topbar-pill") as HTMLElement;
    fireEvent.pointerDown(pill, { pointerType: "touch", clientX: 10, clientY: 10 });
    fireEvent.pointerMove(pill, { pointerType: "touch", clientX: 40, clientY: 10 });
    act(() => { vi.advanceTimersByTime(600); });
    expect(props.onOpenSearch).not.toHaveBeenCalled();
  });

  it("opens search on right-click over the capsule on desktop", () => {
    const props = renderTopbar();
    const pill = document.querySelector(".chat-topbar-pill") as HTMLElement;
    fireEvent.contextMenu(pill);
    expect(props.onOpenSearch).toHaveBeenCalledOnce();
    expect(props.onOpenInfo).not.toHaveBeenCalled();
  });
});

describe("PinnedMessagesBar", () => {
  it("cycles through multiple pins and shows the counter", () => {
    const onJump = vi.fn();
    render(<PinnedMessagesBar pins={[message("m2", "Новее"), message("m1", "Старее")]} onJump={onJump} />);
    const banner = screen.getByRole("button");
    expect(banner).toHaveTextContent("Новее");
    expect(banner).toHaveTextContent("1/2");
    fireEvent.click(banner);
    expect(onJump).toHaveBeenLastCalledWith("m2");
    expect(banner).toHaveTextContent("Старее");
    expect(banner).toHaveTextContent("2/2");
    fireEvent.click(banner);
    expect(onJump).toHaveBeenLastCalledWith("m1");
  });
});

describe("in-chat search", () => {
  beforeEach(() => { mockedSearch.mockReset(); });

  function Harness({ onJump }: { onJump: (id: string) => void }) {
    const search = useChatSearch({ conversation, messages: [], onJump });
    return (
      <>
        <ChatSearchHeader search={search} onClose={vi.fn()} />
        <ChatSearchResults search={search} conversation={conversation} meId="me" />
      </>
    );
  }

  it("submits the query and jumps when a found message is clicked", async () => {
    mockedSearch.mockResolvedValue([message("m9", "Найденное сообщение про собак")]);
    const onJump = vi.fn();
    render(<Harness onJump={onJump} />);

    fireEvent.change(screen.getByLabelText("Поиск по сообщениям"), { target: { value: "собак" } });
    fireEvent.click(screen.getByRole("button", { name: "Найти" }));

    await waitFor(() => expect(screen.getByText("Найдено: 1")).toBeInTheDocument());
    expect(mockedSearch).toHaveBeenCalledWith(conversation, [], "собак", 50, null);
    expect(document.querySelector(".chat-search-mark")?.textContent).toBe("собак");

    fireEvent.click(screen.getByRole("button", { name: /Найденное сообщение/ }));
    expect(onJump).toHaveBeenCalledWith("m9");
  });

  it("shows an empty state when nothing matches", async () => {
    mockedSearch.mockResolvedValue([]);
    render(<Harness onJump={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Поиск по сообщениям"), { target: { value: "нет" } });
    fireEvent.keyDown(screen.getByRole("search"), { key: "Enter" });
    fireEvent.submit(screen.getByRole("search"));
    await waitFor(() => expect(screen.getByText("Ничего не найдено")).toBeInTheDocument());
  });

  it("shows notes reaction-tag chips under search and filters by tag", async () => {
    const notesConversation = { ...conversation, is_notes: true } as ConversationView;
    const notesMessages = [
      { ...message("n1", "первая заметка"), notesReactions: ["❤️"] },
      { ...message("n2", "вторая заметка"), notesReactions: ["🔥", "❤️"] },
    ];
    mockedSearch.mockResolvedValue([notesMessages[1], notesMessages[0]]);

    function NotesHarness() {
      const search = useChatSearch({
        conversation: notesConversation,
        messages: notesMessages,
        onJump: vi.fn(),
      });
      return (
        <>
          <ChatSearchHeader search={search} onClose={vi.fn()} />
          <ChatSearchResults search={search} conversation={notesConversation} meId="me" />
        </>
      );
    }

    render(<NotesHarness />);
    expect(screen.getByRole("tablist", { name: "Теги заметок" })).toBeInTheDocument();
    const heart = screen.getByRole("tab", { name: "❤️ — 2" });
    expect(screen.getByRole("tab", { name: "🔥 — 1" })).toBeInTheDocument();

    fireEvent.click(heart);
    await waitFor(() => {
      expect(mockedSearch).toHaveBeenCalledWith(notesConversation, notesMessages, "", 50, "❤️");
    });
    expect(heart).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.getByText("Найдено: 2")).toBeInTheDocument());

    // Clicking the active tag clears the filter and hides stale results.
    fireEvent.click(heart);
    await waitFor(() => expect(heart).toHaveAttribute("aria-selected", "false"));
    expect(screen.queryByText("Найдено: 2")).not.toBeInTheDocument();
  });
});
