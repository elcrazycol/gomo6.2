import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { motion, useReducedMotion } from "motion/react";
import { useProfileInvalidation } from "@/hooks/useProfileInvalidation";
import { FeedThreadCard, type FeedThread } from "@/components/FeedThreadCard";
import { FeedWallPostCard } from "@/components/FeedWallPostCard";
import { PostStream } from "@/components/post/PostCardChrome";
import { PentagramLoader } from "@/components/PentagramLoader";
import { Lightbox, type LightboxItem } from "@/components/Lightbox";
import type { WallPost } from "@/utils/wallNormalizers";
import { wsService, type WebSocketMessageType } from "@/services/websocket";
import { useLoadingBarStore } from "@/stores/loadingBarStore";
import { feedItemToThread, feedItemToWallPost } from "@/utils/threadFeedItem";
import { STREAM_CASCADE_VARIANTS, STREAM_ITEM_VARIANTS } from "@/lib/motion";
import { ThreadFeedSkeleton } from "@/components/skeletons/ContentSkeletons";
import {
  readFeedPageCache,
  writeFeedPageCache,
} from "@/components/feed/feedPageCache";

/** One unified feed item as returned by GET /api/v1/feed. */
interface FeedItem {
  item_type: "thread" | "wall_post";
  item_id: string;
  /** Public number of the item, for /thread/<n> and /profile/<n>/wall/<n>. */
  public_id?: number | null;
  /** The wall owner's number (wall posts only). */
  user_public_id?: number | null;
  score: number;
  created_at: string;
  updated_at?: string | null;
  title?: string | null;
  content?: string | null;
  content_json?: unknown;
  image_url?: string | null;
  image_urls?: string[] | null;
  attachments?: unknown;
  tags?: Record<string, string> | null;
  post_count?: number | null;
  author_id?: string | null;
  author?: {
    username: string;
    public_id?: number | null;
    display_name?: string | null;
    nickname_emoji_id?: string | null;
    is_anonymous: boolean;
    avatar_url?: string | null;
  } | null;
  board_id?: string | null;
  boards?: {
    slug: string;
    name: string;
    is_gomosub: boolean;
  } | null;
  section?: {
    id: string;
    slug: string;
    name: string;
    icon?: string | null;
    is_nsfw?: boolean;
  } | null;
  subsection?: {
    id: string;
    slug: string;
    name: string;
  } | null;
  wall_user_id?: string | null;
  likes_count: number;
  comments_count: number;
  reposts_count: number;
  liked_by_viewer: boolean;
  views_count: number;
}

interface ThreadFeedProps {
  currentUserId: string | null;
  currentUsername: string;
  currentUserColor?: string;
  limit?: number;
  /** Fired once the first page has settled (content or empty). Lets the parent
   *  keep the previous view on screen until the feed is actually ready, so
   *  switching to it never flashes a skeleton. */
  onReady?: () => void;
  /** Disable the first-page cascade when the user selected no-motion or the
   *  browser is already animating the route swap. */
  animateEntrance?: boolean;
}

const PULL_THRESHOLD = 60;
const INITIAL_CASCADE_LIMIT = 3;

/**
 * Unified personalized feed (threads + wall posts).
 *
 * GET /api/v1/feed returns a reverse-chronological mix (with light
 * personalization + popularity fallback, see migration 104_feed_v2.sql) scored
 * per viewer. Pagination is keyset-based via a `before=<score>:<item_id>`
 * cursor, and pull-to-refresh / focus / websocket events fetch newer items via
 * `since=<RFC3339>`, surfaced as an X-style "N новых постов" pill.
 */
