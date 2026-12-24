import { useEffect } from "react";

import { useCachedQuery } from "@/hooks/useCachedQuery";
import { apiClient } from "@/integrations/api/client";
import { invalidateByPrefix } from "@/integrations/api/queryCache";
import { eventManager } from "@/services/eventManager";

export const passAttentionKey = (userId: string) => `pass:attention:${userId}`;

export interface PassAttention {
  /** Completed daily quests waiting to be claimed. */
  daily_ready: number;
  /** Reached Activity Pass reward levels waiting to be claimed. */
  pass_ready: number;
  total: number;
}

const EMPTY: PassAttention = { daily_ready: 0, pass_ready: 0, total: 0 };

async function fetchPassAttention(): Promise<PassAttention> {
  const body = await apiClient.request<PassAttention>("/api/v1/pass/attention");
  const data = body.data as PassAttention | undefined;
  if (!data || typeof data.total !== "number") return EMPTY;
  return {
    daily_ready: data.daily_ready ?? 0,
    pass_ready: data.pass_ready ?? 0,
    total: data.total ?? 0,
  };
}

/**
 * How many things are waiting in the Pass section: completed daily quests +
 * reached-but-unclaimed pass rewards. Drives the small dot on the menu/Pass
 * entry and the numeric badge on the «Пропуск» menu row. Served
 * stale-while-revalidate (30s TTL) and dropped on achievement unlocks / after
 * claims (refreshPassAttention).
 */
export function usePassAttention(userId: string | undefined): PassAttention {
  const { data } = useCachedQuery<PassAttention>(
    userId ? passAttentionKey(userId) : "pass:attention:guest",
    fetchPassAttention,
    { enabled: !!userId, ttlMs: 30_000 },
  );

  useEffect(() => {
    if (!userId) return;
    const off = eventManager.on("new_notification", (message) => {
      const notif = message.data as { type?: string; user_id?: string } | undefined;
      if (!notif || notif.type !== "achievement_unlock") return;
      if (notif.user_id && notif.user_id !== userId) return;
      invalidateByPrefix(passAttentionKey(userId));
    });
    return off;
  }, [userId]);

  return data ?? EMPTY;
}

/** Drop the cached attention count so the dot/badge refetch at once. */
export function refreshPassAttention(userId: string | undefined): void {
  if (!userId) return;
  invalidateByPrefix(passAttentionKey(userId));
}
