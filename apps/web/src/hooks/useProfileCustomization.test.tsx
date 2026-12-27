import { renderHook, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useProfileCustomization } from "./useProfileCustomization";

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

const summaryWith = (css: string | null) => ({
  id: "user-1",
  username: "alice",
  is_admin: false,
  customization: css ? { username_css: css } : null,
});

beforeEach(() => {
  vi.clearAllMocks();
  summaryListener = null;
  mockRequest.mockResolvedValue(null);
});

describe("useProfileCustomization", () => {
  it("paints the cached customization synchronously on the first render", () => {
    mockGetCached.mockReturnValue(summaryWith("color: red"));
    const { result } = renderHook(() => useProfileCustomization("user-1"));
    expect(result.current?.username_css).toBe("color: red");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("loads the customization when the summary is not cached yet", async () => {
    mockGetCached.mockReturnValue(null);
    mockRequest.mockResolvedValue(summaryWith("color: red"));
    const { result } = renderHook(() => useProfileCustomization("user-1"));

    await waitFor(() => expect(result.current?.username_css).toBe("color: red"));
    expect(mockRequest).toHaveBeenCalledWith("user-1");
  });

  it("keeps the painted customization when a refresh resolves null (transient failure)", async () => {
    mockGetCached.mockReturnValue(summaryWith("color: red"));
    const { result } = renderHook(() => useProfileCustomization("user-1"));
    expect(result.current?.username_css).toBe("color: red");

    // Invalidation removed the cache entry; the refetch fails/returns nothing.
    mockGetCached.mockReturnValue(null);
    mockRequest.mockResolvedValue(null);
    act(() => summaryListener?.());

    await waitFor(() => expect(mockRequest).toHaveBeenCalledWith("user-1"));
    expect(result.current?.username_css).toBe("color: red");
  });

  it("updates when the refetched summary carries new customization", async () => {
    mockGetCached.mockReturnValue(summaryWith("color: red"));
    const { result } = renderHook(() => useProfileCustomization("user-1"));

    mockGetCached.mockReturnValue(null);
    mockRequest.mockResolvedValue(summaryWith("color: blue"));
    act(() => summaryListener?.());

    await waitFor(() => expect(result.current?.username_css).toBe("color: blue"));
  });

  it("clears when the server confirms customization was removed", async () => {
    mockGetCached.mockReturnValue(summaryWith("color: red"));
    const { result } = renderHook(() => useProfileCustomization("user-1"));

    mockGetCached.mockReturnValue(null);
    mockRequest.mockResolvedValue(summaryWith(null));
    act(() => summaryListener?.());

    await waitFor(() => expect(result.current).toBeNull());
  });

  it("does not fetch when disabled or without a user", () => {
    renderHook(() => useProfileCustomization("user-1", false));
    renderHook(() => useProfileCustomization(null));

    expect(mockGetCached).not.toHaveBeenCalled();
    expect(mockRequest).not.toHaveBeenCalled();
  });
});
