import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";

vi.mock("react-router-dom", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: () => <span data-testid="avatar" />,
}));
vi.mock("@/components/OnlineStatus", () => ({ OnlineStatus: () => null }));
vi.mock("@/components/NicknameEmoji", () => ({ NicknameEmoji: () => null }));
vi.mock("@/hooks/useRealtimeStatus", () => ({
  useRealtimeOnlineStatus: () => new Map(),
}));

const subscribers = Array.from({ length: 7 }, (_, i) => ({
  user_id: `u-${i}`,
  username: `user${i}`,
  display_name: `User ${i}`,
  is_online: false,
  is_friend: false,
  subscribed_at: "2025-01-01T00:00:00Z",
}));

vi.mock("@/stores/friendsStore", () => ({
  useFriendsStore: (selector: (s: unknown) => unknown) =>
    selector({ profileSubscribers: subscribers, profileSubscriptions: [], profileFriends: [] }),
}));

import { SubscriptionList } from "./SubscriptionList";

describe("SubscriptionList", () => {
  it("caps the rendered rows at the limit and shows how many are hidden", () => {
    render(<SubscriptionList kind="subscribers" limit={5} />);

    expect(screen.getByText("User 0")).toBeInTheDocument();
    expect(screen.getByText("User 4")).toBeInTheDocument();
    expect(screen.queryByText("User 5")).not.toBeInTheDocument();
    expect(screen.getByText("и ещё 2")).toBeInTheDocument();
  });

  it("filters by display name and username", () => {
    render(<SubscriptionList kind="subscribers" query="user3" />);

    expect(screen.getByText("User 3")).toBeInTheDocument();
    expect(screen.queryByText("User 4")).not.toBeInTheDocument();
    expect(screen.queryByText(/и ещё/)).not.toBeInTheDocument();
  });

  it("shows skeletons while the list is loading", () => {
    render(<SubscriptionList kind="subscribers" loading />);

    expect(screen.queryByText("User 0")).not.toBeInTheDocument();
    expect(screen.queryByText("Пока нет подписчиков")).not.toBeInTheDocument();
  });

  it("offers a retry instead of an empty list on error", () => {
    const onRetry = vi.fn();
    render(<SubscriptionList kind="subscribers" error onRetry={onRetry} />);

    fireEvent.click(screen.getByRole("button", { name: /Повторить/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("renders the full list when no limit is given", () => {
    render(<SubscriptionList kind="subscribers" />);

    expect(screen.getByText("User 6")).toBeInTheDocument();
    expect(screen.queryByText(/и ещё/)).not.toBeInTheDocument();
  });
});
