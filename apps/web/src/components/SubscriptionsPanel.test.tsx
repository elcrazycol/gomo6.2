import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { SubscriptionsPanel } from "./SubscriptionsPanel";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "profile.subscribers": "Подписчики",
        "profile.subscriptions": "Подписки",
        "profile.friends": "Друзья",
        "profile.requests": "Заявки",
        "profile.incomingRequests": "Входящие",
        "profile.outgoingRequests": "Исходящие",
        "profile.requestsEmpty": "Заявок нет",
        "profile.requestsEmptyHint": "…",
        "profile.incomingRequestsEmpty": "Входящих заявок нет",
        "profile.outgoingRequestsEmpty": "Исходящих заявок нет",
        "profile.people": "Люди",
        "profile.peopleSearch": "Поиск",
        "profile.peopleNoMatches": "Никого не найдено",
        "profile.peopleError": "Ошибка",
        "profile.retry": "Повторить",
        "profile.subscribersEmpty": "Пока нет подписчиков",
        "profile.subscribersEmptyHint": "…",
        "profile.subscriptionsEmpty": "Пока нет подписок",
        "profile.subscriptionsEmptyHint": "…",
        "profile.friendsEmpty": "Пока нет друзей",
        "profile.friendsEmptyHint": "…",
        "profile.morePeople": "и ещё {{count}}",
        "profile.acceptFriendRequest": "Принять",
        "profile.declineFriendRequest": "Отклонить",
        "profile.cancelFriendRequest": "Отменить",
      })[key] ?? key,
  }),
}));

// The panel gates on the store's per-profile "loaded" flags; all list kinds are
// marked ready so the toggle renders immediately.
vi.mock("@/stores/friendsStore", () => {
  const state = {
    profileSubscribers: [],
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
    fetchProfileSubscribers: () => Promise.resolve(),
    fetchProfileSubscriptions: () => Promise.resolve(),
    fetchProfileFriends: () => Promise.resolve(),
    friendRequests: { incoming: [], outgoing: [] },
    friendRequestsLoaded: true,
    friendRequestsLoading: false,
    friendRequestsError: false,
    fetchFriendRequests: () => Promise.resolve(),
    acceptFriendRequest: () => Promise.resolve(),
    rejectFriendRequest: () => Promise.resolve(),
    cancelFriendRequest: () => Promise.resolve(),
  };
  return {
    useFriendsStore: (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
  };
});

vi.mock("@/components/SubscriptionList", () => ({
  SubscriptionList: ({ kind }: { kind: string }) => <div data-testid="list">{kind}</div>,
}));

describe("SubscriptionsPanel", () => {
  it("defaults to the subscribers list and toggles between subscriptions and friends", () => {
    render(<SubscriptionsPanel userId="u-1" isOwnProfile />);

    expect(screen.getByTestId("list")).toHaveTextContent("subscribers");

    fireEvent.click(screen.getByRole("tab", { name: /Подписки/ }));
    expect(screen.getByTestId("list")).toHaveTextContent("subscriptions");

    fireEvent.click(screen.getByRole("tab", { name: /Друзья/ }));
    expect(screen.getByTestId("list")).toHaveTextContent("friends");
  });

  it("shows the requests tab only on the owner's own profile", () => {
    const { unmount } = render(<SubscriptionsPanel userId="u-1" isOwnProfile />);
    const requestsTab = screen.getByRole("tab", { name: /Заявки/ });
    fireEvent.click(requestsTab);
    expect(screen.queryByTestId("list")).not.toBeInTheDocument();
    expect(screen.getByText("Заявок нет")).toBeInTheDocument();
    unmount();

    render(<SubscriptionsPanel userId="u-2" isOwnProfile={false} />);
    expect(screen.queryByRole("tab", { name: /Заявки/ })).not.toBeInTheDocument();
  });
});