export const ThreadFeed = ({
  currentUserId,
  currentUsername,
  currentUserColor,
  limit = 20,
  onReady,
  animateEntrance = true,
}: ThreadFeedProps) => {
  const prefersReducedMotion = useReducedMotion();
  const [cachedPage] = useState(() => readFeedPageCache<FeedItem>(currentUserId, limit));
  const [items, setItems] = useState<FeedItem[]>(() => cachedPage?.items ?? []);
  const [loading, setLoading] = useState(true);
  const [initialPageReady, setInitialPageReady] = useState(Boolean(cachedPage));
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(cachedPage?.hasMore ?? true);
  const [pendingNew, setPendingNew] = useState<FeedItem[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [pullDistance, setPullDistance] = useState(0);
  const [galleryItems, setGalleryItems] = useState<LightboxItem[] | null>(null);
  const [galleryIndex, setGalleryIndex] = useState(0);

  // Latest-value refs so the long-lived websocket/observer/focus handlers never
  // close over stale state.
  const itemsRef = useRef<FeedItem[]>(cachedPage?.items ?? []);
  const pendingRef = useRef<FeedItem[]>([]);
  const newestMsRef = useRef<number | null>(null);
  const loadingRef = useRef(true);
  const loadingMoreRef = useRef(false);
  const hasMoreRef = useRef(cachedPage?.hasMore ?? true);
  // Kept in a ref so `onReady` is never a loadInitial dependency — a fresh
  // callback identity each render would re-run the load effect forever.
  const onReadyRef = useRef(onReady);
  const initialPagePendingRef = useRef(!cachedPage);
  const readyReportedRef = useRef(false);
  const warmCachePendingRef = useRef(Boolean(cachedPage));
  const cachedItemIdsRef = useRef(new Set((cachedPage?.items ?? []).map((item) => item.item_id)));
  const cachedNewestMsRef = useRef(
    cachedPage?.items.reduce(
      (newest, item) => {
        const createdAt = Date.parse(item.created_at);
        return Number.isFinite(createdAt) ? Math.max(newest, createdAt) : newest;
      },
      0,
    ) ?? 0,
  );

  const observerRef = useRef<IntersectionObserver>();
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const nextLoadMoreAtRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const newCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const createdMs = useCallback((it: FeedItem) => Date.parse(it.created_at), []);

  useEffect(() => { itemsRef.current = items; }, [items]);
  useEffect(() => { pendingRef.current = pendingNew; }, [pendingNew]);
  useEffect(() => { loadingRef.current = loading; }, [loading]);
  useEffect(() => { loadingMoreRef.current = loadingMore; }, [loadingMore]);
  useEffect(() => { hasMoreRef.current = hasMore; }, [hasMore]);
  useEffect(() => { onReadyRef.current = onReady; }, [onReady]);
  const reportReady = useCallback(() => {
    if (readyReportedRef.current) return;
    readyReportedRef.current = true;
    onReadyRef.current?.();
  }, []);
  useEffect(() => {
    if (cachedPage) reportReady();
  }, [cachedPage, reportReady]);
  useEffect(() => {
    newestMsRef.current = items.length ? Math.max(...items.map(createdMs)) : null;
  }, [items, createdMs]);

  // The newest item the viewer has actually been shown, persisted per user. A
  // stale (cached) feed page can be older than what they already saw; without
  // this the "N новых постов" pill keeps re-offering items already seen.
  const seenKey = `gomo6:feed-last-seen:${currentUserId ?? "anon"}`;
  const seenRef = useRef(0);
  useEffect(() => {
    const raw = Number(localStorage.getItem(seenKey));
    seenRef.current = Number.isFinite(raw) ? raw : 0;
  }, [seenKey]);
  const advanceSeen = useCallback((ms: number) => {
    if (!Number.isFinite(ms) || ms <= seenRef.current) return;
    seenRef.current = ms;
    try {
      localStorage.setItem(seenKey, String(ms));
    } catch {
      // ignore (private mode / quota)
    }
  }, [seenKey]);

  const handleImageClick = useCallback((items: LightboxItem[], idx: number) => {
    setGalleryItems(items);
    setGalleryIndex(idx);
  }, []);

  type FeedRow =
    | { key: string; kind: "thread"; thread: FeedThread; likesCount: number; likedByViewer: boolean }
    | { key: string; kind: "wall"; post: WallPost };
  // Converted rows are memoized: without this every ThreadFeed render
  // (pull-distance pixel, loading flags, new-post pill) rebuilds all twenty
  // card models with fresh identities, busting every useMemo inside the cards.
  const rows = useMemo<FeedRow[]>(
    () =>
      items.map((item) =>
        item.item_type === "thread"
          ? {
              key: `thread-${item.item_id}`,
              kind: "thread",
              thread: feedItemToThread(item),
              likesCount: item.likes_count,
              likedByViewer: item.liked_by_viewer,
            }
          : { key: `wall-${item.item_id}`, kind: "wall", post: feedItemToWallPost(item) },
      ),
    [items],
  );

  const loadInitial = useCallback(async () => {
    setLoading(true);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const { begin, end } = useLoadingBarStore.getState();
    begin();
    try {
      const response = await fetch(`/api/v1/feed?limit=${limit + 1}`, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      let feedItems = (result.data || []) as FeedItem[];

      const hasMoreData = feedItems.length > limit;
      if (hasMoreData) {
        feedItems = feedItems.slice(0, limit);
      }

      const warmCachePending = warmCachePendingRef.current;
      const newSinceCache = warmCachePending
        ? feedItems.filter(
            (item) =>
              !cachedItemIdsRef.current.has(item.item_id) &&
              Date.parse(item.created_at) > cachedNewestMsRef.current,
          )
        : [];

      if (warmCachePending && newSinceCache.length > 0) {
        // Keep the cached page in place and let the existing "new posts" pill
        // reveal the newer rows only when the reader asks for them.
        setPendingNew((previous) => {
          const seen = new Set(previous.map((item) => item.item_id));
          return [
            ...newSinceCache.filter((item) => !seen.has(item.item_id)),
            ...previous,
          ];
        });
        setHasMore(hasMoreData);
      } else {
        // Skip the commit when the fresh page is identical (same rows, same
        // like state): a redundant setItems re-renders all twenty cards in
        // the middle of the entrance and drops its frames.
        const prev = itemsRef.current;
        const unchanged =
          prev.length === feedItems.length &&
          feedItems.every((item, i) => {
            const p = prev[i];
            return (
              p !== undefined &&
              p.item_id === item.item_id &&
              p.likes_count === item.likes_count &&
              p.liked_by_viewer === item.liked_by_viewer
            );
          });
        if (!unchanged) {
          itemsRef.current = feedItems;
          setItems(feedItems);
        }
        setHasMore(hasMoreData);
        writeFeedPageCache(currentUserId, limit, feedItems, hasMoreData);
        if (feedItems.length > 0) advanceSeen(Math.max(...feedItems.map(createdMs)));
      }
      warmCachePendingRef.current = false;
    } catch (error) {
      if ((error as Error).name === "AbortError") return;
      console.error("Error loading feed:", error);
    } finally {
      end();
      // Only the LATEST request may end the loading state. A superseded one
      // (StrictMode's double mount, or the auth session resolving and changing
      // `loadInitial`'s identity) used to flip loading off while `items` was
      // still empty — flashing «В ленте пока пусто» for a frame before the real
      // data landed.
      if (abortRef.current === controller) {
        setLoading(false);
        if (initialPagePendingRef.current) {
          initialPagePendingRef.current = false;
          setInitialPageReady(true);
        }
        reportReady();
      }
    }
  }, [limit, currentUserId, advanceSeen, createdMs, reportReady]);

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || !hasMoreRef.current) return;

    const current = itemsRef.current;
    const last = current[current.length - 1];
    if (!last) return;

    setLoadingMore(true);
    try {
      const cursor = `${last.score}:${last.item_id}`;
      const response = await fetch(`/api/v1/feed?limit=${limit + 1}&before=${encodeURIComponent(cursor)}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      let feedItems = (result.data || []) as FeedItem[];

      const hasMoreData = feedItems.length > limit;
      if (hasMoreData) {
        feedItems = feedItems.slice(0, limit);
      }
      if (feedItems.length === 0) {
        setHasMore(false);
        return;
      }

      setItems(prev => {
        const seen = new Set(prev.map(p => p.item_id));
        const added = feedItems.filter(f => !seen.has(f.item_id));
        return [...prev, ...added];
      });
      setHasMore(hasMoreData);
    } catch (error) {
      if ((error as Error).name === "AbortError") return;
      nextLoadMoreAtRef.current = Date.now() + 15 * 1000;
      console.error("Error loading more feed:", error);
    } finally {
      setLoadingMore(false);
    }
  }, [limit]);

  // Fetch items newer than the newest item we already hold (the pull-to-refresh
  // / focus / websocket "new posts" check). Results are parked in `pendingNew`
  // and shown as an X-style pill instead of jumping the scroll position.
  const checkForNew = useCallback(async () => {
    // Never re-offer items already shown to the viewer (see seenRef).
    const newest = Math.max(newestMsRef.current ?? 0, seenRef.current);
    if (newest <= 0) return;
    const since = new Date(newest).toISOString();
    try {
      const response = await fetch(`/api/v1/feed?limit=50&since=${encodeURIComponent(since)}`);
      if (!response.ok) return;
      const result = await response.json();
      const fresh = ((result.data || []) as FeedItem[]).filter(it => createdMs(it) > newest);
      if (fresh.length === 0) return;
      setPendingNew(prev => {
        const seen = new Set(prev.map(p => p.item_id));
        return [...prev, ...fresh.filter(f => !seen.has(f.item_id))];
      });
    } catch {
      // Background poll — network errors here are non-fatal and stay silent.
    }
  }, [createdMs]);

  const showNew = useCallback(() => {
    const pending = pendingRef.current;
    if (pending.length === 0) return;

    // Mark everything about to be shown as seen so it never re-appears.
    advanceSeen(Math.max(...pending.map(createdMs)));

    const current = itemsRef.current;
    const seen = new Set(current.map((item) => item.item_id));
    const added = pending.filter((item) => !seen.has(item.item_id));
    const nextItems = [...added, ...current];
    itemsRef.current = nextItems;
    setItems(nextItems);
    writeFeedPageCache(currentUserId, limit, nextItems.slice(0, limit), hasMoreRef.current);
    setPendingNew([]);
  }, [advanceSeen, createdMs, currentUserId, limit]);

  useEffect(() => {
    loadInitial();
    return () => { abortRef.current?.abort(); };
  }, [loadInitial]);

  // Reload when the current user edits their profile: the nickname emoji is
  // embedded in the feed payload and would otherwise stay stale.
  useProfileInvalidation(() => { loadInitial(); });

  // Debounced "check for new" shared by websocket events (new_thread/new_post
  // reach the global feed room) so a burst of events triggers one poll.
  const scheduleNewCheck = useCallback(() => {
    if (newCheckTimerRef.current) clearTimeout(newCheckTimerRef.current);
    newCheckTimerRef.current = setTimeout(() => { checkForNew(); }, 3000);
  }, [checkForNew]);

  useEffect(() => {
    const events: WebSocketMessageType[] = ["new_post", "new_thread"];
    const unsubs = events.map(evt => wsService.on(evt, () => { scheduleNewCheck(); }));
    return () => { unsubs.forEach(u => u()); };
  }, [scheduleNewCheck]);

  // A wall post deleted elsewhere (owner's wall, another tab) must leave an
  // already-mounted feed at once — not on the next refetch. Threads have no
  // delete broadcast, so this covers the wall-post half of the unified feed.
  useEffect(() => {
    const unsubscribe = wsService.on("delete_wall_post", (message) => {
      if (!message.data) return;
      try {
        const payload = typeof message.data === "string" ? JSON.parse(message.data) : message.data;
        const id = String((payload as { id?: unknown } | null)?.id ?? "");
        if (!id) return;
        const nextItems = itemsRef.current.filter(
          (item) => !(item.item_type === "wall_post" && item.item_id === id),
        );
        itemsRef.current = nextItems;
        setItems(nextItems);
        writeFeedPageCache(currentUserId, limit, nextItems.slice(0, limit), hasMoreRef.current);
        setPendingNew(prev => prev.filter(it => !(it.item_type === "wall_post" && it.item_id === id)));
      } catch {
        // Malformed payload — the next poll reconciles the feed anyway.
      }
    });
    return () => unsubscribe();
  }, [currentUserId, limit]);

  useEffect(() => {
    const onFocus = () => { checkForNew(); };
    const onVisibility = () => {
      if (document.visibilityState === "visible") checkForNew();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [checkForNew]);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          entries[0].isIntersecting &&
          hasMore &&
          !loadingMore &&
          !loading &&
          Date.now() >= nextLoadMoreAtRef.current
        ) {
          loadMore();
        }
      },
      { threshold: 0.1 }
    );

    if (loadMoreRef.current) {
      observer.observe(loadMoreRef.current);
    }

    observerRef.current = observer;

    return () => {
      if (observerRef.current) {
        observerRef.current.disconnect();
      }
    };
  }, [hasMore, loadingMore, loading, loadMore]);

  // ── Pull-to-refresh (touch, from the top of the page) ─────────────────────
  const onTouchStart = (e: React.TouchEvent) => {
    touchStartYRef.current = window.scrollY <= 0 ? e.touches[0].clientY : null;
  };

  const onTouchMove = (e: React.TouchEvent) => {
    if (touchStartYRef.current == null) return;
    const delta = e.touches[0].clientY - touchStartYRef.current;
    // Whole-feed re-render per pixel is the jank: commit only when the
    // rounded distance actually changed (indicator moves in 1px steps anyway).
    const next = delta > 0 && window.scrollY <= 0 ? Math.min(Math.round(delta), 90) : 0;
    setPullDistance((prev) => (prev === next ? prev : next));
  };

  const onTouchEnd = async () => {
    if (touchStartYRef.current == null) return;
    const shouldRefresh = pullDistance >= PULL_THRESHOLD;
    touchStartYRef.current = null;
    setPullDistance(0);
    if (shouldRefresh) {
      setRefreshing(true);
      await checkForNew();
      setRefreshing(false);
    }
  };

  // Initial loading uses card-shaped placeholders. Once there is content, a
  // background revalidation keeps it mounted instead of flashing the skeleton.
  if (loading && items.length === 0 && !initialPageReady) {
    return <ThreadFeedSkeleton />;
  }

  // The cascade is the app's signature: it plays on every feed mount,
  // cached or cold. Tweens are short and deterministic, rows are memoized,
  // so the replay costs one quick pass instead of a spring pile-up.
  const runInitialCascade =
    initialPageReady && animateEntrance && !prefersReducedMotion;

  return (
    <>
      <motion.div
        variants={STREAM_CASCADE_VARIANTS}
        initial={runInitialCascade ? "hidden" : false}
        animate={runInitialCascade ? "show" : undefined}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
      >
        {(refreshing || pullDistance > 0) && (
          <div
            className="flex items-center justify-center py-2 text-sm text-muted-foreground"
            style={{ transform: `translateY(${pullDistance / 3}px)` }}
          >
            <PentagramLoader size="sm" />
            <span className="ml-2">
              {refreshing ? "Обновляем…" : "Потяни, чтобы обновить"}
            </span>
          </div>
        )}

        {pendingNew.length > 0 && (
          <button
            type="button"
            onClick={showNew}
            className="sticky top-16 z-10 mx-auto mb-3 flex w-fit items-center gap-2 rounded-full border border-primary/40 bg-primary px-4 py-2 text-[13px] font-semibold text-primary-foreground shadow-lg shadow-primary/20 backdrop-blur transition hover:brightness-110"
          >
            Показать {pendingNew.length} новых {pendingNew.length === 1 ? "пост" : "постов"}
          </button>
        )}

        {rows.length === 0 ? (
          <div className="rounded-[var(--card-radius)] border border-dashed border-border/70 bg-surface/40 px-6 py-14 text-center">
            <p className="text-[17px] font-semibold">В ленте пока пусто</p>
            <p className="mx-auto mt-1.5 max-w-sm text-sm leading-6 text-muted-foreground">
              {currentUserId
                ? "Лайкай записи и заходи в g-сабы — рекомендации подстроятся под тебя"
                : "Здесь появятся свежие записи из разделов и со стен"}
            </p>
          </div>
        ) : (
          <PostStream>
            {rows.map((row, index) => {
              const rowVariants = runInitialCascade && index < INITIAL_CASCADE_LIMIT
                ? STREAM_ITEM_VARIANTS
                : undefined;
              if (row.kind === "thread") {
                return (
                  <motion.div
                    key={row.key}
                    data-motion={rowVariants ? "cascade-row" : undefined}
                    variants={rowVariants}
                  >
                    <FeedThreadCard
                      thread={row.thread}
                      currentUserId={currentUserId}
                      currentUsername={currentUsername}
                      currentUserColor={currentUserColor}
                      initialLikesCount={row.likesCount}
                      initialUserLiked={row.likedByViewer}
                      onImageClick={handleImageClick}
                    />
                  </motion.div>
                );
              }
              return (
                <motion.div
                  key={row.key}
                  data-motion={rowVariants ? "cascade-row" : undefined}
                  variants={rowVariants}
                >
                  <FeedWallPostCard
                    post={row.post}
                    currentUserId={currentUserId}
                    currentUsername={currentUsername}
                    currentUserColor={currentUserColor}
                    onImageClick={handleImageClick}
                  />
                </motion.div>
              );
            })}
          </PostStream>
        )}

        <div ref={loadMoreRef} className="py-4">
          {loadingMore && (
            <div className="flex justify-center">
              <PentagramLoader size="md" />
            </div>
          )}
          {!hasMore && items.length > 0 && (
            <div className="py-4 text-center text-[13px] text-muted-foreground">
              Больше контента нет
            </div>
          )}
        </div>
      </motion.div>

      {!!galleryItems && (
        <Lightbox
          items={galleryItems}
          initialIndex={galleryIndex}
          onClose={() => setGalleryItems(null)}
        />
      )}
    </>
  );
};
