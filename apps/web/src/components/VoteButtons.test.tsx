import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VotesCacheProvider } from "@/contexts/VotesCacheContext";
import { VoteButtons } from "./VoteButtons";

const mockSet = vi.fn();
const mockBatch = vi.fn();
const mockDetails = vi.fn();
vi.mock("@/services/votesApi", () => ({
  votesApi: {
    set: (...args: unknown[]) => mockSet(...args),
    batch: (...args: unknown[]) => mockBatch(...args),
    details: (...args: unknown[]) => mockDetails(...args),
  },
}));
vi.mock("react-router-dom", () => ({
  Link: ({ children, to, className, onClick }: any) => (
    <a href={to} className={className} onClick={onClick}>{children}</a>
  ),
}));

const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: { error: (...args: unknown[]) => toastError(...args), success: vi.fn() },
}));

const renderVotes = (props: Partial<React.ComponentProps<typeof VoteButtons>> = {}) =>
  render(
    <VotesCacheProvider>
      <VoteButtons
        targetId="target-1"
        kind="thread"
        currentUserId="me"
        initialVoteScore={5}
        initialMyVote={0}
        {...props}
      />
    </VotesCacheProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockBatch.mockImplementation(async (_kind: string, ids: string[]) =>
    ids.map((id) => ({ id, vote_score: 5, my_vote: 0, upvotes_count: 0, downvotes_count: 0 })),
  );
});

