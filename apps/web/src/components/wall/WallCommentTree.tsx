import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Minus, Pencil, Plus, Reply, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { api } from "@/integrations/api/compat";
import { CommentComposer } from "@/components/comments/CommentComposer";
import { CommentCore } from "@/components/comments/CommentCore";
import { CommentSortControl, type CommentSort } from "@/components/comments/CommentSortControl";
import { VoteButtons } from "@/components/VoteButtons";
import { PostActionsMenu } from "@/components/PostActionsMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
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
  highlightId?: string | null;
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
  updateVote: (id: string, score: number, myVote: -1 | 0 | 1) => void;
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
  const isDeleted = Boolean(comment.is_deleted);
  const isEditing = ctx.editingId === comment.id;
  const isReplying = ctx.replyingTo === comment.id;
  const [collapsed, setCollapsed] = useState(false);

  const canEdit = Boolean(ctx.currentUserId) && ctx.currentUserId === comment.user_id && !isDeleted;
  const canDelete = Boolean(ctx.currentUserId) && (ctx.currentUserId === comment.user_id || ctx.currentUserId === ctx.postUserId) && !isDeleted;
  const canReply = Boolean(ctx.currentUserId) && !isDeleted && depth < MAX_DEPTH;
  const canReport = Boolean(ctx.currentUserId) && ctx.currentUserId !== comment.user_id && !isDeleted;
  const hasChildren = children.length > 0;

  const collapseControl = hasChildren ? (
    <button
      type="button"
      onClick={() => setCollapsed((value) => !value)}
      aria-expanded={!collapsed}
      aria-label={collapsed ? `Показать ответы (${children.length})` : "Свернуть ответы"}
      title={collapsed ? `Показать ответы (${children.length})` : "Свернуть ответы"}
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-border/80 bg-background text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
    >
      {collapsed ? <Plus className="h-2.5 w-2.5" strokeWidth={2.5} /> : <Minus className="h-2.5 w-2.5" strokeWidth={2.5} />}
    </button>
  ) : undefined;

  const menu =
    !isDeleted && (canEdit || canDelete || canReport) ? (
      <PostActionsMenu
        targetType={canReport ? "wall_comment" : undefined}
        targetId={canReport ? comment.id : undefined}
        reportTargetLabel="комментарий"
        triggerTitle="Действия с комментарием"
        triggerClassName="h-6 w-6 rounded-none bg-transparent p-0 text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent data-[state=open]:bg-transparent"
      >
        {canEdit && (
          <DropdownMenuItem onClick={() => ctx.setEditingId(comment.id)}>
            <Pencil className="h-4 w-4" />
            Редактировать
          </DropdownMenuItem>
        )}
        {canDelete && (
          <DropdownMenuItem
            onClick={() => void ctx.deleteComment(comment.id)}
            className="text-destructive focus:bg-destructive/15 focus:text-destructive"
          >
            <Trash2 className="h-4 w-4" />
            Удалить
          </DropdownMenuItem>
        )}
      </PostActionsMenu>
    ) : undefined;

  return (
    <div
      data-wall-comment-node="true"
      data-comment-id={comment.id}
      className={`py-2 transition-colors duration-700 ${ctx.highlightId === comment.id ? "bg-primary/[0.07]" : ""}`}
    >
      <CommentCore
        authorId={comment.user_id}
        authorPublicId={comment.author?.public_id}
        authorUsername={comment.author?.username}
        authorDisplayName={comment.author?.display_name}
        authorNicknameEmojiId={comment.author?.nickname_emoji_id}
        authorAvatarUrl={comment.author?.avatar_url}
        authorIsAnonymous={Boolean(comment.author?.is_anonymous)}
        isDeleted={isDeleted}
        createdAt={comment.created_at}
        updatedAt={comment.updated_at}
        content={comment.content || ""}
        contentJson={comment.content_json}
        currentUserId={ctx.currentUserId}
        currentUsername={ctx.currentUsername}
        postAuthorId={ctx.postUserId}
        collapseControl={collapseControl}
        menu={menu}
        editing={
          isEditing ? (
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
          ) : undefined
        }
        actions={
          !isEditing ? (
            <>
              <div>
                {canReply && (
                  <button
                    type="button"
                    onClick={() => ctx.setReplyingTo(isReplying ? null : comment.id)}
                    className="inline-flex h-6 w-6 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                    title="Ответить"
                    aria-label="Ответить"
                  >
                    <Reply className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {!isDeleted && ctx.currentUserId && (
                <VoteButtons
                  kind="wall_comment"
                  targetId={comment.id}
                  currentUserId={ctx.currentUserId}
                  initialVoteScore={comment.vote_score ?? 0}
                  initialMyVote={comment.my_vote ?? 0}
                  initialUpvotesCount={comment.upvotes_count ?? 0}
                  initialDownvotesCount={comment.downvotes_count ?? 0}
                  onVoteChange={(score, myVote) => ctx.updateVote(comment.id, score, myVote)}
                />
              )}
            </>
          ) : undefined
        }
        replying={
          isReplying ? (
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
          ) : undefined
        }
      />

      {hasChildren && !collapsed && (
        <div className="ml-[42px] mt-1 border-l-2 border-border pl-3">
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
  );
};

/**
 * Simple wall-post comment tree — shared comment visuals with reply menu,
 * votes and compact reply folding.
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
  const [highlightId, setHighlightId] = useState<string | null>(null);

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
          vote_score,
          my_vote,
          upvotes_count,
          downvotes_count,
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

  // ?comment=<id> arrives from the profile «Комментарии» section: scroll to
  // that comment and give it a short, quiet tint.
  useEffect(() => {
    const target = new URLSearchParams(window.location.search).get("comment");
    if (!target || loading || comments.length === 0) return;
    let clearTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      const el = Array.from(
        document.querySelectorAll<HTMLElement>('[data-wall-comment-node="true"]'),
      ).find((node) => node.dataset.commentId === target);
      if (!el) return;
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView?.({ behavior: reduce ? "auto" : "smooth", block: "center" });
      setHighlightId(target);
      clearTimer = setTimeout(() => setHighlightId(null), 2200);
    }, 60);
    return () => {
      clearTimeout(timer);
      if (clearTimer) clearTimeout(clearTimer);
    };
  }, [loading, comments]);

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

  const updateVote = useCallback((id: string, score: number, myVote: -1 | 0 | 1) => {
    setComments((prev) =>
      prev.map((comment) =>
        comment.id === id
          ? { ...comment, vote_score: score, my_vote: myVote }
          : comment,
      ),
    );
  }, []);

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
        const diff = (b.vote_score ?? 0) - (a.vote_score ?? 0);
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
    highlightId,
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
    updateVote,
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
