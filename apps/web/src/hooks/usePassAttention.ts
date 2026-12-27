import { useEffect } from "react";

import { useCachedQuery } from "@/hooks/useCachedQuery";
import { apiClient } from "@/integrations/api/client";
import { invalidateByPrefix } from "@/integrations/api/queryCache";
import { wsService } from "@/services/websocket";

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
 * Pass section attention: completed daily quests waiting to be claimed
 * (`daily_ready`) plus reached-but-unclaimed pass rewards (`pass_ready`). The
 * visible badge counts completed daily quests only — pass rewards are handled
 * on the Pass tab and must not keep a number pinned next to «Пропуск» forever.
 * Served with a short TTL and dropped on progress hints / after claims
 * (refreshPassAttention).
 */
export function usePassAttention(userId: string | undefined): PassAttention {
  const { data } = useCachedQuery<PassAttention>(
    userId ? passAttentionKey(userId) : "pass:attention:guest",
    fetchPassAttention,
    { enabled: !!userId, ttlMs: 30_000 },
  );

  useEffect(() => {
    if (!userId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        invalidateByPrefix(passAttentionKey(userId));
      }, 150);
    };
    const matchesUser = (message: { data?: unknown }) => {
      const data = message.data as { user_id?: string } | undefined;
      return !data?.user_id || data.user_id === userId;
    };
    // Subscribe directly to wsService: eventManager.cleanup() clears its
    // handler map on auth/account transitions, which silently left this badge
    // without realtime updates until the next 30s TTL/refetch.
    const offNotif = wsService.on("new_notification", (message) => {
      const notif = message.data as { type?: string; user_id?: string } | undefined;
      if (!notif || notif.type !== "achievement_unlock") return;
      if (notif.user_id && notif.user_id !== userId) return;
      refresh();
    });
    // Daily quest completion is not an achievement notification: the backend
    // pushes a dedicated progress hint when content actions or claims change
    // pass/daily state, so the dot/badge appears right away.
    const offProgress = wsService.on("progress_updated", (message) => {
      if (!matchesUser(message)) return;
      refresh();
    });
    // Events missed while the socket was down never reached the handlers;
    // reconcile the badge when the connection comes back.
    const offConnected = wsService.on("connected", () => refresh());
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const onFocus = () => refresh();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onFocus);
    window.addEventListener("pageshow", onFocus);
    return () => {
      offNotif();
      offProgress();
      offConnected();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onFocus);
      window.removeEventListener("pageshow", onFocus);
      if (timer) clearTimeout(timer);
    };
  }, [userId]);

  return data ?? EMPTY;
}

/** Drop the cached attention count so the dot/badge refetch at once. */
export function refreshPassAttention(userId: string | undefined): void {
  if (!userId) return;
  invalidateByPrefix(passAttentionKey(userId));
}
