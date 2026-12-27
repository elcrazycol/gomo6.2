import { useCallback, useEffect, useRef, useState } from "react";
import { apiClient, type ApiClientError } from "@/integrations/api/client";
import type { ChestOpenOutcome } from "@/components/ChestOpenModal";
import { eventManager } from "@/services/eventManager";

/** HTTP status of an apiClient failure, if any. */
export function passErrorStatus(err: unknown): number | undefined {
  return (err as ApiClientError | undefined)?.status;
}

export interface PassReward {
  kind: "drops" | "chest" | string;
  amount?: number;
  mechanic?: string;
  chest_id?: string;
}

export interface PassLevel {
  level: number;
  xp_to_next: number;
  cumulative_xp: number;
  rewards: PassReward[];
  state: "locked" | "available" | "claimed";
}

export interface PassSeason {
  id: string;
  number: number;
  name: string;
  starts_at: string;
  ends_at: string;
  claim_window_end: string;
  active: boolean;
  in_grace: boolean;
  level_count: number;
  base_xp: number;
  step_xp: number;
  levels: PassLevel[];
}

export interface PassProgress {
  xp: number;
  level: number;
  level_xp: number;
  level_span: number;
  level_count: number;
  to_next: number;
  maxed: boolean;
}

export interface PassChest {
  id: string;
  level: number;
  mechanic: string;
  created_at: string;
}

export interface PassMe {
  season: PassSeason;
  progress: PassProgress;
  unclaimed_count: number;
  drops: number;
  chests: PassChest[];
}

export interface PassLeaderboardEntry {
  rank: number;
  user_id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  xp: number;
  level: number;
  hidden_identity?: boolean;
}

export interface PassLeaderboardMe {
  rank: number;
  xp: number;
  level: number;
}

export interface PassLeaderboard {
  season_id: string;
  entries: PassLeaderboardEntry[];
  me: PassLeaderboardMe | null;
}

async function fetchMe(): Promise<PassMe> {
  const body = await apiClient.request<PassMe>("/api/v1/pass/me");
  const data = body.data as PassMe | undefined;
  if (!data?.season) throw new Error("pass: empty response");
  return data;
}

async function fetchLeaderboard(): Promise<PassLeaderboard> {
  const body = await apiClient.request<PassLeaderboard>("/api/v1/pass/leaderboard?limit=20");
  const data = body.data as PassLeaderboard | undefined;
  return data ?? { season_id: "", entries: [], me: null };
}

export interface UseActivityPassResult {
  me: PassMe | null;
  leaderboard: PassLeaderboard | null;
  loading: boolean;
  noSeason: boolean;
  error: string | null;
  reload: () => Promise<void>;
  claim: (level: number) => Promise<PassReward[]>;
  applyClaim: (level: number, granted: PassReward[]) => void;
  openChest: (id: string) => Promise<ChestOpenOutcome>;
  applyChestOpen: (id: string, drops: number) => void;
}

/**
 * Activity Pass page data: own season progress/ladder and the season
 * leaderboard. Mutations patch local state surgically (claim, chest open) so
 * the page never flashes a loader; reload() is the initial load and the
 * conflict re-sync path.
 */
export function useActivityPass(userId: string | undefined): UseActivityPassResult {
  const [me, setMe] = useState<PassMe | null>(null);
  const [leaderboard, setLeaderboard] = useState<PassLeaderboard | null>(null);
  const [loading, setLoading] = useState(Boolean(userId));
  const [noSeason, setNoSeason] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstLoad = useRef(true);
  const hasDataRef = useRef(false);
  const loadSeq = useRef(0);

  useEffect(() => {
    loadSeq.current += 1;
    firstLoad.current = true;
    hasDataRef.current = false;
    setMe(null);
    setLeaderboard(null);
    setNoSeason(false);
    setError(null);
  }, [userId]);

  const reload = useCallback(async () => {
    if (!userId) return;
    const seq = ++loadSeq.current;
    const initial = firstLoad.current;
    if (initial) setLoading(true);
    try {
      const [meData, board] = await Promise.all([
        fetchMe(),
        fetchLeaderboard().catch(() => null),
      ]);
      if (seq !== loadSeq.current) return;
      setMe(meData);
      setLeaderboard(board);
      setNoSeason(false);
      setError(null);
      hasDataRef.current = true;
    } catch (err) {
      if (seq !== loadSeq.current) return;
      if (passErrorStatus(err) === 404) {
        hasDataRef.current = false;
        setNoSeason(true);
        setMe(null);
        setLeaderboard(null);
        setError(null);
      } else if (!hasDataRef.current) {
        // A failed background refresh must keep the painted pass and ladder:
        // only the cold start (nothing to show yet) lands on the error state.
        setError("load");
      }
    } finally {
      if (initial && seq === loadSeq.current) {
        firstLoad.current = false;
        setLoading(false);
      }
    }
  }, [userId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Progress lands asynchronously after the user's actions (activity sink /
  // daily quest hook). The backend sends a progress_updated hint right after
  // crediting XP, so the level/XP bar moves without a manual reload; focus and
  // visibility cover a dropped socket.
  useEffect(() => {
    if (!userId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        void reload();
      }, 200);
    };
    const offProgress = eventManager.on("progress_updated", (message) => {
      const data = message.data as { user_id?: string } | undefined;
      if (data?.user_id && data.user_id !== userId) return;
      schedule();
    });
    // A progress hint sent while the socket was down never arrived; reconcile
    // on reconnect instead of waiting for the next focus event.
    const offConnected = eventManager.on("connected", schedule);
    const onVisible = () => {
      if (document.visibilityState === "visible") schedule();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", schedule);
    return () => {
      offProgress();
      offConnected();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", schedule);
      if (timer) clearTimeout(timer);
    };
  }, [userId, reload]);

  const claim = useCallback(async (level: number): Promise<PassReward[]> => {
    const body = await apiClient.request<{ granted?: PassReward[] }>("/api/v1/pass/claim", {
      method: "POST",
      body: JSON.stringify({ level }),
    });
    return (body.data as { granted?: PassReward[] } | undefined)?.granted ?? [];
  }, []);

  const applyClaim = useCallback((level: number, granted: PassReward[]) => {
    setMe((prev) => {
      if (!prev) return prev;
      const dropsWon = granted
        .filter((g) => g.kind === "drops")
        .reduce((sum, g) => sum + (g.amount ?? 0), 0);
      const newChests: PassChest[] = granted
        .filter((g) => g.kind === "chest" && g.chest_id)
        .map((g) => ({
          id: g.chest_id as string,
          level,
          mechanic: g.mechanic ?? "rarity_chest",
          created_at: new Date().toISOString(),
        }));
      return {
        ...prev,
        drops: prev.drops + dropsWon,
        unclaimed_count: Math.max(0, prev.unclaimed_count - 1),
        chests: [...prev.chests, ...newChests],
        season: {
          ...prev.season,
          levels: prev.season.levels.map((l) =>
            l.level === level ? { ...l, state: "claimed" } : l,
          ),
        },
      };
    });
  }, []);

  const openChest = useCallback(async (id: string): Promise<ChestOpenOutcome> => {
    const body = await apiClient.request<ChestOpenOutcome>(
      `/api/v1/pass/chests/${encodeURIComponent(id)}/open`,
      { method: "POST" },
    );
    return body.data as ChestOpenOutcome;
  }, []);

  const applyChestOpen = useCallback((id: string, drops: number) => {
    setMe((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        drops: prev.drops + drops,
        chests: prev.chests.filter((c) => c.id !== id),
      };
    });
  }, []);

  return {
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
  };
}
