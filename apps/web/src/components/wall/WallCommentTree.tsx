import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { Edit3, Ghost, Heart, Loader2, Reply, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { api } from "@/integrations/api/compat";
import { useDateLocale } from "@/i18n/dateLocale";
import { UserAvatar } from "@/components/UserAvatar";
import { ProcessedContent } from "@/components/ProcessedContent";
import { UserInlineBadges } from "@/components/UserInlineBadges";
import { ReportTrigger } from "@/components/moderation/ReportTrigger";
import { CommentComposer } from "@/components/comments/CommentComposer";
import { CommentSortControl, type CommentSort } from "@/components/comments/CommentSortControl";
import { storageUrl } from "@/utils/storage";
import { safeDate } from "@/utils/safeDate";
import { profileUrl } from "@/utils/entityUrl";
import { normalizeWallComment, type WallComment } from "@/utils/wallNormalizers";

const MAX_DEPTH = 5;

interface WallCommentTreeProps {
  postId: string;
  postUserId: string;
  currentUserId: string | null;
  currentUsername: string;
  onCommentCountChange: (delta: number) => void;
  onFirstLoad?: () => void;
}

interface NodeContext {
  currentUserId: string | null;
  postUserId: string;
  currentUsername: string;
  replyingTo: string | null;
  editingId: string | null;
  setReplyingTo: (id: string | null) => void;
  setEditingId: (id: string | null) => void;
  addComment: (parentId: string | null, text: string) => Promise<boolean>;
  editComment: (id: string, text: string) => Promise<boolean>;
  deleteComment: (id: string) => Promise<boolean>;
}

const WallCommentNode = ({
  comment,
  children,
  tree,
  depth,
  ctx,
}: {
  comment: WallComment;
  children: WallComment[];
  tree: Map<string | null, WallComment[]>;
  depth: number;
  ctx: NodeContext;
}) => {
  const dateLocale = useDateLocale();
  const isDeleted = Boolean(comment.is_deleted);
  const isEditing = ctx.editingId === comment.id;
  const isReplying = ctx.replyingTo === comment.id;
  const [collapsed, setCollapsed] = useState(false);
  const [likeCount, setLikeCount] = useState(comment.likes_count ?? 0);
  const [isLiked, setIsLiked] = useState(Boolean(comment.liked_by_viewer));
  const [likeBusy, setLikeBusy] = useState(false);

  useEffect(() => {
    setLikeCount(comment.likes_count ?? 0);
    setIsLiked(Boolean(comment.liked_by_viewer));
  }, [comment.likes_count, comment.liked_by_viewer]);

  const canEdit = Boolean(ctx.currentUserId) && ctx.currentUserId === comment.user_id && !isDeleted;
  const canDelete = Boolean(ctx.currentUserId) && (ctx.currentUserId === comment.user_id || ctx.currentUserId === ctx.postUserId) && !isDeleted;
  const canReply = Boolean(ctx.currentUserId) && !isDeleted && depth < MAX_DEPTH;
  const canReport = Boolean(ctx.currentUserId) && ctx.currentUserId !== comment.user_id && !isDeleted;

  const authorLabel = comment.author?.display_name || comment.author?.username || "Аноним";
  const avatarUrl = storageUrl("post-images", comment.author?.avatar_url);

  const toggleLike = async () => {
    if (!ctx.currentUserId || likeBusy) return;
    setLikeBusy(true);
    const prevLiked = isLiked;
    const prevCount = likeCount;
    setIsLiked(!isLiked);
    setLikeCount((count) => Math.max(0, count + (isLiked ? -1 : 1)));
    try {
      if (prevLiked) {
        const { error } = await api
          .from("profile_wall_comment_likes")
          .delete()
          .eq("comment_id", comment.id)
          .eq("user_id", ctx.currentUserId);
        if (error) throw error;
      } else {
        const { error } = await api
          .from("profile_wall_comment_likes")
          .insert({ comment_id: comment.id, user_id: ctx.currentUserId });
        if (error) throw error;
      }
    } catch {
      setIsLiked(prevLiked);
      setLikeCount(prevCount);
    } finally {
      setLikeBusy(false);
    }
  };

  return (
    <div data-wall-comment-node="true" data-comment-id={comment.id} className="py-2">
      <div className="flex items-start gap-2.5">
        {isDeleted ? (
          <div data-wall-avatar="deleted" className="mt-0.5 shrink-0">
            <UserAvatar
              className="h-8 w-8 border border-border/70"
              fallback={
                <span className="flex h-full w-full items-center justify-center bg-muted text-muted-foreground/70">
                  <Ghost className="h-4 w-4" aria-hidden="true" />
                </span>
              }
            />
          </div>
        ) : (
          <Link
            to={profileUrl({ id: comment.user_id, public_id: comment.author?.public_id })}
            className="mt-0.5 shrink-0"
            onClick={(event) => event.stopPropagation()}
          >
            <UserAvatar
              src={avatarUrl}
              userId={comment.user_id}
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
              <span>{formatDistanceToNow(safeDate(comment.created_at), { locale: dateLocale, addSuffix: true })}</span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <Link
                to={profileUrl({ id: comment.user_id, public_id: comment.author?.public_id })}
                className="text-sm font-semibold text-foreground hover:underline"
                onClick={(event) => event.stopPropagation()}
              >
                {authorLabel}
              </Link>
              <UserInlineBadges
                userId={comment.user_id}
                emojiId={comment.author?.nickname_emoji_id}
                className="contents"
              />
              <span>{formatDistanceToNow(safeDate(comment.created_at), { locale: dateLocale, addSuffix: true })}</span>
              {comment.updated_at && comment.updated_at !== comment.created_at && <span>(ред.)</span>}
            </div>
          )}

          {isEditing ? (
            <div className="mt-2">
              <CommentComposer
                placeholder="Измените комментарий"
                submitLabel="Сохранить"
                initialText={comment.content || ""}
                compact
                autoFocus
                onCancel={() => ctx.setEditingId(null)}
                onSubmit={async (text) => {
                  const ok = await ctx.editComment(comment.id, text);
                  if (ok) ctx.setEditingId(null);
                  return ok;
                }}
              />
            </div>
          ) : isDeleted ? (
            <div className="mt-1 text-sm italic text-muted-foreground/70">Комментарий удалён</div>
          ) : (
            <div className="mt-1 max-w-[68ch] break-words text-sm leading-6 text-foreground/95">
              <ProcessedContent
                content={comment.content || ""}
                contentJson={comment.content_json}
                currentUserId={ctx.currentUserId}
                isAdmin={false}
                currentUsername={ctx.currentUsername}
              />
            </div>
          )}

          {!isEditing && (
            <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              {!isDeleted && ctx.currentUserId && (
                <button
                  type="button"
                  onClick={() => void toggleLike()}
                  disabled={likeBusy}
                  className={`inline-flex items-center gap-1 hover:text-foreground ${isLiked ? "text-red-500 hover:text-red-600" : ""}`}
                  title={isLiked ? "Убрать лайк" : "Нравится"}
                >
                  <Heart className={`h-3.5 w-3.5 ${isLiked ? "fill-current" : ""}`} />
                  {likeCount > 0 && <span>{likeCount}</span>}
                </button>
              )}
              {canReply && (
                <button
                  type="button"
                  onClick={() => ctx.setReplyingTo(isReplying ? null : comment.id)}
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
                  onClick={() => ctx.setEditingId(comment.id)}
                  className="inline-flex items-center gap-1 hover:text-foreground"
                  title="Редактировать"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  onClick={() => void ctx.deleteComment(comment.id)}
                  className="inline-flex items-center gap-1 hover:text-destructive"
                  title="Удалить"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
              {canReport && <ReportTrigger targetType="wall_comment" targetId={comment.id} />}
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
                  const ok = await ctx.addComment(comment.id, text);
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
                <WallCommentNode
                  key={child.id}
                  comment={child}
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

/**
 * Simple wall-post comment tree: plain recursive list, inline reply/edit
 * textareas, no animations or keyboard pinning hacks.
 */
export const WallCommentTree = ({
  postId,
  postUserId,
  currentUserId,
  currentUsername,
  onCommentCountChange,
  onFirstLoad,
}: WallCommentTreeProps) => {
  const [comments, setComments] = useState<WallComment[]>([]);
  const [loading, setLoading] = useState(true);
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [sort, setSort] = useState<CommentSort>("hot");

  const loadComments = useCallback(async () => {
    try {
      const { data, error } = await api
        .from("profile_wall_post_comments")
        .select(`
          id,
          post_id,
          user_id,
          parent_id,
          content,
          content_json,
          is_deleted,
          created_at,
          updated_at,
          author:profiles!user_id (
            username,
            display_name,
            public_id,
            nickname_emoji_id,
            is_anonymous,
            avatar_url
          )
        `)
        .eq("post_id", postId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      setComments(((data || []) as Record<string, unknown>[]).map(normalizeWallComment));
    } catch (error) {
      console.error("Error loading wall comments:", error);
      toast.error("Не удалось загрузить комментарии");
    } finally {
      setLoading(false);
      onFirstLoad?.();
    }
  }, [postId, onFirstLoad]);

  useEffect(() => {
    setLoading(true);
    setReplyingTo(null);
    setEditingId(null);
    void loadComments();
  }, [loadComments]);

  const addComment = useCallback(
    async (parentId: string | null, text: string): Promise<boolean> => {
      if (!currentUserId) return false;
      const value = text.trim();
      if (!value) {
        toast.error("Напишите комментарий");
        return false;
      }
      try {
        const { error } = await api.from("profile_wall_post_comments").insert({
          post_id: postId,
          user_id: currentUserId,
          parent_id: parentId,
          content: value,
        });
        if (error) throw error;
        await loadComments();
        onCommentCountChange(1);
        toast.success(parentId ? "Ответ опубликован" : "Комментарий опубликован");
        return true;
      } catch (error) {
        console.error("Error creating wall comment:", error);
        toast.error(parentId ? "Не удалось отправить ответ" : "Не удалось отправить комментарий");
        return false;
      }
    },
    [currentUserId, postId, loadComments, onCommentCountChange],
  );

  const editComment = useCallback(
    async (commentId: string, text: string): Promise<boolean> => {
      const value = text.trim();
      if (!value) {
        toast.error("Напишите комментарий");
        return false;
      }
      try {
        const { error } = await api
          .from("profile_wall_post_comments")
          .update({ content: value, content_json: null })
          .eq("id", commentId)
          .eq("user_id", currentUserId || "");
        if (error) throw error;
        await loadComments();
        toast.success("Комментарий обновлён");
        return true;
      } catch (error) {
        console.error("Error updating wall comment:", error);
        toast.error("Не удалось обновить комментарий");
        return false;
      }
    },
    [currentUserId, loadComments],
  );

  const deleteComment = useCallback(
    async (commentId: string): Promise<boolean> => {
      try {
        const { error } = await api.from("profile_wall_post_comments").delete().eq("id", commentId);
        if (error) throw error;
        await loadComments();
        if (editingId === commentId) setEditingId(null);
        if (replyingTo === commentId) setReplyingTo(null);
        toast.success("Комментарий удалён");
        return true;
      } catch (error) {
        console.error("Error deleting wall comment:", error);
        toast.error("Не удалось удалить комментарий");
        return false;
      }
    },
    [loadComments, editingId, replyingTo],
  );

  const tree = useMemo(() => {
    const byParent = new Map<string | null, WallComment[]>();
    for (const comment of comments) {
      const key = comment.parent_id || null;
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key)!.push(comment);
    }
    return byParent;
  }, [comments]);

  const rootComments = useMemo(() => {
    const list = [...(tree.get(null) || [])];
    list.sort((a, b) => {
      if (sort === "hot") {
        const diff = (b.likes_count ?? 0) - (a.likes_count ?? 0);
        if (diff !== 0) return diff;
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      }
      const ta = new Date(a.created_at).getTime();
      const tb = new Date(b.created_at).getTime();
      return sort === "newest" ? tb - ta : ta - tb;
    });
    return list;
  }, [tree, sort]);
  const ctx: NodeContext = {
    currentUserId,
    postUserId,
    currentUsername,
    replyingTo,
    editingId,
    setReplyingTo,
    setEditingId,
    addComment,
    editComment,
    deleteComment,
  };

  return (
    <div className="space-y-3">
      {currentUserId && (
        <div className="pb-1">
          <CommentComposer
            placeholder="Напишите комментарий"
            submitLabel="Отправить"
            leading={<CommentSortControl value={sort} onChange={setSort} />}
            onSubmit={(text) => addComment(null, text)}
          />
        </div>
      )}
      {!currentUserId && (
        <div className="flex items-center justify-between pb-1">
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
          {rootComments.map((comment) => (
            <WallCommentNode
              key={comment.id}
              comment={comment}
              children={tree.get(comment.id) || []}
              tree={tree}
              depth={0}
              ctx={ctx}
            />
          ))}
        </div>
      )}

      {!currentUserId && (
        <p className="text-xs text-muted-foreground">Войдите, чтобы оставить комментарий.</p>
      )}
    </div>
  );
};
