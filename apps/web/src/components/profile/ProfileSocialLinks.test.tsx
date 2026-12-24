import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "profile.people": "Люди",
        "profile.subscribers": "Подписчики",
        "profile.subscriptions": "Подписки",
        "profile.friends": "Друзья",
        "profile.aura": "Аура",
      })[key] ?? key,
  }),
}));

const fetchSocialCounts = vi.fn(() => Promise.resolve());
const state = {
  socialCounts: {} as Record<string, { subscribers: number | null; subscriptions: number | null; friends: number | null }>,
  fetchSocialCounts,
};

vi.mock("@/stores/friendsStore", () => ({
  useFriendsStore: (selector: (s: typeof state) => unknown) => selector(state),
}));

import { ProfileSocialLinks } from "./ProfileSocialLinks";
import type { Profile } from "@/pages/profile/types";

const profile: Profile = {
  id: "u-1",
  public_id: 7,
  username: "demo",
  bio: null,
  is_anonymous: false,
  thread_count: 0,
  post_count: 0,
  wall_post_count: 0,
  comment_count: 0,
  likes_received_count: 0,
  views_received_count: 0,
  aura: 0,
  drops: 0,
  created_at: "2026-01-01T00:00:00Z",
};

describe("ProfileSocialLinks", () => {
  it("renders each available counter as a link to its dedicated page", () => {
    state.socialCounts = {
      "u-1": { subscribers: 2, subscriptions: 3, friends: 1 },
    };
    render(
      <MemoryRouter>
        <ProfileSocialLinks profile={profile} />
      </MemoryRouter>,
    );

    expect(fetchSocialCounts).toHaveBeenCalledWith("u-1");
    expect(screen.getByRole("link", { name: /Подписчики 2/ })).toHaveAttribute(
      "href",
      "/profile/7/subscribers",
    );
    expect(screen.getByRole("link", { name: /Подписки 3/ })).toHaveAttribute(
      "href",
      "/profile/7/subscriptions",
    );
    expect(screen.getByRole("link", { name: /Друзья 1/ })).toHaveAttribute(
      "href",
      "/profile/7/friends",
    );
  });

  it("shows the aura value under the social links when allowed", () => {
    state.socialCounts = {
      "u-1": { subscribers: 2, subscriptions: 3, friends: 1 },
    };
    render(
      <MemoryRouter>
        <ProfileSocialLinks profile={{ ...profile, aura: 12.34 }} showAura />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("profile-aura")).toHaveTextContent(/Аура\s*12,3/);
  });

  it("does not show the aura value when hidden", () => {
    state.socialCounts = {
      "u-1": { subscribers: 2, subscriptions: 3, friends: 1 },
    };
    render(
      <MemoryRouter>
        <ProfileSocialLinks profile={{ ...profile, aura: 12.34 }} />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId("profile-aura")).not.toBeInTheDocument();
  });

  it("hides lists that privacy returned as null", () => {
    state.socialCounts = {
      "u-1": { subscribers: 2, subscriptions: null, friends: null },
    };
    render(
      <MemoryRouter>
        <ProfileSocialLinks profile={profile} />
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: /Подписчики 2/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Подписки/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Друзья/ })).not.toBeInTheDocument();
  });
});
