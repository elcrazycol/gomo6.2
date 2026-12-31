import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion, useSpring } from "motion/react";
import { Gift, LayoutGrid, MessageCircle, MessageSquareText, type LucideIcon } from "lucide-react";

import { ProfileWall } from "@/components/ProfileWall";
import type { GiftCatalogItem } from "@/components/GiftCard";
import {
  EASE_OUT_EXPO,
  morphOrigin,
  pressFeedback,
  SPATIAL_OFFSET,
  springFor,
  SPRING,
  travelDirection,
} from "@/lib/motion";
import type { Profile } from "./types";

// Heavy interaction-only components — split into separate chunks so the
// profile page's initial JS is small on mobile. Loaded on first use.
const ProfileThreadsTab = lazy(() => import("./ProfileThreadsTab").then((m) => ({ default: m.ProfileThreadsTab })));
const ProfileCommentsTab = lazy(() => import("./ProfileCommentsTab").then((m) => ({ default: m.ProfileCommentsTab })));
const GiftsTab = lazy(() => import("@/components/GiftsTab").then((m) => ({ default: m.GiftsTab })));

export type ProfileTab = "wall" | "threads" | "comments" | "gifts";

/** Rendered left-to-right order of the tabs — the axis content travels along. */
const TAB_ORDER: ProfileTab[] = ["wall", "threads", "comments", "gifts"];

export interface ProfileTabsProps {
  activeTab: ProfileTab;
  onTabChange: (tab: ProfileTab) => void;
  userId: string;
  profile: Profile;
  /** Forum layout: the bar sits inside a surface panel — match its background
   *  and round the corners instead of the full-bleed page strip. */
  panel?: boolean;
  /** Forum layout: wrap the active tab body in its own surface panel. Kept off
   *  for tabs whose content is already a set of cards (wall, threads, …). */
  contentPanel?: boolean;
  currentUser: { id: string } | null;
  currentUsername: string;
  currentUserColor: string;
  // Section visibility — derived by the page from the owner's privacy flags.
  wallTabVisible: boolean;
  showThreadsTab: boolean;
  canViewThreads: boolean;
  giftsVisible: boolean;
  giftCatalog: GiftCatalogItem[];
  recipientUsername: string;
  onGiftSent?: () => void;
  // Wall props
  showProfileWall: boolean;
  allowWallPostsFromOthers: boolean;
  wallHiddenFromViewer: boolean;
  privateProfile: boolean;
  wallRefreshKey: number;
  wallCreateOpen: boolean;
  onWallCreateOpenChange: (open: boolean) => void;
  /** Reports whether the tab bar has reached its pinned position under the app header. */
  onBarPinnedChange?: (pinned: boolean) => void;
}

interface TabDef {
  key: ProfileTab;
  icon: LucideIcon;
  label: string;
}

/** Animated tab button: every tab is an icon; the active one expands to show
 * icon + label. The active strip (shared layoutId) slides between tabs along
 * the bottom edge and the label width animates open — delayed so the text
 * unfolds after the strip lands — then collapses when switching away. */
const TabButton = ({ tab, active, onClick, hideIndicator = false, indicatorId }: { tab: TabDef; active: boolean; onClick: () => void; hideIndicator?: boolean; indicatorId: string }) => {
  const Icon = tab.icon;
  const reduceMotion = useReducedMotion();
  return (
    <motion.button
      data-tab-key={tab.key}
      onClick={onClick}
      {...pressFeedback(reduceMotion)}
      transition={springFor("snappy", reduceMotion)}
      className={`relative flex touch-pan-y items-center gap-1.5 rounded-lg px-2.5 sm:px-3 py-2 text-xs sm:text-sm font-medium transition-colors ${
        active ? "text-primary" : "text-muted-foreground hover:text-foreground"
      }`}
    >
      {active && !hideIndicator && (
        <motion.span
          layoutId={indicatorId}
          initial={false}
          className="absolute bottom-0 left-2 right-2 h-[2.5px] rounded-full bg-gradient-to-r from-primary to-accent"
          transition={{ type: "tween", duration: 0.2, ease: EASE_OUT_EXPO }}
        />
      )}
      <Icon className="relative z-10 h-4 w-4 shrink-0" />
      <motion.span
        initial={false}
        animate={{ width: active ? "auto" : 0, opacity: active ? 1 : 0 }}
        transition={{
          ...springFor("reveal", reduceMotion),
          opacity: { duration: reduceMotion ? 0 : 0.16, ease: EASE_OUT_EXPO },
        }}
        style={morphOrigin({ x: 0 })}
        className="relative z-10 overflow-hidden whitespace-nowrap"
      >
        {tab.label}
      </motion.span>
    </motion.button>
  );
};

