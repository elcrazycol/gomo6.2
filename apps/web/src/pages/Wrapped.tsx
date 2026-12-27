import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Flame,
  Gift,
  Heart,
  Loader2,
  Lock,
  MessageCircle,
  Share2,
  Sparkles,
  Star,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { apiClient } from "@/integrations/api/client";
import { useAuth } from "@/hooks/useAuth";
import { useStoriesStore } from "@/stores/storiesStore";
import { StoryPrivacyPicker } from "@/components/stories/StoryPrivacyPicker";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { CreateStoryInput, StoryPrivacy } from "@/types/stories";
import {
  buildWrappedStoryStyle,
  buildWrappedStoryText,
  type WrappedStats,
} from "@/utils/wrapped";

const SLIDE_BACKGROUNDS = [
  "bg-[radial-gradient(circle_at_20%_10%,rgba(168,85,247,0.55),transparent_45%),radial-gradient(circle_at_85%_85%,rgba(236,72,153,0.4),transparent_45%),linear-gradient(135deg,#190f33,#31145b_55%,#0b1020)]",
  "bg-[radial-gradient(circle_at_85%_10%,rgba(34,211,238,0.45),transparent_45%),radial-gradient(circle_at_15%_90%,rgba(16,185,129,0.35),transparent_45%),linear-gradient(135deg,#06232f,#0b4f5f_55%,#07121a)]",
  "bg-[radial-gradient(circle_at_15%_15%,rgba(244,114,182,0.5),transparent_45%),radial-gradient(circle_at_90%_80%,rgba(251,146,60,0.35),transparent_45%),linear-gradient(135deg,#2b0c33,#5a1a54_55%,#150a22)]",
  "bg-[radial-gradient(circle_at_80%_15%,rgba(250,204,21,0.38),transparent_45%),radial-gradient(circle_at_15%_85%,rgba(52,211,153,0.4),transparent_45%),linear-gradient(135deg,#08231f,#1b5e4a_55%,#07120f)]",
  "bg-[radial-gradient(circle_at_20%_15%,rgba(129,140,248,0.55),transparent_45%),radial-gradient(circle_at_85%_85%,rgba(217,70,239,0.45),transparent_45%),linear-gradient(135deg,#1a1038,#5b21b6_55%,#0b1020)]",
] as const;

const SLIDE_COUNT = SLIDE_BACKGROUNDS.length;

interface MetricCardProps {
  label: string;
  value: string | number;
  icon?: React.ReactNode;
  hint?: string;
  className?: string;
}

function MetricCard({ label, value, icon, hint, className }: MetricCardProps) {
  return (
    <div
      className={cn(
        "rounded-2xl border border-white/12 bg-white/[0.07] px-4 py-3.5 backdrop-blur-sm",
        className,
      )}
    >
      <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-white/60">
        {icon}
        <span>{label}</span>
      </div>
      <div className="mt-1.5 text-2xl font-black leading-none tabular-nums text-white sm:text-3xl">
        {value}
      </div>
      {hint && <div className="mt-1.5 text-[11px] text-white/55">{hint}</div>}
    </div>
  );
}

function WrappedStoryBadge({ year }: { year: number }) {
  return (
    <div className="relative flex h-28 w-28 items-center justify-center rounded-full border border-white/20 bg-white/[0.06] shadow-[0_0_60px_rgba(168,85,247,0.45)]">
      <div className="absolute inset-2 rounded-full border border-dashed border-white/15" />
      <div className="text-center">
        <div className="text-[10px] font-bold uppercase tracking-[0.28em] text-white/60">gomo6</div>
        <div className="mt-0.5 text-2xl font-black leading-none text-white">Wrapped</div>
        <div className="mt-1 text-xs font-semibold text-white/75">{year}</div>
      </div>
    </div>
  );
}

