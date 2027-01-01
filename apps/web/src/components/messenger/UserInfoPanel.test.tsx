import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { UserInfoPanel } from "./UserInfoPanel";

const { api, apiClient, store, summaryState } = vi.hoisted(() => ({
  api: {
    listBlocks: vi.fn().mockResolvedValue([]),
    blockUser: vi.fn().mockResolvedValue({ blocked: true }),
    unblockUser: vi.fn().mockResolvedValue({ blocked: false }),
    setMuted: vi.fn().mockResolvedValue({ muted: true }),
    listSharedAttachments: vi.fn().mockResolvedValue({ items: [], total: 0, has_more: false }),
    getGroupMembers: vi.fn().mockResolvedValue([]),
    addGroupMembers: vi.fn().mockResolvedValue({ added: 1 }),
  },
  apiClient: { request: vi.fn().mockResolvedValue({ success: true, data: [] }) },
  store: {
    setConversationMuted: vi.fn(),
    setConversationBlockedByMe: vi.fn(),
    loadConversations: vi.fn().mockResolvedValue([]),
  },
  summaryState: { current: null as null | Record<string, unknown> },
}));

vi.mock("@/services/messengerApi", () => ({ messengerApi: api }));
vi.mock("@/integrations/api/client", () => ({ apiClient }));
vi.mock("@/stores/messengerStore", () => ({
  useMessengerStore: (selector: (state: typeof store) => unknown) => selector(store),
}));
vi.mock("@/utils/storage", () => ({
  storageUrl: (_bucket: string, key?: string | null) => key || null,
  giftImageUrl: (key?: string | null) => key || null,
}));
vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: ({ alt }: { alt?: string }) => <span data-testid="avatar">{alt}</span>,
}));
vi.mock("@/components/NicknameEmoji", () => ({ NicknameEmoji: () => null }));
vi.mock("./utils", () => ({
  formatPresence: (online: boolean | null) => (online ? "в сети" : "не в сети"),
  getInitials: (name: string) => name.slice(0, 2).toUpperCase(),
  getGroupInitials: (name: string | null) => (name || "ГР").slice(0, 2).toUpperCase(),
}));
vi.mock("@/components/DropsBalance", () => ({ DropsBalance: () => null }));
vi.mock("@/hooks/useProfileSummary", () => ({
  useProfileSummary: () => summaryState.current,
}));
vi.mock("./attachmentMedia", () => ({
  useAuthenticatedAttachmentUrl: (_attachment: unknown, key: string) => key,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("react-router-dom", () => ({
  Link: ({ children, to, ...props }: any) => <a href={to} {...props}>{children}</a>,
}));

function media(id: string, type: "image" | "video", messageId = "msg-1") {
  return {
    id,
    message_id: messageId,
    url: `user-1/messenger/${id}.jpg`,
    type,
    name: `${id}.jpg`,
    size: 2048,
    mime: "image/jpeg",
    meta: JSON.stringify({ preview_key: `user-1/messenger/${id}-preview.jpg` }),
    created_at: "2026-01-01T10:00:00Z",
  };
}

const baseProps = {
  open: true,
  onClose: vi.fn(),
  conversationId: "conv-1",
  userId: "user-1",
  username: "alice",
  displayName: "Алиса",
  avatarUrl: null,
  isOnline: true,
  lastSeenAt: null,
  isMuted: false,
  onJumpToMessage: vi.fn(),
};

describe("UserInfoPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    summaryState.current = null;
    api.listBlocks.mockResolvedValue([]);
    api.listSharedAttachments.mockResolvedValue({ items: [], total: 0, has_more: false });
    apiClient.request.mockResolvedValue({ success: true, data: [] });
  });

  it("renders a clean Telegram-style profile card", () => {
    render(<UserInfoPanel {...baseProps} />);

    expect(screen.getByText("Алиса")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /@alice/ })).toHaveTextContent("@alice");
    expect(screen.getByText("в сети")).toBeInTheDocument();
    // The @username is the only way into the profile — no duplicate wide button.
    expect(screen.queryByRole("link", { name: "Профиль" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /@alice/ })).toHaveAttribute("href", "/profile/user-1");
    // The switches moved behind the three dots: closed, nothing is on the page.
    expect(screen.getByRole("button", { name: "Ещё" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /уведомления/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Заблокировать/ })).not.toBeInTheDocument();
  });

  it("renders the profile flair below the username", () => {
    summaryState.current = {
      id: "user-1",
      username: "alice",
      drops_balance: 5,
      flair: "звезда",
      customization: { flair_css: "color: gold" },
    };
    const { container } = render(<UserInfoPanel {...baseProps} />);
    const flair = container.querySelector('.user-info-flair [data-testid="profile-flair"]') as HTMLElement;
    expect(flair).not.toBeNull();
    expect(flair).toHaveTextContent("звезда");
    expect(flair.style.color).toBe("gold");
    const username = container.querySelector(".user-info-username") as HTMLElement;
    expect(Boolean(username.compareDocumentPosition(flair) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });

  it("renders the nickname with its custom style and level badge", () => {
    summaryState.current = {
      id: "user-1",
      username: "alice",
      display_name: "Алиса",
      pass_level: 4,
      pass_level_xp: 10,
      pass_level_span: 100,
      customization: { username_css: "color: rgb(255, 0, 0)" },
    };
    const { container } = render(<UserInfoPanel {...baseProps} />);
    const name = container.querySelector(".user-info-name") as HTMLElement;
    const text = name.querySelector(".user-info-name-text") as HTMLElement;
    expect(text).toHaveTextContent("Алиса");
    expect(text.style.color).toContain("255");
    expect(name.querySelector('[data-testid="pass-level-badge"]')).not.toBeNull();
    expect(name.querySelector('[data-testid="user-inline-badges"]')).not.toBeNull();
    expect(container.querySelector(".user-info-username svg")).toBeNull();
  });

  const openMenu = async () => {
    fireEvent.keyDown(screen.getByRole("button", { name: "Ещё" }), { key: "Enter" });
    return screen.findByRole("menuitem", { name: /уведомления/i });
  };

  it("mutes optimistically and persists the choice", async () => {
    render(<UserInfoPanel {...baseProps} />);

    fireEvent.click(await openMenu());

    await waitFor(() => expect(api.setMuted).toHaveBeenCalledWith("conv-1", true));
    expect(store.setConversationMuted).toHaveBeenCalledWith("conv-1", true);
    // The item now offers the way back (the menu closes on select, so reopen it).
    await openMenu();
    expect(screen.getByRole("menuitem", { name: /Включить уведомления/ })).toBeInTheDocument();
  });

  it("shows shared media and jumps to the message it came from", async () => {
    const onClose = vi.fn();
    const onJumpToMessage = vi.fn();
    api.listSharedAttachments.mockImplementation(async (_id, types) =>
      types.includes("image")
        ? { items: [media("a1", "image", "msg-7")], total: 1, has_more: false }
        : { items: [], total: 0, has_more: false },
    );

    const { container } = render(
      <UserInfoPanel {...baseProps} onClose={onClose} onJumpToMessage={onJumpToMessage} />,
    );

    await waitFor(() => expect(container.querySelectorAll(".user-info-media-tile")).toHaveLength(1));
    expect(api.listSharedAttachments).toHaveBeenCalledWith("conv-1", ["image", "video"], {
      limit: 24,
      offset: 0,
    });

    fireEvent.click(container.querySelector(".user-info-media-tile") as HTMLElement);
    expect(onJumpToMessage).toHaveBeenCalledWith("msg-7");
    expect(onClose).toHaveBeenCalled();
  });

  it("renders files on their own tab", async () => {
    api.listSharedAttachments.mockImplementation(async (_id, types) =>
      types.includes("file")
        ? {
            items: [{ ...media("doc", "image", "msg-9"), type: "file", name: "notes.pdf" }],
            total: 1,
            has_more: false,
          }
        : { items: [], total: 0, has_more: false },
    );
    render(<UserInfoPanel {...baseProps} />);

    // Files are not shown on the default Media page until the tab is opened.
    await waitFor(() => expect(screen.getByRole("tab", { name: /Файлы/ })).toBeInTheDocument());
    expect(screen.queryByText("notes.pdf")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /Файлы/ }));
    expect(await screen.findByText("notes.pdf")).toBeInTheDocument();
  });

  it("shows the real totals on the media and files tabs", async () => {
    api.listSharedAttachments.mockImplementation(async (_id, types) =>
      types.includes("image")
        ? { items: [media("a1", "image")], total: 128, has_more: true }
        : { items: [], total: 34, has_more: true },
    );
    render(<UserInfoPanel {...baseProps} />);

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /Медиа/ })).toHaveTextContent("128");
      expect(screen.getByRole("tab", { name: /Файлы/ })).toHaveTextContent("34");
    });
  });

  it("loads the next media page when the sentinel scrolls into view", async () => {
    api.listSharedAttachments.mockImplementation(async (_id, types, options: { offset?: number } = {}) => {
      if (types.includes("image")) {
        if ((options.offset ?? 0) === 0) {
          return { items: [media("a1", "image")], total: 2, has_more: true };
        }
        return { items: [media("a2", "image")], total: 2, has_more: false };
      }
      return { items: [], total: 0, has_more: false };
    });
    let ioCallback: IntersectionObserverCallback | null = null;
    class MockIntersectionObserver {
      root = null;
      rootMargin = "";
      thresholds = [];
      constructor(callback: IntersectionObserverCallback) {
        ioCallback = callback;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
      takeRecords = () => [];
    }
    const originalObserver = window.IntersectionObserver;
    window.IntersectionObserver = MockIntersectionObserver as unknown as typeof window.IntersectionObserver;
    globalThis.IntersectionObserver = window.IntersectionObserver;

    const { container } = render(<UserInfoPanel {...baseProps} />);
    await waitFor(() => expect(container.querySelectorAll(".user-info-media-tile")).toHaveLength(1));
    await waitFor(() => expect(ioCallback).not.toBeNull());

    await act(async () => {
      ioCallback!(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });

    await waitFor(() => expect(container.querySelectorAll(".user-info-media-tile")).toHaveLength(2));
    expect(api.listSharedAttachments).toHaveBeenCalledWith("conv-1", ["image", "video"], {
      limit: 24,
      offset: 1,
    });
    window.IntersectionObserver = originalObserver;
    globalThis.IntersectionObserver = originalObserver;
  });

  it("switches to the Gifts tab and shows the same gifts grid as the profile", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (String(url).includes("/api/v1/user_gifts")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            data: [{
              id: "g1", gift_id: "cat-1", recipient_id: "user-1", is_anonymous: false,
              created_at: "2026-01-01T10:00:00Z", is_upgraded: false,
              gift_name: "Котик", gift_image_url: "gifts/cat.png", gift_price: 10,
            }],
            count: 1,
          }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [] }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<UserInfoPanel {...baseProps} />);
    fireEvent.click(screen.getByRole("tab", { name: /Подарки/ }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Котик" })).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/v1/user_gifts?recipient_id=eq.user-1"));
    vi.unstubAllGlobals();
  });

  it("keeps an empty media state instead of an empty grid", async () => {
    render(<UserInfoPanel {...baseProps} />);
    await waitFor(() => expect(screen.getByText("Пока нет фото и видео")).toBeInTheDocument());
  });

  it("blocks after an explicit confirmation", async () => {
    render(<UserInfoPanel {...baseProps} />);
    await waitFor(() => expect(api.listBlocks).toHaveBeenCalled());

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /Заблокировать/ }));
    // The destructive item opens a confirmation, it does not block immediately.
    expect(api.blockUser).not.toHaveBeenCalled();
    expect(screen.getByText("Заблокировать @alice?")).toBeInTheDocument();

    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Заблокировать" }));
    await waitFor(() => expect(api.blockUser).toHaveBeenCalledWith("user-1"));
    expect(store.setConversationBlockedByMe).toHaveBeenCalledWith("conv-1", true);
  });

  it("offers unblocking for an already blocked user", async () => {
    api.listBlocks.mockResolvedValue([
      { user_id: "user-1", username: "alice", display_name: "Алиса", blocked_at: "2026-01-01T00:00:00Z" },
    ]);
    render(<UserInfoPanel {...baseProps} />);

    await waitFor(() => expect(api.listBlocks).toHaveBeenCalled());
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /Разблокировать/ }));
    await waitFor(() => expect(api.unblockUser).toHaveBeenCalledWith("user-1"));
    expect(store.setConversationBlockedByMe).toHaveBeenCalledWith("conv-1", false);
    expect(store.loadConversations).toHaveBeenCalledWith({ force: true });
  });

  it("shows the notes card and a single security menu item", async () => {
    const onClose = vi.fn();
    const onOpenSecurity = vi.fn();
    render(
      <UserInfoPanel
        {...baseProps}
        userId={undefined}
        username={undefined}
        displayName={undefined}
        isNotes
        onClose={onClose}
        onOpenSecurity={onOpenSecurity}
      />,
    );

    expect(screen.getByText("Заметки")).toBeInTheDocument();
    expect(screen.getByText("Шифрование на устройстве")).toBeInTheDocument();
    expect(screen.queryByText("@alice")).not.toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("button", { name: "Ещё" }), { key: "Enter" });
    const item = await screen.findByRole("menuitem", { name: "Шифрование заметок" });
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
    fireEvent.click(item);
    expect(onClose).toHaveBeenCalled();
    expect(onOpenSecurity).toHaveBeenCalled();
  });

  it("closes from the mobile page back arrow", () => {
    const onClose = vi.fn();
    render(<UserInfoPanel {...baseProps} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(onClose).toHaveBeenCalled();
  });

  // jsdom has no PointerEvent, so the gesture is driven with plain events that
  // carry the coordinates React reads.
  function firePointer(
    element: Element,
    type: "pointerdown" | "pointermove" | "pointerup",
    init: { clientX: number; clientY?: number },
  ) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, {
      pointerId: 1,
      pointerType: "touch",
      button: 0,
      clientY: 200,
      ...init,
    });
    fireEvent(element, event);
  }

  function mockPageMode() {
    return vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: query === "(max-width: 980px)",
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        }) as unknown as MediaQueryList,
    );
  }

  it("closes when the page is dragged back past the threshold", () => {
    const onClose = vi.fn();
    const matchMedia = mockPageMode();
    render(<UserInfoPanel {...baseProps} onClose={onClose} />);

    const panel = screen.getByLabelText("Информация о чате");
    firePointer(panel, "pointerdown", { clientX: 20 });
    firePointer(panel, "pointermove", { clientX: 340 });
    firePointer(panel, "pointerup", { clientX: 340 });

    expect(onClose).toHaveBeenCalled();
    matchMedia.mockRestore();
  });

  it("snaps back when the drag is too short", () => {
    const onClose = vi.fn();
    const matchMedia = mockPageMode();
    render(<UserInfoPanel {...baseProps} onClose={onClose} />);

    const panel = screen.getByLabelText("Информация о чате");
    firePointer(panel, "pointerdown", { clientX: 20 });
    firePointer(panel, "pointermove", { clientX: 50 });
    firePointer(panel, "pointerup", { clientX: 50 });

    expect(onClose).not.toHaveBeenCalled();
    matchMedia.mockRestore();
  });

  function fireTouch(
    element: Element,
    type: "touchstart" | "touchmove" | "touchend",
    clientY: number,
  ) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, {
      touches: type === "touchend" ? [] : [{ clientX: 20, clientY }],
    });
    fireEvent(element, event);
  }

  it("expands the avatar into a full-width 1:1 square on pull-down", () => {
    const matchMedia = mockPageMode();
    render(<UserInfoPanel {...baseProps} />);

    const panel = screen.getByLabelText("Информация о чате");
    fireTouch(panel, "touchstart", 200);
    fireTouch(panel, "touchmove", 360);

    expect(panel.className).toContain("is-avatar-pulling");
    expect(panel.style.getPropertyValue("--avatar-radius")).toBe("0.00%");
    expect(panel.style.getPropertyValue("--avatar-bleed")).toBe("1.000");
    // The caption is already on the photo while the finger is still down.
    expect(panel.style.getPropertyValue("--avatar-caption-m")).toBe("1.000");
    expect((panel.querySelector(".user-info-name") as HTMLElement).style.transform)
      .toContain("scale(1.1579)");

    fireTouch(panel, "touchend", 360);
    expect(panel.className).toContain("is-avatar-expanded");
    expect(panel.className).not.toContain("is-avatar-pulling");
    matchMedia.mockRestore();
  });

  it("snaps the avatar back when the pull is released too early", async () => {
    const matchMedia = mockPageMode();
    render(<UserInfoPanel {...baseProps} />);

    const panel = screen.getByLabelText("Информация о чате");
    fireTouch(panel, "touchstart", 200);
    fireTouch(panel, "touchmove", 230);
    fireTouch(panel, "touchend", 230);

    expect(panel.className).not.toContain("is-avatar-expanded");
    await waitFor(() => {
      expect(panel.style.getPropertyValue("--avatar-size")).toBe("96.0px");
      expect(panel.style.getPropertyValue("--avatar-caption-m")).toBe("0.000");
    });
    matchMedia.mockRestore();
  });

  it("folds the expanded avatar on an upward drag anywhere on the page", () => {
    const matchMedia = mockPageMode();
    const { container } = render(<UserInfoPanel {...baseProps} />);

    const panel = screen.getByLabelText("Информация о чате");
    fireTouch(panel, "touchstart", 200);
    fireTouch(panel, "touchmove", 360);
    fireTouch(panel, "touchend", 360);
    expect(panel.className).toContain("is-avatar-expanded");

    // jsdom has no layout, so scrollTop is stubbed to observe the hand-off.
    const body = container.querySelector(".user-info-panel-body") as HTMLElement;
    let scrollTop = 0;
    Object.defineProperty(body, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value; },
    });

    // The drag starts on the body, not the hero: any scroll folds the photo.
    fireTouch(panel, "touchstart", 400);
    fireTouch(panel, "touchmove", 240);
    expect(panel.className).not.toContain("is-avatar-expanded");

    // Travel past the fold continues as a normal page scroll.
    fireTouch(panel, "touchmove", 190);
    expect(body.scrollTop).toBe(50);
    fireTouch(panel, "touchend", 190);
    matchMedia.mockRestore();
  });

  it("folds the expanded avatar when the page is scrolled", () => {
    const matchMedia = mockPageMode();
    const { container } = render(<UserInfoPanel {...baseProps} />);
    const panel = screen.getByLabelText("Информация о чате");

    fireTouch(panel, "touchstart", 200);
    fireTouch(panel, "touchmove", 360);
    fireTouch(panel, "touchend", 360);
    expect(panel.className).toContain("is-avatar-expanded");

    const body = container.querySelector(".user-info-panel-body") as HTMLElement;
    Object.defineProperty(body, "scrollTop", { configurable: true, value: 40 });
    fireEvent.scroll(body);

    expect(panel.className).not.toContain("is-avatar-expanded");
    matchMedia.mockRestore();
  });
});
