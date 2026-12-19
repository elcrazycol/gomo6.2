import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { toast } from "sonner";
import { VotesCacheProvider } from "@/contexts/VotesCacheContext";
import { WallCommentTree } from "./WallCommentTree";

const { mockFrom, mockVotesSet } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockVotesSet: vi.fn(),
}));

vi.mock("@/integrations/api/compat", () => ({
  api: { from: (...args: any[]) => mockFrom(...args) },
}));
vi.mock("@/services/votesApi", () => ({
  votesApi: {
    set: (...args: any[]) => mockVotesSet(...args),
    batch: vi.fn(async () => []),
  },
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("react-router-dom", () => ({
  Link: ({ children, to, className, onClick }: any) => (
    <a href={to} className={className} onClick={onClick}>{children}</a>
  ),
}));
vi.mock("@/components/ProfileHoverCard", () => ({
  ProfileHoverCard: ({ children }: any) => <>{children}</>,
}));
vi.mock("@/hooks/useProfileCustomization", () => ({
  useProfileCustomization: () => null,
}));
vi.mock("@/components/ProcessedContent", () => ({
  ProcessedContent: ({ content }: any) => <span>{content}</span>,
}));

function chain(value: any, opts: { onInsert?: (row: any) => void; onUpdate?: (row: any) => void; onDelete?: () => void } = {}): any {
  const p = Promise.resolve(value) as any;
  const wrapper = (v: any): any => {
    const q = Promise.resolve(v) as any;
    q.eq = () => q;
    q.delete = () => { opts.onDelete?.(); return q; };
    q.update = (row: any) => { opts.onUpdate?.(row); return q; };
    return q;
  };
  p.select = () => p;
  p.eq = () => p;
  p.order = () => p;
  p.insert = (row: any) => {
    opts.onInsert?.(row);
    return wrapper({ data: { id: "new" }, error: null });
  };
  p.update = (row: any) => {
    opts.onUpdate?.(row);
    return wrapper({ data: null, error: null });
  };
  p.delete = () => {
    opts.onDelete?.();
    return wrapper({ data: null, error: null });
  };
  return p;
}

function makeComment(overrides: Record<string, unknown> = {}) {
  return {
    id: "c1",
    post_id: "post-1",
    user_id: "user-1",
    parent_id: null,
    content: "Первый комментарий",
    content_json: null,
    is_deleted: false,
    created_at: "2025-01-01T10:00:00Z",
    updated_at: "2025-01-01T10:00:00Z",
    vote_score: 2,
    my_vote: 1,
    upvotes_count: 2,
    downvotes_count: 0,
    author: { username: "alice", display_name: null, public_id: null, nickname_emoji_id: null, is_anonymous: false, avatar_url: null },
    ...overrides,
  };
}

const rootComment = makeComment();
const childComment = makeComment({
  id: "c2",
  user_id: "user-2",
  parent_id: "c1",
  content: "Ответный комментарий",
  vote_score: 0,
  my_vote: 0,
  upvotes_count: 0,
  downvotes_count: 0,
  author: { username: "bob", display_name: null, public_id: null, nickname_emoji_id: null, is_anonymous: false, avatar_url: null },
});

function setup(comments: any[] = [], failLoad = false) {
  const state = [...comments];
  const inserted: any[] = [];
  const updated: any[] = [];
  let deleted = 0;
  mockFrom.mockImplementation((table: string) => {
    if (table === "profile_wall_post_comments") {
      return chain(failLoad ? { data: null, error: { message: "boom" } } : { data: state, error: null }, {
        onInsert: (row) => {
          inserted.push(row);
          state.push(makeComment({
            id: `new-${state.length + 1}`,
            parent_id: row.parent_id ?? null,
            content: row.content,
            user_id: row.user_id,
          }));
        },
        onUpdate: (row) => updated.push(row),
        onDelete: () => { deleted += 1; },
      });
    }
    return chain({ data: [], error: null });
  });
  return { inserted, updated, deleted: () => deleted };
}

function renderTree(comments: any[] = [], opts: { currentUserId?: string | null; postUserId?: string; failLoad?: boolean } = {}) {
  const onCommentCountChange = vi.fn();
  const spies = setup(comments, opts.failLoad);
  render(
    <VotesCacheProvider>
      <WallCommentTree
        postId="post-1"
        postUserId={opts.postUserId ?? "wall-owner"}
        currentUserId={opts.currentUserId === undefined ? "user-1" : opts.currentUserId}
        currentUsername="alice"
        onCommentCountChange={onCommentCountChange}
      />
    </VotesCacheProvider>,
  );
  return { onCommentCountChange, ...spies };
}

describe("WallCommentTree", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockVotesSet.mockResolvedValue({ vote_score: 1, my_vote: 0, upvotes_count: 1, downvotes_count: 0 });
  });

  it("shows the empty state and top-level composer for authenticated users", async () => {
    renderTree([]);
    await waitFor(() => {
      expect(screen.getByText("Тут пока пусто, но это можно исправить.")).toBeInTheDocument();
    });
    expect(screen.getByPlaceholderText("Напишите комментарий")).toBeInTheDocument();
  });

  it("hides the composer and shows a login hint for guests", async () => {
    renderTree([], { currentUserId: null });
    await waitFor(() => {
      expect(screen.getByText("Войдите, чтобы оставить комментарий.")).toBeInTheDocument();
    });
    expect(screen.queryByPlaceholderText("Напишите комментарий")).toBeNull();
  });

  it("renders comments and nested replies", async () => {
    renderTree([rootComment, childComment]);
    await waitFor(() => {
      expect(screen.getByText("Первый комментарий")).toBeInTheDocument();
      expect(screen.getByText("Ответный комментарий")).toBeInTheDocument();
      expect(screen.getByText("alice")).toBeInTheDocument();
      expect(screen.getByText("bob")).toBeInTheDocument();
    });
  });

  it("shows embedded upvotes and sends a vote with the wall_comment kind", async () => {
    const user = userEvent.setup();
    renderTree([rootComment]);
    await waitFor(() => expect(screen.getByText("Первый комментарий")).toBeInTheDocument());
    const score = screen.getByRole("button", { name: "Голоса: за 2, против 0" });
    expect(score).toHaveTextContent("2");
    await user.click(screen.getByRole("button", { name: "Убрать голос за" }));
    await waitFor(() => expect(mockVotesSet).toHaveBeenCalledWith("wall_comment", "c1", 0));
  });

  it("submits a top-level comment", async () => {
    const user = userEvent.setup();
    const { onCommentCountChange, inserted } = renderTree([]);
    await waitFor(() => expect(screen.getByPlaceholderText("Напишите комментарий")).toBeInTheDocument());

    await user.type(screen.getByPlaceholderText("Напишите комментарий"), "Новый комментарий");
    await user.click(screen.getByRole("button", { name: /Отправить/ }));

    await waitFor(() => expect(onCommentCountChange).toHaveBeenCalledWith(1));
    expect(inserted[0]).toMatchObject({ post_id: "post-1", user_id: "user-1", parent_id: null, content: "Новый комментарий" });
    expect(toast.success).toHaveBeenCalledWith("Комментарий опубликован");
  });

  it("submits an inline reply with parent_id", async () => {
    const user = userEvent.setup();
    const { onCommentCountChange, inserted } = renderTree([rootComment]);
    await waitFor(() => expect(screen.getByText("Первый комментарий")).toBeInTheDocument());

    await user.click(screen.getByTitle("Ответить"));
    const replyBox = await screen.findByPlaceholderText("Напишите ответ");
    await user.type(replyBox, "Мой ответ");
    const replyButtons = screen.getAllByRole("button", { name: /^Ответить$/ });
    await user.click(replyButtons[replyButtons.length - 1]);

    await waitFor(() => expect(onCommentCountChange).toHaveBeenCalledWith(1));
    expect(inserted[0]).toMatchObject({ parent_id: "c1", content: "Мой ответ" });
  });

  it("edits an owned comment from the three-dots menu", async () => {
    const user = userEvent.setup();
    const { updated } = renderTree([rootComment]);
    await waitFor(() => expect(screen.getByText("Первый комментарий")).toBeInTheDocument());

    await user.click(screen.getByTitle("Действия с комментарием"));
    await user.click(await screen.findByRole("menuitem", { name: /Редактировать/ }));
    const box = await screen.findByPlaceholderText("Измените комментарий");
    await user.clear(box);
    await user.type(box, "Отредактировано");
    await user.click(screen.getByRole("button", { name: /Сохранить/ }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Комментарий обновлён"));
    expect(updated[0]).toMatchObject({ content: "Отредактировано", content_json: null });
  });

  it("offers only report (not edit/delete) for other users' comments", async () => {
    const user = userEvent.setup();
    renderTree([
      makeComment({
        id: "other-root",
        user_id: "user-2",
        content: "Чужой комментарий",
        author: { username: "bob", display_name: null, public_id: null, nickname_emoji_id: null, is_anonymous: false, avatar_url: null },
      }),
    ]);
    await waitFor(() => expect(screen.getByText("Чужой комментарий")).toBeInTheDocument());
    await user.click(screen.getByTitle("Действия с комментарием"));
    expect(await screen.findByRole("menuitem", { name: /Пожаловаться/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Редактировать/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /Удалить/ })).toBeNull();
  });

  it("lets the wall owner delete any comment and keeps the counter", async () => {
    const user = userEvent.setup();
    const { deleted, onCommentCountChange } = renderTree(
      [makeComment({ id: "c-other", user_id: "user-2", author: { username: "bob", display_name: null, public_id: null, nickname_emoji_id: null, is_anonymous: false, avatar_url: null } })],
      { postUserId: "user-1" },
    );
    await waitFor(() => expect(screen.getByText("Первый комментарий")).toBeInTheDocument());

    await user.click(screen.getByTitle("Действия с комментарием"));
    await user.click(await screen.findByRole("menuitem", { name: /Удалить/ }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Комментарий удалён"));
    expect(deleted()).toBe(1);
    expect(onCommentCountChange).not.toHaveBeenCalled();
  });

  it("renders a deleted comment placeholder and keeps its replies", async () => {
    renderTree([
      makeComment({ id: "deleted", content: "", is_deleted: true, user_id: "" }),
      makeComment({
        ...childComment,
        id: "child-deleted",
        parent_id: "deleted",
      }),
    ]);
    await waitFor(() => {
      expect(screen.getByText("Автор неизвестен")).toBeInTheDocument();
      expect(screen.getByText("Комментарий удалён")).toBeInTheDocument();
      expect(screen.getByText("Ответный комментарий")).toBeInTheDocument();
    });
  });

  it("collapses and expands replies with the circle control", async () => {
    const user = userEvent.setup();
    renderTree([rootComment, childComment]);
    await waitFor(() => expect(screen.getByText("Ответный комментарий")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Свернуть ответы" }));
    await waitFor(() => expect(screen.queryByText("Ответный комментарий")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Показать ответы (1)" }));
    await waitFor(() => expect(screen.getByText("Ответный комментарий")).toBeInTheDocument());
  });

  it("shows an error toast when loading fails", async () => {
    renderTree([], { failLoad: true });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Не удалось загрузить комментарии"));
  });
});
