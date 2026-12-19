import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Notification } from "@/integrations/api/client";
import { CommentCore } from "@/components/comments/CommentCore";

interface SnippetComment {
  id: string;
  authorId: string;
  authorPublicId?: number | null;
  authorUsername?: string | null;
  authorDisplayName?: string | null;
  authorNicknameEmojiId?: string | null;
  authorAvatarUrl?: string | null;
  content: string;
  contentJson?: unknown;
  createdAt: string;
  updatedAt?: string | null;
}

const cache = new Map<string, SnippetComment[]>();
const inFlight = new Map<string, Promise<SnippetComment[]>>();

const fetchData = async <T,>(url: string): Promise<T | null> => {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const json = (await response.json()) as { data?: T | T[] | null };
    const data = json?.data;
    if (Array.isArray(data)) return (data[0] ?? null) as T | null;
    return (data ?? null) as T | null;
  } catch {
    return null;
  }
};

const mapThreadPost = (raw: Record<string, unknown>): SnippetComment => ({
  id: String(raw.id ?? ""),
  authorId: String(raw.user_id ?? ""),
  authorPublicId: typeof raw.user_public_id === "number" ? raw.user_public_id : null,
  authorUsername: typeof raw.username === "string" ? raw.username : null,
  authorDisplayName: typeof raw.display_name === "string" ? raw.display_name : null,
  authorNicknameEmojiId: typeof raw.nickname_emoji_id === "string" ? raw.nickname_emoji_id : null,
  authorAvatarUrl: typeof raw.avatar_url === "string" ? raw.avatar_url : null,
  content: typeof raw.content === "string" ? raw.content : "",
  contentJson: raw.content_json ?? null,
  createdAt: String(raw.created_at ?? new Date().toISOString()),
  updatedAt: typeof raw.updated_at === "string" ? raw.updated_at : null,
});

const mapWallComment = (raw: Record<string, unknown>): SnippetComment => {
  const author = (raw.author && typeof raw.author === "object" ? raw.author : {}) as Record<string, unknown>;
  return {
    id: String(raw.id ?? ""),
    authorId: String(raw.user_id ?? author.id ?? ""),
    authorPublicId: typeof author.public_id === "number" ? author.public_id : null,
    authorUsername: typeof author.username === "string" ? author.username : null,
    authorDisplayName: typeof author.display_name === "string" ? author.display_name : null,
    authorNicknameEmojiId: typeof author.nickname_emoji_id === "string" ? author.nickname_emoji_id : null,
    authorAvatarUrl: typeof author.avatar_url === "string" ? author.avatar_url : null,
    content: typeof raw.content === "string" ? raw.content : "",
    contentJson: raw.content_json ?? null,
    createdAt: String(raw.created_at ?? new Date().toISOString()),
    updatedAt: typeof raw.updated_at === "string" ? raw.updated_at : null,
  };
};

const fetchThreadSnippet = async (replyId: string): Promise<SnippetComment[]> => {
  const replyRaw = await fetchData<Record<string, unknown>>(`/api/v1/posts/${encodeURIComponent(replyId)}`);
  if (!replyRaw) return [];
  const reply = mapThreadPost(replyRaw);
  const parentId = typeof replyRaw.reply_to === "string" ? replyRaw.reply_to : "";
  if (!parentId) return [reply];
  const parentRaw = await fetchData<Record<string, unknown>>(`/api/v1/posts/${encodeURIComponent(parentId)}`);
  return parentRaw ? [mapThreadPost(parentRaw), reply] : [reply];
};

const fetchWallSnippet = async (commentId: string, includeParent: boolean): Promise<SnippetComment[]> => {
  const replyRaw = await fetchData<Record<string, unknown>>(
    `/api/v1/profile_wall_post_comments?id=eq.${encodeURIComponent(commentId)}`,
  );
  if (!replyRaw) return [];
  const reply = mapWallComment(replyRaw);
  const parentId = includeParent && typeof replyRaw.parent_id === "string" ? replyRaw.parent_id : "";
  if (!parentId) return [reply];
  const parentRaw = await fetchData<Record<string, unknown>>(
    `/api/v1/profile_wall_post_comments?id=eq.${encodeURIComponent(parentId)}`,
  );
  return parentRaw ? [mapWallComment(parentRaw), reply] : [reply];
};

