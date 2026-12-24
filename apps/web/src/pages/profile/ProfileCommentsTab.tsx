import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";

import { CommentCore } from "@/components/comments/CommentCore";
import { ContentEnter } from "@/components/motion/ContentEnter";
import { PostStream } from "@/components/post/PostCardChrome";
import { useLoadingBarStore } from "@/stores/loadingBarStore";
import type { Profile } from "./types";

interface ProfileCommentsTabProps {
  userId: string;
  profile: Profile;
  currentUser: { id: string } | null;
  currentUsername: string;
  currentUserColor: string;
}

const PAGE_SIZE = 20;
const PRELOAD_MARGIN_PX = 400;

interface ParentComment {
  authorId: string;
  authorPublicId?: number | null;
  authorUsername?: string | null;
  authorDisplayName?: string | null;
  authorNicknameEmojiId?: string | null;
  authorAvatarUrl?: string | null;
  authorIsAnonymous?: boolean;
  isDeleted?: boolean;
  content: string;
  contentJson?: unknown;
  createdAt: string;
  updatedAt?: string | null;
}

interface ProfileCommentItem {
  key: string;
  kind: "thread" | "wall";
  id: string;
  content: string;
  contentJson?: unknown;
  createdAt: string;
  updatedAt?: string | null;
  threadId?: string;
  postId?: string;
  replyTo?: string | null;
  parentId?: string | null;
}

interface WallPostMeta {
  ownerParam: string;
  postParam: string;
}

/**
 * «Комментарии» tab: every visible comment the profile owner left on threads
 * and profile walls, newest first. Both sources are paged independently and
 * merged by creation time; privacy is enforced server-side by each endpoint.
 */
