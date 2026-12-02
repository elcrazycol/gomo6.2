import { useEffect, useMemo, useState } from "react";
import {
  AnimatePresence,
  motion,
  useMotionValueEvent,
  useReducedMotion,
} from "motion/react";
import { EASE_OUT_EXPO, springFor } from "@/lib/motion";
import { useStoriesStore } from "@/stores/storiesStore";
import { StoryAvatar } from "./StoryAvatar";
import {
  STORIES_STACK_HIDE_AT,
  STORIES_STACK_MAX,
  STORIES_STACK_SHOW_AT,
  compactStoriesGroups,
  storiesRailCollapse,
  useStoriesRailMounted,
} from "./storiesRailMotion";

/**
 * The compact stories stack in the app header.
 *
 * It is the far end of the rail's collapse: while the feed is scrolled the rail
 * shrinks and slides under the header (`StoriesRail`), and this stack takes over
 * with the same circles at `xs` size, overlapped. Its visibility is driven by
 * the shared collapse progress, with hysteresis, so the handoff happens exactly
 * once per direction. Tapping a circle opens that owner's story with the rail's
 * queue (`origin: "rail"`), so "next" keeps walking the same people the rail
 * would have walked.
 *
 * It renders nothing when no rail is mounted (any page but the feed), so the
 * header of the profile, a board or the search page is untouched.
 */
export function HeaderStoriesCompact() {
  const reduce = useReducedMotion();
  const mounted = useStoriesRailMounted();
  const rail = useStoriesStore((state) => state.rail);
  const groups = useMemo(() => compactStoriesGroups(rail, STORIES_STACK_MAX), [rail]);
  const [shown, setShown] = useState(false);

  // One `setState` per direction change, never per scroll frame: React bails out
  // when the boolean is unchanged, so a collapsed rail costs zero renders.
  useMotionValueEvent(storiesRailCollapse, "change", (progress) => {
    setShown((previous) =>
      previous ? progress > STORIES_STACK_HIDE_AT : progress > STORIES_STACK_SHOW_AT,
    );
  });

  // The rail can mount already collapsed (back navigation onto a restored
  // scroll position) and it can vanish on a route change — the motion value
  // does not emit in either case, so the presence change syncs the state.
  useEffect(() => {
    setShown(mounted && storiesRailCollapse.get() > STORIES_STACK_HIDE_AT);
  }, [mounted]);

  if (!mounted || groups.length === 0) return null;

  return (
    <AnimatePresence initial={false}>
      {shown && (
        <motion.div
          key="header-stories"
          data-testid="header-stories-stack"
          initial={reduce ? false : { opacity: 0, scale: 0.78, x: -6 }}
          animate={{ opacity: 1, scale: 1, x: 0 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.78, x: -6 }}
          transition={{
            ...springFor("snappy", reduce),
            opacity: { duration: reduce ? 0 : 0.14, ease: EASE_OUT_EXPO },
          }}
          className="flex shrink-0 items-center -space-x-1.5"
        >
          {groups.map((group, index) => (
            // Earlier groups are the unread ones: keep them on top of the stack.
            <span
              key={`${group.owner.type}:${group.owner.id}`}
              className="relative inline-flex"
              style={{ zIndex: groups.length - index }}
            >
              <StoryAvatar
                ownerType={group.owner.type}
                ownerId={group.owner.id}
                ownerName={group.owner.name}
                avatarUrl={group.owner.avatar_url}
                userId={group.owner.type === "user" ? group.owner.id : undefined}
                stories={group.stories}
                size="xxs"
                origin="rail"
              />
            </span>
          ))}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
