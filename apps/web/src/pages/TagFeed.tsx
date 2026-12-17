import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import { LayoutGrid, List } from "lucide-react";

import { CompactThreadList, type ThreadLastPost } from "@/components/CompactThreadList";
import { FeedThreadCard } from "@/components/FeedThreadCard";
import { Lightbox, type LightboxItem } from "@/components/Lightbox";
import { PentagramLoader } from "@/components/PentagramLoader";
import { QuietLoading } from "@/components/QuietLoading";
import { useTagsCatalog } from "@/hooks/useTagsCatalog";
import { useAuth } from "@/hooks/useAuth";
import { useLoadingBarStore } from "@/stores/loadingBarStore";
import { fetchThreadVotesBatch, toFeedThread, type ThreadApiRow, type ThreadVoteBatchState } from "@/utils/threadFeedItem";
import { ContentEnter } from "@/components/motion/ContentEnter";
import { PostStream } from "@/components/post/PostCardChrome";
import { useProfileCache } from "@/contexts/ProfileCacheContext";

const PAGE_SIZE = 20;

type TagView = "compact" | "cards";
const VIEW_KEY = "gomo6:tag-view";

const readView = (): TagView => {
  try {
    return localStorage.getItem(VIEW_KEY) === "cards" ? "cards" : "compact";
  } catch {
    return "compact";
  }
};

interface DisplayedTag {
  slug: string;
  rows: ThreadApiRow[];
  votes: Map<string, ThreadVoteBatchState>;
  lastPosts: Map<string, ThreadLastPost>;
}

const fetchLatestPosts = async (ids: string[]): Promise<Map<string, ThreadLastPost>> => {
  const map = new Map<string, ThreadLastPost>();
  if (ids.length === 0) return map;
  try {
    const res = await fetch(`/api/v1/posts?thread_id=in.(${ids.join(",")})&latest=true`);
    if (!res.ok) return map;
    const json = await res.json();
    ((json.data || []) as Array<{
      thread_id: string;
      user_id: string | null;
      username: string | null;
      avatar_url: string | null;
      created_at: string;
    }>).forEach((post) => {
      map.set(post.thread_id, {
        user_id: post.user_id,
        username: post.username,
        avatar_url: post.avatar_url,
        created_at: post.created_at,
      });
    });
  } catch {
    // Best-effort — rows fall back to the thread author + creation date.
  }
  return map;
};

const tagCache = new Map<string, DisplayedTag>();

