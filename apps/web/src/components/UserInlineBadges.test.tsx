import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { UserInlineBadges } from "./UserInlineBadges";

const mockGetCached = vi.fn();
const mockRequest = vi.fn();
const mockSubscribe = vi.fn(() => () => {});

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
