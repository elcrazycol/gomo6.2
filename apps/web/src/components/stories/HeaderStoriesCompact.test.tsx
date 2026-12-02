import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HeaderStoriesCompact } from "./HeaderStoriesCompact";
import { registerStoriesRail, storiesRailCollapse } from "./storiesRailMotion";
import { useStoriesStore } from "@/stores/storiesStore";
import type { Story, StoryGroup } from "@/types/stories";

vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: ({ alt }: { alt?: string }) => <span data-testid="avatar">{alt}</span>,
}));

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

function group(name: string, overrides: Partial<Story> = {}): StoryGroup {
  return {
    owner: { type: "user", id: `id-${name}`, name },
    stories: [story({ owner_id: `id-${name}`, ...overrides })],
    has_unread: !overrides.is_viewed,
  };
}

function seedRail(rail: StoryGroup[]) {
  useStoriesStore.setState({ rail, railLoaded: true });
}

let release: (() => void) | null = null;

beforeEach(() => {
  useStoriesStore.getState().reset();
  storiesRailCollapse.set(0);
});

afterEach(() => {
  release?.();
  release = null;
  storiesRailCollapse.set(0);
  useStoriesStore.getState().reset();
});

describe("HeaderStoriesCompact", () => {
  it("renders nothing when no rail is mounted (any page but the feed)", () => {
    seedRail([group("Alice")]);

    render(<HeaderStoriesCompact />);

    expect(screen.queryByTestId("header-stories-stack")).not.toBeInTheDocument();
  });

  it("stays hidden while the rail is still expanded", () => {
    seedRail([group("Alice")]);
    release = registerStoriesRail();

    render(<HeaderStoriesCompact />);

    expect(screen.queryByTestId("header-stories-stack")).not.toBeInTheDocument();
  });

  it("takes over once the rail has collapsed, showing at most three circles", async () => {
    seedRail([group("Alice"), group("Bob"), group("Carol"), group("Dave")]);
    release = registerStoriesRail();

    render(<HeaderStoriesCompact />);
    await act(async () => {
      storiesRailCollapse.set(0.9);
    });

    const stack = screen.getByTestId("header-stories-stack");
    expect(stack).toBeInTheDocument();
    expect(within(stack).getAllByTestId("avatar")).toHaveLength(3);
    expect(screen.queryByText("Dave")).not.toBeInTheDocument();
  });

  it("keeps the stack through the hysteresis band and hides it on the way back", async () => {
    seedRail([group("Alice")]);
    release = registerStoriesRail();

    render(<HeaderStoriesCompact />);
    await act(async () => {
      storiesRailCollapse.set(0.9);
    });
    expect(screen.getByTestId("header-stories-stack")).toBeInTheDocument();

    // Inside the band: still shown, no flicker at the boundary.
    await act(async () => {
      storiesRailCollapse.set(0.78);
    });
    expect(screen.getByTestId("header-stories-stack")).toBeInTheDocument();

    // As soon as the rail's own circles are back in view the stack must be gone —
    // two copies of the same avatar on screen read as a bug.
    await act(async () => {
      storiesRailCollapse.set(0.7);
    });
    await waitFor(() =>
      expect(screen.queryByTestId("header-stories-stack")).not.toBeInTheDocument(),
    );
  });

  it("opens the tapped owner's story with the rail queue", async () => {
    seedRail([group("Alice"), group("Bob")]);
    release = registerStoriesRail();

    render(<HeaderStoriesCompact />);
    await act(async () => {
      storiesRailCollapse.set(0.9);
    });

    fireEvent.click(screen.getByRole("button", { name: /Alice/ }));

    expect(useStoriesStore.getState().viewer).toMatchObject({
      ownerType: "user",
      ownerId: "id-Alice",
      storyId: "s1",
      origin: "rail",
    });
  });

  it("disappears when the rail unmounts on a route change", async () => {
    seedRail([group("Alice")]);
    const unregister = registerStoriesRail();

    render(<HeaderStoriesCompact />);
    await act(async () => {
      storiesRailCollapse.set(0.9);
    });
    expect(screen.getByTestId("header-stories-stack")).toBeInTheDocument();

    await act(async () => {
      unregister();
    });

    expect(screen.queryByTestId("header-stories-stack")).not.toBeInTheDocument();
  });
});
