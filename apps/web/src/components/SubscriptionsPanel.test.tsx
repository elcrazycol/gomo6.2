import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { SubscriptionsPanel } from "./SubscriptionsPanel";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "profile.subscribers": "Подписчики",
        "profile.subscriptions": "Подписки",
        "profile.people": "Люди",
        "profile.peopleSearch": "Поиск",
        "profile.peopleNoMatches": "Никого не найдено",
        "profile.peopleError": "Ошибка",
        "profile.retry": "Повторить",
        "profile.subscribersEmpty": "Пока нет подписчиков",
        "profile.subscribersEmptyHint": "…",
        "profile.subscriptionsEmpty": "Пока нет подписок",
        "profile.subscriptionsEmptyHint": "…",
        "profile.morePeople": "и ещё {{count}}",
        "profile.friends": "Друзья",
      })[key] ?? key,
  }),
}));

// The panel gates on the store's per-profile "loaded" flags; both list kinds are
// marked ready so the toggle renders immediately.
vi.mock("@/stores/friendsStore", () => ({
  useFriendsStore: (selector: (s: unknown) => unknown) =>
    selector({
      profileSubscribers: [],
      profileSubscriptions: [],
      profileSubscribersFor: "u-1",
      profileSubscriptionsFor: "u-1",
      profileSubscribersLoading: false,
      profileSubscriptionsLoading: false,
      profileSubscribersError: false,
      profileSubscriptionsError: false,
      fetchProfileSubscribers: () => Promise.resolve(),
      fetchProfileSubscriptions: () => Promise.resolve(),
    }),
}));

vi.mock("@/components/SubscriptionList", () => ({
  SubscriptionList: ({ kind }: { kind: string }) => <div data-testid="list">{kind}</div>,
}));

describe("SubscriptionsPanel", () => {
  it("defaults to the subscribers list and toggles to subscriptions", () => {
    render(<SubscriptionsPanel userId="u-1" />);

    expect(screen.getByTestId("list")).toHaveTextContent("subscribers");

    fireEvent.click(screen.getByRole("tab", { name: /Подписки/ }));

    expect(screen.getByTestId("list")).toHaveTextContent("subscriptions");
  });
});
