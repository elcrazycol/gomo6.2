import { useEffect, useState } from "react";
import type { Notification } from "@/integrations/api/client";
import { ProcessedContent } from "@/components/ProcessedContent";
import { storageUrl } from "@/utils/storage";

interface WallPostPreview {
  id: string;
  content?: string | null;
  content_json?: unknown;
  image_url?: string | null;
  attachments?: unknown;
}

const cache = new Map<string, WallPostPreview | null>();
const inFlight = new Map<string, Promise<WallPostPreview | null>>();

const firstImage = (post: WallPostPreview): string | null => {
  if (Array.isArray(post.attachments)) {
    for (const raw of post.attachments) {
      const att = raw as { type?: string; url?: string } | null;
      if (att?.type === "image" && att.url) return storageUrl("content", att.url) || att.url;
    }
  }
  return post.image_url ? storageUrl("content", post.image_url) || post.image_url : null;
};

const loadWallPost = (postId: string): Promise<WallPostPreview | null> => {
  const cached = cache.get(postId);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = inFlight.get(postId);
  if (pending) return pending;
  const request = fetch(`/api/v1/profile_wall_posts?id=eq.${encodeURIComponent(postId)}&select=id,content,content_json,image_url,attachments`)
    .then(async (response) => {
      if (!response.ok) return null;
      const json = (await response.json()) as { data?: WallPostPreview | WallPostPreview[] | null };
      const data = json?.data;
      const row = Array.isArray(data) ? data[0] ?? null : data ?? null;
      cache.set(postId, row);
      return row;
    })
    .catch(() => null)
    .finally(() => {
      inFlight.delete(postId);
    });
  inFlight.set(postId, request);
  return request;
};

interface WallPostSnippetProps {
  notification: Notification;
  fallbackMessage: string;
}

/** Compact, full-width preview of the wall post the notification points at. */
export const WallPostSnippet = ({ notification, fallbackMessage }: WallPostSnippetProps) => {
  const [post, setPost] = useState<WallPostPreview | null | undefined>(undefined);
  const postId = notification.related_wall_post_id || "";

  useEffect(() => {
    let alive = true;
    if (!postId) {
      setPost(null);
      return;
    }
    const cached = cache.get(postId);
    if (cached !== undefined) {
      setPost(cached);
      return;
    }
    setPost(undefined);
    void loadWallPost(postId).then((row) => {
      if (alive) setPost(row);
    });
    return () => {
      alive = false;
    };
  }, [postId]);

  if (post === undefined) {
    return (
      <div className="mt-2 space-y-1.5" aria-hidden="true">
        <div className="h-3 w-3/4 animate-pulse rounded-full bg-muted" />
        <div className="h-3 w-1/2 animate-pulse rounded-full bg-muted" />
      </div>
    );
  }

  const content = (post?.content || "").trim();
  const hasJson = Boolean(post?.content_json);
  if (!post || (!content && !hasJson)) {
    if (!fallbackMessage) return null;
    return <p className="mt-1.5 text-[13px] leading-snug text-muted-foreground">{fallbackMessage}</p>;
  }

  const image = content || hasJson ? null : firstImage(post);

  return (
    <div className="pointer-events-none mt-2 w-full">
      {(content || hasJson) && (
        <div className="break-words text-sm leading-6 text-foreground">
          <ProcessedContent
            content={content}
            contentJson={post.content_json}
            currentUserId={notification.user_id}
            isAdmin={false}
            currentUsername=""
          />
        </div>
      )}
      {image && (
        <img
          src={image}
          alt=""
          loading="lazy"
          decoding="async"
          className="mt-1 block max-h-72 w-full object-cover"
        />
      )}
    </div>
  );
};
