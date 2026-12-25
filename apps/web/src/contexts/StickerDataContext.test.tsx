import { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

type ApiResult = { data?: unknown; error?: unknown };

const mocks = vi.hoisted(() => {
  const state = {
    rawRequest: vi.fn(),
    getCurrentUser: vi.fn(),
    getUser: vi.fn(),
    from: vi.fn(),
    insertResult: { error: null } as ApiResult,
    deleteResult: { error: null } as ApiResult,
    insertCalls: [] as Array<{ table: string; payload: unknown }>,
    deleteCalls: [] as Array<{ table: string; column: string; value: unknown }>,
  };
  state.from.mockImplementation((table: string) => ({
    insert: vi.fn(async (payload: unknown) => {
      state.insertCalls.push({ table, payload });
      return state.insertResult;
    }),
    delete: vi.fn(() => {
      let step = 0;
      const eq = vi.fn((column: string, value: unknown) => {
        state.deleteCalls.push({ table, column, value });
        step += 1;
        if (step === 1) return { eq };
        return Promise.resolve(state.deleteResult);
      });
      return { eq };
    }),
  }));
  return state;
});

vi.mock("@/integrations/api/client", () => ({
  apiClient: {
    rawRequest: (...args: unknown[]) => mocks.rawRequest(...args),
    getCurrentUser: () => mocks.getCurrentUser(),
  },
}));

vi.mock("@/integrations/api/compat", () => ({
  api: {
    auth: { getUser: () => mocks.getUser() },
    from: (table: string) => mocks.from(table),
  },
}));

import {
  StickerDataProvider,
  normalizeStickerPack,
  useStickerData,
} from "./StickerDataContext";

const RAW_PACK = {
  id: "pack-1",
  name: "Котики",
  slug: "cats",
  description: "милые",
  icon_url: null,
  author_id: "author-1",
  author_username: "alice",
  sticker_count: 2,
  subscriber_count: 5,
  is_public: true,
  is_subscribed: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  stickers: [
    { id: "s1", pack_id: "pack-1", name: "Кот", image_url: "u/p/a.webp", is_animated: false },
    { id: "s2", pack_id: "pack-1", name: "Кошка", image_url: "u/p/b.webp", is_animated: true },
  ],
};

const PACK_SHAPE = normalizeStickerPack(RAW_PACK);

let queryClient: QueryClient;
function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <StickerDataProvider>{children}</StickerDataProvider>
    </QueryClientProvider>
  );
}

function requestedUrls() {
  return mocks.rawRequest.mock.calls.map(([url]) => String(url));
}

beforeEach(() => {
  vi.clearAllMocks();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  mocks.insertCalls = [];
  mocks.deleteCalls = [];
  mocks.insertResult = { error: null };
  mocks.deleteResult = { error: null };
  mocks.getCurrentUser.mockResolvedValue(null);
  mocks.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  mocks.rawRequest.mockImplementation((url: string) => {
    if (url.includes("/my-sticker-subscriptions")) return Promise.resolve({ data: [RAW_PACK] });
    if (url.includes("/my-sticker-packs")) return Promise.resolve({ data: [] });
    return Promise.resolve({ data: [] });
  });
});

describe("normalizeStickerPack", () => {
  it("maps stickers onto the shared pack/emoji shape", () => {
    expect(PACK_SHAPE).toEqual({
      id: "pack-1",
      name: "Котики",
      slug: "cats",
      description: "милые",
      icon_url: null,
      author_id: "author-1",
      author_username: "alice",
      emoji_count: 2,
      subscriber_count: 5,
      is_public: true,
      is_subscribed: true,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-02T00:00:00Z",
      emojis: [
        {
          id: "s1",
          pack_id: "pack-1",
          name: "Кот",
          image_url: "u/p/a.webp",
          is_animated: false,
          unicode_triggers: [],
        },
        {
          id: "s2",
          pack_id: "pack-1",
          name: "Кошка",
          image_url: "u/p/b.webp",
          is_animated: true,
          unicode_triggers: [],
        },
      ],
    });
  });

  it("accepts legacy emojis rows and derives counts when missing", () => {
    const pack = normalizeStickerPack({
      ...RAW_PACK,
      stickers: undefined,
      emojis: [{ id: "s1", pack_id: "pack-1", name: "Кот", image_url: "a.webp", is_animated: false }],
      sticker_count: undefined,
      emoji_count: undefined,
    });
    expect(pack.emojis).toHaveLength(1);
    expect(pack.emoji_count).toBe(1);
  });

  it("prefers sticker_count over emoji_count", () => {
    const pack = normalizeStickerPack({ ...RAW_PACK, sticker_count: 9, emoji_count: 1 });
    expect(pack.emoji_count).toBe(9);
  });
});

