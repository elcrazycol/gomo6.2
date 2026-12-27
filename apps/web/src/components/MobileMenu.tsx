import { useState, useEffect, useRef, useCallback, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useNavigate, useLocation } from "react-router-dom";
import { NavigationLink } from "@/components/NavigationLink";
import { warmRouteIntent } from "@/lib/routeChunks";
import { api } from "@/integrations/api/compat";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { UserAvatar } from "@/components/UserAvatar";
import {
  Menu,
  Hammer,
  LogOut,
  Users,
  Plus,
  Bookmark,
  FileText,
  History,
  Home,
  Settings,
  MessageCircle,
  UsersRound,
  Hash,
  Ticket,
  Newspaper,
} from "lucide-react";
import { toast } from "sonner";
import { HeaderUsername } from "@/components/HeaderUsername";
import { HeaderIconButton } from "@/components/HeaderIconButton";
import { storageUrl } from "@/utils/storage";
import { CurrencyIcon } from "@/components/CurrencyIcon";
import { useProfileCache } from "@/contexts/ProfileCacheContext";
import { PROFILE_CACHE_INVALIDATE_EVENT, profileCacheInvalidateUserId } from "@/utils/profileCacheEvents";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import { useMessengerStore } from "@/stores/messengerStore";
import { usePassAttention } from "@/hooks/usePassAttention";
import { useModerationCounters } from "@/hooks/useModerationCounters";
import { SupportLinks } from "@/components/SupportLinks";
import { cn } from "@/lib/utils";
import type { NavigationStyle } from "@/lib/navigationStyle";

import type { User as UserFromClient } from "@/integrations/api/client";
import { profileUrl } from "@/utils/entityUrl";

interface MobileMenuProps {
  user: UserFromClient | null;
  isModerator: boolean;
  /** Ticket-only staff (developer/curator): moderation entry opens the ticket queue. */
  isTicketOnlyStaff?: boolean;
  /** New side-menu navigation (default) or the classic bottom-bar layout. */
  navigationStyle?: NavigationStyle;
}

interface GomoSubItem {
  id: string;
  slug: string;
  name: string;
}

const ROW_ACTIVE = "bg-primary/10 font-semibold text-primary";
const ROW_IDLE = "text-foreground/80 hover:bg-muted/60 hover:text-foreground";

const unreadCountSelector = (state: ReturnType<typeof useMessengerStore.getState>) =>
  state.conversations.reduce((total, conversation) => total + conversation.unread_count, 0);

