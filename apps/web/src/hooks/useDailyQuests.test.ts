import { renderHook, act, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useDailyQuests } from "./useDailyQuests";
import { eventManager } from "@/services/eventManager";

vi.mock("@/services/eventManager", () => {
  const handlers: Record<string, Set<(m: { data?: unknown }) => void>> = {};
  return {
    eventManager: {
      on: (type: string, h: (m: { data?: unknown }) => void) => {
        (handlers[type] ??= new Set()).add(h);
        return () => handlers[type]?.delete(h);
      },
      __emit: (type: string, data: unknown) => {
        handlers[type]?.forEach((h) => h({ data }));
      },
    },
  };
});

function emitProgress(data: unknown) {
  (eventManager as unknown as { __emit: (type: string, data: unknown) => void }).__emit(
    "progress_updated",
    data,
  );
}

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const DAILY = {
  day: "2026-10-31",
  quests: [
    {
      key: "daily_thread",
      name_key: "achievements.daily.daily_thread.name",
      desc_key: "achievements.daily.daily_thread.description",
      threshold: 1,
      progress: 1,
      completed: true,
      claimed: false,
      can_claim: true,
      xp: 40,
      rewards: [{ kind: "drops", amount: 10 }],
    },
    {
      key: "daily_comment",
      name_key: "achievements.daily.daily_comment.name",
      desc_key: "achievements.daily.daily_comment.description",
      threshold: 1,
      progress: 0,
      completed: false,
      claimed: false,
      can_claim: false,
      xp: 40,
      rewards: [{ kind: "drops", amount: 10 }],
    },
  ],
  unclaimed_count: 1,
  drops: 100,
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
  mockFetch.mockReset();
  mockFetch.mockImplementation(() => Promise.resolve(ok(DAILY)));
});

describe("useDailyQuests", () => {
  it("loads the day once", async () => {
    const { result } = renderHook(() => useDailyQuests("u1"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.day).toBe("2026-10-31");
    expect(result.current.quests).toHaveLength(2);
    expect(result.current.unclaimed).toBe(1);
    expect(result.current.drops).toBe(100);
    expect(mockFetch.mock.calls.filter(([u]) => String(u).includes("/quests/daily")).length).toBe(1);
  });

  it("applyClaim seals the quest and adds drops without refetching", async () => {
    const { result } = renderHook(() => useDailyQuests("u1"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    mockFetch.mockClear();

    act(() => {
      result.current.applyClaim("daily_thread", [{ kind: "drops", amount: 10 }]);
    });

    const q = result.current.quests.find((x) => x.key === "daily_thread");
    expect(q?.claimed).toBe(true);
    expect(q?.can_claim).toBe(false);
    expect(result.current.unclaimed).toBe(0);
    expect(result.current.drops).toBe(110);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("exposes yesterday's auto-grant for the one-time toast", async () => {
    mockFetch.mockImplementation(() =>
      Promise.resolve(ok({ ...DAILY, auto_granted: [{ kind: "drops", amount: 40 }] })),
    );
    const { result } = renderHook(() => useDailyQuests("u1"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.autoGranted).toHaveLength(1);
    expect(result.current.autoGranted[0].amount).toBe(40);
  });

  it("refetches on progress_updated for the current user (debounced)", async () => {
    const { result } = renderHook(() => useDailyQuests("u1"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    mockFetch.mockClear();

    act(() => {
      emitProgress({ user_id: "someone-else" });
    });
    await new Promise((r) => setTimeout(r, 400));
    expect(mockFetch).not.toHaveBeenCalled();

    act(() => {
      emitProgress({ user_id: "u1" });
      emitProgress({ user_id: "u1" });
      emitProgress({ user_id: "u1" });
    });
    await waitFor(
      () =>
        expect(
          mockFetch.mock.calls.filter(([u]) => String(u).includes("/quests/daily")).length,
        ).toBe(1),
      { timeout: 2000 },
    );
  });

  it("reloads after the socket reconnects", async () => {
    const { result, unmount } = renderHook(() => useDailyQuests("u1"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    mockFetch.mockClear();

    act(() => {
      (eventManager as unknown as { __emit: (type: string, m: { data?: unknown }) => void }).__emit(
        "connected",
        { data: {} },
      );
    });
    await waitFor(
      () =>
        expect(
          mockFetch.mock.calls.filter(([u]) => String(u).includes("/quests/daily")).length,
        ).toBe(1),
      { timeout: 2000 },
    );
    unmount();
  });

  it("does not touch the removed restore/chest endpoints", async () => {
    const { result } = renderHook(() => useDailyQuests("u1"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect("restore" in result.current).toBe(false);
    expect("openChest" in result.current).toBe(false);
    expect("streak" in result.current).toBe(false);
    expect("chests" in result.current).toBe(false);
  });
});
