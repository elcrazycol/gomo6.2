import { useEffect, useLayoutEffect, useState, useRef, useCallback, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useLocation } from "react-router-dom";
import { NavigationLink } from "@/components/NavigationLink";
import { motion, AnimatePresence, useScroll, useMotionValueEvent, useMotionValue, useTransform, animate, useReducedMotion, useAnimationControls } from "motion/react";
import { SPRING } from "@/lib/motion";
import { isFeedRoute } from "@/lib/viewTransitions";
import { springFor, EASE_OUT_EXPO } from "@/lib/motion";
import { useTransitionStyle } from "@/hooks/useTransitionStyle";
import { useProfileCache } from "@/contexts/ProfileCacheContext";
import { Input } from "@/components/ui/input";
import { NotificationBell } from "@/components/NotificationBell";
import { ChatIcon } from "@/components/ChatIcon";
import { MobileMenu } from "@/components/MobileMenu";
import { MobileBottomNav } from "@/components/MobileBottomNav";
import { TopLoadingBar } from "@/components/TopLoadingBar";
import { HeaderUsername } from "@/components/HeaderUsername";
import { HeaderIconButton, HeaderIconLink } from "@/components/HeaderIconButton";
import { InkBar } from "@/components/ui/ink-bar";
import { usePassAttention } from "@/hooks/usePassAttention";
import { useModerationCounters } from "@/hooks/useModerationCounters";
import { UnreadBadge } from "@/components/UnreadBadge";
import { Footer } from "@/components/Footer";
import { CookieBanner } from "@/components/CookieBanner";
import { GuestSignupBanner } from "@/components/GuestSignupBanner";
import { Gomo6Mark } from "@/components/Gomo6Mark";
import { HeaderStoriesCompact } from "@/components/stories/HeaderStoriesCompact";
import { Gavel, Settings, SkipBack, SkipForward, Play, Pause, Volume2, X, Search, Ticket, Newspaper } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { searchGlobal, type GlobalSearchResult, type SearchUser } from "@/utils/globalSearch";
import { TelegramSearchPanel } from "@/components/search/TelegramSearchPanel";
import {
  MessengerSearchPanel,
  findMessengerConversations,
  isMessengerNotesQuery,
  normalizeMessengerQuery,
} from "@/components/search/MessengerSearchPanel";
import type { SearchCategory } from "@/utils/searchHistory";
import { resetMessengerSession, useMessengerStore } from "@/stores/messengerStore";
import { refreshProfileSummary } from "@/utils/profileSummaryLoader";
import { useNotificationStore } from "@/stores/notificationStore";
import { useAuth } from "@/hooks/useAuth";
import { useProfileInvalidation } from "@/hooks/useProfileInvalidation";
import { useQueryClient } from "@tanstack/react-query";
import { eventManager } from "@/services/eventManager";
import { useTabTitle } from "@/hooks/useTabTitle";
import { useProfileRealtimeInvalidation } from "@/hooks/useProfileRealtimeInvalidation";
import { getHeaderBehavior, HEADER_BEHAVIOR_EVENT, type HeaderBehavior } from "@/lib/headerBehavior";
import { getNavigationStyle, NAVIGATION_STYLE_EVENT, type NavigationStyle } from "@/lib/navigationStyle";
import { useFavoritesStore } from "@/stores/favoritesStore";

interface AppLayoutProps {
  children: React.ReactNode;
}

type AudioInstance = (HTMLMediaElement & { playing?: boolean; media?: HTMLMediaElement; on?: (event: string, handler: (...args: unknown[]) => void) => void }) | { play: () => Promise<void>; pause: () => void; media?: HTMLMediaElement; on?: (event: string, handler: (...args: unknown[]) => void) => void; muted?: boolean; paused?: boolean; ended?: boolean; currentTime?: number; duration?: number; volume?: number | (() => number) };
type PlaylistEntry = { id: string; title: string; src?: string; index: number };

/** Landing pages of the bottom tab bar: switches between them are instant
 *  (native tab-bar feel), deeper pushes keep the page entrance. */
const TAB_ROOT_PATHS = new Set([
  "/",
  "/feed",
  "/mine",
  "/history",
  "/favorites",
  "/g",
  "/gomosubs",
  "/messages",
]);
const isTabRoot = (path: string) =>
  TAB_ROOT_PATHS.has(path) || /^\/profile\/[^/]+$/.test(path);

type NowPlayingState = {
  id: string;
  title: string;
  instance: AudioInstance;
  playlistId?: string;
  playlistIndex?: number;
};

