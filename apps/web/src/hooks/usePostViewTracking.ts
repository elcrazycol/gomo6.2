import { useEffect, useRef } from "react";

/**
 * View tracking for threads and wall posts.
 *
 * A "view" is counted when a card becomes substantially visible in the viewport
 * (or when a thread page is opened). The server dedupes per unique visitor
 * (user id for authenticated callers, a persistent anonymous browser key for
 * guests), so this module only needs session-level dedupe to avoid re-firing.
 *
 * Views are batched per content type and flushed to
 * POST /api/rpc/record_wall_views / record_thread_views after a short debounce.
 */

export type ViewContentKind = "wall_post" | "thread";

const ANON_VIEWER_KEY_STORAGE = "gomo6_anon_viewer_key";
const FLUSH_DELAY_MS = 2000;
const BATCH_LIMIT = 25;

const viewedKeys = new Set<string>();
const pending: Record<ViewContentKind, string[]> = { wall_post: [], thread: [] };
let flushTimer: ReturnType<typeof setTimeout> | null = null;

export const getAnonymousViewerKey = (): string => {
  try {
    let key = window.localStorage.getItem(ANON_VIEWER_KEY_STORAGE);
    if (!key) {
      key = crypto.randomUUID();
      window.localStorage.setItem(ANON_VIEWER_KEY_STORAGE, key);
    }
    return key;
  } catch {
    return "";
  }
};

const sendBatch = (kind: ViewContentKind, ids: string[]): void => {
  if (ids.length === 0) return;
  const endpoint =
    kind === "thread" ? "/api/rpc/record_thread_views" : "/api/rpc/record_wall_views";
  const payload =
    kind === "thread"
      ? { thread_ids: ids, viewer_key: getAnonymousViewerKey() }
      : { post_ids: ids, viewer_key: getAnonymousViewerKey() };
  try {
    fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {
      // Best-effort analytics — never surface errors to the user.
    });
  } catch {
    // ignore
  }
};

export const flushContentView = (kind?: ViewContentKind): void => {
  flushTimer = null;
  const kinds: ViewContentKind[] = kind ? [kind] : ["wall_post", "thread"];
  for (const k of kinds) {
    if (pending[k].length === 0) continue;
    const ids = pending[k];
    pending[k] = [];
    sendBatch(k, ids);
  }
};

/** Back-compat alias. */
export const flushWallViews = (): void => flushContentView();

const scheduleFlush = (): void => {
  const totalPending = pending.wall_post.length + pending.thread.length;
  if (totalPending >= BATCH_LIMIT) {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    flushContentView();
    return;
  }
  if (flushTimer) return;
  flushTimer = setTimeout(() => flushContentView(), FLUSH_DELAY_MS);
};

/** Marks a thread/wall post as viewed (session dedupe) and queues it. */
export const registerContentView = (kind: ViewContentKind, id: string): void => {
  if (!id) return;
  const key = `${kind}:${id}`;
  if (viewedKeys.has(key)) return;
  viewedKeys.add(key);
  pending[kind].push(id);
  scheduleFlush();
};

export const registerWallPostView = (postId: string): void =>
  registerContentView("wall_post", postId);
export const registerThreadView = (threadId: string): void =>
  registerContentView("thread", threadId);

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    flushContentView();
  });
}

/**
 * Attaches view tracking to one card. Returns a ref to put on the card's root;
 * the hook reports the item as viewed once at least ~30% is visible.
 */
export const useContentViewTracking = (
  kind: ViewContentKind,
  id?: string | null,
  enabled = true,
) => {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!enabled || !id) return;
    if (viewedKeys.has(`${kind}:${id}`)) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            registerContentView(kind, id);
            observer.disconnect();
            break;
          }
        }
      },
      { threshold: 0.3 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [kind, id, enabled]);

  return ref;
};

/** Wall-post wrapper kept for existing call sites. */
export const usePostViewTracking = (postId?: string | null, enabled = true) =>
  useContentViewTracking("wall_post", postId, enabled);
