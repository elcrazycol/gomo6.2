import { prosemirrorToPlainText } from "@/utils/contentConverter";
import type { AttachmentMeta } from "@/types/forum";
import { ensureAttachmentIds, type MediaAttachment } from "@/components/editor/media/mediaSchema";
import { wallPostUrl } from "@/utils/entityUrl";

export interface WallPost {
  id: string;
  public_id?: number | null;
  user_id: string;
  /** The wall owner's public number (absent on WebSocket-delivered posts). */
  user_public_id?: number | null;
  author_id: string;
  title?: string | null;
  content?: string | null;
  content_json?: unknown;
  image_url?: string | null;
  attachments?: AttachmentMeta[] | null;
  repost_of_post_id?: string | null;
  created_at: string;
  updated_at: string;
  is_pinned?: boolean;
  pinned_order?: number | null;
  /** Wall-owner moderation flag: hidden entries stay visible only to the wall
   * owner (dimmed) and can be restored from the post menu. */
  is_hidden?: boolean;
  original_post?: WallPost | null;
  author: {
    username: string;
    public_id?: number | null;
    display_name?: string | null;
    nickname_emoji_id?: string | null;
    is_anonymous: boolean;
    avatar_url?: string | null;
  };
  /** Interaction counts embedded by the server in the wall GET — the client
   * must NOT fire per-post count requests. Missing on WebSocket-delivered
   * posts (a brand-new post has 0 of everything anyway). */
  likes_count?: number;
  comments_count?: number;
  reposts_count?: number;
  /** Unique-visitor view count, embedded by the server (wall GET + feed). */
  views_count?: number;
  liked_by_viewer?: boolean;
  vote_score?: number;
  my_vote?: number;
  upvotes_count?: number;
  downvotes_count?: number;
  my_repost_record_id?: string | null;
  my_reposted_wall_post_id?: string | null;
  [key: string]: unknown;
}

export interface WallComment {
  id: string;
  post_id: string;
  user_id: string;
  parent_id?: string | null;
  content: string | null;
  content_json?: unknown;
  created_at: string;
  updated_at: string;
  author: {
    username: string;
    public_id?: number | null;
    display_name?: string | null;
    nickname_emoji_id?: string | null;
    is_anonymous: boolean;
    avatar_url?: string | null;
  };
  /** Comment like counts embedded by the server — no per-comment requests. */
  likes_count?: number;
  liked_by_viewer?: boolean;
  vote_score?: number;
  my_vote?: number;
  upvotes_count?: number;
  downvotes_count?: number;
  /** Soft-deleted: the row survives as a "Комментарий удалён" placeholder so
   * the reply subtree underneath stays intact. The author must render as
   * unknown. */
  is_deleted?: boolean;
}

export const normalizeWallPostAuthor = (author: unknown, fallbackUsername?: string) => {
  const authorSource = Array.isArray(author) ? author[0] : author;

  if (authorSource && typeof authorSource === 'object' && 'username' in (authorSource as Record<string, unknown>)) {
    const a = authorSource as { username: string; public_id?: number | null; display_name?: string | null; nickname_emoji_id?: string | null; is_anonymous?: boolean; avatar_url?: string | null };
    return {
      username: a.username,
      // The number must survive the rebuild: this object is the only source the
      // cards have for the author link, so dropping it here sends every wall
      // author link back to the UUID.
      public_id: typeof a.public_id === 'number' ? a.public_id : null,
      display_name: a.display_name || null,
      nickname_emoji_id: a.nickname_emoji_id || null,
      is_anonymous: Boolean(a.is_anonymous),
      avatar_url: a.avatar_url || null,
    };
  }

  return {
    username: fallbackUsername || "user",
    public_id: null,
    display_name: null,
    nickname_emoji_id: null,
    is_anonymous: false,
    avatar_url: null,
  };
};

