import { render, screen, fireEvent, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { QuestUnlockOverlay } from "./QuestUnlockOverlay";

const mockNavigate = vi.fn();
const mockFetch = vi.fn();

vi.stubGlobal("fetch", mockFetch);

vi.mock("react-router-dom", () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "u1" } }),
}));

type Handler = (message: { data?: unknown }) => void;
let handlers: Handler[] = [];

vi.mock("@/services/eventManager", () => ({
  eventManager: {
    on: (_type: string, handler: Handler) => {
      handlers.push(handler);
      return () => {
        handlers = handlers.filter((h) => h !== handler);
      };
    },
  },
}));

const PROGRESS = {
  user_id: "u1",
  drops: 0,
  unclaimed_count: 1,
  quests: [
    {
      group_key: "b_first_thread",
      title_key: "achievements.b_first_thread.title",
      category: "content",
      track: "main",
      icon: "message-square",
      sort_order: 140,
      current_level: 1,
      progress_current: 1,
      levels: [
        {
          level: 1,
          threshold: 1,
          name_key: "achievements.b_first_thread.1.name",
          description_key: "achievements.b_first_thread.1.description",
          rewards: [],
          completed: true,
          claimed: false,
          can_claim: false,
        },
      ],
    },
  ],
  chests: [],
};

function ok(data: unknown) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: () => Promise.resolve({ success: true, data }),
    text: () => Promise.resolve(JSON.stringify({ success: true, data })),
  };
}

beforeEach(() => {
  handlers = [];
  mockNavigate.mockReset();
  mockFetch.mockReset();
  mockFetch.mockImplementation(() => Promise.resolve(ok(PROGRESS)));
});

function emitUnlock() {
  act(() => {
    for (const h of handlers) {
      h({ data: { id: "n1", type: "achievement_unlock", params: { group_key: "b_first_thread", level: 1 } } });
    }
  });
}

describe("QuestUnlockOverlay", () => {
  it("shows a centered card with the badge name", async () => {
    render(<QuestUnlockOverlay />);
    emitUnlock();

    expect(await screen.findByText("Первая кровь")).toBeInTheDocument();
    expect(screen.getByText("Бейдж получен")).toBeInTheDocument();
  });

  it("navigates to the profile on button click", async () => {
    render(<QuestUnlockOverlay />);
    emitUnlock();

    const btn = await screen.findByText("Открыть профиль");
    fireEvent.click(btn);
    expect(mockNavigate).toHaveBeenCalledWith("/profile/u1");
  });

  it("docks bottom-center instead of covering the screen", async () => {
    render(<QuestUnlockOverlay />);
    emitUnlock();

    const card = await screen.findByRole("status");
    const dock = card.parentElement;
    expect(dock?.className).toMatch(/bottom-6/);
    expect(dock?.className).toMatch(/justify-center/);
  });

  it("ignores other notification types", () => {
    render(<QuestUnlockOverlay />);
    act(() => {
      for (const h of handlers) h({ data: { id: "n2", type: "like" } });
    });
    expect(screen.queryByText("Бейдж получен")).not.toBeInTheDocument();
  });
});
