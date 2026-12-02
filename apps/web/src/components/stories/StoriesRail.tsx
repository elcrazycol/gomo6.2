import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import {
  motion,
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
  useTransform,
  type MotionValue,
} from "motion/react";
import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/hooks/useAuth";
import { useStoriesStore } from "@/stores/storiesStore";
import { StoryAvatar } from "./StoryAvatar";
import { useStoriesRealtime } from "./useStoriesRealtime";
import { StoriesRailSkeleton } from "@/components/skeletons/ContentSkeletons";
import {
  STORIES_STACK_MAX,
  collapseProgressFor,
  compactStoriesGroups,
  railSlotOpacity,
  registerStoriesRail,
  storiesRailCollapse,
} from "./storiesRailMotion";
import type { StoryGroup } from "@/types/stories";

/** One slot is `w-[76px]` plus the row's `gap-4`; used until the real step is measured. */
const SLOT_STEP_FALLBACK = 76;
/** Distance between circle centres once the circles are stacked in the header. */
const STACKED_STEP = 18;
/** Circle size at the end of the collapse — the header stack's `xxs` avatars (24 / 40). */
const STACKED_SCALE = 0.6;
/** The end of the collapse, in px of scroll; refined by measuring the rail. */
const COLLAPSE_END_FALLBACK = 96;

/**
 * The stories rail above the feed — the same shape as Telegram's: your own
 * circle first (with "+" when you have nothing live), then everyone with an
 * unseen story, then the rest, newest first.
 *
 * Scrolling the feed down draws the rail into the header: the labels and the
 * slots that do not fit the header stack fade out first, the remaining circles
 * shrink and slide over each other, and `HeaderStoriesCompact` takes over at the
 * top (see `storiesRailMotion.ts` for why the handoff is driven by the scroll
 * position instead of a gesture latch). Scrolling back up plays it in reverse —
 * the rail is content, so it returns exactly where the page puts it.
 *
 * The rail is fetched once per session and refreshed by the realtime bridge
 * when someone in it publishes.
 */
export function StoriesRail() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const rail = useStoriesStore((state) => state.rail);
  const openComposer = useStoriesStore((state) => state.openComposer);
  useStoriesRealtime(user?.id);
  const railLoaded = useStoriesStore((state) => state.railLoaded);
  const loadRail = useStoriesStore((state) => state.loadRail);

  const navRef = useRef<HTMLElement | null>(null);
  // Document scroll at which the rail is completely under the header.
  const endRef = useRef(COLLAPSE_END_FALLBACK);
  // Distance between two slots in the flow. Measured, because the rail's
  // spacing is the sort of thing a stylesheet change silently moves.
  const stepRef = useRef(SLOT_STEP_FALLBACK);
  const reduce = useReducedMotion();
  const { scrollY } = useScroll();

  useEffect(() => {
    if (!user?.id) return;
    void loadRail().catch(() => undefined);
  }, [user?.id, loadRail]);

  // Presence is what tells the header it may render a compact stack at all.
  useEffect(() => {
    if (!user?.id) return;
    return registerStoriesRail();
  }, [user?.id]);

  const measure = useCallback(() => {
    const el = navRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const headerHeight =
      parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--app-header-height"),
      ) || 60;
    // Fully collapsed the moment the rail's bottom edge has passed the header.
    endRef.current = Math.max(
      1,
      rect.bottom + window.scrollY - headerHeight,
    );
    const first = el.querySelector<HTMLElement>('[data-rail-slot="0"]');
    const second = el.querySelector<HTMLElement>('[data-rail-slot="1"]');
    if (first && second) {
      const step = second.offsetLeft - first.offsetLeft;
      if (step > 0) stepRef.current = step;
    }
    // Landing on a restored scroll position (back navigation) must not wait for
    // the first wheel event to know the rail is already collapsed.
    storiesRailCollapse.set(collapseProgressFor(window.scrollY, endRef.current));
  }, []);

  // Re-measure after every render (the rail grows when the data arrives) and on
  // resize; scrolling never re-renders, so this is not a hot path.
  useLayoutEffect(() => {
    measure();
  });
  useEffect(() => {
    const ro = new ResizeObserver(() => measure());
    if (navRef.current) ro.observe(navRef.current);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure]);

  useMotionValueEvent(scrollY, "change", (y) => {
    storiesRailCollapse.set(collapseProgressFor(y, endRef.current));
  });

  const ownGroup = useMemo(
    () => rail.find((group) => group.owner.type === "user" && group.owner.id === user?.id),
    [rail, user?.id],
  );
  // Exactly the groups the header mirrors, in the rail's own order.
  const stacked = useMemo(() => compactStoriesGroups(rail, STORIES_STACK_MAX), [rail]);
  const rankOf = useCallback(
    (group: StoryGroup | undefined): number | null => {
      if (!group) return null;
      const rank = stacked.findIndex(
        (candidate) =>
          candidate.owner.type === group.owner.type && candidate.owner.id === group.owner.id,
      );
      return rank === -1 ? null : rank;
    },
    [stacked],
  );

  if (!user?.id) return null;
  if (!railLoaded && rail.length === 0) {
    // Skeleton keeps the page from jumping once the rail arrives.
    return <StoriesRailSkeleton />;
  }

  const ownName = ownGroup?.owner.name || user.username || t("stories.you");
  const otherGroups = rail.filter(
    (group) => !(group.owner.type === "user" && group.owner.id === user.id),
  );

  return (
    <nav ref={navRef} aria-label={t("stories.railTitle")} className="mb-2.5">
      <div className="flex gap-2 overflow-x-auto px-0.5 py-[6px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <RailSlot
          progress={storiesRailCollapse}
          index={0}
          stackRank={rankOf(ownGroup)}
          step={stepRef}
          reduce={reduce}
          labelClassName="w-full truncate text-center text-[10px] leading-[13px] text-foreground"
          label={t("stories.yourStory")}
          avatar={
            <div className="relative">
              <StoryAvatar
                ownerType="user"
                ownerId={user.id}
                ownerName={ownName}
                avatarUrl={user.avatar_url}
                userId={user.id}
                stories={ownGroup?.stories ?? []}
                showAdd
                size="sm"
                origin="rail"
              />
              {/* With a live story the "+" moves to a sibling button: the ring
                  stays a viewer entry point, and a second slide is one tap away
                  without hiding the entry point behind a menu. */}
              {ownGroup && ownGroup.stories.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    openComposer({ ownerType: "user", ownerId: user.id, ownerName: ownName })
                  }
                  aria-label={t("stories.addYourStory")}
                  title={t("stories.addYourStory")}
                  className="absolute -bottom-0.5 -right-1 grid h-4 w-4 place-items-center rounded-full border-2 border-background bg-primary text-primary-foreground transition-transform hover:scale-105"
                >
                  <Plus className="h-2.5 w-2.5" strokeWidth={3} />
                </button>
              )}
            </div>
          }
        />

        {otherGroups.map((group, index) => (
          <RailSlot
            key={`${group.owner.type}:${group.owner.id}`}
            progress={storiesRailCollapse}
            // +1: slot 0 is the viewer's own circle.
            index={index + 1}
            stackRank={rankOf(group)}
            step={stepRef}
            reduce={reduce}
            labelClassName={`w-full truncate text-center text-[10px] leading-[13px] ${
              group.has_unread ? "font-semibold text-foreground" : "text-muted-foreground"
            }`}
            label={group.owner.name}
            avatar={
              <StoryAvatar
                ownerType={group.owner.type}
                ownerId={group.owner.id}
                ownerName={group.owner.name}
                avatarUrl={group.owner.avatar_url}
                userId={group.owner.type === "user" ? group.owner.id : undefined}
                stories={group.stories}
                size="sm"
                origin="rail"
              />
            }
          />
        ))}
      </div>
    </nav>
  );
}

