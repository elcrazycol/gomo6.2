/**
 * The bridge between the stories rail and the app header.
 *
 * The rail lives inside the feed page (`StoriesRail`) and the compact stack
 * lives in the header (`HeaderStoriesCompact`, `AppLayout`) — two different
 * React trees with no common parent but the app shell. Their handoff is one
 * shared `MotionValue`: the rail writes the collapse progress from the scroll
 * position, the header only listens. Neither side writes React state on a
 * scroll frame, which is the whole point — a `setState` per frame is exactly the
 * "web page with CSS transitions" feeling the motion language forbids.
 *
 * Why scroll position and not a gesture latch (unlike the profile's
 * `RecedeOnScroll`): the rail IS the top of the feed. Its visible state and the
 * page scroll cannot disagree — scrolling back up physically brings the rail
 * under the header again, so a latch would only delay what the finger already
 * did. Keeping the two in one direction (scroll → progress) also means the
 * header stack can never show a state the rail is not in.
 */
import { motionValue, type MotionValue } from "motion/react";
import { useSyncExternalStore } from "react";
import { isStoryLive, type StoryGroup } from "@/types/stories";

/** How many circles the header stack shows. */
export const STORIES_STACK_MAX = 3;

/**
 * The rail is fully collapsed (its bottom edge is under the header) at
 * `progress === 1`. The stack appears once the rail's circles are actually
 * behind the header — measured, that is ~0.8 — so the same avatar is never on
 * screen twice. The narrow hysteresis band only stops a finger resting on the
 * boundary from flickering the stack.
 */
export const STORIES_STACK_SHOW_AT = 0.8;
export const STORIES_STACK_HIDE_AT = 0.76;

/** 0 — the rail is expanded above the feed; 1 — it is swallowed by the header. */
export const storiesRailCollapse: MotionValue<number> = motionValue(0);

/**
 * Collapse progress for a scroll offset. `end` is the scroll position at which
 * the rail's bottom edge reaches the header's bottom edge; the curve is linear
 * because the rail is content: it must move exactly with the page, not ease out
 * of it (any easing here reads as the rail fighting the finger).
 */
export const collapseProgressFor = (scrollY: number, end: number): number => {
  if (!Number.isFinite(end) || end <= 0) return 0;
  if (scrollY <= 0) return 0;
  return Math.min(1, scrollY / end);
};

/**
 * The groups the header stack mirrors: the rail's own order, live slides only,
 * capped at `max`. Taking the rail's first N (rather than a "best of" pick) is
 * what makes the handoff continuous — the circles that are visibly collapsing
 * are exactly the ones that reappear in the header.
 */
export function compactStoriesGroups(
  rail: StoryGroup[],
  max = STORIES_STACK_MAX,
  now = Date.now(),
): StoryGroup[] {
  return rail.filter((group) => group.stories.some((story) => isStoryLive(story, now))).slice(0, max);
}

/**
 * Opacity of one rail slot at collapse progress `p`.
 *
 * `mirrored` slots (the ones the header will show) stay fully readable until the
 * stack is already on screen, then fade just before the header's glass swallows
 * them, so nothing ghosting through the glass. The others are gone by the time
 * the rail is halfway in: they have no continuation, and a half-visible
 * fourth circle under a glass header reads as a rendering bug.
 */
export const railSlotOpacity = (p: number, mirrored: boolean): number => {
  if (mirrored) {
    if (p <= 0.74) return 1;
    if (p >= 0.97) return 0;
    return 1 - (p - 0.74) / 0.23;
  }
  if (p <= 0.34) return 1;
  if (p >= 0.55) return 0;
  return 1 - 0.55 * ((p - 0.34) / 0.21);
};

// ─── Presence ───────────────────────────────────────────────────────────────
// The header must not render a stories stack on pages that have no rail
// (profile, board, search...). A counter instead of a boolean so nested or
// doubly-mounted rails (feed transitions keep the old view mounted briefly)
// cannot unmount someone else's presence.
let mountedRails = 0;
const presenceListeners = new Set<() => void>();

const emitPresence = () => {
  presenceListeners.forEach((listener) => listener());
};

const subscribePresence = (listener: () => void) => {
  presenceListeners.add(listener);
  return () => {
    presenceListeners.delete(listener);
  };
};

export const isStoriesRailMounted = () => mountedRails > 0;

/**
 * Marks the rail as present for as long as the returned cleanup is not called.
 * The last unmount resets the shared progress, so a rail that comes back on
 * another route starts from the expanded state instead of inheriting a stale
 * collapsed one.
 */
export function registerStoriesRail(): () => void {
  mountedRails += 1;
  emitPresence();
  return () => {
    mountedRails = Math.max(0, mountedRails - 1);
    if (mountedRails === 0) storiesRailCollapse.set(0);
    emitPresence();
  };
}

/** True while a `StoriesRail` is mounted anywhere on the current screen. */
export function useStoriesRailMounted(): boolean {
  return useSyncExternalStore(subscribePresence, isStoriesRailMounted, () => false);
}
