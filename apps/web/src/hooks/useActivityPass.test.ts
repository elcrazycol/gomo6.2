import { renderHook, act, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => {
  const handlers: Record<string, Set<(m: { data?: unknown }) => void>> = {};
  return {
    handlers,
    mockRequest: vi.fn(),
  };
});

vi.mock("@/integrations/api/client", () => ({
  apiClient: { request: (...args: unknown[]) => h.mockRequest(...args) },
}));

vi.mock("@/services/eventManager", () => ({
  eventManager: {
    on: (type: string, handler: (m: { data?: unknown }) => void) => {
      (h.handlers[type] ??= new Set()).add(handler);
      return () => {
        h.handlers[type]?.delete(handler);
      };
    },
  },
}));

import { useActivityPass } from "./useActivityPass";

function emit(type: string, data: unknown) {
  h.handlers[type]?.forEach((handler) => handler({ data }));
}

function passMe(label: string) {
  return {
    season: {
      id: `season-${label}`,
      number: 1,
      name: label,
      starts_at: "2026-12-01T00:00:00Z",
      ends_at: "2027-01-01T00:00:00Z",
      claim_window_end: "2027-01-08T00:00:00Z",
      active: true,
      in_grace: false,
      level_count: 10,
      base_xp: 100,
      step_xp: 10,
      levels: [],
    },
    progress: {
      xp: 120,
      level: 1,
      level_xp: 20,
      level_span: 110,
      level_count: 10,
      to_next: 90,
      maxed: false,
    },
    unclaimed_count: 0,
    drops: 10,
    chests: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(h.handlers)) delete h.handlers[key];
  h.mockRequest.mockImplementation(async (url: string) => {
    if (String(url).includes("/pass/leaderboard")) {
      return { data: { season_id: "s", entries: [], me: null } };
    }
    return { data: passMe("season-a") };
  });
});

describe("useActivityPass", () => {
  it("keeps the painted pass on a failed background progress refresh", async () => {
    const { result } = renderHook(() => useActivityPass("u1"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.me?.season.name).toBe("season-a");

    h.mockRequest.mockRejectedValue(new Error("network"));
    act(() => {
      emit("progress_updated", { user_id: "u1" });
    });
    await waitFor(() => expect(h.mockRequest.mock.calls.length).toBeGreaterThan(2));
    await new Promise((r) => setTimeout(r, 20));

    expect(result.current.error).toBeNull();
    expect(result.current.me?.season.name).toBe("season-a");
    expect(result.current.loading).toBe(false);
  });

  it("reloads on socket reconnect", async () => {
    const { result } = renderHook(() => useActivityPass("u1"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    h.mockRequest.mockClear();

    h.mockRequest.mockImplementation(async (url: string) => ({
      data: String(url).includes("/pass/leaderboard")
        ? { season_id: "s", entries: [], me: null }
        : passMe("season-b"),
    }));
    act(() => {
      emit("connected", {});
    });

    await waitFor(() => expect(result.current.me?.season.name).toBe("season-b"), {
      timeout: 2000,
    });
  });

  it("ignores a stale response after the user id changes", async () => {
    const firstMe = deferred<{ data: unknown }>();
    h.mockRequest.mockImplementation((url: string) => {
      if (String(url).includes("/pass/leaderboard")) {
        return Promise.resolve({ data: { season_id: "s", entries: [], me: null } });
      }
      return firstMe.promise;
    });

    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useActivityPass(id),
      { initialProps: { id: "u1" } },
    );

    h.mockRequest.mockImplementation(async (url: string) => ({
      data: String(url).includes("/pass/leaderboard")
        ? { season_id: "s", entries: [], me: null }
        : passMe("user-2-season"),
    }));
    rerender({ id: "u2" });
    await waitFor(() => expect(result.current.me?.season.name).toBe("user-2-season"));

    await act(async () => {
      firstMe.resolve({ data: passMe("user-1-season") });
      await Promise.resolve();
    });
    expect(result.current.me?.season.name).toBe("user-2-season");
  });
});