/**
 * Interactive Gomo Wrapped year review (`/wrapped`).
 *
 * The data endpoint is owner-only (`GET /api/v1/wrapped`) and contains no
 * private-message counts (E2E chats/Notes are excluded by design). Publishing
 * is an explicit action on the final slide, with a privacy picker; the story is
 * a normal text story with a dedicated `wrapped` layout in StoryViewer.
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

  // Keyboard arrows switch slides; touch swipe works on phones.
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

  const slideMotion = {
    enter: (dir: number) => ({
      opacity: 0,
      x: reduceMotion ? 0 : dir >= 0 ? 44 : -44,
      scale: reduceMotion ? 1 : 0.98,
    }),
    center: {
      opacity: 1,
      x: 0,
      scale: 1,
      transition: { duration: reduceMotion ? 0 : 0.34, ease: [0.22, 1, 0.36, 1] as [number, number, number, number] },
    },
    exit: (dir: number) => ({
      opacity: 0,
      x: reduceMotion ? 0 : dir >= 0 ? -44 : 44,
      scale: reduceMotion ? 1 : 0.98,
      transition: { duration: reduceMotion ? 0 : 0.18, ease: [0.4, 0, 1, 1] as [number, number, number, number] },
    }),
  };

  const renderSlide = (index: number) => {
    if (!stats) return null;
    const progressPct =
      stats.posts > 0 && stats.wall_posts > 0
        ? Math.round((stats.wall_posts / stats.posts) * 100)
        : 0;

    if (index === 0) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center text-center">
          <WrappedStoryBadge year={stats.year} />
          <p className="mt-7 text-[11px] font-bold uppercase tracking-[0.32em] text-white/60">
            {t("wrapped.introEyebrow")}
          </p>
          <h1 className="mt-2 text-4xl font-black leading-tight tracking-tight text-white sm:text-5xl">
            {t("wrapped.introTitle", { year: stats.year })}
          </h1>
          <p className="mt-3 max-w-sm text-sm leading-relaxed text-white/70">
            {t("wrapped.introSubtitle")}
          </p>
          <Button
            type="button"
            onClick={() => goTo(1)}
            className="mt-8 h-11 gap-2 rounded-full bg-white px-6 text-sm font-semibold text-black hover:bg-white/90"
          >
            <Sparkles className="h-4 w-4" />
            {t("wrapped.start")}
          </Button>
        </div>
      );
    }

    if (index === 1) {
      return (
        <div className="flex flex-1 flex-col">
          <p className="text-[11px] font-bold uppercase tracking-[0.28em] text-white/55">
            {t("wrapped.contentEyebrow")}
          </p>
          <h2 className="mt-1.5 text-2xl font-black leading-tight text-white sm:text-3xl">
            {t("wrapped.contentTitle")}
          </h2>
          <div className="mt-5 grid grid-cols-2 gap-2.5">
            <MetricCard
              label={t("wrapped.posts")}
              value={fmt(stats.posts)}
              icon={<MessageCircle className="h-3.5 w-3.5" />}
              className="col-span-2 border-white/20 bg-white/[0.1]"
            />
            <MetricCard
              label={t("wrapped.threads")}
              value={fmt(stats.threads)}
              icon={<Sparkles className="h-3.5 w-3.5" />}
            />
            <MetricCard
              label={t("wrapped.wallPosts")}
              value={fmt(stats.wall_posts)}
              icon={<Share2 className="h-3.5 w-3.5" />}
            />
            <MetricCard
              label={t("wrapped.comments")}
              value={fmt(stats.comments)}
              icon={<MessageCircle className="h-3.5 w-3.5" />}
            />
            <MetricCard
              label={t("wrapped.postsLabel")}
              value={fmt(stats.thread_replies)}
            />
            <MetricCard
              label={t("wrapped.wallCommentsLabel")}
              value={fmt(stats.wall_comments)}
            />
          </div>
          {stats.posts > 0 && (
            <div className="mt-5 rounded-2xl border border-white/10 bg-black/15 px-4 py-3">
              <div className="flex items-center justify-between text-[11px] text-white/60">
                <span>{t("wrapped.threads")}</span>
                <span>{t("wrapped.wallPosts")}</span>
              </div>
              <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-white/10">
                <span
                  className="h-full rounded-full bg-cyan-300"
                  style={{ width: `${100 - progressPct}%` }}
                />
                <span
                  className="h-full rounded-full bg-emerald-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}
        </div>
      );
    }

    if (index === 2) {
      return (
        <div className="flex flex-1 flex-col">
          <p className="text-[11px] font-bold uppercase tracking-[0.28em] text-white/55">
            {t("wrapped.likesEyebrow")}
          </p>
          <h2 className="mt-1.5 text-2xl font-black leading-tight text-white sm:text-3xl">
            {t("wrapped.likesTitle")}
          </h2>
          <div className="mt-5 grid grid-cols-2 gap-2.5">
            <MetricCard
              label={t("wrapped.likesReceived")}
              value={fmt(stats.likes_received)}
              icon={<Heart className="h-3.5 w-3.5 text-pink-300" />}
            />
            <MetricCard
              label={t("wrapped.likesGiven")}
              value={fmt(stats.likes_given)}
              icon={<Heart className="h-3.5 w-3.5 text-pink-200" />}
            />
          </div>

          <p className="mt-7 text-[11px] font-bold uppercase tracking-[0.28em] text-white/55">
            {t("wrapped.rhythmEyebrow")}
          </p>
          <div className="mt-2 grid grid-cols-2 gap-2.5">
            <MetricCard
              label={t("wrapped.activeDays")}
              value={fmt(stats.active_days)}
              icon={<Star className="h-3.5 w-3.5 text-amber-300" />}
            />
            <MetricCard
              label={t("wrapped.bestStreak")}
              value={fmt(stats.best_streak)}
              icon={<Flame className="h-3.5 w-3.5 text-orange-300" />}
            />
            <MetricCard
              className="col-span-2"
              label={t("wrapped.topBoard")}
              value={
                stats.top_board_slug
                  ? `g/${stats.top_board_slug}`
                  : t("wrapped.noTopBoard")
              }
              hint={
                stats.top_board_slug
                  ? `${stats.top_board_name || stats.top_board_slug}${
                      stats.top_board_threads > 0
                        ? ` · ${t("wrapped.topBoardThreads", { count: stats.top_board_threads })}`
                        : ""
                    }`
                  : undefined
              }
            />
          </div>
        </div>
      );
    }

    if (index === 3) {
      return (
        <div className="flex flex-1 flex-col">
          <p className="text-[11px] font-bold uppercase tracking-[0.28em] text-white/55">
            {t("wrapped.socialEyebrow")}
          </p>
          <h2 className="mt-1.5 text-2xl font-black leading-tight text-white sm:text-3xl">
            {t("wrapped.socialTitle")}
          </h2>
          <div className="mt-5 grid grid-cols-2 gap-2.5">
            <MetricCard
              label={t("wrapped.friends")}
              value={fmt(stats.friends_made)}
              icon={<Users className="h-3.5 w-3.5 text-emerald-300" />}
            />
            <MetricCard
              label={t("wrapped.dropsEarned")}
              value={fmt(stats.drops_earned)}
              icon={<Sparkles className="h-3.5 w-3.5 text-amber-300" />}
            />
            <MetricCard
              label={t("wrapped.giftsReceived")}
              value={fmt(stats.gifts_received)}
              icon={<Gift className="h-3.5 w-3.5 text-pink-300" />}
            />
            <MetricCard
              label={t("wrapped.giftsSent")}
              value={fmt(stats.gifts_sent)}
              icon={<Gift className="h-3.5 w-3.5 text-sky-300" />}
            />
          </div>
          <div className="mt-5 flex items-start gap-2 rounded-2xl border border-white/10 bg-black/20 px-4 py-3 text-[11px] leading-relaxed text-white/60">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t("wrapped.privacyNote")}</span>
          </div>
        </div>
      );
    }

    return (
      <div className="flex flex-1 flex-col">
        <p className="text-[11px] font-bold uppercase tracking-[0.28em] text-white/55">
          {t("wrapped.finalEyebrow")}
        </p>
        <h2 className="mt-1.5 text-2xl font-black leading-tight text-white sm:text-3xl">
          {t("wrapped.finalTitle", { year: stats.year })}
        </h2>
        <p className="mt-2 max-w-md text-xs leading-relaxed text-white/65">
          {t("wrapped.finalSubtitle")}
        </p>

        <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <MetricCard label={t("wrapped.posts")} value={fmt(stats.posts)} />
          <MetricCard label={t("wrapped.comments")} value={fmt(stats.comments)} />
          <MetricCard label={t("wrapped.likesReceived")} value={fmt(stats.likes_received)} />
          <MetricCard label={t("wrapped.friends")} value={fmt(stats.friends_made)} />
        </div>

        <div className="mt-5 rounded-2xl border border-white/15 bg-white/[0.08] p-4 backdrop-blur-sm">
          <div className="text-xs font-semibold text-white/80">
            {t("stories.composerAudience")}
          </div>
          <StoryPrivacyPicker
            value={privacy}
            onChange={setPrivacy}
            disabled={publishing}
            className="mt-2.5 [&_button]:border-white/20 [&_button]:text-white/75 [&_button[aria-checked=true]]:border-white [&_button[aria-checked=true]]:bg-white/15 [&_button[aria-checked=true]]:text-white"
          />
          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              onClick={() => void handlePublish()}
              disabled={publishing || !user}
              className="h-10 gap-2 rounded-full bg-white px-5 text-sm font-semibold text-black hover:bg-white/90 disabled:opacity-60"
            >
              {publishing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Share2 className="h-4 w-4" />
              )}
              {publishing ? t("wrapped.publishing") : t("wrapped.publish")}
            </Button>
            {publishedStoryId && user?.id && (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  openViewer({
                    ownerType: "user",
                    ownerId: user.id,
                    ownerName: user.username || "",
                    storyId: publishedStoryId,
                    origin: "wrapped",
                  })
                }
                className="h-10 gap-2 rounded-full border-white/25 bg-white/10 px-4 text-sm text-white hover:bg-white/20 hover:text-white"
              >
                {t("wrapped.openStory")}
              </Button>
            )}
          </div>
          {publishError && (
            <p className="mt-2 text-xs text-rose-200">{publishError}</p>
          )}
        </div>
      </div>
    );
  };

  if (loading && !stats) {
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-2xl flex-col items-center justify-center gap-3 px-4 text-muted-foreground">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
        <p className="text-sm">{t("wrapped.loading")}</p>
      </div>
    );
  }

  if (!stats) {
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-2xl flex-col items-center justify-center gap-3 px-4 text-center">
        <Sparkles className="h-7 w-7 text-primary" />
        <p className="text-sm text-muted-foreground">{error || t("wrapped.loadError")}</p>
        <Button type="button" variant="outline" onClick={() => void load()}>
          {t("wrapped.retry")}
        </Button>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-3 pb-10 pt-1 sm:px-4">
      <div className="mb-2 flex items-center justify-between gap-3 px-1">
        <Link
          to={user?.id ? `/profile/${user.id}` : "/feed"}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          {t("wrapped.backToProfile")}
        </Link>
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
          <Sparkles className="h-3.5 w-3.5 text-primary" />
          {t("wrapped.title")} · {stats.year}
        </span>
      </div>

      <section
        className="relative overflow-hidden rounded-[28px] border border-border/60 bg-[#0b1020] text-white shadow-2xl shadow-black/30"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        aria-label={t("wrapped.title")}
      >
        <div
          className={cn(
            "pointer-events-none absolute inset-0 transition-colors duration-500",
            SLIDE_BACKGROUNDS[Math.min(SLIDE_BACKGROUNDS.length - 1, slide)],
          )}
        />
        <div className="pointer-events-none absolute -right-20 -top-20 h-56 w-56 rounded-full bg-white/10 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -left-16 h-60 w-60 rounded-full bg-fuchsia-400/10 blur-3xl" />

        <div className="relative flex min-h-[560px] flex-col p-5 sm:p-8">
          {/* top progress dots */}
          <div className="flex items-center justify-center gap-1.5">
            {Array.from({ length: SLIDE_COUNT }, (_, i) => (
              <button
                key={i}
                type="button"
                onClick={() => goTo(i)}
                aria-label={t("wrapped.slideOf", { current: i + 1, total: SLIDE_COUNT })}
                aria-current={i === slide ? "step" : undefined}
                className={cn(
                  "h-1.5 rounded-full transition-all",
                  i === slide ? "w-7 bg-white" : "w-1.5 bg-white/30 hover:bg-white/55",
                )}
              />
            ))}
          </div>

          <div className="relative mt-5 flex flex-1 flex-col">
            <AnimatePresence mode="wait" custom={direction} initial={false}>
              <motion.div
                key={slide}
                custom={direction}
                variants={slideMotion}
                initial="enter"
                animate="center"
                exit="exit"
                className="flex flex-1 flex-col"
              >
                {renderSlide(slide)}
              </motion.div>
            </AnimatePresence>
          </div>

          {/* bottom navigation */}
          <div className="mt-6 flex items-center justify-between gap-3">
            <Button
              type="button"
              variant="ghost"
              onClick={() => goTo(slide - 1)}
              disabled={slide === 0}
              className="h-10 gap-1.5 rounded-full px-4 text-sm text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-30"
            >
              <ChevronLeft className="h-4 w-4" />
              {t("wrapped.prev")}
            </Button>
            <span className="text-[11px] font-medium tabular-nums text-white/50">
              {t("wrapped.slideOf", { current: slide + 1, total: SLIDE_COUNT })}
            </span>
            <Button
              type="button"
              variant="ghost"
              onClick={() => goTo(slide + 1)}
              disabled={slide === SLIDE_COUNT - 1}
              className="h-10 gap-1.5 rounded-full px-4 text-sm text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-30"
            >
              {t("wrapped.next")}
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
