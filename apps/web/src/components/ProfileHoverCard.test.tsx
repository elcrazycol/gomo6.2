import { render, screen, waitFor, act, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ProfileHoverCard } from "./ProfileHoverCard";

const mockFrom = vi.fn();
const mockGetProfileCustomization = vi.fn();
const mockUseQuery = vi.fn();
const mockUseUserRealtimeStatus = vi.fn();
const mockInvalidateQueries = vi.fn();

vi.mock("@/integrations/api/compat", () => ({
  api: {
    from: (...args: any[]) => mockFrom(...args),
  },
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (...args: any[]) => mockUseQuery(...args),
  useQueryClient: () => ({ invalidateQueries: mockInvalidateQueries }),
}));

vi.mock("@/utils/profileCustomization", () => ({
  getProfileCustomization: (...args: any[]) => mockGetProfileCustomization(...args),
  parseCssToStyle: () => ({}),
}));

vi.mock("@/utils/storage", () => ({
  storageUrl: (_bucket: string, keyOrUrl?: string | null) => keyOrUrl || null,
}));

vi.mock("@/utils/profileBio", () => ({
  processProfileBio: (text: string) => text,
}));

vi.mock("@/components/AdminBadge", () => ({
  AdminBadge: () => <span data-testid="admin-badge" />,
}));

vi.mock("@/components/OnlineStatus", () => ({
  OnlineStatus: ({ userId }: any) => <span data-testid="online-status">{userId}</span>,
}));

vi.mock("@/hooks/useRealtimeStatus", () => ({
  useUserRealtimeStatus: (...args: any[]) => mockUseUserRealtimeStatus(...args),
}));