const fetchPage = async (slug: string, offset: number): Promise<ThreadApiRow[]> => {
  const params = new URLSearchParams();
  params.set("tag", slug);
  params.set("order", "updated_at.desc");
  params.set("limit", String(PAGE_SIZE));
  params.set("offset", String(offset));
  const res = await fetch(`/api/v1/threads?${params.toString()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  return (json.data || []) as ThreadApiRow[];
};

/**
 * Threads carrying one trusted tag — the destination of clicking a coloured
 * tag chip. Grey (pending) tags are never linked here.
 */
const TagFeed = () => {
  const { slug: rawSlug } = useParams<{ slug: string }>();
  const slug = rawSlug ? decodeURIComponent(rawSlug) : "";
  const catalog = useTagsCatalog();
  const { user: authUser } = useAuth();
  const { loadProfile } = useProfileCache();
  const [currentUsername, setCurrentUsername] = useState("");

  const [displayed, setDisplayed] = useState<DisplayedTag | null>(() => tagCache.get(slug) ?? null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [galleryItems, setGalleryItems] = useState<LightboxItem[] | null>(null);
  const [galleryIndex, setGalleryIndex] = useState(0);
  const [view, setView] = useState<TagView>(readView);
  const offsetRef = useRef(0);
  const loadMoreRef = useRef<HTMLDivElement>(null);

  const currentUserId = authUser?.id ?? null;

  useEffect(() => {
    if (!authUser?.id) return;
    let alive = true;
    loadProfile(authUser.id)
      .then((profile) => {
        if (alive) setCurrentUsername(profile.username);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [authUser?.id, loadProfile]);

  const changeView = useCallback((next: TagView) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let finished = false;
    const { begin, end } = useLoadingBarStore.getState();
    const finish = () => {
      if (finished) return;
      finished = true;
      end();
    };
    begin();
    setDisplayed(tagCache.get(slug) ?? null);

    (async () => {
      try {
        const rows = await fetchPage(slug, 0);
        const ids = rows.map((row) => row.id);
        const [votes, lastPosts] = await Promise.all([
          fetchThreadVotesBatch(ids, currentUserId),
          fetchLatestPosts(ids),
        ]);
        if (cancelled) return;
        const next: DisplayedTag = { slug, rows, votes, lastPosts };
        tagCache.set(slug, next);
        setDisplayed(next);
        offsetRef.current = rows.length;
        setHasMore(rows.length === PAGE_SIZE);
      } catch (error) {
        if (cancelled) return;
        console.error("Error loading tag threads:", error);
        if (!tagCache.has(slug)) {
          setDisplayed({ slug, rows: [], votes: new Map(), lastPosts: new Map() });
        }
        setHasMore(false);
      } finally {
        finish();
      }
    })();

    return () => {
      cancelled = true;
      finish();
    };
  }, [slug, currentUserId]);

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore || !displayed) return;
    if (displayed.slug !== slug) return;
    setLoadingMore(true);
    try {
      const page = await fetchPage(slug, offsetRef.current);
      const ids = page.map((row) => row.id);
      const [moreVotes, moreLast] = await Promise.all([
        fetchThreadVotesBatch(ids, currentUserId),
        fetchLatestPosts(ids),
      ]);
      setDisplayed((prev) => {
        if (!prev) return prev;
        const votes = new Map(prev.votes);
        moreVotes.forEach((value, key) => votes.set(key, value));
        const lastPosts = new Map(prev.lastPosts);
        moreLast.forEach((value, key) => lastPosts.set(key, value));
        const next: DisplayedTag = { ...prev, rows: [...prev.rows, ...page], votes, lastPosts };
        tagCache.set(slug, next);
        return next;
      });
      offsetRef.current += page.length;
      setHasMore(page.length === PAGE_SIZE);
    } catch (error) {
      console.error("Error loading more tag threads:", error);
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, hasMore, displayed, slug, currentUserId]);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadMore();
      },
      { rootMargin: "400px 0px", threshold: 0 },
    );
    if (loadMoreRef.current) observer.observe(loadMoreRef.current);
    return () => observer.disconnect();
  }, [loadMore]);

  const knownTag = catalog.tags.find((t) => t.slug === slug);
  const alias = catalog.aliases.find((a) => a.slug === slug);
  const title = knownTag?.name ?? alias?.target_name ?? slug;
  const rows = displayed?.rows ?? [];
  const votes = displayed?.votes;

  return (
    <div className="bg-background min-h-screen">
      <div className="mx-auto w-full max-w-[1000px] px-4 pb-28 pt-5 sm:pt-7 lg:pb-8">
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate text-[22px] font-semibold leading-tight tracking-[-0.02em] sm:text-[26px]">
                #{title}
              </h2>
              <p className="mt-0.5 text-[13px] text-muted-foreground">Темы с этим тегом</p>
            </div>
            <div
              role="group"
              aria-label="Вид списка тем"
              className="flex shrink-0 items-center rounded-full border border-border/70 bg-surface p-0.5"
            >
              {/* eslint-disable-next-line @typescript-eslint/no-use-before-define -- small renderer, defined below */}
              <ViewToggleButton
                active={view === "compact"}
                onClick={() => changeView("compact")}
                icon={<List className="h-3.5 w-3.5" />}
                label="Компактно"
              />
              {/* eslint-disable-next-line @typescript-eslint/no-use-before-define -- small renderer, defined below */}
              <ViewToggleButton
                active={view === "cards"}
                onClick={() => changeView("cards")}
                icon={<LayoutGrid className="h-3.5 w-3.5" />}
                label="Лента"
              />
            </div>
          </div>

          {!displayed ? (
            <QuietLoading />
          ) : rows.length === 0 ? (
            <div className="rounded-[var(--card-radius)] border border-dashed border-border/70 bg-surface/40 px-6 py-14 text-center">
              <p className="text-[17px] font-semibold">С этим тегом пока пусто</p>
              <p className="mx-auto mt-1.5 max-w-sm text-sm leading-6 text-muted-foreground">
                Стань первым — добавь этот тег к своей теме
              </p>
            </div>
          ) : view === "compact" ? (
            <ContentEnter key={slug}>
              <CompactThreadList
                rows={rows}
                votes={votes}
                lastPosts={displayed.lastPosts}
                currentUserId={currentUserId}
              />
            </ContentEnter>
          ) : (
            <ContentEnter key={slug}>
              <PostStream>
                {rows.map((row) => {
                  const thread = toFeedThread(row);
                  const vote = votes?.get(thread.id);
                  return (
                    <FeedThreadCard
                      key={thread.id}
                      thread={thread}
                      currentUserId={currentUserId}
                      currentUsername={currentUsername}
                      initialVoteScore={vote?.voteScore ?? 0}
                      initialMyVote={vote?.myVote ?? 0}
                      initialUpvotesCount={vote?.upvotesCount}
                      initialDownvotesCount={vote?.downvotesCount}
                      onImageClick={(items, idx) => {
                        setGalleryItems(items);
                        setGalleryIndex(idx);
                      }}
                    />
                  );
                })}
              </PostStream>
            </ContentEnter>
          )}

          <div ref={loadMoreRef} className="py-4">
            {loadingMore && (
              <div className="flex justify-center">
                <PentagramLoader size="md" />
              </div>
            )}
            {!hasMore && rows.length > 0 && (
              <div className="py-2 text-center text-sm text-muted-foreground">Больше тем нет</div>
            )}
          </div>
        </div>
      </div>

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

const ViewToggleButton = ({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
}) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={active}
    aria-label={label}
    title={label}
    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors ${
      active
        ? "bg-primary text-primary-foreground shadow-sm"
        : "text-muted-foreground hover:text-foreground"
    }`}
  >
    {icon}
    <span className="hidden sm:inline">{label}</span>
  </button>
);

export default TagFeed;
