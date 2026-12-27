import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { motion, useReducedMotion } from "motion/react";
import { api } from "@/integrations/api/compat";
import { Lightbox, type LightboxItem } from "@/components/Lightbox";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { wsService } from "@/services/websocket";
import { EASE_OUT_EXPO } from "@/lib/motion";

import { CreateWallPost } from "@/components/CreateWallPost";
import { CreateWallPostInline } from "@/components/CreateWallPostInline";
import { isFeatureEnabled } from "@/lib/featureFlags";
import { WallPostCard } from "@/components/WallPostCard";
import { PostStream } from "@/components/post/PostCardChrome";
import {
  type WallPost,
  normalizeWallPostRecord,
  getWallPostPath,
} from "@/utils/wallNormalizers";
import { safeDate } from "@/utils/safeDate";

const WALL_POST_SELECT = `
          id,
          user_id,
          author_id,
          title,
          content,
          content_json,
          image_url,
          attachments,
          repost_of_post_id,
          created_at,
          updated_at,
          is_pinned,
          pinned_order,
          views_count,
          author:profiles!author_id (
            username,
            is_anonymous,
            avatar_url
          )
        `;

// Keyset pagination: the server returns has_more/next_cursor keyed on
// (created_at, id), so local inserts/deletes never shift the page window.
// Pinned posts are only returned on the first page.
const PAGE_SIZE = 10;

/** Cards fade in only — no scale and no per-card stagger on a scroll list. */
const CARD_FADE = { duration: 0.16, ease: EASE_OUT_EXPO } as const;

// Minimum delay between auto-loads triggered by the scroll sentinel. Prevents
// a burst of page fetches when the sentinel stays visible after an append
// (e.g. a page of short text-only posts) — mirrors ThreadFeed's cooldown.
const LOAD_MORE_COOLDOWN_MS = 1500;
// How far past the viewport edge the sentinel may sit and still count as "the
// user wants the next page". Kept in sync with the observer's rootMargin and
// reused by the post-append re-check: the observer only fires on intersection
// *changes*, so after a fast scroll the sentinel can stay visible without a
// single new callback — the re-check has to evaluate the same zone itself.
const LOAD_MORE_TRIGGER_MARGIN_PX = 600;

// One canonical wall order: pinned first (by pinned_order), then newest. Used
// by both the initial load and load-more merges so the list stays in the same
// order the server returns after any WS/local insert.
const sortWallPosts = (list: WallPost[]): WallPost[] =>
  [...list].sort((a, b) => {
    if (a.is_pinned && !b.is_pinned) return -1;
    if (!a.is_pinned && b.is_pinned) return 1;
    if (a.is_pinned && b.is_pinned && (a.pinned_order ?? 0) !== (b.pinned_order ?? 0)) {
      return (a.pinned_order ?? 0) - (b.pinned_order ?? 0);
    }
    return safeDate(b.created_at).getTime() - safeDate(a.created_at).getTime();
  });

interface ProfileWallProps {
  profileUserId: string;
  /** Public username of the wall owner (shown in the guestbook composer hint). */
  ownerUsername?: string;
  currentUserId: string | null;
  currentUsername: string;
  canPost: boolean;
  showWall: boolean;
  focusedPostId?: string | null;
  standalone?: boolean;
  /** Autoplay the focused post's video (opened via a wall-video tap). */
  autoplayVideo?: boolean;
  /** Increment to force a refetch (e.g. after the profile owner's nickname emoji changes). */
  refreshKey?: number;
  /**
   * The wall is hidden from this viewer on the server (e.g. a non-friend on a
   * private profile, or a public profile whose owner hid the wall). Renders a
   * "private profile" notice instead of fetching posts and showing the
   * misleading "empty wall" state.
   */
  wallHidden?: boolean;
  /** True when the wall owner's profile is private (used to word the notice). */
  privateProfile?: boolean;
  /** Already loaded post from the previous screen, used to avoid a skeleton
   * flash while the focused-post request refreshes in the background. */
  initialPost?: WallPost | null;
  /**
   * External control of the create-post form. The "Написать на стене" button
   * now lives on the profile page (floating, always on screen) and drives this
   * state from outside. When omitted, the form keeps its internal state.
   */
  createOpen?: boolean;
  onCreateOpenChange?: (open: boolean) => void;
}

