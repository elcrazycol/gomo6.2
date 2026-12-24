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
  UserBadge: ({ username }: { username: string }) => <span>{username}</span>,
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
      onOpenProfile: vi.fn(),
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
    fireEvent.click(document.querySelector(".chat-topbar") as HTMLElement);
    expect(props.onOpenInfo).toHaveBeenCalledOnce();
    expect(props.onOpenSearch).not.toHaveBeenCalled();
  });

  it("cancels the long press when the finger moves away", () => {
    const props = renderTopbar();
    const pill = document.querySelector(".chat-topbar-pill") as HTMLElement;
    fireEvent.pointerDown(pill, { pointerType: "touch", clientX: 10, clientY: 10 });
    fireEvent.pointerMove(pill, { pointerType: "touch", clientX: 40, clientY: 10 });
    act(() => { vi.advanceTimersByTime(600); });
    expect(props.onOpenSearch).not.toHaveBeenCalled();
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
    expect(mockedSearch).toHaveBeenCalledWith(conversation, [], "собак", 50);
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
});
