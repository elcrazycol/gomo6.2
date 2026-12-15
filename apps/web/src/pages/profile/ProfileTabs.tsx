import { lazy, Suspense, useLayoutEffect, useRef, useEffect, useState, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion, useSpring } from "motion/react";
import { ChevronDown, Gift, Layers, LayoutGrid, MessageSquareText, Plus, Trophy, Users, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ProfileWall } from "@/components/ProfileWall";
import { ProfileAlbumView } from "@/components/ProfileAlbumView";
import {
  EASE_OUT_EXPO,
  morphOrigin,
  morphTransition,
  pressFeedback,
  SPATIAL_OFFSET,
  springFor,
  SPRING,
  travelDirection,
} from "@/lib/motion";
import { useProfileAlbums } from "./useProfileAlbums";
import { TrophyShowcase } from "@/components/TrophyShowcase";
import type { GiftCatalogItem } from "@/components/GiftCard";
import type { Trophy as TrophyData } from "@/utils/trophies";
import type { Profile } from "./types";

// Heavy interaction-only components — split into separate chunks so the
// profile page's initial JS is small on mobile. Loaded on first use (dialogs,
// non-default tabs) instead of on every visit.
const GiftsTab = lazy(() => import("@/components/GiftsTab").then((m) => ({ default: m.GiftsTab })));
const SubscriptionsPanel = lazy(() => import("@/components/SubscriptionsPanel").then((m) => ({ default: m.SubscriptionsPanel })));
const ProfileThreadsTab = lazy(() => import("./ProfileThreadsTab").then((m) => ({ default: m.ProfileThreadsTab })));
const ProfileAllTab = lazy(() => import("./ProfileAllTab").then((m) => ({ default: m.ProfileAllTab })));

export type ProfileTab = "all" | "wall" | "achievements" | "threads" | "gifts" | "subscribers";

/** Rendered left-to-right order of the tabs — the axis content travels along. */
const TAB_ORDER: ProfileTab[] = ["all", "wall", "achievements", "threads", "gifts", "subscribers"];