describe("VoteButtons", () => {
  it("renders a read-only score for guests (only the breakdown trigger is clickable)", () => {
    renderVotes({
      currentUserId: null,
      initialVoteScore: 7,
      initialMyVote: -1,
      initialUpvotesCount: 8,
      initialDownvotesCount: 1,
    });
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Поднять рейтинг" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Опустить рейтинг" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Голоса: за 8, против 1" })).toBeInTheDocument();
  });

  it("shows the +up | -down split on hover and pins it on tap", async () => {
    renderVotes({
      initialVoteScore: 7,
      initialMyVote: -1,
      initialUpvotesCount: 8,
      initialDownvotesCount: 1,
    });
    const scoreButton = screen.getByRole("button", { name: "Голоса: за 8, против 1" });
    const root = scoreButton.parentElement as HTMLElement;

    fireEvent.mouseEnter(root);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent("+8");
    expect(tooltip).toHaveTextContent("-1");

    fireEvent.mouseLeave(root);
    await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());

    fireEvent.click(scoreButton);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("+8");
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());
  });

  it("updates the breakdown counters optimistically", async () => {
    mockSet.mockResolvedValue({ vote_score: 8, my_vote: 1, upvotes_count: 8, downvotes_count: 1 });
    renderVotes({
      initialVoteScore: 7,
      initialMyVote: 0,
      initialUpvotesCount: 7,
      initialDownvotesCount: 1,
    });
    fireEvent.click(screen.getByRole("button", { name: "Поднять рейтинг" }));
    const updated = await screen.findByRole("button", { name: "Голоса: за 8, против 1" });
    fireEvent.mouseEnter(updated.parentElement as HTMLElement);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent("+8");
    expect(tooltip).toHaveTextContent("-1");
  });

  it("upvotes optimistically and reconciles with the server", async () => {
    mockSet.mockResolvedValue({ vote_score: 6, my_vote: 1 });
    renderVotes();

    await waitFor(() => expect(screen.getByText("5")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Поднять рейтинг" }));

    expect(screen.getByText("6")).toBeInTheDocument();
    expect(mockSet).toHaveBeenCalledWith("thread", "target-1", 1);
    await waitFor(() => expect(screen.getByRole("button", { name: "Убрать голос за" })).toBeInTheDocument());
  });

  it("toggles the active arrow off", async () => {
    mockSet.mockResolvedValue({ vote_score: 5, my_vote: 0 });
    renderVotes({ initialVoteScore: 6, initialMyVote: 1 });

    const up = await screen.findByRole("button", { name: "Убрать голос за" });
    fireEvent.click(up);

    expect(screen.getByText("5")).toBeInTheDocument();
    expect(mockSet).toHaveBeenCalledWith("thread", "target-1", 0);
    await waitFor(() => expect(screen.getByRole("button", { name: "Поднять рейтинг" })).toBeInTheDocument());
  });

  it("switches up to down by two points", async () => {
    mockSet.mockResolvedValue({ vote_score: 4, my_vote: -1 });
    renderVotes({ initialVoteScore: 6, initialMyVote: 1 });

    const down = await screen.findByRole("button", { name: "Опустить рейтинг" });
    fireEvent.click(down);

    expect(screen.getByText("4")).toBeInTheDocument();
    expect(mockSet).toHaveBeenCalledWith("thread", "target-1", -1);
  });

  it("loads state from the batch RPC when no snapshot props are given", async () => {
    mockBatch.mockImplementation(async (_kind: string, ids: string[]) =>
      ids.map((id) => ({ id, vote_score: 9, my_vote: -1 })),
    );
    render(
      <VotesCacheProvider>
        <VoteButtons targetId="thread-no-snapshot" kind="thread" currentUserId="me" />
      </VotesCacheProvider>,
    );

    await waitFor(() => expect(screen.getByText("9")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Убрать голос против" })).toBeInTheDocument();
  });

  it("revalidates a cached zero my_vote on a surface without a snapshot", async () => {
    let batchCalls = 0;
    mockBatch.mockImplementation(async (_kind: string, ids: string[]) => {
      batchCalls += 1;
      return ids.map((id) => ({
        id,
        vote_score: 7,
        my_vote: batchCalls === 1 ? 0 : 1,
        upvotes_count: 7,
        downvotes_count: 0,
      }));
    });

    const tree = (key: string) => (
      <VotesCacheProvider key="row-provider">
        <VoteButtons key={key} targetId="target-1" kind="thread" currentUserId="me" />
      </VotesCacheProvider>
    );
    const view = render(tree("first"));
    await waitFor(() => expect(screen.getByText("7")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Поднять рейтинг" })).toBeInTheDocument();

    // Mounting a fresh no-snapshot surface (e.g. opening the thread page)
    // must not stay stuck on the cached guest-shaped my_vote=0.
    view.rerender(tree("second"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Убрать голос за" })).toBeInTheDocument(),
    );
    expect(mockBatch).toHaveBeenCalledTimes(2);
  });

  it("opens the voters popover on long-press without casting a vote", async () => {
    mockDetails.mockResolvedValue({
      content_id: "target-1",
      kind: "thread",
      vote_score: 5,
      my_vote: 0,
      upvotes_count: 5,
      downvotes_count: 0,
      upvoters: {
        users: [{ id: "u1", username: "alice", display_name: "Alice" }],
        count: 5,
        has_more: false,
      },
    });
    renderVotes({ initialVoteScore: 5, initialMyVote: 0 });
    const up = screen.getByRole("button", { name: "Поднять рейтинг" });

    fireEvent.pointerDown(up, { button: 0, pointerType: "mouse" });
    await waitFor(
      () => expect(mockDetails).toHaveBeenCalledWith("thread", "target-1", { value: 1, limit: 20 }),
      { timeout: 1500 },
    );
    const dialog = await screen.findByRole("dialog", { name: "Апвоуты" });
    expect(dialog).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Alice")).toBeInTheDocument());

    fireEvent.pointerUp(up);
    fireEvent.click(up);
    expect(mockSet).not.toHaveBeenCalled();
  });

  it("opens downvoters on long-press of the down arrow", async () => {
    mockDetails.mockResolvedValue({
      content_id: "target-1",
      kind: "wall",
      vote_score: 5,
      my_vote: 0,
      upvotes_count: 5,
      downvotes_count: 2,
      downvoters: {
        users: [{ id: "u2", username: "bob" }],
        count: 2,
        has_more: false,
      },
    });
    renderVotes({ kind: "wall", initialVoteScore: 5, initialMyVote: 0 });
    const down = screen.getByRole("button", { name: "Опустить рейтинг" });
    fireEvent.pointerDown(down, { button: 0, pointerType: "mouse" });
    await waitFor(
      () => expect(mockDetails).toHaveBeenCalledWith("wall", "target-1", { value: -1, limit: 20 }),
      { timeout: 1500 },
    );
    expect(await screen.findByRole("dialog", { name: "Даунвоуты" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("bob")).toBeInTheDocument());
  });

  it("reverts and toasts when the server refuses the vote", async () => {
    mockSet.mockRejectedValue(new Error("boom"));
    renderVotes();

    await waitFor(() => expect(screen.getByText("5")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Поднять рейтинг" }));

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText("5")).toBeInTheDocument());
  });
});
