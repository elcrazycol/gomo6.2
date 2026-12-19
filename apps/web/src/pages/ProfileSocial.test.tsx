import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "profile.subscribers": "Подписчики",
        "profile.subscriptions": "Подписки",
        "profile.friends": "Друзья",
        "profile.requests": "Заявки",
        "profile.peopleSearch": "Поиск",
        "profile.notFoundTitle": "Профиль не найден",
        "profile.notFoundHint": "Возможно, аккаунт удалён",
        "common.back": "Назад",
      })[key] ?? key,
  }),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "u-1" } }),
}));

const summary = {
  id: "u-1",
  public_id: 7,
  username: "demo",
  display_name: "Демо",
  avatar_url: null,
  nickname_emoji_id: null,
  is_admin: false,
};

vi.mock("@/utils/profileSummaryLoader", () => ({
  getCachedProfileSummary: () => summary,
  requestProfileSummary: () => Promise.resolve(summary),
}));

const fetchSubscribers = vi.fn(() => Promise.resolve());
const storeState = {
  profileSubscribers: [{ user_id: "u-2", username: "alice", display_name: "Alice", is_online: false, is_friend: false, subscribed_at: "" }],
  profileSubscriptions: [],
  profileFriends: [],
  profileSubscribersFor: "u-1",
  profileSubscriptionsFor: "u-1",
  profileFriendsFor: "u-1",
  profileSubscribersLoading: false,
  profileSubscriptionsLoading: false,
  profileFriendsLoading: false,
  profileSubscribersError: false,
  profileSubscriptionsError: false,
  profileFriendsError: false,
  friendRequestsLoaded: false,
  friendRequestsLoading: false,
  friendRequestsError: false,
  friendRequests: { incoming: [], outgoing: [] },
  fetchProfileSubscribers: fetchSubscribers,
  fetchProfileSubscriptions: vi.fn(() => Promise.resolve()),
  fetchProfileFriends: vi.fn(() => Promise.resolve()),
  fetchFriendRequests: vi.fn(() => Promise.resolve()),
};

vi.mock("@/stores/friendsStore", () => ({
  useFriendsStore: Object.assign(
    (selector: (s: typeof storeState) => unknown) => selector(storeState),
    { getState: () => storeState },
  ),
}));

vi.mock("@/components/SubscriptionList", () => ({
  SubscriptionList: ({ kind }: { kind: string }) => <div data-testid="social-list">{kind}</div>,
}));

vi.mock("@/components/FriendRequestsList", () => ({
  FriendRequestsList: () => <div data-testid="requests-list" />,
}));

vi.mock("@/components/motion/ContentEnter", () => ({
  ContentEnter: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: () => null,
}));

import ProfileSocial from "./ProfileSocial";

function renderPage(kind: "subscribers" | "subscriptions" | "friends") {
  return render(
    <MemoryRouter initialEntries={["/profile/7/subscribers"]}>
      <Routes>
        <Route path="/profile/:userId/subscribers" element={<ProfileSocial kind={kind} />} />
        <Route path="/profile/:userId" element={<div data-testid="profile-route" />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("ProfileSocial page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders a minimal dedicated list page with a back link to the profile", () => {
    renderPage("subscribers");

    expect(screen.getByRole("heading", { name: /Подписчики/ })).toBeInTheDocument();
    expect(screen.getByTestId("social-list")).toHaveTextContent("subscribers");
    expect(screen.getByRole("link")).toHaveAttribute("href", "/profile/7");
    // Only the requested list is fetched by the page itself.
    expect(fetchSubscribers).not.toHaveBeenCalled();
  });

  it("hosts friend requests on the owner's friends page", () => {
    renderPage("friends");
    expect(screen.getByRole("tab", { name: "Заявки" })).toBeInTheDocument();
  });
});
