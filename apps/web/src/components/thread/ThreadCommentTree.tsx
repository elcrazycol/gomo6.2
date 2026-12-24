import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Minus, Pencil, Plus, Reply, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { api } from "@/integrations/api/compat";
import { invalidateByPrefix } from "@/integrations/api/queryCache";
import { getCurrentUserMeta } from "@/utils/currentUserMeta";
import { parseAttachments } from "@/components/ThreadAttachments";
import { Lightbox, type LightboxItem } from "@/components/Lightbox";
import { WallAttachments } from "@/components/WallAttachments";
import { CommentComposer } from "@/components/comments/CommentComposer";
import { CommentCore } from "@/components/comments/CommentCore";
import { CommentSortControl, type CommentSort } from "@/components/comments/CommentSortControl";
import { VoteButtons } from "@/components/VoteButtons";
import { PostActionsMenu } from "@/components/PostActionsMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { votesApi, type VoteStateWithId } from "@/services/votesApi";
import type { AttachmentMeta } from "@/types/forum";

const MAX_DEPTH = 6;
const VOTE_BATCH_SIZE = 50;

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
  highlightId?: string | null;
  currentUserId: string | null;
  currentUsername: string;
  currentUserColor: string;
  votes: Record<string, VoteStateWithId>;
  replyingTo: string | null;
  editingId: string | null;
  setReplyingTo: (id: string | null) => void;
  setEditingId: (id: string | null) => void;
  addReply: (parentId: string | null, text: string) => Promise<boolean>;
  editPost: (id: string, text: string) => Promise<boolean>;
  deletePost: (id: string) => Promise<boolean>;
  updateVote: (id: string, score: number, myVote: -1 | 0 | 1) => void;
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
  const isDeleted = Boolean(post.is_deleted);
  const isEditing = ctx.editingId === post.id;
  const isReplying = ctx.replyingTo === post.id;
  const [collapsed, setCollapsed] = useState(false);
  const canReply = Boolean(ctx.currentUserId) && !isDeleted && depth < MAX_DEPTH;
  const canEdit = Boolean(ctx.currentUserId) && ctx.currentUserId === post.user_id && !isDeleted;
  const canDelete = Boolean(ctx.currentUserId) && ctx.currentUserId === post.user_id && !isDeleted;
  const canReport = Boolean(ctx.currentUserId) && ctx.currentUserId !== post.user_id && !isDeleted;
  const hasChildren = children.length > 0;
  const vote = ctx.votes[post.id];

  const isHiddenPrivate =
    Boolean(post.is_private) &&
    ctx.currentUserId !== post.user_id &&
    ctx.currentUserId !== post.private_recipient_id;
  const attachments = buildAttachments(post);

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
        targetType={canReport ? "post" : undefined}
        targetId={canReport ? post.id : undefined}
        reportTargetLabel="комментарий"
        triggerTitle="Действия с комментарием"
        triggerClassName="h-6 w-6 rounded-none bg-transparent p-0 text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent data-[state=open]:bg-transparent"
      >
        {canEdit && (
          <DropdownMenuItem onClick={() => ctx.setEditingId(post.id)}>
            <Pencil className="h-4 w-4" />
            Редактировать
          </DropdownMenuItem>
        )}
        {canDelete && (
          <DropdownMenuItem
            onClick={() => void ctx.deletePost(post.id)}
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
      data-comment-id={post.id}
      data-thread-post-node="true"
      className={`py-2 transition-colors duration-700 ${ctx.highlightId === post.id ? "bg-primary/[0.07]" : ""}`}
    >
      <CommentCore
            authorId={post.user_id}
            authorPublicId={post.user_public_id ?? post.profiles?.public_id}
            authorUsername={post.profiles?.username}
            authorDisplayName={post.profiles?.display_name}
            authorNicknameEmojiId={post.profiles?.nickname_emoji_id}
            authorAvatarUrl={post.profiles?.avatar_url}
            authorIsAnonymous={Boolean(post.profiles?.is_anonymous)}
            isDeleted={isDeleted}
            createdAt={post.created_at}
            updatedAt={post.updated_at}
            content={isHiddenPrivate ? "Приватный ответ" : post.content || ""}
            contentJson={isHiddenPrivate ? undefined : post.content_json}
            currentUserId={ctx.currentUserId}
            currentUsername={ctx.currentUsername}
            currentUserColor={ctx.currentUserColor}
            postAuthorId={post.user_id}
            postAuthorPublicId={post.user_public_id ?? post.profiles?.public_id}
            collapseControl={collapseControl}
            menu={menu}
            editing={
              isEditing ? (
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
              ) : undefined
            }
            bodyExtra={
              attachments.length > 0 && !isHiddenPrivate ? (
                <div className="mt-2">
                  <WallAttachments
                    attachments={attachments}
                    galleryKey={`thread-post-${post.id}`}
                    onImageClick={ctx.onImageClick}
                  />
                </div>
              ) : undefined
            }
            actions={
              !isEditing ? (
                <>
                  <div>
                    {canReply && (
                      <button
                        type="button"
                        onClick={() => ctx.setReplyingTo(isReplying ? null : post.id)}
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
                      kind="comment"
                      targetId={post.id}
                      currentUserId={ctx.currentUserId}
                      initialVoteScore={vote?.vote_score ?? 0}
                      initialMyVote={vote?.my_vote ?? 0}
                      initialUpvotesCount={vote?.upvotes_count}
                      initialDownvotesCount={vote?.downvotes_count}
                      onVoteChange={(score, myVote) => ctx.updateVote(post.id, score, myVote)}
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
                    const ok = await ctx.addReply(post.id, text);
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
  );
};

interface ThreadCommentTreeProps {
  threadId: string;
  currentUserId: string | null;
  onPostCountChange?: (delta: number) => void;
}

/** Thread comment tree — shared comment visuals with reply menu, votes and
 * compact reply folding. */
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
  const [votes, setVotes] = useState<Record<string, VoteStateWithId>>({});
  const [highlightId, setHighlightId] = useState<string | null>(null);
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

  const loadVotes = useCallback(
    async (postIds: string[]) => {
      if (postIds.length === 0) {
        setVotes({});
        return;
      }
      try {
        const chunks: string[][] = [];
        for (let i = 0; i < postIds.length; i += VOTE_BATCH_SIZE) {
          chunks.push(postIds.slice(i, i + VOTE_BATCH_SIZE));
        }
        const batches = await Promise.all(
          chunks.map((chunk) => votesApi.batch("comment", chunk, currentUserId)),
        );
        const next: Record<string, VoteStateWithId> = {};
        for (const item of batches.flat()) {
          if (item.id) next[item.id] = item;
        }
        setVotes(next);
      } catch (error) {
        console.warn("Failed to load comment votes batch:", (error as Error).message);
      }
    },
    [currentUserId],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      const list = await loadPosts();
      if (!cancelled) await loadVotes(list.map((post) => post.id));
    })();
    return () => {
      cancelled = true;
    };
  }, [loadPosts, loadVotes]);

  const authHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const { data: { session } } = await api.auth.getSession();
    return {
      "Content-Type": "application/json",
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
    };
  }, []);

  // ?comment=<id> arrives from the profile «Комментарии» section: scroll to
  // that comment and give it a short, quiet tint so it is easy to spot.
  useEffect(() => {
    const target = new URLSearchParams(window.location.search).get("comment");
    if (!target || loading || posts.length === 0) return;
    let clearTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      const el = Array.from(
        document.querySelectorAll<HTMLElement>('[data-thread-post-node="true"]'),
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
  }, [loading, posts]);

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
        // The RPC bypasses api.from(), so the client SWR cache still holds
        // the pre-submit posts list. Drop it BEFORE reloading — otherwise
        // loadPosts() serves the stale cached list until a page reload.
        invalidateByPrefix("/api/v1/posts");
        invalidateByPrefix("/api/v1/threads");
        const list = await loadPosts();
        await loadVotes(list.map((post) => post.id));
        onPostCountChange?.(1);
        toast.success("Ответ опубликован");
        return true;
      } catch (error) {
        console.error("Error creating post:", error);
        toast.error("Не удалось отправить ответ");
        return false;
      }
    },
    [currentUserId, threadId, authHeaders, loadPosts, loadVotes, onPostCountChange],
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
        invalidateByPrefix("/api/v1/posts");
        await loadPosts();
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

  const updateVote = useCallback((id: string, score: number, myVote: -1 | 0 | 1) => {
    setVotes((prev) => ({
      ...prev,
      [id]: {
        ...(prev[id] ?? { id, vote_score: score, my_vote: myVote }),
        vote_score: score,
        my_vote: myVote,
      },
    }));
  }, []);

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
        const diff = (votes[b.id]?.vote_score ?? 0) - (votes[a.id]?.vote_score ?? 0);
        if (diff !== 0) return diff;
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      }
      const ta = new Date(a.created_at).getTime();
      const tb = new Date(b.created_at).getTime();
      return sort === "newest" ? tb - ta : ta - tb;
    });
    return list;
  }, [tree, sort, votes]);
  const ctx: NodeContext = {
    highlightId,
    currentUserId,
    currentUsername,
    currentUserColor,
    votes,
    replyingTo,
    editingId,
    setReplyingTo,
    setEditingId,
    addReply,
    editPost,
    deletePost,
    updateVote,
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
