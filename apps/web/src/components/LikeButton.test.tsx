import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { LikeButton } from "./LikeButton";

const mockFrom = vi.fn();
const mockRpc = vi.fn();
const { mockSetReaction, mockRemoveReaction, mockUpdateReactionSettings, mockReactionDetails, mockReactionState, mockEmojiState } = vi.hoisted(() => ({
  mockSetReaction: vi.fn().mockResolvedValue(undefined),
  mockRemoveReaction: vi.fn().mockResolvedValue(undefined),
  mockReactionDetails: vi.fn(),
  mockReactionState: {
    settings: { base_emoji: "❤️", quick_custom_emoji_ids: [] } as {
      base_emoji: string;
      base_custom_emoji_id?: string;
      quick_custom_emoji_ids: string[];
    },
  },
  mockEmojiState: { subscribedPacks: [] as any[], ownedPacks: [] as any[] },
  mockUpdateReactionSettings: vi.fn().mockResolvedValue({
    base_emoji: "❤️",
    quick_custom_emoji_ids: [],
  }),
}));

vi.mock("@/integrations/api/compat", () => ({
  api: {
    from: (...args: any[]) => mockFrom(...args),
    rpc: (...args: any[]) => mockRpc(...args),
  },
}));

const mockLoadLikeData = vi.fn(async (): Promise<any> => ({ count: 0, isLiked: false, timestamp: Date.now() }));
vi.mock("@/contexts/LikesCacheContext", () => ({
  useLikesCache: () => ({
    getLikeData: vi.fn(() => null),
    loadLikeData: mockLoadLikeData,
    updateLikeData: vi.fn(),
    clearCache: vi.fn(),
  }),
}));

vi.mock("@/contexts/EmojiDataContext", () => ({
  useEmojiData: () => mockEmojiState,
}));

vi.mock("@/hooks/useReactionSettings", () => ({
  useReactionSettings: () => ({
    settings: mockReactionState.settings,
    save: mockUpdateReactionSettings,
  }),
}));

vi.mock("@/services/reactionsApi", () => ({
  reactionsApi: {
    set: mockSetReaction,
    remove: mockRemoveReaction,
    details: mockReactionDetails,
    updateSettings: mockUpdateReactionSettings,
    getSettings: vi.fn(),
  },
}));

vi.mock("@/components/EmojiInline", () => ({
  EmojiInline: ({ emojiId }: any) => <span data-testid="custom-emoji">{emojiId}</span>,
}));

vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: ({ src }: any) => <span data-testid="reaction-avatar" data-src={src ?? ""} />,
}));

vi.mock("react-router-dom", () => ({
  Link: ({ children, to, ...rest }: any) => <a href={typeof to === "string" ? to : "/"} {...rest}>{children}</a>,
}));

vi.mock("@/components/UserBadge", () => ({
  UserBadge: ({ username }: any) => <span data-testid="user-badge">{username}</span>,
}));

vi.mock("@/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: any) => <div>{children}</div>,
  Tooltip: ({ children }: any) => <div>{children}</div>,
  TooltipTrigger: ({ children, asChild }: any) => <div>{children}</div>,
  TooltipContent: ({ children }: any) => <div data-testid="tooltip-content">{children}</div>,
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onClick, disabled, className, variant, ...props }: any) => (
    <button onClick={onClick} disabled={disabled} className={className} {...props}>
      {children}
    </button>
  ),
}));

function makeChain<T>(resolveValue: T): any {
  const p = Promise.resolve(resolveValue) as any;
  p.select = () => p;
  p.eq = () => p;
  p.insert = () => {
    const insertP = Promise.resolve({ data: { id: "new-id" }, error: null }) as any;
    return insertP;
  };
  p.delete = () => {
    const delP = Promise.resolve({ data: null, error: null }) as any;
    delP.eq = () => delP;
    return delP;
  };
  return p;
}