/**
 * The scrubbing underline. It mounts on pointer-down at the grabbed tab's
 * underline rect, then every frame retargets to the active tab's centre. The
 * springs make it pull out from under the finger and overshoot slightly when
 * the active tab changes; the 2.5px line is the same element the `layoutId`
 * indicator would be, so the hand-over on release is invisible.
 */
function ScrubIndicator({
  rowRef,
  tabKey,
  initial,
}: {
  rowRef: { current: HTMLDivElement | null };
  tabKey: ProfileTab;
  initial: { x: number; w: number };
}) {
  const x = useSpring(initial.x, SPRING.snappy);
  const width = useSpring(initial.w, SPRING.snappy);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const btn = rowRef.current?.querySelector<HTMLElement>(`[data-tab-key="${tabKey}"]`);
      if (btn) {
        x.set(btn.offsetLeft + 8);
        width.set(btn.offsetWidth - 16);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [rowRef, tabKey, x, width]);

  return (
    <motion.span
      aria-hidden="true"
      className="pointer-events-none absolute bottom-1 left-0 z-20 h-[2.5px] rounded-full bg-gradient-to-r from-primary to-accent"
      style={{ x, width }}
    />
  );
}

/** Profile tabs bar + active tab body. Visibility follows the owner's privacy
 * settings; for non-friends on a private profile the wall tab always stays
 * (it explains that the wall is hidden) while the rest follow the per-section
 * hide toggles. */
