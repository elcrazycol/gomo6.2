import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { toast } from "sonner";
import { ThreadCommentTree } from "./ThreadCommentTree";

const { mockFrom, mockRpc, mockAuth, mockFetch } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockAuth: { getSession: vi.fn() },
  mockFetch: vi.fn(),
}));
vi.stubGlobal("fetch", mockFetch);

vi.mock("@/integrations/api/compat", () => ({
  api: { from: (...args: any[]) => mockFrom(...args), rpc: (...args: any[]) => mockRpc(...args), auth: mockAuth },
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
vi.mock("@/components/ProcessedContent", () => ({
  ProcessedContent: ({ content }: any) => <span>{content}</span>,
}));
vi.mock("@/components/NicknameEmoji", () => ({ NicknameEmoji: () => null }));
vi.mock("@/components/WallAttachments", () => ({ WallAttachments: () => null }));
vi.mock("@/components/Lightbox", () => ({ Lightbox: () => null }));
vi.mock("@/components/moderation/ReportTrigger", () => ({ ReportTrigger: () => null }));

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
  profiles: { id: "u1", username: "lesha", avatar_url: null, is_anonymous: false },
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
    mockRpc.mockResolvedValue({ data: [{ post_id: "p1", count: 2, is_liked: true }], error: null });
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
      if (table === "post_likes") {
        return {
          insert: vi.fn(() => Promise.resolve({ error: null })),
          delete: vi.fn(() => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) })),
        };
      }
      return postsChain([]);
    });
  });

  const renderTree = () => render(<ThreadCommentTree threadId="thread-1" currentUserId="me" />);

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
    expect(mockRpc).toHaveBeenCalledWith("get_post_likes_batch", expect.anything());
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
    await user.click(buttons[buttons.length - 1]);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        "/api/rpc/create_post",
        expect.objectContaining({ method: "POST", body: expect.stringContaining("Мой ответ") }),
      );
    });
  });

  it("does not call create_post for an empty reply", async () => {
    renderTree();
    await waitFor(() => expect(screen.getByText("Первый пост")).toBeInTheDocument());
    const buttons = screen.getAllByRole("button", { name: /^Ответить$/ });
    const button = buttons[buttons.length - 1] as HTMLButtonElement;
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

  it("toggles a post like via post_likes", async () => {
    const user = userEvent.setup();
    renderTree();
    await waitFor(() => expect(screen.getByText("Первый пост")).toBeInTheDocument());
    const likeButton = screen.getByRole("button", { name: /2/ });
    await user.click(likeButton);
    await waitFor(() => expect(mockFrom).toHaveBeenCalledWith("post_likes"));
  });

  it("deletes an own post via DELETE", async () => {
    const user = userEvent.setup();
    mockFrom.mockImplementation((table: string) => {
      if (table === "posts") return postsChain([post({ user_id: "me" })]);
      return postsChain([]);
    });
    renderTree();
    await waitFor(() => expect(screen.getByText("Первый пост")).toBeInTheDocument());
    await user.click(screen.getByTitle("Удалить"));
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        "/api/v1/posts?id=eq.p1",
        expect.objectContaining({ method: "DELETE" }),
      );
    });
    expect(toast.success).toHaveBeenCalledWith("Пост удалён");
  });
});
