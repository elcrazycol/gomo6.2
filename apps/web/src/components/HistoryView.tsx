import { useCallback, useEffect, useMemo, useState } from "react";

import { apiClient } from "@/integrations/api/client";
import { FeedThreadCard, type FeedThread } from "@/components/FeedThreadCard";
import { FeedWallPostCard } from "@/components/FeedWallPostCard";
import { feedItemToThread, feedItemToWallPost } from "@/utils/threadFeedItem";
import { Lightbox, type LightboxItem } from "@/components/Lightbox";
import { PentagramLoader } from "@/components/PentagramLoader";
import { QuietLoading } from "@/components/QuietLoading";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLoadingBarStore } from "@/stores/loadingBarStore";
import type { WallPost } from "@/utils/wallNormalizers";
import { ContentEnter } from "@/components/motion/ContentEnter";
import { PostStream } from "@/components/post/PostCardChrome";

const PAGE_SIZE = 30;

/** One row from GET /api/v1/history (the unified-feed wire shape + viewed_at). */
interface HistoryItem {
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
  viewed_at?: string;
}

const toFeedThread = (item: HistoryItem): FeedThread => feedItemToThread(item);

const toWallPost = (item: HistoryItem): WallPost => feedItemToWallPost(item);

interface HistoryViewProps {
  currentUserId: string | null;
  currentUsername: string;
  currentUserColor?: string;
  onReady?: () => void;
}

/**
 * «История» — the threads and wall posts the viewer opened, newest first, with
 * a "clear history" action. Items render with the shared feed cards.
 */
export const HistoryView = ({
  currentUserId,
  currentUsername,
  currentUserColor,
  onReady,
}: HistoryViewProps) => {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [galleryItems, setGalleryItems] = useState<LightboxItem[] | null>(null);
  const [galleryIndex, setGalleryIndex] = useState(0);

  useEffect(() => {
    if (!currentUserId) {
      setItems([]);
      return;
    }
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
        const resp = await apiClient.request<HistoryItem[]>(`/api/v1/history?limit=${limit}`);
        const rows = (resp.data || []) as HistoryItem[];
        if (cancelled) return;
        setItems(rows);
        setHasMore(rows.length === limit);
      } catch (error) {
        if (cancelled) return;
        console.error("Error loading history:", error);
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

  // Let the parent reveal this view as soon as the first page is on screen.
  useEffect(() => {
    if (items && onReady) onReady();
  }, [items, onReady]);

  const showMore = () => {
    setLoadingMore(true);
    setLimit((prev) => prev + PAGE_SIZE);
  };

  const clearHistory = useCallback(async () => {
    setClearing(true);
    try {
      await apiClient.request("/api/v1/history", { method: "DELETE" });
      setItems([]);
      setHasMore(false);
      setConfirmOpen(false);
    } catch (error) {
      console.error("Error clearing history:", error);
    } finally {
      setClearing(false);
    }
  }, []);

  const body = useMemo(() => {
    if (!items) return null;
    return items.map((item) =>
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
  }, [items, currentUserId, currentUsername, currentUserColor]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[22px] font-semibold leading-tight tracking-[-0.02em] sm:text-[26px]">История</h2>
        {currentUserId && items && items.length > 0 && (
          <button
            type="button"
            onClick={() => setConfirmOpen(true)}
            className="shrink-0 rounded-full border border-border/70 px-3 py-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive"
          >
            Очистить историю
          </button>
        )}
      </div>

      {!items ? (
        <QuietLoading />
      ) : items.length === 0 ? (
        <div className="rounded-[var(--card-radius)] border border-dashed border-border/70 bg-surface/40 px-6 py-14 text-center">
          <p className="text-[17px] font-semibold">
            {currentUserId ? "История пуста" : "Войди, чтобы видеть историю"}
          </p>
          <p className="mx-auto mt-1.5 max-w-sm text-sm leading-6 text-muted-foreground">
            {currentUserId
              ? "Открытые темы и посты будут появляться здесь"
              : "История просмотров доступна только авторизованным"}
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

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Очистить историю?</DialogTitle>
            <DialogDescription>
              Все просмотренные записи исчезнут из истории. Это действие нельзя отменить.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              Отмена
            </Button>
            <Button variant="destructive" onClick={clearHistory} disabled={clearing}>
              {clearing ? <PentagramLoader size="sm" /> : "Очистить"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
