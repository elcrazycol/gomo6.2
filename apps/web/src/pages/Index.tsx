import React, { useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { PrefetchLink } from "@/components/PrefetchLink";
import { api } from "@/integrations/api/compat";
import { useProfileCache } from "@/contexts/ProfileCacheContext";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";
import { Bookmark, ChevronRight, FileText, Hash, History, Home, Plus, Users } from "lucide-react";
import { LegalConsentGate } from "@/components/legal/LegalConsentGate";
import { LEGAL_VERSIONS } from "@/lib/legal/config";
import { ThreadFeed } from "@/components/ThreadFeed";
import { StoriesRail } from "@/components/stories/StoriesRail";
import { useSessionTime } from "@/hooks/useSessionTime";
import { QuietLoading } from "@/components/QuietLoading";
import { StoriesRailSkeleton, ThreadFeedSkeleton } from "@/components/skeletons/ContentSkeletons";
import { MyPosts } from "@/components/MyPosts";
import { HistoryView } from "@/components/HistoryView";
import { FavoritesView } from "@/components/FavoritesView";
import { MrRandom } from "@/components/MrRandom";
import { ModerationNavCard } from "@/components/ModerationNavCard";
import { CreateFab } from "@/components/CreateFab";
import { Spotlight } from "@/components/Spotlight";
import { usePendingView } from "@/hooks/usePendingView";
import { PendingViewEnter } from "@/components/motion/ContentEnter";
import { useTransitionStyle } from "@/hooks/useTransitionStyle";
import { useStoriesRailHidden } from "@/hooks/useStoriesRailHidden";

interface GomoSub {
  id: string;
  slug: string;
  name: string;
  description: string | null;
}

/** The mutually-exclusive views the main page can show. */
type MainView = "feed" | "mine" | "history" | "favorites";


const Index = () => {
  const { loadProfile } = useProfileCache();
  const storiesHidden = useStoriesRailHidden();
  // AppLayout owns the shared auth query. On an SPA return it already has the
  // viewer, so the feed can pick its viewer-scoped cache before its local
  // profile/terms bootstrap finishes.
  const { user: authUser, isLoading: authLoading } = useAuth();
  const [joinedGomoSubs, setJoinedGomoSubs] = useState<GomoSub[]>([]);
  const [user, setUser] = useState<{ id: string } | null>(() =>
    authUser?.id ? { id: authUser.id } : null,
  );
  const [currentUserUsername, setCurrentUserUsername] = useState("");
  // Consumed by ProcessedContent to colour @-mentions of the current user inside
  // post text, but nothing computes it any more (nickname colours now come from
  // profile_customization, not from the legacy colour presets), so mentions fall
  // back to the theme's quote colour. Flagged rather than removed: dropping the
  // prop means touching ProcessedContent + every card that threads it through.
  const [currentUserColor, setCurrentUserColor] = useState("");
  const [showTerms, setShowTerms] = useState(false);
  // Ранее принятая версия документов (null — записи нет).
  const [acceptedTermsVersion, setAcceptedTermsVersion] = useState<string | null>(null);
  const [loading, setLoading] = useState(authLoading);
  // ── URL → view ────────────────────────────────────────────────────────────
  // Everything is path-driven:
  //   /                       feed
  //   /feed                   feed, explicitly
  //   /mine /history /favorites
  // Legacy ?section=&view= URLs are normalised below.
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const { pathname } = location;
  const createTopicHref = "/create";

  const explicitView: "feed" | "mine" | "history" | "favorites" | null =
    pathname === "/feed"
      ? "feed"
      : pathname === "/mine"
        ? "mine"
        : pathname === "/history"
          ? "history"
          : pathname === "/favorites"
            ? "favorites"
            : null;

  // Which view is actually on screen. The URL names the target; the previous
  // view stays visible until the new one reports ready (see usePendingView), so
  // switching never flashes a skeleton — the header's loading bar is the cue.
  const targetMode: MainView = explicitView ?? "feed";
  const initialMode: MainView = targetMode;
  const view = usePendingView<MainView>(targetMode, initialMode);
  const transitionStyle = useTransitionStyle();
  const navigate = useNavigate();

  // Legacy query URLs → path forms (old bookmarks and links).
  useEffect(() => {
    if (explicitView) return;

    // Sections were retired: old ?section= links land on the unified feed.
    if (searchParams.get("section")) {
      navigate("/feed", { replace: true });
      return;
    }

    const legacyView = searchParams.get("view");
    if (legacyView) {
      navigate(legacyView === "feed" ? "/feed" : `/${legacyView}`, { replace: true });
    }
  }, [explicitView, searchParams, navigate]);
  
  useSessionTime(user?.id);

  // The global auth query resolves before this page's profile customization and
  // terms checks. That's enough to select the private feed cache and render it;
  // those secondary requests continue without putting a loader in front of it.
  useEffect(() => {
    if (authLoading) return;
    setUser(authUser?.id ? { id: authUser.id } : null);
    setLoading(false);
  }, [authLoading, authUser?.id]);

  useEffect(() => {
    const checkAuth = async () => {
      try {
        const { data: { session } } = await api.auth.getSession();
        setUser(session?.user ?? null);

        if (session?.user) {
          const [profileData, termsRes] = await Promise.all([
            loadProfile(session.user.id),
            api.from("user_terms_acceptance").select("*").eq("user_id", session.user.id).maybeSingle(),
          ]);
          setCurrentUserUsername(profileData.username);

          // Запоминаем ранее принятую версию: по ней интерфейс поймёт, показать
          // ли «документы обновились» вместо первого знакомства.
          const accepted = (termsRes.data as { terms_version?: string } | null)?.terms_version ?? null;
          setAcceptedTermsVersion(accepted);
          if (accepted !== LEGAL_VERSIONS.terms) {
            setShowTerms(true);
          }
        }
      } catch (error) {
        // A stale/expired session makes the protected user_terms_acceptance
        // call 401 — never let that surface as an unhandled rejection (guest
        // browsing). The feed still renders; only the mod flag/terms dialog
        // are skipped for this visit.
        console.error('Error loading auth data:', error);
      } finally {
        setLoading(false);
      }
    };
    checkAuth();

    const { data: { subscription } } = api.auth.onAuthStateChange(
      (_event: unknown, session: { user: { id: string } | null } | null) => {
        setUser(session?.user ?? null);
      }
    );

    return () => subscription.unsubscribe();
  }, [loadProfile]);

  useEffect(() => {
    // The sidebar lists the g-subs this user joined. The subscriptions FEED that
    // used to load here (thread_subscriptions → threads + posts, behind the
    // «Рекомендации / Подписки» toggle) has been removed.
    const loadJoinedGomoSubs = async () => {
      if (!user?.id) {
        setJoinedGomoSubs([]);
        return;
      }

      const fromResult = api.from("gomosub_memberships");
      if (!fromResult) return;
      const { data: memberships } = await fromResult
        .select("board_id")
        .eq("user_id", user.id);
      const joinedBoardIds = (memberships ?? []).map((m: { board_id: string }) => m.board_id);

      const { data: joinedBoardsData } = joinedBoardIds.length
        ? await api
            .from("boards")
            .select("id, slug, name, description")
            .in("id", joinedBoardIds)
            .order("created_at", { ascending: false })
        : { data: [] as GomoSub[] };
      setJoinedGomoSubs((joinedBoardsData as GomoSub[]) ?? []);
    };

    loadJoinedGomoSubs();
  }, [user?.id]);

  const handleAcceptTerms = async () => {
    if (!user) return;

    // The backend accepts the write idempotently (ON CONFLICT upsert) and stores
    // the version, so a future document change can re-ask. Only close the dialog
    // on success — otherwise the user would be told they accepted while the row
    // was never stored and the dialog would re-appear.
    const { error } = await api
      .from("user_terms_acceptance")
      .insert({
        user_id: user.id,
        terms_version: LEGAL_VERSIONS.terms,
      });

    if (error) {
      toast.error("Не удалось сохранить согласие. Попробуй ещё раз.");
      return;
    }

    setAcceptedTermsVersion(LEGAL_VERSIONS.terms);
    setShowTerms(false);
    toast.success("Спасибо, согласие сохранено");
  };

  // «Позже» — просто закрываем. Чтение мы не блокируем, поэтому выход из
  // аккаунта здесь был бы наказанием за отложенное решение. Подтверждение
  // вернётся в следующей сессии.
  const handleDismissTerms = () => setShowTerms(false);

  if (loading) {
    return (
      <div className="bg-background min-h-screen">
        <div className="mx-auto w-full max-w-[1000px] px-4 pb-28 pt-5 sm:pt-7 lg:pb-8">
          <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_272px] lg:gap-8">
            <div className="min-w-0">
              {targetMode === "feed" ? (
                <>
                  {!storiesHidden && <StoriesRailSkeleton />}
                  <ThreadFeedSkeleton />
                </>
              ) : (
                <QuietLoading className="min-h-[45vh]" />
              )}
            </div>
            <div className="hidden lg:block lg:col-span-1" aria-hidden="true" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-background min-h-screen">
      <div className="mx-auto w-full max-w-[1000px] px-4 pb-28 pt-5 sm:pt-7 lg:pb-8">
        <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_272px] lg:gap-8">
          {/* Main Feed — recommendations only: the «Рекомендации / Подписки»
              toggle and the subscriptions view behind it were removed. */}
          <div
            className="min-w-0"
          >
            {/* The feed is mounted only for feed-ish views — on a раздел path it
                is not fetched at all. During the feed→раздел transition it stays
                mounted (hidden by shownMode) until the section reports ready. */}
            {/* Feed. Mounted when it is the target or still the shown view, so
                returning to it never fetches while a раздел is on screen. It
                stays hidden until it reports ready, so the previous view
                remains visible instead of a skeleton. */}
            {view.isRendered("feed") && (
              <PendingViewEnter shown={view.isShown("feed")}>
                {/* Stories rail: only on the feed itself, above the posts. */}
                {view.isShown("feed") && <StoriesRail />}
                <ThreadFeed
                  key={user?.id ?? "anon"}
                  currentUserId={user?.id}
                  currentUsername={currentUserUsername}
                  currentUserColor={currentUserColor}
                  animateEntrance={transitionStyle !== "none"}
                  onReady={view.readyFor("feed")}
                />
              </PendingViewEnter>
            )}
            {view.isRendered("mine") && (
              <PendingViewEnter shown={view.isShown("mine")}>
                <MyPosts
                  currentUserId={user?.id ?? null}
                  currentUsername={currentUserUsername}
                  currentUserColor={currentUserColor}
                  onReady={view.readyFor("mine")}
                />
              </PendingViewEnter>
            )}
            {view.isRendered("history") && (
              <PendingViewEnter shown={view.isShown("history")}>
                <HistoryView
                  currentUserId={user?.id ?? null}
                  currentUsername={currentUserUsername}
                  currentUserColor={currentUserColor}
                  onReady={view.readyFor("history")}
                />
              </PendingViewEnter>
            )}
            {view.isRendered("favorites") && (
              <PendingViewEnter shown={view.isShown("favorites")}>
                <FavoritesView
                  currentUserId={user?.id ?? null}
                  currentUsername={currentUserUsername}
                  currentUserColor={currentUserColor}
                  onReady={view.readyFor("favorites")}
                />
              </PendingViewEnter>
            )}
          </div>

          {/* Sidebar — one quiet column of panels that scrolls with the feed
              until it sticks. Navigation, g-sub shortcuts and subscriptions
              share a single surface; only «Разделы» gets its own, because the
              list is long and collapsible. */}
          <div className="hidden lg:sticky lg:top-[76px] lg:block lg:self-start">
            <div className="space-y-4">
              {/* Create topic — a compact accent pill, deliberately separate
                  from the neutral sidebar panels. */}
              <Spotlight
                className="block w-fit"
                overlayClassName="rounded-full"
                color="oklch(var(--primary-foreground) / 0.35)"
              >
                <PrefetchLink
                  to={createTopicHref}
                  state={{ backgroundLocation: location }}
                  className="inline-flex w-fit items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-[13px] font-semibold text-primary-foreground shadow-md shadow-primary/30 transition-transform duration-150 hover:scale-[1.03] active:scale-95"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Создать тему
                </PrefetchLink>
              </Spotlight>

              {/* Primary nav. Feed clears any section filter; the other items
                  are still UI-only. */}
              <nav className="overflow-clip rounded-[var(--card-radius)] border border-border/70 bg-surface p-1.5">
                {([
                  { key: "feed", label: "Feed", icon: Home, active: targetMode === "feed" },
                  { key: "mine", label: "Мои записи", icon: FileText, active: targetMode === "mine" },
                  { key: "history", label: "История", icon: History, active: targetMode === "history" },
                  { key: "favorites", label: "Избранное", icon: Bookmark, active: targetMode === "favorites" },
                ] as const).map(({ key, label, icon: Icon, active }) => (
                  <Spotlight key={key} className="block">
                    <button
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => navigate(key === "feed" ? "/feed" : `/${key}`)}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors ${
                        active
                          ? "bg-primary/10 font-semibold text-primary"
                          : "text-foreground/80 hover:bg-muted/60 hover:text-foreground"
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0 text-muted-foreground/40" />
                      {label}
                    </button>
                  </Spotlight>
                ))}

                <div className="mx-2.5 my-2 border-t border-border/50" />

                <Spotlight className="block">
                  <button
                    type="button"
                    onClick={() => navigate("/g")}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-foreground/80 transition-colors hover:bg-muted/60 hover:text-foreground"
                  >
                    <Users className="h-4 w-4 shrink-0 text-muted-foreground/40" />
                    G-сабы
                    <ChevronRight className="ml-auto h-4 w-4 shrink-0 text-muted-foreground/50" />
                  </button>
                </Spotlight>

                <div className="mx-2.5 my-2 border-t border-border/50" />

                <div className="px-2.5 pb-0.5 pt-1">
                  <h3 className="mb-1.5 text-[12px] font-semibold text-muted-foreground">Подписки</h3>
                  {joinedGomoSubs.length === 0 ? (
                    <p className="py-1 text-[13px] text-muted-foreground/80">Пока нет подписок</p>
                  ) : (
                    joinedGomoSubs.map((sub) => (
                      <Spotlight key={sub.id} className="block">
                        <PrefetchLink
                          to={`/g/${sub.slug}`}
                          className="flex items-center gap-2 rounded-md py-1.5 transition-colors hover:bg-muted/60"
                        >
                          <Hash className="h-3.5 w-3.5 shrink-0 text-muted-foreground/50" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-medium leading-5 text-primary">g/{sub.slug}</span>
                            <span className="block truncate text-[11px] leading-4 text-muted-foreground">{sub.name}</span>
                          </span>
                        </PrefetchLink>
                      </Spotlight>
                    ))
                  )}
                </div>
              </nav>

              {/* Mr. рандомность — random thread / post / profile / comment / g-sub */}
              <MrRandom />

              {/* Moderation entry point — helpers, moderators and admins only. */}
              <ModerationNavCard />
            </div>
          </div>

          </div>
        </div>

      {/* Mobile-first «+» for the feed — same look/animation as the profile
          wall button, but it opens the topic composer. */}
      {view.isShown("feed") && (
        <CreateFab
          onClick={() => navigate(createTopicHref, { state: { backgroundLocation: location } })}
          label="Создать тему"
        />
      )}

      <LegalConsentGate
        open={showTerms}
        version={LEGAL_VERSIONS.terms}
        previousVersion={acceptedTermsVersion}
        onAccept={handleAcceptTerms}
        onDismiss={handleDismissTerms}
      />
    </div>
  );
};

export default Index;