export const ProfileCommentsTab = ({
  userId,
  profile,
  currentUser,
  currentUsername,
  currentUserColor,
}: ProfileCommentsTabProps) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [items, setItems] = useState<ProfileCommentItem[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [wallMeta, setWallMeta] = useState<Map<string, WallPostMeta>>(() => new Map());
  const [parents, setParents] = useState<Map<string, ParentComment>>(() => new Map());

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const loadingRef = useRef(false);
  const hasMoreRef = useRef(false);
  const threadExhaustedRef = useRef(false);
  const wallExhaustedRef = useRef(false);
  const threadOffsetRef = useRef(0);
  const wallOffsetRef = useRef(0);
  const wallMetaRef = useRef<Map<string, WallPostMeta>>(new Map());
  const parentsRef = useRef<Map<string, ParentComment>>(new Map());
  const requestRef = useRef<() => void>(() => {});

  const loadWallMeta = useCallback(async (postIds: string[]) => {
    const missing = [...new Set(postIds.filter((id) => id && !wallMetaRef.current.has(id)))];
    if (missing.length === 0) return;
    try {
      const response = await fetch(
        `/api/v1/profile_wall_posts?id=in.(${missing.join(",")})&limit=${missing.length}`,
      );
      if (!response.ok) return;
      const json = await response.json();
      const rows = Array.isArray(json.data) ? (json.data as Record<string, unknown>[]) : [];
      let changed = false;
      for (const row of rows) {
        const id = typeof row.id === "string" ? row.id : "";
        if (!id) continue;
        const owner = row.user_public_id ?? row.user_id;
        const post = row.public_id ?? row.id;
        if (owner == null || post == null) continue;
        wallMetaRef.current.set(id, { ownerParam: String(owner), postParam: String(post) });
        changed = true;
      }
      if (changed) setWallMeta(new Map(wallMetaRef.current));
    } catch {
      /* best-effort: the comment still renders with a fallback link */
    }
  }, []);

  const mergeParents = (entries: Map<string, ParentComment>) => {
    if (entries.size === 0) return;
    let changed = false;
    for (const [key, value] of entries) {
      if (!parentsRef.current.has(key)) {
        parentsRef.current.set(key, value);
        changed = true;
      }
    }
    if (changed) setParents(new Map(parentsRef.current));
  };

  const loadThreadParents = useCallback(async (replyIds: string[]) => {
    const missing = [...new Set(replyIds.filter((id) => id && !parentsRef.current.has(`thread:${id}`)))];
    if (missing.length === 0) return;
    try {
      const response = await fetch(`/api/v1/posts?id=in.(${missing.join(",")})&limit=${missing.length}`);
      if (!response.ok) return;
      const json = await response.json();
      const rows = Array.isArray(json.data) ? (json.data as Record<string, unknown>[]) : [];
      const entries = new Map<string, ParentComment>();
      for (const row of rows) {
        const id = typeof row.id === "string" ? row.id : "";
        if (!id) continue;
        entries.set(`thread:${id}`, {
          authorId: String(row.user_id ?? ""),
          authorPublicId: typeof row.user_public_id === "number" ? row.user_public_id : null,
          authorUsername: typeof row.username === "string" ? row.username : null,
          authorDisplayName: typeof row.display_name === "string" ? row.display_name : null,
          authorNicknameEmojiId: typeof row.nickname_emoji_id === "string" ? row.nickname_emoji_id : null,
          authorAvatarUrl: typeof row.avatar_url === "string" ? row.avatar_url : null,
          content: typeof row.content === "string" ? row.content : "",
          contentJson: row.content_json ?? undefined,
          createdAt: String(row.created_at ?? new Date().toISOString()),
          updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
        });
      }
      mergeParents(entries);
    } catch {
      /* best-effort: the author's comment still renders on its own */
    }
  }, []);

  const loadWallParents = useCallback(async (parentIds: string[]) => {
    const missing = [...new Set(parentIds.filter((id) => id && !parentsRef.current.has(`wall:${id}`)))];
    if (missing.length === 0) return;
    try {
      const response = await fetch(`/api/v1/profile_wall_post_comments?id=in.(${missing.join(",")})&limit=${missing.length}`);
      if (!response.ok) return;
      const json = await response.json();
      const rows = Array.isArray(json.data) ? (json.data as Record<string, unknown>[]) : [];
      const entries = new Map<string, ParentComment>();
      for (const row of rows) {
        const id = typeof row.id === "string" ? row.id : "";
        if (!id) continue;
        const author = (row.author && typeof row.author === "object" ? row.author : {}) as Record<string, unknown>;
        entries.set(`wall:${id}`, {
          authorId: String(row.user_id ?? author.id ?? ""),
          authorPublicId: typeof author.public_id === "number" ? author.public_id : null,
          authorUsername: typeof author.username === "string" ? author.username : null,
          authorDisplayName: typeof author.display_name === "string" ? author.display_name : null,
          authorNicknameEmojiId: typeof author.nickname_emoji_id === "string" ? author.nickname_emoji_id : null,
          authorAvatarUrl: typeof author.avatar_url === "string" ? author.avatar_url : null,
          authorIsAnonymous: Boolean(author.is_anonymous),
          isDeleted: Boolean(row.is_deleted),
          content: typeof row.content === "string" ? row.content : "",
          contentJson: row.content_json ?? undefined,
          createdAt: String(row.created_at ?? new Date().toISOString()),
          updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
        });
      }
      mergeParents(entries);
    } catch {
      /* best-effort: the author's comment still renders on its own */
    }
  }, []);

  const loadPage = useCallback(async () => {
    if (!userId || loadingRef.current) return;
    if (threadExhaustedRef.current && wallExhaustedRef.current) return;

    loadingRef.current = true;
    const { begin, end } = useLoadingBarStore.getState();
    begin();
    try {
      const threadReq = threadExhaustedRef.current
        ? Promise.resolve<Record<string, unknown>[]>([])
        : fetch(
            `/api/v1/posts?user_id=eq.${userId}&order=created_at.desc&order=id.desc&limit=${PAGE_SIZE}&offset=${threadOffsetRef.current}`,
          )
            .then((res) => (res.ok ? res.json() : { data: [] }))
            .then((json) => (Array.isArray(json.data) ? (json.data as Record<string, unknown>[]) : []));
      const wallReq = wallExhaustedRef.current
        ? Promise.resolve<Record<string, unknown>[]>([])
        : fetch(
            `/api/v1/profile_wall_post_comments?user_id=eq.${userId}&order=created_at.desc&order=id.desc&limit=${PAGE_SIZE}&offset=${wallOffsetRef.current}`,
          )
            .then((res) => (res.ok ? res.json() : { data: [] }))
            .then((json) => (Array.isArray(json.data) ? (json.data as Record<string, unknown>[]) : []));

      const [threadRows, wallRows] = await Promise.all([threadReq, wallReq]);
      threadOffsetRef.current += threadRows.length;
      wallOffsetRef.current += wallRows.length;
      if (threadRows.length < PAGE_SIZE) threadExhaustedRef.current = true;
      if (wallRows.length < PAGE_SIZE) wallExhaustedRef.current = true;
      const more = !threadExhaustedRef.current || !wallExhaustedRef.current;
      hasMoreRef.current = more;
      setHasMore(more);

      const mapped: ProfileCommentItem[] = [
        ...threadRows.map((raw) => ({
          key: `thread:${String(raw.id ?? "")}`,
          kind: "thread" as const,
          id: String(raw.id ?? ""),
          content: typeof raw.content === "string" ? raw.content : "",
          contentJson: raw.content_json ?? undefined,
          createdAt: String(raw.created_at ?? new Date().toISOString()),
          updatedAt: typeof raw.updated_at === "string" ? raw.updated_at : null,
          threadId: String(raw.thread_id ?? ""),
          replyTo: typeof raw.reply_to === "string" ? raw.reply_to : null,
        })),
        ...wallRows.map((raw) => ({
          key: `wall:${String(raw.id ?? "")}`,
          kind: "wall" as const,
          id: String(raw.id ?? ""),
          content: typeof raw.content === "string" ? raw.content : "",
          contentJson: raw.content_json ?? undefined,
          createdAt: String(raw.created_at ?? new Date().toISOString()),
          updatedAt: typeof raw.updated_at === "string" ? raw.updated_at : null,
          postId: String(raw.post_id ?? ""),
          parentId: typeof raw.parent_id === "string" ? raw.parent_id : null,
        })),
      ].filter((item) => item.id);

      setItems((prev) => {
        const base = prev ?? [];
        const seen = new Set(base.map((item) => item.key));
        const fresh = mapped.filter((item) => !seen.has(item.key));
        return [...base, ...fresh].sort(
          (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
        );
      });

      const wallPostIds = wallRows
        .map((raw) => String(raw.post_id ?? ""))
        .filter(Boolean);
      if (wallPostIds.length > 0) void loadWallMeta(wallPostIds);
      const threadParentIds = threadRows
        .map((raw) => (typeof raw.reply_to === "string" ? raw.reply_to : ""))
        .filter(Boolean);
      const wallParentIds = wallRows
        .map((raw) => (typeof raw.parent_id === "string" ? raw.parent_id : ""))
        .filter(Boolean);
      if (threadParentIds.length > 0) void loadThreadParents(threadParentIds);
      if (wallParentIds.length > 0) void loadWallParents(wallParentIds);
    } catch (error) {
      console.error("Error loading profile comments:", error);
      toast.error(t("profile.commentsLoadError"));
      hasMoreRef.current = false;
      setHasMore(false);
    } finally {
      end();
      loadingRef.current = false;
      setLoaded(true);
      requestRef.current();
    }
  }, [userId, t, loadWallMeta, loadThreadParents, loadWallParents]);

  useEffect(() => {
    threadExhaustedRef.current = false;
    wallExhaustedRef.current = false;
    threadOffsetRef.current = 0;
    wallOffsetRef.current = 0;
    hasMoreRef.current = true;
    wallMetaRef.current = new Map();
    setWallMeta(new Map());
    parentsRef.current = new Map();
    setParents(new Map());
    setItems(null);
    setLoaded(false);
    void loadPage();
    // Component is keyed by userId; run once per profile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const request = useCallback(() => {
    if (!hasMoreRef.current || loadingRef.current) return;
    const el = sentinelRef.current;
    if (!el) return;
    const viewport = window.innerHeight || document.documentElement.clientHeight || 0;
    if (el.getBoundingClientRect().top <= viewport + PRELOAD_MARGIN_PX) {
      void loadPage();
    }
  }, [loadPage]);
  requestRef.current = request;

  useEffect(() => {
    if (!hasMore || !loaded) return;
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) requestRef.current();
      },
      { rootMargin: `0px 0px ${PRELOAD_MARGIN_PX}px 0px` },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loaded]);

  if (!loaded) return null;

  return (
    <ContentEnter>
      {!items || items.length === 0 ? (
        <p className="text-muted-foreground">{t("profile.noComments")}</p>
      ) : (
        <PostStream>
          {items.map((item) => {
            const meta = item.kind === "wall" && item.postId ? wallMeta.get(item.postId) : undefined;
            const href =
              item.kind === "thread"
                ? `/thread/${item.threadId || item.id}`
                : meta
                  ? `/profile/${meta.ownerParam}/wall/${meta.postParam}`
                  : `/profile/${userId}/wall/${item.postId || item.id}`;
            const parentKey = item.kind === "thread"
              ? item.replyTo ? `thread:${item.replyTo}` : null
              : item.parentId ? `wall:${item.parentId}` : null;
            const parent = parentKey ? parents.get(parentKey) : undefined;
            const ownComment = (
              <CommentCore
                authorId={profile.id}
                authorPublicId={profile.public_id}
                authorUsername={profile.username}
                authorDisplayName={profile.display_name}
                authorNicknameEmojiId={profile.nickname_emoji_id}
                authorAvatarUrl={profile.avatar_url}
                authorIsAnonymous={profile.is_anonymous}
                createdAt={item.createdAt}
                updatedAt={item.updatedAt}
                content={item.content}
                contentJson={item.contentJson}
                currentUserId={currentUser?.id ?? null}
                currentUsername={currentUsername}
                currentUserColor={currentUserColor}
                postAuthorId={profile.id}
                postAuthorPublicId={profile.public_id}
              />
            );
            const target = `${href}?comment=${encodeURIComponent(item.id)}`;
            return (
              <article
                key={item.key}
                role="link"
                tabIndex={0}
                onClick={(event) => {
                  if ((event.target as HTMLElement).closest("button,input,textarea,select")) return;
                  navigate(target);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  navigate(target);
                }}
                className="cursor-pointer px-4 py-3 transition-colors hover:bg-foreground/[0.025] focus-visible:bg-foreground/[0.04] focus-visible:outline-none"
              >
                {parent ? (
                  <div>
                    <CommentCore
                      authorId={parent.authorId}
                      authorPublicId={parent.authorPublicId}
                      authorUsername={parent.authorUsername}
                      authorDisplayName={parent.authorDisplayName}
                      authorNicknameEmojiId={parent.authorNicknameEmojiId}
                      authorAvatarUrl={parent.authorAvatarUrl}
                      authorIsAnonymous={parent.authorIsAnonymous}
                      isDeleted={parent.isDeleted}
                      createdAt={parent.createdAt}
                      updatedAt={parent.updatedAt}
                      content={parent.content}
                      contentJson={parent.contentJson}
                      currentUserId={currentUser?.id ?? null}
                      currentUsername={currentUsername}
                      currentUserColor={currentUserColor}
                      postAuthorId={parent.authorId}
                      postAuthorPublicId={parent.authorPublicId}
                      clampLines={3}
                      className="py-1"
                    />
                    <div className="ml-3 mt-0.5 border-l-2 border-border/80 pl-2.5 py-1">
                      {ownComment}
                    </div>
                  </div>
                ) : (
                  ownComment
                )}
              </article>
            );
          })}
        </PostStream>
      )}

      {hasMore && <div ref={sentinelRef} className="h-px" aria-hidden="true" />}
    </ContentEnter>
  );
};
