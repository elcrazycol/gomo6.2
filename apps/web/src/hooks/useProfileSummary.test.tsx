import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useProfileSummary } from "./useProfileSummary";

const mockGetCached = vi.fn();
const mockRequest = vi.fn();
let summaryListener: (() => void) | null = null;

vi.mock("@/utils/profileSummaryLoader", () => ({
  getCachedProfileSummary: (...args: unknown[]) => mockGetCached(...args),
  requestProfileSummary: (...args: unknown[]) => mockRequest(...args),
  subscribeProfileSummaries: (listener: () => void) => {
    summaryListener = listener;
    return () => {
      if (summaryListener === listener) summaryListener = null;
    };
  },
}));

const summary = (id: string, username: string, passLevel = 1) => ({
  id,
  username,
  is_admin: false,
  pass_level: passLevel,
});

beforeEach(() => {
  vi.clearAllMocks();
  summaryListener = null;
});

describe("useProfileSummary", () => {
  it("paints a cached summary synchronously", () => {
    mockGetCached.mockReturnValue(summary("u1", "alice", 4));
    const { result } = renderHook(() => useProfileSummary("u1"));
    expect(result.current?.username).toBe("alice");
    expect(result.current?.pass_level).toBe(4);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("never returns the previous user's summary after the id switches", () => {
    mockGetCached.mockImplementation((id: string) =>
      id === "u1" ? summary("u1", "alice", 4) : null,
    );
    mockRequest.mockReturnValue(new Promise(() => {}));
    const { result, rerender } = renderHook(({ id }: { id: string }) => useProfileSummary(id), {
      initialProps: { id: "u1" },
    });
    expect(result.current?.username).toBe("alice");

    rerender({ id: "u2" });
    expect(result.current).toBeNull();
  });

  it("keeps the painted summary when a refresh resolves null and updates on a real value", async () => {
    mockGetCached.mockReturnValue(summary("u1", "alice", 4));
    const { result } = renderHook(() => useProfileSummary("u1"));

    // Invalidation drops the cache entry; the refresh fails (null).
    mockGetCached.mockReturnValue(null);
    mockRequest.mockResolvedValueOnce(null);
    act(() => summaryListener?.());
    await waitFor(() => expect(mockRequest).toHaveBeenCalledWith("u1"));
    expect(result.current?.pass_level).toBe(4);

    // A later refresh lands with the new level.
    mockRequest.mockResolvedValueOnce(summary("u1", "alice", 5));
    act(() => summaryListener?.());
    await waitFor(() => expect(result.current?.pass_level).toBe(5));
  });
});
