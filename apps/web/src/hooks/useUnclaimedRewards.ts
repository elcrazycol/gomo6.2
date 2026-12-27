import { useEffect } from "react";

import { useCachedQuery } from "@/hooks/useCachedQuery";
import { fetchQuestProgress } from "@/hooks/useQuests";
import { invalidateByPrefix } from "@/integrations/api/queryCache";
import { eventManager } from "@/services/eventManager";

/** Shared cache key so the header badge and the sidebar row read one fetch. */
export const unclaimedKey = (userId: string) => `quests:unclaimed:${userId}`;

async function fetchUnclaimedCount(userId: string): Promise<number> {
  const data = await fetchQuestProgress(userId);
  if (typeof data.unclaimed_count === "number") return data.unclaimed_count;
  return (data.quests ?? []).reduce(
    (n, q) => n + (q.levels ?? []).filter((l) => l.can_claim).length,
    0,
  );
}

/**
 * How many quest rewards are waiting for a claim. Served stale-while-revalidate
 * (30s TTL) and refreshed live: an achievement_unlock for this user drops the
 * entry so the badge appears within a second, and claim pages push
 * refreshUnclaimedCount() after they settle.
 */
export function useUnclaimedCount(userId: string | undefined): number {
  const { data } = useCachedQuery<number>(
    userId ? unclaimedKey(userId) : "quests:unclaimed:guest",
    () => fetchUnclaimedCount(userId as string),
    { enabled: !!userId, ttlMs: 30_000 },
  );

  useEffect(() => {
    if (!userId) return;
    const refresh = () => invalidateByPrefix(unclaimedKey(userId));
    const matchesUser = (data: { user_id?: string } | undefined) =>
      !data?.user_id || data.user_id === userId;
    const off = eventManager.on("new_notification", (message) => {
      const notif = message.data as { type?: string; user_id?: string } | undefined;
      if (!notif || notif.type !== "achievement_unlock") return;
      if (!matchesUser(notif)) return;
      refresh();
    });
    const offProgress = eventManager.on("progress_updated", (message) => {
      const data = message.data as { user_id?: string } | undefined;
      if (!matchesUser(data)) return;
      refresh();
    });
    const offConnected = eventManager.on("connected", refresh);
    return () => {
      off();
      offProgress();
      offConnected();
    };
  }, [userId]);

  return data ?? 0;
}

/** Drop the badge entry so every reader refetches at once (call after claim). */
export function refreshUnclaimedCount(userId: string | undefined): void {
  if (!userId) return;
  invalidateByPrefix(unclaimedKey(userId));
}
