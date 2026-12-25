import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, Gift, Loader2, Zap } from "lucide-react";
import { PentagramLoader } from "@/components/PentagramLoader";
import { toast } from "sonner";
import { motion, useReducedMotion } from "motion/react";
import { ContentEnter } from "@/components/motion/ContentEnter";
import { pressFeedback, springFor } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { CurrencyIcon } from "@/components/CurrencyIcon";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import {
  useDailyQuests,
  dailyErrorStatus,
  dailySeenKey,
  type DailyQuest,
  type DailyReward,
} from "@/hooks/useDailyQuests";
import { useAuth } from "@/hooks/useAuth";
import { refreshPassAttention } from "@/hooks/usePassAttention";

function RewardChip({ reward }: { reward: DailyReward }) {
  const { t } = useTranslation();
  if (reward.kind === "drops" || reward.kind === "gems") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs">
        <CurrencyIcon kind={reward.kind} className="h-3 w-3" />
        {reward.amount}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs">
      <Gift className="h-3 w-3" />
      {t("quests.chest")}
    </span>
  );
}

function DayProgressBar({ value, max, label, reduce }: { value: number; max: number; label: string; reduce: boolean | null }) {
  const pct = Math.max(0, Math.min(1, value / Math.max(max, 1)));
  return (
    <div
      className="h-1 w-36 max-w-full overflow-hidden rounded-full bg-muted"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.min(value, max)}
    >
      <motion.div
        className="h-full w-full rounded-full bg-primary"
        style={{ originX: 0 }}
        initial={reduce ? false : { scaleX: 0 }}
        animate={{ scaleX: pct }}
        transition={springFor("soft", reduce)}
      />
    </div>
  );
}

/**
 * One day quest: icon, name, description, progress bar, reward chips and the
 * claim zone on the right (counter → claim button → sealed «Забрано»).
 */
