import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequest = vi.fn();
vi.mock("@/integrations/api/client", () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));
vi.mock("@/services/websocket", () => {
  const handlers: Record<string, Set<(m: { data?: unknown }) => void>> = {};
  return {
    wsService: {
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

import { usePassAttention } from "@/hooks/usePassAttention";
import { clearQueryCache } from "@/integrations/api/queryCache";
import { wsService } from "@/services/websocket";

function emitProgress(data: unknown) {
  (wsService as unknown as { __emit: (type: string, data: unknown) => void }).__emit(
    "progress_updated",
    data,
  );
}

describe("usePassAttention", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearQueryCache();
  });

  it("refreshes the dot count on a personal progress_updated hint", async () => {
    mockRequest.mockResolvedValueOnce({
      success: true,
      data: { daily_ready: 0, pass_ready: 0, total: 0 },
    });
    const { result } = renderHook(() => usePassAttention("u1"));
    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(1));
    expect(result.current.total).toBe(0);

    mockRequest.mockResolvedValue({
      success: true,
      data: { daily_ready: 1, pass_ready: 0, total: 1 },
    });
    act(() => {
      emitProgress({ user_id: "someone-else" });
    });
    await new Promise((r) => setTimeout(r, 250));
    expect(mockRequest).toHaveBeenCalledTimes(1);

    act(() => {
      emitProgress({ user_id: "u1" });
    });
    await waitFor(() => expect(result.current.total).toBe(1), { timeout: 2000 });
    expect(mockRequest).toHaveBeenCalledTimes(2);
  });

  it("reconciles the badge after a socket reconnect", async () => {
    mockRequest.mockResolvedValueOnce({
      success: true,
      data: { daily_ready: 0, pass_ready: 0, total: 0 },
    });
    const { result } = renderHook(() => usePassAttention("u1"));
    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(1));
    expect(result.current.total).toBe(0);

    mockRequest.mockResolvedValue({
      success: true,
      data: { daily_ready: 2, pass_ready: 0, total: 2 },
    });
    act(() => {
      (wsService as unknown as { __emit: (type: string, data: unknown) => void }).__emit(
        "connected",
        {},
      );
    });
    await waitFor(() => expect(result.current.total).toBe(2), { timeout: 2000 });
  });
});
