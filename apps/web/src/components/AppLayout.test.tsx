import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AppLayout } from "./AppLayout";
import { useMessengerStore } from "@/stores/messengerStore";

const messengerStoreActions = {
  createConversation: useMessengerStore.getState().createConversation,
  ensureNotesConversation: useMessengerStore.getState().ensureNotesConversation,
};

// ─── Mocks ───────────────────────────────────────────────────────────────────

const { mockAuth, mockProfileCache, mockSearchGlobal, mockEventManager, mockAnimate, mockUnclaimedCount } = vi.hoisted(() => {
  return {
    mockAnimate: vi.fn(() => ({ stop: vi.fn() })),
    mockUnclaimedCount: { value: 0 },
    mockAuth: {
      user: null as any,
      isLoading: false,
      isAuthenticated: false,
      error: null,
      refetch: vi.fn(),
      invalidateAuth: vi.fn(),
    },
    mockProfileCache: {
      loadProfile: vi.fn().mockResolvedValue({
        username: "testuser",
        color: "",
        customization: null,
        isAdmin: false,
      }),
      getProfile: vi.fn().mockReturnValue(null),
      clearCache: vi.fn(),
    },
    mockSearchGlobal: vi.fn().mockResolvedValue({ users: [], boards: [], threads: [], posts: [], wall_posts: [] }),
    mockEventManager: {
      init: vi.fn(),
      cleanup: vi.fn(),
      on: vi.fn(() => vi.fn()),
      subscribeConversation: vi.fn(),
      unsubscribeConversation: vi.fn(),
    },
  };
});

const mockNavigate = vi.hoisted(() => vi.fn());
const mockLocation = vi.hoisted(() => ({ pathname: "/", search: "", hash: "" }));
const mockInvalidateQueries = vi.hoisted(() => vi.fn());

vi.mock("react-router-dom", () => ({
  useNavigate: () => mockNavigate,
  useLocation: () => mockLocation,
  Link: ({ to, children, ...props }: any) => (
    <a href={to} {...props}>{children}</a>
  ),
}));

vi.mock("@tanstack/react-query", async () => {
  const actual = await vi.importActual("@tanstack/react-query");
  return {
    ...actual,
    useQueryClient: () => ({ invalidateQueries: mockInvalidateQueries }),
  };
});

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => mockAuth,
}));

vi.mock("@/contexts/ProfileCacheContext", () => ({
  useProfileCache: () => mockProfileCache,
}));

vi.mock("@/utils/profileSummaryLoader", () => ({
  refreshProfileSummary: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/hooks/useProfileInvalidation", () => ({
  useProfileInvalidation: (cb: () => void) => {
    // Store callback for tests to trigger
    (globalThis as any).__profileInvalidationCb = cb;
  },
}));

vi.mock("@/hooks/useTabTitle", () => ({
  useTabTitle: () => {},
}));

vi.mock("@/hooks/useUnclaimedRewards", () => ({
  useUnclaimedCount: () => mockUnclaimedCount.value,
  refreshUnclaimedCount: vi.fn(),
}));

vi.mock("@/services/eventManager", () => ({
  eventManager: mockEventManager,
}));

vi.mock("@/utils/globalSearch", () => ({
  searchGlobal: mockSearchGlobal,
}));

// motion/react: replace motion components with plain elements. The scroll
// machinery is mocked so tests can drive the header hide/show handler directly
// via __scrollHandler (latest) with the previous scroll position in
// __scrollPrevious, and assert the resulting animation target on mockAnimate.
vi.mock("motion/react", () => ({
  motion: {
    header: ({ children, ...props }: any) => <div data-testid="motion-header" {...props}>{children}</div>,
    nav: ({ children, ...props }: any) => <nav {...props}>{children}</nav>,
    form: ({ children, ...props }: any) => <form {...props}>{children}</form>,
    main: ({ children, ...props }: any) => <main {...props}>{children}</main>,
    div: ({ children, ...props }: any) => <div {...props}>{children}</div>,
    span: ({ children, layoutId: _layoutId, transition: _transition, ...props }: any) => <span {...props}>{children}</span>,
  },
  useReducedMotion: () => false,
  useAnimationControls: () => ({ set: vi.fn(), start: vi.fn() }),
  useScroll: () => ({ scrollY: { getPrevious: () => (globalThis as any).__scrollPrevious ?? 0 } }),
  useMotionValueEvent: (_mv: any, _ev: any, cb: any) => {
    // Only the window scroll MotionValue (the one from useScroll) drives the
    // header hide/show. Everything else — the derived padding value and the
    // stories-rail collapse MotionValue — must not steal the slot.
    if (!_mv || typeof _mv.getPrevious !== "function") return;
    (globalThis as any).__scrollHandler = cb;
  },
  useMotionValue: (initial: any) => ({ get: () => initial, set: () => {} }),
  // The stories rail ↔ header handoff shares one module-level MotionValue
  // (`stories/storiesRailMotion.ts`): without this the module would explode on
  // import under the mock.
  motionValue: (initial: any) => ({
    get: () => initial,
    set: () => {},
    on: () => () => {},
    destroy: () => {},
  }),
  useTransform: () => "0px",
  animate: mockAnimate,
  AnimatePresence: ({ children }: any) => <>{children}</>,
}));

