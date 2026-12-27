import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Gift,
  Loader2,
  RefreshCw,
  Ticket,
} from "lucide-react";
import { toast } from "sonner";
import { motion, useReducedMotion } from "motion/react";
import { PentagramLoader } from "@/components/PentagramLoader";
import { ContentEnter } from "@/components/motion/ContentEnter";
import { CurrencyIcon } from "@/components/CurrencyIcon";
import { ChestOpenModal } from "@/components/ChestOpenModal";
import { UserAvatar } from "@/components/UserAvatar";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import { cn } from "@/lib/utils";
import { springFor } from "@/lib/motion";
import { useAuth } from "@/hooks/useAuth";
import { refreshPassAttention } from "@/hooks/usePassAttention";
import DailyQuests from "@/pages/DailyQuests";
import {
  useActivityPass,
  passErrorStatus,
  type PassLevel,
  type PassReward,
} from "@/hooks/useActivityPass";

type PassTab = "pass" | "daily" | "leaderboard";

const TABS: { id: PassTab; key: string }[] = [
  { id: "pass", key: "pass.tabPass" },
  { id: "daily", key: "pass.tabDaily" },
  { id: "leaderboard", key: "pass.tabLeaderboard" },
];

function useCountdown(endsAt: string | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  if (!endsAt) return { days: 0, hours: 0, ended: true };
  const ms = new Date(endsAt).getTime() - now;
  if (ms <= 0) return { days: 0, hours: 0, ended: true };
  return {
    days: Math.ceil(ms / 86_400_000),
    hours: Math.ceil(ms / 3_600_000),
    ended: false,
  };
}

/** Card width (120) + strip gap (12) used by the paging arrows. */
const CARD_STEP = 132;

const scrollbarHide =
  "[scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden";

/** Reward artwork centered in the square, sized to fill it. */
function RewardContent({ rewards, locked }: { rewards: PassReward[]; locked: boolean }) {
  const { t } = useTranslation();
  const compact = rewards.length > 1;
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-1.5 text-center",
        locked && "opacity-45 saturate-50",
      )}
    >
      {rewards.map((reward, i) => {
        if (reward.kind === "drops") {
          return (
            <span key={`${reward.kind}-${i}`} className="flex flex-col items-center gap-1">
              <CurrencyIcon kind="drops" className={compact ? "h-6 w-6" : "h-8 w-8"} />
              <span
                className={cn(
                  "font-extrabold leading-none tabular-nums",
                  compact ? "text-base" : "text-xl",
                )}
              >
                +{reward.amount}
              </span>
            </span>
          );
        }
        if (reward.kind === "chest") {
          return (
            <span key={`${reward.kind}-${i}`} className="flex flex-col items-center gap-1">
              <Gift className={cn("text-amber-500", compact ? "h-6 w-6" : "h-8 w-8")} />
              {!compact && (
                <span className="text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                  {t("pass.chest")}
                </span>
              )}
            </span>
          );
        }
        return null;
      })}
    </div>
  );
}

/**
 * One rung of the horizontal battle-pass track: a small level block above the
 * reward square; the square itself is the claim control for available levels.
 */