export const ProfileWall = ({
  profileUserId,
  ownerUsername,
  currentUserId,
  currentUsername,
  canPost,
  showWall,
  focusedPostId = null,
  standalone = false,
  autoplayVideo = false,
  refreshKey = 0,
  wallHidden = false,
  privateProfile = false,
  initialPost = null,
  createOpen = false,
  onCreateOpenChange,
}: ProfileWallProps) => {
  const reduceMotion = useReducedMotion();
  const [posts, setPosts] = useState<WallPost[]>(() => initialPost ? [initialPost] : []);
  const [loading, setLoading] = useState(!initialPost);
  // The owner whose first page has already settled. Refreshes (pin toggle,
  // profile edit, re-open) must never blank the wall or replay its entrance.
  const loadedOwnerRef = useRef<string | null>(null);
  const [internalCreateOpen, setInternalCreateOpen] = useState(false);
  // The create form is controlled from the profile page when
  // onCreateOpenChange is provided; otherwise it keeps its internal state.
  const createOpenControlled = onCreateOpenChange !== undefined;
  const showCreateForm = createOpenControlled ? createOpen : internalCreateOpen;
  const setShowCreateForm = (open: boolean) => {
    if (createOpenControlled) {
      onCreateOpenChange(open);
    } else {
      setInternalCreateOpen(open);
    }
  };
  const [editingPost, setEditingPost] = useState<string | null>(null);
  const [galleryItems, setGalleryItems] = useState<LightboxItem[] | null>(null);
  const [galleryIndex, setGalleryIndex] = useState(0);

  // Use refs for tracking pending posts to avoid stale closure issues
  const pendingPostIdRef = useRef<string | undefined>(undefined);
  const pendingPostTimestampRef = useRef<number | undefined>(undefined);
  const processedPostIdsRef = useRef<Set<string>>(new Set());

  // Use ref for currentUsername to avoid stale closures in WebSocket handlers
  const currentUsernameRef = useRef(currentUsername);
  currentUsernameRef.current = currentUsername;

  const [pendingPostId, setPendingPostId] = useState<string | undefined>(undefined);
  const [pendingPostTimestamp, setPendingPostTimestamp] = useState<number | undefined>(undefined);

  const [hasMore, setHasMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  // Next server-side keyset cursor (opaque) — independent of the rendered
  // array so local/WS inserts and deletes never shift the pagination window.
  const nextCursorRef = useRef<string | null>(null);
  // Latest-value refs so the long-lived scroll observer never closes over
  // stale state (mirrors the ThreadFeed pattern).
  const hasMoreRef = useRef(false);
  const loadMoreRef = useRef<() => void>(() => {});
  const nextLoadMoreAtRef = useRef(0);
  // A trigger that arrived while a page fetch was in flight (or the cooldown
  // was active) must not be dropped silently — remember it and re-run the
  // check once the fetch settles.
  const retryPendingRef = useRef(false);
  const retryTimerRef = useRef<number | null>(null);
  const requestLoadMoreRef = useRef<() => void>(() => {});

  const clearLoadMoreRetry = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  // The wall owner the current state belongs to — resets everything when the
  // owner changes (the route keeps the component mounted across profiles).
  const lastOwnerRef = useRef<string | null>(null);
  const activeEditingPost = useMemo(
    () => posts.find((post) => post.id === editingPost),
    [editingPost, posts]
  );

  // New inline-media composer behind the feature flag; the legacy composer
  // stays as the fallback (kill-switch).
  const WallComposer = isFeatureEnabled("wallInlineMedia") ? CreateWallPostInline : CreateWallPost;

  // Reset wall state when the owner changes: /profile/A → /profile/B keeps
  // the same mounted instance, and the loadPosts merge would otherwise keep
  // the previous profile's posts (their ids aren't in the new page, so they
  // would survive as "websocket posts"). Runs on mount too to seed the ref.
  useEffect(() => {
    if (lastOwnerRef.current === profileUserId) return;
    lastOwnerRef.current = profileUserId;
    clearLoadMoreRetry();
    retryPendingRef.current = false;
    setPosts(initialPost ? [initialPost] : []);
    setHasMore(false);
    nextCursorRef.current = null;
    loadedOwnerRef.current = initialPost ? profileUserId : null;
    setLoading(!initialPost);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileUserId]);

  useEffect(() => {
    if (!initialPost) return;
    setPosts([initialPost]);
    setLoading(false);
  }, [initialPost]);

  // Keep the observer's snapshot of hasMore fresh.
  useEffect(() => {
    hasMoreRef.current = hasMore;
  }, [hasMore]);

  // Fetch one page of wall posts (already normalized, repost originals
  // resolved). The server returns has_more/next_cursor (keyset pagination),
  // so the caller never has to guess whether another page exists. Pass
  // cursor=null for the first page — pinned posts only appear there.
  const fetchWallPage = useCallback(async (
    cursor: string | null,
    pageSize: number
  ): Promise<{ posts: WallPost[]; hasMore: boolean; nextCursor: string | null }> => {
    let query = api
      .from("profile_wall_posts")
      .select(WALL_POST_SELECT)
      .eq("user_id", profileUserId);

    if (focusedPostId) {
      query = query.eq("id", focusedPostId);
    } else {
      query = query
        .order("is_pinned", { ascending: false })
        .order("pinned_order", { ascending: true })
        .order("created_at", { ascending: false })
        .limit(pageSize);
      if (cursor) query = query.cursor(cursor);
    }

    const result = (await query) as {
      data: Record<string, unknown>[] | null;
      error: unknown;
      has_more?: boolean;
      next_cursor?: string | null;
    };
    if (result.error) throw result.error;

    const rawPosts = result.data || [];
    const repostIds = Array.from(
      new Set(
        rawPosts
          .map((post) => post.repost_of_post_id)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    );

    let originalPostsMap = new Map<string, WallPost>();
    if (repostIds.length > 0) {
      const { data: originalPosts, error: originalPostsError } = await api
        .from("profile_wall_posts")
        .select(WALL_POST_SELECT)
        .in("id", repostIds);

      if (originalPostsError) throw originalPostsError;

      originalPostsMap = new Map(
        ((originalPosts || []) as Record<string, unknown>[]).map((originalPost) => {
          const normalized = normalizeWallPostRecord(originalPost, currentUsernameRef.current);
          return [normalized.id, normalized];
        })
      );
    }

    const posts = rawPosts.map((post) =>
      normalizeWallPostRecord({
        ...post,
        original_post: (post.repost_of_post_id as string | undefined) ? originalPostsMap.get(post.repost_of_post_id as string) || null : null,
      }, currentUsernameRef.current)
    );
    return {
      posts,
      hasMore: result.has_more === true,
      nextCursor: typeof result.next_cursor === "string" ? result.next_cursor : null,
    };
  }, [focusedPostId, profileUserId]);

  const loadPosts = useCallback(async () => {
    const ownerAtFetch = lastOwnerRef.current;
    const firstLoad = loadedOwnerRef.current !== profileUserId;
    try {
      // A post passed by the previous screen is already renderable. Refresh it
      // in the background without replacing it with a loading skeleton; and a
      // refresh after the first page must keep the existing wall painted.
      if (firstLoad && !initialPost) setLoading(true);
      const { posts: fetchedPosts, hasMore: hasMoreData, nextCursor } = await fetchWallPage(null, PAGE_SIZE);
      if (ownerAtFetch !== lastOwnerRef.current) return; // owner switched mid-flight
      nextCursorRef.current = nextCursor;

      setPosts(prevPosts => {
        const validNormalized = fetchedPosts.filter(p => p.id);
        const validPrevPosts = prevPosts.filter(p => p.id);
        const apiPostIds = new Set(validNormalized.map(p => p.id));
        // Posts the API page doesn't know (optimistic local creates / WS
        // events that arrived mid-flight) survive the refresh.
        const websocketPosts = validPrevPosts.filter(post => !apiPostIds.has(post.id));
        return sortWallPosts([...validNormalized, ...websocketPosts]);
      });
      setHasMore(!focusedPostId && hasMoreData);
      loadedOwnerRef.current = profileUserId;
    } catch (error) {
      if (ownerAtFetch !== lastOwnerRef.current) return;
      console.error("Error loading wall posts:", error);
      toast.error("Ошибка загрузки постов стены");
    } finally {
      if (ownerAtFetch === lastOwnerRef.current) setLoading(false);
    }
  }, [fetchWallPage, focusedPostId, initialPost, profileUserId]);

  const loadMorePosts = useCallback(async () => {
    if (loadingMoreRef.current || loading || !hasMoreRef.current) return;
    const ownerAtFetch = lastOwnerRef.current;
    loadingMoreRef.current = true;
    try {
      const cursor = nextCursorRef.current;
      // hasMore without a cursor means there is nothing more to fetch — stop
      // (the server only reports has_more when it also returns a cursor).
      if (!cursor) {
        setHasMore(false);
        return;
      }
      const { posts: fetchedPosts, hasMore: hasMoreData, nextCursor } = await fetchWallPage(cursor, PAGE_SIZE);
      if (ownerAtFetch !== lastOwnerRef.current) return; // owner switched mid-flight
      nextCursorRef.current = nextCursor;

      if (fetchedPosts.length === 0) {
        setHasMore(false);
        return;
      }
      setPosts(prevPosts => {
        const existingIds = new Set(prevPosts.filter(p => p.id).map(p => p.id));
        const appended = fetchedPosts.filter(p => p.id && !existingIds.has(p.id));
        return sortWallPosts([...prevPosts, ...appended]);
      });
      setHasMore(hasMoreData);
    } catch (error) {
      if (ownerAtFetch !== lastOwnerRef.current) return;
      console.error("Error loading more wall posts:", error);
      toast.error("Ошибка загрузки постов стены");
    } finally {
      loadingMoreRef.current = false;
      // The observer only fires on intersection changes, so an append that
      // leaves the sentinel visible (fast scrolling past the bottom) would
      // never re-trigger it by itself. Re-check right after settling —
      // requestLoadMore fetches the next page or re-arms its cooldown timer.
      requestLoadMoreRef.current();
    }
  }, [fetchWallPage, loading]);

  // Keep the observer's snapshot of the loader fresh — the observer is only
  // created/destroyed when hasMore toggles, never on every posts change.
  loadMoreRef.current = loadMorePosts;

  // Is the sentinel still within LOAD_MORE_TRIGGER_MARGIN_PX of the viewport?
  // Mirrors the intersection check the observer performs, but callable on
  // demand — e.g. right after a page of posts was appended.
  const isSentinelInTriggerZone = useCallback(() => {
    const el = sentinelRef.current;
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const viewportBottom = window.innerHeight || document.documentElement.clientHeight || 0;
    return rect.top <= viewportBottom + LOAD_MORE_TRIGGER_MARGIN_PX && rect.bottom >= -LOAD_MORE_TRIGGER_MARGIN_PX;
  }, []);

  // Single entry point for "the user wants more posts". Never drops a
  // trigger: if a fetch is already running (fast scroll piling up events) or
  // the cooldown is active, the request is re-armed — a flag re-evaluated from
  // loadMorePosts' finally, plus a timer that wakes up when the cooldown
  // expires — instead of being consumed and forgotten.
  const requestLoadMore = useCallback(() => {
    if (focusedPostId || !hasMoreRef.current) return;
    if (loadingMoreRef.current) {
      // A page fetch is in flight — re-evaluate when it settles.
      retryPendingRef.current = true;
      return;
    }
    // Demand-driven: only fetch while the sentinel is (still) near the
    // viewport, unless a trigger is pending from while we were mid-fetch.
    if (!retryPendingRef.current && !isSentinelInTriggerZone()) return;
    const waitMs = nextLoadMoreAtRef.current - Date.now();
    if (waitMs > 0) {
      // Cooldown active and no further observer callback is coming (the
      // sentinel never left and re-entered the zone) — wake up when it ends.
      clearLoadMoreRetry();
      retryTimerRef.current = window.setTimeout(() => {
        retryTimerRef.current = null;
        retryPendingRef.current = false;
        requestLoadMoreRef.current();
      }, waitMs + 50);
      return;
    }
    retryPendingRef.current = false;
    nextLoadMoreAtRef.current = Date.now() + LOAD_MORE_COOLDOWN_MS;
    loadMoreRef.current();
  }, [clearLoadMoreRetry, focusedPostId, isSentinelInTriggerZone]);

  requestLoadMoreRef.current = requestLoadMore;

  // Infinite scroll: fetch the next page when the sentinel enters the viewport.
  useEffect(() => {
    if (!hasMore || focusedPostId) return;
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          requestLoadMoreRef.current();
        }
      },
      { rootMargin: `${LOAD_MORE_TRIGGER_MARGIN_PX}px` }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, focusedPostId]);

  // Clear a pending cooldown re-arm on unmount so a stale timer can't fire a
  // fetch after the wall left the screen.
  useEffect(() => {
    return () => clearLoadMoreRetry();
  }, [clearLoadMoreRetry]);

  useEffect(() => {
    if (showWall && !wallHidden) {
      loadPosts();
    }
  }, [profileUserId, showWall, refreshKey, loadPosts, wallHidden]);

  // WebSocket realtime subscription for wall posts
  useEffect(() => {
    if (!profileUserId || !currentUserId || wallHidden) return;

    const wallRoom = `profile_wall_${profileUserId}`;
    wsService.subscribe(wallRoom);

    const unsubscribeNewPost = wsService.on('new_wall_post', (message) => {
      if (message.data) {
        try {
          const postData = typeof message.data === 'string'
            ? JSON.parse(message.data)
            : message.data;

          if (!postData.id || !postData.user_id) return;
          if (postData.user_id !== profileUserId) return;
          // A message queued while the wall owner switched must not leak onto
          // the new owner's wall.
          if (lastOwnerRef.current !== profileUserId) return;

          const postId = String(postData.id);
          const postTimestamp = safeDate(postData.created_at).getTime();

          if (processedPostIdsRef.current.has(postId)) return;

          const currentPendingId = pendingPostIdRef.current;
          const currentPendingTimestamp = pendingPostTimestampRef.current;

          const isRecentPost = currentPendingTimestamp && (postTimestamp - currentPendingTimestamp) < 10000;
          const isPendingPost = currentPendingId && currentPendingId === postId;

          setPosts(prevPosts => {
            const existingPost = prevPosts.find(p => String(p.id) === postId);
            if (existingPost) {
              pendingPostIdRef.current = undefined;
              pendingPostTimestampRef.current = undefined;
              setPendingPostId(undefined);
              setPendingPostTimestamp(undefined);
              return prevPosts;
            }

            if (isRecentPost || isPendingPost) {
              pendingPostIdRef.current = undefined;
              pendingPostTimestampRef.current = undefined;
              setPendingPostId(undefined);
              setPendingPostTimestamp(undefined);
              return prevPosts;
            }

            processedPostIdsRef.current.add(postId);
            const newPost = normalizeWallPostRecord(postData, currentUsernameRef.current);
            return sortWallPosts([newPost, ...prevPosts]);
          });
        } catch (e) {
          console.error('[ProfileWall] Error parsing wall post message:', e);
        }
      }
    });

    const unsubscribeUpdatePost = wsService.on('update_wall_post', (message) => {
      if (message.data) {
        try {
          const postData = typeof message.data === 'string'
            ? JSON.parse(message.data)
            : message.data;
          if (!postData.id) return;
          if (postData.is_hidden === true && currentUserId !== profileUserId) {
            setPosts(prevPosts => prevPosts.filter(post => String(post.id) !== String(postData.id)));
            return;
          }
          setPosts(prevPosts =>
            prevPosts.map(post =>
              String(post.id) === String(postData.id)
                ? normalizeWallPostRecord(postData, currentUsernameRef.current)
                : post
            )
          );
        } catch (e) {
          // Silent error
        }
      }
    });

    const unsubscribeDeletePost = wsService.on('delete_wall_post', (message) => {
      if (message.data) {
        try {
          const postData = typeof message.data === 'string'
            ? JSON.parse(message.data)
            : message.data;
          if (!postData.id) return;
          const postId = String(postData.id);
          setPosts(prevPosts =>
            prevPosts.filter(post => String(post.id) !== postId)
          );
        } catch (e) {
          console.error('[ProfileWall] Error parsing delete wall post message:', e);
        }
      }
    });

    return () => {
      unsubscribeNewPost();
      unsubscribeUpdatePost();
      unsubscribeDeletePost();
      // Leave the wall room on unmount/profile switch: keeping it alive leaked
      // stale room subscriptions (and re-subscribed them on every reconnect).
      wsService.unsubscribe(wallRoom);
    };
  }, [profileUserId, currentUserId, wallHidden]);

  const handleDeletePost = async (postId: string) => {
    if (!currentUserId) return;
    try {
      const postToDelete = posts.find(p => p.id === postId);
      if (postToDelete?.repost_of_post_id) {
        const { error: repostRecordError } = await api
          .from("profile_wall_post_reposts")
          .delete()
          .eq("reposted_wall_post_id", postId)
          .eq("user_id", currentUserId);
        if (repostRecordError) {
          console.error("Error deleting repost record:", repostRecordError);
        }
      }

      const { error } = await api
        .from("profile_wall_posts")
        .delete()
        .eq("id", postId)
        .or(`author_id.eq.${currentUserId},user_id.eq.${currentUserId}`);

      if (error) throw error;
      setPosts((prev) => prev.filter((post) => post.id !== postId));
      toast.success("Пост удален");
    } catch (error) {
      console.error("Error deleting post:", error);
      toast.error("Ошибка удаления поста");
    }
  };

  const handleSetHidden = async (postId: string, hidden: boolean) => {
    if (!currentUserId) return;
    try {
      const { error } = await api
        .from("profile_wall_posts")
        .update({ is_hidden: hidden })
        .eq("id", postId)
        .eq("user_id", currentUserId);
      if (error) throw error;
      setPosts((prev) =>
        prev.map((post) => (post.id === postId ? { ...post, is_hidden: hidden } : post)),
      );
      toast.success(hidden ? "Запись скрыта со стены" : "Запись снова на стене");
    } catch (error) {
      console.error("Error toggling wall post visibility:", error);
      toast.error(hidden ? "Ошибка скрытия записи" : "Ошибка возврата записи");
    }
  };

  const handleTogglePin = async (postId: string) => {
    if (!currentUserId) {
      toast.error("Не авторизован");
      return;
    }
    try {
      const { data, error } = await api.rpc("toggle_wall_post_pin", {
        _post_id: postId,
        _user_id: currentUserId,
      });
      if (error) throw error;
      if (!data) {
        toast.error("У вас нет прав на закрепление этого поста");
        return;
      }
      await loadPosts();
      toast.success("Статус закрепления изменен");
    } catch (error) {
      console.error("Error toggling pin:", error);
      toast.error("Ошибка изменения закрепления");
    }
  };

  const handlePostCreated = (newPost: WallPost) => {
    // Brand-new own wall post starts with the author's auto-upvote already
    // applied server-side (migration 182); paint that snapshot immediately
    // instead of waiting for the vote batch. Removing it still works.
    const hasVoteSnapshot = typeof newPost.my_vote === "number";
    const markedPost = {
      ...normalizeWallPostRecord(newPost as unknown as Record<string, unknown>, currentUsername),
      ...(hasVoteSnapshot
        ? {}
        : { vote_score: 1, my_vote: 1, upvotes_count: 1, downvotes_count: 0 }),
      _localAdd: true
    };
    setPosts((prev) => sortWallPosts([markedPost, ...prev]));
    setShowCreateForm(false);
    setTimeout(() => {
      pendingPostTimestampRef.current = undefined;
      pendingPostIdRef.current = undefined;
      setPendingPostTimestamp(undefined);
      setPendingPostId(undefined);
    }, 5000);
  };

  const handlePostCreatedWithTimestamp = (newPost: WallPost) => {
    handlePostCreated(newPost);
  };

  const handleBeforeCreate = () => {
    const timestamp = Date.now();
    const tempId = crypto.randomUUID();
    pendingPostTimestampRef.current = timestamp;
    pendingPostIdRef.current = tempId;
    setPendingPostTimestamp(timestamp);
    setPendingPostId(tempId);
    return tempId;
  };

  const handlePostUpdated = (updatedPost: WallPost) => {
    setPosts((prev) => prev.map((post) => (post.id === updatedPost.id ? normalizeWallPostRecord(updatedPost as unknown as Record<string, unknown>, currentUsername) : post)));
    setEditingPost(null);
  };

  if (!showWall) {
    return null;
  }

  // The wall is hidden from this viewer server-side — show an explanatory
  // notice instead of the "empty wall" state (which would be misleading).
  if (wallHidden) {
    return (
      <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 px-6 py-12 text-center">
        <Lock className="mx-auto mb-3 h-8 w-8 text-muted-foreground/70" />
        <p className="text-lg font-medium">
          {privateProfile ? "Приватный профиль" : "Стена скрыта"}
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          {privateProfile
            ? "Это приватный профиль — гостевая стена скрыта от не-друзей."
            : "Владелец скрыл стену — записи на ней доступны только друзьям."}
        </p>
      </div>
    );
  }

  if (loading && posts.length === 0) {
    // No skeleton: the header loading bar is the signal, content appears once
    // the first page has fully loaded. Once posts exist, a background refresh
    // keeps them painted instead of blanking the wall.
    return null;
  }

  return (
    <>
      <div className="space-y-4">
        {canPost && !standalone && !focusedPostId && showCreateForm && currentUserId && (
          <WallComposer
            profileUserId={profileUserId}
            profileUsername={ownerUsername}
            currentUserId={currentUserId}
            onPostCreated={handlePostCreatedWithTimestamp}
            onBeforeCreate={handleBeforeCreate}
            onCancel={() => setShowCreateForm(false)}
          />
        )}

        {posts.length === 0 ? (
          <div className="border border-dashed border-border/70 bg-muted/20 py-12 text-center">
            <p className="text-lg font-medium">
              {focusedPostId ? "Запись на стене не найдена" : "На стене пока тихо"}
            </p>
            {!focusedPostId && canPost && (
              <p className="mx-auto mt-2 max-w-sm px-4 text-sm text-muted-foreground">
                Напишите что-нибудь владельцу стены — запись останется только здесь и не попадёт в ленту и поиск.
              </p>
            )}
          </div>
        ) : (
          <div>
            <PostStream>
            {posts
              .filter(post => post.id)
              .map((post) => (
              <motion.div
                key={post.id}
                initial={reduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={CARD_FADE}
              >
              <WallPostCard
                post={post}
                profileUserId={profileUserId}
                currentUserId={currentUserId}
                currentUsername={currentUsername}
                currentProfileUsername={currentUsername}
                isEditing={editingPost === post.id && currentUserId !== null && activeEditingPost?.id === post.id}
                onStartEditing={() => setEditingPost(post.id)}
                onCancelEditing={() => setEditingPost(null)}
                onPostUpdated={handlePostUpdated}
                onDeletePost={handleDeletePost}
                onSetHidden={handleSetHidden}
                onTogglePin={handleTogglePin}
                onRefreshPosts={loadPosts}
                forceCommentsOpen={Boolean(focusedPostId)}
                postHref={focusedPostId ? null : getWallPostPath({ id: post.user_id, public_id: post.user_public_id }, post)}
                standalone={standalone}
                autoplayVideo={autoplayVideo && String(post.id) === String(focusedPostId)}
                onImageClick={(items, idx) => {
                  setGalleryItems(items);
                  setGalleryIndex(idx);
                }}
              />
              </motion.div>
            ))}
            </PostStream>
          </div>
        )}
        {!focusedPostId && hasMore && (
          <div
            ref={sentinelRef}
            data-testid="wall-sentinel"
            className="flex justify-center py-4"
          />
        )}
      </div>
      {!!galleryItems && (
        <Lightbox
          items={galleryItems}
          initialIndex={galleryIndex}
          onClose={() => setGalleryItems(null)}
        />
      )}

      {/* Edit an existing post through the same overlay composer. */}
      {activeEditingPost && currentUserId && (
        <WallComposer
          profileUserId={profileUserId}
          profileUsername={ownerUsername}
          currentUserId={currentUserId}
          editingPost={activeEditingPost}
          onPostUpdated={handlePostUpdated}
          onCancel={() => setEditingPost(null)}
        />
      )}
    </>
  );
};
