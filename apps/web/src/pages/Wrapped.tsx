import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { toast } from "sonner";
import {
  ArrowUp,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  Flame,
  Gift,
  Heart,
  Lock,
  MessageCircle,
  PenLine,
  Star,
  Trophy,
  Users,
  X,
} from "lucide-react";

import { apiClient } from "@/integrations/api/client";
import { useAuth } from "@/hooks/useAuth";
import { useStoriesStore } from "@/stores/storiesStore";
import { Gomo6Mark } from "@/components/Gomo6Mark";
import { CurrencyIcon } from "@/components/CurrencyIcon";
import { BadgeFace } from "@/components/profile/BadgeFace";
import { StoryPrivacyPicker } from "@/components/stories/StoryPrivacyPicker";
import { Button } from "@/components/ui/button";
import type { CreateStoryInput, StoryPrivacy } from "@/types/stories";
import {
  buildWrappedStoryStyle,
  buildWrappedStoryText,
  wrappedAchievementToTrophy,
  type WrappedPost,
  type WrappedStats,
} from "@/utils/wrapped";
import { formatOwnerShare, trophyName } from "@/utils/trophies";
import "./wrapped.css";

const SLIDE_COUNT = 6;

function WrappedPostCard({
  variant,
  post,
  fmt,
}: {
  variant: "viewed" | "upvoted";
  post?: WrappedPost | null;
  fmt: (value: number) => string;
}) {
  const { t } = useTranslation();
  const isViewed = variant === "viewed";
  const Icon = isViewed ? Eye : ArrowUp;
  const role = isViewed ? t("wrapped.mostViewedPost") : t("wrapped.mostUpvotedPost");
  const metricLabel = isViewed ? t("wrapped.postViews") : t("wrapped.postUpvotes");

  if (!post) {
    return (
      <div className="wrapped-post-card wrapped-post-card--empty">
        <div className="wrapped-post-head">
          <span className="wrapped-post-role">
            <Icon className="h-4 w-4" />
            {role}
          </span>
        </div>
        <p className="wrapped-post-empty">{t("wrapped.noPost")}</p>
      </div>
    );
  }

  const metric = isViewed ? post.views : post.upvotes;
  return (
    <Link to={post.href} className="wrapped-post-card">
      <div className="wrapped-post-head">
        <span className="wrapped-post-role">
          <Icon className="h-4 w-4" />
          {role}
        </span>
        <span className="wrapped-post-kind">
          {post.kind === "thread" ? t("wrapped.kindThread") : t("wrapped.kindWallPost")}
        </span>
      </div>
      <div className="wrapped-post-body">
        <strong className="wrapped-post-title">
          {post.title || t("wrapped.untitledPost")}
        </strong>
        {post.excerpt ? <p className="wrapped-post-excerpt">{post.excerpt}</p> : null}
      </div>
      <div className="wrapped-post-metric">
        <span className="wrapped-post-metric-value">{fmt(metric)}</span>
        <span className="wrapped-post-metric-label">{metricLabel}</span>
      </div>
    </Link>
  );
}

/**
 * Full-screen Gomo Wrapped year review (`/wrapped`).
 *
 * Rendered through a portal as a full-viewport experience built from the
 * active theme tokens (background/card/primary/border), matching the app's
 * cards, pills and typography. The endpoint is owner-only; E2E chat/Notes
 * content is excluded by design. Publishing is explicit on the last slide.
 */
