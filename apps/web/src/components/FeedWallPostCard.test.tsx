import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, it, expect, beforeEach, beforeAll, vi } from "vitest";

// ─── Mocks ───────────────────────────────────────────────────────────────────

vi.mock("date-fns", () => ({
  formatDistanceToNow: () => "2 дня назад",
}));

const mockNavigateFn = vi.fn();
const mockLocation = { pathname: "/", search: "", hash: "", state: null, key: "default" };

vi.mock("react-router-dom", () => ({
  useNavigate: () => mockNavigateFn,
  useLocation: () => mockLocation,
  Link: ({ children, to, onClick }: any) => (
    <a href={to} onClick={onClick}>
      {children}
    </a>
  ),
}));

const insertFn = vi.fn(() => Promise.resolve({ data: null, error: null }));
const deleteFn = vi.fn(() => {
  const chain = Promise.resolve({ data: null, error: null }) as any;
  chain.eq = () => chain;
  return chain;
});

vi.mock("@/integrations/api/compat", () => ({
  api: {
    from: () => ({ insert: insertFn, delete: deleteFn }),
    rpc: vi.fn(),
  },
}));

vi.mock("@/utils/storage", () => ({
  storageUrl: (_bucket: string, keyOrUrl?: string | null) => keyOrUrl || null,
}));

vi.mock("@/components/UserBadge", () => ({
  UserBadge: ({ username }: any) => <span data-testid="user-badge">{username}</span>,
}));

// The wall card owns the like button; its reaction behaviour has dedicated
// tests (LikeButton.test.tsx). Here we only need the wiring (kind + counters).
vi.mock("@/components/VoteButtons", () => ({
  VoteButtons: ({ targetId, kind, initialVoteScore = 0, initialMyVote = 0 }: any) => (
    <button
      type="button"
      aria-label="Нравится"
      data-testid="like-button"
      data-kind={kind}
      data-post-id={targetId}
      data-count={initialVoteScore}
      data-score={initialVoteScore}
      data-liked={initialMyVote === 1}
      className={initialMyVote === 1 ? "text-primary" : ""}
      onClick={(event) => event.stopPropagation()}
    >
      {initialVoteScore !== 0 ? initialVoteScore : null}
    </button>
  ),
}));

vi.mock("@/components/ProcessedContent", () => ({
  ProcessedContent: ({ content }: any) => (
    <span data-testid="processed-content">{content}</span>
  ),
}));

vi.mock("@/components/ProseMirrorRenderer", () => ({
  ProseMirrorRenderer: ({ json }: any) => <div data-testid="teaser-text">{(json?.content ?? []).length}</div>,
}));

vi.mock("@/components/WallAttachments", () => ({
  WallAttachments: ({ attachments, onVideoOpen }: any) => (
    <div
      data-testid="wall-attachments"
      data-count={attachments.length}
      data-on-video-open={onVideoOpen ? "true" : "false"}
      // Mirrors the real VideoPlayer open-mode: a tap opens the destination
      // and stops propagation so the card's own navigate handler is skipped.
      onClick={(e: any) => {
        e.stopPropagation();
        onVideoOpen?.();
      }}
    />
  ),
}));

vi.mock("@/components/share/ShareSheet", () => ({
  ShareSheet: () => null,
}));

const mockPauseAllInlineMedia = vi.fn();
vi.mock("@/utils/mediaPlayback", () => ({
  pauseAllInlineMedia: (...args: any[]) => mockPauseAllInlineMedia(...args),
}));

// ─── Helpers ─────────────────────────────────────────────────────────────────

function createMockPost(overrides: any = {}) {
  return {
    id: "post-1",
    user_id: "wall-owner",
    author_id: "author-1",
    title: "Test post",
    content: "Hello wall!",
    content_json: null,
    image_url: null,
    attachments: null,
    repost_of_post_id: null,
    created_at: "2025-01-15T10:00:00Z",
    updated_at: "2025-01-15T10:00:00Z",
    is_pinned: false,
    author: { username: "testuser", is_anonymous: false, avatar_url: null },
    ...overrides,
  };
}

