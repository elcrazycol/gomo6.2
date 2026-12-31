import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { UserInlineBadges, UserLevelBadge } from "./UserInlineBadges";

const mockGetCached = vi.fn();
const mockRequest = vi.fn();
let summaryListener: (() => void) | null = null;
const mockSubscribe = vi.fn((listener: () => void) => {
  summaryListener = listener;
  return () => {
    if (summaryListener === listener) summaryListener = null;
  };
});

vi.mock("@/utils/profileSummaryLoader", () => ({
  getCachedProfileSummary: (...args: unknown[]) => mockGetCached(...args),
  requestProfileSummary: (...args: unknown[]) => mockRequest(...args),
  subscribeProfileSummaries: (listener: unknown) =>
    (mockSubscribe as unknown as (l: unknown) => () => void)(listener),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/components/NicknameEmoji", () => ({
  NicknameEmoji: ({ emojiId }: { emojiId: string }) => <span data-testid="nickname-emoji">{emojiId}</span>,
}));

vi.mock("@/components/NicknameGift", () => ({
  NicknameGift: ({ gift }: { gift: { gift_name?: string } }) => (
    <span data-testid="nickname-gift">{gift.gift_name}</span>
  ),
}));

vi.mock("@/components/AdminBadge", () => ({
  AdminBadge: ({ userId }: { userId: string }) => <span data-testid="admin-badge">{userId}</span>,
}));

vi.mock("@/components/profile/BadgeFace", () => ({
  BadgeFace: ({ trophy }: { trophy: { name: string } }) => (
    <span data-testid="badge-face">{trophy.name}</span>
  ),
  badgeSearchText: () => "badge",
}));

describe("UserInlineBadges", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    summaryListener = null;
    mockRequest.mockResolvedValue(null);
  });

  it("renders emoji, featured badge and admin badge with admin always rightmost", () => {
    mockGetCached.mockReturnValue({
      id: "u1",
      username: "alice",
      is_admin: true,
      nickname_emoji_id: "emoji-1",
      featured_badge: {
        ref: "milestone:b_featured:1",
        kind: "milestone",
        group_key: "b_featured",
        icon: "crown",
        level: 1,
        max_level: 1,
        tier: "rare",
        name: "Featured",
      },
    });

    render(<UserInlineBadges userId="u1" emojiId="emoji-1" />);

    const badges = screen.getByTestId("user-inline-badges");
    const ids = Array.from(badges.children).map((el) => el.getAttribute("data-testid"));
    expect(ids).toEqual(["nickname-emoji", "featured-badge", "admin-badge"]);
  });

  it("keeps the admin badge rightmost even with the nickname gift present", () => {
    mockGetCached.mockReturnValue({
      id: "u1",
      username: "alice",
      is_admin: true,
      nickname_emoji_id: "emoji-1",
      featured_badge: {
        ref: "milestone:b_featured:1",
        kind: "milestone",
        group_key: "b_featured",
        icon: "crown",
        level: 1,
        max_level: 1,
        tier: "rare",
        name: "Featured",
      },
      nickname_gift: { id: "g1", gift_id: "c1", gift_name: "podarok" },
    });

    render(<UserInlineBadges userId="u1" emojiId="emoji-1" />);

    const badges = screen.getByTestId("user-inline-badges");
    const ids = Array.from(badges.children).map((el) => el.getAttribute("data-testid"));
    expect(ids).toEqual(["nickname-emoji", "featured-badge", "nickname-gift", "admin-badge"]);
  });

  it("resolves the featured badge from the shared summary without extra requests", () => {
    mockGetCached.mockReturnValue({
      id: "u1",
      username: "alice",
      is_admin: false,
      featured_badge: {
        ref: "award:grant-1",
        kind: "award",
        icon: "star",
        level: 1,
        max_level: 1,
        tier: "mythic",
        name: "Special",
        custom_art_url: "/art.png",
      },
    });

    render(<UserInlineBadges userId="u1" />);

    expect(screen.getByTestId("badge-face")).toHaveTextContent("Special");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("hides the featured badge when requested (e.g. own profile edit mode)", () => {
    mockGetCached.mockReturnValue({
      id: "u1",
      username: "alice",
      is_admin: false,
      featured_badge: {
        ref: "milestone:b_featured:1",
        kind: "milestone",
        icon: "crown",
        level: 1,
        tier: "rare",
        name: "Featured",
      },
    });

    render(<UserInlineBadges userId="u1" hideFeatured />);

    expect(screen.queryByTestId("featured-badge")).not.toBeInTheDocument();
    expect(screen.getByTestId("admin-badge")).toBeInTheDocument();
  });
});

describe("UserLevelBadge", () => {
  it("refetches the summary and repaints the new level after invalidation", async () => {
    mockGetCached.mockReturnValue({ id: "u1", username: "alice", is_admin: false, pass_level: 6 });
    mockRequest.mockResolvedValueOnce({
      id: "u1",
      username: "alice",
      is_admin: false,
      pass_level: 7,
      pass_level_xp: 10,
      pass_level_span: 250,
    });

    render(<UserLevelBadge userId="u1" />);
    await waitFor(() => expect(screen.getByTestId("pass-level-badge")).toHaveTextContent("6"));

    // Invalidation drops the cache entry; the badge stays painted and asks for
    // a fresh summary instead of going blank or waiting for the 5-minute TTL.
    mockGetCached.mockReturnValue(null);
    act(() => {
      summaryListener?.();
    });

    await waitFor(() => expect(screen.getByTestId("pass-level-badge")).toHaveTextContent("7"));
    expect(mockRequest).toHaveBeenCalledWith("u1");
  });

  it("keeps the painted level badge when a refresh resolves null (transient/guest response)", async () => {
    mockGetCached.mockReturnValue({ id: "u1", username: "alice", is_admin: false, pass_level: 6 });
    mockRequest.mockResolvedValue(null);

    render(<UserLevelBadge userId="u1" />);
    await waitFor(() => expect(screen.getByTestId("pass-level-badge")).toHaveTextContent("6"));

    mockGetCached.mockReturnValue(null);
    act(() => {
      summaryListener?.();
    });
    await waitFor(() => expect(mockRequest).toHaveBeenCalledWith("u1"));
    expect(screen.getByTestId("pass-level-badge")).toHaveTextContent("6");
  });
});