interface RailSlotProps {
  progress: MotionValue<number>;
  /** Position in the rail — slot 0 is the viewer's own circle. */
  index: number;
  /** 0-based rank in the header stack, or null when this slot does not survive the collapse. */
  stackRank: number | null;
  /** Measured distance between two slots, in flow (untransformed) px. */
  step: { current: number };
  reduce: boolean | null;
  avatar: ReactNode;
  label: ReactNode;
  labelClassName: string;
}

/**
 * One circle + its caption. Only the inner wrapper is transformed, so the flow
 * keeps its geometry (the row stays scrollable and the page never reflows):
 * scale toward the header-stack size, slide left by the stacking step, lift a
 * little, and fade out just before the header's glass swallows it.
 */
function RailSlot({
  progress,
  index,
  stackRank,
  step,
  reduce,
  avatar,
  label,
  labelClassName,
}: RailSlotProps) {
  const scale = useTransform(progress, (p) => (reduce ? 1 : 1 - (1 - STACKED_SCALE) * p));
  const x = useTransform(progress, (p) => {
    if (reduce || stackRank === null) return 0;
    return -stackRank * p * Math.max(0, step.current - STACKED_STEP);
  });
  // A small lift sells the suction; kept within the row's 2px padding so the
  // scroll container never clips the circle's top edge.
  const y = useTransform(progress, (p) => (reduce ? 0 : -p * 2));
  // Slots that the header does not mirror are gone before the rail reaches it;
  // the three that are mirrored stay readable until the stack can take over.
  const opacity = useTransform(progress, (p) => railSlotOpacity(p, stackRank !== null));
  const labelOpacity = useTransform(progress, [0, 0.38], [1, 0]);

  return (
    <motion.div
      data-rail-slot={index}
      data-rail-mirrored={stackRank !== null ? "true" : "false"}
      style={{ scale, x, y, opacity }}
      className="flex w-[68px] shrink-0 flex-col items-center gap-1"
    >
      {avatar}
      <motion.span style={{ opacity: labelOpacity }} className={labelClassName}>
        {label}
      </motion.span>
    </motion.div>
  );
}
