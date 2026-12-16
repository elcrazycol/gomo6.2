import { useState, useEffect, useRef, type CSSProperties, type ReactNode } from "react";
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
  ChevronRight,
  FileText,
  History,
  Home,
  X,
  Settings,
  MessageCircle,
  UsersRound,
  Hash,
  ScrollText,
} from "lucide-react";
import { toast } from "sonner";
import { HeaderUsername } from "@/components/HeaderUsername";
import { HeaderIconButton } from "@/components/HeaderIconButton";
import { storageUrl } from "@/utils/storage";
import { CurrencyIcon } from "@/components/CurrencyIcon";
import { useProfileCache } from "@/contexts/ProfileCacheContext";
import { useQuery } from "@tanstack/react-query";
import { formatGemsLabel } from "@/utils/formatGemsLabel";
import { SectionIcon } from "@/components/topic/sectionIcons";
import { MrRandom } from "@/components/MrRandom";
import { AddTabDialog } from "@/components/AddTabDialog";
import { useThreadSections } from "@/hooks/useThreadSections";
import { useSidebarTabsStore } from "@/stores/sidebarTabsStore";
import { useMessengerStore } from "@/stores/messengerStore";
import { useUnclaimedCount } from "@/hooks/useUnclaimedRewards";
import { cn } from "@/lib/utils";
import type { NavigationStyle } from "@/lib/navigationStyle";

import type { User as UserFromClient } from "@/integrations/api/client";
import { profileUrl } from "@/utils/entityUrl";

interface MobileMenuProps {
  user: UserFromClient | null;
  isModerator: boolean;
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

export const MobileMenu = ({ user, isModerator, navigationStyle = "modern" }: MobileMenuProps) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState<string>("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [joinedSubs, setJoinedSubs] = useState<GomoSubItem[]>([]);
  const [expandedSection, setExpandedSection] = useState<string | null>(null);
  const [addTabOpen, setAddTabOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const isModern = navigationStyle === "modern";

  // Sidebar data (fetched lazily — only while the sheet is open).
  const { sections, loading: sectionsLoading } = useThreadSections(open);
  const sidebarTabs = useSidebarTabsStore((state) => state.tabs);
  const removeSidebarTab = useSidebarTabsStore((state) => state.removeTab);
  const unreadCount = useMessengerStore(unreadCountSelector);
  const unclaimedCount = useUnclaimedCount(user?.id);
  const scrollIdleTimerRef = useRef<number | null>(null);

  // Compare against the same URL the link below builds, so a numeric profile
  // link and the active-tab check can never disagree.
  const isOwnProfile = !!user && location.pathname === profileUrl(user);

  // Everything is path-driven now:
  //   /feed /mine /history /favorites   app views
  //   /c/<раздел>[/<подраздел>]         sections
  const onHome = location.pathname === "/";
  const pathParts = location.pathname.split("/").filter(Boolean);
  const isSectionPath = pathParts[0] === "c";
  const routeSection = isSectionPath ? sections.find((s) => s.slug === pathParts[1]) : undefined;
  const sectionSlug = routeSection?.slug ?? null;
  const subSlug = routeSection && pathParts[2] ? pathParts[2] : null;

  const explicitView =
    pathParts[0] === "feed" || pathParts[0] === "mine" || pathParts[0] === "history" || pathParts[0] === "favorites"
      ? pathParts[0]
      : null;

  // Keep the текущий раздел when opening the composer from inside one.
  const createTopicHref = sectionSlug
    ? `/create?section=${encodeURIComponent(sectionSlug)}${
        subSlug ? `&sub=${encodeURIComponent(subSlug)}` : ""
      }`
    : "/create";
  const homeTab = sidebarTabs.find((tab) => tab.isHome) ?? null;
  // A tab is a shortcut to its target раздел — active when the path matches it.
  const matchedTab = sectionSlug
    ? sidebarTabs.find(
        (tab) => tab.sectionSlug === sectionSlug && (tab.subsectionSlug ?? null) === subSlug,
      ) ?? null
    : onHome
      ? homeTab
      : null;
  const feedActive = explicitView === "feed" || (onHome && !homeTab);
  const gomosubActive =
    location.pathname === "/g" ||
    location.pathname === "/gomosubs" ||
    location.pathname.startsWith("/g/");
  const chatsActive = location.pathname.startsWith("/messages");

  const go = (to: string, state?: Record<string, unknown>) => {
    // Menu rows navigate programmatically (no link intent): warm first so
    // the instant swap lands on cache instead of a cold fetch.
    warmRouteIntent(to);
    navigate(to, state ? { state } : undefined);
    setOpen(false);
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
      if (json.success) return json.data as { gems: number };
      return null;
    },
    enabled: open && !!user?.id,
    staleTime: 30 * 1000,
  });