export function ProfileTabs({
  activeTab,
  onTabChange,
  userId,
  profile,
  panel = false,
  contentPanel = panel,
  currentUser,
  currentUsername,
  currentUserColor,
  wallTabVisible,
  showThreadsTab,
  canViewThreads,
  giftsVisible,
  giftCatalog,
  recipientUsername,
  onGiftSent,
  showProfileWall,
  allowWallPostsFromOthers,
  wallHiddenFromViewer,
  privateProfile,
  wallRefreshKey,
  wallCreateOpen,
  onWallCreateOpenChange,
  onBarPinnedChange,
}: ProfileTabsProps) {
  const { t } = useTranslation();
  const reduceMotion = useReducedMotion();

  const threadsVisible = showThreadsTab && canViewThreads;
  const tabs: TabDef[] = [
    ...(wallTabVisible ? [{ key: "wall" as ProfileTab, icon: LayoutGrid, label: t("profile.wall") }] : []),
    ...(threadsVisible ? [{ key: "threads" as ProfileTab, icon: MessageSquareText, label: t("profile.threads") }] : []),
    { key: "comments", icon: MessageCircle, label: t("profile.comments") },
    ...(giftsVisible ? [{ key: "gifts" as ProfileTab, icon: Gift, label: t("profile.gifts") }] : []),
  ];

  // ── Tab scrubbing ────────────────────────────────────────────────────────
  // Grab the active tab and drag: the underline is pulled from under the
  // finger to the nearest tab centre, springs across when the pointer crosses a
  // midpoint, and the tab it lands on opens mid-gesture. Pointer capture keeps
  // the drag alive across tab switches.
  const scrubRowRef = useRef<HTMLDivElement | null>(null);
  const scrubActiveRef = useRef(false);
  const scrubKeyRef = useRef<ProfileTab | null>(null);
  const scrubMovedRef = useRef(false);
  const scrubStartXRef = useRef(0);
  const scrubInitialRef = useRef<{ x: number; w: number } | null>(null);
  /** Tab centres captured on scrub start: per-move DOM reads force layout. */
  const scrubCentersRef = useRef<{ key: ProfileTab; center: number }[]>([]);
  const scrubRowLeftRef = useRef(0);
  const scrubScrollerRef = useRef<HTMLElement | null>(null);
  const scrubScrollLeftRef = useRef(0);
  const [scrubKey, setScrubKey] = useState<ProfileTab | null>(null);

  const startScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("[data-no-scrub]")) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-key]");
    if (!target) return;
    const key = target.dataset.tabKey as ProfileTab | undefined;
    if (!key || key !== activeTab) return;
    scrubInitialRef.current = {
      x: target.offsetLeft + 8,
      w: Math.max(0, target.offsetWidth - 16),
    };
    scrubStartXRef.current = event.clientX;
    scrubActiveRef.current = true;
    scrubMovedRef.current = false;
    scrubKeyRef.current = key;
    // Snapshot the tab geometry once: the move handler must not touch layout
    // (scrollLeft reads are cheap — no reflow — and cover the row drifting
    // under the finger while the overflow scroller moves).
    const row = event.currentTarget;
    scrubRowLeftRef.current = row.getBoundingClientRect().left;
    const scroller = row.parentElement;
    scrubScrollerRef.current = scroller;
    scrubScrollLeftRef.current = scroller ? scroller.scrollLeft : 0;
    scrubCentersRef.current = Array.from(row.querySelectorAll<HTMLElement>("[data-tab-key]"))
      .map((el) => ({
        key: el.dataset.tabKey as ProfileTab,
        center: el.offsetLeft + el.offsetWidth / 2,
      }))
      .filter((tab) => tab.key);
    setScrubKey(key);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const moveScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!scrubActiveRef.current) return;
    if (Math.abs(event.clientX - scrubStartXRef.current) > 4) scrubMovedRef.current = true;
    const pointerX =
      event.clientX -
      scrubRowLeftRef.current +
      ((scrubScrollerRef.current?.scrollLeft ?? 0) - scrubScrollLeftRef.current);
    let bestKey: ProfileTab | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const { key, center } of scrubCentersRef.current) {
      const distance = Math.abs(pointerX - center);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestKey = key;
      }
    }
    if (bestKey && bestKey !== scrubKeyRef.current) {
      scrubKeyRef.current = bestKey;
      setScrubKey(bestKey);
      // Switch content without the tab-click scroll snap: the drag keeps going
      // and the page must not jump under the finger.
      onTabChange(bestKey);
    }
  };

  const endScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!scrubActiveRef.current) return;
    scrubActiveRef.current = false;
    scrubKeyRef.current = null;
    setScrubKey(null);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  const handleScrubClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!scrubMovedRef.current) return;
    scrubMovedRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  // Warm the lazy tab-body chunks as soon as the profile mounts, so opening a
  // tab swaps its data in fully instead of popping the content in a beat after
  // the already-loaded list.
  useEffect(() => {
    void import("./ProfileThreadsTab");
    void import("./ProfileCommentsTab");
    void import("@/components/GiftsTab");
  }, []);

  // Content switches swap the body, so the destination is positioned at the
  // tab bar: its document offset is captured at click time (everything above
  // the bar — profile header/stats/bio — never changes, so the offset is stable
  // across tabs) and the viewport snaps there once the new content rendered.
  const stickyBarRef = useRef<HTMLDivElement | null>(null);
  const tabBodyWrapRef = useRef<HTMLDivElement | null>(null);
  const barSnapTargetRef = useRef<number | null>(null);

  // ── Glass-on-stick ───────────────────────────────────────────────────────
  // The tab bar pours glass in from the top the instant it pins under the app
  // header, and pours it back out when it releases (see .profile-tabbar--stuck
  // in index.css).
  const [barStuck, setBarStuck] = useState(false);

  const barAtTopRef = useRef(false);
  const onBarPinnedChangeRef = useRef(onBarPinnedChange);
  useEffect(() => {
    onBarPinnedChangeRef.current = onBarPinnedChange;
  }, [onBarPinnedChange]);

  const stuckRef = useRef(false);
  const bodyMarginRef = useRef(0);

  useEffect(() => {
    const bar = stickyBarRef.current;
    if (!bar) return;
    const bodyEl = tabBodyWrapRef.current;
    if (bodyEl) bodyMarginRef.current = parseFloat(getComputedStyle(bodyEl).marginTop) || 0;

    const update = () => {
      const pad =
        parseFloat(document.documentElement.style.getPropertyValue("--app-header-pad")) || 0;
      const rect = bar.getBoundingClientRect();
      const h = rect.height;
      const body = tabBodyWrapRef.current;
      const flowTop = body
        ? body.getBoundingClientRect().top - bodyMarginRef.current - h
        : rect.top;

      const atTop = flowTop <= pad + 1;
      if (barAtTopRef.current !== atTop) {
        barAtTopRef.current = atTop;
        onBarPinnedChangeRef.current?.(atTop);
      }

      if (!stuckRef.current && atTop) {
        stuckRef.current = true;
        setBarStuck(true);
      } else if (stuckRef.current && flowTop > pad + 8) {
        stuckRef.current = false;
        setBarStuck(false);
      }
    };

    // Scroll/resize are coalesced through rAF: at most one rect read per frame.
    let rafId = 0;
    const scheduleUpdate = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        update();
      });
    };
    update();
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate);
    document.addEventListener("visibilitychange", update);
    const ro = new ResizeObserver(scheduleUpdate);
    ro.observe(document.body);
    const mo = new MutationObserver(scheduleUpdate);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      document.removeEventListener("visibilitychange", update);
      ro.disconnect();
      mo.disconnect();
    };
  }, []);

  const snapToBar = () => {
    const bar = stickyBarRef.current;
    const body = tabBodyWrapRef.current;
    if (!bar || !body) return;
    const barHeight = bar.getBoundingClientRect().height;
    const bodyDocTop = body.getBoundingClientRect().top + window.scrollY;
    const barDocTop = bodyDocTop - barHeight;
    if (window.scrollY >= barDocTop) barSnapTargetRef.current = barDocTop;
  };

  const switchTab = (tab: ProfileTab) => {
    if (tab !== activeTab) {
      snapToBar();
      onTabChange(tab);
    }
  };

  // Keep the app header in its current hide/show state while the swapped
  // content settles: the snap's synthetic scroll would otherwise read as a
  // user scroll and pop the header back in, dropping the pinned tab bar.
  useLayoutEffect(() => {
    window.dispatchEvent(new Event("gomo6:profile-content-switch"));
    const target = barSnapTargetRef.current;
    if (target == null) return;
    barSnapTargetRef.current = null;
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollTo(0, Math.min(target, max));
  }, [activeTab]);

  // ── Directed content swap ────────────────────────────────────────────────
  // The tabs are an ordered row, so switching one has a spatial direction: the
  // new body arrives from the side the bar travelled towards. The offset is
  // deliberately small (14px) — enough to read as «this came from there»
  // without the content sliding across the screen.
  const bodyKey = activeTab;
  // One shared layout id per profile: tab switches inside a profile still slide,
  // but a different profile starts a new element (no fly-in on entry).
  const indicatorId = `profile-tabs-indicator-${userId}`;
  const previousPositionRef = useRef(activeTab);
  const bodyDirection = travelDirection(TAB_ORDER.indexOf(previousPositionRef.current), TAB_ORDER.indexOf(activeTab));
  const hasPaintedRef = useRef(false);

  useEffect(() => {
    hasPaintedRef.current = true;
  }, []);

  useEffect(() => {
    previousPositionRef.current = activeTab;
  }, [activeTab]);

  const bodyEnter = (() => {
    if (!hasPaintedRef.current || reduceMotion) {
      return { initial: false as const, animate: { opacity: 1, x: 0 } };
    }
    return {
      initial: { opacity: 0, x: bodyDirection * SPATIAL_OFFSET.tab },
      animate: { opacity: 1, x: 0 },
    };
  })();
  const bodyTransition = {
    opacity: { duration: 0.16, ease: EASE_OUT_EXPO },
    x: { duration: 0.2, ease: EASE_OUT_EXPO },
  } as const;

  return (
    <>
      {/* Sticky bar: pins under the app header and follows its hide/show slide
          (offset comes from --app-header-pad, kept in sync by AppLayout). */}
      <motion.div
        ref={stickyBarRef}
        className={`profile-tabbar sticky z-30 ${panel ? "profile-tabbar--panel overflow-hidden border border-border/60" : "-mx-4 border-b border-border sm:mx-0 !mt-0"}${barStuck && !panel ? " profile-tabbar--stuck" : ""}`}
        style={{ top: "var(--app-header-pad, 0px)" }}
      >
        <span className="profile-tabbar__bg" aria-hidden="true" />
        <div className="relative z-10 overflow-x-auto">
          <div
            ref={scrubRowRef}
            className="relative flex gap-1 min-w-max px-0 py-1"
            onPointerDown={startScrub}
            onPointerMove={moveScrub}
            onPointerUp={endScrub}
            onPointerCancel={endScrub}
            onClickCapture={handleScrubClickCapture}
          >
            {tabs.map((tab) => (
              <TabButton
                key={tab.key}
                indicatorId={indicatorId}
                tab={tab}
                active={activeTab === tab.key}
                onClick={() => switchTab(tab.key)}
                hideIndicator={!!scrubKey}
              />
            ))}
            {scrubKey && scrubInitialRef.current && (
              <ScrubIndicator
                rowRef={scrubRowRef}
                tabKey={scrubKey}
                initial={scrubInitialRef.current}
              />
            )}
          </div>
        </div>
      </motion.div>

      {/* Tab Content — one always-mounted wrapper. Short tabs hold a
          viewport-tall minimum height (min-h-[100dvh]) so the tab bar can
          always pin at the top after a switch. */}
      <div
        ref={tabBodyWrapRef}
        data-profile-tab={activeTab}
        className={`min-h-[100dvh]${contentPanel ? " surface-panel mt-3 rounded-xl border border-border/60 p-3 shadow-sm" : " !-mt-px"}`}
      >
        <motion.div
          key={bodyKey}
          initial={bodyEnter.initial}
          animate={bodyEnter.animate}
          transition={bodyTransition}
          style={morphOrigin({ y: 0 })}
        >
          {activeTab === "wall" && wallTabVisible && (
            <ProfileWall
              profileUserId={userId}
              ownerUsername={profile.username}
              currentUserId={currentUser?.id || null}
              currentUsername={currentUsername}
              canPost={currentUser?.id === userId || allowWallPostsFromOthers}
              showWall={showProfileWall}
              refreshKey={wallRefreshKey}
              wallHidden={wallHiddenFromViewer}
              privateProfile={privateProfile}
              createOpen={wallCreateOpen}
              onCreateOpenChange={onWallCreateOpenChange}
            />
          )}

          {activeTab === "threads" && threadsVisible && (
            <Suspense fallback={null}>
              <ProfileThreadsTab
                key={userId}
                userId={userId}
                currentUser={currentUser}
                currentUsername={currentUsername}
                currentUserColor={currentUserColor}
              />
            </Suspense>
          )}

          {activeTab === "comments" && (
            <Suspense fallback={null}>
              <ProfileCommentsTab
                key={userId}
                userId={userId}
                profile={profile}
                currentUser={currentUser}
                currentUsername={currentUsername}
                currentUserColor={currentUserColor}
              />
            </Suspense>
          )}

          {activeTab === "gifts" && giftsVisible && (
            <Suspense fallback={null}>
              <GiftsTab
                key={userId}
                userId={userId}
                isOwnProfile={currentUser?.id === userId}
                giftCatalog={giftCatalog}
                recipientUsername={recipientUsername}
                senderUsername={currentUsername}
                onGiftSent={onGiftSent}
              />
            </Suspense>
          )}
        </motion.div>
      </div>
    </>
  );
}