// Sub-components
vi.mock("@/components/NotificationBell", () => ({
  NotificationBell: ({ userId }: any) => <div data-testid="notification-bell">{userId}</div>,
}));
vi.mock("@/components/ChatIcon", () => ({
  ChatIcon: ({ userId }: any) => <div data-testid="chat-icon">{userId}</div>,
}));
vi.mock("@/components/MobileMenu", () => ({
  MobileMenu: ({ isModerator }: any) => <div data-testid="mobile-menu">{String(isModerator)}</div>,
}));
vi.mock("@/components/HeaderUsername", () => ({
  HeaderUsername: ({ userId }: any) => <div data-testid="header-username">{userId}</div>,
}));
vi.mock("@/components/Footer", () => ({
  Footer: () => <div data-testid="footer">Footer</div>,
}));
vi.mock("@/components/CookieBanner", () => ({
  CookieBanner: () => <div data-testid="cookie-banner">Cookies</div>,
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: any) => <>{children}</>,
  TooltipTrigger: ({ children }: any) => <>{children}</>,
  TooltipContent: ({ children }: any) => <div>{children}</div>,
}));

function renderLayout(children: React.ReactNode = <div>content</div>) {
  return render(<AppLayout>{children}</AppLayout>);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuth.user = null;
  mockAuth.isAuthenticated = false;
  mockUnclaimedCount.value = 0;
  mockLocation.pathname = "/";
  useMessengerStore.setState({
    conversations: [],
    selectedConversationId: null,
    isInitialLoading: false,
    createConversation: messengerStoreActions.createConversation,
    ensureNotesConversation: messengerStoreActions.ensureNotesConversation,
  });
  mockSearchGlobal.mockResolvedValue({ users: [], boards: [], threads: [], posts: [], wall_posts: [] });
  mockProfileCache.loadProfile.mockResolvedValue({
    username: "testuser",
    color: "",
    customization: null,
    isAdmin: false,
  });
  mockProfileCache.getProfile.mockReturnValue(null);
  (globalThis as any).__profileInvalidationCb = null;
  (globalThis as any).__scrollHandler = null;
  (globalThis as any).__scrollPrevious = 0;
  localStorage.clear();
  document.body.classList.remove("messenger-mobile-chat-active");
});