  // Self username/avatar ride the batched profile loader (one shared
  // /profiles/summary call with every mounted badge) instead of a dedicated
  // per-mount /profiles request.
  const { loadProfile } = useProfileCache();

  useEffect(() => {
    if (user) {
      const loadSelfProfile = async () => {
        const data = await loadProfile(user.id);
        if (data.username) setUsername(data.username);
        setAvatarUrl(storageUrl("post-images", data.avatarUrl ?? null));
      };
      loadSelfProfile();
    }
  }, [user, loadProfile]);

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

  // New navigation: swipe from the right edge of the screen to the left opens
  // the side menu. Touch events are bound to the window so it works on every
  // page; the gesture only starts in the narrow edge strip and cancels as soon
  // as the finger moves vertically (normal scrolling stays untouched).
  useEffect(() => {
    if (!isModern || open || typeof window === "undefined") return;

    const EDGE_PX = 28;
    const OPEN_PX = 52;
    let startX = 0;
    let startY = 0;
    let tracking = false;

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        tracking = false;
        return;
      }
      const touch = event.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      tracking = touch.clientX >= window.innerWidth - EDGE_PX;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!tracking || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const dx = startX - touch.clientX;
      const dy = Math.abs(touch.clientY - startY);

      if (dx <= 0) return;
      if (dx < 10) {
        // Give vertical scrolling a chance before deciding it is a swipe.
        if (dy > 14) tracking = false;
        return;
      }
      if (dy > 28 && dy > dx * 1.35) {
        tracking = false;
        return;
      }
      if (dy > dx * 1.2) return;

      // Suppress the browser's own edge-swipe gesture while we own this drag.
      if (event.cancelable) event.preventDefault();
      if (dx >= OPEN_PX) {
        tracking = false;
        setOpen(true);
      }
    };

