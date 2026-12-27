import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProfileHeader } from "./ProfileHeader";
import type { Profile } from "./types";

vi.mock("@/components/AdminBadge", () => ({ AdminBadge: () => null }));
vi.mock("@/stores/friendsStore", () => {
  const relationship = { following: false, followsYou: false, friendship: "none", requestId: null };
  const state = {
    relationshipMap: {},
    socialCounts: {},
    fetchSocialCounts: () => Promise.resolve(),
    follow: () => Promise.resolve(),
    unfollow: () => Promise.resolve(),
    sendFriendRequest: () => Promise.resolve(),
    acceptFriendRequest: () => Promise.resolve(),
    rejectFriendRequest: () => Promise.resolve(),
    cancelFriendRequest: () => Promise.resolve(),
    removeFriend: () => Promise.resolve(),
    checkStatus: () => Promise.resolve(relationship),
  };
  return {
    useFriendsStore: (selector?: (s: Record<string, unknown>) => unknown) =>
      selector ? selector(state) : state,
  };
});
vi.mock("@/components/NicknameEmoji", () => ({ NicknameEmoji: () => null }));
vi.mock("@/components/OnlineStatus", () => ({ OnlineStatus: () => null }));
vi.mock("@/components/UserAvatar", () => ({ UserAvatar: () => null }));
vi.mock("@/components/AvatarUploadProgress", () => ({ AvatarUploadProgress: () => null }));
vi.mock("@/components/emoji/EmojiPanel", () => ({ EmojiPanel: ({ children }: { children?: React.ReactNode }) => <>{children}</> }));

const baseProfile: Profile = {
  id: "u1",
  username: "demo",
  display_name: "Демо Аккаунт",
  bio: null,
  is_anonymous: false,
  thread_count: 0,
  post_count: 0,
  wall_post_count: 0,
  comment_count: 0,
  likes_received_count: 0,
  views_received_count: 0,
  aura: 0,
  drops: 0,
  created_at: "2026-01-01T00:00:00Z",
};

type HeaderProps = React.ComponentProps<typeof ProfileHeader>;

function renderHeader(overrides: Partial<HeaderProps> = {}) {
  const props: HeaderProps = {
    profile: baseProfile,
    isOwnProfile: true,
    isEditing: false,
    avatarVisible: true,
    avatarUrl: null,
    avatarUploading: false,
    avatarUploadPercent: 0,
    isAvatarDragging: false,
    avatarDragHandlers: {} as HeaderProps["avatarDragHandlers"],
    newDisplayName: "",
    onNewDisplayNameChange: vi.fn(),
    customization: null,
    nicknameEmojiId: null,
    showOnlineStatus: false,
    currentUser: { id: "u1" },
    onAvatarClick: vi.fn(),
    onAvatarUpload: vi.fn(),
    onNicknameEmojiSelect: vi.fn(),
    onNicknameEmojiRemove: vi.fn(),
    onUsernameClick: vi.fn(),
    onOpenMessages: vi.fn(),
    ...overrides,
  };
  return render(<ProfileHeader {...props} />);
}

const name = () => document.querySelector("h1") as HTMLElement;
const usernameButton = () =>
  Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "@demo") as HTMLButtonElement;

