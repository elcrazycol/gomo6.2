import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequest = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/api/client", () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

import {
  getCachedProfileSummary,
  invalidateProfileSummary,
  refreshProfileSummary,
  requestProfileSummary,
  resetProfileSummaryLoader,
  type ProfileSummary,
} from "./profileSummaryLoader";

const ADMIN: ProfileSummary = {
  id: "u-admin",
  username: "admin",
  is_admin: true,
  roles: ["admin"],
};

describe("refreshProfileSummary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetProfileSummaryLoader();
  });

  it("fetches roles through the authenticated API client and caches the result", async () => {
    mockRequest.mockResolvedValue({ data: [ADMIN] });

    const summary = await refreshProfileSummary("u-admin");

    expect(mockRequest).toHaveBeenCalledWith("/api/v1/profiles/summary?ids=u-admin");
    expect(summary?.roles).toEqual(["admin"]);
    expect(getCachedProfileSummary("u-admin")?.is_admin).toBe(true);
  });

  it("bypasses a stale guest summary on each refresh", async () => {
    mockRequest.mockResolvedValueOnce({ data: [{ id: "u-admin", username: "admin", is_admin: false }] });
    await refreshProfileSummary("u-admin");
    expect(getCachedProfileSummary("u-admin")?.is_admin).toBe(false);

    mockRequest.mockResolvedValueOnce({ data: [ADMIN] });
    await refreshProfileSummary("u-admin");
    expect(getCachedProfileSummary("u-admin")?.roles).toEqual(["admin"]);
    expect(mockRequest).toHaveBeenCalledTimes(2);
  });
});

describe("requestProfileSummary invalidation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetProfileSummaryLoader();
  });

  it("does not resolve an in-flight request with null when the cache is invalidated", async () => {
    let resolveFetch: ((value: Response) => void) | null = null;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const pending = requestProfileSummary("u-live");
      // Wait for the batching macrotask to start the fetch.
      await new Promise((resolve) => setTimeout(resolve, 0));
      invalidateProfileSummary("u-live");

      // The request must stay pending for the fresh generation instead of
      // resolving null (which used to hide the badge until the next fetch).
      let settled = false;
      void pending.then(() => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(settled).toBe(false);

      resolveFetch?.(new Response(JSON.stringify({
        success: true,
        data: [{ id: "u-live", username: "live", is_admin: true, pass_level: 9 }],
      }), { status: 200, headers: { "Content-Type": "application/json" } }));

      await pending;
      expect(getCachedProfileSummary("u-live")?.is_admin).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