afterEach(() => {
  vi.clearAllMocks();
});

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("AppLayout", () => {
  it("renders children", () => {
    renderLayout(<div>content</div>);
    expect(screen.getByText("content")).toBeInTheDocument();
  });

  it("renders header, footer and cookie banner on regular pages", () => {
    renderLayout();
    expect(screen.getByTestId("motion-header")).toBeInTheDocument();
    expect(screen.getByTestId("footer")).toBeInTheDocument();
    expect(screen.getByTestId("cookie-banner")).toBeInTheDocument();
  });

  it("renders gomo6 logo link", () => {
    renderLayout();
    const logo = screen.getByRole("link", { name: "gomo6" });
    expect(logo).toBeInTheDocument();
    expect(logo.querySelector("[data-gomo6-mark]")).toBeInTheDocument();
  });

  it("hides header/footer on the auth page", () => {
    mockLocation.pathname = "/auth";
    renderLayout(<div>auth content</div>);
    expect(screen.queryByTestId("motion-header")).not.toBeInTheDocument();
    expect(screen.queryByTestId("footer")).not.toBeInTheDocument();
    expect(screen.getByText("auth content")).toBeInTheDocument();
  });

  describe("authentication", () => {
    it("shows the menu (the login entry lives inside it) for guests", () => {
      renderLayout();
      expect(screen.getByTestId("mobile-menu")).toBeInTheDocument();
      expect(screen.queryByTestId("notification-bell")).not.toBeInTheDocument();
      // No separate header login button any more.
      expect(screen.queryByRole("button", { name: "Войти" })).not.toBeInTheDocument();
    });

    it("shows user chrome when authenticated", async () => {
      mockAuth.user = { id: "user-1" };
      mockAuth.isAuthenticated = true;
      renderLayout();
      expect(screen.getByTestId("notification-bell")).toHaveTextContent("user-1");
      expect(screen.getByTestId("chat-icon")).toHaveTextContent("user-1");
      expect(screen.getByTestId("header-username")).toHaveTextContent("user-1");
      expect(screen.queryByRole("button", { name: "Войти" })).not.toBeInTheDocument();
    });

    it("has no badge-catalog entry in the header", () => {
      mockAuth.user = { id: "user-1" };
      mockAuth.isAuthenticated = true;
      renderLayout();
      expect(screen.queryByRole("link", { name: "Бейджи" })).not.toBeInTheDocument();
    });

    it("loads profile for authenticated user (moderator state)", async () => {
      mockAuth.user = { id: "user-1" };
      mockAuth.isAuthenticated = true;
      mockProfileCache.loadProfile.mockResolvedValue({
        username: "moderator",
        color: "purple",
        customization: null,
        isAdmin: true,
      });
      renderLayout();
      await waitFor(() => {
        expect(mockProfileCache.loadProfile).toHaveBeenCalledWith("user-1");
      });
      expect(screen.getByTestId("mobile-menu")).toHaveTextContent("true");
    });
  });

  describe("global events", () => {
    it("navigates on 'navigate-to' event", () => {
      renderLayout();
      fireEvent(window, new CustomEvent("navigate-to", { detail: "/profile/42" }));
      expect(mockNavigate).toHaveBeenCalledWith("/profile/42");
    });

    it("redirects to login and invalidates auth on 'auth:expired'", () => {
      renderLayout();
      fireEvent(window, new CustomEvent("auth:expired"));
      expect(mockNavigate).toHaveBeenCalledWith("/auth");
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["auth"] });
    });

    it("invalidates feed caches on profile invalidation", () => {
      renderLayout();
      const cb = (globalThis as any).__profileInvalidationCb;
      expect(typeof cb).toBe("function");
      act(() => cb());
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["threads"] });
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["posts"] });
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["profiles"] });
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["user-threads"] });
    });

    it("initializes the event manager for authenticated users", () => {
      mockAuth.user = { id: "user-1" };
      renderLayout();
      expect(mockEventManager.init).toHaveBeenCalledWith("user-1");
    });
  });

  describe("search", () => {
    it("performs a debounced global search and shows results", async () => {
      mockSearchGlobal.mockResolvedValue({
        users: [{ id: "u1", username: "alice" }],
        boards: [],
        threads: [],
        posts: [],
        wall_posts: [],
      });
      renderLayout();

      // Open desktop search
      fireEvent.click(screen.getByTestId("desktop-search-toggle"));
      fireEvent.change(screen.getByPlaceholderText("Поиск: юзер, g-саб, запись..."), {
        target: { value: "ali" },
      });

      await waitFor(() => {
        expect(mockSearchGlobal).toHaveBeenCalledWith("ali", expect.anything());
      });
      await waitFor(() => {
        expect(screen.getByText((_, el) => el?.tagName === "A" && el.textContent === "@alice")).toBeInTheDocument();
      });
    });

    it("shows 'Ничего не найдено' when search has no results", async () => {
      renderLayout();
      fireEvent.click(screen.getByTestId("desktop-search-toggle"));
      fireEvent.change(screen.getByPlaceholderText("Поиск: юзер, g-саб, запись..."), {
        target: { value: "zzz" },
      });
      await waitFor(() => {
        expect(screen.getByText("Ничего не найдено")).toBeInTheDocument();
      });
    });

    it("navigates to /search on submit", async () => {
      renderLayout();
      fireEvent.click(screen.getByTestId("desktop-search-toggle"));
      fireEvent.change(screen.getByPlaceholderText("Поиск: юзер, g-саб, запись..."), {
        target: { value: "алиса" },
      });
      fireEvent.submit(screen.getByPlaceholderText("Поиск: юзер, g-саб, запись...").closest("form")!);
      expect(mockNavigate).toHaveBeenCalledWith("/search?q=%D0%B0%D0%BB%D0%B8%D1%81%D0%B0");
    });

    it("does not search for queries shorter than 2 chars", async () => {
      renderLayout();
      fireEvent.click(screen.getByTestId("desktop-search-toggle"));
      fireEvent.change(screen.getByPlaceholderText("Поиск: юзер, g-саб, запись..."), {
        target: { value: "a" },
      });
      expect(mockSearchGlobal).not.toHaveBeenCalled();
    });

    it("closes search on route change", async () => {
      mockSearchGlobal.mockResolvedValue({
        users: [{ id: "u1", username: "alice" }],
        boards: [],
        threads: [],
        posts: [],
        wall_posts: [],
      });
      const { rerender } = renderLayout();

      // Open search and wait for real results to appear
      fireEvent.click(screen.getByTestId("desktop-search-toggle"));
      fireEvent.change(screen.getByPlaceholderText("Поиск: юзер, g-саб, запись..."), {
        target: { value: "ali" },
      });
      await waitFor(() => {
        expect(screen.getByText((_, el) => el?.tagName === "A" && el.textContent === "@alice")).toBeInTheDocument();
      });

      // Route change on the SAME instance must close the search panel
      mockLocation.pathname = "/new";
      rerender(<AppLayout><div>content</div></AppLayout>);

      expect(screen.queryByText((_, el) => el?.tagName === "A" && el.textContent === "@alice")).not.toBeInTheDocument();
      expect(screen.queryByText("Ничего не найдено")).not.toBeInTheDocument();
    });

    // jsdom has no PointerEvent; the handlers only read these fields, so a plain
    // event with them assigned is exactly what the component sees on a phone.
    const fireTouchPointer = (
      el: Element,
      type: "pointerdown" | "pointerup",
      init: Record<string, unknown> = {},
    ) => {
      const event = new Event(type, { bubbles: true, cancelable: true }) as any;
      Object.assign(
        event,
        { pointerId: 1, pointerType: "touch", isPrimary: true, clientX: 0, clientY: 0 },
        init,
      );
      act(() => {
        el.dispatchEvent(event);
      });
    };

    const renderMobileSearchWithHit = async () => {
      mockSearchGlobal.mockResolvedValue({
        users: [{ id: "u1", username: "alice" }],
        boards: [],
        threads: [],
        posts: [],
        wall_posts: [],
      });
      renderLayout();

      fireEvent.click(screen.getByTestId("mobile-search-toggle"));
      const inputs = await screen.findAllByPlaceholderText("Поиск: юзер, g-саб, запись...");
      // The mobile field mounts above the header row, so it comes first.
      const input = inputs[0];
      fireEvent.change(input, { target: { value: "ali" } });

      const row = await waitFor(() =>
        screen.getByText((_, el) => el?.tagName === "A" && el.textContent === "@alice"),
      );
      return { input, row };
    };

    it("navigates from a touch tap on a mobile result instead of collapsing", async () => {
      const { input, row } = await renderMobileSearchWithHit();

      // Real iOS order: the finger lands on the row (pointerdown inside the
      // panel), the field blurs with relatedTarget === null because a touch
      // focuses nothing, then pointerup — the synthetic click never arrives.
      fireTouchPointer(row, "pointerdown", { clientX: 10, clientY: 60 });
      fireEvent.blur(input);

      // The blur must not tear the panel down under the finger.
      expect(screen.getByText((_, el) => el?.tagName === "A" && el.textContent === "@alice")).toBeInTheDocument();

      fireTouchPointer(row, "pointerup", { clientX: 12, clientY: 62 });

      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith("/profile/u1"));
    });

    it("closes the quick-search after a touch tap and eats the click that follows", async () => {
      const { row } = await renderMobileSearchWithHit();

      fireTouchPointer(row, "pointerdown", { clientX: 10, clientY: 60 });
      fireTouchPointer(row, "pointerup", { clientX: 10, clientY: 60 });

      await waitFor(() => expect(mockNavigate).toHaveBeenCalledTimes(1));
      expect(screen.queryByText((_, el) => el?.tagName === "A" && el.textContent === "@alice")).not.toBeInTheDocument();

      // Android still fires the click, now over whatever moved under the finger.
      const strayClick = new MouseEvent("click", { bubbles: true, cancelable: true });
      act(() => {
        document.body.dispatchEvent(strayClick);
      });
      expect(strayClick.defaultPrevented).toBe(true);
      expect(mockNavigate).toHaveBeenCalledTimes(1);
    });

    it("treats a drag across a result as a scroll, not a tap", async () => {
      const { row } = await renderMobileSearchWithHit();

      fireTouchPointer(row, "pointerdown", { clientX: 10, clientY: 60 });
      fireTouchPointer(row, "pointerup", { clientX: 10, clientY: 260 });

      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it("still collapses the mobile panel when the blur comes from outside", async () => {
      const { input } = await renderMobileSearchWithHit();

      fireEvent.blur(input);

      await waitFor(() => {
        expect(screen.queryByText((_, el) => el?.tagName === "A" && el.textContent === "@alice")).not.toBeInTheDocument();
      });
    });

    it("clears the query on close so a reopened search starts blank", async () => {
      const { input } = await renderMobileSearchWithHit();
      expect(input).toHaveValue("ali");

      // The lens toggle is the exit a thumb uses on a phone.
      fireEvent.click(screen.getByTestId("mobile-search-toggle"));
      await waitFor(() =>
        expect(screen.queryByText((_, el) => el?.tagName === "A" && el.textContent === "@alice")).not.toBeInTheDocument(),
      );

      fireEvent.click(screen.getByTestId("mobile-search-toggle"));
      const reopened = (await screen.findAllByPlaceholderText("Поиск: юзер, g-саб, запись..."))[0];
      expect(reopened).toHaveValue("");
      expect(screen.queryByText((_, el) => el?.tagName === "A" && el.textContent === "@alice")).not.toBeInTheDocument();
    });

    it("clears the desktop query when the pill collapses", async () => {
      mockSearchGlobal.mockResolvedValue({
        users: [{ id: "u1", username: "alice" }],
        boards: [],
        threads: [],
        posts: [],
        wall_posts: [],
      });
      renderLayout();

      fireEvent.click(screen.getByTestId("desktop-search-toggle"));
      const input = screen.getByPlaceholderText("Поиск: юзер, g-саб, запись...");
      fireEvent.change(input, { target: { value: "ali" } });
      await waitFor(() =>
        expect(screen.getByText((_, el) => el?.tagName === "A" && el.textContent === "@alice")).toBeInTheDocument(),
      );

      fireEvent.click(screen.getByTestId("desktop-search-toggle"));
      expect(input).toHaveValue("");
    });

    it("on /messages, header search opens the Notes chat for «заметки» instead of global search", async () => {
      mockLocation.pathname = "/messages";
      useMessengerStore.setState({
        conversations: [
          { id: "notes-1", is_notes: true, last_message_at: "2025-06-01T12:00:00Z" } as any,
        ],
      });
      renderLayout();

      fireEvent.click(screen.getByTestId("mobile-search-toggle"));
      const input = (await screen.findAllByPlaceholderText("Поиск: чат, @юзер, заметки..."))[0];
      fireEvent.change(input, { target: { value: "заметки" } });
      const notesRow = await screen.findByTestId("messenger-search-notes");
      fireEvent.click(notesRow);

      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith("/messages?conversation=notes-1"));
    });

    it("on /messages, header search creates a user chat from the result instead of opening a profile", async () => {
      mockLocation.pathname = "/messages";
      mockSearchGlobal.mockResolvedValue({
        users: [{ id: "u1", username: "alice", display_name: "Alice" }],
        boards: [],
        threads: [],
        posts: [],
        wall_posts: [],
      });
      const createConversation = vi.fn().mockResolvedValue("conv-new");
      useMessengerStore.setState({ createConversation });
      renderLayout();

      fireEvent.click(screen.getByTestId("mobile-search-toggle"));
      const input = (await screen.findAllByPlaceholderText("Поиск: чат, @юзер, заметки..."))[0];
      fireEvent.change(input, { target: { value: "ali" } });
      const userRow = await screen.findByTestId("messenger-search-user-u1");
      fireEvent.click(userRow);

      await waitFor(() => expect(createConversation).toHaveBeenCalledWith("u1"));
      expect(mockNavigate).toHaveBeenCalledWith("/messages?conversation=conv-new");
      expect(mockNavigate).not.toHaveBeenCalledWith(expect.stringContaining("/profile/"));
    });

    it("on /messages, submitting a username searches and opens its chat directly", async () => {
      mockLocation.pathname = "/messages";
      mockSearchGlobal.mockResolvedValue({
        users: [{ id: "u2", username: "bob", display_name: "Bob" }],
        boards: [],
        threads: [],
        posts: [],
        wall_posts: [],
      });
      const createConversation = vi.fn().mockResolvedValue("conv-bob");
      useMessengerStore.setState({ createConversation });
      renderLayout();

      fireEvent.click(screen.getByTestId("mobile-search-toggle"));
      const input = (await screen.findAllByPlaceholderText("Поиск: чат, @юзер, заметки..."))[0];
      fireEvent.change(input, { target: { value: "@bob" } });
      fireEvent.submit(input.closest("form")!);

      await waitFor(() => expect(createConversation).toHaveBeenCalledWith("u2"));
      expect(mockNavigate).toHaveBeenCalledWith("/messages?conversation=conv-bob");
      expect(mockNavigate).not.toHaveBeenCalledWith(expect.stringContaining("/profile/"));
    });
  });

  describe("audio player", () => {
    function makeAudioInstance() {
      return {
        paused: true,
        ended: false,
        muted: false,
        currentTime: 0,
        duration: 100,
        volume: 0.8,
        play: vi.fn().mockResolvedValue(undefined),
        pause: vi.fn(),
        // AppLayout requires a truthy media element to treat the instance as playable
        media: {},
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        on: vi.fn(),
      };
    }

    it("shows the now-playing bar when a track starts", async () => {
      renderLayout();
      const instance = makeAudioInstance();
      fireEvent(window, new CustomEvent("global-audio-play", {
        detail: { playerId: "p1", title: "Мой трек", src: "/audio.mp3", instance },
      }));
      // Title appears both in the bar and in the playlist tooltip
      expect(screen.getAllByText("Мой трек").length).toBeGreaterThanOrEqual(1);
      expect(screen.getByLabelText("Пауза/Воспроизведение")).toBeInTheDocument();
    });

    it("toggles play/pause from the player bar", async () => {
      renderLayout();
      // Playing instance → toggle should pause it
      const instance = { ...makeAudioInstance(), paused: false };
      fireEvent(window, new CustomEvent("global-audio-play", {
        detail: { playerId: "p1", title: "Трек", src: "/a.mp3", instance },
      }));
      fireEvent.click(screen.getByLabelText("Пауза/Воспроизведение"));
      expect(instance.pause).toHaveBeenCalled();
    });

    it("closes the player and stores the hidden state", async () => {
      renderLayout();
      const instance = makeAudioInstance();
      fireEvent(window, new CustomEvent("global-audio-play", {
        detail: { playerId: "p1", title: "Трек", src: "/a.mp3", instance },
      }));
      fireEvent.click(screen.getByLabelText("Закрыть плеер"));
      expect(screen.queryByText("Трек")).not.toBeInTheDocument();
      expect(localStorage.getItem("nowPlayingHidden")).toBe("true");
    });

    it("restores the last track from localStorage on mount", async () => {
      localStorage.setItem("audio-last", JSON.stringify({
        id: "p9",
        title: "Восстановленный",
        src: "/restored.mp3",
        volume: 0.5,
        position: 30,
      }));
      renderLayout();
      await waitFor(() => {
        expect(screen.getAllByText("Восстановленный").length).toBeGreaterThanOrEqual(1);
      });
    });
  });

  describe("header hide/show on scroll", () => {
    // Drive the captured useMotionValueEvent handler directly.
    function scrollTo(latest: number, previous: number) {
      (globalThis as any).__scrollPrevious = previous;
      const handler = (globalThis as any).__scrollHandler;
      act(() => handler(latest));
    }

    let origInnerHeight = 0;

    beforeEach(() => {
      origInnerHeight = window.innerHeight;
      Object.defineProperty(document.documentElement, "scrollHeight", { value: 3000, configurable: true });
      window.innerHeight = 800;
      // These tests exercise the auto-hide mode; the default is "fixed".
      localStorage.setItem("header-behavior", "auto-hide");
      renderLayout();
      mockAnimate.mockClear();
    });

    afterEach(() => {
      delete (document.documentElement as any).scrollHeight;
      window.innerHeight = origInnerHeight;
    });

    it("hides the header when scrolling down past the threshold", () => {
      scrollTo(500, 0);
      expect(mockAnimate).toHaveBeenCalledWith(expect.anything(), 0, expect.anything());
    });

    it("shows the header again when scrolling up", () => {
      scrollTo(500, 0); // hide
      mockAnimate.mockClear();
      scrollTo(300, 500); // scroll up
      expect(mockAnimate).toHaveBeenCalledWith(expect.anything(), 1, expect.anything());
    });

    it("keeps the header visible at the top and within the first 120px", () => {
      scrollTo(4, 0); // at top — never hides
      expect(mockAnimate).not.toHaveBeenCalled();
      scrollTo(100, 4); // below the hide threshold
      expect(mockAnimate).not.toHaveBeenCalled();
    });

    it("does not animate the header near the page bottom", () => {
      scrollTo(2999, 0); // near bottom (maxScroll = 2200)
      expect(mockAnimate).not.toHaveBeenCalled();
    });
  });

  describe("fixed header behaviour", () => {
    function scrollTo(latest: number, previous: number) {
      (globalThis as any).__scrollPrevious = previous;
      const handler = (globalThis as any).__scrollHandler;
      act(() => handler(latest));
    }

    let origInnerHeight = 0;

    beforeEach(() => {
      origInnerHeight = window.innerHeight;
      Object.defineProperty(document.documentElement, "scrollHeight", { value: 3000, configurable: true });
      window.innerHeight = 800;
      // No stored preference → the default "fixed".
      renderLayout();
      mockAnimate.mockClear();
    });

    afterEach(() => {
      delete (document.documentElement as any).scrollHeight;
      window.innerHeight = origInnerHeight;
    });

    it("never hides the header on scroll-down by default", () => {
      scrollTo(500, 0);
      expect(mockAnimate).not.toHaveBeenCalled();
    });

    it("starts hiding after a live switch to auto-hide", () => {
      act(() => {
        localStorage.setItem("header-behavior", "auto-hide");
        window.dispatchEvent(new CustomEvent("gomo6:header-behavior"));
      });
      scrollTo(500, 0);
      expect(mockAnimate).toHaveBeenCalledWith(expect.anything(), 0, expect.anything());
    });
  });

  describe("messenger chrome", () => {
    it("leaves the messenger header in place as an underlay while the chat panel slides over it", async () => {
      mockLocation.pathname = "/messages";
      renderLayout();
      const header = screen.getByTestId("motion-header");
      expect(header).toHaveClass("is-messenger-header");
      expect(header).not.toHaveClass("is-chrome-hidden");
      mockAnimate.mockClear();

      document.body.classList.add("messenger-mobile-chat-active");
      fireEvent(window, new CustomEvent("gomo6:messenger-mobile-chat"));
      await waitFor(() => {
        // The panel (z 46) covers the header (z 35); the header itself keeps
        // its class and is never transform-animated/removed.
        expect(header).toHaveClass("is-messenger-header");
        expect(header).not.toHaveClass("is-chrome-hidden");
      });
      expect(mockAnimate).not.toHaveBeenCalledWith(expect.anything(), 0, expect.anything());

      document.body.classList.remove("messenger-mobile-chat-active");
      fireEvent(window, new CustomEvent("gomo6:messenger-mobile-chat"));
      await waitFor(() => {
        expect(header).toHaveClass("is-messenger-header");
      });
    });

    it("shows the header when messenger mobile chat is not active", () => {
      renderLayout();
      expect(screen.getByTestId("motion-header")).toBeInTheDocument();
    });

    it("still slides chrome-less app surfaces with the shared presence spring", async () => {
      renderLayout();
      document.body.classList.add("app-surface-active");
      fireEvent(window, new CustomEvent("gomo6:app-surface"));
      await waitFor(() => {
        expect(mockAnimate).toHaveBeenCalledWith(expect.anything(), 0, expect.anything());
      });
    });
  });
});
