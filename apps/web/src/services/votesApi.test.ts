import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockRawRequest,
  mockGetToken,
  mockGetCSRFToken,
  mockTryRefreshToken,
} = vi.hoisted(() => ({
  mockRawRequest: vi.fn(),
  mockGetToken: vi.fn(),
  mockGetCSRFToken: vi.fn(),
  mockTryRefreshToken: vi.fn(),
}));

vi.mock("@/integrations/api/client", () => ({
  apiClient: {
    rawRequest: (...args: unknown[]) => mockRawRequest(...args),
    getToken: () => mockGetToken(),
    getCSRFToken: () => mockGetCSRFToken(),
    tryRefreshToken: (...args: unknown[]) => mockTryRefreshToken(...args),
  },
}));

import { votesApi } from "./votesApi";

describe("votesApi.batch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRawRequest.mockResolvedValue({
      success: true,
      data: [{ thread_id: "t1", vote_score: 7, my_vote: 1, upvotes_count: 7, downvotes_count: 0 }],
    });
  });

  it("restores the session token before the optional-auth RPC when only cookies exist", async () => {
    mockGetToken.mockReturnValueOnce(null);
    mockGetCSRFToken.mockReturnValueOnce("csrf-token");
    mockTryRefreshToken.mockResolvedValueOnce("fresh-access");

    const rows = await votesApi.batch("thread", ["t1"], "me");

    expect(mockTryRefreshToken).toHaveBeenCalledTimes(1);
    expect(mockRawRequest).toHaveBeenCalledTimes(1);
    expect(rows).toEqual([
      { id: "t1", vote_score: 7, my_vote: 1, upvotes_count: 7, downvotes_count: 0 },
    ]);
  });

  it("does not refresh when a bearer token is already in memory", async () => {
    mockGetToken.mockReturnValueOnce("access-token");

    await votesApi.batch("thread", ["t1"], "me");

    expect(mockTryRefreshToken).not.toHaveBeenCalled();
    expect(mockRawRequest).toHaveBeenCalledTimes(1);
  });

  it("stays a guest request when there is no session hint at all", async () => {
    mockGetToken.mockReturnValueOnce(null);
    mockGetCSRFToken.mockReturnValueOnce(null);

    await votesApi.batch("thread", ["t1"], null);

    expect(mockTryRefreshToken).not.toHaveBeenCalled();
    expect(mockRawRequest).toHaveBeenCalledTimes(1);
  });
});
