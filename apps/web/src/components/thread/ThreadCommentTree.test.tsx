import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { toast } from "sonner";
import { VotesCacheProvider } from "@/contexts/VotesCacheContext";
import { ThreadCommentTree } from "./ThreadCommentTree";
import { invalidateByPrefix } from "@/integrations/api/queryCache";

const { mockFrom, mockRpc, mockAuth, mockFetch, mockVotesBatch, mockVotesSet } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockAuth: { getSession: vi.fn() },
  mockFetch: vi.fn(),
  mockVotesBatch: vi.fn(),
  mockVotesSet: vi.fn(),
}));
vi.stubGlobal("fetch", mockFetch);

vi.mock("@/integrations/api/compat", () => ({
  api: { from: (...args: any[]) => mockFrom(...args), rpc: (...args: any[]) => mockRpc(...args), auth: mockAuth },
}));
vi.mock("@/services/votesApi", () => ({
  votesApi: {
    batch: (...args: any[]) => mockVotesBatch(...args),
    set: (...args: any[]) => mockVotesSet(...args),
  },
}));
vi.mock("@/integrations/api/queryCache", () => ({ invalidateByPrefix: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/utils/currentUserMeta", () => ({
  getCurrentUserMeta: () => Promise.resolve({ roles: [], color: "", username: "me", avatarUrl: null }),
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
vi.mock("@/components/NicknameEmoji", () => ({ NicknameEmoji: () => null }));
vi.mock("@/components/WallAttachments", () => ({ WallAttachments: () => null }));
vi.mock("@/components/Lightbox", () => ({ Lightbox: () => null }));

const post = (overrides: Record<string, unknown> = {}) => ({
  id: "p1",
  thread_id: "thread-1",
  user_id: "u1",
  content: "Первый пост",
  content_json: null,
  image_url: null,
  image_urls: null,
  attachments: null,
  reply_to: null,
  is_private: false,
  created_at: "2026-08-01T10:00:00Z",
  updated_at: "2026-08-01T10:00:00Z",
  profiles: { id: "u1", username: "lesha", display_name: "Lesha", avatar_url: null, is_anonymous: false },
  ...overrides,
});

const postsChain = (data: unknown[]) => {
  const chain: any = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    order: vi.fn(() => Promise.resolve({ data, error: null })),
  };
  return chain;
};

describe("ThreadCommentTree", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.getSession.mockResolvedValue({ data: { session: { user: { id: "me" }, access_token: "tok" } }, error: null });
    mockVotesBatch.mockImplementation(async (_kind: string, ids: string[]) =>
      ids.map((id) => ({
        id,
        vote_score: id === "p1" ? 2 : 0,
        my_vote: id === "p1" ? 1 : 0,
        upvotes_count: id === "p1" ? 3 : 0,
        downvotes_count: id === "p1" ? 1 : 0,
      })),
    );
    mockVotesSet.mockResolvedValue({ vote_score: 1, my_vote: 0, upvotes_count: 2, downvotes_count: 1 });
    mockFetch.mockImplementation((url: string) => {
      if (String(url).startsWith("/api/v1/profiles?id=in.")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            data: [{ id: "u1", username: "lesha", display_name: "Lesha", avatar_url: null, is_anonymous: false }],
          }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: {} }) });
    });
    mockFrom.mockImplementation((table: string) => {
      if (table === "posts") return postsChain([post()]);
      return postsChain([]);
    });
  });

  const renderTree = () =>
    render(
      <VotesCacheProvider>
        <ThreadCommentTree threadId="thread-1" currentUserId="me" />
      </VotesCacheProvider>,
    );

  it("loads and renders posts with a nested reply", async () => {
    mockFrom.mockImplementation((table: string) => {
      if (table === "posts") {
        return postsChain([
          post(),
          post({
            id: "p2",
            user_id: "u2",
            content: "Ответ на первый",
            reply_to: "p1",
            profiles: { id: "u2", username: "anon2", avatar_url: null, is_anonymous: true },
          }),
        ]);
      }
      return postsChain([]);
    });
    renderTree();
    await waitFor(() => {
      expect(screen.getByText("Первый пост")).toBeInTheDocument();
      expect(screen.getByText("Ответ на первый")).toBeInTheDocument();
    });
    expect(mockVotesBatch).toHaveBeenCalledWith("comment", ["p1", "p2"], "me");
  });

  it("loads author names via the profiles batch fetch", async () => {
    renderTree();
    await waitFor(() => expect(screen.getByText("Lesha")).toBeInTheDocument());
    expect(mockFetch).toHaveBeenCalledWith(expect.stringContaining("/api/v1/profiles?id=in."));
  });

  it("submits a top-level reply via create_post", async () => {
    const user = userEvent.setup();
    renderTree();
    await waitFor(() => expect(screen.getByText("Первый пост")).toBeInTheDocument());

    await user.type(screen.getByPlaceholderText("Напишите ответ"), "Мой ответ");
    const buttons = screen.getAllByRole("button", { name: /^Ответить$/ });
    await user.click(buttons[0]);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        "/api/rpc/create_post",
        expect.objectContaining({ method: "POST", body: expect.stringContaining("Мой ответ") }),
      );
    });
  });

  it("shows a newly created comment immediately and invalidates the cached posts list first", async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    (invalidateByPrefix as ReturnType<typeof vi.fn>).mockImplementation(() => order.push("invalidate"));
    const postsData = [post()];
    mockFrom.mockImplementation((table: string) => {
      if (table === "posts") {
        order.push("posts:read");
        return postsChain([...postsData]);
      }
      return postsChain([]);
    });
    mockFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (String(url).startsWith("/api/rpc/create_post")) {
        postsData.push(
          post({
            id: "p-new",
            user_id: "me",
            content: "Свежий ответ",
            created_at: "2026-08-01T10:05:00Z",
            updated_at: "2026-08-01T10:05:00Z",
          }),
        );
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: { id: "p-new" } }) });
      }
      if (String(url).startsWith("/api/v1/profiles?id=in.")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            data: [
              { id: "u1", username: "lesha", display_name: "Lesha", avatar_url: null, is_anonymous: false },
              { id: "me", username: "me", display_name: "Me", avatar_url: null, is_anonymous: false },
            ],
          }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: {} }) });
    });

    renderTree();
    await waitFor(() => expect(screen.getByText("Первый пост")).toBeInTheDocument());
    await user.type(screen.getByPlaceholderText("Напишите ответ"), "Свежий ответ");
    await user.click(screen.getAllByRole("button", { name: /^Ответить$/ })[0]);

    await waitFor(() => expect(screen.getByText("Свежий ответ")).toBeInTheDocument());
    expect(invalidateByPrefix).toHaveBeenCalledWith("/api/v1/posts");
    expect(order.indexOf("invalidate")).toBeGreaterThan(-1);
    expect(order.indexOf("invalidate")).toBeLessThan(order.lastIndexOf("posts:read"));
  });

  it("does not call create_post for an empty reply", async () => {
    renderTree();
    await waitFor(() => expect(screen.getByText("Первый пост")).toBeInTheDocument());
    const buttons = screen.getAllByRole("button", { name: /^Ответить$/ });
    const button = buttons[0] as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(mockFetch).not.toHaveBeenCalledWith("/api/rpc/create_post", expect.anything());
  });

  it("opens an inline reply composer", async () => {
    const user = userEvent.setup();
    renderTree();
    await waitFor(() => expect(screen.getByText("Первый пост")).toBeInTheDocument());
    await user.click(screen.getByTitle("Ответить"));
    await waitFor(() => {
      expect(screen.getAllByPlaceholderText("Напишите ответ").length).toBeGreaterThan(1);
    });
  });

  it("renders comment votes from the batch and posts a vote via the comment kind", async () => {
    const user = userEvent.setup();
    renderTree();
    await waitFor(() => expect(screen.getByText("Первый пост")).toBeInTheDocument());
    const score = await screen.findByRole("button", { name: "Голоса: за 3, против 1" });
    expect(score).toHaveTextContent("2");
    await user.click(screen.getByRole("button", { name: "Убрать голос за" }));
    await waitFor(() => expect(mockVotesSet).toHaveBeenCalledWith("comment", "p1", 0));
  });

  it("deletes an own post from the three-dots menu", async () => {
    const user = userEvent.setup();
    mockFrom.mockImplementation((table: string) => {
      if (table === "posts") return postsChain([post({ user_id: "me" })]);
      return postsChain([]);
    });
    renderTree();
    await waitFor(() => expect(screen.getByText("Первый пост")).toBeInTheDocument());
    await user.click(screen.getByTitle("Действия с комментарием"));
    await user.click(await screen.findByRole("menuitem", { name: /Удалить/ }));
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        "/api/v1/posts?id=eq.p1",
        expect.objectContaining({ method: "DELETE" }),
      );
    });
    expect(toast.success).toHaveBeenCalledWith("Пост удалён");
  });

  it("collapses and expands replies with the circle control", async () => {
    const user = userEvent.setup();
    mockFrom.mockImplementation((table: string) => {
      if (table === "posts") {
        return postsChain([
          post(),
          post({ id: "p2", user_id: "u2", content: "Ответ на первый", reply_to: "p1" }),
        ]);
      }
      return postsChain([]);
    });
    renderTree();
    await waitFor(() => expect(screen.getByText("Ответ на первый")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Свернуть ответы" }));
    await waitFor(() => expect(screen.queryByText("Ответ на первый")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Показать ответы (1)" }));
    await waitFor(() => expect(screen.getByText("Ответ на первый")).toBeInTheDocument());
  });

  it("opens the edit composer from the comment menu", async () => {
    const user = userEvent.setup();
    mockFrom.mockImplementation((table: string) => {
      if (table === "posts") return postsChain([post({ user_id: "me" })]);
      return postsChain([]);
    });
    renderTree();
    await waitFor(() => expect(screen.getByText("Первый пост")).toBeInTheDocument());
    await user.click(screen.getByTitle("Действия с комментарием"));
    await user.click(await screen.findByRole("menuitem", { name: /Редактировать/ }));
    expect(await screen.findByPlaceholderText("Измените пост")).toBeInTheDocument();
    expect(within(screen.getByPlaceholderText("Измените пост").closest("div")!)).toBeTruthy();
  });
});