let FeedWallPostCardComponent: any;

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("FeedWallPostCard", () => {
  beforeAll(async () => {
    const mod = await import("./FeedWallPostCard");
    FeedWallPostCardComponent = mod.FeedWallPostCard;
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const renderCard = (post = createMockPost(), props: any = {}) =>
    render(
      <FeedWallPostCardComponent
        post={post}
        currentUserId="current-user"
        currentUsername="currentuser"
        onImageClick={vi.fn()}
        {...props}
      />,
    );

  it("navigates to the post page on a card tap without an autoplay flag", async () => {
    const { container } = renderCard();

    await waitFor(() => {
      expect(screen.getByTestId("user-badge")).toHaveTextContent("testuser");
    });

    fireEvent.click(container.querySelector('[role="button"]')!);

    // Any inline clip playing under the overlay is stopped first.
    expect(mockPauseAllInlineMedia).toHaveBeenCalledTimes(1);
    const [path, options] = mockNavigateFn.mock.calls[0];
    expect(path).toBe("/profile/wall-owner/wall/post-1");
    expect(options.state.wallPost?.id).toBe("post-1");
    expect(options.state.backgroundLocation).toBe(mockLocation);
    expect(options.state.autoplayVideo).toBeUndefined();
  });

  it("renders wall videos inline (no open-mode)", async () => {
    renderCard(createMockPost({
      attachments: [{ url: "clip.mp4", type: "video", mime: "video/mp4", name: "clip", size: 5000 }],
    }));

    await waitFor(() => {
      expect(screen.getByTestId("wall-attachments")).toHaveAttribute("data-on-video-open", "false");
    });
  });

  it("tapping a wall video does not open the post page", async () => {
    renderCard(createMockPost({
      attachments: [{ url: "clip.mp4", type: "video", mime: "video/mp4", name: "clip", size: 5000 }],
    }));

    await waitFor(() => {
      expect(screen.getByTestId("wall-attachments")).toHaveAttribute("data-on-video-open", "false");
    });
    fireEvent.click(screen.getByTestId("wall-attachments"));

    expect(mockNavigateFn).not.toHaveBeenCalled();
  });

  it("teases long media-heavy posts and opens the post from the button", async () => {
    const attachments = [1, 2, 3, 4].map((n) => ({
      id: `att_${n}`,
      url: `a${n}.jpg`,
      type: "image",
      mime: "image/jpeg",
      name: `a${n}`,
      size: 1,
    }));
    renderCard(createMockPost({
      content: "Много контента",
      attachments,
      content_json: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Много контента" }] },
          {
            type: "mediaGroup",
            content: attachments.map((att) => ({
              type: "mediaBlock",
              attrs: { attachmentId: att.id, kind: "image", width: 100, align: "inline", aspect: 1 },
            })),
          },
        ],
      },
    }));

    await waitFor(() => {
      expect(screen.getByText("Показать больше")).toBeInTheDocument();
    });
    // Only the first three media are shown; the fourth is behind the "+1" badge.
    expect(screen.getByText("+1")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Показать больше"));
    expect(mockNavigateFn).toHaveBeenCalledWith("/profile/wall-owner/wall/post-1", expect.anything());
  });

  it("renders the post cover banner when a cover is set", async () => {
    const { container } = renderCard(createMockPost({
      content: "With cover",
      attachments: [{ id: "att_1", url: "cover.jpg", type: "image", mime: "image/jpeg", name: "cover", size: 1 }],
      content_json: {
        type: "doc",
        cover: "att_1",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "With cover" }] },
          {
            type: "mediaGroup",
            content: [{ type: "mediaBlock", attrs: { attachmentId: "att_1", kind: "image", width: 100, align: "inline", aspect: 1 } }],
          },
        ],
      },
    }));

    await waitFor(() => {
      expect(container.querySelector("[data-post-cover]")).toBeInTheDocument();
    });
  });
});