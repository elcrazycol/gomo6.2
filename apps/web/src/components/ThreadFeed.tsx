import { useState, useEffect, useCallback, useMemo, useRef, useLayoutEffect } from "react";
import { apiClient } from "@/integrations/api/client";
import { queueFeedImpression } from "@/services/feedEvents";
import { useReducedMotion } from "motion/react";
import { useProfileInvalidation } from "@/hooks/useProfileInvalidation";
import { FeedThreadCard, type FeedThread } from "@/components/FeedThreadCard";
import { FeedWallPostCard } from "@/components/FeedWallPostCard";
import { PostStream } from "@/components/post/PostCardChrome";
import { PentagramLoader } from "@/components/PentagramLoader";
import { Lightbox, type LightboxItem } from "@/components/Lightbox";
import type { WallPost } from "@/utils/wallNormalizers";
import { wsService } from "@/services/websocket";
import { useLoadingBarStore } from "@/stores/loadingBarStore";
import { feedItemToThread, feedItemToWallPost } from "@/utils/threadFeedItem";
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
  tags?: Record<string, unknown> | null;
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
  vote_score?: number;
  my_vote?: number;
  upvotes_count?: number;
  downvotes_count?: number;
  views_count: number;
}

/** Wall posts are guestbook entries and never appear in the recommendation feed. */
const onlyThreads = (items: FeedItem[]): FeedItem[] =>
  items.filter((item) => item.item_type === "thread");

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

/** Wraps one feed row and logs an impression once it is substantially visible. */
const FeedObservedRow = ({
  itemType,
  itemId,
  position,
  score,
  rowProps,
  children,
}: {
  itemType: "thread" | "wall_post";
  itemId: string;
  position: number;
  score: number;
  rowProps: Record<string, unknown>;
  children: React.ReactNode;
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          queueFeedImpression(itemType, itemId, position, score);
          observer.disconnect();
        }
      },
      { threshold: 0.5 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [itemType, itemId, position, score]);
  return (
    <div ref={ref} data-feed-row="" {...rowProps}>
      {children}
    </div>
  );
};