describe("StickerDataProvider", () => {
  it("loads subscriptions and owned packs for the signed-in user", async () => {
    mocks.rawRequest.mockImplementation((url: string) => {
      if (url.includes("/my-sticker-subscriptions")) return Promise.resolve({ data: [RAW_PACK] });
      if (url.includes("/my-sticker-packs")) return Promise.resolve({ data: { ...RAW_PACK, id: "own-1", name: "Свои" } });
      return Promise.resolve({ data: [] });
    });
    const { result } = renderHook(() => useStickerData(), { wrapper });

    await waitFor(() => expect(result.current.subscribedPacks).toHaveLength(1));
    await waitFor(() => expect(result.current.ownedPacks).toHaveLength(1));
    expect(requestedUrls()).toContain("/api/v1/my-sticker-subscriptions");
    expect(requestedUrls()).toContain("/api/v1/my-sticker-packs");
    expect(result.current.subscribedPacks[0].emojis).toHaveLength(2);
    expect(result.current.ownedPacks[0].id).toBe("own-1");
    expect(result.current.subscribedPackIds.has("pack-1")).toBe(true);
    expect(result.current.isLoading).toBe(false);
  });

  it("keeps lists empty for guests without fetching lists", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    const { result } = renderHook(() => useStickerData(), { wrapper });
    await waitFor(() => expect(mocks.getUser).toHaveBeenCalled());
    expect(mocks.rawRequest).not.toHaveBeenCalled();
    expect(result.current.subscribedPacks).toEqual([]);
    expect(result.current.ownedPacks).toEqual([]);
    expect(result.current.isLoading).toBe(false);
  });

  it("logs and degrades gracefully when the initial load fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.rawRequest.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useStickerData(), { wrapper });
    await waitFor(() => expect(errorSpy).toHaveBeenCalled());
    expect(result.current.subscribedPacks).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    errorSpy.mockRestore();
  });

  it("reuses the 60s snapshot for auth-triggered checks but refreshData bypasses it", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: "u1" });
    const { result } = renderHook(() => useStickerData(), { wrapper });
    await waitFor(() => expect(result.current.subscribedPacks).toHaveLength(1));
    const afterMount = mocks.rawRequest.mock.calls.length;
    expect(afterMount).toBeGreaterThanOrEqual(2);

    await act(async () => {
      await result.current.refreshData();
    });
    expect(mocks.rawRequest.mock.calls.length).toBeGreaterThanOrEqual(afterMount + 2);
    expect(result.current.subscribedPacks[0].id).toBe("pack-1");
  });

  it("collapses concurrent refreshes onto one request pair", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { result } = renderHook(() => useStickerData(), { wrapper });
    await waitFor(() => expect(result.current.subscribedPacks).toHaveLength(1));
    mocks.rawRequest.mockClear();

    mocks.rawRequest.mockImplementation(async (url: string) => {
      await gate;
      if (url.includes("/my-sticker-subscriptions")) return { data: [RAW_PACK] };
      return { data: [] };
    });

    let pending!: Promise<void>;
    act(() => {
      pending = Promise.all([result.current.refreshData(), result.current.refreshData()]).then(() => undefined);
    });
    await waitFor(() => expect(mocks.rawRequest).toHaveBeenCalledTimes(2));
    act(() => release());
    await act(async () => {
      await pending;
    });
    expect(mocks.rawRequest).toHaveBeenCalledTimes(2);
  });

  it("clears the previous user's packs when the user changes and the next load fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() => useStickerData(), { wrapper });
    await waitFor(() => expect(result.current.subscribedPacks).toHaveLength(1));

    mocks.getUser.mockResolvedValue({ data: { user: { id: "u2" } } });
    mocks.rawRequest.mockRejectedValue(new Error("network"));
    await act(async () => {
      await result.current.refreshData();
    });

    expect(result.current.subscribedPacks).toEqual([]);
    expect(result.current.ownedPacks).toEqual([]);
    expect(result.current.subscribedPackIds.size).toBe(0);
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("subscribes optimistically, persists the row and refetches", async () => {
    const { result } = renderHook(() => useStickerData(), { wrapper });
    await waitFor(() => expect(result.current.subscribedPacks).toHaveLength(1));
    mocks.rawRequest.mockClear();

    let ok = false;
    await act(async () => {
      ok = await result.current.subscribeToPack(PACK_SHAPE.id, PACK_SHAPE);
    });

    expect(ok).toBe(true);
    expect(mocks.insertCalls).toEqual([
      { table: "user_sticker_subscriptions", payload: { user_id: "u1", pack_id: "pack-1" } },
    ]);
    expect(mocks.rawRequest.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(result.current.subscribedPackIds.has("pack-1")).toBe(true);
    // Already-present pack is not duplicated in the optimistic list.
    expect(result.current.subscribedPacks.filter((p) => p.id === "pack-1")).toHaveLength(1);
  });

  it("returns false without inserting when subscribing as a guest", async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: { id: "u1" } } }).mockResolvedValueOnce({ data: { user: null } });
    const { result } = renderHook(() => useStickerData(), { wrapper });
    await waitFor(() => expect(mocks.getUser).toHaveBeenCalledTimes(1));

    const ok = await result.current.subscribeToPack("pack-2");
    expect(ok).toBe(false);
    expect(mocks.insertCalls).toHaveLength(0);
  });

  it("rolls back an optimistic subscribe when the insert fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.insertResult = { error: new Error("forbidden") };
    const { result } = renderHook(() => useStickerData(), { wrapper });
    await waitFor(() => expect(result.current.subscribedPacks).toHaveLength(1));

    let ok = true;
    await act(async () => {
      ok = await result.current.subscribeToPack("new-pack", { ...PACK_SHAPE, id: "new-pack" });
    });

    expect(ok).toBe(false);
    expect(result.current.subscribedPackIds.has("new-pack")).toBe(false);
    expect(result.current.subscribedPacks.some((p) => p.id === "new-pack")).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith("Error subscribing to sticker pack:", expect.any(Error));
    errorSpy.mockRestore();
  });

  it("subscribes without an optimistic pack row and lets the refetch supply it", async () => {
    const { result } = renderHook(() => useStickerData(), { wrapper });
    await waitFor(() => expect(result.current.subscribedPacks).toHaveLength(1));

    const second = { ...RAW_PACK, id: "pack-2", name: "Собаки", stickers: [] };
    mocks.rawRequest.mockImplementation((url: string) => {
      if (url.includes("/my-sticker-subscriptions")) return Promise.resolve({ data: [RAW_PACK, second] });
      return Promise.resolve({ data: [] });
    });
    let ok = false;
    await act(async () => {
      ok = await result.current.subscribeToPack("pack-2");
    });
    expect(ok).toBe(true);
    await waitFor(() => expect(result.current.subscribedPacks).toHaveLength(2));
    expect(result.current.subscribedPackIds.has("pack-2")).toBe(true);
  });

  it("unsubscribes optimistically, deletes the row and refetches", async () => {
    const { result } = renderHook(() => useStickerData(), { wrapper });
    await waitFor(() => expect(result.current.subscribedPacks).toHaveLength(1));
    mocks.rawRequest.mockImplementation((url: string) => {
      if (url.includes("/my-sticker-subscriptions")) return Promise.resolve({ data: [] });
      return Promise.resolve({ data: [] });
    });

    let ok = false;
    await act(async () => {
      ok = await result.current.unsubscribeFromPack("pack-1");
    });

    expect(ok).toBe(true);
    expect(mocks.deleteCalls).toEqual([
      { table: "user_sticker_subscriptions", column: "user_id", value: "u1" },
      { table: "user_sticker_subscriptions", column: "pack_id", value: "pack-1" },
    ]);
    await waitFor(() => expect(result.current.subscribedPacks).toHaveLength(0));
    expect(result.current.subscribedPackIds.has("pack-1")).toBe(false);
  });

  it("returns false without deleting when unsubscribing as a guest", async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: { id: "u1" } } }).mockResolvedValueOnce({ data: { user: null } });
    const { result } = renderHook(() => useStickerData(), { wrapper });
    await waitFor(() => expect(mocks.getUser).toHaveBeenCalledTimes(1));
    const ok = await result.current.unsubscribeFromPack("pack-1");
    expect(ok).toBe(false);
    expect(mocks.deleteCalls).toHaveLength(0);
  });

  it("restores a subscribed pack when the delete fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.deleteResult = { error: new Error("offline") };
    const { result } = renderHook(() => useStickerData(), { wrapper });
    await waitFor(() => expect(result.current.subscribedPacks).toHaveLength(1));

    let ok = true;
    await act(async () => {
      ok = await result.current.unsubscribeFromPack("pack-1");
    });

    expect(ok).toBe(false);
    expect(result.current.subscribedPackIds.has("pack-1")).toBe(true);
    expect(result.current.subscribedPacks.some((p) => p.id === "pack-1")).toBe(true);
    expect(errorSpy).toHaveBeenCalledWith("Error unsubscribing from sticker pack:", expect.any(Error));
    errorSpy.mockRestore();
  });
});

describe("useStickerData", () => {
  it("throws outside the provider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderHook(() => useStickerData())).toThrow(
      "useStickerData must be used within StickerDataProvider",
    );
    spy.mockRestore();
  });
});