describe("LikeButton", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetReaction.mockResolvedValue(undefined);
    mockRemoveReaction.mockResolvedValue(undefined);
    mockReactionDetails.mockResolvedValue({ reactions: [], users: [], count: 0, has_more: false });
    mockReactionState.settings = { base_emoji: "❤️", quick_custom_emoji_ids: [] };
    mockEmojiState.subscribedPacks = [];
    mockEmojiState.ownedPacks = [];
    mockLoadLikeData.mockReset();
    mockLoadLikeData.mockResolvedValue({ count: 0, isLiked: false, timestamp: Date.now() });
    mockRpc.mockImplementation((fn: string) => {
      if (fn === "get_post_likes_count") return Promise.resolve({ data: 0, error: null });
      if (fn === "has_user_liked_post") return Promise.resolve({ data: false, error: null });
      if (fn === "get_recent_post_likers") return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: null, error: null });
    });
    mockFrom.mockImplementation(() => makeChain({ data: null, error: null }));
  });

  it("renders like button for authenticated user", () => {
    render(<LikeButton postId="post-1" currentUserId="user-1" />);
    expect(screen.getByRole("button")).toBeInTheDocument();
  });

  it("shows read-only heart for unauthenticated user", () => {
    render(<LikeButton postId="post-1" currentUserId={null} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("loads and displays initial like count", async () => {
    mockLoadLikeData.mockResolvedValueOnce({ count: 5, isLiked: false, timestamp: Date.now() });
    render(<LikeButton postId="post-1" currentUserId="user-1" />);
    await waitFor(() => {
      expect(screen.getByText("5")).toBeInTheDocument();
    });
  });

  it("does not show count when 0", async () => {
    render(<LikeButton postId="post-1" currentUserId="user-1" />);
    await waitFor(() => {
      expect(screen.getByRole("button")).toBeInTheDocument();
    });
    expect(screen.queryByText("0")).not.toBeInTheDocument();
  });

  it("toggles like on click", async () => {
    const user = userEvent.setup();
    render(<LikeButton postId="post-1" currentUserId="user-1" />);

    await waitFor(() => {
      expect(screen.getByRole("button")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button"));

    await waitFor(() => {
      expect(mockSetReaction).toHaveBeenCalledWith(false, "post-1", { emoji: "❤️" });
    });
  });

  it("allows reacting to own post from the feed", async () => {
    const user = userEvent.setup();
    render(
      <LikeButton
        postId="post-1"
        currentUserId="user-1"
        postAuthorId="user-1"
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("button")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button"));

    await waitFor(() => {
      expect(mockSetReaction).toHaveBeenCalledWith(false, "post-1", { emoji: "❤️" });
    });
  });

  it("opens the reaction pill on a press-and-hold and picks the base heart", async () => {
    render(<LikeButton postId="post-hold" currentUserId="user-1" />);
    const button = screen.getByRole("button", { name: "Поставить реакцию" });

    fireEvent.pointerDown(button, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 400));
    });
    fireEvent.pointerUp(button, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });

    const dialog = screen.getByRole("dialog", { name: "Выбрать реакцию" });
    expect(dialog).toBeInTheDocument();
    // No standard unicode set — only the heart and the "+" affordance.
    expect(screen.queryByRole("button", { name: "emoji:🔥" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Сердечко" }));
    await waitFor(() => {
      expect(mockSetReaction).toHaveBeenCalledWith(false, "post-hold", { emoji: "❤️" });
    });
  });

  it("sends the picker plus to the reaction settings page", () => {
    render(<LikeButton postId="post-settings" currentUserId="user-1" />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Поставить реакцию" }), { key: "ArrowDown" });

    const link = screen.getByRole("link", { name: "Настроить быстрые реакции" });
    expect(link).toHaveAttribute("href", "/settings/reactions");
  });

  it("renders pinned custom emojis in the picker and reacts with them", async () => {
    mockEmojiState.subscribedPacks = [{
      id: "pack-1",
      emojis: [{ id: "emoji-fox", pack_id: "pack-1", name: "fox", image_url: "fox.webp" }],
    }];
    mockReactionState.settings = { base_emoji: "❤️", quick_custom_emoji_ids: ["emoji-fox"] };
    render(<LikeButton postId="post-custom" currentUserId="user-1" />);

    fireEvent.keyDown(screen.getByRole("button", { name: "Поставить реакцию" }), { key: "ArrowDown" });
    expect(screen.getByRole("dialog", { name: "Выбрать реакцию" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "custom:emoji-fox" }));
    await waitFor(() => {
      expect(mockSetReaction).toHaveBeenCalledWith(false, "post-custom", { custom_emoji_id: "emoji-fox" });
    });
  });

  it("shows reaction audiences when the author holds the button on a thread page", async () => {
    mockReactionDetails.mockResolvedValue({
      reactions: [{ emoji: "🔥", count: 2 }],
      users: [
        { id: "user-2", username: "alice", avatar_url: "alice.webp" },
        { id: "user-3", username: "bob", avatar_url: null },
      ],
      count: 2,
      has_more: false,
    });
    render(
      <LikeButton
        postId="thread-author"
        currentUserId="author"
        postAuthorId="author"
        isThread
        isDetailPage
      />,
    );
    const button = screen.getByRole("button", { name: "Поставить реакцию" });
    fireEvent.pointerDown(button, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 400));
    });
    fireEvent.pointerUp(button, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });

    expect(await screen.findByRole("dialog", { name: "Реакции и участники" })).toBeInTheDocument();
    expect(await screen.findByText("alice")).toBeInTheDocument();
    expect(screen.getAllByTestId("reaction-avatar")[0]).toHaveAttribute("data-src", "alice.webp");
    // No loading labels in the stable panel.
    expect(screen.queryByText(/Загружаем/)).not.toBeInTheDocument();
    expect(mockReactionDetails).toHaveBeenCalledWith(true, "thread-author", { emoji: "🔥" });
  });

  it("removes an already-set custom reaction on a second regular tap", async () => {
    mockLoadLikeData.mockResolvedValue({
      count: 2,
      isLiked: true,
      reactionEmoji: null,
      customEmojiId: "emoji-fox",
      timestamp: Date.now(),
    });
    const user = userEvent.setup();
    render(<LikeButton postId="post-custom-liked" currentUserId="user-1" />);

    const button = await screen.findByRole("button", { name: "Снять реакцию" });
    await user.click(button);

    await waitFor(() => {
      expect(mockRemoveReaction).toHaveBeenCalledWith(false, "post-custom-liked");
    });
    expect(mockSetReaction).not.toHaveBeenCalled();
  });

  it("keeps the unreacted button as a plain heart even with a custom base reaction", async () => {
    mockEmojiState.subscribedPacks = [{
      id: "pack-1",
      emojis: [{ id: "emoji-base", pack_id: "pack-1", name: "base", image_url: "base.webp" }],
    }];
    mockReactionState.settings = {
      base_emoji: "",
      base_custom_emoji_id: "emoji-base",
      quick_custom_emoji_ids: [],
    };
    render(<LikeButton postId="post-heart" currentUserId="user-1" />);

    const button = await screen.findByRole("button", { name: "Поставить реакцию" });
    expect(button.querySelector("svg")).toBeTruthy();
    expect(button.querySelector('[data-testid="custom-emoji"]')).toBeNull();
  });

  it("sets the configured custom base reaction when tapping an unreacted post", async () => {
    mockEmojiState.subscribedPacks = [{
      id: "pack-1",
      emojis: [{ id: "emoji-base", pack_id: "pack-1", name: "base", image_url: "base.webp" }],
    }];
    mockReactionState.settings = {
      base_emoji: "",
      base_custom_emoji_id: "emoji-base",
      quick_custom_emoji_ids: [],
    };
    const user = userEvent.setup();
    render(<LikeButton postId="post-base" currentUserId="user-1" />);

    await user.click(screen.getByRole("button", { name: "Поставить реакцию" }));

    await waitFor(() => {
      expect(mockSetReaction).toHaveBeenCalledWith(false, "post-base", { custom_emoji_id: "emoji-base" });
    });
  });

  it("calls onLikeChange callback after toggling", async () => {
    const onLikeChange = vi.fn();
    const user = userEvent.setup();
    render(
      <LikeButton postId="post-1" currentUserId="user-1" onLikeChange={onLikeChange} />,
    );

    await waitFor(() => {
      expect(screen.getByRole("button")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button"));

    await waitFor(() => {
      expect(onLikeChange).toHaveBeenCalled();
    });
  });

  it("uses the wall surface when kind is wall", async () => {
    const user = userEvent.setup();
    render(<LikeButton postId="wall-1" currentUserId="user-1" kind="wall" />);

    await waitFor(() => {
      expect(screen.getByRole("button")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button"));

    await waitFor(() => {
      expect(mockSetReaction).toHaveBeenCalledWith("wall", "wall-1", { emoji: "❤️" });
    });
    expect(mockLoadLikeData).toHaveBeenCalledWith("wall-1", "user-1", false, "wall");
  });

  it("uses thread tables when isThread is true", async () => {
    const user = userEvent.setup();
    render(
      <LikeButton postId="thread-1" currentUserId="user-1" isThread />,
    );

    await waitFor(() => {
      expect(screen.getByRole("button")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button"));

    await waitFor(() => {
      expect(mockSetReaction).toHaveBeenCalledWith(true, "thread-1", { emoji: "❤️" });
    });
  });

  it("loads thread likes count when isThread", async () => {
    mockLoadLikeData.mockResolvedValueOnce({ count: 10, isLiked: true, timestamp: Date.now() });

    render(<LikeButton postId="thread-1" currentUserId="user-1" isThread />);
    await waitFor(() => {
      expect(screen.getByText("10")).toBeInTheDocument();
    });
  });

  it("renders no hover audience panel — the author opens the hold panel instead", async () => {
    mockLoadLikeData.mockResolvedValueOnce({ count: 3, isLiked: false, timestamp: Date.now() });

    render(<LikeButton postId="post-1" currentUserId="user-1" />);
    await waitFor(() => {
      expect(screen.getByText("3")).toBeInTheDocument();
    });

    await userEvent.hover(screen.getByRole("button"));

    expect(screen.queryByTestId("tooltip-content")).not.toBeInTheDocument();
    expect(mockRpc).not.toHaveBeenCalledWith("get_recent_post_likers", expect.anything());
  });

  it("ignores extra taps while a reaction write is in flight", async () => {
    mockSetReaction.mockImplementationOnce(() => new Promise(() => undefined));

    const user = userEvent.setup();
    render(<LikeButton postId="post-1" currentUserId="user-1" />);

    const button = screen.getByRole("button");
    await user.click(button);

    await waitFor(() => {
      expect(mockSetReaction).toHaveBeenCalledTimes(1);
      expect(button).toHaveAttribute("aria-busy", "true");
    });

    await user.click(button);
    expect(mockSetReaction).toHaveBeenCalledTimes(1);
  });
});