function LevelCard({
  level,
  currentLevel,
  claiming,
  onClaim,
  cardRef,
}: {
  level: PassLevel;
  currentLevel: number;
  claiming: boolean;
  onClaim: () => void;
  cardRef?: (el: HTMLDivElement | null) => void;
}) {
  const { t } = useTranslation();
  const available = level.state === "available";
  const claimed = level.state === "claimed";
  const locked = !available && !claimed;

  const claimOnActivate = () => {
    if (available && !claiming) onClaim();
  };

  return (
    <div ref={cardRef} className="flex shrink-0 snap-center flex-col items-center gap-1.5">
      {/* Mini level block above the reward. */}
      <div
        className={cn(
          "inline-flex h-7 min-w-12 items-center justify-center gap-1 rounded-lg px-2 text-xs font-bold tabular-nums transition-colors",
          available && "bg-primary text-primary-foreground shadow-sm",
          claimed && "bg-primary/15 text-primary",
          locked && "bg-muted text-muted-foreground",
        )}
      >
        <span>{level.level}</span>
        {claiming ? (
          <Loader2 className="h-3 w-3 animate-spin" aria-label={t("pass.claiming")} />
        ) : claimed ? (
          <Check className="h-3 w-3" aria-label={t("pass.claimed")} />
        ) : null}
      </div>

      {/* Reward square: centered artwork filling the square; click claims. */}
      <div
        data-state={level.state}
        role={available ? "button" : undefined}
        tabIndex={available ? 0 : undefined}
        aria-label={
          available
            ? `${t("pass.claim")}: ${t("pass.level")} ${level.level}`
            : undefined
        }
        aria-disabled={available && claiming ? true : undefined}
        onClick={available ? claimOnActivate : undefined}
        onKeyDown={
          available
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  claimOnActivate();
                }
              }
            : undefined
        }
        className={cn(
          "flex h-[120px] w-[120px] items-center justify-center rounded-2xl border p-2 transition-colors",
          available &&
            "cursor-pointer border-primary/60 bg-primary/[0.08] shadow-[0_0_28px_-14px_var(--primary)] hover:border-primary hover:bg-primary/[0.11] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
          claiming && "cursor-progress",
          claimed && "border-border/50 bg-surface/70",
          locked && "border-border/40 bg-surface/40",
          currentLevel === level.level && "ring-1 ring-primary/25",
        )}
      >
        <RewardContent rewards={level.rewards} locked={locked} />
      </div>
    </div>
  );
}

/**
 * Activity Pass screen with three sections switched by the top tabs:
 * «Pass» (season header + horizontal reward track + pass chests),
 * «Задания» (daily quests, embedded) and «Лидерборд» (season leaderboard).
 */