/**
 * Unified personalized feed (threads + wall posts).
 *
 * GET /api/v1/feed returns a reverse-chronological mix (with light
 * personalization + popularity fallback, see migration 104_feed_v2.sql) scored
 * per viewer. Pagination is keyset-based via a `before=<score>:<item_id>`
 * cursor. A cached first page paints instantly and is replaced by the fresh
 * response on mount; there is no pull-to-refresh gesture and no stale "new
 * posts" pill (both were removed: the pill re-appeared after reloads and
 * prepending rows produced blank cards).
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
  const [cachedPage] = useState(() => {
    const cached = readFeedPageCache<FeedItem>(currentUserId, limit);
    if (!cached) return null;
    const threads = onlyThreads(cached.items);
    if (threads.length === 0) return null;
    return { ...cached, items: threads };
  });
  const [items, setItems] = useState<FeedItem[]>(() => cachedPage?.items ?? []);
  const [loading, setLoading] = useState(true);
  const [initialPageReady, setInitialPageReady] = useState(Boolean(cachedPage));
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(cachedPage?.hasMore ?? true);
  const [galleryItems, setGalleryItems] = useState<LightboxItem[] | null>(null);
  const [galleryIndex, setGalleryIndex] = useState(0);
  // Number of leading rows that fit in the first viewport — only those play
  // the entrance cascade; everything below stays static.
  const [cascadeCount, setCascadeCount] = useState(0);
  const cascadeComputedRef = useRef(false);
  const feedRootRef = useRef<HTMLDivElement>(null);

  // Latest-value refs so the long-lived websocket/observer handlers never
  // close over stale state.
  const itemsRef = useRef<FeedItem[]>(cachedPage?.items ?? []);
  const loadingRef = useRef(true);
  const loadingMoreRef = useRef(false);
  const hasMoreRef = useRef(cachedPage?.hasMore ?? true);
  // Kept in a ref so `onReady` is never a loadInitial dependency — a fresh
  // callback identity each render would re-run the load effect forever.
  const onReadyRef = useRef(onReady);
  const initialPagePendingRef = useRef(!cachedPage);
  const readyReportedRef = useRef(false);

  const observerRef = useRef<IntersectionObserver>();
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const nextLoadMoreAtRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => { itemsRef.current = items; }, [items]);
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

  const handleImageClick = useCallback((items: LightboxItem[], idx: number) => {
    setGalleryItems(items);
    setGalleryIndex(idx);
  }, []);

  type FeedRow =
    | {
        key: string;
        kind: "thread";
        thread: FeedThread;
        score: number;
        voteScore: number;
        myVote: number;
        upvotesCount?: number;
        downvotesCount?: number;
      }
    | { key: string; kind: "wall"; post: WallPost; score: number };
  // Converted rows are memoized: without this every ThreadFeed render
  // (loading flags, gallery state) rebuilds all twenty card models with fresh
  // identities, busting every useMemo inside the cards.
  const rows = useMemo<FeedRow[]>(
    () =>
      items.map((item) =>
        item.item_type === "thread"
          ? {
              key: `thread-${item.item_id}`,
              kind: "thread",
              thread: feedItemToThread(item),
              score: Number(item.score ?? 0),
              voteScore: Number(item.vote_score ?? 0),
              myVote: Number(item.my_vote ?? 0),
              upvotesCount: typeof item.upvotes_count === "number" ? item.upvotes_count : undefined,
              downvotesCount: typeof item.downvotes_count === "number" ? item.downvotes_count : undefined,
            }
          : {
              key: `wall-${item.item_id}`,
              kind: "wall",
              post: feedItemToWallPost(item),
              score: Number(item.score ?? 0),
            },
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
      // Go through the API client (not raw fetch): it carries the bearer token
      // when available, handles a stale HttpOnly access cookie (401 → refresh →
      // retry) and never leaks a guest feed into a logged-in session.
      const { data } = await apiClient.rawRequest<FeedItem[]>(`/api/v1/feed?limit=${limit + 1}`, {
        signal: controller.signal,
      });
      let feedItems = onlyThreads((Array.isArray(data) ? data : []) as FeedItem[]);

      const hasMoreData = feedItems.length > limit;
      if (hasMoreData) {
        feedItems = feedItems.slice(0, limit);
      }

      // Skip the commit when the fresh page is identical (same rows and same
      // fields): a redundant setItems re-renders all twenty cards in the
      // middle of the entrance and drops its frames. Compare the whole item,
      // not just ids/votes: author name/avatar/nickname-emoji and counters
      // must update when they actually changed, but a no-op background refresh
      // must leave every painted card untouched.
      const prev = itemsRef.current;
      let nextItems: FeedItem[];
      if (feedItems.length === 0) {
        nextItems = [];
      } else {
        const prevById = new Map(prev.map((item) => [item.item_id, item] as const));
        const sameItem = (a: FeedItem, b: FeedItem): boolean => {
          if (a === b) return true;
          try {
            return JSON.stringify(a) === JSON.stringify(b);
          } catch {
            return false;
          }
        };
        const firstPageIds = new Set(feedItems.map((item) => item.item_id));
        const merged: FeedItem[] = feedItems.map((item) => {
          const existing = prevById.get(item.item_id);
          return existing && sameItem(existing, item) ? existing : item;
        });
        // Preserve already-loaded older pages: a background revalidation (e.g.
        // somebody edited their profile) must not collapse a scrolled feed
        // from 60 rows back to the first 20. Only a real multi-page list with
        // more pages beyond this first page has a tail to preserve — otherwise
        // the fresh page is the whole list and stale cached rows must drop.
        if (hasMoreData && prev.length > limit) {
          for (const existing of prev) {
            if (!firstPageIds.has(existing.item_id)) merged.push(existing);
          }
        }
        const changed =
          merged.length !== prev.length ||
          merged.some((item, index) => item !== prev[index]);
        nextItems = changed ? merged : prev;
      }
      if (nextItems !== prev) {
        itemsRef.current = nextItems;
        setItems(nextItems);
      }
      setHasMore(hasMoreData);
      writeFeedPageCache(currentUserId, limit, feedItems, hasMoreData);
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
  }, [limit, currentUserId, reportReady]);

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || !hasMoreRef.current) return;

    const current = itemsRef.current;
    const last = current[current.length - 1];
    if (!last) return;

    setLoadingMore(true);
    try {
      const cursor = `${last.score}:${last.item_id}`;
      const { data } = await apiClient.rawRequest<FeedItem[]>(
        `/api/v1/feed?limit=${limit + 1}&before=${encodeURIComponent(cursor)}`,
      );
      let feedItems = onlyThreads((Array.isArray(data) ? data : []) as FeedItem[]);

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

  useEffect(() => {
    loadInitial();
    return () => { abortRef.current?.abort(); };
  }, [loadInitial]);

  // Reload when the current user edits their profile: the nickname emoji is
  // embedded in the feed payload and would otherwise stay stale.
  useProfileInvalidation(() => { loadInitial(); });

  // A wall post deleted elsewhere (owner's wall, another tab) must leave an
  // already-mounted feed at once — not on the next refetch. Threads have no
  // delete broadcast, so this covers the wall-post half of the unified feed.
  // «Не интересно»: the card dispatches this after recording feedback so the
  // item disappears from the mounted feed (and from the session cache) at once.
  useEffect(() => {
    const onHidden = (event: Event) => {
      const detail = (event as CustomEvent<{ item_type?: string; item_id?: string }>).detail;
      if (!detail?.item_id || !detail?.item_type) return;
      const nextItems = itemsRef.current.filter(
        (item) => !(item.item_type === detail.item_type && item.item_id === detail.item_id),
      );
      if (nextItems.length === itemsRef.current.length) return;
      itemsRef.current = nextItems;
      setItems(nextItems);
      writeFeedPageCache(currentUserId, limit, nextItems.slice(0, limit), hasMoreRef.current);
    };
    window.addEventListener("feed:not-interested", onHidden);
    return () => window.removeEventListener("feed:not-interested", onHidden);
  }, [currentUserId, limit]);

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
      } catch {
        // Malformed payload — the next mount/refresh reconciles the feed.
      }
    });
    return () => unsubscribe();
  }, [currentUserId, limit]);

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

  // The cascade is the app's signature: it plays on every feed mount,
  // cached or cold, but only for the rows visible in the first viewport.
  // Tweens are short and deterministic, rows are memoized, so the replay
  // costs one quick pass instead of a spring pile-up.
  const runInitialCascade =
    initialPageReady && animateEntrance && !prefersReducedMotion;

  useLayoutEffect(() => {
    if (!runInitialCascade || cascadeComputedRef.current) return;
    const root = feedRootRef.current;
    if (!root) return;
    const els = Array.from(root.querySelectorAll<HTMLElement>("[data-feed-row]"));
    if (els.length === 0) return;
    cascadeComputedRef.current = true;
    const viewportHeight = window.innerHeight;
    let count = 0;
    for (let i = 0; i < els.length; i += 1) {
      if (els[i].getBoundingClientRect().top < viewportHeight) count = i + 1;
      else break;
    }
    setCascadeCount(count);
  }, [runInitialCascade, rows.length]);

  // Initial loading uses card-shaped placeholders. Once there is content, a
  // background revalidation keeps it mounted instead of flashing the skeleton.
  if (loading && items.length === 0 && !initialPageReady) {
    return <ThreadFeedSkeleton />;
  }

  return (
    <>
      <div ref={feedRootRef}>
        {rows.length === 0 ? (
          <div className="rounded-[var(--card-radius)] border border-dashed border-border/70 bg-surface/40 px-6 py-14 text-center">
            <p className="text-[17px] font-semibold">В ленте пока пусто</p>
            <p className="mx-auto mt-1.5 max-w-sm text-sm leading-6 text-muted-foreground">
              {currentUserId
                ? "Ставь оценки и заходи в g-сабы — рекомендации подстроятся под тебя"
                : "Здесь появятся свежие записи из разделов и сообществ"}
            </p>
          </div>
        ) : (
          <PostStream>
            {rows.map((row, index) => {
              const cascade = runInitialCascade && index < cascadeCount;
              const rowProps = {
                "data-motion": cascade ? "cascade-row" : undefined,
                className: cascade ? "stream-cascade-row" : undefined,
                style: cascade ? { animationDelay: `${index * 55}ms` } : undefined,
              };
              const observed = (
                <FeedObservedRow
                  key={row.key}
                  itemId={row.kind === "thread" ? row.thread.id : row.post.id}
                  itemType={row.kind === "thread" ? "thread" : "wall_post"}
                  position={index}
                  score={row.score}
                  rowProps={rowProps}
                >
                  {row.kind === "thread" ? (
                    <FeedThreadCard
                      thread={row.thread}
                      currentUserId={currentUserId}
                      currentUsername={currentUsername}
                      currentUserColor={currentUserColor}
                      initialVoteScore={row.voteScore}
                      initialMyVote={row.myVote}
                      initialUpvotesCount={row.upvotesCount}
                      initialDownvotesCount={row.downvotesCount}
                      onImageClick={handleImageClick}
                    />
                  ) : (
                    <FeedWallPostCard
                      post={row.post}
                      currentUserId={currentUserId}
                      currentUsername={currentUsername}
                      currentUserColor={currentUserColor}
                      onImageClick={handleImageClick}
                    />
                  )}
                </FeedObservedRow>
              );
              return observed;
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
      </div>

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