function DailyCard({
  quest,
  isOwner,
  claiming,
  onClaim,
}: {
  quest: DailyQuest;
  isOwner: boolean;
  claiming: boolean;
  onClaim: () => void;
}) {
  const { t } = useTranslation();
  const reduce = useReducedMotion();
  return (
    <div className="overflow-hidden rounded-xl border border-border/60 bg-surface">
      <div className="flex gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium leading-snug">{t(quest.desc_key)}</p>
          {!quest.claimed && (
            <div className="mt-1.5">
              <DayProgressBar
                value={quest.progress}
                max={quest.threshold}
                label={`${t(quest.desc_key)}: ${Math.min(quest.progress, quest.threshold)}/${quest.threshold}`}
                reduce={reduce}
              />
            </div>
          )}
          {!quest.claimed && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1">
              {quest.rewards.map((r, i) => (
                <RewardChip key={`${r.kind}-${i}`} reward={r} />
              ))}
              {quest.xp > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary tabular-nums">
                  <Zap className="h-3 w-3" />+{quest.xp} XP
                </span>
              )}
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end justify-center">
          {quest.can_claim && isOwner ? (
            <motion.button
              type="button"
              onClick={onClaim}
              disabled={claiming}
              {...pressFeedback(reduce)}
              transition={springFor("snappy", reduce)}
              className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50"
            >
              {claiming && <Loader2 className="h-3 w-3 animate-spin" />}
              {t("quests.claim")}
            </motion.button>
          ) : quest.claimed || quest.completed ? (
            <motion.span
              initial={reduce ? false : { scale: 0.4, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={springFor("pop", reduce)}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground"
            >
              <Check className="h-3.5 w-3.5 text-primary" />
              {t("quests.claimed")}
            </motion.span>
          ) : (
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {Math.min(quest.progress, quest.threshold)}/{quest.threshold}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Yesterday's auto-grant as one toast line ("Вчерашнее долетело: +40
 * дропсов"). Null when there is nothing to announce.
 */
export function formatAutoGranted(
  t: (key: string, opts?: Record<string, unknown>) => string,
  granted: DailyReward[],
): string | null {
  if (granted.length === 0) return null;
  const parts: string[] = [];
  const dropsWon = granted
    .filter((g) => g.kind === "drops")
    .reduce((sum, g) => sum + (g.amount ?? 0), 0);
  if (dropsWon > 0) parts.push(t("quests.claimedDrops", { count: dropsWon, label: formatDropsLabel(dropsWon) }));
  if (granted.some((g) => g.kind === "chest")) parts.push(t("quests.chest"));
  if (parts.length === 0) return null;
  return `${t("quests.daily.autoTitle")}: ${parts.join(", ")}`;
}

/**
 * Daily quests screen: today's five creative tasks (deterministic per server
 * date). The set is seen-marked on load so the quests-page button can raise
 * its «!» for unvisited days only.
 */
export default function DailyQuests({ embedded = false, onClaimed }: { embedded?: boolean; onClaimed?: () => void } = {}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { day, quests, autoGranted, loading, claim, reload, applyClaim } =
    useDailyQuests(user?.id);
  const isOwner = Boolean(user?.id);
  const [claimingKey, setClaimingKey] = useState<string | null>(null);
  const inflight = useRef<Set<string>>(new Set());

  const allClaimed = quests.length > 0 && quests.every((q) => q.claimed);

  // Seen-mark: the entrance button's «!» means «new set, never opened».
  useEffect(() => {
    if (!user?.id || !day) return;
    try {
      localStorage.setItem(dailySeenKey(user.id), day);
    } catch {
      /* ignore */
    }
  }, [user?.id, day]);

  // Yesterday's auto-grant, announced once per day: settle credited it just
  // now (repeats return nothing new), so one toast per day is exact.
  const autoToastDay = useRef<string | null>(null);
  useEffect(() => {
    if (!day || autoGranted.length === 0 || autoToastDay.current === day) return;
    autoToastDay.current = day;
    const text = formatAutoGranted(t, autoGranted);
    if (text) toast.success(text);
  }, [day, autoGranted, t]);

  const handleClaim = async (quest: DailyQuest) => {
    if (inflight.current.has(quest.key)) return;
    inflight.current.add(quest.key);
    setClaimingKey(quest.key);
    try {
      const granted = await claim(quest.key);
      applyClaim(quest.key, granted);
      refreshPassAttention(user?.id);
      onClaimed?.();
      const dropsWon = granted
        .filter((g) => g.kind === "drops")
        .reduce((sum, g) => sum + (g.amount ?? 0), 0);
      const parts: string[] = [];
      if (dropsWon > 0) {
        parts.push(t("quests.claimedDrops", { count: dropsWon, label: formatDropsLabel(dropsWon) }));
      }
      if (quest.xp > 0) parts.push(`+${quest.xp} XP`);
      toast.success(parts.length > 0 ? parts.join(", ") : t("quests.claimedDone"));
    } catch (err) {
      const status = dailyErrorStatus(err);
      await reload();
      if (status === 409) {
        toast.message(t("quests.alreadyClaimed"));
      } else if (status !== 422) {
        toast.error(t("quests.claimFailed"));
      }
    } finally {
      inflight.current.delete(quest.key);
      setClaimingKey(null);
    }
  };

  if (loading) {
    return (
      <div className={cn("flex items-center justify-center", embedded ? "min-h-[40vh]" : "min-h-[70vh]")}>
        <PentagramLoader size="lg" />
      </div>
    );
  }

  const Root: "div" | "main" = embedded ? "div" : "main";

  return (
    <Root
      className={cn(
        embedded ? "w-full" : "mx-auto w-full max-w-2xl px-4 pb-16 pt-2 sm:px-6",
      )}
    >
      {!embedded && (
        <ContentEnter>
          <header>
            <Link
              to={`/achievements/${user?.id ?? "me"}`}
              className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              <ArrowLeft className="h-4 w-4" />
              {t("quests.daily.back")}
            </Link>
            <h1 className="mt-3 text-2xl font-bold tracking-tight">
              {t("quests.daily.title")}
            </h1>
          </header>
        </ContentEnter>
      )}

      <div className={cn("space-y-4", embedded ? "mt-0" : "mt-8")}>
        {quests.map((quest) => (
          <DailyCard
            key={quest.key}
            quest={quest}
            isOwner={isOwner}
            claiming={claimingKey === quest.key}
            onClaim={() => void handleClaim(quest)}
          />
        ))}

        {allClaimed && (
          <p className="py-2 text-center text-sm text-muted-foreground">
            {t("quests.daily.allDone")}
          </p>
        )}
      </div>
    </Root>
  );
}