export const MobileMenu = ({ user, isModerator, isTicketOnlyStaff = false, navigationStyle = "modern" }: MobileMenuProps) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { getProfile, loadProfile } = useProfileCache();
  const getProfileRef = useRef(getProfile);
  getProfileRef.current = getProfile;
  const loadProfileRef = useRef(loadProfile);
  loadProfileRef.current = loadProfile;
  const [open, setOpen] = useState(false);
  // Modern side drawer: live drag state + the short settle animation after a
  // swipe is released. `open` remains the committed/open state used by menu
  // rows and data loading.
  const [dragging, setDragging] = useState(false);
  const [settling, setSettling] = useState(false);
  const active = open || dragging || settling;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const openRef = useRef(false);
  const draggingRef = useRef(false);
  const [profileUi, setProfileUi] = useState<{ userId: string | null; username: string; avatarUrl: string | null }>(() => {
    const cached = user ? getProfile(user.id) : null;
    return {
      userId: user?.id ?? null,
      username: cached?.username ?? "",
      avatarUrl: cached?.avatarUrl ? storageUrl("post-images", cached.avatarUrl) : null,
    };
  });
  let activeProfileUi = profileUi;
  if (profileUi.userId !== (user?.id ?? null)) {
    const cached = user ? getProfile(user.id) : null;
    activeProfileUi = {
      userId: user?.id ?? null,
      username: cached?.username ?? "",
      avatarUrl: cached?.avatarUrl ? storageUrl("post-images", cached.avatarUrl) : null,
    };
    setProfileUi(activeProfileUi);
  }
  const username = activeProfileUi.username;
  const avatarUrl = activeProfileUi.avatarUrl;
  const [joinedSubs, setJoinedSubs] = useState<GomoSubItem[]>([]);
  const navigate = useNavigate();
  const location = useLocation();
  const pathnameRef = useRef(location.pathname);
  pathnameRef.current = location.pathname;
  const isModern = navigationStyle === "modern";

  const unreadCount = useMessengerStore(unreadCountSelector);
  const passAttention = usePassAttention(user?.id);
  const canAccessModeration = Boolean(user) && (isModerator || isTicketOnlyStaff);
  const counters = useModerationCounters(canAccessModeration);
  const moderationTo = isTicketOnlyStaff && !isModerator ? "/moderation/tickets" : "/moderation";
  const scrollIdleTimerRef = useRef<number | null>(null);

  // Compare against the same URL the link below builds, so a numeric profile
  // link and the active-tab check can never disagree.
  const isOwnProfile = !!user && location.pathname === profileUrl(user);

  // Everything is path-driven now:
  //   /feed /mine /history /favorites   app views
  const onHome = location.pathname === "/";
  const pathParts = location.pathname.split("/").filter(Boolean);

  const explicitView =
    pathParts[0] === "feed" || pathParts[0] === "mine" || pathParts[0] === "history" || pathParts[0] === "favorites"
      ? pathParts[0]
      : null;

  const createTopicHref = "/create";
  const feedActive = explicitView === "feed" || onHome;
  const gomosubActive =
    location.pathname === "/g" ||
    location.pathname === "/gomosubs" ||
    location.pathname.startsWith("/g/");
  const chatsActive = location.pathname.startsWith("/messages");

  // ── Modern drawer animation / gesture helpers ──────────────────────────
  const DRAWER_MS = 260;
  const DRAWER_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
  const OVERLAY_OPACITY = 0.8;
  // Start the edge pull a bit further into the viewport than the old 44px
  // strip — 44px was hard to hit on phones with a case/curved edge.
  const EDGE_PX = 72;
  const SWIPE_START_PX = 8;

  const drawerWidth = useCallback(() => {
    const rect = panelRef.current?.getBoundingClientRect();
    if (rect && rect.width > 0) return rect.width;
    const viewport = typeof window !== "undefined" ? window.innerWidth : 390;
    return Math.min(viewport * 0.78, 320);
  }, []);

  const writeDrawer = useCallback((offset: number, progress: number, animate: boolean) => {
    const clamped = Math.max(0, Math.min(1, progress));
    const panel = panelRef.current;
    const overlay = overlayRef.current;
    if (panel) {
      panel.style.transition = animate ? `transform ${DRAWER_MS}ms ${DRAWER_EASE}` : "none";
      panel.style.transform = `translate3d(${offset}px, 0, 0)`;
      panel.style.visibility = "visible";
      panel.style.pointerEvents = "auto";
    }
    if (overlay) {
      overlay.style.transition = animate ? `opacity ${DRAWER_MS}ms ${DRAWER_EASE}` : "none";
      overlay.style.opacity = String(clamped * OVERLAY_OPACITY);
      overlay.style.visibility = "visible";
      overlay.style.pointerEvents = clamped > 0.001 ? "auto" : "none";
    }
  }, []);

  const resetDrawer = useCallback(() => {
    const panel = panelRef.current;
    const overlay = overlayRef.current;
    for (const el of [panel, overlay]) {
      if (!el) continue;
      for (const prop of ["transition", "transform", "opacity", "visibility", "pointerEvents"]) {
        el.style.removeProperty(prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));
      }
    }
  }, []);

  const clearSettleTimer = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  const setDraggingState = useCallback((value: boolean) => {
    draggingRef.current = value;
    setDragging(value);
  }, []);

  const scheduleDrawerReset = useCallback(() => {
    clearSettleTimer();
    settleTimerRef.current = window.setTimeout(() => {
      setSettling(false);
      resetDrawer();
      settleTimerRef.current = null;
    }, DRAWER_MS);
  }, [clearSettleTimer, resetDrawer]);

  const openMenu = useCallback(() => {
    if (!isModern) {
      setOpen(true);
      return;
    }
    clearSettleTimer();
    setSettling(false);
    setDraggingState(false);
    const width = drawerWidth();
    writeDrawer(width, 0, false);
    // Commit the hidden starting transform before enabling the transition so
    // the panel slides in from the edge even on the very first open.
    const panel = panelRef.current;
    if (panel) void panel.offsetWidth;
    writeDrawer(0, 1, true);
    openRef.current = true;
    setOpen(true);
  }, [clearSettleTimer, drawerWidth, isModern, setDraggingState, writeDrawer]);

  const closeMenu = useCallback(() => {
    if (!isModern) {
      openRef.current = false;
      setOpen(false);
      return;
    }
    if (!openRef.current && !draggingRef.current) return;
    clearSettleTimer();
    openRef.current = false;
    setOpen(false);
    setDraggingState(false);
    setSettling(true);
    writeDrawer(drawerWidth(), 0, true);
    scheduleDrawerReset();
  }, [clearSettleTimer, drawerWidth, isModern, scheduleDrawerReset, setDraggingState, writeDrawer]);

  const commitOpenFromDrag = useCallback(() => {
    clearSettleTimer();
    setDraggingState(false);
    setSettling(false);
    openRef.current = true;
    setOpen(true);
    writeDrawer(0, 1, true);
  }, [clearSettleTimer, setDraggingState, writeDrawer]);

  const cancelOpenDrag = useCallback(() => {
    setDraggingState(false);
    setSettling(true);
    writeDrawer(drawerWidth(), 0, true);
    scheduleDrawerReset();
  }, [drawerWidth, scheduleDrawerReset, setDraggingState, writeDrawer]);

  const cancelCloseDrag = useCallback(() => {
    setDraggingState(false);
    writeDrawer(0, 1, true);
  }, [setDraggingState, writeDrawer]);

  const go = (to: string, state?: Record<string, unknown>) => {
    // Menu rows navigate programmatically (no link intent): warm first so
    // the instant swap lands on cache instead of a cold fetch.
    warmRouteIntent(to);
    navigate(to, state ? { state } : undefined);
    closeMenu();
  };

  const { data: dropsData } = useQuery({
    queryKey: ['user-drops-mobile', user?.id],
    queryFn: async () => {
      const session = await api.auth.getSession();
      const token = session.data.session?.access_token;
      if (!token) return null;
      const res = await fetch(`/api/v1/user/drops?user_id=${user!.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (json.success) return json.data as { drops: number };
      return null;
    },
    enabled: open && !!user?.id,
    staleTime: 30 * 1000,
  });

  // Self username/avatar ride the batched profile loader (one shared
  // /profiles/summary call with every mounted badge) instead of a dedicated
  // per-mount /profiles request. Re-read on scoped profile invalidation and
  // keep the painted name/avatar on a transient empty response.
  useEffect(() => {
    const userId = user?.id;
    if (!userId) return;
    let alive = true;
    const apply = (data: { username?: string; avatarUrl?: string; id?: string } | null | undefined) => {
      if (!alive || !data) return;
      if (!data.username && !data.id) return;
      setProfileUi((prev) =>
        prev.userId === userId
          ? {
              userId,
              username: data.username || prev.username,
              avatarUrl: data.avatarUrl ? storageUrl("post-images", data.avatarUrl) : null,
            }
          : prev,
      );
    };
    const load = () => {
      const cached = getProfileRef.current(userId);
      if (cached) {
        apply(cached);
        return;
      }
      void loadProfileRef.current(userId).then(apply).catch(() => {});
    };
    load();
    const onInvalidate = (event: Event) => {
      const changed = profileCacheInvalidateUserId(event);
      if (changed && changed !== userId) return;
      load();
      void queryClient.invalidateQueries({ queryKey: ["user-drops-mobile", userId] });
    };
    window.addEventListener(PROFILE_CACHE_INVALIDATE_EVENT, onInvalidate);
    return () => {
      alive = false;
      window.removeEventListener(PROFILE_CACHE_INVALIDATE_EVENT, onInvalidate);
    };
  }, [user?.id, queryClient]);

  useEffect(() => {
    if (!user?.id) return;

    const loadSubSections = async () => {
      const { data: memberships } = await api
        .from("gomosub_memberships")
        .select("board_id")
        .eq("user_id", user.id);
      const joinedBoardIds = (memberships ?? []).map((m) => m.board_id);

      if (joinedBoardIds.length > 0) {
        const { data } = await api
          .from("boards")
          .select("id, slug, name")
          .in("id", joinedBoardIds)
          .order("created_at", { ascending: false })
          .limit(6);
        setJoinedSubs((data as unknown as GomoSubItem[]) ?? []);
      } else {
        setJoinedSubs([]);
      }
    };

    loadSubSections();
  }, [user?.id, open]);

  // Side drawer gesture: pull from the right edge and the panel tracks the
  // finger 1:1 (offset updates directly on the DOM, no React render per move).
  // Releasing past ~25% of the panel width or with a leftward flick commits
  // it open; releasing short snaps it back. Swiping the open drawer right
  // follows the finger back out. Vertical moves cancel so page scrolling is
  // untouched.
  useEffect(() => {
    if (!isModern || typeof window === "undefined") return;

    type Gesture = {
      mode: "edge" | "open" | "close-pending" | "close";
      width: number;
      startX: number;
      startY: number;
      offset: number;
      lastX: number;
      lastT: number;
      velocity: number;
    };
    let gesture: Gesture | null = null;
    const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        gesture = null;
        return;
      }
      const touch = event.touches[0];
      if (openRef.current) {
        const width = drawerWidth();
        const left = window.innerWidth - width;
        if (touch.clientX >= left && touch.clientX <= window.innerWidth) {
          gesture = {
            mode: "close-pending",
            width,
            startX: touch.clientX,
            startY: touch.clientY,
            offset: 0,
            lastX: touch.clientX,
            lastT: now(),
            velocity: 0,
          };
        } else {
          gesture = null;
        }
        return;
      }
      // Never steal the edge gesture while a conversation is open (messenger
      // chat on phones, or a full-bleed channel chat): swipes there belong to
      // the chat itself (back-swipe / text selection / media).
      const inChat =
        document.body.classList.contains("messenger-mobile-chat-active") ||
        document.body.classList.contains("app-surface-active") ||
        (pathnameRef.current.startsWith("/messages") &&
          Boolean(useMessengerStore.getState().selectedConversationId));
      if (inChat) {
        gesture = null;
        return;
      }
      if (touch.clientX >= window.innerWidth - EDGE_PX) {
        gesture = {
          mode: "edge",
          width: Math.min(window.innerWidth * 0.78, 320),
          startX: touch.clientX,
          startY: touch.clientY,
          offset: 0,
          lastX: touch.clientX,
          lastT: now(),
          velocity: 0,
        };
      } else {
        gesture = null;
      }
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!gesture) return;
      if (event.touches.length !== 1) {
        gesture = null;
        return;
      }
      const touch = event.touches[0];
      const dxLeft = gesture.startX - touch.clientX;
      const dxRight = touch.clientX - gesture.startX;
      const dy = touch.clientY - gesture.startY;
      const absDy = Math.abs(dy);

      if (gesture.mode === "edge") {
        if (Math.abs(dxLeft) < SWIPE_START_PX && absDy < SWIPE_START_PX) return;
        if (dxLeft < SWIPE_START_PX || absDy > dxLeft * 1.25) {
          gesture = null;
          return;
        }
        clearSettleTimer();
        setSettling(false);
        const width = drawerWidth();
        gesture.mode = "open";
        gesture.width = width;
        const offset = Math.max(0, Math.min(width, width - dxLeft));
        gesture.offset = offset;
        gesture.lastX = touch.clientX;
        gesture.lastT = now();
        if (event.cancelable) event.preventDefault();
        setDraggingState(true);
        writeDrawer(offset, 1 - offset / width, false);
        return;
      }

      if (gesture.mode === "open") {
        if (event.cancelable) event.preventDefault();
        const width = gesture.width;
        const offset = Math.max(0, Math.min(width, width - dxLeft));
        const dt = now() - gesture.lastT;
        if (dt >= 1) gesture.velocity = (gesture.lastX - touch.clientX) / dt;
        gesture.lastX = touch.clientX;
        gesture.lastT = now();
        gesture.offset = offset;
        writeDrawer(offset, 1 - offset / width, false);
        return;
      }

      if (gesture.mode === "close-pending") {
        if (Math.abs(dxRight) < SWIPE_START_PX && absDy < SWIPE_START_PX) return;
        if (dxRight < SWIPE_START_PX || absDy > dxRight * 1.25) {
          gesture = null;
          return;
        }
        gesture.mode = "close";
        setDraggingState(true);
      }

      if (gesture.mode === "close") {
        if (event.cancelable) event.preventDefault();
        const width = gesture.width;
        const offset = Math.max(0, Math.min(width, dxRight));
        const dt = now() - gesture.lastT;
        if (dt >= 1) gesture.velocity = (touch.clientX - gesture.lastX) / dt;
        gesture.lastX = touch.clientX;
        gesture.lastT = now();
        gesture.offset = offset;
        writeDrawer(offset, 1 - offset / width, false);
      }
    };

    const settle = () => {
      const g = gesture;
      gesture = null;
      if (!g) return;
      if (g.mode === "open") {
        const progress = 1 - g.offset / g.width;
        const shouldOpen =
          progress >= 0.25 ||
          (g.velocity > 0.35 && g.offset < g.width * 0.94) ||
          g.offset <= 1;
        if (shouldOpen) commitOpenFromDrag();
        else cancelOpenDrag();
        return;
      }
      if (g.mode === "close") {
        const shouldClose =
          g.offset >= g.width * 0.25 ||
          (g.velocity > 0.35 && g.offset > 1) ||
          g.offset >= g.width - 1;
        if (shouldClose) closeMenu();
        else cancelCloseDrag();
      }
    };

    const cancel = () => {
      const g = gesture;
      gesture = null;
      if (!g) return;
      if (g.mode === "open") cancelOpenDrag();
      else if (g.mode === "close") cancelCloseDrag();
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", settle, { passive: true });
    window.addEventListener("touchcancel", cancel, { passive: true });

    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", settle);
      window.removeEventListener("touchcancel", cancel);
    };
  }, [
    cancelCloseDrag,
    cancelOpenDrag,
    clearSettleTimer,
    closeMenu,
    commitOpenFromDrag,
    drawerWidth,
    isModern,
    setDraggingState,
    writeDrawer,
  ]);

  // Escape closes the modern drawer; body scroll is locked while it is open
  // or being dragged.
  useEffect(() => {
    if (!isModern || !active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, closeMenu, isModern]);

  useEffect(() => {
    if (!isModern || !(open || dragging)) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [dragging, isModern, open]);

  useEffect(
    () => () => {
      clearSettleTimer();
      resetDrawer();
    },
    [clearSettleTimer, resetDrawer],
  );

  useEffect(
    () => () => {
      if (scrollIdleTimerRef.current !== null) window.clearTimeout(scrollIdleTimerRef.current);
    },
    [],
  );

  const handleMenuScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    el.dataset.scrolling = "true";
    if (scrollIdleTimerRef.current !== null) window.clearTimeout(scrollIdleTimerRef.current);
    scrollIdleTimerRef.current = window.setTimeout(() => {
      el.dataset.scrolling = "false";
      scrollIdleTimerRef.current = null;
    }, 600);
  };

  const handleLogout = async () => {
    await api.auth.signOut();
    toast.success(t('auth.logoutSuccess'));
    closeMenu();
  };

  const primaryItems = [
    { key: "feed", label: t('nav.feed'), icon: Home, active: feedActive, to: "/feed" },
    { key: "chats", label: t('nav.chats'), icon: MessageCircle, active: chatsActive, to: "/messages", badge: unreadCount },
    { key: "gomosub", label: t('nav.gomosub'), icon: UsersRound, active: gomosubActive, to: "/g" },
  ] as const;

  const secondaryItems = [
    { key: "mine", label: t('nav.myPosts'), icon: FileText, active: explicitView === "mine", to: "/mine" },
    { key: "history", label: t('nav.history'), icon: History, active: explicitView === "history", to: "/history" },
    { key: "favorites", label: t('nav.favorites'), icon: Bookmark, active: explicitView === "favorites", to: "/favorites" },
    ...(user
      ? [{
          key: "wrapped",
          label: t('wrapped.title'),
          icon: Newspaper,
          active: location.pathname.startsWith("/wrapped"),
          to: "/wrapped",
        }]
      : []),
    ...(user
      ? [{
          key: "pass",
          label: t('nav.pass'),
          icon: Ticket,
          active: location.pathname.startsWith("/pass"),
          to: "/pass",
          badge: passAttention.daily_ready,
        }]
      : []),
  ] as const;

  const renderMenuRow = (
    key: string,
    label: string,
    Icon: typeof Home,
    active: boolean,
    to: string,
    options: { badge?: number; danger?: boolean; trailing?: ReactNode } = {},
  ) => {
    const { badge, danger = false, trailing } = options;
    return (
      <button
        key={key}
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={() => go(to)}
        className={cn(
          "group flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-normal transition-colors",
          danger
            ? "text-destructive hover:bg-destructive/10"
            : active
              ? "bg-foreground/[0.05] text-foreground"
              : "text-foreground/85 hover:bg-foreground/[0.04] hover:text-foreground",
        )}
      >
        <span
          className={cn(
            "grid shrink-0 place-items-center transition-colors",
            danger
              ? "text-destructive"
              : active
                ? "text-primary"
                : "text-muted-foreground/75 group-hover:text-foreground",
          )}
        >
          <Icon className="h-[18px] w-[18px]" strokeWidth={1.6} />
        </span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {!!badge && badge > 0 && (
          <span
            aria-label={
              key === "pass"
                ? `${badge} к получению`
                : key === "moderation"
                  ? `${badge} нерешённых`
                  : `${badge} непрочитанных`
            }
            className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-foreground/10 px-1.5 text-[11px] font-medium tabular-nums leading-none text-foreground/90"
          >
            {badge > 99 ? "99+" : badge}
          </span>
        )}
        {trailing}
      </button>
    );
  };

  const menuContent = (
    <>
      {isModern ? (
        // Accessible title for the custom dialog; the account card starts at
        // the very top without the old sticky header bar.
        <h2 id="mobile-menu-title" className="sr-only">{t('nav.menu')}</h2>
      ) : (
        <SheetHeader className="px-4 pt-4 pb-3 border-b border-border bg-background/95 backdrop-blur sticky top-0 z-10">
          <SheetTitle className="text-left">{t('nav.menu')}</SheetTitle>
        </SheetHeader>
      )}

          <div
            onScroll={isModern ? handleMenuScroll : undefined}
            className={cn(
              "flex-1 min-h-0 overflow-y-auto overscroll-contain",
              isModern ? "scrollbar-on-scroll px-2 pb-5 pt-4" : "px-4 py-4 space-y-4",
            )}
          >
            {/* Profile panel: the account for a logged-in user, the login CTA
                for a guest (the header has no separate «Войти» button). */}
            {user ? (
              <NavigationLink
                to={profileUrl(user)}
                onClick={() => closeMenu()}
                className="block"
              >
                {isModern ? (
                  <div className="flex min-w-0 items-center gap-3.5 px-3 pb-4 pt-3 transition-opacity active:opacity-70">
                    <UserAvatar
                      src={avatarUrl}
                      userId={user.id}
                      alt={username || t('common.user')}
                      className="w-14 h-14 flex-shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate leading-tight">
                        <HeaderUsername userId={user.id} className="text-[17px] font-semibold" />
                      </div>
                      <div className="mt-1 truncate text-sm text-muted-foreground">
                        @{username}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="p-4 bg-surface border border-border rounded-lg hover:bg-card/80 transition-colors cursor-pointer">
                    <div className="flex items-start gap-3">
                      <UserAvatar
                        src={avatarUrl}
                        userId={user.id}
                        alt={username || t('common.user')}
                        className="w-12 h-12 flex-shrink-0"
                      />

                      <div className="flex-1 min-w-0">
                        <div className="font-semibold truncate">
                          <HeaderUsername userId={user.id} className="text-base font-semibold" />
                        </div>
                        <div className="text-sm text-muted-foreground mt-0.5">
                          @{username}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </NavigationLink>
            ) : (
              <button
                type="button"
                aria-label="Войдите, чтобы увидеть профиль"
                onClick={() => go("/auth")}
                className="block w-full text-left"
              >
                {isModern ? (
                  <div className="flex min-w-0 items-center gap-3.5 px-3 pb-4 pt-3 transition-opacity active:opacity-70">
                    <UserAvatar alt="" className="w-14 h-14 flex-shrink-0" />
                    <div className="min-w-0">
                      <div className="text-base font-semibold leading-snug">Войдите, чтобы увидеть профиль</div>
                      <div className="mt-1 text-sm text-muted-foreground leading-snug">
                        Подписки, избранное и уведомления
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="p-4 bg-surface border border-border rounded-lg hover:bg-card/80 transition-colors cursor-pointer">
                    <div className="flex items-center gap-3">
                      <UserAvatar alt="" className="w-12 h-12 flex-shrink-0" />
                      <div className="flex-1 min-w-0">
                        <div className="font-semibold truncate">Войдите, чтобы увидеть профиль</div>
                        <div className="text-sm text-muted-foreground mt-0.5">
                          Подписки, избранное и уведомления
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </button>
            )}

            {/* Create topic + g-subs (classic menu) */}
            {!isModern && (
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  onClick={() => go(createTopicHref, { backgroundLocation: location })}
                  className="h-8 shrink-0 rounded-full bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-sm shadow-primary/30 hover:bg-primary/90 hover:text-primary-foreground"
                >
                  <Plus className="w-3.5 h-3.5 mr-1.5" />
                  {t('nav.createTopic')}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => go("/g")}
                  className="h-8 shrink-0 rounded-full border border-border bg-surface px-3 text-xs"
                >
                  <Users className="w-3.5 h-3.5 mr-1.5" />
                  {t('nav.gomosubs')}
                </Button>
              </div>
            )}

            {isModern && <div className="mx-3 my-1 h-px bg-border/50" />}

            {/* Primary nav + custom tabs */}
            {isModern ? (
              <nav aria-label={t('nav.primaryNavigation')} className="py-1">
                {primaryItems.map((item) =>
                  renderMenuRow(item.key, item.label, item.icon, item.active, item.to, {
                    badge: "badge" in item ? item.badge : undefined,
                  }),
                )}

                <div className="mx-3 my-2 h-px bg-border/50" />

                {secondaryItems.map((item) =>
                  renderMenuRow(item.key, item.label, item.icon, item.active, item.to, {
                    badge: "badge" in item ? item.badge : undefined,
                  }),
                )}

              </nav>
            ) : (
              <nav className="overflow-clip rounded-[var(--card-radius)] border border-border/70 bg-surface p-1.5">
                {([
                  { key: "feed", label: t('nav.feed'), icon: Home, active: feedActive, to: "/feed" },
                  { key: "mine", label: t('nav.myPosts'), icon: FileText, active: explicitView === "mine", to: "/mine" },
                  { key: "history", label: t('nav.history'), icon: History, active: explicitView === "history", to: "/history" },
                  { key: "favorites", label: t('nav.favorites'), icon: Bookmark, active: explicitView === "favorites", to: "/favorites" },
                ] as const).map(({ key, label, icon: Icon, active, to }) => (
                  <button
                    key={key}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => go(to)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-sm transition-colors ${active ? ROW_ACTIVE : ROW_IDLE}`}
                  >
                    <Icon className="h-4 w-4 shrink-0 text-muted-foreground/40" />
                    {label}
                  </button>
                ))}

                {user && (
                  <button
                    type="button"
                    aria-current={location.pathname.startsWith("/wrapped") ? "page" : undefined}
                    onClick={() => go("/wrapped")}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-sm transition-colors ${
                      location.pathname.startsWith("/wrapped") ? ROW_ACTIVE : ROW_IDLE
                    }`}
                  >
                    <Newspaper className="h-4 w-4 shrink-0 text-muted-foreground/40" />
                    <span className="min-w-0 flex-1 truncate text-left">{t('wrapped.title')}</span>
                  </button>
                )}

                {user && (
                  <button
                    type="button"
                    aria-current={location.pathname.startsWith("/pass") ? "page" : undefined}
                    onClick={() => go("/pass")}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-sm transition-colors ${
                      location.pathname.startsWith("/pass") ? ROW_ACTIVE : ROW_IDLE
                    }`}
                  >
                    <Ticket className="h-4 w-4 shrink-0 text-muted-foreground/40" />
                    <span className="min-w-0 flex-1 truncate text-left">{t('nav.pass')}</span>
                    {passAttention.daily_ready > 0 && (
                      <span
                        aria-label={`${passAttention.daily_ready} к получению`}
                        className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-primary/15 px-1.5 text-[11px] font-medium tabular-nums leading-none text-primary"
                      >
                        {passAttention.daily_ready > 99 ? "99+" : passAttention.daily_ready}
                      </span>
                    )}
                  </button>
                )}

              </nav>
            )}

            <div className="px-3 py-2">
              <SupportLinks />
            </div>

            {/* Подписки */}
            {isModern ? (
              <div className="pt-3">
                <div className="px-3 pb-1 text-xs font-normal text-muted-foreground/80">
                  {t('nav.subscriptions')}
                </div>
                {joinedSubs.length === 0 ? (
                  <div className="px-3 py-2 text-sm font-normal text-muted-foreground">{t('nav.noSubscriptions')}</div>
                ) : (
                  joinedSubs.map((sub) => (
                    <NavigationLink
                      key={sub.id}
                      to={`/g/${sub.slug}`}
                      onClick={() => closeMenu()}
                      className="flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-foreground/[0.04]"
                    >
                      <Hash className="h-[18px] w-[18px] shrink-0 text-muted-foreground/75" strokeWidth={1.6} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-normal text-foreground/90">g/{sub.slug}</span>
                        <span className="block truncate text-xs text-muted-foreground">{sub.name}</span>
                      </span>
                    </NavigationLink>
                  ))
                )}
              </div>
            ) : (
              <div className="space-y-2 pt-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('nav.subscriptions')}</div>
                {joinedSubs.length === 0 ? (
                  <div className="text-xs text-muted-foreground">{t('nav.noSubscriptions')}</div>
                ) : (
                  joinedSubs.map((sub) => (
                    <NavigationLink
                      key={sub.id}
                      to={`/g/${sub.slug}`}
                      onClick={() => closeMenu()}
                      className="block rounded-md border border-border px-3 py-2 text-sm hover:bg-muted/40 transition-colors"
                    >
                      <div className="font-medium text-primary">g/{sub.slug}</div>
                      <div className="text-xs text-muted-foreground line-clamp-1">{sub.name}</div>
                    </NavigationLink>
                  ))
                )}
              </div>
            )}

            {isModern ? (
              <div className="pt-2">
                <div className="mx-3 mb-2 h-px bg-border/50" />
                {renderMenuRow(
                  "settings",
                  t('nav.settings'),
                  Settings,
                  location.pathname === "/settings" || location.pathname.startsWith("/settings/"),
                  "/settings",
                )}

                {user && (
                  <button
                    type="button"
                    onClick={() => go("/wallet")}
                    className="group flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-normal text-foreground/85 transition-colors hover:bg-foreground/[0.04] hover:text-foreground"
                  >
                    <span className="grid shrink-0 place-items-center text-muted-foreground/75 transition-colors group-hover:text-foreground">
                      <CurrencyIcon kind="drops" className="h-[18px] w-[18px]" />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{t('nav.drops')}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {dropsData ? `${dropsData.drops} ${formatDropsLabel(dropsData.drops)}` : "…"}
                    </span>
                  </button>
                )}

                {canAccessModeration &&
                  renderMenuRow(
                    "moderation",
                    t('nav.moderation'),
                    Hammer,
                    location.pathname.startsWith("/moderation"),
                    moderationTo,
                    { badge: counters?.total },
                  )}

                {user && (
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="group flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-normal text-destructive transition-colors hover:bg-destructive/10"
                  >
                    <span className="grid shrink-0 place-items-center text-destructive">
                      <LogOut className="h-[18px] w-[18px]" strokeWidth={1.6} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{t('nav.logoutFull')}</span>
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Настройки — на мобилке живут в бургер-панели, из хедера */}
                <NavigationLink to="/settings" onClick={() => closeMenu()} className="block">
                  <Button variant="ghost" className="w-full justify-start relative group hover:translate-x-0.5 transition-transform duration-200 !hover:bg-primary/10 !hover:text-primary">
                    <Settings className="w-4 h-4 mr-2" />
                    {t('nav.settings')}
                  </Button>
                </NavigationLink>

                {/* Drops */}
                {user && (
                  <NavigationLink to="/wallet" onClick={() => closeMenu()} className="block">
                    <Button variant="ghost" className="w-full justify-start relative group hover:translate-x-0.5 transition-transform duration-200 !hover:bg-primary/10 !hover:text-primary">
                      <CurrencyIcon kind="drops" className="w-4 h-4 mr-2" />
                      {t('nav.drops')}
                      <span className="ml-auto text-sm text-muted-foreground">
                        {dropsData ? `${dropsData.drops} ${formatDropsLabel(dropsData.drops)}` : "…"}
                      </span>
                    </Button>
                  </NavigationLink>
                )}

                {/* Quests live in the nav list above on mobile (the header
                    entry is desktop-only), keeping a single row per menu. */}

                {/* Moderation */}
                {canAccessModeration && (
                  <NavigationLink to={moderationTo} onClick={() => closeMenu()} className="block">
                    <Button variant="ghost" className="w-full justify-start relative group hover:translate-x-0.5 transition-transform duration-200 !hover:bg-primary/10 !hover:text-primary">
                      <Hammer className="w-4 h-4 mr-2" />
                      {t('nav.moderation')}
                      {(counters?.total ?? 0) > 0 && (
                        <span className="ml-auto text-xs font-medium tabular-nums text-primary">
                          {(counters?.total ?? 0) > 99 ? "99+" : counters?.total}
                        </span>
                      )}
                    </Button>
                  </NavigationLink>
                )}
              </>
            )}
          </div>

          {!isModern && isOwnProfile && (
            <div className="border-t border-border p-4 bg-background/95 backdrop-blur">
              <Button
                variant="ghost"
                className="w-full justify-start relative group !hover:bg-red-500/10 !hover:text-red-500"
                onClick={handleLogout}
              >
                <LogOut className="w-4 h-4 mr-2" />
                {t('nav.logoutFull')}
              </Button>
            </div>
          )}
    </>
  );

  return (
    <>
      <HeaderIconButton
        label={t('nav.menu')}
        testId="mobile-menu-trigger"
        // Logged in: mobile-only (desktop shows the username in the header).
        // Guest: shown at every size — this menu holds the only login entry.
        className={user ? "lg:hidden" : ""}
        badge={
          user && passAttention.daily_ready > 0 ? (
            <span
              aria-hidden="true"
              data-testid="pass-attention-dot"
              className="absolute right-0.5 top-0.5 z-20 h-2 w-2 rounded-full bg-primary ring-2 ring-background"
            />
          ) : undefined
        }
        onClick={openMenu}
      >
        <Menu className="h-5 w-5" />
      </HeaderIconButton>

      {isModern ? (
        typeof document !== "undefined"
          ? createPortal(
              <>
                <div
                  ref={overlayRef}
                  aria-hidden="true"
                  onClick={closeMenu}
                  className="invisible fixed inset-0 z-50 bg-black/80 opacity-0 pointer-events-none"
                />
                <div
                  ref={panelRef}
                  role={active ? "dialog" : undefined}
                  aria-modal={active ? true : undefined}
                  aria-hidden={!active}
                  aria-labelledby="mobile-menu-title"
                  style={{
                    "--surface-alpha": 1,
                    "--surface-blur": "0px",
                    "--surface-saturate": "100%",
                    touchAction: "pan-y",
                  } as CSSProperties}
                  className={cn(
                    "surface-panel invisible fixed inset-y-0 right-0 z-50 flex h-full w-[min(78vw,320px)] max-w-[320px] translate-x-full flex-col overflow-hidden border-l border-border/60 p-0 shadow-none pointer-events-none",
                    active && "visible pointer-events-auto",
                  )}
                >
                  {active && menuContent}
                </div>
              </>,
              document.body,
            )
          : null
      ) : (
        <Sheet open={open} onOpenChange={(next) => (next ? openMenu() : closeMenu())}>
          <SheetContent
            side="right"
            className="p-0 flex flex-col w-[300px] sm:w-[340px]"
          >
            {menuContent}
          </SheetContent>
        </Sheet>
      )}
    </>
  );
};

export default MobileMenu;