    const stopTracking = () => {
      tracking = false;
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", stopTracking, { passive: true });
    window.addEventListener("touchcancel", stopTracking, { passive: true });

    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", stopTracking);
      window.removeEventListener("touchcancel", stopTracking);
    };
  }, [isModern, open]);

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
    setOpen(false);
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
          key: "quests",
          label: t('nav.quests'),
          icon: ScrollText,
          active: location.pathname.startsWith("/achievements"),
          to: `/achievements/${user.id}`,
          badge: unclaimedCount,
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
            aria-label={`${badge} непрочитанных`}
            className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-foreground/10 px-1.5 text-[11px] font-medium tabular-nums leading-none text-foreground/90"
          >
            {badge > 99 ? "99+" : badge}
          </span>
        )}
        {trailing}
      </button>
    );
  };

  return (
    <>
      <HeaderIconButton
        label={t('nav.menu')}
        testId="mobile-menu-trigger"
        // Logged in: mobile-only (desktop shows the username in the header).
        // Guest: shown at every size — this menu holds the only login entry.
        className={user ? "lg:hidden" : ""}
        onClick={() => setOpen(true)}
      >
        <Menu className="h-5 w-5" />
      </HeaderIconButton>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="right"
          hideClose={isModern}
          style={isModern ? ({
            "--surface-alpha": 1,
            "--surface-blur": "0px",
            "--surface-saturate": "100%",
          } as CSSProperties) : undefined}
          className={cn(
            "p-0 flex flex-col",
            isModern
              ? "w-[min(78vw,320px)] sm:max-w-[320px] shadow-none border-border/60"
              : "w-[300px] sm:w-[340px]",
          )}
        >
          {isModern ? (
            // Keep an accessible title for the dialog without the old sticky
            // «Меню» header bar — the account card starts at the very top.
            <SheetTitle className="sr-only">{t('nav.menu')}</SheetTitle>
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
                onClick={() => setOpen(false)}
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

                {sidebarTabs.length > 0 && (
                  <>
                    <div className="mx-3 my-2 h-px bg-border/50" />
                    {sidebarTabs.map((tab) => {
                      const isActiveTab = matchedTab?.id === tab.id;
                      return (
                        <div
                          key={tab.id}
                          className={cn(
                            "flex items-center rounded-lg transition-colors",
                            isActiveTab ? "bg-foreground/[0.05]" : "hover:bg-foreground/[0.04]",
                          )}
                        >
                          <button
                            type="button"
                            aria-current={isActiveTab ? "page" : undefined}
                            onClick={() =>
                              go(
                                `/c/${tab.sectionSlug}${tab.subsectionSlug ? `/${tab.subsectionSlug}` : ""}`,
                              )
                            }
                            className={cn(
                              "group flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left text-sm font-normal transition-colors",
                              isActiveTab ? "text-foreground" : "text-foreground/85 hover:text-foreground",
                            )}
                          >
                            <span
                              className={cn(
                                "grid shrink-0 place-items-center transition-colors",
                                isActiveTab
                                  ? "text-primary"
                                  : "text-muted-foreground/75 group-hover:text-foreground",
                              )}
                            >
                              {tab.isHome ? (
                                <Home className="h-[18px] w-[18px]" strokeWidth={1.6} />
                              ) : (
                                <FileText className="h-[18px] w-[18px]" strokeWidth={1.6} />
                              )}
                            </span>
                            <span className="min-w-0 flex-1 truncate">{tab.label}</span>
                          </button>
                          <button
                            type="button"
                            aria-label={t('nav.removeTab')}
                            onClick={() => {
                              void removeSidebarTab(tab.id);
                            }}
                            className="grid h-9 w-9 shrink-0 place-items-center text-muted-foreground/60 transition-colors hover:text-destructive"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </>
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
                    aria-current={location.pathname.startsWith("/achievements") ? "page" : undefined}
                    onClick={() => go(`/achievements/${user.id}`)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-sm transition-colors ${
                      location.pathname.startsWith("/achievements") ? ROW_ACTIVE : ROW_IDLE
                    }`}
                  >
                    <ScrollText className="h-4 w-4 shrink-0 text-muted-foreground/40" />
                    <span className="min-w-0 flex-1 truncate text-left">{t('nav.quests')}</span>
                    {unclaimedCount > 0 && (
                      <span
                        aria-label={`${unclaimedCount} наград к получению`}
                        className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-primary/15 px-1.5 text-[11px] font-medium tabular-nums leading-none text-primary"
                      >
                        {unclaimedCount > 99 ? "99+" : unclaimedCount}
                      </span>
                    )}
                  </button>
                )}

                {sidebarTabs.map((tab) => {
                  const isActiveTab = matchedTab?.id === tab.id;
                  return (
                    <div
                      key={tab.id}
                      className={`flex items-center gap-0.5 rounded-lg transition-colors ${isActiveTab ? "bg-primary/10" : ""}`}
                    >
                      <button
                        type="button"
                        aria-current={isActiveTab ? "page" : undefined}
                        onClick={() =>
                          go(
                            `/c/${tab.sectionSlug}${tab.subsectionSlug ? `/${tab.subsectionSlug}` : ""}`,
                          )
                        }
                        className={`flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2.5 text-sm transition-colors ${isActiveTab ? "font-semibold text-primary" : ROW_IDLE}`}
                      >
                        {tab.isHome && <Home className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" />}
                        <span className="min-w-0 flex-1 truncate text-left">{tab.label}</span>
                      </button>
                      <button
                        type="button"
                        aria-label={t('nav.removeTab')}
                        onClick={() => {
                          void removeSidebarTab(tab.id);
                        }}
                        className="grid h-8 w-8 shrink-0 place-items-center text-muted-foreground transition-colors hover:text-destructive"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}

                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    setAddTabOpen(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                >
                  <Plus className="h-4 w-4 shrink-0" />
                  вкладка
                </button>
              </nav>
            )}

            {/* Разделы */}
            {sections.length > 0 && (
              isModern ? (
                <div className="pt-3">
                  <h3 className="px-3 pb-1 text-xs font-normal text-muted-foreground/80">{t('nav.sections')}</h3>
                  {sections.map((section) => {
                    const isActive = sectionSlug === section.slug && !subSlug;
                    return (
                      <div key={section.id}>
                        <div className="flex items-center">
                          <button
                            type="button"
                            aria-current={isActive ? "page" : undefined}
                            onClick={() => go(`/c/${section.slug}`)}
                            className={cn(
                              "group flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-normal transition-colors",
                              isActive
                                ? "bg-foreground/[0.05] text-foreground"
                                : "text-foreground/85 hover:bg-foreground/[0.04] hover:text-foreground",
                            )}
                          >
                            <SectionIcon
                              name={section.icon}
                              className={cn(
                                "h-[18px] w-[18px] shrink-0",
                                isActive ? "text-primary" : "text-muted-foreground/75",
                              )}
                            />
                            <span className="min-w-0 flex-1 truncate">{section.name}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="overflow-hidden rounded-[var(--card-radius)] border border-border/70 bg-surface">
                  <h3 className="px-3 pt-3 text-[13px] font-semibold text-muted-foreground sm:px-4 sm:pt-4">
                    {t('nav.sections')}
                  </h3>
                  <div className="p-1.5">
                    {sections.map((section) => {
                      const hasSubsections = section.subsections.length > 0;
                      const expanded = expandedSection === section.id;
                      const isActive = sectionSlug === section.slug && !subSlug;
                      return (
                        <div key={section.id}>
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              aria-current={isActive ? "page" : undefined}
                              onClick={() => go(`/c/${section.slug}`)}
                              className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-sm transition-colors ${isActive ? ROW_ACTIVE : ROW_IDLE}`}
                            >
                              <SectionIcon name={section.icon} className="h-4 w-4 shrink-0 text-muted-foreground/40" />
                              <span className="min-w-0 flex-1 truncate text-left">{section.name}</span>
                            </button>
                            {hasSubsections && (
                              <button
                                type="button"
                                aria-label={expanded ? "Свернуть подразделы" : "Показать подразделы"}
                                aria-expanded={expanded}
                                onClick={() => setExpandedSection(expanded ? null : section.id)}
                                className="grid h-8 w-8 shrink-0 place-items-center text-muted-foreground transition-colors hover:text-foreground"
                              >
                                <ChevronRight
                                  className={`h-4 w-4 transition-transform duration-300 ${expanded ? "rotate-90" : ""}`}
                                />
                              </button>
                            )}
                          </div>
                          {expanded && hasSubsections && (
                            <div className="mb-1 ml-[22px] border-l border-border/60 pl-2">
                              {section.subsections.map((subsection) => {
                                const subActive = sectionSlug === section.slug && subSlug === subsection.slug;
                                return (
                                  <button
                                    key={subsection.id}
                                    type="button"
                                    aria-current={subActive ? "page" : undefined}
                                    onClick={() => go(`/c/${section.slug}/${subsection.slug}`)}
                                    className={`flex w-full items-center rounded-lg px-2.5 py-2 text-[13px] transition-colors ${subActive ? ROW_ACTIVE : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"}`}
                                  >
                                    <span className="truncate">{subsection.name}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )
            )}

            {/* Mr. рандомность */}
            <MrRandom flat={isModern} />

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
                      onClick={() => setOpen(false)}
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
                      onClick={() => setOpen(false)}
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

                {dropsData && (
                  <button
                    type="button"
                    onClick={() => go("/wallet")}
                    className="group flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-normal text-foreground/85 transition-colors hover:bg-foreground/[0.04] hover:text-foreground"
                  >
                    <span className="grid shrink-0 place-items-center text-muted-foreground/75 transition-colors group-hover:text-foreground">
                      <CurrencyIcon kind="gems" className="h-[18px] w-[18px]" />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{t('nav.gems')}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {dropsData.gems} {formatGemsLabel(dropsData.gems)}
                    </span>
                  </button>
                )}

                {isModerator &&
                  renderMenuRow(
                    "moderation",
                    t('nav.moderation'),
                    Hammer,
                    location.pathname.startsWith("/moderation"),
                    "/moderation",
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
                <NavigationLink to="/settings" onClick={() => setOpen(false)} className="block">
                  <Button variant="ghost" className="w-full justify-start relative group hover:translate-x-0.5 transition-transform duration-200 !hover:bg-primary/10 !hover:text-primary">
                    <Settings className="w-4 h-4 mr-2" />
                    {t('nav.settings')}
                  </Button>
                </NavigationLink>

                {/* Gems */}
                {dropsData && (
                  <NavigationLink to="/wallet" onClick={() => setOpen(false)} className="block">
                    <Button variant="ghost" className="w-full justify-start relative group hover:translate-x-0.5 transition-transform duration-200 !hover:bg-primary/10 !hover:text-primary">
                      <CurrencyIcon kind="gems" className="w-4 h-4 mr-2" />
                      {t('nav.gems')}
                      <span className="ml-auto text-sm text-muted-foreground">{dropsData.gems} {formatGemsLabel(dropsData.gems)}</span>
                    </Button>
                  </NavigationLink>
                )}

                {/* Quests live in the nav list above on mobile (the header
                    entry is desktop-only), keeping a single row per menu. */}

                {/* Moderation */}
                {isModerator && (
                  <NavigationLink to="/moderation" onClick={() => setOpen(false)} className="block">
                    <Button variant="ghost" className="w-full justify-start relative group hover:translate-x-0.5 transition-transform duration-200 !hover:bg-primary/10 !hover:text-primary">
                      <Hammer className="w-4 h-4 mr-2" />
                      {t('nav.moderation')}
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
        </SheetContent>
      </Sheet>

      <AddTabDialog
        open={addTabOpen}
        onOpenChange={setAddTabOpen}
        sections={sections}
        loading={sectionsLoading}
      />
    </>
  );
};
