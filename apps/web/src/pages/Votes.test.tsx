import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Votes from "./Votes";

const { mockDetails, params } = vi.hoisted(() => ({
  mockDetails: vi.fn(),
  params: { kind: "thread", id: "t1" },
}));

vi.mock("@/services/votesApi", () => ({
  votesApi: {
    details: (...args: unknown[]) => mockDetails(...args),
  },
}));
vi.mock("react-router-dom", () => ({
  useNavigate: () => vi.fn(),
  useParams: () => params,
  Link: ({ children, to, className }: any) => (
    <a href={to} className={className}>{children}</a>
  ),
}));

describe("Votes page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ data: { id: "t1", title: "Тестовая запись", content: "Текст" } }),
      })),
    );
    mockDetails.mockResolvedValue({
      content_id: "t1",
      kind: "thread",
      vote_score: 2,
      my_vote: 1,
      upvotes_count: 3,
      downvotes_count: 1,
      upvoters: {
        users: [
          { id: "u1", username: "alice", display_name: "Alice" },
          { id: "u2", username: "bob" },
        ],
        count: 3,
        has_more: false,
      },
      downvoters: {
        users: [{ id: "u3", username: "carol", display_name: "Carol" }],
        count: 1,
        has_more: false,
      },
    });
  });

  it("renders totals, the content summary and both voter lists", async () => {
    params.kind = "thread";
    params.id = "t1";
    render(<Votes />);

    await waitFor(() => expect(screen.getByText("Тестовая запись")).toBeInTheDocument());
    expect(screen.getByRole("heading", { name: /Голоса/ })).toBeInTheDocument();
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("bob")).toBeInTheDocument();
    expect(screen.getByText("Carol")).toBeInTheDocument();
    expect(mockDetails).toHaveBeenCalledWith("thread", "t1", { limit: 50 });
  });

  it("shows a not-found state for a broken kind", async () => {
    params.kind = "bad";
    params.id = "t1";
    render(<Votes />);
    await waitFor(() => expect(screen.getByText("Не удалось открыть голоса")).toBeInTheDocument());
  });
});
