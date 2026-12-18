import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import { describe, it, expect, beforeEach, vi, afterEach, beforeAll } from "vitest";
import { setProfileViewMode } from "@/lib/profileViewMode";

// ─── Mocks ───────────────────────────────────────────────────────────────────

const mockFrom = vi.fn();
const mockRpc = vi.fn();
const mockAuth = { getSession: vi.fn(), getUser: vi.fn(), onAuthStateChange: vi.fn(), signOut: vi.fn(), updateUser: vi.fn() };
const mockFetch: any = vi.fn((_url: string) =>
  Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [] }) })
);

vi.stubGlobal("fetch", mockFetch);

vi.mock("@/integrations/api/compat", () => ({
  api: { from: (...args: any[]) => mockFrom(...args), rpc: (...args: any[]) => mockRpc(...args), auth: mockAuth },
}));

vi.mock("@/utils/profileCustomization", () => ({ getProfileCustomization: () => Promise.resolve(null), parseCssToStyle: () => ({}) }));
vi.mock("@/utils/storage", () => ({ storageUrl: () => null, uploadFile: vi.fn() }));

// The route-data preloader module is mocked (importing it would hoist the
// api/compat factory before its mock variables exist). `warmProfilePageRow`
// reproduces the real facade through the global fetch stub, and `seed` lets a
// test emulate the preloader's handoff: a warmed row the page peeks
// synchronously on its first render.
const pd = vi.hoisted(() => {
  const seed = { current: null as any };
  const warmProfilePageRow = vi.fn(async (_viewerId: string | undefined, param: string) => {
    if (seed.current != null) return seed.current;
    const res = await fetch(`/api/v1/profiles?id=eq.${param}`);
    const json = await res.json();
    return json.data?.[0] ?? null;
  });
  const peekWarmedProfilePageRow = vi.fn(() => seed.current);
  return { seed, warmProfilePageRow, peekWarmedProfilePageRow };
});
vi.mock("@/routes/data/profileData", () => ({
  warmProfilePageRow: pd.warmProfilePageRow,
  peekWarmedProfilePageRow: pd.peekWarmedProfilePageRow,
}));
vi.mock("@/components/PentagramLoader", () => ({
  PentagramLoader: () => <div data-testid="pentagram-loader">Loading...</div>,
}));
vi.mock("@/components/ProcessedContent", () => ({
  ProcessedContent: ({ content }: { content: string }) => <span data-testid="processed-content">{content}</span>,
}));
vi.mock("@/components/UserBadge", () => ({ UserBadge: () => null }));
vi.mock("@/components/AdminBadge", () => ({ AdminBadge: () => null }));
vi.mock("@/components/NicknameEmoji", () => ({ NicknameEmoji: () => null }));
vi.mock("@/components/emoji/EmojiPanel", () => ({ EmojiPanel: () => null }));
vi.mock("@/components/ThreadCard", () => ({
  ThreadCard: ({ thread }: { thread: { id: string; title: string } }) => (
    <div data-testid="thread-card">{thread.title}</div>
  ),
}));
vi.mock("@/components/GomoRichEditor", () => ({ GomoRichEditor: () => null }));
const mockProfileWallProps: any[] = [];
vi.mock("@/components/ProfileWall", () => ({
  ProfileWall: (props: any) => {
    mockProfileWallProps.push(props);
    return <div data-testid="profile-wall">ProfileWall</div>;
  },
}));
vi.mock("@/components/AvatarCropper", () => ({ AvatarCropper: () => null }));
vi.mock("@/components/OnlineStatus", () => ({ OnlineStatus: () => null }));
vi.mock("@/components/NotificationBell", () => ({ NotificationBell: () => null }));
vi.mock("@/components/ChatIcon", () => ({ ChatIcon: () => null }));
vi.mock("@/components/MobileMenu", () => ({ MobileMenu: () => null }));
vi.mock("@/components/ProfileHoverCard", () => ({ ProfileHoverCard: () => null }));
vi.mock("@/components/HeaderUsername", () => ({ HeaderUsername: () => null }));

const mockNavigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useParams: () => ({ userId: "profile-user-1" }),
  };
});

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderWithProviders(ui: React.ReactElement) {
  return render(
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>{ui}</BrowserRouter>
    </QueryClientProvider>
  );
}

