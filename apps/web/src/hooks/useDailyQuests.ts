import { useCallback, useEffect, useRef, useState } from "react";
import { apiClient, type ApiClientError } from "@/integrations/api/client";
import { eventManager } from "@/services/eventManager";

/** HTTP status of an apiClient failure, if any. */
export function dailyErrorStatus(err: unknown): number | undefined {
  return (err as ApiClientError | undefined)?.status;
}

export interface DailyReward {
  kind: "gems" | "drops" | "chest";
  amount?: number;
  mechanic?: string;
  chest_id?: string;
}

export interface DailyQuest {
  key: string;
  name_key: string;
  desc_key: string;
  threshold: number;
  progress: number;
  completed: boolean;
  claimed: boolean;
  can_claim: boolean;
  /** Activity Pass XP granted for this quest (scaled to its difficulty). */
  xp: number;
  rewards: DailyReward[];
}

interface DailyProgressResponse {
  day: string;
  quests: DailyQuest[];
  unclaimed_count: number;
  drops: number;
  /** What yesterday's settle credited just now (nil when nothing was owed). */
  auto_granted?: DailyReward[];
}

const EMPTY: DailyProgressResponse = {
  day: "",
  quests: [],
  unclaimed_count: 0,
  drops: 0,
};

async function fetchDaily(): Promise<DailyProgressResponse> {
  const body = await apiClient.request<DailyProgressResponse>("/api/v1/quests/daily");
  const data = body.data as DailyProgressResponse | undefined;
  if (!data || !Array.isArray(data.quests)) return EMPTY;
  return { ...EMPTY, ...data, quests: data.quests };
}

/** localStorage key tracking whether the user has seen a given daily set. */
export function dailySeenKey(userId: string): string {
  return `daily:seen:${userId}`;
}

/**
 * Daily quests for the page: today's five creative tasks. Mutations patch the
 * local state surgically (claim); reload() is the initial load and the
 * conflict re-sync path. Every read settles yesterday server-side, so the
 * first load of the day may already contain auto-grants.
 */
export function useDailyQuests(userId: string | undefined) {
  const [day, setDay] = useState("");
  const [quests, setQuests] = useState<DailyQuest[]>([]);
  const [unclaimed, setUnclaimed] = useState(0);
  const [drops, setDrops] = useState(0);
  const [autoGranted, setAutoGranted] = useState<DailyReward[]>([]);
  const [loading, setLoading] = useState(Boolean(userId));
  const firstLoad = useRef(true);
  const loadSeq = useRef(0);
  useEffect(() => {
    loadSeq.current += 1;
    firstLoad.current = true;
  }, [userId]);

  const reload = useCallback(async () => {
    if (!userId) return;
    const seq = ++loadSeq.current;
    const initial = firstLoad.current;
    if (initial) setLoading(true);
    try {
      const data = await fetchDaily();
      if (seq !== loadSeq.current) return;
      setDay(data.day ?? "");
      setQuests(data.quests ?? []);
      setUnclaimed(data.unclaimed_count ?? 0);
      setDrops(data.drops ?? 0);
      setAutoGranted(data.auto_granted ?? []);
    } catch {
      // Background refresh failure keeps the already painted day/quests.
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

  // Live updates: quest progress lands asynchronously after the user's
  // actions; the unlock toast arrives over WS at commit time. Refetch the
  // day silently on unlocks (debounced) so the page never shows stale bars.
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!userId) return;
    const schedule = () => {
      if (reloadTimer.current) return;
      reloadTimer.current = setTimeout(() => {
        reloadTimer.current = null;
        void reload();
      }, 300);
    };
    const off = eventManager.on("new_notification", (message) => {
      const notif = message.data as { type?: string; user_id?: string } | undefined;
      if (!notif || notif.type !== "achievement_unlock") return;
      if (notif.user_id && notif.user_id !== userId) return;
      schedule();
    });
    // Content actions change the daily counters in the source tables without
    // creating an unlock notification — the backend pushes this hint after
    // recording the event so open quest pages refresh on their own.
    const offProgress = eventManager.on("progress_updated", (message) => {
      const data = message.data as { user_id?: string } | undefined;
      if (data?.user_id && data.user_id !== userId) return;
      schedule();
    });
    const offConnected = eventManager.on("connected", schedule);
    const onVisible = () => {
      if (document.visibilityState === "visible") schedule();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", schedule);
    return () => {
      off();
      offProgress();
      offConnected();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", schedule);
      if (reloadTimer.current) {
        clearTimeout(reloadTimer.current);
        reloadTimer.current = null;
      }
    };
  }, [userId, reload]);

  const claim = useCallback(
    async (questKey: string): Promise<DailyReward[]> => {
      const body = await apiClient.request<{ granted?: DailyReward[] }>(
        "/api/v1/quests/daily/claim",
        { method: "POST", body: JSON.stringify({ quest_key: questKey }) },
      );
      const data = body.data as { granted?: DailyReward[] } | undefined;
      return data?.granted ?? [];
    },
    [],
  );

  const applyClaim = useCallback((questKey: string, granted: DailyReward[]) => {
    setQuests((prev) =>
      prev.map((q) =>
        q.key !== questKey ? q : { ...q, claimed: true, can_claim: false },
      ),
    );
    setUnclaimed((n) => Math.max(0, n - 1));
    const dropsWon = granted
      .filter((g) => g.kind === "drops")
      .reduce((sum, g) => sum + (g.amount ?? 0), 0);
    if (dropsWon > 0) setDrops((g) => g + dropsWon);
  }, []);

  return {
    day,
    quests,
    unclaimed,
    drops,
    autoGranted,
    loading,
    claim,
    reload,
    applyClaim,
  };
}