export interface ProfileTabsProps {
  activeTab: ProfileTab;
  onTabChange: (tab: ProfileTab) => void;
  userId: string;
  profile: Profile;
  isOwnProfile: boolean;
  isEditing: boolean;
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
  allTabVisible: boolean;
  wallTabVisible: boolean;
  showThreadsTab: boolean;
  canViewAchievements: boolean;
  canViewThreads: boolean;
  canViewGifts: boolean;
  canViewSubscriptions: boolean;
  // Wall props
  showProfileWall: boolean;
  allowWallPostsFromOthers: boolean;
  wallHiddenFromViewer: boolean;
  privateProfile: boolean;
  wallRefreshKey: number;
  wallCreateOpen: boolean;
  onWallCreateOpenChange: (open: boolean) => void;
  // Trophies (hand-granted awards only — no quest content)
  trophies: TrophyData[];
  trophiesLoaded: boolean;
  // Gifts
  giftCatalog: GiftCatalogItem[];
  onGiftSent: () => void;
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
          // A fresh id per profile: entering a profile must paint the line
          // under the first tab immediately, not fly it in from the previous
          // profile's tab position (which is what a shared layoutId did).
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
 * The «Всё» group button. The wall and the threads live inside one entry now:
 * tapping the active group again unfolds the «Всё / Стена / Записи» row below
 * the bar (see `subTabsOpen`), which is where the section is switched. Keeping
 * one group entry instead of three separate tabs is what decluttered the bar —
 * achievements/gifts/subscribers stay as their own tabs.
 */
const GroupTabButton = ({
  label,
  active,
  open,
  onClick,
  hideIndicator = false,
  indicatorId,
}: {
  label: string;
  active: boolean;
  open: boolean;
  onClick: () => void;
  hideIndicator?: boolean;
  indicatorId: string;
}) => {
  const Icon = Layers;
  const reduceMotion = useReducedMotion();
  return (
    <motion.button
      data-tab-key="all"
      // The scrubbing underline captures the pointer on the ACTIVE tab
      // (setPointerCapture), which retargets pointerup to the row — the browser
      // then never synthesises a click on the button. This button is the only
      // active tab with a real click action, so it opts out of scrubbing.
      data-no-scrub
      onClick={onClick}
      aria-expanded={open}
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
      <span className="relative z-10 whitespace-nowrap">{label}</span>
      <motion.span
        className="relative z-10 inline-flex"
        animate={{ rotate: open ? 180 : 0 }}
        transition={springFor("snappy", reduceMotion)}
      >
        <ChevronDown className="h-3.5 w-3.5 opacity-70" />
      </motion.span>
    </motion.button>
  );
};

// People tab: subscribers AND subscriptions live behind it (the panel has its
// own segment control). The bar deliberately carries no counter — it would pop
// in only after the tab has been opened once and then stay stale until reload.
const SubscribersTabButton = ({ activeTab, onClick, hideIndicator = false, indicatorId }: { activeTab: string; onClick: () => void; hideIndicator?: boolean; indicatorId: string }) => {
  const { t } = useTranslation();
  return (
    <TabButton
      indicatorId={indicatorId}
      tab={{ key: "subscribers", icon: Users, label: t("profile.people") }}
      active={activeTab === 'subscribers'}
      onClick={onClick}
      hideIndicator={hideIndicator}
    />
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
        // Follow the label as it expands/collapses: the underline always ends
        // up under the active tab, never under the finger.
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
  isOwnProfile,
  panel = false,
  contentPanel = panel,
  currentUser,
  currentUsername,
  currentUserColor,
  allTabVisible,
  wallTabVisible,
  showThreadsTab,
  canViewAchievements,
  canViewThreads,
  canViewGifts,
  canViewSubscriptions,
  showProfileWall,
  allowWallPostsFromOthers,
  wallHiddenFromViewer,
  privateProfile,
  wallRefreshKey,
  wallCreateOpen,
  onWallCreateOpenChange,
  trophies,
  trophiesLoaded,
  giftCatalog,
  onGiftSent,
}: ProfileTabsProps) {
  const { t } = useTranslation();
  const reduceMotion = useReducedMotion();

  // ── Group sub-tabs («Всё / Стена / Записи») ──────────────────────────────
  // One entry in the bar holds the three content feeds; tapping it again
  // unfolds the choice row underneath. The row stays open while the user is
  // inside the group (so the current section is always visible) and closes as
  // soon as another tab is opened — or when the group button is tapped again.
  const threadsVisible = showThreadsTab && canViewThreads;
  const subTabs = [
    allTabVisible && { key: "all" as ProfileTab, icon: Layers, label: t("profile.allContent") },
    wallTabVisible && { key: "wall" as ProfileTab, icon: LayoutGrid, label: t("profile.wall") },
    threadsVisible && { key: "threads" as ProfileTab, icon: MessageSquareText, label: t("profile.threads") },
  ].filter(Boolean) as { key: ProfileTab; icon: LucideIcon; label: string }[];
  const inGroup = activeTab === "all" || activeTab === "wall" || activeTab === "threads";
  const [subTabsOpen, setSubTabsOpen] = useState(false);

  // The choice row is closed by default and after every section switch: it only
  // unfolds when the group button itself is tapped while the group is already
  // active (i.e. «Всё» a second time).
  useEffect(() => {
    setSubTabsOpen(false);
  }, [activeTab]);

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
      .filter((t) => t.key);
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
  // tab swaps its data in fully instead of popping the card/panel in a beat
  // after the (already-loaded) list.
  useEffect(() => {
    void import("./ProfileThreadsTab");
    void import("./ProfileAllTab");
    void import("@/components/GiftsTab");
    void import("@/components/SubscriptionsPanel");
  }, []);

  // Content switches (tabs, album pick) swap the body, so the destination is
  // positioned at the tab bar: its document offset is captured at click time
  // (everything above the bar — profile header/stats/bio — never changes, so
  // the offset is stable across tabs) and the viewport snaps there once the
  // new content rendered. That puts the bar at the top of the viewport with
  // the new tab's content starting right under it. The snap is skipped when
  // the user was still above the bar (page-top zone): there the content just
  // swaps in place.
  const stickyBarRef = useRef<HTMLDivElement | null>(null);
  const tabBodyWrapRef = useRef<HTMLDivElement | null>(null);
  const barSnapTargetRef = useRef<number | null>(null);

  // ── Glass-on-stick ───────────────────────────────────────────────────────
  // The tab bar pours glass in from the top the instant it pins under the app
  // header, and pours it back out when it releases (see .profile-tabbar--stuck
  // in index.css). "Stuck" is exactly when the bar's top has reached its own
  // sticky offset, i.e. its computed `top` (which follows --app-header-pad as
  // the header hides/shows), so no extra geometry bookkeeping is needed.
  const [barStuck, setBarStuck] = useState(false);

  // ── Delayed pin ──────────────────────────────────────────────────────────
  // The bar is always sticky, but a negative offset cancels that while it is
  // still arriving: it keeps scrolling under the header exactly like the rest
  // of the page until ~65% of it is swallowed. At that point the offset springs
  // back to zero and the bar pops out into its pinned place. Once pinned there
  // is no per-scroll work at all — CSS sticky holds it, so it cannot jitter
  // against the scroll.
  const pinY = useMotionValue(0);
  const pinAnimRef = useRef<ReturnType<typeof animate> | null>(null);
  const pinnedRef = useRef(false);
  const bodyMarginRef = useRef(0);

  useEffect(() => () => pinAnimRef.current?.stop(), []);

  useEffect(() => {
    const bar = stickyBarRef.current;
    if (!bar) return;
    const bodyEl = tabBodyWrapRef.current;
    if (bodyEl) bodyMarginRef.current = parseFloat(getComputedStyle(bodyEl).marginTop) || 0;

    const update = () => {
      // Read the offset straight from the inline custom property AppLayout keeps
      // in sync: cheaper than getComputedStyle (no style recalc) and identical.
      const pad =
        parseFloat(document.documentElement.style.getPropertyValue("--app-header-pad")) || 0;
      const rect = bar.getBoundingClientRect();
      const h = rect.height;
      // The bar is sticky and translated, so its own rect cannot tell where the
      // flow put it. The non-sticky body wrapper directly follows the bar's
      // layout box, so (body top − its margin − bar height) is the honest
      // position the page has scrolled to.
      const body = tabBodyWrapRef.current;
      const flowTop = body
        ? body.getBoundingClientRect().top - bodyMarginRef.current - h
        : rect.top - pinY.get();

      if (reduceMotion) {
        if (!pinnedRef.current && flowTop <= pad + 1) {
          pinnedRef.current = true;
          setBarStuck(true);
          pinY.set(0);
        } else if (pinnedRef.current && flowTop > pad + 8) {
          pinnedRef.current = false;
          setBarStuck(false);
        }
        return;
      }

      if (!pinnedRef.current) {
        if (flowTop <= pad - h * 0.65) {
          // ~65% of the bar is gone under the header: let go and pop out.
          pinnedRef.current = true;
          setBarStuck(true);
          pinAnimRef.current?.stop();
          pinY.set(-h * 0.65);
          pinAnimRef.current = animate(pinY, 0, springFor("eject", reduceMotion));
          return;
        }
        // Still arriving: cancel the CSS sticky so the bar keeps scrolling
        // under the header with the page. Zero once it is below the header.
        pinY.set(Math.max(-h * 0.65, Math.min(0, flowTop - pad)));
        return;
      }

      // Pinned: CSS sticky holds it with zero per-scroll work. Release once the
      // flow has carried the bar back below the header — at that point its
      // offset is already zero, so nothing moves.
      if (flowTop >= pad + 8) {
        pinnedRef.current = false;
        setBarStuck(false);
        pinAnimRef.current?.stop();
        pinY.set(0);
      }
    };

    // Scroll/resize are coalesced through rAF: at most one rect read per frame.
    // visibilitychange runs synchronously (rAF is paused in a hidden tab and
    // would leave the stuck state stale on return).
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
    // A tab that was hidden while the page settled can come back with the bar
    // already pinned; refresh once on the way in (no scroll event fires then).
    document.addEventListener("visibilitychange", update);
    // Content above the bar (bio, stats, async posts) can change height without
    // a scroll event, which would otherwise leave the state stale.
    const ro = new ResizeObserver(scheduleUpdate);
    ro.observe(document.body);
    // The app header slides away on scroll and writes --app-header-pad frame by
    // frame; while the bar is pinned it must follow that edge even when no
    // scroll events arrive. Mutation bursts are coalesced into one update.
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
  }, [pinY, reduceMotion]);

  const snapToBar = () => {
    const bar = stickyBarRef.current;
    const body = tabBodyWrapRef.current;
    if (!bar || !body) return;
    // A stuck sticky element reports its PINNED position through both
    // getBoundingClientRect() (top ≈ 0) and offsetTop (≈ scrollY), so neither
    // can locate it in the document flow while the bar is stuck. The body
    // wrapper is never sticky — its document top is stable — and the bar
    // directly precedes it, so the bar's natural top is the wrapper's top
    // minus the bar's height.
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

  // ── Profile albums (wall tab) ────────────────────────────────────────────
  // Albums are collections of wall posts; visibility follows the wall. The
  // albums list loads when the wall tab is open; management is owner-only.
  const {
    albums,
    loadAlbums,
    createAlbum,
    renameAlbum,
    deleteAlbum,
    addPosts,
    removePost,
  } = useProfileAlbums(userId, activeTab === "wall" && wallTabVisible);
  const [albumsOpen, setAlbumsOpen] = useState(false);
  const [selectedAlbumId, setSelectedAlbumId] = useState<string | null>(null);
  const [creatingAlbum, setCreatingAlbum] = useState(false);
  const [newAlbumName, setNewAlbumName] = useState("");

  const showAlbumsRow = activeTab === "wall" && wallTabVisible && (albumsOpen || selectedAlbumId !== null);

  // The chevron next to «Стена» toggles the album row; closing it also resets
  // the selection back to «Все» so the wall view never hides the selector.
  const toggleAlbumsRow = () => {
    if (albumsOpen || selectedAlbumId !== null) {
      snapToBar();
      setAlbumsOpen(false);
      setSelectedAlbumId(null);
    } else {
      setAlbumsOpen(true);
    }
  };

  const submitCreateAlbum = async () => {
    const name = newAlbumName.trim();
    if (!name) {
      toast.error(t("profile.albumNameRequired"));
      return;
    }
    try {
      const created = await createAlbum(name);
      setNewAlbumName("");
      setCreatingAlbum(false);
      setAlbumsOpen(true);
      if (created) setSelectedAlbumId(created.id);
      toast.success(t("profile.albumCreated"));
    } catch (error) {
      console.error("Error creating album:", error);
      toast.error(t("profile.albumCreateError"));
    }
  };

  const handleRenameAlbum = async (albumId: string, name: string) => {
    await renameAlbum(albumId, name);
  };

  const handleDeleteAlbum = async (albumId: string) => {
    await deleteAlbum(albumId);
    if (selectedAlbumId === albumId) setSelectedAlbumId(null);
  };

  // Keep the app header in its current hide/show state while the swapped
  // content settles: the snap's synthetic scroll would otherwise read as a
  // user scroll and pop the header back in, dropping the pinned tab bar.
  // Then snap to the bar (when the user was in the pinned zone) so the new
  // tab opens with the bar at the top and its content from the very top.
  useLayoutEffect(() => {
    window.dispatchEvent(new Event("gomo6:profile-content-switch"));
    const target = barSnapTargetRef.current;
    if (target == null) return;
    barSnapTargetRef.current = null;
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollTo(0, Math.min(target, max));
  }, [activeTab, selectedAlbumId]);

  // Minimalist row items — same visual language as the tabs above: icon +
  // label, active one tinted with the primary color, no pills/borders.
  const albumRowClass = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
      active ? "text-primary" : "text-muted-foreground hover:text-foreground"
    }`;

  const selectedAlbum = selectedAlbumId ? albums.find((a) => a.id === selectedAlbumId) || null : null;

  // ── Directed content swap ────────────────────────────────────────────────
  // The tabs are an ordered row, so switching one has a spatial direction: the
  // new body arrives from the side the bar travelled towards. The offset is
  // deliberately small (14px) — enough to read as «this came from there»
  // without the content sliding across the screen. The body is keyed by tab +
  // album, so a swap mounts a fresh motion element and its `initial` runs.
  const bodyKey = `${activeTab}:${selectedAlbumId ?? "all"}`;
  // One shared layout id per profile: tab switches inside a profile still slide,
  // but a different profile starts a new element (no fly-in on entry).
  const indicatorId = `profile-tabs-indicator-${userId}`;
  // The previous position is kept in a ref and updated AFTER the render that
  // mounts the new body, so that render still knows which way it travelled.
  const previousPositionRef = useRef(activeTab);
  const bodyDirection = travelDirection(TAB_ORDER.indexOf(previousPositionRef.current), TAB_ORDER.indexOf(activeTab));
  // The first paint comes from the page-level enter animation; don't stack a
  // second one on top of it.
  const hasPaintedRef = useRef(false);

  useEffect(() => {
    hasPaintedRef.current = true;
  }, []);

  useEffect(() => {
    previousPositionRef.current = activeTab;
  }, [activeTab]);

  const bodyEnter = (() => {
    // First paint comes from the page-level enter; a swap is opacity + a hint
    // of travel. No scale: scaling the whole tab body forces a re-raster of
    // every card and photo inside it for the duration of the gesture.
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
        // Full-bleed on phones (the same -mx-4 / sm:mx-0 breakout the post
        // stream below uses), so the bar and its hairline reach the screen
        // edges instead of stopping at the page column's padding. The inner
        // row keeps px-4, so the tabs stay aligned with the content.
        className={`profile-tabbar sticky z-30 ${panel ? "profile-tabbar--panel overflow-hidden border border-border/60" : "-mx-4 border-b border-border sm:mx-0 !mt-0"}${barStuck && !panel ? " profile-tabbar--stuck" : ""}`}
        style={{ top: "var(--app-header-pad, 0px)", y: pinY }}
      >
        {/* One background layer behind the content: an opaque strip while the
            bar travels with the page, frosted once it pins. It sits on the bar
            itself (not in the scroller below) so a horizontal tab scroll can't
            drag it sideways, and it is a child element rather than the sticky
            bar itself because Chrome drops a backdrop-filter sitting on a
            sticky element while a Radix portal is open — which used to make the
            whole bar vanish. The switch is instant on purpose: the bar pins over
            the profile header (a flat block of colour), so a wipe would not be
            visible there and would only add per-frame cost. */}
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
          {/* The three content feeds (Всё / Стена / Записи) are one entry; a
              single visible section needs no switcher and stays a plain tab. */}
          {subTabs.length > 1 && (
            <GroupTabButton
              indicatorId={indicatorId}
              label={t("profile.allContent")}
              active={inGroup}
              open={subTabsOpen}
              onClick={() => {
                // Coming from another tab: enter the group, row stays folded.
                // Already inside: the second tap unfolds the choice row.
                if (inGroup) setSubTabsOpen((open) => !open);
                else switchTab("all");
              }}
              hideIndicator={!!scrubKey}
            />
          )}
          {subTabs.length === 1 && (
            <TabButton
              indicatorId={indicatorId}
              tab={subTabs[0]}
              active={activeTab === subTabs[0].key}
              onClick={() => switchTab(subTabs[0].key)}
              hideIndicator={!!scrubKey}
            />
          )}
          {canViewAchievements && (
            <TabButton
              indicatorId={indicatorId}
              tab={{
                key: "achievements",
                icon: Trophy,
                label: t("profile.achievements"),
              }}
              active={activeTab === 'achievements'}
              onClick={() => switchTab('achievements')}
              hideIndicator={!!scrubKey}
            />
          )}
          {canViewGifts && (
            <TabButton
              indicatorId={indicatorId}
              tab={{
                key: "gifts",
                icon: Gift,
                label: t("profile.gifts"),
              }}
              active={activeTab === 'gifts'}
              onClick={() => switchTab('gifts')}
              hideIndicator={!!scrubKey}
            />
          )}
          {canViewSubscriptions && (
            <SubscribersTabButton
              indicatorId={indicatorId}
              activeTab={activeTab}
              onClick={() => switchTab('subscribers')}
              hideIndicator={!!scrubKey}
            />
          )}
          {scrubKey && scrubInitialRef.current && (
            <ScrubIndicator
              rowRef={scrubRowRef}
              tabKey={scrubKey}
              initial={scrubInitialRef.current}
            />
          )}
        </div>
        </div>

        {/* Group row: «Всё / Стена / Записи», unfolded from under the bar.
            Stays open while the user is inside the group so the current feed
            is always readable; albums are reachable from the wall chip. */}
        <AnimatePresence initial={false}>
          {subTabsOpen && inGroup && subTabs.length > 1 && (
            <motion.div
              key="sub-tabs-row"
              initial={reduceMotion ? false : { height: 0, opacity: 0, filter: "blur(6px)" }}
              animate={{ height: "auto", opacity: 1, filter: "blur(0px)" }}
              exit={{ height: 0, opacity: 0, filter: "blur(4px)" }}
              transition={morphTransition(reduceMotion, springFor("reveal", reduceMotion))}
              style={morphOrigin({ y: 0 })}
              className="relative z-10 overflow-hidden"
            >
              <div className="flex flex-wrap items-center gap-0.5 border-t border-border/60 px-2.5 pb-1.5 pt-0.5 sm:px-1.5">
                {subTabs.map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.key}
                      data-no-scrub
                      onClick={() => switchTab(tab.key)}
                      className={albumRowClass(activeTab === tab.key)}
                      aria-pressed={activeTab === tab.key}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {tab.label}
                    </button>
                  );
                })}
                {activeTab === "wall" && (albums.length > 0 || isOwnProfile) && (
                  <button
                    data-no-scrub
                    onClick={toggleAlbumsRow}
                    className={albumRowClass(albumsOpen || selectedAlbumId !== null)}
                    title={t("profile.albums")}
                  >
                    <LayoutGrid className="h-3.5 w-3.5" />
                    {t("profile.albums")}
                    <motion.span
                      className="inline-flex"
                      animate={{ rotate: albumsOpen || selectedAlbumId !== null ? 180 : 0 }}
                      transition={springFor("snappy", reduceMotion)}
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                    </motion.span>
                  </button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Album row: «Все» + album chips + create. Drops below the tab
            buttons inside the sticky bar when opened — the row unfolds from
            the bar itself (height + blur morph), not by popping into place. */}
        <AnimatePresence initial={false}>
        {showAlbumsRow && (
          <motion.div
            key="albums-row"
            initial={reduceMotion ? false : { height: 0, opacity: 0, filter: "blur(6px)" }}
            animate={{ height: "auto", opacity: 1, filter: "blur(0px)" }}
            exit={{ height: 0, opacity: 0, filter: "blur(4px)" }}
            transition={morphTransition(reduceMotion, springFor("reveal", reduceMotion))}
            style={morphOrigin({ y: 0 })}
            className="relative z-10 overflow-hidden"
          >
          <div className="flex flex-wrap items-center gap-0.5 border-t border-border/60 px-2.5 pb-1.5 pt-0.5 sm:px-1.5">
            <button
              onClick={() => {
                snapToBar();
                setSelectedAlbumId(null);
              }}
              className={albumRowClass(selectedAlbumId === null)}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              {t("profile.allPosts")}
            </button>
            {albums.map((album) => (
              <button
                key={album.id}
                onClick={() => {
                  snapToBar();
                  setSelectedAlbumId(album.id);
                }}
                className={albumRowClass(selectedAlbumId === album.id)}
              >
                <span className="max-w-40 truncate">{album.name}</span>
              </button>
            ))}
            {isOwnProfile && !creatingAlbum && (
              <button
                onClick={() => setCreatingAlbum(true)}
                className="inline-flex items-center rounded-md px-2 py-1.5 text-muted-foreground transition-colors hover:text-primary"
                title={t("profile.createAlbum")}
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          </motion.div>
        )}
        </AnimatePresence>
      </motion.div>

      {/* Create-album dialog — modal so it works on phones too (full-width
          sheet instead of the cramped inline input row). */}
      <Dialog open={creatingAlbum} onOpenChange={setCreatingAlbum}>
        <DialogContent className="gap-5 overflow-hidden rounded-2xl border-border/70 bg-card p-5 shadow-2xl sm:max-w-md sm:p-6">
          <DialogHeader className="text-left">
            <DialogTitle className="text-base">{t("profile.createAlbum")}</DialogTitle>
            <DialogDescription>
              {t("profile.albumCreateHint")}
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitCreateAlbum();
            }}
            className="space-y-5"
          >
            <input
              autoFocus
              value={newAlbumName}
              onChange={(e) => setNewAlbumName(e.target.value)}
              placeholder={t("profile.albumNamePlaceholder")}
              maxLength={80}
              className="h-12 w-full rounded-xl border border-border/60 bg-muted/30 px-4 text-sm outline-none transition-[border-color,box-shadow,background-color] placeholder:text-muted-foreground/70 focus:border-primary/50 focus:bg-background focus:ring-4 focus:ring-primary/10"
            />
            <DialogFooter className="gap-2 sm:gap-2.5">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setCreatingAlbum(false);
                  setNewAlbumName("");
                }}
                className="rounded-lg px-5 hover:bg-muted"
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                className="rounded-lg px-6 shadow-sm"
              >
                {t("common.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Tab Content — one always-mounted wrapper. Short tabs hold a
          viewport-tall minimum height (min-h-[100dvh]) so the tab bar can
          always pin at the top after a switch; switching positions the view
          at the bar (see snapToBar), so the new tab opens with the bar at
          the top and its content visible from the very start. An open album
          shows the album view instead of the full wall. */}
      <div
        ref={tabBodyWrapRef}
        data-profile-tab={activeTab}
        // Social layout: the body joins the bar with no gap, and its -1px pull
        // lets the feed's own top hairline sit exactly on the bar's bottom
        // border instead of stacking a second line right under it. Forum panels
        // keep their spacing and surface.
        className={`min-h-[100dvh]${contentPanel ? " surface-panel mt-3 rounded-xl border border-border/60 p-3 shadow-sm" : " !-mt-px"}`}
      >
        <motion.div
          key={bodyKey}
          initial={bodyEnter.initial}
          animate={bodyEnter.animate}
          transition={bodyTransition}
          style={morphOrigin({ y: 0 })}
        >
        {activeTab === 'all' && allTabVisible && (
          <Suspense fallback={null}>
            <ProfileAllTab
              key={userId}
              profileUserId={userId}
              profileUsername={profile.username}
              includeThreads={showThreadsTab && canViewThreads}
              includeWall={wallTabVisible && !wallHiddenFromViewer}
              currentUserId={currentUser?.id || null}
              currentUsername={currentUsername}
              currentUserColor={currentUserColor}
            />
          </Suspense>
        )}

        {activeTab === 'wall' && wallTabVisible && (
          <div>
          {selectedAlbum ? (
            <ProfileAlbumView
              album={selectedAlbum}
              profileUserId={userId}
              currentUserId={currentUser?.id || null}
              currentUsername={currentUsername}
              currentUserColor={currentUserColor}
              isOwnProfile={isOwnProfile}
              onAddPosts={(postIds) => addPosts(selectedAlbum.id, postIds)}
              onRemovePost={(postId) => removePost(selectedAlbum.id, postId)}
              onRenameAlbum={(name) => handleRenameAlbum(selectedAlbum.id, name)}
              onDeleteAlbum={() => handleDeleteAlbum(selectedAlbum.id)}
              onAlbumPostsChanged={loadAlbums}
            />
          ) : (
            <ProfileWall
              profileUserId={userId}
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
        </div>
      )}

      {activeTab === 'achievements' && canViewAchievements && trophiesLoaded && (
        <div>
          {trophies.length === 0 ? (
            <p className="text-muted-foreground">{t("profile.noAchievements")}</p>
          ) : (
            <div className="space-y-6">
              {/* Trophy case — the rarest hand-granted awards. Quest
                  milestones live on the quests page, linked below. */}
              <TrophyShowcase trophies={trophies} />

              {/* Link to the quests page */}
              <div className="pt-2">
                <Link
                  to={`/achievements/${userId}`}
                  className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-primary transition-colors group/link"
                >
                  <Trophy className="w-4 h-4 group-hover/link:text-amber-400 transition-colors" />
                  {t("achievements.goToQuests")}
                  <span className="text-xs text-muted-foreground/50">
                    ({trophies.length})
                  </span>
                  <span className="ml-1 group-hover/link:translate-x-0.5 transition-transform">→</span>
                </Link>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'threads' && showThreadsTab && canViewThreads && (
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

      {activeTab === 'gifts' && canViewGifts && (
        <div>
          <Suspense fallback={null}>
            <GiftsTab
              userId={userId}
              isOwnProfile={isOwnProfile}
              giftCatalog={giftCatalog}
              recipientUsername={profile.username}
              onGiftSent={onGiftSent}
            />
          </Suspense>
        </div>
      )}

      {activeTab === 'subscribers' && canViewSubscriptions && (
        <div>
          <Suspense fallback={null}>
            <SubscriptionsPanel userId={userId} />
          </Suspense>
        </div>
      )}
        </motion.div>
      </div>
    </>
  );
}