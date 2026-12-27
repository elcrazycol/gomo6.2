import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequest = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/api/client", () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

import {
  getCachedProfileSummary,
  refreshProfileSummary,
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
