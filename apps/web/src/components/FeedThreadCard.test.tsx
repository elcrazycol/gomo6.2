import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, beforeEach, vi, beforeAll } from "vitest";

// ─── Mocks ───────────────────────────────────────────────────────────────────

vi.mock("date-fns", () => ({
  formatDistanceToNow: () => "2 дня назад",
}));

// The card header shows the compact single-unit time ("2д"), not the verbose
// date-fns phrasing.
vi.mock("@/utils/relativeTimeShort", () => ({
  formatShortRelativeTime: () => "2д",
}));

const mockFrom = vi.fn();
const mockNavigateFn = vi.fn();
const insertFn = vi.fn(() => Promise.resolve({ data: null, error: null }));
const deleteFn = vi.fn(() => {
  const chain = Promise.resolve({ data: null, error: null }) as any;
  chain.eq = () => chain;
  return chain;
});

vi.mock("@/integrations/api/compat", () => ({
  api: {
    from: (...args: any[]) => mockFrom(...args),
    rpc: vi.fn(),
  },
}));

vi.mock("@/utils/storage", () => ({
  storageUrl: (_bucket: string, keyOrUrl?: string | null) => keyOrUrl || null,
}));

vi.mock("@/components/UserBadge", () => ({
  UserBadge: ({ username, isAnonymous }: any) => (
    <span data-testid="user-badge" data-anonymous={!!isAnonymous}>
      {username || "Аноним"}
    </span>
  ),
}));

vi.mock("@/components/VoteButtons", () => ({
  VoteButtons: ({ initialVoteScore = 0, initialMyVote = 0 }: any) => (
    <button
      type="button"
      aria-label="Нравится"
      data-testid="reaction-button"
      data-count={initialVoteScore}
      data-score={initialVoteScore}
      data-liked={initialMyVote === 1}
      onClick={(event) => event.stopPropagation()}
    >
      <svg aria-hidden="true" />
      {initialVoteScore !== 0 ? initialVoteScore : null}
    </button>
  ),
}));

vi.mock("@/components/ProcessedContent", () => ({
  ProcessedContent: ({ content }: any) => (
    <span data-testid="processed-content">{content}</span>
  ),
}));

// Keep renderTags real (tag pills), stub only the heavy card component.
vi.mock("@/components/ThreadCard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ThreadCard")>();
  return { ...actual, ThreadCard: () => null };
});