describe("ProfileHeader nickname", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("applies the owner's nickname CSS to the display name", () => {
    renderHeader({
      customization: { username_css: "color: rgb(255, 45, 149)", background_url: null },
    });

    expect(name().style.color).toBe("rgb(255, 45, 149)");
  });

  // A white text-shadow used to be layered on the name whenever the profile had
  // a banner, to keep it readable over the image. With a gradient nickname
  // (background-clip: text + -webkit-text-fill-color: transparent) that blur is
  // painted ON TOP of the glyphs, so every gradient nickname rendered washed
  // out. Legibility now comes from a scrim on the banner itself.
  it("never paints a halo over the display name", () => {
    renderHeader({
      customization: {
        username_css:
          "background: linear-gradient(90deg, #667eea, #764ba2); -webkit-background-clip: text; -webkit-text-fill-color: transparent",
        background_url: null,
      },
    });

    expect(name().style.textShadow).toBe("");
    expect(getComputedStyle(name()).textShadow).toBe("");
    expect(name().getAttribute("style") ?? "").not.toContain("text-shadow");
  });

  it("renders profile pronouns next to the username when set", () => {
    renderHeader({ profile: { ...baseProfile, pronouns: "он/его" } });
    expect(screen.getByTestId("profile-pronouns")).toHaveTextContent("он/его");
  });

  it("never paints a halo over the @username either", () => {
    renderHeader();

    expect(usernameButton().className).not.toContain("text-shadow");
  });

  it("keeps the halo guard meaningful in jsdom", () => {
    // Positive control for the assertions above: jsdom does round-trip
    // text-shadow, so `.not.toContain("text-shadow")` cannot pass vacuously.
    const el = document.createElement("div");
    el.style.textShadow = "0 1px 3px rgba(255,255,255,0.75)";
    expect(el.style.textShadow).not.toBe("");
  });

  it("falls back to the username when the display name is blank", () => {
    renderHeader({ profile: { ...baseProfile, display_name: "   " } });

    expect(name().textContent).toBe("demo");
  });

  it("renders flair directly underneath @username and above foreign profile actions", () => {
    renderHeader({
      profile: { ...baseProfile, flair: "главный постиронист" },
      isOwnProfile: false,
      currentUser: { id: "u2" },
    });

    const handle = usernameButton();
    const flair = screen.getByTestId("profile-flair");
    const writeBtn = screen.getByRole("button", { name: "Написать" });

    expect(flair).toHaveTextContent("главный постиронист");
    expect(handle.compareDocumentPosition(flair) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(flair.compareDocumentPosition(writeBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("omits flair when null and previews flairDraft live while editing", () => {
    const { rerender } = render(
      <ProfileHeader
        profile={{ ...baseProfile, flair: null }}
        isOwnProfile
        isEditing={false}
        avatarVisible
        avatarUrl={null}
        avatarUploading={false}
        avatarUploadPercent={0}
        isAvatarDragging={false}
        avatarDragHandlers={{} as HeaderProps["avatarDragHandlers"]}
        newDisplayName=""
        onNewDisplayNameChange={vi.fn()}
        customization={null}
        nicknameEmojiId={null}
        showOnlineStatus={false}
        currentUser={{ id: "u1" }}
        onAvatarClick={vi.fn()}
        onAvatarUpload={vi.fn()}
        onNicknameEmojiSelect={vi.fn()}
        onNicknameEmojiRemove={vi.fn()}
        onUsernameClick={vi.fn()}
        onOpenMessages={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("profile-flair")).not.toBeInTheDocument();

    rerender(
      <ProfileHeader
        profile={{ ...baseProfile, flair: null }}
        isOwnProfile
        isEditing
        flairDraft="живой предпросмотр"
        avatarVisible
        avatarUrl={null}
        avatarUploading={false}
        avatarUploadPercent={0}
        isAvatarDragging={false}
        avatarDragHandlers={{} as HeaderProps["avatarDragHandlers"]}
        newDisplayName="Демо Аккаунт"
        onNewDisplayNameChange={vi.fn()}
        customization={null}
        nicknameEmojiId={null}
        showOnlineStatus={false}
        currentUser={{ id: "u1" }}
        onAvatarClick={vi.fn()}
        onAvatarUpload={vi.fn()}
        onNicknameEmojiSelect={vi.fn()}
        onNicknameEmojiRemove={vi.fn()}
        onUsernameClick={vi.fn()}
        onOpenMessages={vi.fn()}
      />,
    );
    expect(screen.getByTestId("profile-flair")).toHaveTextContent("живой предпросмотр");
  });
});

describe("ProfileHeader QR entry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("no longer puts the QR page in the header on your own profile", () => {
    renderHeader();
    expect(screen.queryByTestId("profile-qr-button")).not.toBeInTheDocument();
    // The edit/save pencil now lives at the page's top-right corner, not in
    // the header next to the nickname.
    expect(screen.queryByRole("button", { name: "Редактировать" })).not.toBeInTheDocument();
  });

  it("hides it inside the actions menu on someone else's profile", async () => {
    const user = userEvent.setup();
    renderHeader({ isOwnProfile: false, currentUser: { id: "u2" } });

    // The foreign header keeps one quiet message icon and the «⋯» menu; the
    // follow toggle and the QR page live inside that menu.
    expect(screen.queryByTestId("profile-qr-button")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Действия" }));
    expect(await screen.findByText("QR-код профиля")).toBeInTheDocument();
  });

  it("puts no QR button in the header for a guest either", () => {
    renderHeader({ isOwnProfile: false, currentUser: null });
    expect(screen.queryByTestId("profile-qr-button")).not.toBeInTheDocument();
  });
});

describe("ProfileHeader field report menus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps only the flair report menu in the header for a foreign profile", async () => {
    const user = userEvent.setup();
    renderHeader({
      profile: { ...baseProfile, flair: "флейр" },
      isOwnProfile: false,
      currentUser: { id: "u2" },
    });

    // Avatar reports live in the avatar lightbox; the username report is gone.
    expect(screen.queryByRole("button", { name: "Пожаловаться на аватар" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Пожаловаться на юзернейм" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Пожаловаться на флейр" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Пожаловаться на флейр" }));
    await user.click(await screen.findByRole("menuitem", { name: "Пожаловаться на флейр" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("на флейр");
  });

  it("does not offer field report menus on the owner's own profile", () => {
    renderHeader({ profile: { ...baseProfile, flair: "флейр" } });
    expect(screen.queryByRole("button", { name: "Пожаловаться на аватар" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Пожаловаться на юзернейм" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Пожаловаться на флейр" })).not.toBeInTheDocument();
  });

  it("does not offer field report menus to a guest", () => {
    renderHeader({
      profile: { ...baseProfile, flair: "флейр" },
      isOwnProfile: false,
      currentUser: null,
    });
    expect(screen.queryByRole("button", { name: "Пожаловаться на аватар" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Пожаловаться на юзернейм" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Пожаловаться на флейр" })).not.toBeInTheDocument();
  });
});

describe("ProfileHeader avatar long-press menu", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("offers story and avatars on a long press when a story exists", () => {
    vi.useFakeTimers();
    const onOpenStories = vi.fn();
    const onAvatarClick = vi.fn();
    renderHeader({ storyCount: 2, onOpenStories, onAvatarClick });

    const avatar = screen.getByTestId("profile-avatar");
    fireEvent.pointerDown(avatar, { clientX: 10, clientY: 10, pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(500);
    });

    const story = screen.getByRole("menuitem", { name: /Открыть историю/ });
    expect(screen.getByRole("menuitem", { name: /Открыть аватары/ })).toBeInTheDocument();

    fireEvent.click(story);
    expect(onOpenStories).toHaveBeenCalledTimes(1);
    expect(onAvatarClick).not.toHaveBeenCalled();
  });

  it("opens the avatar gallery from the menu", () => {
    vi.useFakeTimers();
    const onOpenStories = vi.fn();
    const onAvatarClick = vi.fn();
    renderHeader({ storyCount: 1, onOpenStories, onAvatarClick });

    fireEvent.pointerDown(screen.getByTestId("profile-avatar"), { clientX: 0, clientY: 0, pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.click(screen.getByRole("menuitem", { name: /Открыть аватары/ }));

    expect(onAvatarClick).toHaveBeenCalledTimes(1);
    expect(onOpenStories).not.toHaveBeenCalled();
  });

  it("keeps a plain tap opening the story, with no menu", () => {
    vi.useFakeTimers();
    const onOpenStories = vi.fn();
    renderHeader({ storyCount: 1, onOpenStories, onAvatarClick: vi.fn() });

    const avatar = screen.getByTestId("profile-avatar");
    fireEvent.pointerDown(avatar, { clientX: 0, clientY: 0, pointerType: "touch" });
    fireEvent.pointerUp(avatar, { clientX: 0, clientY: 0, pointerType: "touch" });
    fireEvent.click(avatar);

    expect(onOpenStories).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("does nothing extra on a long press without a story", () => {
    vi.useFakeTimers();
    const onAvatarClick = vi.fn();
    renderHeader({ storyCount: 0, onOpenStories: undefined, onAvatarClick });

    fireEvent.pointerDown(screen.getByTestId("profile-avatar"), { clientX: 0, clientY: 0, pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(600);
    });

    expect(screen.queryByRole("menu")).toBeNull();
    expect(onAvatarClick).not.toHaveBeenCalled();
  });
});

describe("ProfileHeader edit mode", () => {
  it("drops the story ring and makes the avatar open the upload picker", () => {
    const onOpenStories = vi.fn();
    const { container } = renderHeader({
      isEditing: true,
      isOwnProfile: true,
      storyCount: 3,
      onOpenStories,
      onAvatarClick: vi.fn(),
    });

    // No story ring while editing.
    expect(container.querySelector('[data-testid="story-ring-svg"]')).toBeNull();

    // The avatar is the upload control: tapping it clicks the hidden file input.
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const onClick = vi.fn();
    fileInput.addEventListener("click", onClick);
    fireEvent.click(screen.getByTestId("profile-avatar"));

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onOpenStories).not.toHaveBeenCalled();
  });

  it("keeps the ring for viewers", () => {
    const { container } = renderHeader({ isEditing: false, storyCount: 3 });
    expect(container.querySelector('[data-testid="story-ring-svg"]')).not.toBeNull();
  });
});