let ProfileComponent: any;

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("Profile", () => {
  beforeAll(async () => {
    const mod = await import("./Profile");
    ProfileComponent = mod.default;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockProfileWallProps.length = 0;
    localStorage.removeItem("profile-view-mode");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    pd.seed.current = null;
  });

  function setupOwnProfile() {
    const user = { id: "profile-user-1" };
    const session = { user, access_token: "token-abc" };
    mockAuth.getSession.mockResolvedValue({ data: { session }, error: null });
    mockAuth.getUser.mockResolvedValue({ data: { user }, error: null });
    mockAuth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } }, error: null });

    mockFetch.mockImplementation((url: string) => {
      if (url.includes("/api/v1/user_roles")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [] }) });
      }
      if (url.includes("/api/v1/user_achievements")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [] }) });
      }
      if (url.includes("/api/rpc/get_avatar_history")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [] }) });
      }
      if (url.includes("/api/v1/profiles")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            data: [{
              id: "profile-user-1", username: "testuser", bio: "Hello world",
              is_anonymous: false, thread_count: 5, post_count: 42,
              wall_post_count: 3, comment_count: 7, likes_received_count: 25,
              views_received_count: 1243,
              garma: 100, created_at: "2025-01-01T00:00:00Z",
              avatar_url: null, is_online: false, last_seen_at: null,
            }],
          }),
        });
      }
      if (url.includes("/api/v1/users/") && url.includes("/privacy")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            data: { show_last_seen: true, show_online_status: true, show_profile_wall: true, allow_wall_posts_from_others: true, wall_posts_policy: "everyone", show_threads_tab: true, show_profile_stats: false },
          }),
        });
      }
      if (url.includes("/api/rpc/get_user_likes_received_count")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: 15 }) });
      }
      if (url.includes("/api/rpc/get_user_thread_likes_received_count")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: 10 }) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [] }) });
    });

    mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          order: () => ({
            maybeSingle: () => Promise.resolve({ data: {}, error: null }),
            limit: () => Promise.resolve({ data: [], error: null }),
          }),
        }),
      }),
    });
    mockRpc.mockResolvedValue({ data: 0, error: null });
  }

  it("holds the header layout with a shaped skeleton while cold", async () => {
    // Cold (no warmed row, e.g. a deep link with no intent prefetch): the
    // first frame keeps the header geometry instead of bare background, so
    // the row fades in without reflow.
    mockAuth.getSession.mockReturnValue(new Promise(() => {}));
    mockAuth.getUser.mockReturnValue(new Promise(() => {}));
    mockAuth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } }, error: null });

    const { container } = renderWithProviders(<ProfileComponent />);
    expect(container.querySelector('[data-testid="profile-skeleton"]')).toBeInTheDocument();
  });

  it("renders username after profile loads", async () => {
    setupOwnProfile();
    renderWithProviders(<ProfileComponent />);

    await waitFor(() => {
      expect(screen.getByText("testuser")).toBeInTheDocument();
    });
  });

  it("paints the pre-warmed profile row on the very first render", () => {
    // Regression (iOS/PWA nav race): the page used to render an empty shell at
    // the router swap — page background only — and the content popped in a
    // later commit, un-animated, with the wall trailing after it. The route
    // preloader fills the same viewer-scoped key, so the first render must
    // paint the row instantly, before any async work lands.
    setupOwnProfile();
    pd.seed.current = {
      id: "profile-user-1", username: "testuser", bio: "", is_anonymous: false,
      thread_count: 0, post_count: 0, garma: 0,
      avatar_url: null, is_online: false, last_seen_at: null,
    };

    renderWithProviders(<ProfileComponent />);

    // Synchronous — no waitFor: no tick of async work may be needed.
    expect(screen.getByText("testuser")).toBeInTheDocument();
  });

  it("shows achievements tab with count", async () => {
    setupOwnProfile();
    renderWithProviders(<ProfileComponent />);

    await waitFor(() => {
      expect(screen.getByText(/Награды/)).toBeInTheDocument();
    });
  });

  it("shows threads when privacy allows, inside the «Всё» group row", async () => {
    setupOwnProfile();
    renderWithProviders(<ProfileComponent />);

    await waitFor(() => {
      expect(screen.getByText("testuser")).toBeInTheDocument();
    });

    // The feeds are collapsed into one group entry until it is tapped.
    expect(screen.queryByRole("button", { name: "Записи" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Всё/ }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Записи" })).toBeInTheDocument();
    });
  });

  it("offers «Всё» as the default landing tab that combines the owner's content", async () => {
    setupOwnProfile();
    renderWithProviders(<ProfileComponent />);

    await waitFor(() => {
      expect(screen.getByText("testuser")).toBeInTheDocument();
    });

    // The combined tab is offered and is the landing tab, so the wall body is
    // not mounted until the viewer explicitly asks for it.
    expect(screen.getByRole("button", { name: /Всё/ })).toBeInTheDocument();
    expect(screen.queryByTestId("profile-wall")).not.toBeInTheDocument();

    // «Стена» is not a bar tab any more — it lives in the group row.
    expect(screen.queryByRole("button", { name: "Стена" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Всё/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Стена" }));
    await waitFor(() => {
      expect(screen.getByTestId("profile-wall")).toBeInTheDocument();
    });
  });

  it("keeps the stats row parked while the profile redesign is in progress", async () => {
    setupOwnProfile();
    renderWithProviders(<ProfileComponent />);

    await waitFor(() => {
      expect(screen.getByText("testuser")).toBeInTheDocument();
    });
    // SHOW_PROFILE_STATS_ROW is off in Profile.tsx: the counters row will return
    // in a different place. Flip that flag and this expectation together.
    expect(screen.queryByText("Просмотры")).not.toBeInTheDocument();
    expect(screen.queryByText("1,2К")).not.toBeInTheDocument();
  });

  it("renders bio content", async () => {
    setupOwnProfile();
    renderWithProviders(<ProfileComponent />);

    await waitFor(() => {
      const contents = screen.getAllByTestId("processed-content");
      expect(contents.length).toBeGreaterThanOrEqual(1);
    });
  });

  // ─── Private profile viewed by a non-friend ─────────────────────────────────

  function setupForeignPrivateProfile(privacyOverrides: Record<string, unknown> = {}) {
    const user = { id: "viewer-user" };
    const session = { user, access_token: "token-abc" };
    mockAuth.getSession.mockResolvedValue({ data: { session }, error: null });
    mockAuth.getUser.mockResolvedValue({ data: { user }, error: null });
    mockAuth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } }, error: null });

    const privacyData = {
      show_last_seen: true, show_online_status: true, show_profile_wall: true,
      allow_wall_posts_from_others: true, show_threads_tab: true,
      show_profile_stats: false,
      private_profile: true,
      private_hide_avatar: false,
      private_hide_wall: false,
      private_hide_threads: true,
      private_hide_stats: false,
      private_hide_friends: true,
      private_hide_gifts: true,
      private_hide_achievements: true,
      ...privacyOverrides,
    };

    mockFetch.mockImplementation((url: string) => {
      if (url.includes("/api/v1/user_roles") || url.includes("/api/v1/user_achievements")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [] }) });
      }
      if (url.includes("/api/rpc/get_avatar_history")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [] }) });
      }
      if (url.includes("/api/v1/profiles")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            data: [{
              id: "profile-user-1", username: "privateuser", bio: "Secret bio",
              is_anonymous: false, thread_count: 0, post_count: 0,
              wall_post_count: 0, comment_count: 0, likes_received_count: 0,
              garma: 0, created_at: "2025-01-01T00:00:00Z",
              avatar_url: null, is_online: false, last_seen_at: null,
            }],
          }),
        });
      }
      if (url.includes("/api/v1/users/") && url.includes("/privacy")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: privacyData }) });
      }
      if (url.includes("/api/v1/friends/status/")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: { status: "none" } }) });
      }
      if (url.includes("/api/v1/user_gifts")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ count: 0 }) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [] }) });
    });

    mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          order: () => ({
            maybeSingle: () => Promise.resolve({ data: {}, error: null }),
            limit: () => Promise.resolve({ data: [], error: null }),
          }),
        }),
      }),
    });
    mockRpc.mockResolvedValue({ data: 0, error: null });
  }

  // ─── Erased profile (the owner blocked the viewer) ─────────────────────────

  function setupErasedProfile() {
    const user = { id: "viewer-user" };
    const session = { user, access_token: "token-abc" };
    mockAuth.getSession.mockResolvedValue({ data: { session }, error: null });
    mockAuth.getUser.mockResolvedValue({ data: { user }, error: null });
    mockAuth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } }, error: null });

    const oldSeen = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    mockFetch.mockImplementation((url: string) => {
      if (url.includes("/api/v1/profiles")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            data: [{
              id: "profile-user-1", username: "eraseduser", display_name: "Erased",
              bio: null, is_anonymous: false, thread_count: null, post_count: null,
              wall_post_count: null, comment_count: null, likes_received_count: null,
              garma: null, created_at: "2025-01-01T00:00:00Z",
              avatar_url: null, is_online: false, last_seen: oldSeen,
              content_hidden: true, blocked_by_me: false,
            }],
          }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [] }) });
    });
    mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          order: () => ({
            maybeSingle: () => Promise.resolve({ data: {}, error: null }),
            limit: () => Promise.resolve({ data: [], error: null }),
          }),
        }),
      }),
    });
    mockRpc.mockResolvedValue({ data: 0, error: null });
  }

  it("renders the erased profile shell and no content for a blocked viewer", async () => {
    setupErasedProfile();
    renderWithProviders(<ProfileComponent />);

    await waitFor(() => {
      expect(screen.getByText("Пока что тут ничего нет")).toBeInTheDocument();
    });
    // Identity survives, presence reads «был(а) давно», nothing else renders.
    expect(screen.getByText(/@eraseduser/)).toBeInTheDocument();
    expect(screen.getByText(/был\(а\) давно/)).toBeInTheDocument();
    expect(screen.queryByTestId("profile-wall")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Записи" })).not.toBeInTheDocument();
    expect(screen.queryByText("Награды")).not.toBeInTheDocument();
  });

  it("fetches the owner's visibility flags from the public privacy endpoint for a foreign profile", async () => {
    setupForeignPrivateProfile({ private_hide_wall: true });
    renderWithProviders(<ProfileComponent />);

    // The wall tab renders once the friendship/privacy check resolves.
    await waitFor(() => {
      expect(screen.getByText("Стена")).toBeInTheDocument();
    });

    const privacyCalls = mockFetch.mock.calls.filter(([url]: [string]) =>
      url.includes("/api/v1/users/") && url.includes("/privacy")
    );
    expect(privacyCalls.length).toBeGreaterThan(0);
    // The old viewer-scoped endpoint must NOT be used for a foreign profile.
    const scopedCalls = mockFetch.mock.calls.filter(([url]: [string]) =>
      url.includes("/api/v1/privacy_settings")
    );
    expect(scopedCalls.length).toBe(0);
  });

  it("keeps the wall tab (with a private notice) and hides sections per privacy settings for a non-friend on a private profile", async () => {
    setupForeignPrivateProfile({ private_hide_wall: true });
    renderWithProviders(<ProfileComponent />);

    // The wall tab appears once the friendship/privacy check resolves; the
    // wall notice below explains why the wall is hidden for non-friends.
    await waitFor(() => {
      expect(screen.getByText("Стена")).toBeInTheDocument();
    });

    // The wall tab stays and is the default landing tab; ProfileWall gets told
    // the wall is hidden (server-side) so it renders the private notice.
    expect(screen.getByText("Стена")).toBeInTheDocument();
    await waitFor(() => {
      expect(mockProfileWallProps.length).toBeGreaterThan(0);
      const props = mockProfileWallProps[mockProfileWallProps.length - 1];
      expect(props.wallHidden).toBe(true);
      expect(props.privateProfile).toBe(true);
    });

    // Everything hidden by the owner's settings disappears entirely: no
    // achievements, threads, gifts or friends tabs for this viewer.
    expect(screen.queryByText(/Достижения/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Записи" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Подарки/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Люди/)).not.toBeInTheDocument();
    // Neither threads nor wall content are visible, so «Всё» must not offer an
    // empty stream.
    expect(screen.queryByRole("button", { name: "Всё" })).not.toBeInTheDocument();
  });

  it("opens the album row from the wall tab chevron and shows album chips", async () => {
    setupOwnProfile();
    // Serve one album for the wall owner.
    const orig = mockFetch.getMockImplementation();
    mockFetch.mockImplementation((url: string) => {
      if (url.includes("/api/v1/profile_albums")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            data: [{
              id: "album-1",
              user_id: "profile-user-1",
              name: "Лучшее",
              post_count: 2,
              created_at: "2025-01-01T00:00:00Z",
              updated_at: "2025-01-01T00:00:00Z",
            }],
          }),
        });
      }
      return orig!(url);
    });

    renderWithProviders(<ProfileComponent />);
    await waitFor(() => {
      expect(screen.getByText("testuser")).toBeInTheDocument();
    });

    // «Всё» is the default landing tab now, so open the group row and pick
    // «Стена» first — albums hang off the wall section.
    fireEvent.click(screen.getByRole("button", { name: /Всё/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Стена" }));

    // The «Альбомы» chip (own profile, wall section) reveals the album row.
    const chevron = await screen.findByTitle("Альбомы");
    fireEvent.click(chevron);

    expect(screen.getByText("Все")).toBeInTheDocument();
    expect(screen.getByText("Лучшее")).toBeInTheDocument();
  });

  it("shows the subscription tab when the owner keeps it visible on a private profile", async () => {
    // Override privacy: lists NOT hidden → the tab must appear.
    setupForeignPrivateProfile({ private_hide_friends: false, private_hide_wall: true });

    renderWithProviders(<ProfileComponent />);

    await waitFor(() => {
      expect(screen.getByText("Стена")).toBeInTheDocument();
    });

    // Lists not hidden → the «Люди» tab shows (it hosts both lists).
    expect(screen.getByText("Стена")).toBeInTheDocument();
    expect(screen.getByText(/^Люди/)).toBeInTheDocument();
    // The subscriptions list is reachable only through the in-panel toggle, so
    // its label is not rendered while the tab is closed.
    expect(screen.queryByText(/^Подписки/)).not.toBeInTheDocument();
    // Hidden sections stay hidden.
    expect(screen.queryByText(/Достижения/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Подарки/)).not.toBeInTheDocument();
  });

  // The stats row is parked (SHOW_PROFILE_STATS_ROW = false in Profile.tsx), so
  // the «missing flag means visible» regression cannot be observed in the DOM
  // right now. Re-enable this test together with the row.
  it.skip("shows the stats block on a foreign public profile when the owner never set the flag", async () => {
    setupForeignPrivateProfile({
      private_profile: false,
      show_profile_stats: undefined,
    });

    renderWithProviders(<ProfileComponent />);

    await waitFor(() => {
      expect(screen.getByText("Просмотры")).toBeInTheDocument();
    });
  });

  it("hides avatar and stats on a foreign public profile with hide toggles for a non-friend", async () => {
    // Production case: public profile, private_hide_avatar + private_hide_stats,
    // viewer is a non-friend. The server strips avatar_url and the counters, and
    // the page must hide the sections instead of rendering a placeholder and
    // zeros (the old code only gated sections on private profiles).
    setupForeignPrivateProfile({
      private_profile: false,
      show_profile_stats: true,
      private_hide_avatar: true,
      private_hide_stats: true,
    });

    renderWithProviders(<ProfileComponent />);

    await waitFor(() => {
      expect(screen.getByText("privateuser")).toBeInTheDocument();
    });

    // No stats row at all — neither counters nor labels.
    expect(screen.queryByText("Просмотры")).not.toBeInTheDocument();
    expect(screen.queryByText("Лайков")).not.toBeInTheDocument();
    expect(screen.queryByText("Записей/комментариев")).not.toBeInTheDocument();
    // No avatar element in the header (nothing else on this page renders one).
    expect(document.querySelectorAll(".user-avatar")).toHaveLength(0);
  });

  // ─── Forum layout (Settings-driven) ─────────────────────────────────────────

  it("renders no in-page mode controls — the mode comes from Settings only", async () => {
    setupOwnProfile();
    renderWithProviders(<ProfileComponent />);

    await waitFor(() => {
      expect(screen.getByText("testuser")).toBeInTheDocument();
    });

    // No edge strips and no expand/collapse controls anywhere on the profile:
    // «Вид профилей по умолчанию» in Settings is the single way to switch.
    expect(document.querySelectorAll("[data-forum-edge]")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Развернуть в форумный режим" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Свернуть в режим соцсети" })).toBeNull();
  });

  it("opens the forum layout from the Settings preference and follows a change live", async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: /min-width:\s*1024px/.test(query),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;

    try {
      setupOwnProfile();
      renderWithProviders(<ProfileComponent />);

      await waitFor(() => {
        expect(screen.getByText("testuser")).toBeInTheDocument();
      });

      // Settings applied while the profile is open (the header switch writes the
      // preference and broadcasts) — the profile follows without a reload.
      act(() => {
        setProfileViewMode("forum");
      });
      expect(await screen.findByTestId("forum-profile-panel")).toBeInTheDocument();
      // Still no in-page controls in the forum layout.
      expect(document.querySelectorAll("[data-forum-edge]")).toHaveLength(0);

      act(() => {
        setProfileViewMode("social");
      });
      await waitFor(() => {
        expect(screen.queryByTestId("forum-profile-panel")).not.toBeInTheDocument();
      });
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("opens already unfolded when the default profile view is forum (desktop)", async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: /min-width:\s*1024px/.test(query),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    localStorage.setItem("profile-view-mode", "forum");

    try {
      setupOwnProfile();
      renderWithProviders(<ProfileComponent />);

      await waitFor(() => {
        expect(screen.getByText("testuser")).toBeInTheDocument();
      });

      // The side panel is already there — the preference alone decides it.
      expect(await screen.findByTestId("forum-profile-panel")).toBeInTheDocument();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
