import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, beforeEach, vi, beforeAll } from "vitest";

// ─── Mocks ───────────────────────────────────────────────────────────────────

vi.mock("date-fns", () => ({
  formatDistanceToNow: () => "2 дня назад",
}));

const mockNavigateFn = vi.fn();

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => mockNavigateFn,
  };
});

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
  VoteButtons: () => (
    <button
      type="button"
      aria-label="Нравится"
      data-testid="reaction-button"
      onClick={(event) => event.stopPropagation()}
    >
      <svg aria-hidden="true" />
    </button>
  ),
}));

vi.mock("@/components/ProcessedContent", () => ({
  ProcessedContent: ({ content }: any) => (
    <span data-testid="processed-content">{content}</span>
  ),
}));

vi.mock("@/components/WallAttachments", () => ({
  WallAttachments: ({ attachments, onImageClick, onVideoOpen, autoPlayVideo }: any) => (
    <button
      aria-label="Открыть вложения"
      data-testid="wall-attachments"
      data-count={attachments.length}
      data-on-video-open={onVideoOpen ? "true" : "false"}
      data-auto-play={autoPlayVideo ? "true" : "false"}
      onClick={() =>
        onImageClick(
          attachments.map((a: any) => ({ url: a.url, type: "image", name: "x" })),
          0,
        )
      }
    />
  ),
}));

vi.mock("@/components/share/ShareSheet", () => ({
  ShareSheet: ({ open }: any) => (open ? <div data-testid="share-sheet" /> : null),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { GomoThreadCard, type GomoThread } from "@/components/GomoThreadCard";

// ─── Fixtures ────────────────────────────────────────────────────────────────

const baseThread = (overrides: Partial<GomoThread> = {}): GomoThread => ({
  id: "t1",
  title: "Заголовок записи",
  content: "Текст записи",
  content_json: null,
  image_url: null,
  image_urls: null,
  attachments: null,
  created_at: "2026-08-01T10:00:00Z",
  updated_at: "2026-08-01T10:00:00Z",
  user_id: "u1",
  post_count: 3,
  tags: null,
  profiles: { username: "lesha", display_name: null, nickname_emoji_id: null, is_anonymous: false, avatar_url: null },
  ...overrides,
});

const renderCard = (thread: GomoThread, props: Partial<Parameters<typeof GomoThreadCard>[0]> = {}) =>
  render(
    <MemoryRouter>
      <GomoThreadCard
        thread={thread}
        currentUserId="me"
        currentUsername="me"
        boardPath="/g/test"
        onImageClick={vi.fn()}
        {...props}
      />
    </MemoryRouter>,
  );

// ─── Tests ───────────────────────────────────────────────────────────────────

beforeAll(() => {
  // userEvent needs matchMedia stubs on jsdom
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn() })) as any;
  Object.defineProperty(window, "scrollTo", { value: vi.fn(), writable: true });
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GomoThreadCard", () => {
  it("renders author, title, content and the source chip", () => {
    renderCard(baseThread());
    expect(screen.getByTestId("user-badge")).toHaveTextContent("lesha");
    expect(screen.getByText("Заголовок записи")).toBeInTheDocument();
    expect(screen.getByTestId("processed-content")).toHaveTextContent("Текст записи");
    expect(screen.queryByText("# Разработка")).not.toBeInTheDocument();
    expect(screen.getByLabelText("в g/test/")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument(); // post_count
  });

  it("shows a hint instead of content with visibility tags", () => {
    renderCard(baseThread({ content: "скрыто [seeusers=x]" }));
    expect(screen.getByText("зайдите в запись чтобы посмотреть")).toBeInTheDocument();
  });

  it("hides gomosub tags on the card and shows them via the post menu dialog", async () => {
    const user = userEvent.setup();
    renderCard(baseThread({ tags: { gomosub_tags: ["anime", "games"] } }));
    expect(screen.queryByText("#anime")).not.toBeInTheDocument();
    expect(screen.queryByText("#games")).not.toBeInTheDocument();

    await user.click(screen.getByTitle("Меню записи"));
    await user.click(await screen.findByTitle("Показать теги записи"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("#anime")).toBeInTheDocument();
    expect(within(dialog).getByText("#games")).toBeInTheDocument();
  });

  it("passes attachments to the gallery grid", () => {
    renderCard(
      baseThread({
        image_urls: ["rich.jpg", "b.jpg"],
        attachments: JSON.stringify([
          { url: "rich.jpg", type: "image", mime: "image/jpeg", name: "r", size: 1, meta: { preview_key: "pk" } },
        ]),
      }),
    );
    expect(screen.getByTestId("wall-attachments").dataset.count).toBe("2");
  });

  it("wires the video-open mechanic for threads with video attachments", () => {
    renderCard(
      baseThread({
        attachments: [{ url: "clip.mp4", type: "video", mime: "video/mp4", name: "clip", size: 5000 }],
      }),
    );
    expect(screen.getByTestId("wall-attachments").dataset.onVideoOpen).toBe("true");
  });

  it("does not render the latest answer preview anymore", () => {
    renderCard(
      baseThread({
        latest_post: {
          content: "Последний ответ в записи",
          created_at: "2026-08-01T12:00:00Z",
          user_id: "u2",
          profiles: { username: "anon", display_name: null, nickname_emoji_id: null, is_anonymous: true, avatar_url: null },
        },
      }),
    );
    expect(screen.queryByText(/Последний ответ в записи/)).not.toBeInTheDocument();
  });

  it("uses the shared reaction button for the thread", async () => {
    renderCard(baseThread());
    expect(screen.getByTestId("reaction-button")).toBeInTheDocument();
  });

  it("opens the share sheet", async () => {
    const user = userEvent.setup();
    renderCard(baseThread());
    expect(screen.queryByTestId("share-sheet")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /share|оделиться/i }));
    expect(screen.getByTestId("share-sheet")).toBeInTheDocument();
  });

  it("navigates to the thread when tapping the card body", async () => {
    const user = userEvent.setup();
    renderCard(baseThread());
    await user.click(screen.getByTestId("processed-content"));
    expect(mockNavigateFn).toHaveBeenCalledWith("/g/test/thread/t1");
  });
});