vi.mock("@/components/WallAttachments", () => ({
  WallAttachments: ({ attachments, onVideoOpen }: any) => (
    <div
      data-testid="wall-attachments"
      data-count={attachments.length}
      data-first-url={attachments[0]?.url}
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

vi.mock("@/components/MediaPlayer", () => ({
  MediaPlayer: () => null,
}));
vi.mock("@/components/AudioAttachment", () => ({
  AudioAttachment: () => null,
}));

const mockPauseAllInlineMedia = vi.fn();
vi.mock("@/utils/mediaPlayback", () => ({
  pauseAllInlineMedia: (...args: any[]) => mockPauseAllInlineMedia(...args),
}));

vi.mock("react-router-dom", () => ({
  useNavigate: () => mockNavigateFn,
  Link: ({ children, to, onClick, ...rest }: any) => (
    <a href={to} onClick={onClick} {...rest}>
      {children}
    </a>
  ),
}));

// ─── Helpers ──────────────────────────────────────────────────────────────────

function createMockThread(overrides: any = {}) {
  return {
    id: "thread-1",
    title: "Test Thread Title",
    content: "This is the thread content.",
    content_json: null,
    image_url: null,
    image_urls: null,
    attachments: null,
    created_at: "2025-01-18T10:00:00Z",
    updated_at: "2025-01-18T10:00:00Z",
    user_id: "author-1",
    board_id: "board-1",
    post_count: 5,
    tags: null,
    profiles: { username: "testuser", is_anonymous: false, avatar_url: null },
    boards: { slug: "test-board", name: "Test Board", is_gomosub: false },
    ...overrides,
  };
}

let FeedThreadCardComponent: any;

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("FeedThreadCard", () => {
  beforeAll(async () => {
    const mod = await import("./FeedThreadCard");
    FeedThreadCardComponent = mod.FeedThreadCard;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom.mockImplementation((table: string) => {
      if (table === "thread_likes") {
        return { insert: insertFn, delete: deleteFn };
      }
      return { insert: insertFn, delete: deleteFn };
    });
  });

  const renderCard = (thread = createMockThread(), props: any = {}) =>
    render(
      <FeedThreadCardComponent
        thread={thread}
        currentUserId="current-user"
        currentUsername="currentuser"
        onImageClick={vi.fn()}
        {...props}
      />,
    );

  // ─── Basic render ───────────────────────────────────────────────────────────

  it("renders title, content, author and board link", async () => {
    renderCard();

    await waitFor(() => {
      expect(screen.getByText("Test Thread Title")).toBeInTheDocument();
    });
    expect(screen.getByText("This is the thread content.")).toBeInTheDocument();
    expect(screen.getByTestId("user-badge")).toHaveTextContent("testuser");
    expect(screen.getByText("2д")).toBeInTheDocument();
    expect(screen.getByLabelText("в /test-board/")).toBeInTheDocument();
  });

  it("renders a title-less post without an empty heading", async () => {
    renderCard(createMockThread({ title: "", content: "Просто текст поста" }));

    await waitFor(() => {
      expect(screen.getByText("Просто текст поста")).toBeInTheDocument();
    });
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("keeps tags hidden on the card and shows them via the post menu dialog", async () => {
    renderCard(createMockThread({ tags: { content: "games", format: "question" } }));

    await waitFor(() => {
      expect(screen.getByText("Test Thread Title")).toBeInTheDocument();
    });
    expect(screen.queryByText("Игры")).not.toBeInTheDocument();
    expect(screen.queryByText("Вопрос")).not.toBeInTheDocument();

    await userEvent.click(screen.getByTitle("Меню записи"));
    await userEvent.click(await screen.findByTitle("Показать теги записи"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Теги записи")).toBeInTheDocument();
    expect(within(dialog).getByText("Игры")).toBeInTheDocument();
    expect(within(dialog).getByText("Вопрос")).toBeInTheDocument();
  });

  // The feed card is deliberately minimal: the whole card opens the thread, so
  // a separate «Ответы» action (and its counter) was removed from the stream.
  it("does not render a replies counter in the feed", async () => {
    renderCard();

    await waitFor(() => {
      expect(screen.getByText("Test Thread Title")).toBeInTheDocument();
    });

    expect(screen.queryByRole("button", { name: /Ответы/i })).not.toBeInTheDocument();
    expect(screen.queryByText("5")).not.toBeInTheDocument();
  });

  // ─── Attachments ────────────────────────────────────────────────────────────

  it("maps legacy image_urls to plain attachments for the wall gallery", async () => {
    renderCard(createMockThread({ image_urls: ["img1.jpg", "img2.jpg"] }));

    await waitFor(() => {
      const attachments = screen.getByTestId("wall-attachments");
      expect(attachments).toHaveAttribute("data-count", "2");
      expect(attachments).toHaveAttribute("data-first-url", "img1.jpg");
    });
  });

  it("passes rich attachments through and merges extra legacy image_urls", async () => {
    const rich = [{
      url: "rich.jpg",
      type: "image" as const,
      mime: "image/jpeg",
      name: "photo",
      size: 1000,
      meta: {
        preview_key: "rich.preview.jpg",
        lqip: "data:image/jpeg;base64,lqip",
        width: 800,
        height: 600,
        pipeline: "image-v2",
      },
    }];
    renderCard(createMockThread({ attachments: rich, image_urls: ["extra.jpg"] }));

    await waitFor(() => {
      const attachments = screen.getByTestId("wall-attachments");
      expect(attachments).toHaveAttribute("data-count", "2");
      expect(attachments).toHaveAttribute("data-first-url", "rich.jpg");
    });
  });

  it("renders no attachments when the thread has none", async () => {
    renderCard();

    await waitFor(() => {
      expect(screen.getByText("Test Thread Title")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("wall-attachments")).not.toBeInTheDocument();
  });

  // ─── Video playback ───────────────────────────────────────────────────────

  it("renders thread videos inline (no open-mode)", async () => {
    renderCard(createMockThread({
      attachments: [{ url: "clip.mp4", type: "video", mime: "video/mp4", name: "clip", size: 5000 }],
    }));

    await waitFor(() => {
      expect(screen.getByTestId("wall-attachments")).toHaveAttribute("data-on-video-open", "false");
    });
  });

  it("tapping a thread video does not open the thread page", async () => {
    renderCard(createMockThread({
      attachments: [{ url: "clip.mp4", type: "video", mime: "video/mp4", name: "clip", size: 5000 }],
    }));

    await waitFor(() => {
      expect(screen.getByTestId("wall-attachments")).toHaveAttribute("data-on-video-open", "false");
    });
    fireEvent.click(screen.getByTestId("wall-attachments"));

    expect(mockNavigateFn).not.toHaveBeenCalled();
  });

  // ─── Likes ──────────────────────────────────────────────────────────────────

  it("passes the feed's initial count and my reaction state to the shared reaction control", async () => {
    renderCard(createMockThread(), { initialVoteScore: 7, initialMyVote: 1 });

    const reaction = await screen.findByTestId("reaction-button");
    expect(reaction).toHaveAttribute("data-count", "7");
    expect(reaction).toHaveAttribute("data-liked", "true");
  });

  // ─── Navigation ─────────────────────────────────────────────────────────────

  it("navigates to the thread on card click", async () => {
    renderCard();

    await waitFor(() => {
      expect(screen.getByText("Test Thread Title")).toBeInTheDocument();
    });

    await userEvent.click(screen.getByText("Test Thread Title"));

    // Any inline clip playing on the feed is stopped before leaving.
    expect(mockPauseAllInlineMedia).toHaveBeenCalledTimes(1);
    expect(mockNavigateFn).toHaveBeenCalledWith("/test-board/thread/thread-1");
  });

  it("navigates with the /g/ prefix for gomosub boards", async () => {
    renderCard(createMockThread({
      boards: { slug: "gomo-board", name: "Gomo Board", is_gomosub: true },
    }));

    await waitFor(() => {
      expect(screen.getByText("Test Thread Title")).toBeInTheDocument();
    });

    await userEvent.click(screen.getByText("Test Thread Title"));

    expect(mockNavigateFn).toHaveBeenCalledWith("/g/gomo-board/thread/thread-1");
  });

  it("keeps the stream action row down to like, share and favourite", async () => {
    renderCard();

    await waitFor(() => {
      expect(screen.getByText("Test Thread Title")).toBeInTheDocument();
    });

    expect(screen.queryByRole("button", { name: /Открыть запись/i })).not.toBeInTheDocument();
    expect(screen.getByTestId("reaction-button")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Поделиться/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /В избранное/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Ответы/i })).not.toBeInTheDocument();
  });
});
