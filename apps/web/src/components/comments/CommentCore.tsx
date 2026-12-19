import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Ghost } from "lucide-react";
import { useTranslation } from "react-i18next";

import { UserAvatar } from "@/components/UserAvatar";
import { UserBadge } from "@/components/UserBadge";
import { ProcessedContent } from "@/components/ProcessedContent";
import { profileUrl } from "@/utils/entityUrl";
import { safeDate } from "@/utils/safeDate";
import { storageUrl } from "@/utils/storage";
import { formatShortRelativeTime } from "@/utils/relativeTimeShort";

export interface CommentCoreProps {
  authorId: string;
  authorPublicId?: number | null;
  authorUsername?: string | null;
  authorDisplayName?: string | null;
  authorNicknameEmojiId?: string | null;
  authorAvatarUrl?: string | null;
  authorIsAnonymous?: boolean;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt?: string | null;
  content: string;
  contentJson?: unknown;
  currentUserId: string | null;
  currentUsername?: string;
  currentUserColor?: string;
  postAuthorId?: string | null;
  postAuthorPublicId?: number | null;
  /** Small −/+ circle before the author link (collapse this comment's replies). */
  collapseControl?: ReactNode;
  /** Three-dot action menu pinned to the top-right of the comment. */
  menu?: ReactNode;
  /** Replaces the rendered body while editing. */
  editing?: ReactNode;
  /** Extra block below the body (attachments, etc.). */
  bodyExtra?: ReactNode;
  /** Action row: reply icon on the left, votes on the right. */
  actions?: ReactNode;
  /** Inline reply composer shown under the action row. */
  replying?: ReactNode;
  deletedLabel?: string;
  /** Clamp the body text to N lines (notification snippets). */
  clampLines?: number;
  className?: string;
  "data-comment-body"?: string;
}

/**
 * Shared visual core of a comment — used by the thread comment tree, the wall
 * comment tree and the reply snippet inside notifications so all three render
 * the same avatar/author/time/content layout.
 */
export const CommentCore = ({
  authorId,
  authorPublicId,
  authorUsername,
  authorDisplayName,
  authorNicknameEmojiId,
  authorAvatarUrl,
  authorIsAnonymous = false,
  isDeleted = false,
  createdAt,
  updatedAt,
  content,
  contentJson,
  currentUserId,
  currentUsername = "",
  currentUserColor,
  postAuthorId,
  postAuthorPublicId,
  collapseControl,
  menu,
  editing,
  bodyExtra,
  actions,
  replying,
  deletedLabel = "Комментарий удалён",
  clampLines,
  className = "",
  ...rest
}: CommentCoreProps) => {
  const { i18n } = useTranslation();
  const authorLabel = authorDisplayName || authorUsername || "Аноним";
  const avatarUrl = storageUrl("post-images", authorAvatarUrl);
  const time = formatShortRelativeTime(safeDate(createdAt), i18n.language);

  return (
    <div className={`flex items-start gap-2.5 ${className}`} {...rest}>
      {isDeleted ? (
        <div className="mt-0.5 shrink-0">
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
          to={profileUrl({ id: authorId, public_id: authorPublicId })}
          className="mt-0.5 shrink-0"
          onClick={(event) => event.stopPropagation()}
        >
          <UserAvatar
            src={avatarUrl}
            userId={authorId}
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
            {collapseControl}
            <span className="text-sm italic">Автор неизвестен</span>
            <span>{time}</span>
          </div>
        ) : (
          <div className="flex items-start gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              {collapseControl}
              <UserBadge
                userId={authorId}
                userPublicId={authorPublicId}
                username={authorUsername || "Аноним"}
                displayName={authorDisplayName}
                emojiId={authorNicknameEmojiId}
                isAnonymous={authorIsAnonymous}
                stopPropagationOnClick
                className="min-w-0"
              />
              <span>{time}</span>
              {updatedAt && updatedAt !== createdAt && <span>(ред.)</span>}
            </div>
            {menu && <div className="-mr-1 -mt-0.5 ml-auto shrink-0">{menu}</div>}
          </div>
        )}

        {editing ? (
          <div className="mt-2">{editing}</div>
        ) : isDeleted ? (
          <div className="mt-1 text-sm italic text-muted-foreground/70">{deletedLabel}</div>
        ) : (
          <>
            <div
              className="mt-1 max-w-[68ch] break-words text-sm leading-6 text-foreground/95"
              style={
                clampLines
                  ? {
                      display: "-webkit-box",
                      WebkitBoxOrient: "vertical",
                      WebkitLineClamp: clampLines,
                      overflow: "hidden",
                    }
                  : undefined
              }
            >
              <ProcessedContent
                content={content}
                contentJson={contentJson}
                currentUserId={currentUserId}
                isAdmin={false}
                currentUsername={currentUsername}
                currentUserColor={currentUserColor}
                postAuthorId={postAuthorId}
                postAuthorPublicId={postAuthorPublicId}
                authorUsername={authorUsername ?? undefined}
              />
            </div>
            {bodyExtra}
          </>
        )}

        {actions && (
          <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
            {actions}
          </div>
        )}

        {replying && <div className="mt-2">{replying}</div>}
      </div>
    </div>
  );
};
