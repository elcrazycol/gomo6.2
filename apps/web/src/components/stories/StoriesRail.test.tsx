import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoriesRail } from "./StoriesRail";
import { isStoriesRailMounted, storiesRailCollapse } from "./storiesRailMotion";
import { useStoriesStore } from "@/stores/storiesStore";
import type { Story, StoryGroup } from "@/types/stories";

vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: ({ alt }: { alt?: string }) => <span data-testid="avatar">{alt}</span>,
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: "me", username: "me", avatar_url: null },
    isLoading: false,
    isAuthenticated: true,
  }),
}));

vi.mock("./useStoriesRealtime", () => ({ useStoriesRealtime: () => {} }));

function story(overrides: Partial<Story> = {}): Story {
  return {
    id: "s1",
    owner_type: "user",
    owner_id: "u1",
    author_id: "u1",
    kind: "photo",
    text: "",
    privacy: "everyone",
    is_pinned: false,
    views_count: 0,
    reactions_count: 0,
    created_at: "2026-10-20T10:00:00.000Z",
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    is_viewed: false,
    is_own: false,
    my_reaction: null,
    ...overrides,
  };
}

function group(name: string, ownerId = `id-${name}`, overrides: Partial<Story> = {}): StoryGroup {
  return {
    owner: { type: "user", id: ownerId, name },
    stories: [story({ owner_id: ownerId, ...overrides })],
    has_unread: !overrides.is_viewed,
  };
}

beforeEach(() => {
  useStoriesStore.getState().reset();
  storiesRailCollapse.set(0);
});

afterEach(() => {
  storiesRailCollapse.set(0);
  useStoriesStore.getState().reset();
});

describe("StoriesRail", () => {
  it("renders your own circle plus every other owner, in the rail's order", () => {
    useStoriesStore.setState({
      rail: [group("me", "me"), group("Alice"), group("Bob")],
      railLoaded: true,
    });

    render(<StoriesRail />);

    expect(screen.getByText("Моя история")).toBeInTheDocument();
    // Name appears twice per owner: the avatar's alt and the caption.
    expect(screen.getAllByText("Alice")).toHaveLength(2);
    expect(screen.getAllByText("Bob")).toHaveLength(2);
    // Own circle stands in for the viewer even though the store's group is "me".
    expect(screen.getAllByTestId("avatar")).toHaveLength(3);
  });

  it("registers its presence for the header stack and releases it on unmount", () => {
    useStoriesStore.setState({ rail: [group("me", "me")], railLoaded: true });

    const { unmount } = render(<StoriesRail />);
    expect(isStoriesRailMounted()).toBe(true);

    unmount();
    expect(isStoriesRailMounted()).toBe(false);
  });

  it("marks exactly the slots the header mirrors (sync with its stack)", () => {
    useStoriesStore.setState({
      rail: [group("me", "me"), group("Alice"), group("Bob"), group("Carol"), group("Dave")],
      railLoaded: true,
    });

    const { container } = render(<StoriesRail />);
    const mirrored = Array.from(container.querySelectorAll<HTMLElement>("[data-rail-slot]")).map(
      (slot) => slot.dataset.railMirrored,
    );

    // own + Alice + Bob fly into the header; Carol and Dave fade out in the rail.
    expect(mirrored).toEqual(["true", "true", "true", "false", "false"]);
  });

  it("drops the empty own circle out of the mirrored set", () => {
    useStoriesStore.setState({ rail: [group("Alice"), group("Bob")], railLoaded: true });

    const { container } = render(<StoriesRail />);
    const mirrored = Array.from(container.querySelectorAll<HTMLElement>("[data-rail-slot]")).map(
      (slot) => slot.dataset.railMirrored,
    );

    expect(mirrored).toEqual(["false", "true", "true"]);
  });
});