export default function Wrapped() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const reduceMotion = useReducedMotion();

  const nowYear = new Date().getFullYear();
  const paramYear = Number(searchParams.get("year"));
  const year =
    Number.isInteger(paramYear) && paramYear >= 2000 && paramYear <= nowYear
      ? paramYear
      : nowYear;

  const [stats, setStats] = useState<WrappedStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [[slide, direction], setSlideState] = useState<[number, number]>([0, 0]);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const publish = useStoriesStore((s) => s.publish);
  const publishing = useStoriesStore((s) => s.publishing);
  const openViewer = useStoriesStore((s) => s.openViewer);
  const [privacy, setPrivacy] = useState<StoryPrivacy>("friends");
  const [publishedStoryId, setPublishedStoryId] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);

  const numberLocale = i18n.language === "en" ? "en-US" : "ru-RU";
  const fmt = useCallback(
    (value: number) => new Intl.NumberFormat(numberLocale).format(value),
    [numberLocale],
  );

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await apiClient.rawRequest<WrappedStats>(
        `/api/v1/wrapped?year=${encodeURIComponent(String(year))}`,
      );
      setStats((resp.data as unknown as WrappedStats) ?? null);
    } catch (err) {
      setError((err as Error)?.message || t("wrapped.loadError"));
    } finally {
      setLoading(false);
    }
  }, [t, year]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement) {
        const tag = event.target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || event.target.isContentEditable) return;
      }
      if (event.key === "ArrowRight") {
        setSlideState(([cur]) => [Math.min(SLIDE_COUNT - 1, cur + 1), 1]);
      } else if (event.key === "ArrowLeft") {
        setSlideState(([cur]) => [Math.max(0, cur - 1), -1]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const goTo = useCallback((next: number) => {
    setSlideState(([cur]) => {
      const clamped = Math.max(0, Math.min(SLIDE_COUNT - 1, next));
      if (clamped === cur) return [cur, 0];
      return [clamped, clamped > cur ? 1 : -1];
    });
  }, []);

  const handleTouchStart = (event: React.TouchEvent) => {
    const touch = event.touches[0];
    if (touch) touchStartRef.current = { x: touch.clientX, y: touch.clientY };
  };

  const handleTouchEnd = (event: React.TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy)) return;
    if (dx < 0) goTo(slide + 1);
    else goTo(slide - 1);
  };

  const storyText = useMemo(
    () => (stats ? buildWrappedStoryText(stats, t) : ""),
    [stats, t],
  );

  const handlePublish = async () => {
    if (!stats || !user?.id) return;
    setPublishError(null);
    const input: CreateStoryInput = {
      owner_type: "user",
      kind: "text",
      text: storyText,
      text_style: buildWrappedStoryStyle(stats.year),
      privacy,
    };
    try {
      const story = await publish(input, {
        ownerType: "user",
        ownerId: user.id,
        ownerName: user.username || "",
      });
      setPublishedStoryId(story.id);
      toast.success(t("wrapped.published"));
      openViewer({
        ownerType: "user",
        ownerId: user.id,
        ownerName: user.username || "",
        storyId: story.id,
        origin: "wrapped",
      });
    } catch (err) {
      const message = (err as Error)?.message || t("wrapped.publishError");
      setPublishError(message);
      toast.error(t("wrapped.publishError"));
    }
  };

  const profileHref = user?.id ? `/profile/${user.id}` : "/feed";

  const stateHeader = (
    <header className="wrapped-top">
      <Link to={profileHref} className="wrapped-brand">
        <Gomo6Mark className="wrapped-brand-mark" />
        <span className="wrapped-brand-title">{t("wrapped.title")}</span>
      </Link>
      <Link to={profileHref} className="wrapped-close" aria-label={t("wrapped.close")}>
        <X className="h-3.5 w-3.5" />
        <span>{t("wrapped.close")}</span>
      </Link>
    </header>
  );

  if (loading && !stats) {
    return createPortal(
      <div className="wrapped-state" role="status" aria-live="polite">
        {stateHeader}
        <div className="wrapped-state-body">
          <div className="wrapped-state-orbit">
            <Gomo6Mark />
          </div>
          <h1 className="wrapped-state-title">{t("wrapped.loading")}</h1>
          <div className="wrapped-skeleton" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        </div>
      </div>,
      document.body,
    );
  }

  if (!stats) {
    return createPortal(
      <div className="wrapped-state">
        {stateHeader}
        <div className="wrapped-state-body">
          <div className="wrapped-state-orbit">
            <Gomo6Mark />
          </div>
          <h1 className="wrapped-state-title">{t("wrapped.loadError")}</h1>
          <p className="wrapped-state-copy">{error || t("wrapped.coverSubtitle")}</p>
          <Button type="button" onClick={() => void load()}>
            {t("wrapped.retry")}
          </Button>
        </div>
      </div>,
      document.body,
    );
  }

  const slideMotion = {
    enter: (dir: number) => ({
      x: reduceMotion ? 0 : dir >= 0 ? "100%" : "-100%",
      opacity: reduceMotion ? 0 : 1,
    }),
    center: {
      x: 0,
      opacity: 1,
      transition: {
        x: { duration: reduceMotion ? 0 : 0.42, ease: [0.16, 1, 0.3, 1] as [number, number, number, number] },
        opacity: { duration: reduceMotion ? 0 : 0.18 },
      },
    },
    exit: (dir: number) => ({
      x: reduceMotion ? 0 : dir >= 0 ? "-100%" : "100%",
      opacity: reduceMotion ? 0 : 1,
      transition: {
        x: { duration: reduceMotion ? 0 : 0.32, ease: [0.4, 0, 1, 1] as [number, number, number, number] },
      },
    }),
  };

  const renderSlide = (index: number) => {
    if (index === 0) {
      return (
        <div className="wrapped-cover">
          <div className="wrapped-cover-copy">
            <h1
              className="wrapped-cover-title"
              aria-label={t("wrapped.coverAria", { year: stats.year })}
            >
              {t("wrapped.coverTitle")}{" "}
              <span className="wrapped-cover-g6">{t("wrapped.coverBrand")}</span>
            </h1>
            <Button
              type="button"
              onClick={() => goTo(1)}
              className="h-12 gap-2 rounded-full px-7 text-sm font-semibold"
            >
              {t("wrapped.start")}
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      );
    }

    if (index === 1) {
      return (
        <div className="wrapped-slide-inner">
          <h2 className="wrapped-slide-title">{t("wrapped.contentTitle")}</h2>
          <div className="wrapped-content-layout">
            <div className="wrapped-hero-stat">
              <span className="wrapped-hero-number">{fmt(stats.posts)}</span>
              <span className="wrapped-hero-label">{t("wrapped.posts")}</span>
            </div>
            <div className="wrapped-content-stats">
              <div className="wrapped-stat-tile wrapped-stat-tile--threads">
                <span className="wrapped-stat-tile-label">
                  <FileText className="h-4 w-4" />
                  {t("wrapped.threads")}
                </span>
                <strong className="wrapped-stat-tile-value">{fmt(stats.threads)}</strong>
              </div>
              <div className="wrapped-stat-tile wrapped-stat-tile--wall">
                <span className="wrapped-stat-tile-label">
                  <PenLine className="h-4 w-4" />
                  {t("wrapped.wallPosts")}
                </span>
                <strong className="wrapped-stat-tile-value">{fmt(stats.wall_posts)}</strong>
              </div>
              <div className="wrapped-stat-tile wrapped-stat-tile--comments">
                <span className="wrapped-stat-tile-label">
                  <MessageCircle className="h-4 w-4" />
                  {t("wrapped.comments")}
                </span>
                <strong className="wrapped-stat-tile-value">{fmt(stats.comments)}</strong>
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (index === 2) {
      const boardLabel = stats.top_board_slug
        ? `g/${stats.top_board_slug}`
        : t("wrapped.noTopBoard");
      return (
        <div className="wrapped-slide-inner">
          <h2 className="wrapped-slide-title">{t("wrapped.responseTitle")}</h2>
          <div className="wrapped-response-layout">
            <div className="wrapped-feature-card">
              <span className="wrapped-feature-icon">
                <Heart className="h-5 w-5" />
              </span>
              <span className="wrapped-feature-number">{fmt(stats.likes_received)}</span>
              <span className="wrapped-feature-label">{t("wrapped.likesReceived")}</span>
            </div>
            <div className="wrapped-mini-grid">
              <div className="wrapped-mini-card">
                <Heart className="h-4 w-4" />
                <strong className="wrapped-mini-value">{fmt(stats.likes_given)}</strong>
                <span className="wrapped-mini-label">{t("wrapped.likesGiven")}</span>
              </div>
              <div className="wrapped-mini-card">
                <CalendarDays className="h-4 w-4" />
                <strong className="wrapped-mini-value">{fmt(stats.active_days)}</strong>
                <span className="wrapped-mini-label">{t("wrapped.activeDays")}</span>
              </div>
              <div className="wrapped-mini-card">
                <Flame className="h-4 w-4" />
                <strong className="wrapped-mini-value">{fmt(stats.best_streak)}</strong>
                <span className="wrapped-mini-label">{t("wrapped.bestStreak")}</span>
              </div>
              <div className="wrapped-mini-card wrapped-mini-card--wide">
                <Star className="h-4 w-4" />
                <strong className="wrapped-mini-value is-text">{boardLabel}</strong>
                <span className="wrapped-mini-label">
                  {stats.top_board_slug
                    ? `${stats.top_board_name || t("wrapped.topBoard")}${
                        stats.top_board_threads > 0
                          ? ` · ${t("wrapped.topBoardThreads", { count: stats.top_board_threads })}`
                          : ""
                      }`
                    : t("wrapped.topBoard")}
                </span>
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (index === 3) {
      const rarest = stats.rarest_achievement ?? null;
      const rarestTrophy = rarest ? wrappedAchievementToTrophy(rarest) : null;
      const rarestName = rarestTrophy ? trophyName(t, rarestTrophy) : null;
      const shareLabel = rarestTrophy
        ? formatOwnerShare(rarestTrophy.ownerShare, numberLocale)
        : null;
      const tierLabel = rarestTrophy ? t(`quests.rarity.${rarestTrophy.tier}`) : null;
      const rarestMeta = [tierLabel, shareLabel ? t("profile.badgeRarity", { percent: shareLabel }) : null]
        .filter(Boolean)
        .join(" · ");

      return (
        <div className="wrapped-slide-inner">
          <h2 className="wrapped-slide-title">{t("wrapped.highlightsTitle")}</h2>
          <div className="wrapped-highlights-layout">
            <div className="wrapped-top-posts">
              <WrappedPostCard variant="viewed" post={stats.most_viewed_post} fmt={fmt} />
              <WrappedPostCard variant="upvoted" post={stats.most_upvoted_post} fmt={fmt} />
            </div>
            <div className="wrapped-achievements-card">
              <div className="wrapped-achievements-count-row">
                <span className="wrapped-achievements-icon">
                  <Trophy className="h-5 w-5" />
                </span>
                <div className="wrapped-achievements-count-copy">
                  <strong className="wrapped-achievements-count">
                    {fmt(stats.achievements_earned ?? 0)}
                  </strong>
                  <span className="wrapped-achievements-label">
                    {t("wrapped.achievementsEarned")}
                  </span>
                </div>
              </div>
              <div className="wrapped-rarest">
                <span className="wrapped-rarest-eyebrow">{t("wrapped.rarestAchievement")}</span>
                {rarestTrophy && rarestName ? (
                  <div className="wrapped-rarest-row">
                    <BadgeFace
                      trophy={rarestTrophy}
                      size="featured"
                      className="wrapped-rarest-badge"
                    />
                    <div className="wrapped-rarest-copy">
                      <strong className="wrapped-rarest-name">{rarestName}</strong>
                      {rarestMeta ? (
                        <span className="wrapped-rarest-meta">{rarestMeta}</span>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  <p className="wrapped-rarest-empty">{t("wrapped.noAchievementsYet")}</p>
                )}
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (index === 4) {
      return (
        <div className="wrapped-slide-inner">
          <h2 className="wrapped-slide-title">{t("wrapped.socialTitle")}</h2>
          <div className="wrapped-social-layout">
            <div className="wrapped-social-card wrapped-social-card--drops">
              <div className="wrapped-card-head">
                <CurrencyIcon kind="drops" className="h-5 w-5" />
                <h3>{t("wrapped.dropsTitle")}</h3>
              </div>
              <div className="wrapped-drops-grid">
                <div className="wrapped-drops-stat">
                  <strong className="wrapped-drops-number is-primary">
                    {fmt(stats.drops_earned)}
                  </strong>
                  <span className="wrapped-drops-label">{t("wrapped.dropsEarned")}</span>
                </div>
                <div className="wrapped-drops-stat">
                  <strong className="wrapped-drops-number">{fmt(stats.drops_spent)}</strong>
                  <span className="wrapped-drops-label">{t("wrapped.dropsSpent")}</span>
                </div>
              </div>
              <p className="wrapped-note">{t("wrapped.dropsNote")}</p>
            </div>
            <div className="wrapped-social-card">
              <div className="wrapped-card-head">
                <Users className="h-5 w-5" />
                <h3>{t("wrapped.peopleTitle")}</h3>
              </div>
              <div className="wrapped-people-rows">
                <div className="wrapped-people-row">
                  <span className="wrapped-people-label">
                    <Users className="h-4 w-4" />
                    {t("wrapped.friends")}
                  </span>
                  <strong className="wrapped-people-value">{fmt(stats.friends_made)}</strong>
                </div>
                <div className="wrapped-people-row">
                  <span className="wrapped-people-label">
                    <Gift className="h-4 w-4" />
                    {t("wrapped.giftsReceived")}
                  </span>
                  <strong className="wrapped-people-value">{fmt(stats.gifts_received)}</strong>
                </div>
                <div className="wrapped-people-row">
                  <span className="wrapped-people-label">
                    <Gift className="h-4 w-4" />
                    {t("wrapped.giftsSent")}
                  </span>
                  <strong className="wrapped-people-value">{fmt(stats.gifts_sent)}</strong>
                </div>
              </div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="wrapped-final-layout">
        <div className="wrapped-final-copy">
          <h2 className="wrapped-final-title">{t("wrapped.finalTitle")}</h2>
          <p className="wrapped-final-sub">{t("wrapped.finalSubtitle")}</p>

          <div className="wrapped-publish-card">
            <div>
              <div className="wrapped-field-label">{t("wrapped.privacyLabel")}</div>
              <StoryPrivacyPicker value={privacy} onChange={setPrivacy} disabled={publishing} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                onClick={() => void handlePublish()}
                disabled={publishing || !user}
                className="h-11 gap-2 rounded-full px-6 text-sm font-semibold"
              >
                {publishing ? t("wrapped.publishing") : t("wrapped.publish")}
              </Button>
              {publishedStoryId && user?.id && (
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 rounded-full px-5 text-sm"
                  onClick={() =>
                    openViewer({
                      ownerType: "user",
                      ownerId: user.id,
                      ownerName: user.username || "",
                      storyId: publishedStoryId,
                      origin: "wrapped",
                    })
                  }
                >
                  {t("wrapped.openStory")}
                </Button>
              )}
            </div>
            {publishError && <p className="wrapped-publish-error">{publishError}</p>}
          </div>

          <p className="wrapped-footnote">
            <Lock className="h-3.5 w-3.5" />
            <span>{t("wrapped.privacyNote")}</span>
          </p>
        </div>
      </div>
    );
  };

  return createPortal(
    <div className="wrapped-screen">
      <header className="wrapped-top">
        <Link to={profileHref} className="wrapped-brand">
          <Gomo6Mark className="wrapped-brand-mark" />
          <span className="wrapped-brand-title">{t("wrapped.title")}</span>
          <span className="wrapped-brand-year">{stats.year}</span>
        </Link>
        <div className="wrapped-top-right">
          {user?.username && <span className="wrapped-user">@{user.username}</span>}
          <Link to={profileHref} className="wrapped-close" aria-label={t("wrapped.close")}>
            <X className="h-3.5 w-3.5" />
            <span>{t("wrapped.close")}</span>
          </Link>
        </div>
      </header>

      <main
        className="wrapped-stage"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        <AnimatePresence mode="wait" custom={direction} initial={false}>
          <motion.section
            key={slide}
            custom={direction}
            variants={slideMotion}
            initial="enter"
            animate="center"
            exit="exit"
            className="wrapped-slide"
            aria-roledescription="slide"
            aria-label={t("wrapped.slideOf", { current: slide + 1, total: SLIDE_COUNT })}
          >
            {renderSlide(slide)}
          </motion.section>
        </AnimatePresence>
      </main>

      <footer className="wrapped-nav">
        <button
          type="button"
          className="wrapped-nav-icon"
          onClick={() => goTo(slide - 1)}
          disabled={slide === 0}
          aria-label={t("wrapped.prev")}
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <div className="wrapped-progress">
          {Array.from({ length: SLIDE_COUNT }, (_, i) => (
            <button
              key={i}
              type="button"
              className="wrapped-progress-seg"
              onClick={() => goTo(i)}
              aria-label={t("wrapped.slideOf", { current: i + 1, total: SLIDE_COUNT })}
              aria-current={i === slide ? "step" : undefined}
            />
          ))}
        </div>
        <span className="wrapped-counter">
          {String(slide + 1).padStart(2, "0")} / {String(SLIDE_COUNT).padStart(2, "0")}
        </span>
        <button
          type="button"
          className="wrapped-nav-icon"
          onClick={() => goTo(slide + 1)}
          disabled={slide === SLIDE_COUNT - 1}
          aria-label={t("wrapped.next")}
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </footer>
    </div>,
    document.body,
  );
}