export default function ActivityPass() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const {
    me,
    leaderboard,
    loading,
    noSeason,
    error,
    reload,
    claim,
    applyClaim,
    openChest,
    applyChestOpen,
  } = useActivityPass(user?.id);

  const reduceMotion = useReducedMotion();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab");
  const tab: PassTab = rawTab === "daily" || rawTab === "leaderboard" ? rawTab : "pass";
  const setTab = (next: PassTab) => {
    const params = new URLSearchParams(searchParams);
    if (next === "pass") params.delete("tab");
    else params.set("tab", next);
    setSearchParams(params, { replace: true });
  };

  const [claimingLevel, setClaimingLevel] = useState<number | null>(null);
  const [openChestId, setOpenChestId] = useState<string | null>(null);
  const inflight = useRef<Set<number>>(new Set());
  const cardRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const stripRef = useRef<HTMLDivElement>(null);
  const centeredFor = useRef<string | null>(null);

  const season = me?.season;
  const progress = me?.progress;
  const countdown = useCountdown(season?.ends_at);

  const centerCard = useCallback((level: number, instant: boolean) => {
    const strip = stripRef.current;
    const card = cardRefs.current.get(level);
    if (!strip || !card) return;
    const stripRect = strip.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const delta =
      cardRect.left - stripRect.left - strip.clientWidth / 2 + cardRect.width / 2;
    strip.scrollTo({ left: strip.scrollLeft + delta, behavior: instant ? "auto" : "smooth" });
  }, []);

  // Center the track on the current / next level once per season (only while
  // the Pass tab is visible, so the measurement is real).
  useEffect(() => {
    if (tab !== "pass" || !season || !progress || centeredFor.current === season.id) return;
    centeredFor.current = season.id;
    const target = progress.level > 0 ? progress.level : 1;
    requestAnimationFrame(() => centerCard(target, true));
  }, [tab, season, progress, centerCard]);

  const nudgeStrip = (dir: -1 | 1) => {
    const strip = stripRef.current;
    if (!strip) return;
    strip.scrollBy({ left: dir * CARD_STEP * 3, behavior: "smooth" });
  };

  const handleClaim = async (level: PassLevel) => {
    if (inflight.current.has(level.level)) return;
    inflight.current.add(level.level);
    setClaimingLevel(level.level);
    try {
      const granted = await claim(level.level);
      applyClaim(level.level, granted);
      refreshPassAttention(user?.id);
      // Re-read the server's claim ledger so a stale local state can never
      // leave an already-claimed level clickable again.
      void reload();
      const dropsWon = granted
        .filter((g) => g.kind === "drops")
        .reduce((sum, g) => sum + (g.amount ?? 0), 0);
      const chestWon = granted.some((g) => g.kind === "chest");
      const parts: string[] = [];
      if (dropsWon > 0) {
        parts.push(t("pass.claimedDrops", { count: dropsWon, label: formatDropsLabel(dropsWon) }));
      }
      if (chestWon) parts.push(t("pass.chest"));
      toast.success(parts.length > 0 ? parts.join(", ") : t("pass.claimedToast"));
    } catch (err) {
      const status = passErrorStatus(err);
      await reload();
      if (status === 409) {
        toast.message(t("pass.alreadyClaimed"));
      } else {
        toast.error(t("pass.claimFailed"));
      }
    } finally {
      inflight.current.delete(level.level);
      setClaimingLevel(null);
    }
  };

  const stateCard = (title: string, text: string, retry: boolean) => (
    <div className="rounded-2xl border border-border/60 bg-surface p-8 text-center">
      {title === "noSeason" && (
        <Ticket className="mx-auto h-10 w-10 text-muted-foreground/60" />
      )}
      <h1 className="mt-3 text-xl font-bold">{title === "noSeason" ? t("pass.noSeasonTitle") : text}</h1>
      {title === "noSeason" ? (
        <p className="mt-1 text-sm text-muted-foreground">{t("pass.noSeasonText")}</p>
      ) : null}
      {retry && (
        <button
          type="button"
          onClick={() => void reload()}
          className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-sm font-medium text-primary-foreground"
        >
          <RefreshCw className="h-4 w-4" />
          {t("pass.retry")}
        </button>
      )}
    </div>
  );

  const loadingNode = (
    <div className="flex min-h-[50vh] items-center justify-center">
      <PentagramLoader size="lg" />
    </div>
  );

  const levelPct =
    progress && progress.level_span > 0
      ? Math.max(0, Math.min(1, progress.level_xp / progress.level_span))
      : 1;
  const entries = leaderboard?.entries ?? [];
  const boardMe = leaderboard?.me ?? null;
  const myId = user?.id;
  const inTop = entries.some((e) => e.user_id === myId);

  const renderLeaderboard = () => (
    <section className="mx-auto w-full max-w-2xl rounded-2xl border border-border/60 bg-surface p-4 sm:p-5">
      <h2 className="text-sm font-bold">{t("pass.leaderboardTitle")}</h2>
      {entries.length === 0 ? (
        <p className="mt-2.5 text-xs text-muted-foreground">{t("pass.leaderboardEmpty")}</p>
      ) : (
        <ol className="mt-2.5 space-y-1">
          {entries.map((e) => {
            const label = e.hidden_identity
              ? t("pass.anonymous")
              : e.display_name || e.username;
            const isMe = e.user_id === myId;
            const inner = (
              <>
                <span
                  className={cn(
                    "w-5 shrink-0 text-right text-xs font-bold tabular-nums",
                    e.rank === 1 && "text-amber-400",
                    e.rank === 2 && "text-slate-400",
                    e.rank === 3 && "text-orange-400",
                    e.rank > 3 && "text-muted-foreground",
                  )}
                >
                  {e.rank}
                </span>
                {e.hidden_identity ? (
                  <span className="h-7 w-7 shrink-0 rounded-full bg-muted" aria-hidden />
                ) : (
                  <UserAvatar
                    src={e.avatar_url ?? undefined}
                    userId={e.user_id}
                    alt={label}
                    className="h-7 w-7 shrink-0"
                  />
                )}
                <span className="min-w-0 flex-1 truncate text-xs font-medium">
                  {label}
                  {isMe && (
                    <span className="ml-1.5 text-[10px] font-normal text-primary">
                      {t("pass.leaderboardYou")}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-right">
                  <span className="block text-xs font-semibold tabular-nums">{e.xp} XP</span>
                  <span className="block text-[10px] tabular-nums text-muted-foreground">
                    {t("pass.levelShort", { level: e.level })}
                  </span>
                </span>
              </>
            );
            const rowClass = cn(
              "flex items-center gap-2 rounded-lg px-1.5 py-1.5",
              isMe && "bg-primary/[0.07]",
            );
            return (
              <li key={e.user_id}>
                {e.hidden_identity ? (
                  <div className={rowClass}>{inner}</div>
                ) : (
                  <Link
                    to={`/profile/${e.user_id}`}
                    className={cn(rowClass, "transition-colors hover:bg-foreground/[0.04]")}
                  >
                    {inner}
                  </Link>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {boardMe && !inTop && (
        <div className="mt-2.5 border-t border-border/50 pt-2.5 text-xs text-muted-foreground">
          {t("pass.yourPlace", { rank: boardMe.rank, xp: boardMe.xp })}
        </div>
      )}
    </section>
  );

  return (
    <main className="mx-auto w-full max-w-5xl px-4 pb-20 pt-2 sm:px-6">
      {/* Section switcher: Pass / Задания / Лидерборд */}
      <div className="mb-4 flex justify-center">
        <div
          role="tablist"
          aria-label={t("pass.tabsLabel")}
          className="relative inline-flex rounded-full border border-border/60 bg-surface p-1"
        >
          {TABS.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id)}
                className={cn(
                  "relative rounded-full px-4 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                  active
                    ? "text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="pass-tab-ink"
                    aria-hidden
                    className="absolute inset-0 rounded-full bg-primary shadow-sm"
                    initial={false}
                    transition={reduceMotion ? { duration: 0 } : springFor("snappy", false)}
                  />
                )}
                <span className="relative z-10">{t(item.key)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {tab === "daily" && (
        <div className="mx-auto w-full max-w-2xl">
          <DailyQuests embedded onClaimed={() => void reload()} />
        </div>
      )}

      {tab === "leaderboard" &&
        (loading ? (
          loadingNode
        ) : noSeason ? (
          stateCard("noSeason", "", false)
        ) : (
          renderLeaderboard()
        ))}

      {tab === "pass" &&
        (loading ? (
          loadingNode
        ) : noSeason ? (
          stateCard("noSeason", "", false)
        ) : error || !me || !season || !progress ? (
          stateCard("error", t("pass.loadFailed"), true)
        ) : (
          <>
            <ContentEnter>
              <section className="relative overflow-hidden rounded-2xl border border-border/60 bg-surface">
                <div
                  aria-hidden
                  className="pointer-events-none absolute -right-20 -top-24 h-64 w-64 rounded-full bg-primary/15 blur-3xl"
                />
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-0 bg-gradient-to-br from-primary/[0.06] via-transparent to-transparent"
                />

                <div className="relative p-5 sm:p-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
                      {t("pass.seasonChip", { number: season.number })}
                    </span>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-background/60 px-2.5 py-1 text-xs text-muted-foreground tabular-nums">
                      <Clock className="h-3.5 w-3.5" />
                      {season.in_grace || countdown.ended
                        ? t("pass.graceChip")
                        : countdown.days >= 1
                          ? t("pass.daysLeft", { days: countdown.days })
                          : t("pass.hoursLeft", { hours: countdown.hours })}
                    </span>
                  </div>

                  <div className="mt-3">
                    <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
                      {t("pass.title")}
                    </h1>
                  </div>

                  {season.in_grace && (
                    <div className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-sm">
                      <p className="font-medium">{t("pass.graceTitle")}</p>
                      <p className="text-muted-foreground">
                        {t("pass.graceText", {
                          date: new Date(season.claim_window_end).toLocaleDateString(),
                        })}
                      </p>
                    </div>
                  )}

                  <div className="mt-5 flex items-center gap-4">
                    <div
                      className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-primary/30 bg-primary/10 text-2xl font-extrabold leading-none tabular-nums"
                      aria-label={`${t("pass.level")}: ${progress.level}`}
                    >
                      {progress.level}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-sm font-semibold tabular-nums">
                          {t("pass.xpValue", { xp: progress.xp })}
                        </span>
                        <span className="text-xs tabular-nums text-muted-foreground">
                          {progress.maxed
                            ? t("pass.maxed")
                            : `${progress.level_xp} / ${progress.level_span} XP`}
                        </span>
                      </div>
                      <div
                        className="mt-2 h-2.5 overflow-hidden rounded-full bg-muted"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={progress.level_span || 1}
                        aria-valuenow={progress.level_xp}
                      >
                        <motion.div
                          className="h-full w-full origin-left rounded-full bg-gradient-to-r from-primary to-primary/70"
                          initial={false}
                          animate={{ scaleX: levelPct }}
                          transition={springFor("soft", null)}
                        />
                      </div>
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        {progress.maxed
                          ? t("pass.maxedHint")
                          : t("pass.toNext", { xp: progress.to_next, level: progress.level + 1 })}
                      </p>
                    </div>
                  </div>
                </div>
              </section>
            </ContentEnter>

            {/* Separate rewards block: horizontal track, levels run left → right. */}
            <ContentEnter>
              <section className="relative -mx-4 mt-4 overflow-hidden border-y border-border/60 bg-surface pt-4 sm:mx-0 sm:rounded-2xl sm:border">
                <div className="relative pt-0">
                  <div className="flex items-center justify-between gap-2 px-5 pb-2 sm:px-6">
                    <h2 className="text-sm font-bold tracking-tight">{t("pass.ladderTitle")}</h2>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => nudgeStrip(-1)}
                        aria-label={t("pass.scrollPrev")}
                        className="grid h-8 w-8 place-items-center rounded-full border border-border/60 bg-background/60 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => nudgeStrip(1)}
                        aria-label={t("pass.scrollNext")}
                        className="grid h-8 w-8 place-items-center rounded-full border border-border/60 bg-background/60 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div
                    ref={stripRef}
                    className={cn(
                      "flex gap-3 overflow-x-auto px-5 pb-5 pt-1 snap-x snap-mandatory sm:px-6",
                      scrollbarHide,
                    )}
                  >
                    {season.levels.map((lvl) => (
                      <LevelCard
                        key={lvl.level}
                        level={lvl}
                        currentLevel={progress.level}
                        claiming={claimingLevel === lvl.level}
                        onClaim={() => void handleClaim(lvl)}
                        cardRef={(el) => {
                          if (el) cardRefs.current.set(lvl.level, el);
                          else cardRefs.current.delete(lvl.level);
                        }}
                      />
                    ))}
                  </div>
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-y-0 left-0 w-5 bg-gradient-to-r from-surface to-transparent"
                  />
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-y-0 right-0 w-5 bg-gradient-to-l from-surface to-transparent"
                  />
                </div>
              </section>
            </ContentEnter>

            {me.chests.length > 0 && (
              <section className="mx-auto mt-4 w-full max-w-2xl rounded-2xl border border-border/60 bg-surface p-4">
                <h2 className="text-sm font-bold">{t("pass.chestsTitle")}</h2>
                <div className="mt-2.5 space-y-1.5">
                  {me.chests.map((ch) => (
                    <div
                      key={ch.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border/50 bg-background/50 px-2.5 py-1.5"
                    >
                      <span className="text-xs font-medium">
                        {t("pass.chestLevel", { level: ch.level })}
                      </span>
                      <button
                        type="button"
                        onClick={() => setOpenChestId(ch.id)}
                        className="rounded-lg bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
                      >
                        {t("pass.open")}
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        ))}

      {openChestId && (
        <ChestOpenModal
          title={t("pass.chestTitle")}
          openChest={() => openChest(openChestId)}
          onApplied={(won) => {
            applyChestOpen(openChestId, won);
            toast.success(
              t("pass.chestOpened", { count: won, label: formatDropsLabel(won) }),
            );
          }}
          onExpired={() => {
            applyChestOpen(openChestId, 0);
            void reload();
          }}
          onClose={() => {
            setOpenChestId(null);
            void reload();
          }}
        />
      )}
    </main>
  );
}