export const AppLayout = ({ children }: AppLayoutProps) => {
  const navigate = useNavigate();
  const location = useLocation();
  const isMessengerPage = location.pathname.startsWith('/messages');

  // Page-level entrance: rise + expo fade, never scale. A scale on the whole
  // <main> (twenty cards with images) forces the GPU to re-rasterize the
  // giant layer every frame and the entrance stutters on entry; a translate
  // only re-composites. No remount: the controls retarget the live tree, so
  // a re-tap mid-flight reverses from the current values with velocity
  // instead of restarting.
  const transitionStyle = useTransitionStyle();
  const reduceMotion = useReducedMotion();
  const enterControls = useAnimationControls();
  const prevPathRef = useRef(location.pathname);

  useEffect(() => {
    const prev = prevPathRef.current;
    prevPathRef.current = location.pathname;
    // No entrance on the very first render, and none for feed↔раздел hops —
    // Index animates those itself.
    if (prev === location.pathname || (isFeedRoute(prev) && isFeedRoute(location.pathname))) return;
    // Bottom-tab switches (лента/gomosubs/чаты/профиль) are instant like a
    // native tab bar: the destination paints from cache/skeleton and a
    // whole-page rise over 20 cards with images is exactly the switch jank.
    // Any /profile/:id root counts (no user lookup: the hook order below must
    // not move, and the effect must not depend on auth state).
    if (isTabRoot(prev) && isTabRoot(location.pathname)) return;
    if (transitionStyle === "none" || reduceMotion) return;
    enterControls.set({ opacity: 0, y: 10 });
    void enterControls.start({
      opacity: 1,
      y: 0,
      transition: {
        opacity: { duration: 0.16, ease: EASE_OUT_EXPO },
        y: springFor("standard", false),
      },
    });
  }, [location.pathname, transitionStyle, reduceMotion, enterControls]);
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const { user } = useAuth(); // Use cached auth hook instead of local state
  // Claimable quest rewards for the header badge (0 for guests — no fetch).
  const passAttention = usePassAttention(user?.id);
  const { loadProfile } = useProfileCache();
  const [isModerator, setIsModerator] = useState(false);
  // Ticket-only staff (developer/curator) get the moderation entry pointing
  // straight at /moderation/tickets; helpers/moderators/admins keep the full area.
  const [isTicketOnlyStaff, setIsTicketOnlyStaff] = useState(false);
  const canAccessModeration = Boolean(user) && (isModerator || isTicketOnlyStaff);
  const moderationCounters = useModerationCounters(canAccessModeration);
  const moderationTo = isTicketOnlyStaff && !isModerator ? "/moderation/tickets" : "/moderation";
  const [isHeaderVisible, setIsHeaderVisible] = useState(true);
  // "fixed" (default) keeps the header on screen; "auto-hide" lets it slide
  // away on scroll-down. Read once from localStorage, then kept live by the
  // HEADER_BEHAVIOR_EVENT subscription below.
  const [headerBehavior, setHeaderBehaviorState] = useState<HeaderBehavior>(() => getHeaderBehavior());
  const [navigationStyle, setNavigationStyleState] = useState<NavigationStyle>(() => getNavigationStyle());
  const [nowPlaying, setNowPlaying] = useState<NowPlayingState | null>(null);
  const [nowPlayingHidden, setNowPlayingHidden] = useState(false);
  const [queue, setQueue] = useState<string[]>([]);
  const audioMapRef = useRef<Map<string, { inst: AudioInstance; title: string; playlistId?: string; playlistIndex?: number }>>(
    new Map()
  );
  const playlistMapRef = useRef<
    Map<
      string,
      {
        id: string;
        title: string;
        src?: string;
        index: number;
      }[]
    >
  >(new Map());
  const [progress, setProgress] = useState<{ current: number; duration: number }>({ current: 0, duration: 0 });
  const lastProgressUpdateRef = useRef<number>(0);
  const [volume, setVolume] = useState(1);
  const storedVolumeRef = useRef<number | null>(null);
  const lastTrackRef = useRef<{ id: string; title: string; src?: string } | null>(null);
  const [restored, setRestored] = useState(false);
  const controlRef = useRef<(action: "prev" | "next" | "toggle" | "mute") => void>(() => {});
  const [searchQuery, setSearchQuery] = useState("");
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [desktopSearchExpanded, setDesktopSearchExpanded] = useState(false);
  const [searchCategory, setSearchCategory] = useState<SearchCategory>("all");
  const [searchResults, setSearchResults] = useState<GlobalSearchResult>({ users: [], boards: [], threads: [], posts: [], wall_posts: [] });
  const [hideMessengerChrome, setHideMessengerChrome] = useState(false);
  // Two wrappers, two refs — a single shared ref was zeroed by whichever one
  // unmounted (React calls the stale callback with null), so the "outside?"
  // test silently broke whenever both had been mounted once (resize).
  const mobileSearchRef = useRef<HTMLFormElement | null>(null);
  const desktopSearchRef = useRef<HTMLDivElement | null>(null);
  const desktopSearchInputRef = useRef<HTMLInputElement | null>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement | null>(null);
  // Timestamp of the last pointerdown/scroll inside the quick-search UI. A touch
  // blurs the field with `relatedTarget === null`, so blur alone cannot tell
  // "tapped a result / scrolled the list" from "tapped the page".
  const searchPointerInsideRef = useRef(0);
  const lastPlayEventRef = useRef<string | null>(null);
  const isBackgroundResumeRef = useRef(false);
  const { scrollY } = useScroll();

  // ── Quick search: taps, blur and closing ─────────────────────────────────
  const isInsideSearch = useCallback(
    (node: Node | null | undefined) =>
      !!node &&
      (!!mobileSearchRef.current?.contains(node) || !!desktopSearchRef.current?.contains(node)),
    [],
  );

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setMobileSearchOpen(false);
    setDesktopSearchExpanded(false);
    setSearchCategory("all");
    // Leaving the search forgets the term. It used to survive every close, so
    // the next tap on the lens reopened the panel with the old query and stale
    // results already in it. Clearing here covers all exits at once: the lens
    // toggle, the × button, an outside tap, Escape, a result tap and a route
    // change. The /search page keeps its own draft in the URL, so nothing is
    // lost when the user submitted the term.
    setSearchQuery("");
    setSearchResults({ users: [], boards: [], threads: [], posts: [], wall_posts: [] });
    setSearchLoading(false);
  }, []);

  // Blur must not collapse the panel when the blur is a side effect of tapping
  // or scrolling inside it (focus moves to nothing on a touch, so
  // `relatedTarget` is null on mobile). Closing is left to the click/tap
  // itself, an outside tap, Escape, or the route change.
  const handleSearchBlur = (relatedTarget: EventTarget | null) => {
    if (isInsideSearch(relatedTarget as Node | null)) return;
    if (Date.now() - searchPointerInsideRef.current < 1200) return;
    closeSearch();
  };

  // One click, at most, is dropped right after a tap we already navigated on —
  // otherwise that click lands wherever the vanished row used to be, which on a
  // feed is another card's link.
  const swallowClickRef = useRef<((event: MouseEvent) => void) | null>(null);
  const swallowTimerRef = useRef<number | null>(null);

  const stopSwallowingSearchClick = useCallback(() => {
    if (swallowClickRef.current) {
      window.removeEventListener("click", swallowClickRef.current, true);
      swallowClickRef.current = null;
    }
    if (swallowTimerRef.current !== null) {
      window.clearTimeout(swallowTimerRef.current);
      swallowTimerRef.current = null;
    }
  }, []);

  const swallowNextSearchClick = useCallback(() => {
    stopSwallowingSearchClick();
    const handler = (nativeEvent: MouseEvent) => {
      nativeEvent.preventDefault();
      nativeEvent.stopPropagation();
      stopSwallowingSearchClick();
    };
    swallowClickRef.current = handler;
    window.addEventListener("click", handler, true);
    // iOS/WebKit really swallows the click: drop the guard when it never comes.
    swallowTimerRef.current = window.setTimeout(stopSwallowingSearchClick, 600);
  }, [stopSwallowingSearchClick]);

  useEffect(() => stopSwallowingSearchClick, [stopSwallowingSearchClick]);

  const handleSearchNavigateHref = useCallback(
    (href: string, touchTriggered = false) => {
      closeSearch();
      if (touchTriggered) {
        swallowNextSearchClick();
        navigate(href);
      }
    },
    [closeSearch, swallowNextSearchClick, navigate],
  );

  // ── Messenger-first header search ─────────────────────────────────────────
  // On /messages the same header search (mobile capsule + desktop pill) opens
  // chats, notes and users directly as conversations. The global search panel
  // stays in charge on every other page.
  const openMessengerConversation = useCallback(
    (conversationId: string) => {
      closeSearch();
      navigate(`/messages?conversation=${encodeURIComponent(conversationId)}`);
    },
    [closeSearch, navigate],
  );

  const openNotesFromSearch = useCallback(async () => {
    const store = useMessengerStore.getState();
    const existing = store.conversations.find((conversation) => conversation.is_notes);
    if (existing) {
      openMessengerConversation(existing.id);
      return;
    }
    closeSearch();
    const id = await store.ensureNotesConversation();
    if (id) navigate(`/messages?conversation=${encodeURIComponent(id)}`);
  }, [closeSearch, navigate, openMessengerConversation]);

  const openUserChatFromSearch = useCallback(
    async (user: Pick<SearchUser, "id" | "username">) => {
      const store = useMessengerStore.getState();
      const username = user.username.toLowerCase();
      const existing = store.conversations.find(
        (conversation) =>
          !conversation.is_group &&
          !conversation.is_notes &&
          (conversation.other_user_id === user.id ||
            conversation.other_username?.toLowerCase() === username),
      );
      if (existing) {
        openMessengerConversation(existing.id);
        return;
      }
      closeSearch();
      const id = await store.createConversation(user.id);
      if (id) navigate(`/messages?conversation=${encodeURIComponent(id)}`);
    },
    [closeSearch, navigate, openMessengerConversation],
  );

  const submitMessengerSearch = async () => {
    const term = searchQuery.trim();
    if (!term) return;
    if (isMessengerNotesQuery(term)) {
      await openNotesFromSearch();
      return;
    }
    const store = useMessengerStore.getState();
    const localMatches = findMessengerConversations(store.conversations, term);
    if (localMatches[0]) {
      openMessengerConversation(localMatches[0].id);
      return;
    }
    const q = normalizeMessengerQuery(term);
    setSearchLoading(true);
    try {
      const results = await searchGlobal(term, {
        users: 12,
        boards: 1,
        threads: 1,
        posts: 1,
        wall_posts: 1,
      });
      const exact = results.users.find(
        (user) =>
          user.username.toLowerCase() === q ||
          user.display_name?.trim().toLowerCase() === q,
      );
      const target = exact ?? results.users[0];
      if (target) {
        await openUserChatFromSearch(target);
        return;
      }
      if (term.length >= 2) {
        const typeSuffix =
          searchCategory && searchCategory !== "all"
            ? `&type=${encodeURIComponent(searchCategory)}`
            : "";
        navigate(`/search?q=${encodeURIComponent(term)}${typeSuffix}`);
        closeSearch();
      }
    } finally {
      setSearchLoading(false);
    }
  };

  // ── Header hide/show animation ─────────────────────────────────────────────
  // The header is position:fixed, so the content below it is padded to
  // compensate. The old implementation animated the header translate and
  // flipped the content padding through two independent mechanisms (React state
  // + its own animation), so the content jumped the instant the state changed
  // while the header was still sliding — the visible jank. The padding was also
  // a hardcoded guess at the header height, which caused the off-by-a-few-
  // pixels offset. Now BOTH the header translate and the content padding derive
  // from a single animated motion value (`headerProgress`) and the real,
  // measured header height, so they move in perfect lockstep and the animation
  // cancels/reverses cleanly when the scroll direction flips.
  const [headerHeight, setHeaderHeight] = useState(60);
  const headerRef = useRef<HTMLElement | null>(null);
  const isHeaderVisibleRef = useRef(true);
  // Read by the scroll handlers (which run outside React's render cycle).
  const headerBehaviorRef = useRef<HeaderBehavior>(headerBehavior);
  // Profile content switches (profile tabs/albums) change the document height;
  // Chrome clamps the scroll and the synthetic "scrolled up" reads as a user
  // scroll-up, popping the header back in right as the user switches tabs.
  // The scroll handler pauses while this timestamp is in the future.
  const suspendHeaderToggleUntilRef = useRef(0);
  const prefersReducedMotionRef = useRef(false);
  const headerProgress = useMotionValue(1); // 1 = fully visible, 0 = hidden
  // Presence of the app chrome (header + bottom nav) for chrome-less surfaces
  // (messenger mobile chat, full-bleed channel chat). Instead of unmounting the
  // header/nav — an instant pop — the chrome slides away with one shared spring:
  // the header travels up, the bottom nav travels down, and the content padding
  // (also derived below from the same value) collapses in the very same frames,
  // so nothing moves asynchronously.
  const chromePresence = useMotionValue(1);
  const nowPlayingPadPx = nowPlaying && !nowPlayingHidden ? 52 : 0;
  const headerY = useTransform([headerProgress, chromePresence], ([p, cp]: number[]) =>
    headerHeight * p * cp - headerHeight);
  const contentPad = useTransform([headerProgress, chromePresence], ([p, cp]: number[]) =>
    cp * (24 + (headerHeight - 24) * p + nowPlayingPadPx));
  // Sticky elements (profile tab bar) offset by the header's visible bottom
  // edge: flush under the header when open, flush with the viewport top when
  // hidden — unlike contentPad, which keeps a 24px breathing gap at the top.
  const stickyPad = useTransform([headerProgress, chromePresence], ([p, cp]: number[]) =>
    cp * (headerHeight * p + nowPlayingPadPx));
  const nowPlayingTop = useTransform([headerProgress, chromePresence], ([p, cp]: number[]) =>
    12 + headerHeight * p * cp);

  useTabTitle();

  // Global SPA navigation listener (used by ProfileHoverCard etc.)
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail) navigate(detail);
    };
    window.addEventListener('navigate-to', handler);
    return () => window.removeEventListener('navigate-to', handler);
  }, [navigate]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const hidden = localStorage.getItem("nowPlayingHidden") === "true";
    setNowPlayingHidden(hidden);
  }, []);
  useEffect(() => {
    if (!nowPlaying) return;
    setNowPlayingHidden(false);
    if (typeof window !== "undefined") localStorage.removeItem("nowPlayingHidden");
  }, [nowPlaying]);

  const pauseOthers = (exceptId?: string) => {
    audioMapRef.current.forEach((entry, key) => {
      if (key === exceptId) return;
      if (!entry.inst) return;

      // For Plyr instances, check the actual media element
      const media = entry.inst.media || entry.inst;
      const isPlaying = media && !media.paused && !media.ended;
      
      if (isPlaying) {
        if (entry.inst.pause) {
          entry.inst.pause();
        } else if (media.pause) {
          media.pause();
        }
      }
    });
  };

  useEffect(() => {
    if (typeof window !== "undefined" && "scrollRestoration" in window.history) {
      const prev = window.history.scrollRestoration;
      try {
        window.history.scrollRestoration = "manual";
      } catch (e) {
        console.warn("Unable to set scrollRestoration:", e);
      }
      return () => {
        try {
          window.history.scrollRestoration = prev;
        } catch {
          /* ignore */
        }
      };
    }
  }, []);

  const getOrderedIds = useCallback(() => {
    if (nowPlaying?.playlistId) {
      const list = playlistMapRef.current.get(nowPlaying.playlistId) || [];
      if (list.length) return list.map((i) => i.id);
    }
    return queue;
  }, [nowPlaying?.playlistId, queue]);

  const playTrackById = useCallback((targetId: string) => {
    setNowPlayingHidden(false);
    if (typeof window !== "undefined") localStorage.removeItem("nowPlayingHidden");
    
    // Reset duplicate event protection when explicitly playing a track
    lastPlayEventRef.current = null;
    let entry = audioMapRef.current.get(targetId);
    let hasMedia = !!(entry?.inst?.media || entry?.inst instanceof HTMLMediaElement);

    // Reconstruct from playlist cache if missing
    if (!entry?.inst?.play || !hasMedia) {
      const orderedIds = getOrderedIds();
      const playlistId = nowPlaying?.playlistId;
      const list = playlistId ? playlistMapRef.current.get(playlistId) || [] : [];
      const meta = list.find((i) => i.id === targetId);
      if (meta?.src) {
        const audio = new Audio(meta.src);
        audio.preload = "metadata";
        audio.crossOrigin = "anonymous";
        const v = storedVolumeRef.current !== null ? storedVolumeRef.current : volume;
        audio.volume = v;
        audioMapRef.current.set(targetId, {
          inst: audio,
          title: meta.title || "Аудио",
          playlistId,
          playlistIndex: meta.index,
        });

        const persist = () => {
          const now = performance.now();
          if (now - lastProgressUpdateRef.current < 500) return;
          lastProgressUpdateRef.current = now;
          setProgress({ current: audio.currentTime || 0, duration: audio.duration || 0 });
          localStorage.setItem(
            "audio-last",
            JSON.stringify({
              id: targetId,
              title: meta.title || "Аудио",
              src: meta.src,
              volume: v,
              position: audio.currentTime || 0,
              playlistId,
              playlistIndex: meta.index,
            })
          );
        };
        audio.addEventListener("timeupdate", persist);
        audio.addEventListener("loadedmetadata", persist);
        audio.addEventListener("ended", () => {
          setProgress({ current: 0, duration: audio.duration || 0 });
          controlRef.current?.("next");
        });
        audio.addEventListener("error", (e) => {
          console.error("Audio playback error:", e);
          audioMapRef.current.delete(targetId);
          setQueue((q) => q.filter((k) => k !== targetId));
          controlRef.current?.("next");
        });
        audio.addEventListener("playing", () => setNowPlaying((cur) => (cur ? { ...cur, instance: audio } : cur)));
        audio.addEventListener("pause", () => setNowPlaying((cur) => (cur ? { ...cur, instance: audio } : cur)));
        hasMedia = true;
        entry = audioMapRef.current.get(targetId);
        setQueue((q) => (q.includes(targetId) ? q : [...q, targetId]));
      }
    }

    if (!entry?.inst?.play || !hasMedia) return;

    pauseOthers(targetId);
    entry.inst.play().catch((err) => {
      console.error("Failed to play audio:", err);
      audioMapRef.current.delete(targetId);
      setQueue((q) => q.filter((k) => k !== targetId));
      controlRef.current?.("next");
    });
    const playlistId = entry.playlistId ?? nowPlaying?.playlistId;
    const list = playlistId ? playlistMapRef.current.get(playlistId) || [] : [];
    const found = list.find((i) => i.id === targetId);
    setNowPlaying({
      id: targetId,
      title: entry.title,
      instance: entry.inst,
      playlistId,
      playlistIndex: found?.index,
    });
    setProgress({ current: entry.inst.currentTime || 0, duration: entry.inst.duration || 0 });
  }, [getOrderedIds, nowPlaying?.playlistId, volume]);

  const formatTime = (seconds: number) => {
    if (!Number.isFinite(seconds)) return "0:00";
    const s = Math.max(0, Math.floor(seconds));
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}:${sec.toString().padStart(2, "0")}`;
  };

  // Direction-based hide/show with a small dead zone. No cooldown needed: the
  // animation below is a single cancellable motion value, so rapid direction
  // flips just reverse the slide instead of stuttering.
  useMotionValueEvent(scrollY, "change", (latest) => {
    const previous = scrollY.getPrevious();
    if (previous === undefined) return;
    // Fixed header: never auto-hide, whatever the scroll direction.
    if (headerBehaviorRef.current !== "auto-hide") return;
    // Paused during a profile tab/content switch (gomo6:profile-content-switch):
    // the swap shrinks the page, Chrome clamps the scroll, and that synthetic
    // scroll-up must not re-show the header and drop the sticky tab bar.
    if (performance.now() < suspendHeaderToggleUntilRef.current) return;

    const doc = document.documentElement;
    const maxScroll = Math.max(0, doc.scrollHeight - window.innerHeight);
    const clampedLatest = Math.min(Math.max(latest, 0), maxScroll);
    const delta = latest - previous;
    if (Math.abs(delta) < 4) return;

    const atTop = clampedLatest <= 4;
    // Stay clear of the bottom by more than the padding collapse
    // (headerHeight − 24) plus margin: hiding any closer would shrink main,
    // clamp scrollTop, and the resulting synthetic upward scroll would
    // immediately re-show the header — a visible hide/show flicker.
    const nearBottom = clampedLatest >= maxScroll - Math.max(headerHeight + 8, 56);

    // Always show at the very top...
    if (atTop) {
      if (!isHeaderVisibleRef.current) setIsHeaderVisible(true);
      return;
    }
    // ...and never animate near the bottom (overscroll/bounce jitter).
    if (nearBottom) return;

    if (delta > 0 && clampedLatest > 120 && isHeaderVisibleRef.current) {
      setIsHeaderVisible(false);
      return;
    }
    if (delta < 0 && !isHeaderVisibleRef.current) {
      setIsHeaderVisible(true);
    }
  });

  // Wall-post overlay scroll bridge: the overlay has its own scroll container,
  // so we forward its scrollTop to the same hide/show logic used for window
  // scroll, keeping the header in sync.
  useEffect(() => {
    let prevScrollTop = 0;
    const onOverlayScroll = (e: Event) => {
      // Fixed header: the overlay's scroll must not hide it either.
      if (headerBehaviorRef.current !== "auto-hide") return;
      const { scrollTop, scrollHeight, clientHeight } = (e as CustomEvent).detail as {
        scrollTop: number;
        scrollHeight: number;
        clientHeight: number;
      };
      const maxScroll = Math.max(0, scrollHeight - clientHeight);
      const clampedLatest = Math.min(Math.max(scrollTop, 0), maxScroll);
      const delta = scrollTop - prevScrollTop;
      prevScrollTop = scrollTop;

      if (Math.abs(delta) < 4) return;

      const atTop = clampedLatest <= 4;
      const nearBottom = clampedLatest >= maxScroll - Math.max(headerHeight + 8, 56);

      if (atTop) {
        if (!isHeaderVisibleRef.current) setIsHeaderVisible(true);
        return;
      }
      if (nearBottom) return;

      if (delta > 0 && clampedLatest > 120 && isHeaderVisibleRef.current) {
        setIsHeaderVisible(false);
        return;
      }
      if (delta < 0 && !isHeaderVisibleRef.current) {
        setIsHeaderVisible(true);
      }
    };
    window.addEventListener("wall-post-scroll", onOverlayScroll);
    return () => window.removeEventListener("wall-post-scroll", onOverlayScroll);
  }, [headerHeight]);

  // When the wall-post overlay opens, force the header to stay
  // visible so it is always open at the top and the content padding
  // accounts for it. Normal scroll-based hide/show resumes when the
  // overlay closes.
  useEffect(() => {
    const onOverlayChange = (e: Event) => {
      const { isOpen } = (e as CustomEvent).detail as { isOpen: boolean };
      if (isOpen) {
        setIsHeaderVisible(true);
      }
    };
    window.addEventListener("wall-post-overlay", onOverlayChange);
    return () => window.removeEventListener("wall-post-overlay", onOverlayChange);
  }, []);

  // One shared, cancellable animation drives the header slide, the content
  // padding and the now-playing bar position in perfect sync.
  useEffect(() => {
    isHeaderVisibleRef.current = isHeaderVisible;
    if (prefersReducedMotionRef.current) {
      headerProgress.set(isHeaderVisible ? 1 : 0);
      return;
    }
    const controls = animate(headerProgress, isHeaderVisible ? 1 : 0, {
      duration: 0.32,
      ease: [0.32, 0.72, 0, 1],
    });
    return () => controls.stop();
  }, [isHeaderVisible, headerProgress]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => {
      prefersReducedMotionRef.current = mq.matches;
    };
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // Header behaviour preference (Settings → Appearance): pick up changes made
  // on another screen without a reload.
  useEffect(() => {
    const sync = () => setHeaderBehaviorState(getHeaderBehavior());
    window.addEventListener(HEADER_BEHAVIOR_EVENT, sync as EventListener);
    return () => window.removeEventListener(HEADER_BEHAVIOR_EVENT, sync as EventListener);
  }, []);

  // Navigation style preference (Settings → Appearance): new side-menu
  // navigation vs the classic bottom tab bar. Mirrors into <html> so CSS that
  // offsets bottom-docked UI (privacy bar, FABs) can drop the reserved space.
  useEffect(() => {
    const sync = () => setNavigationStyleState(getNavigationStyle());
    window.addEventListener(NAVIGATION_STYLE_EVENT, sync as EventListener);
    return () => window.removeEventListener(NAVIGATION_STYLE_EVENT, sync as EventListener);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.navigationStyle = navigationStyle;
  }, [navigationStyle]);

  // Keep the ref (read by the scroll handlers) in sync, and bring the header
  // straight back when the user switches to "fixed" while it was hidden —
  // there is no scroll event to do it for us.
  useEffect(() => {
    headerBehaviorRef.current = headerBehavior;
    if (headerBehavior === "fixed") setIsHeaderVisible(true);
  }, [headerBehavior]);

  // Restore last audio session on load (paused) and volume from storage
  useEffect(() => {
    const savedVol = localStorage.getItem("audio-volume");
    if (savedVol) {
      const v = Number(savedVol);
      if (!Number.isNaN(v)) {
        storedVolumeRef.current = Math.min(1, Math.max(0, v));
        setVolume(storedVolumeRef.current);
      }
    }

    // restore cached playlists
    const cachedPlaylists = localStorage.getItem("playlist-cache");
    if (cachedPlaylists) {
      try {
        const parsed = JSON.parse(cachedPlaylists);
        if (parsed && typeof parsed === "object") {
        Object.entries(parsed).forEach(([pid, list]) => {
          if (Array.isArray(list)) {
            playlistMapRef.current.set(
              pid,
              list.map((p) => ({
                id: (p as PlaylistEntry).id,
                title: (p as PlaylistEntry).title || "Аудио",
                src: (p as PlaylistEntry).src,
                index: (p as PlaylistEntry).index ?? 0,
              }))
            );
          }
        });
        }
      } catch {
        /* ignore */
      }
    }

    if (localStorage.getItem("nowPlayingHidden") === "true") {
      return;
    }

    const saved = localStorage.getItem("audio-last");
    if (!saved) return;
    try {
      const data = JSON.parse(saved);
      if (!data?.id || !data?.src) return;

      const audio = new Audio(data.src);
      audio.crossOrigin = "anonymous";
      audio.preload = "metadata";
      const savedPos = data.position || 0;
      const savedVol =
        storedVolumeRef.current !== null
          ? storedVolumeRef.current
          : typeof data.volume === "number"
          ? data.volume
          : 1;
      const applySavedPosition = () => {
        if (Number.isFinite(savedPos)) audio.currentTime = savedPos;
      };
      if (audio.readyState > 0) {
        applySavedPosition();
      } else {
        audio.addEventListener("loadedmetadata", applySavedPosition, { once: true });
      }
      audio.volume = savedVol;

      const id = data.id;
      const title = data.title || "Аудио";
      const playlistId = data.playlistId;
      const playlistIndex = data.playlistIndex;

      lastTrackRef.current = { id, title, src: data.src };

      audioMapRef.current.set(id, { inst: audio, title, playlistId, playlistIndex });
      if (playlistId !== undefined) {
        const storedList = localStorage.getItem(`playlist-last-${playlistId}`);
        if (storedList) {
          try {
        const parsed = JSON.parse(storedList);
        if (Array.isArray(parsed)) {
          playlistMapRef.current.set(
            playlistId,
            parsed.map((p) => ({
              id: (p as PlaylistEntry).id,
              title: (p as PlaylistEntry).title || "Аудио",
              src: (p as PlaylistEntry).src,
              index: (p as PlaylistEntry).index ?? 0,
            }))
          );
        }
      } catch {
        /* ignore */
      }
        }
      }
      if (playlistId !== undefined && playlistIndex !== undefined) {
        const list = playlistMapRef.current.get(playlistId) || [];
        const filtered = list.filter((item) => item.id !== id);
        filtered.push({ id, title, src: data.src, index: playlistIndex });
        filtered.sort((a, b) => a.index - b.index);
        playlistMapRef.current.set(playlistId, filtered);
        localStorage.setItem(
          "playlist-cache",
          JSON.stringify(Object.fromEntries(Array.from(playlistMapRef.current.entries())))
        );
      }
      setQueue((q) => (q.includes(id) ? q : [...q, id]));
      setNowPlaying({ id, title, instance: audio, playlistId, playlistIndex });
      setVolume(savedVol);
      setProgress({ current: savedPos, duration: audio.duration || 0 });

      const update = () => {
        const now = performance.now();
        if (now - lastProgressUpdateRef.current < 500) return;
        lastProgressUpdateRef.current = now;
        const current = audio.currentTime || 0;
        const duration = audio.duration || 0;
        setProgress({ current, duration });
        localStorage.setItem(
          "audio-last",
          JSON.stringify({
            id,
            title,
            src: data.src,
            volume: audio.volume,
            position: current,
            playlistId,
            playlistIndex,
          })
        );
      };
      audio.addEventListener("timeupdate", update);
      audio.addEventListener("loadedmetadata", update);
      audio.addEventListener("ended", () => {
        setProgress({ current: 0, duration: audio.duration || 0 });
        controlRef.current?.("next");
      });
      audio.addEventListener("error", (e) => {
        console.error("Audio restore error:", e);
        audioMapRef.current.delete(id);
        setQueue((q) => q.filter((k) => k !== id));
        setNowPlaying(null);
        setProgress({ current: 0, duration: 0 });
      });

      // keep persisted state updated while paused
      const persistPaused = () => {
        if (!lastTrackRef.current?.src) return;
        localStorage.setItem(
          "audio-last",
          JSON.stringify({
            id,
            title,
            src: lastTrackRef.current.src,
            volume: audio.volume,
            position: audio.currentTime || 0,
            playlistId,
            playlistIndex,
          })
        );
      };
      audio.addEventListener("pause", persistPaused);
      setRestored(true);
    } catch (e) {
      console.error("Failed to restore audio-last", e);
    }
  }, []);

  useEffect(() => {
    const handleAudioPlay = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail) return;

      const id = detail.playerId || crypto.randomUUID();
      const title = detail.title || "Áóäèî";
      const src = detail.src;
      const playlistId = detail.playlistId as string | undefined;
      const playlistIndex = detail.playlistIndex as number | undefined;

      // Prevent duplicate events for the same instance
      if (lastPlayEventRef.current === id) {
        return;
      }
      lastPlayEventRef.current = id;

      // Don't pause others during background resume
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if ((window as any).isBackgroundResume) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).isBackgroundResume = false;
      } else {
        // Pause other audio instances to avoid overlap
        pauseOthers(id);
      }

      lastTrackRef.current = { id, title, src };

      const targetVolume =
        storedVolumeRef.current !== null
          ? storedVolumeRef.current
          : typeof detail.instance?.volume === "number"
          ? detail.instance.volume
          : 1;

      audioMapRef.current.set(id, { inst: detail.instance, title, playlistId, playlistIndex });
      setQueue((q) => (q.includes(id) ? q : [...q, id]));
      setNowPlaying({ id, title, instance: detail.instance, playlistId, playlistIndex });
      setVolume(targetVolume);
      if (typeof detail.instance?.volume === "function") {
        (detail.instance.volume as (v: number) => void)(targetVolume);
      } else if (detail.instance) {
        detail.instance.volume = targetVolume;
      }

      const inst = detail.instance;
      const attachProgress = () => {
        const update = () => {
          const now = performance.now();
          if (now - lastProgressUpdateRef.current < 500) return;
          lastProgressUpdateRef.current = now;
          const current = inst.currentTime || 0;
          const duration = inst.duration || 0;
          const vol =
            typeof inst.volume === "number"
              ? inst.volume
              : typeof inst.volume === "function"
              ? inst.volume()
              : volume;
          if (storedVolumeRef.current !== null) {
            // honor stored volume; keep instance aligned
            const v = storedVolumeRef.current;
            if (typeof inst.volume === "function") (inst.volume as (v: number) => void)(v);
            else inst.volume = v;
          }

          setProgress((prev) =>
            prev.current !== current || prev.duration !== duration
              ? { current, duration }
              : prev
          );

          if (lastTrackRef.current?.src && !nowPlayingHidden) {
            localStorage.setItem(
              "audio-last",
              JSON.stringify({
                id: lastTrackRef.current.id,
                title: lastTrackRef.current.title,
                src: lastTrackRef.current.src,
                volume: vol,
                position: current,
                playlistId,
                playlistIndex,
              })
            );
          }
        };
        const handleError = (e: unknown) => {
          console.error("Audio playback error:", e);
          audioMapRef.current.delete(id);
          setQueue((q) => q.filter((k) => k !== id));
          controlRef.current?.("next");
        };
        // normalize events for plyr (inst.on) and native audio
        if (typeof inst.on === "function") {
          inst.on("timeupdate", update);
          inst.on("loadedmetadata", update);
          inst.on("ended", () => {
            setProgress({ current: 0, duration: inst.duration || 0 });
            controlRef.current?.("next");
          });
          inst.on("error", handleError);
          inst.on("playing", () => setNowPlaying((cur) => (cur ? { ...cur, instance: inst } : cur)));
          inst.on("pause", () => setNowPlaying((cur) => (cur ? { ...cur, instance: inst } : cur)));
        } else if (inst?.addEventListener) {
          inst.addEventListener("timeupdate", update);
          inst.addEventListener("loadedmetadata", update);
          inst.addEventListener("ended", () => {
            setProgress({ current: 0, duration: inst.duration || 0 });
            controlRef.current?.("next");
          });
          inst.addEventListener("error", handleError);
          inst.addEventListener("playing", () => setNowPlaying((cur) => (cur ? { ...cur, instance: inst } : cur)));
          inst.addEventListener("pause", () => setNowPlaying((cur) => (cur ? { ...cur, instance: inst } : cur)));
        }
        update();
      };
      attachProgress();

      // persist meta
      if (src && !nowPlayingHidden) {
            localStorage.setItem(
              "audio-last",
              JSON.stringify({
                id,
                title,
                src,
                volume: targetVolume,
                position: detail.instance?.currentTime || 0,
                playlistId,
                playlistIndex,
              })
            );
          }
        };

    window.addEventListener("global-audio-play", handleAudioPlay as EventListener);
    return () => window.removeEventListener("global-audio-play", handleAudioPlay as EventListener);
  }, [volume, nowPlayingHidden]);

  useEffect(() => {
    const handleAudioRegister = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail) return;
      const id = detail.playerId;
      if (!id) return;
      const { title, src, playlistId, playlistIndex, instance } = detail;
      audioMapRef.current.set(id, { inst: instance, title: title || "Аудио", playlistId, playlistIndex });
      if (playlistId !== undefined && playlistIndex !== undefined) {
        const list = playlistMapRef.current.get(playlistId) || [];
        const filtered = list.filter((item) => item.id !== id);
        filtered.push({ id, title: title || "Аудио", src, index: playlistIndex });
        filtered.sort((a, b) => a.index - b.index);
        playlistMapRef.current.set(playlistId, filtered);
        localStorage.setItem(
          "playlist-cache",
          JSON.stringify(Object.fromEntries(Array.from(playlistMapRef.current.entries())))
        );
      }
    };

    const handleAudioUnregister = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail?.playerId) return;
      const { playerId, playlistId } = detail;
      if (nowPlaying?.id === playerId) {
        // Ignore unregister for currently active track. It may come from route unmount while
        // the audio instance is preserved in the global pool.
        return;
      }
      audioMapRef.current.delete(playerId);
      if (playlistId !== undefined) {
        const list = playlistMapRef.current.get(playlistId);
        if (list) {
          const updated = list.filter((item) => item.id !== playerId);
          playlistMapRef.current.set(playlistId, updated);
          localStorage.setItem(
            "playlist-cache",
            JSON.stringify(Object.fromEntries(Array.from(playlistMapRef.current.entries())))
          );
        }
      }
    };

    window.addEventListener("global-audio-register", handleAudioRegister as EventListener);
    window.addEventListener("global-audio-unregister", handleAudioUnregister as EventListener);
    return () => {
      window.removeEventListener("global-audio-register", handleAudioRegister as EventListener);
      window.removeEventListener("global-audio-unregister", handleAudioUnregister as EventListener);
    };
  }, [nowPlaying?.id]);

  useEffect(() => {
    const handleAudioDestroy = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const id = detail?.playerId;
      if (!id) return;

      audioMapRef.current.delete(id);
      setQueue((q) => q.filter((k) => k !== id));
      setNowPlaying((cur) => {
        if (cur?.id !== id) return cur;
        const remaining = Array.from(audioMapRef.current.keys());
        if (remaining.length > 0) {
          const nextId = remaining[0];
          const entry = audioMapRef.current.get(nextId);
          return entry ? { id: nextId, title: entry.title, instance: entry.inst } : null;
        }
        setProgress({ current: 0, duration: 0 });
        return null;
      });
    };

    const handleAudioError = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const id = detail?.playerId;
      if (!id) return;

      console.error("Audio error for track:", detail.title, detail.error);
      audioMapRef.current.delete(id);
      setQueue((q) => q.filter((k) => k !== id));

      // Auto-skip to next track on error
      if (nowPlaying?.id === id) {
        controlRef.current?.("next");
      }
    };

    window.addEventListener("global-audio-destroy", handleAudioDestroy as EventListener);
    window.addEventListener("global-audio-error", handleAudioError as EventListener);
    return () => {
      window.removeEventListener("global-audio-destroy", handleAudioDestroy as EventListener);
      window.removeEventListener("global-audio-error", handleAudioError as EventListener);
    };
  }, [nowPlaying?.id]);

  const handleNowPlayingControl = useCallback((action: "prev" | "next" | "toggle" | "mute") => {
    if (!nowPlaying) return;

    const orderedIds = getOrderedIds();
    if (orderedIds.length === 0) return;

    const idx = orderedIds.findIndex((k) => k === nowPlaying.id);
    if (idx === -1) return;

    const currentEntry = audioMapRef.current.get(nowPlaying.id);
    const hasMedia = !!(currentEntry?.inst?.media || currentEntry?.inst instanceof HTMLMediaElement);
    if (!currentEntry?.inst?.play || !hasMedia) {
      audioMapRef.current.delete(nowPlaying.id);
      setQueue((q) => q.filter((k) => k !== nowPlaying.id));
      setNowPlaying(null);
      setProgress({ current: 0, duration: 0 });
      return;
    }

    if (action === "toggle") {
      // For Plyr instances, check the actual media element state
      const media = currentEntry.inst.media || currentEntry.inst;
      const isPlaying = media && !media.paused && !media.ended;

      if (isPlaying) {
        currentEntry.inst.pause();
      } else {
        pauseOthers(nowPlaying.id);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        currentEntry.inst.play().catch((err: any) => {
          console.error("Failed to play:", err);
        });
      }
      return;
    }
    if (action === "mute") {
      const media = currentEntry.inst.media || currentEntry.inst;
      if (media) {
        media.muted = !media.muted;
      }
      return;
    }

    if (orderedIds.length === 1) return;

    const targetIdx =
      action === "next" ? (idx + 1) % orderedIds.length : (idx - 1 + orderedIds.length) % orderedIds.length;

    // Reset duplicate event protection when switching tracks
    lastPlayEventRef.current = null;
    playTrackById(orderedIds[targetIdx]);
  }, [getOrderedIds, nowPlaying, playTrackById]);

  const handleCloseNowPlaying = useCallback(() => {
    if (typeof window !== "undefined") localStorage.setItem("nowPlayingHidden", "true");
    setNowPlayingHidden(true);
    setNowPlaying((cur) => {
      const entry = cur ? audioMapRef.current.get(cur.id) : null;
      if (entry?.inst?.pause) {
        try { entry.inst.pause(); } catch { /* ignore */ }
      }
      audioMapRef.current.clear();
      setQueue([]);
      localStorage.removeItem("audio-last");
      localStorage.removeItem("playlist-cache");
      playlistMapRef.current.forEach((_v, pid) => localStorage.removeItem(`playlist-last-${pid}`));
      return null;
    });
    setProgress({ current: 0, duration: 0 });
  }, []);

  // keep latest handler for event listeners
  useEffect(() => {
    controlRef.current = handleNowPlayingControl;
  }, [handleNowPlayingControl]);

  useEffect(() => {
    if (!user?.id) {
      setIsModerator(false);
      setIsTicketOnlyStaff(false);
      return;
    }
    let alive = true;
    loadProfile(user.id).then(async (data) => {
      if (!alive) return;
      // Moderation entry is for every staff role (helper/moderator/admin),
      // not only admins — matches ModerationNavCard and /moderation gates.
      let roles = data.roles ?? [];
      let isAdmin = data.isAdmin;
      if (!isAdmin && roles.length === 0) {
        // A summary cached as a guest during the access-cookie refresh cycle
        // lacks roles entirely. Re-fetch once through the authenticated client
        // (which refreshes the token) before deciding the hammer is absent.
        const fresh = await refreshProfileSummary(user.id);
        if (!alive) return;
        roles = fresh?.roles ?? [];
        isAdmin = Boolean(fresh?.is_admin);
      }
      setIsModerator(
        isAdmin || roles.some((r) => r === "helper" || r === "moderator" || r === "admin"),
      );
      setIsTicketOnlyStaff(roles.includes("developer") || roles.includes("curator"));
    });
    return () => {
      alive = false;
    };
  }, [user?.id, loadProfile]);

  // Initialize centralized event manager for notifications + messenger
  useEffect(() => {
    if (!user?.id) return;
    eventManager.init(user.id);
    return () => eventManager.cleanup();
  }, [user?.id]);

  // Favorites: load the viewer's bookmarked ids once per session so every card
  // can show its bookmark state without a request of its own.
  useEffect(() => {
    if (user?.id) {
      void useFavoritesStore.getState().load();
    } else {
      useFavoritesStore.getState().reset();
    }
  }, [user?.id]);

  useEffect(() => {
    const term = searchQuery.trim();
    if (term.length < 2) {
      setSearchResults({ users: [], boards: [], threads: [], posts: [], wall_posts: [] });
      setSearchOpen(false);
      setSearchLoading(false);
      return;
    }

    let cancelled = false;
    setSearchLoading(true);
    const timeoutId = window.setTimeout(async () => {
      const result = await searchGlobal(term, {
        users: 12,
        boards: 12,
        threads: 16,
        posts: 12,
        wall_posts: 12,
      });
      if (cancelled) return;
      setSearchResults(result);
      setSearchOpen(true);
      setSearchLoading(false);
    }, 160);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [searchQuery]);

  useEffect(() => {
    const onClickOutside = (event: MouseEvent) => {
      // Covers both widgets (mobile form and desktop pill) whether or not the
      // other one is mounted.
      if (isInsideSearch(event.target as Node | null)) return;
      closeSearch();
    };
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [isInsideSearch, closeSearch]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (typeof window !== "undefined" && window.innerWidth < 1024) {
          setMobileSearchOpen(true);
        } else {
          setDesktopSearchExpanded(true);
        }
        return;
      }
      if (event.key === "Escape" && (mobileSearchOpen || desktopSearchExpanded || searchOpen)) {
        closeSearch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileSearchOpen, desktopSearchExpanded, searchOpen, closeSearch]);

  useEffect(() => {
    closeSearch();
  }, [location.pathname, closeSearch]);

  useEffect(() => {
    if (!desktopSearchExpanded) return;
    const id = window.setTimeout(() => {
      desktopSearchInputRef.current?.focus();
      desktopSearchInputRef.current?.select();
    }, 120);
    return () => window.clearTimeout(id);
  }, [desktopSearchExpanded]);

  useEffect(() => {
    if (!mobileSearchOpen) return;
    const id = window.setTimeout(() => mobileSearchInputRef.current?.focus(), 160);
    return () => window.clearTimeout(id);
  }, [mobileSearchOpen]);

  const navigateToFullSearch = useCallback(
    (categoryOverride?: SearchCategory) => {
      const term = searchQuery.trim();
      if (term.length < 2) return;
      const cat = categoryOverride ?? searchCategory;
      const typeSuffix = cat && cat !== "all" ? `&type=${encodeURIComponent(cat)}` : "";
      navigate(`/search?q=${encodeURIComponent(term)}${typeSuffix}`);
      closeSearch();
    },
    [searchQuery, searchCategory, navigate, closeSearch],
  );

  const submitSearch = (event?: FormEvent) => {
    if (event) event.preventDefault();
    if (isMessengerPage) {
      void submitMessengerSearch();
      return;
    }
    navigateToFullSearch();
  };

  // Global auth:expired handler — redirect to login when refresh token fails
  useEffect(() => {
    const handler = () => {
      // A dead session must leave no previous-account chats, unread badge or
      // profile caches for the login screen / next account to inherit.
      resetMessengerSession();
      useNotificationStore.getState().cleanup();
      queryClient.invalidateQueries({ queryKey: ['auth'] });
      navigate('/auth');
    };
    window.addEventListener('auth:expired', handler);
    return () => window.removeEventListener('auth:expired', handler);
  }, [navigate, queryClient]);

  // When the current user edits their profile (avatar/name/nickname emoji...),
  // the app broadcasts 'profile-cache:invalidate'. Beyond the profile caches
  // (ProfileCacheContext/currentUserMeta/queryCache), the nickname emoji is
  // embedded in thread/post feed payloads — invalidate those react-query keys
  // (debounced via useProfileInvalidation) so feeds (board, thread, profile
  // pages) refetch and show the new emoji instead of stale data.
  useProfileInvalidation(() => {
    queryClient.invalidateQueries({ queryKey: ['threads'] });
    queryClient.invalidateQueries({ queryKey: ['posts'] });
    queryClient.invalidateQueries({ queryKey: ['thread'] });
    queryClient.invalidateQueries({ queryKey: ['profiles'] });
    queryClient.invalidateQueries({ queryKey: ['profile'] });
    queryClient.invalidateQueries({ queryKey: ['user-threads'] });
  });

  // Other people edit their profiles too: turn the server's broadcast into the
  // same local invalidate event, so their new nickname style shows up here
  // without waiting for a cache entry to expire.
  useProfileRealtimeInvalidation();

  useEffect(() => {
    const syncChrome = () => {
      if (typeof document === "undefined") return;
      // Pages can request chrome-less mode via a body class + event: the
      // messenger mobile chat and the full-bleed text-channel chat do.
      setHideMessengerChrome(
        document.body.classList.contains("messenger-mobile-chat-active") ||
        document.body.classList.contains("app-surface-active")
      );
    };

    syncChrome();
    window.addEventListener("gomo6:messenger-mobile-chat", syncChrome as EventListener);
    window.addEventListener("gomo6:app-surface", syncChrome as EventListener);

    // A profile tab/album switch swaps the whole tab body, changing the page
    // height; the browser clamps the scroll position and the synthetic upward
    // scroll would re-show the header mid-switch (the same flicker the
    // nearBottom guard avoids at the bottom of the page). Pause the header
    // hide/show logic briefly while the new content settles.
    const onProfileContentSwitch = () => {
      suspendHeaderToggleUntilRef.current = performance.now() + 350;
    };
    window.addEventListener("gomo6:profile-content-switch", onProfileContentSwitch);

    return () => {
      window.removeEventListener("gomo6:messenger-mobile-chat", syncChrome as EventListener);
      window.removeEventListener("gomo6:app-surface", syncChrome as EventListener);
      window.removeEventListener("gomo6:profile-content-switch", onProfileContentSwitch);
    };
  }, []);

  // Check if current page is special (no header/footer)
  const isSpecialPage = location.pathname.startsWith('/auth');

  // Slide the chrome with one spring whenever a chrome-less surface opens or
  // closes (header → headerHeight up, bottom nav → off below, padding follows).
  // `animate()` keeps the interrupted direction change reversible mid-flight.
  //
  // The messenger mobile chat is the exception: its header never animates.
  // On phones the chat panel is a full-screen layer ABOVE the header (see
  // `.is-messenger-header` / `.chat-panel` in index.css and the mobile block
  // in 04-media-panels.css): it slides over the header/list and reveals them
  // on close, so there is no separate header motion or padding reflow.
  useEffect(() => {
    if (isMessengerPage) {
      chromePresence.set(1);
      return;
    }
    const reduce = typeof window !== "undefined"
      && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const controls = animate(
      chromePresence,
      hideMessengerChrome ? 0 : 1,
      reduce ? { duration: 0 } : SPRING.standard,
    );
    return () => controls.stop();
  }, [hideMessengerChrome, isMessengerPage]);

  // Focus main content on route change for keyboard users
  useEffect(() => {
    const main = document.getElementById('main-content');
    if (main && document.activeElement === document.body) {
      main.focus({ preventScroll: true });
    }
  }, [location.pathname]);

  const isModernNavigation = navigationStyle === "modern";
  const hideChrome = isSpecialPage || hideMessengerChrome;
  const showBottomNavigation = !isSpecialPage && !hideMessengerChrome && !isModernNavigation;

  // Measure the real header height (it grows with the mobile search row, wraps
  // on narrow screens, changes when fonts load...) so the content padding always
  // matches it exactly instead of a hardcoded guess. Re-measures when the
  // header mounts/unmounts on the special (auth) routes — the messenger chat
  // keeps it mounted, so toggling that chrome must not force a layout read.
  useLayoutEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const measure = () => {
      const h = el.offsetHeight;
      if (h > 0) setHeaderHeight(h);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isSpecialPage]);

  // Expose the header height as a CSS custom property so overlays
  // (e.g. wall-post page) can offset their content below the header.
  useEffect(() => {
    document.documentElement.style.setProperty('--app-header-height', `${headerHeight}px`);
  }, [headerHeight]);

  // Keep the animated sticky pad in sync for sticky elements (profile tab
  // bar): stickyPad follows the header hide/show slide per frame, and a CSS
  // custom property updates without re-rendering React on every frame.
  useMotionValueEvent(stickyPad, "change", (v) => {
    document.documentElement.style.setProperty('--app-header-pad', `${v}px`);
  });

  if (isSpecialPage) {
    return <>{children}</>;
  }

  return (
    <div className="bg-background min-h-screen flex flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:z-[100] focus:top-2 focus:left-2 focus:bg-primary focus:text-primary-foreground focus:px-4 focus:py-2 focus:rounded-md focus:outline-none"
      >
        {t('nav.skipToContent')}
      </a>
      {/* The header stays mounted for chrome-less surfaces (messenger mobile
          chat, full-bleed channel chat) and slides up with the shared
          chromePresence spring — an unmount here was an instant pop in the
          middle of the chat's push animation. */}
      <motion.header
        ref={headerRef}
        data-app-layout-header="true"
        className={`app-header-glass fixed top-0 left-0 right-0 z-50${isMessengerPage ? " is-messenger-header" : ""}`}
        style={{ y: headerY, willChange: "transform" }}
      >
        <div className="max-w-6xl mx-auto px-4">
          {/* Mobile search: Telegram-style capsule in the header + full-bleed
              panel underneath with category pills, quick peers and recents. */}
          <AnimatePresence initial={false} mode="popLayout">
            {mobileSearchOpen ? (
              <motion.form
                key="mobile-search"
                ref={(el: HTMLFormElement | null) => { mobileSearchRef.current = el; }}
                onSubmit={submitSearch}
                onPointerDownCapture={() => { searchPointerInsideRef.current = Date.now(); }}
                onTouchMoveCapture={() => { searchPointerInsideRef.current = Date.now(); }}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 8 }}
                transition={SPRING.soft}
                className="lg:hidden relative flex items-center min-h-[49px] py-1.5"
              >
                <div className="flex flex-1 items-center gap-2.5 h-10 rounded-full bg-muted border border-border px-3.5">
                  <Search className="w-4 h-4 text-muted-foreground shrink-0" />
                  <Input
                    ref={mobileSearchInputRef}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onBlur={(e) => handleSearchBlur(e.relatedTarget)}
                    placeholder={isMessengerPage ? 'Поиск: чат, @юзер, заметки...' : t('nav.searchPlaceholder')}
                    className="h-9 flex-1 pl-0 pr-1 border-0 bg-transparent shadow-none rounded-none focus-visible:ring-0 focus-visible:ring-offset-0 text-[15px]"
                    onFocus={() => {
                      if (searchQuery.trim().length >= 2) setSearchOpen(true);
                    }}
                  />
                  <button
                    type="button"
                    data-testid="mobile-search-clear"
                    aria-label={searchQuery ? t("nav.clearQuery", "Очистить запрос") : t("nav.closeSearch")}
                    onClick={() => {
                      if (searchQuery) {
                        setSearchQuery("");
                        mobileSearchInputRef.current?.focus();
                      } else {
                        closeSearch();
                      }
                    }}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="absolute top-full -left-4 -right-4 sm:left-0 sm:right-0 h-[calc(100dvh-52px)] sm:h-auto sm:max-h-[76vh] sm:mt-1.5 sm:rounded-2xl border-t sm:border border-border bg-background sm:bg-card text-foreground shadow-2xl z-50 overflow-hidden">
                  {isMessengerPage ? (
                    <MessengerSearchPanel
                      query={searchQuery}
                      users={searchResults.users}
                      loading={searchLoading}
                      onOpenConversation={openMessengerConversation}
                      onOpenUser={(user) => void openUserChatFromSearch(user)}
                      onOpenNotes={() => void openNotesFromSearch()}
                      onShowGlobalSearch={() => navigateToFullSearch()}
                      className="h-full max-h-[calc(100dvh-52px)] sm:max-h-[76vh]"
                    />
                  ) : (
                    <TelegramSearchPanel
                      instanceId="mobile"
                      query={searchQuery}
                      loading={searchLoading}
                      results={searchResults}
                      category={searchCategory}
                      onCategoryChange={setSearchCategory}
                      onNavigateHref={handleSearchNavigateHref}
                      onShowAllResults={navigateToFullSearch}
                      inputRef={mobileSearchInputRef}
                      className="h-full max-h-[calc(100dvh-52px)] sm:max-h-[76vh]"
                    />
                  )}
                </div>
              </motion.form>
            ) : null}
          </AnimatePresence>
          <motion.div
            className={`flex items-center justify-between gap-2 sm:gap-3 min-h-[49px]${mobileSearchOpen ? " hidden lg:flex" : ""}`}
          >
          {/* Brand + the collapsed stories stack. Both live in one flex row so
              the header's justify-between still has exactly two children and the
              action cluster on the right never shifts when the stack appears. */}
          <div className="flex shrink-0 items-center gap-2.5">
            <NavigationLink to="/" aria-label="gomo6" className="inline-flex shrink-0 items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <motion.span
                className="inline-flex"
                whileHover={reduceMotion ? undefined : { scale: 1.06, rotate: -2 }}
                whileTap={reduceMotion ? undefined : { scale: 0.94 }}
                transition={springFor("snappy", reduceMotion)}
              >
                <Gomo6Mark className="app-header-logo h-11 w-11 text-primary" />
              </motion.span>
            </NavigationLink>
            {/* Stories that the feed scrolled away come to rest here; while the
                mobile search row owns the header there is no room for them. */}
            {!mobileSearchOpen && <HeaderStoriesCompact />}
          </div>
          <InkBar className="flex gap-1 sm:gap-2 items-center shrink-0">
            {/* Desktop search: one element that morphs — the lens button IS
                the pill's right end, and the field unrolls leftward out of it
                with a spring (width via framer, colors via CSS transition).
                Enter submits; Esc / outside click / navigation collapses it
                back into the lens. */}
            <div
              ref={(el: HTMLDivElement | null) => { desktopSearchRef.current = el; }}
              onPointerDownCapture={() => { searchPointerInsideRef.current = Date.now(); }}
              onWheelCapture={() => { searchPointerInsideRef.current = Date.now(); }}
              className="hidden lg:block relative"
            >
              <motion.form
                onSubmit={submitSearch}
                initial={false}
                animate={{ width: desktopSearchExpanded ? 520 : 36 }}
                transition={SPRING.standard}
                className={`relative flex items-center justify-end h-9 rounded-full transition-[border-color,background-color,box-shadow,backdrop-filter] duration-200 ease-out ${
                  desktopSearchExpanded
                    ? "border border-border/70 bg-background/90 backdrop-blur shadow-lg"
                    : "border border-transparent bg-transparent"
                }`}
              >
                <motion.div
                  className="flex-1 min-w-0 pl-3.5 pr-9 z-[1] flex items-center gap-1"
                  initial={false}
                  animate={{ opacity: desktopSearchExpanded ? 1 : 0 }}
                  transition={{ duration: 0.18, ease: "easeOut" }}
                  style={{ pointerEvents: desktopSearchExpanded ? undefined : "none" }}
                >
                  <Input
                    ref={desktopSearchInputRef}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onBlur={(e) => handleSearchBlur(e.relatedTarget)}
                    placeholder={isMessengerPage ? 'Поиск: чат, @юзер, заметки...' : t('nav.searchPlaceholder')}
                    className="h-9 w-full pl-0 pr-1 py-0 border-0 bg-transparent shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
                    onFocus={() => {
                      if (searchQuery.trim().length >= 2) setSearchOpen(true);
                    }}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      data-testid="desktop-search-clear"
                      aria-label={t("nav.clearQuery", "Очистить запрос")}
                      onClick={() => {
                        setSearchQuery("");
                        desktopSearchInputRef.current?.focus();
                      }}
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </motion.div>
                <HeaderIconButton
                  label={desktopSearchExpanded ? t('nav.closeSearch') : t('nav.openSearch')}
                  // Collapsing goes through closeSearch so the pill never reopens
                  // with the previous term still in it.
                  onClick={() => {
                    if (desktopSearchExpanded) closeSearch();
                    else setDesktopSearchExpanded(true);
                  }}
                  ink={false}
                  testId="desktop-search-toggle"
                  className="absolute right-0 top-0 h-9 w-9"
                >
                  <Search className="h-4 w-4" />
                </HeaderIconButton>
              </motion.form>

              {desktopSearchExpanded && (
                <div className="absolute top-12 right-0 w-[520px] rounded-2xl border border-border bg-card text-card-foreground shadow-2xl z-50 overflow-hidden">
                  {isMessengerPage ? (
                    <MessengerSearchPanel
                      query={searchQuery}
                      users={searchResults.users}
                      loading={searchLoading}
                      onOpenConversation={openMessengerConversation}
                      onOpenUser={(user) => void openUserChatFromSearch(user)}
                      onOpenNotes={() => void openNotesFromSearch()}
                      onShowGlobalSearch={() => navigateToFullSearch()}
                      className="max-h-[min(74vh,600px)]"
                    />
                  ) : (
                    <TelegramSearchPanel
                      instanceId="desktop"
                      query={searchQuery}
                      loading={searchLoading}
                      results={searchResults}
                      category={searchCategory}
                      onCategoryChange={setSearchCategory}
                      onNavigateHref={handleSearchNavigateHref}
                      onShowAllResults={navigateToFullSearch}
                      inputRef={desktopSearchInputRef}
                      className="max-h-[min(74vh,600px)]"
                    />
                  )}
                </div>
              )}
            </div>
            <HeaderIconButton
              label={mobileSearchOpen ? t('nav.closeSearch') : t('nav.openSearch')}
              onClick={() => {
                if (mobileSearchOpen) closeSearch();
                else setMobileSearchOpen(true);
              }}
              testId="mobile-search-toggle"
              className="lg:hidden"
            >
              <Search className="h-4 w-4" />
            </HeaderIconButton>
            {/* Настройки в хедере — только на десктопе; на мобилке пункт
                переехал в бургер-панель (над гемами). */}
            <div className="hidden lg:block">
              <HeaderIconLink
                to="/settings"
                label={t('nav.settings')}
                active={location.pathname === "/settings" || location.pathname.startsWith("/settings/")}
              >
                <Settings className="h-4 w-4" />
              </HeaderIconLink>
            </div>
            {user && (isModerator || isTicketOnlyStaff) && (
              <div className="hidden lg:block">
                <HeaderIconLink
                  to={moderationTo}
                  label={t('nav.moderation')}
                  title={t('nav.moderation')}
                  active={location.pathname.startsWith("/moderation")}
                  badge={
                    (moderationCounters?.total ?? 0) > 0 ? (
                      <UnreadBadge count={moderationCounters?.total ?? 0} />
                    ) : undefined
                  }
                >
                  <Gavel className="h-4 w-4" />
                </HeaderIconLink>
              </div>
            )}
            {user && <NotificationBell userId={user.id} />}
            {user && (
              <div className="hidden lg:block">
                <HeaderIconLink
                  to="/wrapped"
                  label={t('wrapped.title')}
                  title={t('wrapped.title')}
                  active={location.pathname.startsWith("/wrapped")}
                >
                  <Newspaper className="h-4 w-4" />
                </HeaderIconLink>
              </div>
            )}
            {user && (
              <div className="hidden lg:block">
                <HeaderIconLink
                  to="/pass"
                  label={t('nav.pass')}
                  title={t('nav.pass')}
                  active={location.pathname.startsWith("/pass")}
                  badge={
                    passAttention.daily_ready > 0 ? (
                      <span
                        aria-hidden="true"
                        data-testid="pass-attention-dot"
                        className="absolute right-0.5 top-0.5 z-20 h-2 w-2 rounded-full bg-primary ring-2 ring-background"
                      />
                    ) : undefined
                  }
                >
                  <Ticket className="h-4 w-4" />
                </HeaderIconLink>
              </div>
            )}
            {/* Messenger chat button lives in the header on every form factor
                (classic mobile bottom nav still mirrors it as a tab). */}
            {user && <ChatIcon userId={user.id} />}
            {user && (
              <div className="hidden lg:flex gap-1 sm:gap-2 items-center ml-2">
                <HeaderUsername userId={user.id} />
              </div>
            )}
            {/* The login CTA lives inside the menu's profile block, so guests
                get the hamburger instead of a separate header button. */}
            <MobileMenu user={user} isModerator={isModerator} isTicketOnlyStaff={isTicketOnlyStaff} navigationStyle={navigationStyle} />
          </InkBar>
          </motion.div>
        </div>
        <TopLoadingBar />
      </motion.header>

      {!hideChrome && nowPlaying && !nowPlayingHidden && (
        <motion.div
          className="fixed left-0 right-0 z-40 max-w-6xl mx-auto px-4"
          style={{ top: nowPlayingTop }}
        >
          <div className="bg-card/95 backdrop-blur border border-border shadow-md rounded-md px-3 py-1 flex flex-col gap-1">
            <div className="flex items-center gap-2 text-sm">
              <div className="flex gap-1">
                <button
                  className="h-6 w-6 flex items-center justify-center rounded-md hover:bg-muted/40 transition"
                  onClick={() => handleNowPlayingControl("prev")}
                  aria-label="Предыдущий"
                >
                  <SkipBack className="w-3 h-3" />
                </button>
              <button
                className="h-6 w-6 flex items-center justify-center rounded-md hover:bg-muted/40 transition"
                onClick={() => handleNowPlayingControl("toggle")}
                aria-label="Пауза/Воспроизведение"
              >
                {(() => {
                  const inst = nowPlaying.instance;
                  const media = inst?.media || inst;
                  const playing = media && !media.paused && !media.ended;
                  return playing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />;
                })()}
              </button>
                <button
                  className="h-6 w-6 flex items-center justify-center rounded-md hover:bg-muted/40 transition"
                  onClick={() => handleNowPlayingControl("next")}
                  aria-label="Следующий"
                >
                  <SkipForward className="w-3 h-3" />
                </button>
              </div>
              <div className="flex-1 min-w-0 font-medium truncate">
                <Tooltip delayDuration={0}>
                  <TooltipTrigger asChild>
                    <span className="truncate cursor-pointer">{nowPlaying.title}</span>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" align="start" className="bg-card/95 border border-border shadow-md p-2 rounded-md max-w-xs">
                  <div className="flex flex-col gap-1 text-sm">
                    {(() => {
                      const list = nowPlaying.playlistId
                        ? playlistMapRef.current.get(nowPlaying.playlistId) || []
                        : queue.map((id, idx) => ({
                            id,
                            title: audioMapRef.current.get(id)?.title || `Трек ${idx + 1}`,
                            index: idx,
                          }));
                      return list.slice(0, 12).map((item, idx) => (
                        <button
                          key={item.id}
                          className={`flex items-center justify-between gap-2 rounded px-2 py-1 transition text-left ${
                            item.id === nowPlaying.id
                              ? "bg-primary/15 text-foreground border border-primary/40 shadow-sm"
                              : "hover:bg-muted/60 text-foreground"
                          }`}
                          onClick={() => {
                            const targetId = item.id;
                            setQueue((q) => (q.includes(targetId) ? q : [...q, targetId]));
                            const entry = audioMapRef.current.get(targetId);
                            if (entry?.inst?.play) {
                              pauseOthers(targetId);
                              entry.inst.play();
                              setNowPlaying({
                                id: targetId,
                                title: entry.title,
                                instance: entry.inst,
                                playlistId: nowPlaying.playlistId,
                                playlistIndex: item.index,
                              });
                              setProgress({
                                current: entry.inst.currentTime || 0,
                                duration: entry.inst.duration || 0,
                              });
                              return;
                            }
                            // if no instance available, delegate to next control (will reconstruct)
                            setTimeout(() => {
                              controlRef.current?.("next");
                            }, 0);
                          }}
                        >
                          <span className="truncate">{item.title}</span>
                          <Play className={`w-4 h-4 ${item.id === nowPlaying.id ? "text-primary" : ""}`} />
                        </button>
                      ));
                    })()}
                  </div>
                </TooltipContent>
              </Tooltip>
              </div>
              <div className="flex items-center gap-2">
                <div className="hidden sm:flex items-center gap-2 text-xs text-muted-foreground font-medium">
                  <span>{formatTime(progress.current)}</span>
                  <span className="text-border">/</span>
                  <span>{formatTime(progress.duration || 0)}</span>
                </div>
                <div className="hidden sm:flex">
                  <Tooltip delayDuration={0}>
                    <TooltipTrigger asChild>
                      <button
                        className="h-6 w-6 flex items-center justify-center rounded-md hover:bg-muted/40 transition"
                        aria-label="Громкость"
                      >
                        <Volume2 className="w-3 h-3" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent
                      side="bottom"
                      align="center"
                      className="bg-card/95 border border-border px-3 py-2 rounded-lg shadow-lg"
                    >
                      <div className="flex items-center gap-3 w-36">
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={volume}
                        onChange={(e) => {
                            const val = Number(e.target.value);
                            const clamped = Math.max(0, Math.min(1, val));
                            setVolume(clamped);
                            storedVolumeRef.current = clamped;
                            localStorage.setItem("audio-volume", String(clamped));
                            const inst = nowPlaying?.instance;
                            if (!inst) return;
                            if (typeof inst.volume === "function") {
                              (inst.volume as (v: number) => void)(clamped);
                            } else {
                              inst.volume = clamped;
                            }
                            if ("muted" in inst && inst.muted && clamped > 0) {
                              inst.muted = false;
                            }
                        }}
                        className="flex-1 accent-primary h-[4px] rounded-full bg-muted/70 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary"
                      />
                      </div>
                    </TooltipContent>
                  </Tooltip>
                </div>
                <button
                  className="h-6 w-6 flex items-center justify-center rounded-md hover:bg-muted/40 transition"
                  onClick={handleCloseNowPlaying}
                  aria-label="Закрыть плеер"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            </div>
            <div
              className="w-full h-[4px] bg-muted/50 rounded-full overflow-hidden cursor-pointer transition-all duration-150 hover:h-[6px]"
              onClick={(e) => {
                if (!nowPlaying?.instance) return;
                const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
                const ratio = (e.clientX - rect.left) / rect.width;
                const dur = nowPlaying.instance.duration || 0;
                if (dur > 0) {
                  nowPlaying.instance.currentTime = dur * ratio;
                  setProgress({ current: dur * ratio, duration: dur });
                }
              }}
            >
              <div
                className="h-full bg-primary transition-all duration-100"
                style={{
                  width: progress.duration ? `${(progress.current / progress.duration) * 100}%` : "0%",
                }}
              />
            </div>
          </div>
        </motion.div>
      )}

      <motion.main
        id="main-content"
        tabIndex={-1}
        className={`flex-1 min-h-0 outline-none${isMessengerPage ? " is-messenger-page" : ""}${showBottomNavigation ? " has-mobile-bottom-nav" : ""}${hideMessengerChrome && !isMessengerPage ? " is-app-surface" : ""}`}
        style={{ paddingTop: contentPad }}
        initial={false}
        animate={enterControls}
      >
        {children}
      </motion.main>

      {/* Bottom nav: only in the classic navigation style (the new navigation
          moves its destinations into the side menu). Mounted across mobile
          route changes so a chrome-less chat still exits with its own slide. */}
      {!isSpecialPage && !isModernNavigation && (
        <MobileBottomNav user={user} chromeHidden={hideMessengerChrome || mobileSearchOpen} />
      )}

      {!hideChrome && !isMessengerPage ? (
      <div className="mt-auto" data-app-layout-footer="true">
        <Footer />
        <CookieBanner />
      </div>
      ) : null}

      {/* Registration CTA for anonymous visitors (small, collapsible) */}
      {!user && <GuestSignupBanner mobileNavVisible={showBottomNavigation} />}
    </div>
  );
};