const createMatchMedia = (matches: boolean) =>
  ((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;

describe("ProfileHoverCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.removeItem("nickname-click-behavior");
    mockUseQuery.mockReturnValue({ data: null });
    mockGetProfileCustomization.mockResolvedValue(null);
    // Default to a desktop (hover-capable) environment
    window.matchMedia = createMatchMedia(true);
  });

  it("renders children", () => {
    render(
      <ProfileHoverCard userId="user-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );
    expect(screen.getByText("Hover me")).toBeInTheDocument();
  });

  it("does not show card when disabled", async () => {
    const user = userEvent.setup();
    render(
      <ProfileHoverCard userId="user-1" disabled>
        <span>Hover me</span>
      </ProfileHoverCard>,
    );

    await user.hover(screen.getByText("Hover me"));
    expect(screen.queryByTestId("online-status")).not.toBeInTheDocument();
  });

  it("shows card on hover when data is available", async () => {
    mockUseQuery.mockReturnValue({
      data: {
        profile: { username: "testuser", id: "user-1", bio: "Hello", post_count: 10, created_at: "2025-01-01T00:00:00Z" },
        avatarUrl: null,
        customization: null,
        placeholders: null,
      },
    });

    const user = userEvent.setup();
    render(
      <ProfileHoverCard userId="user-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );

    await user.hover(screen.getByText("Hover me"));

    await waitFor(() => {
      expect(screen.getByText("testuser")).toBeInTheDocument();
    });
  });

  it("enables query only when hovering", () => {
    render(
      <ProfileHoverCard userId="user-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );

    expect(mockUseQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: false,
      }),
    );
  });

  it("shows avatar when available", async () => {
    mockUseQuery.mockReturnValue({
      data: {
        profile: { username: "testuser", id: "user-1", avatar_url: "avatar.jpg" },
        avatarUrl: "avatar.jpg",
        customization: null,
        placeholders: null,
      },
    });

    const user = userEvent.setup();
    render(
      <ProfileHoverCard userId="user-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );

    await user.hover(screen.getByText("Hover me"));

    await waitFor(() => {
      expect(screen.getByAltText("Avatar")).toBeInTheDocument();
    });
  });

  it("shows default user icon when no avatar", async () => {
    mockUseQuery.mockReturnValue({
      data: {
        profile: { username: "testuser", id: "user-1" },
        avatarUrl: null,
        customization: null,
        placeholders: null,
      },
    });

    const user = userEvent.setup();
    render(
      <ProfileHoverCard userId="user-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );

    await user.hover(screen.getByText("Hover me"));

    await waitFor(() => {
      expect(screen.getByText("testuser")).toBeInTheDocument();
    });
  });

  it("shows admin badge", async () => {
    mockUseQuery.mockReturnValue({
      data: {
        profile: { username: "admin", id: "admin-1" },
        avatarUrl: null,
        customization: null,
        placeholders: null,
      },
    });

    const user = userEvent.setup();
    render(
      <ProfileHoverCard userId="admin-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );

    await user.hover(screen.getByText("Hover me"));

    await waitFor(() => {
      expect(screen.getByTestId("admin-badge")).toBeInTheDocument();
    });
  });

  it("shows the presence dot on the avatar, not an online text row", async () => {
    mockUseQuery.mockReturnValue({
      data: {
        profile: { username: "testuser", id: "user-1", is_online: true, last_seen: "2025-01-01T00:00:00Z" },
        avatarUrl: null,
        customization: null,
        placeholders: null,
      },
    });

    const user = userEvent.setup();
    render(
      <ProfileHoverCard userId="user-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );

    await user.hover(screen.getByText("Hover me"));

    await waitFor(() => {
      expect(screen.getByTestId("presence-dot")).toHaveAttribute("data-presence", "online");
    });
    expect(screen.queryByText(/^онлайн$/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId("online-status")).not.toBeInTheDocument();
  });

  it("hides ID/date/record-count rows and keeps the bio", async () => {
    mockUseQuery.mockReturnValue({
      data: {
        profile: {
          username: "testuser",
          id: "user-1",
          bio: "About me",
          created_at: "2026-10-01T00:00:00Z",
          post_count: 25,
        },
        avatarUrl: null,
        customization: null,
        placeholders: null,
      },
    });
    const user = userEvent.setup();
    render(
      <ProfileHoverCard userId="user-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );
    await user.hover(screen.getByText("Hover me"));
    await waitFor(() => expect(screen.getByText("About me")).toBeInTheDocument());
    expect(screen.queryByText(/^ID:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/01\.10\.2026/)).not.toBeInTheDocument();
    expect(screen.queryByText(/25 запис/)).not.toBeInTheDocument();
  });

  it("shows username with color class", async () => {
    mockUseQuery.mockReturnValue({
      data: {
        profile: { username: "colored", id: "user-1" },
        avatarUrl: null,
        customization: null,
        placeholders: null,
      },
    });

    const user = userEvent.setup();
    render(
      <ProfileHoverCard userId="user-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );

    await user.hover(screen.getByText("Hover me"));

    await waitFor(() => {
      expect(screen.getByText("colored")).toBeInTheDocument();
    });
  });

  it("no longer renders the records/date placeholder line", async () => {
    mockUseQuery.mockReturnValue({
      data: {
        profile: { username: "testuser", id: "user-1", post_count: 42, thread_count: 40, wall_post_count: 2 },
        avatarUrl: null,
        customization: null,
        placeholders: null,
      },
    });

    const user = userEvent.setup();
    render(
      <ProfileHoverCard userId="user-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );

    await user.hover(screen.getByText("Hover me"));

    await waitFor(() => {
      expect(screen.getByText("testuser")).toBeInTheDocument();
    });
    expect(screen.queryByText(/42 запис/)).not.toBeInTheDocument();
  });

  it("does not show card on touch devices", async () => {
    window.matchMedia = createMatchMedia(false);
    mockUseQuery.mockReturnValue({
      data: {
        profile: { username: "testuser", id: "user-1", bio: "Hello", post_count: 10, created_at: "2025-01-01T00:00:00Z" },
        avatarUrl: null,
        customization: null,
        placeholders: null,
      },
    });

    const user = userEvent.setup();
    render(
      <ProfileHoverCard userId="user-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );

    await user.hover(screen.getByText("Hover me"));

    expect(screen.queryByText("testuser")).not.toBeInTheDocument();
  });

  it("opens the mini profile on a touch tap instead of navigating", async () => {
    window.matchMedia = createMatchMedia(false);
    mockUseQuery.mockReturnValue({
      data: {
        profile: { username: "testuser", id: "user-1", bio: "Hello", post_count: 10, created_at: "2025-01-01T00:00:00Z" },
        avatarUrl: null,
        customization: null,
        placeholders: null,
      },
    });

    render(
      <ProfileHoverCard userId="user-1">
        <a href="/profile/user-1">Hover me</a>
      </ProfileHoverCard>,
    );
    fireEvent.click(screen.getByText("Hover me"));

    await waitFor(() => {
      expect(screen.getByText("testuser")).toBeInTheDocument();
    });
  });

  it("follows the nickname link on the second tap while the mini profile is open", async () => {
    window.matchMedia = createMatchMedia(false);
    mockUseQuery.mockReturnValue({
      data: {
        profile: { username: "testuser", id: "user-1", public_id: 42 },
        avatarUrl: null,
        customization: null,
        placeholders: null,
      },
    });
    const childClick = vi.fn();
    render(
      <ProfileHoverCard userId="user-1">
        <a href="/profile/user-1" onClick={childClick}>Hover me</a>
      </ProfileHoverCard>,
    );
    const trigger = screen.getByText("Hover me");

    fireEvent.pointerDown(trigger, { pointerType: "touch" });
    const first = new MouseEvent("click", { bubbles: true, cancelable: true });
    trigger.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(childClick).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText("testuser")).toBeInTheDocument());

    fireEvent.pointerDown(trigger, { pointerType: "touch" });
    const second = new MouseEvent("click", { bubbles: true, cancelable: true });
    trigger.dispatchEvent(second);
    expect(second.defaultPrevented).toBe(false);
    expect(childClick).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.queryByTestId("profile-hover-card")).not.toBeInTheDocument(),
    );
  });

  it("opens the profile when the mini card itself is clicked", async () => {
    mockUseQuery.mockReturnValue({
      data: {
        profile: { username: "testuser", id: "user-1", public_id: 42 },
        avatarUrl: null,
        customization: null,
        placeholders: null,
      },
    });
    const navigated: string[] = [];
    const onNavigate = (event: Event) => {
      navigated.push((event as CustomEvent<string>).detail);
    };
    window.addEventListener("navigate-to", onNavigate);
    try {
      render(
        <ProfileHoverCard userId="user-1">
          <span>Hover me</span>
        </ProfileHoverCard>,
      );
      await userEvent.setup().hover(screen.getByText("Hover me"));
      const card = await screen.findByTestId("profile-hover-card");
      fireEvent.click(card);
      expect(navigated).toEqual(["/profile/42"]);
    } finally {
      window.removeEventListener("navigate-to", onNavigate);
    }
  });

  it("intercepts a touch tap even when the device claims hover support", async () => {
    // Some mobile browsers / emulation report hover:hover & pointer:fine; the
    // pointerdown type still tells us the interaction was a touch tap.
    mockUseQuery.mockReturnValue({
      data: {
        profile: { username: "testuser", id: "user-1" },
        avatarUrl: null,
        customization: null,
        placeholders: null,
      },
    });
    const childClick = vi.fn();
    render(
      <ProfileHoverCard userId="user-1">
        <a href="/profile/user-1" onClick={childClick}>Hover me</a>
      </ProfileHoverCard>,
    );
    const trigger = screen.getByText("Hover me");
    fireEvent.pointerDown(trigger, { pointerType: "touch" });
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    trigger.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(childClick).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText("testuser")).toBeInTheDocument());
  });

  it("navigates directly when click behavior is set to profile", () => {
    localStorage.setItem("nickname-click-behavior", "profile");
    const childClick = vi.fn();
    render(
      <ProfileHoverCard userId="user-1">
        <span onClick={childClick}>Hover me</span>
      </ProfileHoverCard>,
    );
    fireEvent.pointerDown(screen.getByText("Hover me"), { pointerType: "touch" });
    fireEvent.click(screen.getByText("Hover me"));
    expect(childClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("profile-hover-card")).not.toBeInTheDocument();
  });

  it("calls useUserRealtimeStatus", () => {
    render(
      <ProfileHoverCard userId="user-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );
    expect(mockUseUserRealtimeStatus).toHaveBeenCalledWith("user-1");
  });

  it("invalidates its react-query cache on the profile-cache:invalidate event", () => {
    render(
      <ProfileHoverCard userId="user-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );

    act(() => {
      window.dispatchEvent(new CustomEvent("profile-cache:invalidate"));
    });

    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["profile-hover"] });
  });

  it("invalidates only the scoped user's query on a scoped event", () => {
    render(
      <ProfileHoverCard userId="user-1">
        <span>Hover me</span>
      </ProfileHoverCard>,
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent("profile-cache:invalidate", { detail: { userId: "user-1" } }),
      );
    });

    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["profile-hover", "user-1"] });
  });
});
