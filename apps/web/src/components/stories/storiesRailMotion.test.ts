import { afterEach, describe, expect, it } from "vitest";
import type { Story, StoryGroup } from "@/types/stories";
import {
  collapseProgressFor,
  compactStoriesGroups,
  isStoriesRailMounted,
  railSlotOpacity,
  registerStoriesRail,
  storiesRailCollapse,
} from "./storiesRailMotion";

const story = (overrides: Partial<Story> = {}): Story => ({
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
});

const group = (id: string, overrides: Partial<Story> = {}): StoryGroup => ({
  owner: { type: "user", id, name: id },
  stories: [story({ owner_id: id, ...overrides })],
  has_unread: !overrides.is_viewed,
});

const cleanups: Array<() => void> = [];

afterEach(() => {
  // Presence is module state: leave the registry as we found it.
  while (cleanups.length) cleanups.pop()?.();
  storiesRailCollapse.set(0);
});

describe("collapseProgressFor", () => {
  it("is 0 at the top and 1 once the rail is swallowed", () => {
    expect(collapseProgressFor(0, 120)).toBe(0);
    expect(collapseProgressFor(-40, 120)).toBe(0);
    expect(collapseProgressFor(60, 120)).toBe(0.5);
    expect(collapseProgressFor(120, 120)).toBe(1);
    expect(collapseProgressFor(400, 120)).toBe(1);
  });

  it("never divides by an unmeasured span", () => {
    expect(collapseProgressFor(50, 0)).toBe(0);
    expect(collapseProgressFor(50, -10)).toBe(0);
    expect(collapseProgressFor(50, Number.NaN)).toBe(0);
  });
});

describe("compactStoriesGroups", () => {
  it("mirrors the rail's own order, live slides only, capped", () => {
    const rail = [
      group("me"),
      group("alice"),
      group("bob"),
      group("carol"),
      group("expired", { expires_at: "2020-01-01T00:00:00.000Z" }),
    ];

    expect(compactStoriesGroups(rail).map((g) => g.owner.id)).toEqual(["me", "alice", "bob"]);
  });

  it("skips groups whose only slides expired", () => {
    const rail = [group("expired", { expires_at: "2020-01-01T00:00:00.000Z" }), group("alice")];

    expect(compactStoriesGroups(rail).map((g) => g.owner.id)).toEqual(["alice"]);
  });

  it("returns nothing when nobody has a live story", () => {
    expect(compactStoriesGroups([])).toEqual([]);
  });
});

describe("railSlotOpacity", () => {
  it("keeps mirrored slots fully readable until the header stack is up", () => {
    expect(railSlotOpacity(0, true)).toBe(1);
    expect(railSlotOpacity(0.6, true)).toBe(1);
    expect(railSlotOpacity(0.855, true)).toBeCloseTo(0.5, 5);
    expect(railSlotOpacity(1, true)).toBe(0);
  });

  it("clears unmirrored slots before the rail reaches the header", () => {
    expect(railSlotOpacity(0, false)).toBe(1);
    expect(railSlotOpacity(0.34, false)).toBe(1);
    expect(railSlotOpacity(0.445, false)).toBeCloseTo(0.725, 5);
    expect(railSlotOpacity(0.55, false)).toBe(0);
    expect(railSlotOpacity(1, false)).toBe(0);
  });
});

describe("presence registry", () => {
  it("is absent by default and present between register and cleanup", () => {
    expect(isStoriesRailMounted()).toBe(false);

    const release = registerStoriesRail();
    cleanups.push(release);
    expect(isStoriesRailMounted()).toBe(true);

    release();
    cleanups.pop();
    expect(isStoriesRailMounted()).toBe(false);
  });

  it("tolerates a second rail and only resets the progress when the last one leaves", () => {
    const first = registerStoriesRail();
    const second = registerStoriesRail();
    cleanups.push(first, second);

    storiesRailCollapse.set(0.8);
    first();
    cleanups.splice(cleanups.indexOf(first), 1);
    expect(isStoriesRailMounted()).toBe(true);
    expect(storiesRailCollapse.get()).toBe(0.8);

    second();
    cleanups.splice(cleanups.indexOf(second), 1);
    expect(isStoriesRailMounted()).toBe(false);
    expect(storiesRailCollapse.get()).toBe(0);
  });
});
