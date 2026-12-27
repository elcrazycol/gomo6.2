import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowBigDown, ArrowBigUp } from "lucide-react";
import { toast } from "sonner";
import { useVotesCache } from "@/contexts/VotesCacheContext";
import { votesApi, type VoteKind, type VoteValue } from "@/services/votesApi";
import { hapticSelect } from "@/lib/haptics";
import { cn } from "@/lib/utils";
import { VoteVotersPopover } from "@/components/votes/VoteVotersPopover";

const LONG_PRESS_MS = 420;

interface VoteButtonsProps {
  targetId: string;
  kind?: VoteKind;
  currentUserId: string | null;
  /** Server-provided snapshot (feed / wall / history) for the first paint. */
  initialVoteScore?: number;
  initialMyVote?: number;
  initialUpvotesCount?: number;
  initialDownvotesCount?: number;
  onVoteChange?: (voteScore: number, myVote: VoteValue) => void;
  /** `compact` for feed cards, `detail` for a post page. */
  size?: "compact" | "detail";
  className?: string;
}

interface VoteCounts {
  up: number;
  down: number;
}

const normalizeVote = (raw: unknown): VoteValue => {
  const n = Number(raw);
  return n === 1 ? 1 : n === -1 ? -1 : 0;
};

/** Last-resort split when a response omits the counters (older cached rows). */
const deriveCounts = (score: number, vote: VoteValue): VoteCounts => ({
  up: Math.max(score + (vote === -1 ? 1 : 0), vote === 1 ? 1 : 0),
  down: Math.max(-score + (vote === 1 ? 1 : 0), vote === -1 ? 1 : 0),
});

/**
 * Reddit-style up/down vote control for threads and wall posts.
 *
 * One exclusive vote per user: clicking the active arrow clears it, clicking
 * the other arrow switches. The UI is optimistic; rapid clicks are serialized
 * and only the latest intent is reconciled with the authoritative server
 * response, so an out-of-order reply can never resurrect a stale score.
 *
 * Hovering (desktop) or tapping the score (mobile) shows the separate
 * `+upvotes | -downvotes` split.
 */
