import { getAnonymousViewerKey } from "@/hooks/usePostViewTracking";

export type FeedEventKind = "impression" | "click";

interface FeedEventPayload {
  item_type: "thread" | "wall_post";
  item_id: string;
  event: FeedEventKind;
  position?: number;
  score?: number;
}

const pending: FeedEventPayload[] = [];
const impressed = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const FLUSH_DELAY_MS = 2000;
const BATCH_LIMIT = 25;

const flush = (): void => {
  flushTimer = null;
  if (pending.length === 0) return;
  const batch = pending.splice(0, BATCH_LIMIT);
  try {
    fetch("/api/rpc/record_feed_events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ viewer_key: getAnonymousViewerKey(), events: batch }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Best-effort analytics — never surface errors to the user.
  }
  if (pending.length > 0) scheduleFlush();
};

const scheduleFlush = (): void => {
  if (pending.length >= BATCH_LIMIT) {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    flush();
    return;
  }
  if (flushTimer) return;
  flushTimer = setTimeout(flush, FLUSH_DELAY_MS);
};

/** Logs a feed card impression once per item per page session. */
export const queueFeedImpression = (
  itemType: "thread" | "wall_post",
  itemId: string,
  position?: number,
  score?: number,
): void => {
  if (!itemId) return;
  const key = `${itemType}:${itemId}`;
  if (impressed.has(key)) return;
  impressed.add(key);
  pending.push({ item_type: itemType, item_id: itemId, event: "impression", position, score });
  scheduleFlush();
};

/** Logs a click that opened a feed item. */
export const queueFeedClick = (itemType: "thread" | "wall_post", itemId: string): void => {
  if (!itemId) return;
  pending.push({ item_type: itemType, item_id: itemId, event: "click" });
  scheduleFlush();
};

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    flush();
  });
}
