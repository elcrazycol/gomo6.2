import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PostReactions } from "./PostReactions";

const mockList = vi.fn();
const mockSet = vi.fn();
const mockRemove = vi.fn();
const mockDetails = vi.fn();

vi.mock("@/services/reactionsApi", () => ({
  reactionsApi: {
    list: (...args: unknown[]) => mockList(...args),
    set: (...args: unknown[]) => mockSet(...args),
    remove: (...args: unknown[]) => mockRemove(...args),
    details: (...args: unknown[]) => mockDetails(...args),
  },
}));

const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: { error: (...args: unknown[]) => toastError(...args), success: vi.fn() },
}));

vi.mock("@/hooks/useReactionSettings", () => ({
  useReactionSettings: () => ({
    settings: { base_emoji: "❤️", quick_custom_emoji_ids: [] },
    save: vi.fn(),
  }),
}));

vi.mock("@/contexts/EmojiDataContext", () => ({
  useEmojiData: () => ({
    allEmojis: new Map(),
    failedEmojiIds: new Set(),
    subscribedPackIds: new Set(),
    subscribedPacks: [],
    ownedPacks: [],
    isLoading: false,
    resolveEmojis: vi.fn(),
    subscribeToPack: vi.fn(),
    unsubscribeFromPack: vi.fn(),
    refreshData: vi.fn(),
    getEmojiUrl: () => null,
    customEmojiList: [],
  }),
}));

const renderReactions = (props: Partial<React.ComponentProps<typeof PostReactions>> = {}) =>
  render(
    <MemoryRouter>
      <PostReactions kind="thread" targetId="thread-1" currentUserId="me" postAuthorId="author-1" {...props} />
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockList.mockResolvedValue({
    reactions: [{ emoji: "🔥", count: 2 }],
    my_reaction: null,
  });
});

describe("PostReactions", () => {
  it("renders reaction chips and the add button", async () => {
    renderReactions();
    expect(await screen.findByRole("button", { name: "Реакция 🔥" })).toHaveTextContent("2");
    expect(screen.getByRole("button", { name: "Добавить реакцию" })).toBeInTheDocument();
  });

  it("shows aggregate chips read-only to guests", async () => {
    renderReactions({ currentUserId: null });
    expect(await screen.findByText("🔥")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("opens the emoji picker and applies a picked unicode reaction", async () => {
    mockSet.mockImplementation(async (_kind: string, _id: string, choice: { emoji?: string }) => ({
      reactions: [{ emoji: choice.emoji ?? "❤️", count: 1 }],
      my_reaction: choice,
    }));

    renderReactions();
    await screen.findByRole("button", { name: "Добавить реакцию" });
    fireEvent.click(screen.getByRole("button", { name: "Добавить реакцию" }));

    const picker = await screen.findByRole("dialog", { name: "Выбрать реакцию" });
    expect(picker).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "ухмылка" }));

    await waitFor(() => expect(mockSet).toHaveBeenCalledWith("thread", "thread-1", { emoji: "😁" }));
    expect(await screen.findByRole("button", { name: "Реакция 😁" })).toBeInTheDocument();
  });

  it("removes the viewer's own reaction when clicking an active chip", async () => {
    mockList.mockResolvedValue({
      reactions: [{ emoji: "🔥", count: 2 }],
      my_reaction: { emoji: "🔥" },
    });
    mockRemove.mockResolvedValue({
      reactions: [{ emoji: "🔥", count: 1 }],
      my_reaction: null,
    });

    renderReactions();
    const chip = await screen.findByRole("button", { name: "Реакция 🔥" });
    fireEvent.click(chip);

    await waitFor(() => expect(mockRemove).toHaveBeenCalledWith("thread", "thread-1"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Реакция 🔥" })).toHaveTextContent("1"));
  });

  it("reverts the optimistic chip change when the server fails", async () => {
    mockList.mockResolvedValue({
      reactions: [{ emoji: "🔥", count: 2 }],
      my_reaction: null,
    });
    mockSet.mockRejectedValue(new Error("boom"));

    renderReactions();
    await screen.findByRole("button", { name: "Добавить реакцию" });
    fireEvent.click(screen.getByRole("button", { name: "Добавить реакцию" }));
    await screen.findByRole("dialog", { name: "Выбрать реакцию" });
    fireEvent.click(screen.getByRole("button", { name: "ухмылка" }));

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Реакция 😁" })).not.toBeInTheDocument());
  });

  it("shows the author audience button only to the author", async () => {
    renderReactions({ currentUserId: "someone-else" });
    await screen.findByRole("button", { name: "Реакция 🔥" });
    expect(screen.queryByRole("button", { name: "Реакции и участники" })).not.toBeInTheDocument();
  });
});