const loadSnippet = (notif: Notification): Promise<SnippetComment[]> => {
  const replyId =
    notif.type === "reply"
      ? notif.related_post_id || ""
      : notif.type === "wall_comment_reply" || notif.type === "wall_comment"
        ? notif.related_wall_comment_id || ""
        : "";
  if (!replyId) return Promise.resolve([]);

  const cacheKey = `${notif.type}:${replyId}:${notif.related_wall_comment_id ?? ""}:${notif.related_post_id ?? ""}`;
  const cached = cache.get(cacheKey);
  if (cached) return Promise.resolve(cached);
  const pending = inFlight.get(cacheKey);
  if (pending) return pending;

  const request = (
    notif.type === "reply"
      ? fetchThreadSnippet(replyId)
      : fetchWallSnippet(replyId, notif.type === "wall_comment_reply")
  )
    .then((rows) => {
      cache.set(cacheKey, rows);
      return rows;
    })
    .finally(() => {
      inFlight.delete(cacheKey);
    });
  inFlight.set(cacheKey, request);
  return request;
};

interface ReplySnippetProps {
  notification: Notification;
  fallbackMessage: string;
}

/**
 * Compact cut-out of the reply branch: the parent comment (the recipient's
 * own message) followed by the reply, rendered with the same CommentCore as
 * the comment trees and clamped until expanded.
 */
export const ReplySnippet = ({ notification, fallbackMessage }: ReplySnippetProps) => {
  const { t } = useTranslation();
  const [comments, setComments] = useState<SnippetComment[] | null>(null);
  const [expanded, setExpanded] = useState(false);

  const replyId =
    notification.type === "reply"
      ? notification.related_post_id || ""
      : notification.related_wall_comment_id || "";
  const cacheKey = `${notification.type}:${replyId}:${notification.related_wall_comment_id ?? ""}:${notification.related_post_id ?? ""}`;

  useEffect(() => {
    let alive = true;
    const cached = cache.get(cacheKey);
    if (cached) {
      setComments(cached);
      return;
    }
    setComments(null);
    void loadSnippet(notification).then((rows) => {
      if (alive) setComments(rows);
    });
    return () => {
      alive = false;
    };
    // The notification's ids fully describe the snippet branch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  const isLong = useMemo(() => {
    if (!comments) return false;
    return comments.some((comment) => {
      const jsonLength = comment.contentJson ? JSON.stringify(comment.contentJson).length : 0;
      return (comment.content || "").length > 60 || jsonLength > 300;
    });
  }, [comments]);

  if (comments === null) {
    return (
      <div className="mt-2 space-y-1.5" aria-hidden="true">
        <div className="h-3 w-2/3 animate-pulse rounded-full bg-muted" />
        <div className="ml-4 h-3 w-1/2 animate-pulse rounded-full bg-muted" />
      </div>
    );
  }

  if (comments.length === 0) {
    if (!fallbackMessage) return null;
    return <p className="mt-1 text-[13px] leading-snug text-muted-foreground">{fallbackMessage}</p>;
  }

  return (
    <div className="pointer-events-none mt-2 rounded-xl border border-border/60 bg-muted/20 px-2.5 py-1.5">
      {comments.map((comment, index) => (
        <div
          key={`${comment.id}-${index}`}
          className={
            index > 0
              ? "ml-3 mt-0.5 border-l-2 border-border/80 pl-2.5"
              : undefined
          }
        >
          <CommentCore
            authorId={comment.authorId}
            authorPublicId={comment.authorPublicId}
            authorUsername={comment.authorUsername}
            authorDisplayName={comment.authorDisplayName}
            authorNicknameEmojiId={comment.authorNicknameEmojiId}
            authorAvatarUrl={comment.authorAvatarUrl}
            createdAt={comment.createdAt}
            updatedAt={comment.updatedAt}
            content={comment.content}
            contentJson={comment.contentJson}
            currentUserId={notification.user_id}
            currentUsername=""
            postAuthorId={comment.authorId}
            postAuthorPublicId={comment.authorPublicId}
            clampLines={expanded ? undefined : 3}
            className="py-1"
          />
        </div>
      ))}
      {isLong && (
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setExpanded((value) => !value);
          }}
          className="pointer-events-auto relative z-20 mt-0.5 text-[11px] font-medium text-primary hover:underline"
        >
          {expanded ? t("notif.replyCollapse") : t("notif.replyExpand")}
        </button>
      )}
    </div>
  );
};
