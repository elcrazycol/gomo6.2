import { useEffect, useMemo, useState } from "react";

import { apiClient } from "@/integrations/api/client";
import { FeedThreadCard, type FeedThread } from "@/components/FeedThreadCard";
import { FeedWallPostCard } from "@/components/FeedWallPostCard";
import { feedItemToThread, feedItemToWallPost } from "@/utils/threadFeedItem";
import { Lightbox, type LightboxItem } from "@/components/Lightbox";
import { PentagramLoader } from "@/components/PentagramLoader";
import { QuietLoading } from "@/components/QuietLoading";
import { favoriteKey, useFavoritesStore } from "@/stores/favoritesStore";
import { useLoadingBarStore } from "@/stores/loadingBarStore";
import type { WallPost } from "@/utils/wallNormalizers";
import { ContentEnter } from "@/components/motion/ContentEnter";
import { PostStream } from "@/components/post/PostCardChrome";

const PAGE_SIZE = 30;

/** One row from GET /api/v1/favorites (the unified-feed wire shape + saved_at). */
interface FavoriteItem {
  item_type: "thread" | "wall_post";
  item_id: string;
  /** Public numbers for the item and (wall posts) its wall owner. */
  public_id?: number | null;
  user_public_id?: number | null;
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
  author?: FeedThread["profiles"];
  board_id?: string | null;
  boards?: FeedThread["boards"] | null;
  section?: FeedThread["section"];
  subsection?: FeedThread["subsection"];
  wall_user_id?: string | null;
  likes_count?: number;
  comments_count?: number;
  reposts_count?: number;
  liked_by_viewer?: boolean;
  vote_score?: number;
  my_vote?: number;
  upvotes_count?: number;
  downvotes_count?: number;
  views_count?: number;
  saved_at?: string;
}

const toFeedThread = (item: FavoriteItem): FeedThread => feedItemToThread(item);

const toWallPost = (item: FavoriteItem): WallPost => feedItemToWallPost(item);

interface FavoritesViewProps {
  currentUserId: string | null;
  currentUsername: string;
  currentUserColor?: string;
  onReady?: () => void;
}

/**
 * «Избранное» — bookmarked threads and wall posts. The list is filtered by the
 * favorites store, so removing a bookmark (via the card's corner button) drops
 * the card immediately.
 */
export const FavoritesView = ({
  currentUserId,
  currentUsername,
  currentUserColor,
  onReady,
}: FavoritesViewProps) => {
  const [items, setItems] = useState<FavoriteItem[] | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [galleryItems, setGalleryItems] = useState<LightboxItem[] | null>(null);
  const [galleryIndex, setGalleryIndex] = useState(0);

  const favoriteIds = useFavoritesStore((state) => state.ids);
  const favoritesLoaded = useFavoritesStore((state) => state.loaded);

  useEffect(() => {
    if (!currentUserId) {
      setItems([]);
      return;
    }
    // Make sure the store is populated so the filter below is meaningful.
    void useFavoritesStore.getState().load();

    let cancelled = false;
    let finished = false;
    const { begin, end } = useLoadingBarStore.getState();
    const finish = () => {
      if (finished) return;
      finished = true;
      end();
    };
    begin();

    (async () => {
      try {
        const resp = await apiClient.request<FavoriteItem[]>(`/api/v1/favorites?limit=${limit}`);
        const rows = (resp.data || []) as FavoriteItem[];
        if (cancelled) return;
        setItems(rows);
        setHasMore(rows.length === limit);
      } catch (error) {
        if (cancelled) return;
        console.error("Error loading favorites:", error);
        setItems((prev) => prev ?? []);
        setHasMore(false);
      } finally {
        finish();
        if (!cancelled) setLoadingMore(false);
      }
    })();

    return () => {
      cancelled = true;
      finish();
    };
  }, [currentUserId, limit]);

  useEffect(() => {
    if (items && onReady) onReady();
  }, [items, onReady]);

  const showMore = () => {
    setLoadingMore(true);
    setLimit((prev) => prev + PAGE_SIZE);
  };

  // Drop cards whose bookmark was just removed (store updates optimistically).
  const visibleItems = useMemo(() => {
    if (!items) return null;
    if (!favoritesLoaded) return items;
    return items.filter((item) => favoriteIds.has(favoriteKey(item.item_type, item.item_id)));
  }, [items, favoritesLoaded, favoriteIds]);

  const body = useMemo(() => {
    if (!visibleItems) return null;
    return visibleItems.map((item) =>
      item.item_type === "thread" ? (
        <FeedThreadCard
          key={`thread-${item.item_id}`}
          thread={toFeedThread(item)}
          currentUserId={currentUserId}
          currentUsername={currentUsername}
          currentUserColor={currentUserColor}
          initialVoteScore={Number(item.vote_score ?? 0)}
          initialMyVote={Number(item.my_vote ?? 0)}
          initialUpvotesCount={item.upvotes_count}
          initialDownvotesCount={item.downvotes_count}
          onImageClick={(items2, idx) => {
            setGalleryItems(items2);
            setGalleryIndex(idx);
          }}
        />
      ) : (
        <FeedWallPostCard
          key={`wall-${item.item_id}`}
          post={toWallPost(item)}
          currentUserId={currentUserId}
          currentUsername={currentUsername}
          currentUserColor={currentUserColor}
          onImageClick={(items2, idx) => {
            setGalleryItems(items2);
            setGalleryIndex(idx);
          }}
        />
      ),
    );
  }, [visibleItems, currentUserId, currentUsername, currentUserColor]);

  return (
    <div className="space-y-4">
      <h2 className="text-[22px] font-semibold leading-tight tracking-[-0.02em] sm:text-[26px]">Избранное</h2>

      {!items ? (
        <QuietLoading />
      ) : !visibleItems || visibleItems.length === 0 ? (
        <div className="rounded-[var(--card-radius)] border border-dashed border-border/70 bg-surface/40 px-6 py-14 text-center">
          <p className="text-[17px] font-semibold">
            {currentUserId ? "В избранном пусто" : "Войди, чтобы видеть избранное"}
          </p>
          <p className="mx-auto mt-1.5 max-w-sm text-sm leading-6 text-muted-foreground">
            {currentUserId
              ? "Наведи на запись и нажми закладку в углу карточки"
              : "Избранное доступно только авторизованным"}
          </p>
        </div>
      ) : (
        <ContentEnter>
          <PostStream>{body}</PostStream>

          {hasMore && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={showMore}
                disabled={loadingMore}
                className="inline-flex items-center gap-2 rounded-full border border-border/70 bg-surface px-4 py-2 text-sm font-medium text-foreground/80 transition-colors hover:bg-muted/60 disabled:opacity-60"
              >
                {loadingMore ? <PentagramLoader size="sm" /> : "Показать ещё"}
              </button>
            </div>
          )}
        </ContentEnter>
      )}

      {galleryItems && (
        <Lightbox
          items={galleryItems}
          initialIndex={galleryIndex}
          onClose={() => setGalleryItems(null)}
        />
      )}
    </div>
  );
};