export const VoteButtons = memo(function VoteButtons({
  targetId,
  kind = "thread",
  currentUserId,
  initialVoteScore,
  initialMyVote,
  initialUpvotesCount,
  initialDownvotesCount,
  onVoteChange,
  size = "compact",
  className,
}: VoteButtonsProps) {
  const { t } = useTranslation();
  const reduceMotion = useReducedMotion();
  const { getVoteData, loadVoteData, updateVoteData } = useVotesCache();
  const hasInitialSnapshot = initialVoteScore !== undefined || initialMyVote !== undefined;
  const snapshotScore = Number(initialVoteScore ?? 0);
  const snapshotVote = normalizeVote(initialMyVote ?? 0);
  const snapshotUp = typeof initialUpvotesCount === "number" ? initialUpvotesCount : null;
  const snapshotDown = typeof initialDownvotesCount === "number" ? initialDownvotesCount : null;

  const [score, setScore] = useState(snapshotScore);
  const [myVote, setMyVote] = useState<VoteValue>(snapshotVote);
  const [upCount, setUpCount] = useState<number | null>(snapshotUp);
  const [downCount, setDownCount] = useState<number | null>(snapshotDown);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const scoreRef = useRef(score);
  const myVoteRef = useRef<VoteValue>(myVote);
  const upRef = useRef<number | null>(upCount);
  const downRef = useRef<number | null>(downCount);
  scoreRef.current = score;
  myVoteRef.current = myVote;
  upRef.current = upCount;
  downRef.current = downCount;

  const confirmedRef = useRef({
    score: snapshotScore,
    vote: snapshotVote,
    up: snapshotUp,
    down: snapshotDown,
  });
  // One server revalidation per (target, kind, viewer) for no-snapshot
  // surfaces. Without this guard the cache context identity changes after
  // every write, re-running the effect and looping force refreshes.
  const revalidatedRef = useRef<string | null>(null);
  const desiredRef = useRef<VoteValue | null>(null);
  const syncingRef = useRef(false);
  const mountedRef = useRef(true);
  const mutationInFlight = useRef(false);
  const [votersOpen, setVotersOpen] = useState(false);
  const [votersAnchor, setVotersAnchor] = useState<HTMLElement | null>(null);
  const [votersSide, setVotersSide] = useState<"up" | "down">("up");
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFiredRef = useRef(false);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearLongPress, [clearLongPress]);

  useEffect(() => {
    setVotersOpen(false);
    setVotersAnchor(null);
  }, [targetId, kind]);

  const closeVoters = useCallback(() => {
    setVotersOpen(false);
    setVotersAnchor(null);
  }, []);

  const startLongPress = useCallback(
    (side: "up" | "down", event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 && event.pointerType !== "touch") return;
      clearLongPress();
      longPressFiredRef.current = false;
      const anchor = event.currentTarget;
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        longPressFiredRef.current = true;
        setPinned(false);
        setVotersSide(side);
        setVotersAnchor(anchor);
        setVotersOpen(true);
        if (typeof navigator !== "undefined" && "vibrate" in navigator) {
          try { navigator.vibrate?.(10); } catch { /* ignore */ }
        }
      }, LONG_PRESS_MS);
    },
    [clearLongPress],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Close a pinned (mobile tap) breakdown when tapping elsewhere or Escape.
  useEffect(() => {
    if (!pinned) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setPinned(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPinned(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [pinned]);

  // Keep initial props as the immediate paint; cached/network state refreshes
  // it once per (target, kind, viewer). Background reads never overwrite a
  // local optimistic vote that is still in flight.
  useEffect(() => {
    if (mutationInFlight.current) return;
    let active = true;
    const cached = getVoteData(targetId, kind);
    if (cached) {
      setScore(cached.voteScore);
      setMyVote(cached.myVote);
      setUpCount(cached.upvotesCount);
      setDownCount(cached.downvotesCount);
      confirmedRef.current = {
        score: cached.voteScore,
        vote: cached.myVote,
        up: cached.upvotesCount,
        down: cached.downvotesCount,
      };
      // Feed/wall cards pass a server snapshot; surfaces without one (the
      // thread page) must not freeze forever on a cached guest/stale my_vote.
      // Revalidate once the viewer is known and apply the authoritative state.
      const revalidationKey = `${targetId}:${kind}:${currentUserId ?? ""}`;
      if (!hasInitialSnapshot && currentUserId && revalidatedRef.current !== revalidationKey) {
        revalidatedRef.current = revalidationKey;
        void loadVoteData(targetId, currentUserId, kind, { force: true }).then((data) => {
          if (!active || mutationInFlight.current) return;
          setScore(data.voteScore);
          setMyVote(data.myVote);
          setUpCount(data.upvotesCount);
          setDownCount(data.downvotesCount);
          confirmedRef.current = {
            score: data.voteScore,
            vote: data.myVote,
            up: data.upvotesCount,
            down: data.downvotesCount,
          };
        });
      }
      return () => {
        active = false;
      };
    }
    setScore(snapshotScore);
    setMyVote(snapshotVote);
    setUpCount(snapshotUp);
    setDownCount(snapshotDown);
    confirmedRef.current = { score: snapshotScore, vote: snapshotVote, up: snapshotUp, down: snapshotDown };
    if (!targetId || hasInitialSnapshot) {
      return () => {
        active = false;
      };
    }
    if (currentUserId) {
      revalidatedRef.current = `${targetId}:${kind}:${currentUserId}`;
    }
    void loadVoteData(targetId, currentUserId, kind).then((data) => {
      if (!active || mutationInFlight.current) return;
      setScore(data.voteScore);
      setMyVote(data.myVote);
      setUpCount(data.upvotesCount);
      setDownCount(data.downvotesCount);
      confirmedRef.current = {
        score: data.voteScore,
        vote: data.myVote,
        up: data.upvotesCount,
        down: data.downvotesCount,
      };
    });
    return () => {
      active = false;
    };
    // Snapshot props update when a parent finishes a batch fetch (profile
    // tabs, «Мои записи»): pick the fresh values up until a local vote exists
    // in the cache, which always wins over the snapshot.
  }, [
    targetId,
    kind,
    currentUserId,
    getVoteData,
    loadVoteData,
    snapshotScore,
    snapshotVote,
    snapshotUp,
    snapshotDown,
    hasInitialSnapshot,
  ]);

  const publish = useCallback(
    (
      nextScore: number,
      nextVote: VoteValue,
      nextUp: number | null,
      nextDown: number | null,
    ) => {
      const resolved = nextUp !== null && nextDown !== null
        ? { up: nextUp, down: nextDown }
        : deriveCounts(nextScore, nextVote);
      const up = nextUp ?? resolved.up;
      const down = nextDown ?? resolved.down;
      scoreRef.current = nextScore;
      myVoteRef.current = nextVote;
      upRef.current = up;
      downRef.current = down;
      setScore(nextScore);
      setMyVote(nextVote);
      setUpCount(up);
      setDownCount(down);
      updateVoteData(targetId, kind, nextScore, nextVote, up, down);
      onVoteChange?.(nextScore, nextVote);
    },
    [kind, onVoteChange, targetId, updateVoteData],
  );

  const runSync = useCallback(async () => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    mutationInFlight.current = true;
    try {
      while (desiredRef.current !== null) {
        const value = desiredRef.current;
        desiredRef.current = null;
        try {
          const result = await votesApi.set(kind, targetId, value);
          const hasCounts =
            typeof result.upvotes_count === "number" &&
            typeof result.downvotes_count === "number";
          const counts = hasCounts
            ? { up: result.upvotes_count as number, down: result.downvotes_count as number }
            : deriveCounts(result.vote_score, result.my_vote);
          confirmedRef.current = {
            score: result.vote_score,
            vote: result.my_vote,
            up: counts.up,
            down: counts.down,
          };
          if (desiredRef.current === null) {
            publish(result.vote_score, result.my_vote, counts.up, counts.down);
          }
        } catch (error) {
          // Only surface a failure that is still the user's latest intent; a
          // newer click will send a fresh request right away.
          if (desiredRef.current === null) {
            const confirmed = confirmedRef.current;
            publish(confirmed.score, confirmed.vote, confirmed.up, confirmed.down);
            console.error("Error setting vote:", error);
            toast.error(t("vote.error"));
          }
        }
      }
    } finally {
      syncingRef.current = false;
      mutationInFlight.current = false;
    }
  }, [kind, publish, t, targetId]);

  const castVote = useCallback(
    (arrow: 1 | -1) => {
      if (!currentUserId) return;
      const prevVote = myVoteRef.current;
      const nextVote: VoteValue = prevVote === arrow ? 0 : arrow;
      const nextScore = scoreRef.current - prevVote + nextVote;
      const base = upRef.current !== null && downRef.current !== null
        ? { up: upRef.current, down: downRef.current }
        : deriveCounts(scoreRef.current, prevVote);
      if (prevVote === 1) base.up = Math.max(0, base.up - 1);
      if (prevVote === -1) base.down = Math.max(0, base.down - 1);
      if (nextVote === 1) base.up += 1;
      if (nextVote === -1) base.down += 1;
      publish(nextScore, nextVote, base.up, base.down);
      hapticSelect();
      desiredRef.current = nextVote;
      void runSync();
    },
    [currentUserId, publish, runSync],
  );

  const toggleBreakdown = useCallback((event: React.MouseEvent) => {
    event.stopPropagation();
    setPinned((prev) => !prev);
  }, []);

  const upActive = myVote === 1;
  const downActive = myVote === -1;
  const iconClass = size === "detail" ? "h-6 w-6" : "h-[22px] w-[22px]";
  const scoreClass = size === "detail" ? "min-w-6 text-[15px]" : "min-w-5 text-[13px]";
  const displayCounts = upCount !== null && downCount !== null
    ? { up: upCount, down: downCount }
    : deriveCounts(score, myVote);
  const showBreakdown = hovered || pinned;
  const scoreColorClass = upActive
    ? "text-primary"
    : downActive
      ? "text-destructive"
      : "text-muted-foreground";

  const breakdown = (
    <AnimatePresence>
      {showBreakdown && (
        <motion.span
          role="tooltip"
          initial={reduceMotion ? false : { opacity: 0, x: "-50%", y: 3, scale: 0.96 }}
          animate={{ opacity: 1, x: "-50%", y: 0, scale: 1 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, x: "-50%", y: 2, scale: 0.96 }}
          transition={{ duration: reduceMotion ? 0 : 0.12, ease: [0.22, 1, 0.36, 1] }}
          className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-1 flex items-center gap-1 whitespace-nowrap rounded-md border border-border/60 bg-popover px-2 py-1 text-[11px] font-semibold text-popover-foreground shadow-[0_8px_20px_-10px_oklch(0_0_0/0.5)]"
        >
          <span className="text-primary">+{displayCounts.up}</span>
          <span className="text-muted-foreground/50" aria-hidden="true">|</span>
          <span className="text-destructive">-{displayCounts.down}</span>
        </motion.span>
      )}
    </AnimatePresence>
  );

  const scoreButton = (
    <button
      type="button"
      onClick={toggleBreakdown}
      aria-label={t("vote.scoreBreakdownLabel", {
        up: displayCounts.up,
        down: displayCounts.down,
      })}
      aria-expanded={showBreakdown}
      className={cn(
        "inline-flex items-center justify-center rounded bg-transparent p-0 font-semibold tabular-nums outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring/60",
        scoreClass,
        scoreColorClass,
      )}
    >
      {score}
    </button>
  );

  if (!currentUserId) {
    return (
      <div
        ref={rootRef}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        className={cn("relative inline-flex items-center gap-0.5 text-muted-foreground", className)}
      >
        <ArrowBigUp className={cn(iconClass, upActive && "fill-current text-primary")} strokeWidth={1.8} aria-hidden="true" />
        {scoreButton}
        <ArrowBigDown className={cn(iconClass, downActive && "fill-current text-destructive")} strokeWidth={1.8} aria-hidden="true" />
        {breakdown}
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={cn("relative inline-flex items-center gap-0.5 select-none", className)}
    >
      <button
        type="button"
        onPointerDown={(event) => startLongPress("up", event)}
        onPointerUp={clearLongPress}
        onPointerCancel={clearLongPress}
        onPointerLeave={clearLongPress}
        onContextMenu={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation();
          clearLongPress();
          if (longPressFiredRef.current) {
            longPressFiredRef.current = false;
            return;
          }
          castVote(1);
        }}
        aria-label={upActive ? t("vote.removeUpvote") : t("vote.upvote")}
        aria-pressed={upActive}
        className={cn(
          "inline-flex items-center justify-center rounded-full p-0.5 transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
          upActive
            ? "text-primary"
            : "text-muted-foreground hover:text-primary",
        )}
      >
        <ArrowBigUp
          className={cn(iconClass, "transition-transform active:scale-90", upActive && "fill-current")}
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </button>
      {scoreButton}
      <button
        type="button"
        onPointerDown={(event) => startLongPress("down", event)}
        onPointerUp={clearLongPress}
        onPointerCancel={clearLongPress}
        onPointerLeave={clearLongPress}
        onContextMenu={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation();
          clearLongPress();
          if (longPressFiredRef.current) {
            longPressFiredRef.current = false;
            return;
          }
          castVote(-1);
        }}
        aria-label={downActive ? t("vote.removeDownvote") : t("vote.downvote")}
        aria-pressed={downActive}
        className={cn(
          "inline-flex items-center justify-center rounded-full p-0.5 transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
          downActive
            ? "text-destructive"
            : "text-muted-foreground hover:text-destructive",
        )}
      >
        <ArrowBigDown
          className={cn(iconClass, "transition-transform active:scale-90", downActive && "fill-current")}
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </button>
      {breakdown}
      {votersOpen && votersAnchor && (
        <VoteVotersPopover
          kind={kind}
          targetId={targetId}
          side={votersSide}
          anchor={votersAnchor}
          onClose={closeVoters}
        />
      )}
    </div>
  );
});

VoteButtons.displayName = "VoteButtons";
