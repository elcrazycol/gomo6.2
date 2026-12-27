import { renderHook } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useProfileRealtimeInvalidation } from "./useProfileRealtimeInvalidation";

const mockOn = vi.fn();
const mockSubscribeToFeed = vi.fn();
const mockEnsureConnected = vi.fn();
let socketConnected = true;

vi.mock("@/services/websocket", () => ({
  wsService: {
    on: (...args: unknown[]) => mockOn(...args),
    subscribeToFeed: () => mockSubscribeToFeed(),
    ensureConnected: () => mockEnsureConnected(),
    get connected() {
      return socketConnected;
    },
  },
}));

const mockDispatch = vi.fn();
vi.mock("@/utils/profileCustomization", () => ({
  dispatchProfileCacheInvalidate: (...args: unknown[]) => mockDispatch(...args),
}));

const mockInvalidateProfileSummary = vi.fn();
vi.mock("@/utils/profileSummaryLoader", () => ({
  invalidateProfileSummary: (...args: unknown[]) => mockInvalidateProfileSummary(...args),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockOn.mockReturnValue(() => {});
  socketConnected = true;
});

describe("useProfileRealtimeInvalidation", () => {
  it("re-broadcasts a server profile_updated as the local invalidate event", () => {
    renderHook(() => useProfileRealtimeInvalidation());

    expect(mockOn).toHaveBeenCalledWith("profile_updated", expect.any(Function));

    // Simulate the server broadcast arriving.
    const handler = mockOn.mock.calls[0][1] as (msg: unknown) => void;
    handler({ type: "profile_updated", data: { user_id: "user-2" } });

    // The changed user id must be forwarded so caches invalidate scoped, not
    // every mounted profile on every client.
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch).toHaveBeenCalledWith("user-2");
  });

  it("falls back to a global invalidation when the payload has no user id", () => {
    renderHook(() => useProfileRealtimeInvalidation());

    const handler = mockOn.mock.calls[0][1] as (msg: unknown) => void;
    handler({ type: "profile_updated", data: {} });

    expect(mockDispatch).toHaveBeenCalledWith(undefined);
  });

  it("unsubscribes when it unmounts", () => {
    const unsubscribe = vi.fn();
    mockOn.mockReturnValue(unsubscribe);

    const { unmount } = renderHook(() => useProfileRealtimeInvalidation());
    unmount();

    // One subscription per realtime event (profile/progress lifecycle events).
    expect(unsubscribe).toHaveBeenCalledTimes(4);
  });

  it("invalidates the profile summary when the pass level changes", () => {
    renderHook(() => useProfileRealtimeInvalidation());

    const call = mockOn.mock.calls.find(([type]) => type === "progress_updated");
    expect(call).toBeTruthy();
    const handler = call![1] as (msg: unknown) => void;
    handler({ type: "progress_updated", data: { user_id: "user-1" } });

    // Level circle left of the nickname lives in the profile summary.
    expect(mockInvalidateProfileSummary).toHaveBeenCalledWith("user-1");
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it("repairs a dead socket and resyncs caches when the tab comes back", () => {
    // A viewer whose socket died while the tab was hidden may have missed
    // profile_updated events and would otherwise keep the stale nickname.
    socketConnected = false;
    renderHook(() => useProfileRealtimeInvalidation());

    document.dispatchEvent(new Event("visibilitychange"));

    // Mount also primes the feed room (idempotent) and recovery re-subscribes.
    expect(mockSubscribeToFeed).toHaveBeenCalledTimes(2);
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockEnsureConnected).toHaveBeenCalledTimes(1);
  });

  it("leaves a live socket alone (events arrived as they happened)", () => {
    socketConnected = true;
    renderHook(() => useProfileRealtimeInvalidation());

    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));

    expect(mockDispatch).not.toHaveBeenCalled();
    expect(mockEnsureConnected).not.toHaveBeenCalled();
  });

  it("recovers when the network comes back", () => {
    socketConnected = false;
    renderHook(() => useProfileRealtimeInvalidation());

    window.dispatchEvent(new Event("online"));

    expect(mockEnsureConnected).toHaveBeenCalledTimes(1);
  });

  it("repairs a socket that died while the tab stayed open", () => {
    // No visibility/focus/online event will ever fire for a foreground tab whose
    // backoff gave up; the slow tick is the only thing that brings it back.
    vi.useFakeTimers();
    try {
      socketConnected = false;
      renderHook(() => useProfileRealtimeInvalidation());

      vi.advanceTimersByTime(45_000);

      expect(mockEnsureConnected).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("subscribes to the feed room on mount (survives logout/login)", () => {
    renderHook(() => useProfileRealtimeInvalidation());
    expect(mockSubscribeToFeed).toHaveBeenCalledTimes(1);
  });

  it("invalidates caches on reconnect after a disconnect", () => {
    renderHook(() => useProfileRealtimeInvalidation());

    const findHandler = (type: string) => {
      const call = mockOn.mock.calls.find(([t]) => t === type);
      expect(call).toBeTruthy();
      return call![1] as (msg: unknown) => void;
    };
    findHandler("disconnected")({ type: "disconnected", data: {} });
    expect(mockDispatch).not.toHaveBeenCalled();

    findHandler("connected")({ type: "connected", data: {} });
    expect(mockDispatch).toHaveBeenCalledTimes(1);
  });

  it("stops listening when it unmounts", () => {
    socketConnected = false;
    const { unmount } = renderHook(() => useProfileRealtimeInvalidation());
    unmount();

    window.dispatchEvent(new Event("online"));

    expect(mockEnsureConnected).not.toHaveBeenCalled();
  });
});
