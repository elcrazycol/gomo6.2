import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { Edit3, Ghost, Heart, Loader2, Reply, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { api } from "@/integrations/api/compat";
import { invalidateByPrefix } from "@/integrations/api/queryCache";
import { useDateLocale } from "@/i18n/dateLocale";
import { safeDate } from "@/utils/safeDate";
import { storageUrl } from "@/utils/storage";
import { profileUrl } from "@/utils/entityUrl";
import { getCurrentUserMeta } from "@/utils/currentUserMeta";
import { parseAttachments } from "@/components/ThreadAttachments";
import { Lightbox, type LightboxItem } from "@/components/Lightbox";
import { UserAvatar } from "@/components/UserAvatar";
import { ProcessedContent } from "@/components/ProcessedContent";
import { UserInlineBadges } from "@/components/UserInlineBadges";
import { ReportTrigger } from "@/components/moderation/ReportTrigger";
import { WallAttachments } from "@/components/WallAttachments";
import { CommentComposer } from "@/components/comments/CommentComposer";
import { CommentSortControl, type CommentSort } from "@/components/comments/CommentSortControl";
import type { AttachmentMeta } from "@/types/forum";

const MAX_DEPTH = 6;

interface ThreadPost {
  id: string;
  user_public_id?: number | null;
  thread_id: string;
  user_id: string;
  content: string;
  content_json?: unknown;
  image_url?: string | null;
  image_urls?: string[] | null;
  attachments?: unknown;
  reply_to?: string | null;
  is_private?: boolean;
  private_recipient_id?: string | null;
  created_at: string;
  updated_at: string;
  is_deleted?: boolean;
  profiles?: {
    id?: string;
    public_id?: number | null;
    username?: string;
    display_name?: string | null;
    nickname_emoji_id?: string | null;
    avatar_url?: string | null;
    is_anonymous?: boolean;
  } | null;
}

interface LikeData {
  count: number;
  isLiked: boolean;
}

const legacyImageUrls = (post: ThreadPost): string[] =>
  Array.isArray(post.image_urls) && post.image_urls.length > 0
    ? post.image_urls
    : post.image_url
      ? [post.image_url]
      : [];

const buildAttachments = (post: ThreadPost): AttachmentMeta[] => {
  const parsed = parseAttachments(post.attachments);
  const legacy = legacyImageUrls(post).map((url) => ({
    url,
    type: "image" as const,
    mime: "image/*",
    name: "image",
    size: 0,
  }));
  if (parsed.length === 0) return legacy;
  const known = new Set(parsed.map((att) => att.url));
  return [...parsed, ...legacy.filter((att) => !known.has(att.url))];
};

interface NodeContext {
  currentUserId: string | null;
  currentUsername: string;
  currentUserColor: string;
  likes: Record<string, LikeData>;
  replyingTo: string | null;
  editingId: string | null;
  setReplyingTo: (id: string | null) => void;
  setEditingId: (id: string | null) => void;
  addReply: (parentId: string | null, text: string) => Promise<boolean>;
  editPost: (id: string, text: string) => Promise<boolean>;
  deletePost: (id: string) => Promise<boolean>;
  toggleLike: (post: ThreadPost) => Promise<void>;
  onImageClick: (items: LightboxItem[], index: number) => void;
}

const ThreadPostNode = ({
  post,
  children,
  tree,
  depth,
  ctx,
}: {
  post: ThreadPost;
  children: ThreadPost[];
  tree: Map<string | null, ThreadPost[]>;
  depth: number;
  ctx: NodeContext;
}) => {
  const dateLocale = useDateLocale();
  const isDeleted = Boolean(post.is_deleted);
  const isEditing = ctx.editingId === post.id;
  const isReplying = ctx.replyingTo === post.id;
  const [collapsed, setCollapsed] = useState(false);
  const canReply = Boolean(ctx.currentUserId) && !isDeleted && depth < MAX_DEPTH;
  const canEdit = Boolean(ctx.currentUserId) && ctx.currentUserId === post.user_id && !isDeleted;
  const canDelete = Boolean(ctx.currentUserId) && ctx.currentUserId === post.user_id && !isDeleted;
  const canReport = Boolean(ctx.currentUserId) && ctx.currentUserId !== post.user_id && !isDeleted;

  const authorLabel = post.profiles?.display_name || post.profiles?.username || "Аноним";
  const avatarUrl = storageUrl("post-images", post.profiles?.avatar_url);
  const like = ctx.likes[post.id] || { count: 0, isLiked: false };
  const isHiddenPrivate =
    Boolean(post.is_private) &&
    ctx.currentUserId !== post.user_id &&
    ctx.currentUserId !== post.private_recipient_id;
  const attachments = buildAttachments(post);

  return (
    <div data-comment-id={post.id} data-thread-post-node="true" className="py-2">
      <div className="flex items-start gap-2.5">
        {isDeleted ? (
          <UserAvatar
            className="mt-0.5 h-8 w-8 shrink-0 border border-border/70"
            fallback={
              <span className="flex h-full w-full items-center justify-center bg-muted text-muted-foreground/70">
                <Ghost className="h-4 w-4" aria-hidden="true" />
              </span>
            }
          />
        ) : (
          <Link
            to={profileUrl({ id: post.user_id, public_id: post.user_public_id ?? post.profiles?.public_id })}
            className="mt-0.5 shrink-0"
            onClick={(event) => event.stopPropagation()}
          >
            <UserAvatar
              src={avatarUrl}
              userId={post.user_id}
              alt={authorLabel}
              className="h-8 w-8 border border-border/70"
              fallback={
                <span className="flex h-full w-full items-center justify-center bg-primary/10 text-xs font-semibold text-primary">
                  {authorLabel.charAt(0).toUpperCase()}
                </span>
              }
            />
          </Link>
        )}

        <div className="min-w-0 flex-1">
          {isDeleted ? (
            <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <span className="text-sm italic">Автор неизвестен</span>
              <span>{formatDistanceToNow(safeDate(post.created_at), { locale: dateLocale, addSuffix: true })}</span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <Link
                to={profileUrl({ id: post.user_id, public_id: post.user_public_id ?? post.profiles?.public_id })}
                className="text-sm font-semibold text-foreground hover:underline"
                onClick={(event) => event.stopPropagation()}
              >
                {authorLabel}
              </Link>
              <UserInlineBadges
                userId={post.user_id}
                emojiId={post.profiles?.nickname_emoji_id}
                className="contents"
              />
              <span>{formatDistanceToNow(safeDate(post.created_at), { locale: dateLocale, addSuffix: true })}</span>
              {post.updated_at && post.updated_at !== post.created_at && <span>(ред.)</span>}
            </div>
          )}

          {isEditing ? (
            <div className="mt-2">
              <CommentComposer
                placeholder="Измените пост"
                submitLabel="Сохранить"
                initialText={post.content || ""}
                compact
                autoFocus
                onCancel={() => ctx.setEditingId(null)}
                onSubmit={async (text) => {
                  const ok = await ctx.editPost(post.id, text);
                  if (ok) ctx.setEditingId(null);
                  return ok;
                }}
              />
            </div>
          ) : isDeleted ? (
            <div className="mt-1 text-sm italic text-muted-foreground/70">Пост удалён</div>
          ) : (
            <>
              <div className="mt-1 max-w-[68ch] break-words text-sm leading-6 text-foreground/95">
                {isHiddenPrivate ? (
                  <span className="italic text-muted-foreground">Приватный ответ</span>
                ) : (
                  <ProcessedContent
                    content={post.content || ""}
                    contentJson={post.content_json}
                    currentUserId={ctx.currentUserId}
                    isAdmin={false}
                    currentUsername={ctx.currentUsername}
                    currentUserColor={ctx.currentUserColor}
                    postAuthorId={post.user_id}
                    postAuthorPublicId={post.user_public_id ?? post.profiles?.public_id}
                    authorUsername={post.profiles?.username}
                  />
                )}
              </div>
              {attachments.length > 0 && !isHiddenPrivate && (
                <div className="mt-2">
                  <WallAttachments
                    attachments={attachments}
                    galleryKey={`thread-post-${post.id}`}
                    onImageClick={ctx.onImageClick}
                  />
                </div>
              )}
            </>
          )}

          {!isEditing && (
            <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              {!isDeleted && ctx.currentUserId && (
                <button
                  type="button"
                  onClick={() => void ctx.toggleLike(post)}
                  className={`inline-flex items-center gap-1 hover:text-foreground ${like.isLiked ? "text-red-500 hover:text-red-600" : ""}`}
                  title={like.isLiked ? "Убрать лайк" : "Нравится"}
                >
                  <Heart className={`h-3.5 w-3.5 ${like.isLiked ? "fill-current" : ""}`} />
                  {like.count > 0 && <span>{like.count}</span>}
                </button>
              )}
              {canReply && (
                <button
                  type="button"
                  onClick={() => ctx.setReplyingTo(isReplying ? null : post.id)}
                  className="inline-flex items-center gap-1 hover:text-foreground"
                  title="Ответить"
                >
                  <Reply className="h-3.5 w-3.5" />
                  <span>Ответить</span>
                </button>
              )}
              {canEdit && (
                <button
                  type="button"
                  onClick={() => ctx.setEditingId(post.id)}
                  className="inline-flex items-center gap-1 hover:text-foreground"
                  title="Редактировать"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  onClick={() => void ctx.deletePost(post.id)}
                  className="inline-flex items-center gap-1 hover:text-destructive"
                  title="Удалить"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
              {canReport && <ReportTrigger targetType="post" targetId={post.id} />}
            </div>
          )}

          {isReplying && (
            <div className="mt-2">
              <CommentComposer
                placeholder="Напишите ответ"
                submitLabel="Ответить"
                compact
                autoFocus
                onCancel={() => ctx.setReplyingTo(null)}
                onSubmit={async (text) => {
                  const ok = await ctx.addReply(post.id, text);
                  if (ok) ctx.setReplyingTo(null);
                  return ok;
                }}
              />
            </div>
          )}
        </div>
      </div>

      {children.length > 0 && (
        <div className="ml-4 mt-2 border-l border-border/50 pl-3">
          <button
            type="button"
            onClick={() => setCollapsed((value) => !value)}
            className="mb-1 text-xs text-muted-foreground hover:text-foreground"
          >
            {collapsed ? `Показать ${children.length} ${children.length === 1 ? "ответ" : "ответов"}` : "Свернуть"}
          </button>
          {!collapsed && (
            <div>
              {children.map((child) => (
                <ThreadPostNode
                  key={child.id}
                  post={child}
                  children={tree.get(child.id) || []}
                  tree={tree}
                  depth={depth + 1}
                  ctx={ctx}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

interface ThreadCommentTreeProps {
  threadId: string;
  currentUserId: string | null;
  onPostCountChange?: (delta: number) => void;
}

/** Simple thread comment tree — same plain recursive UI as wall comments. */
export const ThreadCommentTree = ({
  threadId,
  currentUserId,
  onPostCountChange,
}: ThreadCommentTreeProps) => {
  const [posts, setPosts] = useState<ThreadPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [sort, setSort] = useState<CommentSort>("hot");
  const [likes, setLikes] = useState<Record<string, LikeData>>({});
  const [currentUsername, setCurrentUsername] = useState("");
  const [currentUserColor, setCurrentUserColor] = useState("");
  const [galleryItems, setGalleryItems] = useState<LightboxItem[] | null>(null);
  const [galleryIndex, setGalleryIndex] = useState(0);

  useEffect(() => {
    if (!currentUserId) return;
    getCurrentUserMeta(currentUserId)
      .then((meta) => {
        setCurrentUsername(meta.username);
        setCurrentUserColor(meta.color);
      })
      .catch(() => {});
  }, [currentUserId]);

  const loadProfiles = useCallback(async (userIds: string[]): Promise<Map<string, ThreadPost["profiles"]>> => {
    const unique = [...new Set(userIds.filter(Boolean))];
    const map = new Map<string, ThreadPost["profiles"]>();
    if (unique.length === 0) return map;
    try {
      const response = await fetch(`/api/v1/profiles?id=in.(${unique.join(",")})`);
      const result = await response.json();
      for (const profile of (result.data || []) as Array<{ id: string } & ThreadPost["profiles"]>) {
        map.set(profile.id, profile);
      }
    } catch (error) {
      console.warn("Failed to load post profiles:", (error as Error).message);
    }
    return map;
  }, []);

  const loadPosts = useCallback(async (): Promise<ThreadPost[]> => {
    try {
      const { data, error } = await api
        .from("posts")
        .select("*")
        .eq("thread_id", threadId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      const list = (data || []) as ThreadPost[];
      const profiles = await loadProfiles(list.map((post) => post.user_id));
      const merged = list.map((post) => ({ ...post, profiles: profiles.get(post.user_id) ?? null }));
      setPosts(merged);
      return merged;
    } catch (error) {
      console.error("Error loading posts:", error);
      toast.error("Не удалось загрузить комментарии");
      return [];
    } finally {
      setLoading(false);
    }
  }, [threadId, loadProfiles]);

  const loadLikes = useCallback(
    async (postIds: string[]) => {
      if (postIds.length === 0) return;
      try {
        const result = (await api.rpc("get_post_likes_batch", {
          post_ids: postIds.join(","),
          user_uuid: currentUserId || "",
        })) as { data?: Array<{ post_id?: string; count?: number; is_liked?: boolean }> };
        const next: Record<string, LikeData> = {};
        for (const item of result.data || []) {
          if (!item.post_id) continue;
          next[item.post_id] = { count: item.count ?? 0, isLiked: Boolean(item.is_liked) };
        }
        setLikes((prev) => ({ ...prev, ...next }));
      } catch (error) {
        console.warn("Failed to load like data batch:", (error as Error).message);
      }
    },
    [currentUserId],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      const list = await loadPosts();
      if (!cancelled) await loadLikes(list.map((post) => post.id));
    })();
    return () => {
      cancelled = true;
    };
  }, [loadPosts, loadLikes]);

  const authHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const { data: { session } } = await api.auth.getSession();
    return {
      "Content-Type": "application/json",
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
    };
  }, []);

  const addReply = useCallback(
    async (parentId: string | null, text: string): Promise<boolean> => {
      if (!currentUserId) return false;
      const value = text.trim();
      if (!value) {
        toast.error("Напишите ответ");
        return false;
      }
      try {
        const headers = await authHeaders();
        const response = await fetch("/api/rpc/create_post", {
          method: "POST",
          headers,
          body: JSON.stringify({
            thread_id: threadId,
            content: value,
            content_json: null,
            image_urls: null,
            attachments: null,
            reply_to: parentId,
          }),
        });
        if (!response.ok) {
          const err = await response.json().catch(() => ({}));
          throw new Error(err.error || "Не удалось отправить ответ");
        }
        const list = await loadPosts();
        await loadLikes(list.map((post) => post.id));
        onPostCountChange?.(1);
        invalidateByPrefix("/api/v1/posts");
        invalidateByPrefix("/api/v1/threads");
        toast.success("Ответ опубликован");
        return true;
      } catch (error) {
        console.error("Error creating post:", error);
        toast.error("Не удалось отправить ответ");
        return false;
      }
    },
    [currentUserId, threadId, authHeaders, loadPosts, loadLikes, onPostCountChange],
  );

  const editPost = useCallback(
    async (postId: string, text: string): Promise<boolean> => {
      const value = text.trim();
      if (!value) {
        toast.error("Напишите ответ");
        return false;
      }
      try {
        const headers = await authHeaders();
        const response = await fetch(`/api/v1/posts?id=eq.${postId}`, {
          method: "PUT",
          headers,
          body: JSON.stringify({ content: value, content_json: null }),
        });
        if (!response.ok) throw new Error("Не удалось обновить пост");
        await loadPosts();
        invalidateByPrefix("/api/v1/posts");
        toast.success("Пост обновлён");
        return true;
      } catch (error) {
        console.error("Error updating post:", error);
        toast.error("Не удалось обновить пост");
        return false;
      }
    },
    [authHeaders, loadPosts],
  );

  const deletePost = useCallback(
    async (postId: string): Promise<boolean> => {
      try {
        const headers = await authHeaders();
        const response = await fetch(`/api/v1/posts?id=eq.${postId}`, {
          method: "DELETE",
          headers,
        });
        if (!response.ok) throw new Error("Не удалось удалить пост");
        setPosts((prev) => prev.filter((post) => post.id !== postId));
        onPostCountChange?.(-1);
        if (editingId === postId) setEditingId(null);
        if (replyingTo === postId) setReplyingTo(null);
        invalidateByPrefix("/api/v1/posts");
        invalidateByPrefix("/api/v1/threads");
        toast.success("Пост удалён");
        return true;
      } catch (error) {
        console.error("Error deleting post:", error);
        toast.error("Не удалось удалить пост");
        return false;
      }
    },
    [authHeaders, editingId, replyingTo, onPostCountChange],
  );

  const toggleLike = useCallback(
    async (post: ThreadPost) => {
      if (!currentUserId) return;
      const prev = likes[post.id] || { count: 0, isLiked: false };
      try {
        if (prev.isLiked) {
          setLikes((current) => ({
            ...current,
            [post.id]: { count: Math.max(0, prev.count - 1), isLiked: false },
          }));
          const { error } = await api.from("post_likes").delete().eq("post_id", post.id).eq("user_id", currentUserId);
          if (error) throw error;
        } else {
          setLikes((current) => ({
            ...current,
            [post.id]: { count: prev.count + 1, isLiked: true },
          }));
          const { error } = await api.from("post_likes").insert({ post_id: post.id, user_id: currentUserId });
          if (error) throw error;
        }
      } catch {
        setLikes((current) => ({ ...current, [post.id]: prev }));
      }
    },
    [currentUserId, likes],
  );

  const tree = useMemo(() => {
    const byParent = new Map<string | null, ThreadPost[]>();
    for (const post of posts) {
      const key = post.reply_to || null;
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key)!.push(post);
    }
    return byParent;
  }, [posts]);

  const rootComments = useMemo(() => {
    const list = [...(tree.get(null) || [])];
    list.sort((a, b) => {
      if (sort === "hot") {
        const diff = (likes[b.id]?.count ?? 0) - (likes[a.id]?.count ?? 0);
        if (diff !== 0) return diff;
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      }
      const ta = new Date(a.created_at).getTime();
      const tb = new Date(b.created_at).getTime();
      return sort === "newest" ? tb - ta : ta - tb;
    });
    return list;
  }, [tree, sort, likes]);
  const ctx: NodeContext = {
    currentUserId,
    currentUsername,
    currentUserColor,
    likes,
    replyingTo,
    editingId,
    setReplyingTo,
    setEditingId,
    addReply,
    editPost,
    deletePost,
    toggleLike,
    onImageClick: (items, index) => {
      setGalleryItems(items);
      setGalleryIndex(index);
    },
  };

  return (
    <div>
      {currentUserId && (
        <div className="mb-2">
          <CommentComposer
            placeholder="Напишите ответ"
            submitLabel="Ответить"
            leading={<CommentSortControl value={sort} onChange={setSort} />}
            onSubmit={(text) => addReply(null, text)}
          />
        </div>
      )}
      {!currentUserId && (
        <div className="mb-2 flex items-center justify-between">
          <CommentSortControl value={sort} onChange={setSort} />
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Загрузка комментариев…
        </div>
      ) : rootComments.length === 0 ? (
        <div className="py-2 text-sm text-muted-foreground">
          Тут пока пусто, но это можно исправить.
        </div>
      ) : (
        <div>
          {rootComments.map((post) => (
            <ThreadPostNode
              key={post.id}
              post={post}
              children={tree.get(post.id) || []}
              tree={tree}
              depth={0}
              ctx={ctx}
            />
          ))}
        </div>
      )}

      {!currentUserId && (
        <p className="mt-3 text-xs text-muted-foreground">Войдите, чтобы оставить комментарий.</p>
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