export const normalizeWallPostRecord = (post: Record<string, unknown>, currentUsername?: string): WallPost => {
  const originalPostSource = (post?.original_post as Record<string, unknown> | null | undefined) ?? null;
  const postAuthor = post?.author as Record<string, unknown> | null | undefined;
  const postAuthorUsername = postAuthor?.username as string | undefined;

  return {
    ...post,
    repost_of_post_id: (post?.repost_of_post_id as string | null | undefined) ?? null,
    author: normalizeWallPostAuthor(postAuthor, postAuthorUsername || currentUsername),
    original_post: originalPostSource
      ? {
          ...originalPostSource,
          repost_of_post_id: (originalPostSource?.repost_of_post_id as string | null | undefined) ?? null,
          created_at: (originalPostSource?.created_at as string | null | undefined) || new Date().toISOString(),
          author: normalizeWallPostAuthor(
            originalPostSource?.author as Record<string, unknown> | null | undefined,
            ((originalPostSource?.author as Record<string, unknown> | undefined)?.username as string | undefined) || currentUsername,
          ),
        }
      : null,
  } as WallPost;
};

export const normalizeWallComment = (comment: Record<string, unknown>): WallComment => {
  const contentJson = comment?.content_json ?? null;
  const contentStr = comment?.content as string | undefined;

  const fromJson = prosemirrorToPlainText(contentJson, "");
  const hasJsonContent = fromJson.trim().length > 0 && fromJson !== "\u200b";
  const content = hasJsonContent ? fromJson : (contentStr || "");

  return {
    id: comment.id as string,
    post_id: comment.post_id as string,
    user_id: comment.user_id as string,
    parent_id: (comment.parent_id as string | null) ?? null,
    content,
    content_json: contentJson,
    created_at: (comment.created_at as string | null | undefined) || new Date().toISOString(),
    updated_at: (comment.updated_at as string | null | undefined) || new Date().toISOString(),
    likes_count: (comment?.likes_count as number | undefined) ?? 0,
    liked_by_viewer: Boolean(comment?.liked_by_viewer),
    vote_score: Number(comment?.vote_score ?? 0),
    my_vote: Number(comment?.my_vote ?? 0),
    upvotes_count: Number(comment?.upvotes_count ?? 0),
    downvotes_count: Number(comment?.downvotes_count ?? 0),
    is_deleted: Boolean(comment?.is_deleted),
    author: normalizeWallPostAuthor(comment?.author as Record<string, unknown> | null | undefined),
  };
};

export const getWallPostPath = (
  owner: { id: string; public_id?: number | null },
  post: { id: string; public_id?: number | null },
) => wallPostUrl(owner, post);

export const isInteractiveTarget = (target: EventTarget | null, currentTarget?: HTMLElement | null) => {
  // `Element`, not `HTMLElement`: icons render as SVG (SVGSVGElement/SVGPathElement),
  // which is NOT an HTMLElement. Checking for HTMLElement made clicks land on the
  // card's open-post handler whenever they hit an icon inside a button (spoiler's
  // reveal chevron/eye, like/share hearts…), so the button's own action was
  // skipped as the post opened instead.
  if (!(target instanceof Element)) return false;
  const interactiveElement = target.closest(
    "a, button, input, textarea, select, summary, [role='button'], [role='menuitem'], [role='menu'], [role='dialog'], [role='listbox'], [role='option'], [data-radix-popper-content-wrapper], [contenteditable='true'], [data-wall-no-open='true'], img, video, audio, picture, [data-media-block], [data-media-content], [data-media-group], [data-compare-handle]"
  );

  if (!interactiveElement) return false;
  if (currentTarget && interactiveElement === currentTarget) return false;

  return true;
};

export const normalizeAttachments = (post: WallPost): MediaAttachment[] => {
  if (Array.isArray(post.attachments) && post.attachments.length > 0) {
    // Legacy rows have no id; derive a stable one so a media node can reference
    // the same attachment across the read renderer and the editor.
    return ensureAttachmentIds(post.attachments);
  }
  if (post.image_url) {
    return ensureAttachmentIds([{
      url: post.image_url,
      type: "image",
      mime: "image/*",
      name: "wall-image",
      size: 0,
    }]);
  }
  return [];
};
