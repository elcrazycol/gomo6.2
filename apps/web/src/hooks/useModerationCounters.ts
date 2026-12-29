import { useEffect, useState } from "react";

import { apiClient } from "@/integrations/api/client";
import { wsService } from "@/services/websocket";
import type { ModerationCounters } from "@/services/ticketsApi";

const EMPTY: ModerationCounters = {
  open_reports: 0,
  open_appeals: 0,
  open_bug_tickets: 0,
  open_admin_tickets: 0,
  open_tickets: 0,
  total: 0,
};

const TTL_MS = 15_000;
export const MODERATION_COUNTERS_EVENT = "moderation-counters:changed";

let cache: { at: number; value: ModerationCounters } | null = null;
let inflight: Promise<ModerationCounters> | null = null;

async function fetchCounters(): Promise<ModerationCounters> {
  const { data } = await apiClient.rawRequest<ModerationCounters>("/api/v1/moderation/counters");
  const raw = (data ?? {}) as Partial<ModerationCounters>;
  return {
    open_reports: Number(raw.open_reports) || 0,
    open_appeals: Number(raw.open_appeals) || 0,
    open_bug_tickets: Number(raw.open_bug_tickets) || 0,
    open_admin_tickets: Number(raw.open_admin_tickets) || 0,
    open_tickets: Number(raw.open_tickets) || 0,
    total: Number(raw.total) || 0,
  };
}

/** Drop the cached pending counters and tell mounted badges to refresh. */
export function notifyModerationCountersChanged(): void {
  cache = null;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(MODERATION_COUNTERS_EVENT));
  }
}

async function loadCounters(force: boolean): Promise<ModerationCounters> {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.value;
  if (inflight) return inflight;
  inflight = fetchCounters()
    .then((value) => {
      cache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/**
 * Pending moderation counters for menu/tab badges. One module-level cache +
 * in-flight promise keeps every mounted badge on a single request; live
 * moderation WS events and local actions invalidate it.
 */
export function useModerationCounters(enabled = true): ModerationCounters | null {
  const [counters, setCounters] = useState<ModerationCounters | null>(() => cache?.value ?? null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let wsRoomHeld = false;

    const refresh = (force = false) => {
      loadCounters(force)
        .then((value) => {
          if (alive) setCounters(value);
        })
        .catch(() => {
          // Keep the last known counts (or null) silently.
        });
    };

    refresh(false);

    const onEvent = () => refresh(true);
    window.addEventListener(MODERATION_COUNTERS_EVENT, onEvent);

    const unsubs: Array<() => void> = [];
    try {
      if (typeof wsService.subscribeShared === "function") {
        wsService.subscribeShared("moderation");
        wsRoomHeld = true;
      }
    } catch {
      // Realtime is optional; polling/invalidation still works.
    }
    for (const type of ["new_report", "new_appeal", "new_ticket", "ticket_updated"] as const) {
      try {
        const unsub = wsService.on(type, onEvent);
        if (typeof unsub === "function") unsubs.push(unsub);
      } catch {
        // Ignore unavailable realtime transport.
      }
    }

    const onFocus = () => refresh(false);
    window.addEventListener("focus", onFocus);

    return () => {
      alive = false;
      window.removeEventListener(MODERATION_COUNTERS_EVENT, onEvent);
      window.removeEventListener("focus", onFocus);
      for (const unsub of unsubs) unsub();
      if (wsRoomHeld) {
        try {
          wsService.unsubscribeShared("moderation");
        } catch {
          // Ignore.
        }
      }
    };
  }, [enabled]);

  return counters ?? EMPTY;
}
