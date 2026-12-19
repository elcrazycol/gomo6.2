import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  motion,
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
  useTransform,
  type MotionValue,
} from "motion/react";
import { EyeOff, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/hooks/useAuth";
import { useStoriesStore } from "@/stores/storiesStore";
import { useStoriesRailHidden } from "@/hooks/useStoriesRailHidden";
import { useMotionOff } from "@/hooks/useTransitionStyle";
import { setStoriesRailHidden } from "@/lib/storiesRailPref";
import { EASE_OUT_EXPO } from "@/lib/motion";
import { hapticTick } from "@/lib/haptics";
import { cn } from "@/lib/utils";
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
/** Hold duration that opens the minimal rail menu (works on mouse + touch). */
const LONG_PRESS_MS = 420;
/** Phase 1 — the other tiles slide up and fade while our own tile stays. */
const CLEAR_PHASE_MS = 200;
/** Own tile flies to the header menu/settings target and fades out. */
const FLIGHT_MS = 480;
/** Fallback in case motion's completion callback is skipped (hidden tab/tests). */
const FLIGHT_FALLBACK_MS = FLIGHT_MS + 180;

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

/** The header destination for the flying own-story tile. */
const findHideTarget = (): HTMLElement | null => {
  const candidates = [
    document.querySelector<HTMLElement>('[data-testid="mobile-menu-trigger"]'),
    document.querySelector<HTMLElement>('header a[href="/settings"]'),
  ];
  for (const el of candidates) {
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return el;
  }
  return null;
};

interface RailMenuState {
  x: number;
  y: number;
}

interface RailFlight {
  left: number;
  top: number;
  width: number;
  height: number;
  dx: number;
  dy: number;
  scale: number;
}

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
 * Long-pressing any tile (or right-clicking it) opens a minimal menu with
 * «Скрыть панель». Hiding plays a short transform-only sequence: the other
 * tiles slide up/fade, the rail collapses, and the own-story tile flies into
 * the header menu/settings button before the preference is persisted. The same
 * visibility switch lives in Settings → Appearance → Interface.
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
  const hidden = useStoriesRailHidden();
  const motionOff = useMotionOff();

  const [menu, setMenu] = useState<RailMenuState | null>(null);
  const [hiding, setHiding] = useState(false);
  const [hidePhase, setHidePhase] = useState<"idle" | "clearing" | "flying">("idle");
  const [collapseHeight, setCollapseHeight] = useState<number | null>(null);
  const [flight, setFlight] = useState<RailFlight | null>(null);
  const hideFinishedRef = useRef(false);
  const hideTimersRef = useRef<number[]>([]);
  const pressRef = useRef<{
    timer: number | null;
    x: number;
    y: number;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const navRef = useRef<HTMLElement | null>(null);
  // Document scroll at which the rail is completely under the header.
  const endRef = useRef(COLLAPSE_END_FALLBACK);
  // Distance between two slots in the flow. Measured, because the rail's
  // spacing is the sort of thing a stylesheet change silently moves.
  const stepRef = useRef(SLOT_STEP_FALLBACK);
  const reduce = useReducedMotion();
  const { scrollY } = useScroll();

  const clearHideTimers = useCallback(() => {
    hideTimersRef.current.forEach((id) => window.clearTimeout(id));
    hideTimersRef.current = [];
  }, []);

  const clearPressTimer = useCallback(() => {
    const timer = pressRef.current?.timer;
    if (timer != null) {
      window.clearTimeout(timer);
      if (pressRef.current) pressRef.current.timer = null;
    }
  }, []);

  useEffect(() => {
    if (!user?.id || hidden) return;
    void loadRail().catch(() => undefined);
  }, [user?.id, hidden, loadRail]);

  // Presence is what tells the header it may render a compact stack at all.
  useEffect(() => {
    if (!user?.id || hidden) return;
    return registerStoriesRail();
  }, [user?.id, hidden]);

  useEffect(() => {
    return () => {
      clearHideTimers();
      clearPressTimer();
    };
  }, [clearHideTimers, clearPressTimer]);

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

  // Close the minimal context menu on outside tap, Escape or scroll/resize.
  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("[data-stories-rail-menu]")) return;
      setMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    const close = () => setMenu(null);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [menu]);

  const openSlotMenu = useCallback((element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    const width = 176;
    const height = 42;
    const margin = 8;
    const left = clamp(
      rect.left + rect.width / 2 - width / 2,
      margin,
      Math.max(margin, window.innerWidth - width - margin),
    );
    const below = rect.bottom + 6;
    const top =
      below + height <= window.innerHeight - margin
        ? below
        : Math.max(margin, rect.top - height - 6);
    setMenu({ x: left, y: top });
    hapticTick();
  }, []);

  const onSlotPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (hiding || (event.pointerType === "mouse" && event.button !== 0)) return;
    clearPressTimer();
    suppressClickRef.current = false;
    const element = event.currentTarget;
    const timer = window.setTimeout(() => {
      if (!pressRef.current) return;
      pressRef.current.timer = null;
      suppressClickRef.current = true;
      openSlotMenu(element);
    }, LONG_PRESS_MS);
    pressRef.current = { timer, x: event.clientX, y: event.clientY };
  };

  const onSlotPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const press = pressRef.current;
    if (!press) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
      clearPressTimer();
    }
  };

  const onSlotPointerEnd = () => {
    clearPressTimer();
    pressRef.current = null;
  };

  const onSlotClickCapture = (event: React.MouseEvent<HTMLElement>) => {
    if (hiding || suppressClickRef.current) {
      suppressClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const onSlotContextMenu = (event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault();
    if (hiding) return;
    suppressClickRef.current = false;
    openSlotMenu(event.currentTarget);
  };

  const slotHandlers = {
    onPointerDown: onSlotPointerDown,
    onPointerMove: onSlotPointerMove,
    onPointerUp: onSlotPointerEnd,
    onPointerCancel: onSlotPointerEnd,
    onClickCapture: onSlotClickCapture,
    onContextMenu: onSlotContextMenu,
  };

  const finishHide = useCallback(() => {
    if (hideFinishedRef.current) return;
    hideFinishedRef.current = true;
    clearHideTimers();
    setFlight(null);
    setHiding(false);
    setHidePhase("idle");
    setCollapseHeight(null);
    setMenu(null);
    setStoriesRailHidden(true);
  }, [clearHideTimers]);

  const hideRail = useCallback(() => {
    if (hiding) return;
    setMenu(null);
    clearHideTimers();
    if (motionOff || !navRef.current) {
      setStoriesRailHidden(true);
      return;
    }
    const nav = navRef.current;
    const navRect = nav.getBoundingClientRect();
    const ownAvatar =
      nav.querySelector<HTMLElement>('[data-rail-slot="0"] button') ??
      nav.querySelector<HTMLElement>('[data-rail-slot="0"]');
    const sourceRect = ownAvatar?.getBoundingClientRect();
    const targetEl = findHideTarget();
    const targetRect = targetEl?.getBoundingClientRect();
    const canFly = Boolean(
      sourceRect &&
        sourceRect.width > 0 &&
        sourceRect.height > 0 &&
        targetRect &&
        targetRect.width > 0 &&
        targetRect.height > 0,
    );

    hideFinishedRef.current = false;
    setHiding(true);
    setHidePhase("clearing");
    setCollapseHeight(navRect.height);

    const startFlight = window.setTimeout(() => {
      setHidePhase("flying");
      setCollapseHeight(0);
      if (!canFly || !sourceRect || !targetRect) {
        const done = window.setTimeout(finishHide, 300);
        hideTimersRef.current.push(done);
        return;
      }
      const sourceCx = sourceRect.left + sourceRect.width / 2;
      const sourceCy = sourceRect.top + sourceRect.height / 2;
      const targetCx = targetRect.left + targetRect.width / 2;
      const targetCy = targetRect.top + targetRect.height / 2;
      setFlight({
        left: sourceRect.left,
        top: sourceRect.top,
        width: sourceRect.width,
        height: sourceRect.height,
        dx: targetCx - sourceCx,
        dy: targetCy - sourceCy,
        scale: clamp(targetRect.width / Math.max(1, sourceRect.width), 0.34, 0.82),
      });
      const fallback = window.setTimeout(finishHide, FLIGHT_FALLBACK_MS);
      hideTimersRef.current.push(fallback);
    }, CLEAR_PHASE_MS);
    hideTimersRef.current.push(startFlight);
  }, [clearHideTimers, finishHide, hiding, motionOff]);

  if (hidden) return null;
  if (!user?.id) return null;
  if (!railLoaded && rail.length === 0 && !hiding) {
    // Skeleton keeps the page from jumping once the rail arrives.
    return <StoriesRailSkeleton />;
  }

  const ownName = ownGroup?.owner.name || user.username || t("stories.you");
  const otherGroups = rail.filter(
    (group) => !(group.owner.type === "user" && group.owner.id === user.id),
  );

  return (
    <>
      <nav
        ref={navRef}
        aria-label={t("stories.railTitle")}
        data-hiding={hiding ? "true" : undefined}
        style={
          hiding
            ? {
                height: collapseHeight ?? undefined,
                marginBottom: hidePhase === "flying" ? 0 : undefined,
                transition:
                  "height 320ms cubic-bezier(0.22,1,0.36,1), margin-bottom 320ms cubic-bezier(0.22,1,0.36,1)",
              }
            : undefined
        }
        className={cn(
          "mb-2.5 overflow-hidden",
          hiding && "pointer-events-none select-none",
        )}
      >
        <div className="flex gap-2 overflow-x-auto px-0.5 py-[6px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <RailSlot
            progress={storiesRailCollapse}
            index={0}
            stackRank={rankOf(ownGroup)}
            step={stepRef}
            reduce={reduce}
            hiding={hiding}
            hideOwn={hidePhase === "flying"}
            handlers={slotHandlers}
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
              hiding={hiding}
              hideOwn={false}
              handlers={slotHandlers}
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

      {/* Minimal long-press/right-click menu: one quiet action. */}
      {menu &&
        createPortal(
          <motion.div
            data-stories-rail-menu
            role="menu"
            aria-label={t("stories.menu")}
            initial={reduce ? false : { opacity: 0, scale: 0.96, y: -3 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ duration: 0.14, ease: EASE_OUT_EXPO }}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
            className="fixed z-[95] min-w-[172px] origin-top-left overflow-hidden rounded-xl border border-border/70 bg-popover p-1 text-popover-foreground shadow-[0_14px_36px_-14px_oklch(0_0_0/0.55)]"
            style={{ left: menu.x, top: menu.y }}
          >
            <button
              type="button"
              role="menuitem"
              onClick={hideRail}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium text-foreground transition-colors hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.06] focus-visible:outline-none"
            >
              <EyeOff className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              {t("stories.hideRail")}
            </button>
          </motion.div>,
          document.body,
        )}

      {/* The own-story tile flies into the header menu/settings button. */}
      {flight &&
        createPortal(
          <motion.div
            data-testid="stories-rail-flight"
            aria-hidden="true"
            initial={{ x: 0, y: 0, scale: 1, opacity: 1 }}
            animate={{
              x: flight.dx,
              y: flight.dy,
              scale: flight.scale,
              opacity: [1, 1, 0.9, 0],
            }}
            transition={{
              duration: FLIGHT_MS / 1000,
              ease: EASE_OUT_EXPO,
              times: [0, 0.55, 0.82, 1],
            }}
            onAnimationComplete={finishHide}
            className="pointer-events-none fixed z-[90] origin-center [&_button]:pointer-events-none"
            style={{
              left: flight.left,
              top: flight.top,
              width: flight.width,
              height: flight.height,
            }}
          >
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
          </motion.div>,
          document.body,
        )}
    </>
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
  /** Rail is being hidden: other tiles clear upward, own tile waits for flight. */
  hiding: boolean;
  /** Own tile: disappear as the flying clone takes over. */
  hideOwn: boolean;
  handlers: {
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => void;
    onPointerUp: () => void;
    onPointerCancel: () => void;
    onClickCapture: (event: React.MouseEvent<HTMLElement>) => void;
    onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  };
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
  hiding,
  hideOwn,
  handlers,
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

  const isOwn = index === 0;
  const hideAnimate =
    hiding && !isOwn
      ? { y: -42, opacity: 0, scale: 0.86 }
      : hiding && isOwn && hideOwn
        ? { y: 0, opacity: 0, scale: 0.94 }
        : { y: 0, opacity: 1, scale: 1 };

  return (
    <motion.div
      data-rail-slot={index}
      data-rail-mirrored={stackRank !== null ? "true" : "false"}
      style={{ scale, x, y, opacity }}
      className="flex w-[68px] shrink-0 select-none [-webkit-touch-callout:none]"
      {...handlers}
    >
      <motion.div
        initial={false}
        animate={hideAnimate}
        transition={
          hiding
            ? {
                duration: isOwn ? 0.1 : 0.2,
                delay: isOwn ? 0 : Math.min(index, 8) * 0.015,
                ease: EASE_OUT_EXPO,
              }
            : { duration: 0.2, ease: EASE_OUT_EXPO }
        }
        className="flex w-full flex-col items-center gap-1"
      >
        {avatar}
        <motion.span style={{ opacity: labelOpacity }} className={labelClassName}>
          {label}
        </motion.span>
      </motion.div>
    </motion.div>
  );
}
