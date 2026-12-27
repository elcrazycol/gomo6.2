import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Hash, MessageCircle, Share2 } from "lucide-react";

import { VoteButtons } from "@/components/VoteButtons";
import { storageUrl } from "@/utils/storage";
import { ProcessedContent } from "@/components/ProcessedContent";
import { WallAttachments } from "@/components/WallAttachments";
import { Lightbox, type LightboxItem } from "@/components/Lightbox";
import { ActionButton } from "@/components/WallActionButton";
import { ShareSheet } from "@/components/share/ShareSheet";
import { FavoriteButton } from "@/components/FavoriteButton";
import { PostActionsMenu } from "@/components/PostActionsMenu";
import { postTagViews } from "@/utils/tags";
import { threadDisplayLabel, threadTitle } from "@/utils/threadDisplay";
import {
  PostCardShell,
  PostCardHeader,
  PostCardHeading,
  PostCardActions,
  PostSourceChip,
} from "@/components/post/PostCardChrome";
import { buildThreadAttachments } from "@/utils/threadAttachments";
import { MediaAttachmentsProvider } from "@/components/editor/media/mediaViewContext";
import { docHasMediaNodes, ensureAttachmentIds, getDocCover } from "@/components/editor/media/mediaSchema";
import { isFeatureEnabled } from "@/lib/featureFlags";
import { PostCover } from "@/components/wall/PostCover";
import { formatShortRelativeTime } from "@/utils/relativeTimeShort";
import { entityParam } from "@/utils/entityUrl";

interface ThreadCardProps {
  thread: {
    id: string;
  /** Public number of the author, for /profile/<n> links. */
  user_public_id?: number | null;
    title: string;
    content: string;
    content_json?: unknown;
    image_url: string | null;
    image_urls?: string[] | null;
    attachments?: unknown;
    created_at: string;
    updated_at: string;
    user_id: string | null;
    tags?: Record<string, unknown>;
    ephemeral_type?: string | null;
    ephemeral_value?: number | null;
    auto_delete_at?: string | null;
    profiles: {
      username: string;
      display_name?: string | null;
      nickname_emoji_id?: string | null;
      is_anonymous: boolean;
      avatar_url?: string | null;
    } | null;
    boards: {
      slug: string;
      name: string;
      is_gomosub?: boolean | null;
    };
    section?: {
      id: string;
      slug: string;
      name: string;
      icon?: string | null;
      is_nsfw?: boolean;
    } | null;
    subsection?: {
      id: string;
      slug: string;
      name: string;
    } | null;
    post_count?: number;
  };
  currentUserId: string | null;
  currentUsername: string;
  currentUserColor?: string;
  showPreview?: boolean;
  hideTimestampOnCompactMobile?: boolean;
  initialVoteScore?: number;
  initialMyVote?: number;
  initialUpvotesCount?: number;
  initialDownvotesCount?: number;
  initialRecentLikers?: { username: string; display_name?: string | null; nickname_emoji_id?: string | null; id: string; public_id?: number | null; avatar_url: string | null; is_anonymous: boolean }[];
  initialRecentPost?: {
    id: string;
    content: string;
    content_json?: unknown;
    created_at: string;
    user_id: string | null;
    profiles: {
      username: string;
      display_name?: string | null;
      nickname_emoji_id?: string | null;
      is_anonymous: boolean;
      avatar_url?: string | null;
    } | null;
  } | null;
}

/**
 * Thread card for board/profile listings, in the same design language as the
 * feed wall card: compact header (avatar + author + source chip + short time),
 * themed title/tags, and the icon-only action row. Long content keeps its
 * "Раскрыть" affordance and the hover tooltip with recent likers; legacy photo
 * threads keep the inline expand grid, while rich-attachment threads render
 * through the shared progressive gallery.
 */
const ThreadCard = ({
  thread,
  currentUserId,
  currentUsername,
  currentUserColor,
  showPreview = true,
  hideTimestampOnCompactMobile = false,
  initialVoteScore = 0,
  initialMyVote = 0,
  initialUpvotesCount,
  initialDownvotesCount,
  initialRecentPost = null,
}: ThreadCardProps) => {
  const navigate = useNavigate();
  const [isExpanded, setIsExpanded] = useState(false);
  const [imagesExpanded, setImagesExpanded] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [galleryItems, setGalleryItems] = useState<LightboxItem[] | null>(null);
  const [galleryIndex, setGalleryIndex] = useState(0);

  // Rich attachments (new composer) render through the shared gallery; legacy
  // threads keep their plain image_url grid + "Раскрыть" behaviour. Media nodes
  // carry ids that must match the attachment pool for the inline renderer.
  const richAttachments = useMemo(() => ensureAttachmentIds(buildThreadAttachments(thread)), [thread]);
  const hasRichAttachments = useMemo(
    () => Array.isArray(thread.attachments) || typeof thread.attachments === "string",
    [thread.attachments],
  );
  const legacyImages = Array.isArray(thread.image_urls) ? thread.image_urls : [];
  // Inline media is the new presentation; legacy threads (no media nodes) keep
  // the bottom gallery.
  const hasMediaNodes = useMemo(() => docHasMediaNodes(thread.content_json), [thread.content_json]);
  const inlineMedia = isFeatureEnabled("wallInlineMedia") && hasMediaNodes;
  const coverId = useMemo(() => getDocCover(thread.content_json), [thread.content_json]);
  const hiddenMediaIds = useMemo(
    () => (coverId && !coverId.placements.includes("inline") ? new Set([coverId.id]) : undefined),
    [coverId],
  );

  const boardPrefix = thread.boards?.is_gomosub ? "/g" : "";
  const boardSlug = thread.boards?.slug || "";
  const threadPath = boardSlug
    ? `${boardPrefix}/${boardSlug}/thread/${entityParam(thread)}`
    : `/thread/${entityParam(thread)}`;

  const sourceChip = boardSlug ? (
    <PostSourceChip
      to={`${boardPrefix}/${boardSlug}`}
      icon={<Hash className="shrink-0 text-primary" />}
      label={`в ${boardPrefix || ""}/${boardSlug}/`}
    />
  ) : null;

  const tagViews = useMemo(() => postTagViews(thread.tags), [thread.tags]);

  return (
    <>
    <PostCardShell onOpen={() => navigate(threadPath)}>
      <PostCardHeading>
        <PostCardHeader
          userId={thread.user_id}
          userPublicId={thread.user_public_id}
          username={thread.profiles?.username || "Аноним"}
          displayName={thread.profiles?.display_name}
          emojiId={thread.profiles?.nickname_emoji_id}
          isAnonymous={thread.profiles?.is_anonymous}
          avatarUrl={thread.profiles?.avatar_url}
          createdAt={thread.created_at}
          hideTimestampOnCompactMobile={hideTimestampOnCompactMobile}
          chips={sourceChip}
          trailing={
            tagViews.length > 0 ? (
              <PostActionsMenu subtle triggerTitle="Меню записи" tags={tagViews} />
            ) : undefined
          }
        />

        {(threadTitle(thread) || thread.ephemeral_type) && (
          <h3 className="break-words text-[17px] font-semibold leading-[1.35] tracking-[-0.01em] [text-wrap:balance] sm:text-[19px]">
            {threadTitle(thread)}
            {thread.ephemeral_type && (
              <span className="ml-2 inline-flex translate-y-[-1px] items-center rounded-[6px] bg-warning/15 px-1.5 py-1 align-middle text-[11px] font-medium leading-none text-warning">
                {thread.ephemeral_type === 'time'
                  ? `${thread.ephemeral_value}ч`
                  : `${thread.ephemeral_value}сообщ.`
                }
              </span>
            )}
          </h3>
        )}
      </PostCardHeading>

      <MediaAttachmentsProvider
        value={{
          attachments: richAttachments,
          inlineMedia,
          galleryKey: `thread-card-${thread.id}`,
          hiddenMediaIds,
          onImageClick: (items, idx) => {
            setGalleryItems(items);
            setGalleryIndex(idx);
          },
        }}
      >
        {coverId?.placements.includes("top") && <PostCover attachmentId={coverId.id} />}
        <div className="break-words text-[15px] leading-[1.6]">
        <div className={`relative ${!isExpanded && thread.content.length > 300 ? 'max-h-24 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]' : ''}`}>
          <ProcessedContent
            content={thread.content}
            contentJson={thread.content_json}
            currentUserId={currentUserId}
            isAdmin={false}
            currentUsername={currentUsername}
            currentUserColor={currentUserColor}
            postAuthorId={thread.user_id}
            postAuthorPublicId={thread.user_public_id}
            authorUsername={thread.profiles?.username}
            showHiddenIndicators={false}
          />
        </div>
        {!isExpanded && thread.content.length > 300 && (
          <button
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsExpanded(true);
            }}
            className="mt-1 text-[13px] font-medium text-primary transition-colors hover:text-primary/80"
          >
            Раскрыть
          </button>
        )}
      </div>

      {hasRichAttachments && richAttachments.length > 0 && !inlineMedia ? (
        <WallAttachments
          attachments={richAttachments}
          galleryKey={`thread-card-${thread.id}`}
          onImageClick={(items, idx) => {
            setGalleryItems(items);
            setGalleryIndex(idx);
          }}
        />
      ) : !inlineMedia && legacyImages.length > 0 ? (
        <div className="relative">
          <div className={`grid grid-cols-2 gap-2 ${!imagesExpanded ? 'max-h-32 overflow-hidden [mask-image:linear-gradient(to_bottom,black_72%,transparent)]' : ''}`}>
            {legacyImages.map((url, index) => (
              <img
                key={index}
                src={storageUrl("content", url) || url}
                alt={`Изображение ${index + 1}`}
                className={`w-full rounded-lg ${imagesExpanded ? 'h-auto max-h-96' : 'h-32'} object-cover object-top`}
              />
            ))}
          </div>
          {!imagesExpanded && (
            <button
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setImagesExpanded(true);
              }}
              className="mt-1 text-[13px] font-medium text-primary transition-colors hover:text-primary/80"
            >
              Раскрыть
            </button>
          )}
        </div>
      ) : null}
      </MediaAttachmentsProvider>

      {initialRecentPost && (
        <div className="rounded-lg border-l-2 border-primary/30 bg-foreground/[0.04] p-3 text-xs">
          <div className="mb-2 flex items-center gap-2">
            <span className="text-xs font-medium">
              {initialRecentPost.profiles?.username || "Аноним"}:
            </span>
            <span className="text-xs text-muted-foreground">
              {formatShortRelativeTime(initialRecentPost.created_at)}
            </span>
          </div>
          <div className="line-clamp-3 break-words text-xs">
            {initialRecentPost.content.substring(0, 150)}
            {initialRecentPost.content.length > 150 && '...'}
          </div>
        </div>
      )}

      <PostCardActions>
        <VoteButtons
          targetId={thread.id}
          kind="thread"
          currentUserId={currentUserId}
          initialVoteScore={initialVoteScore}
          initialMyVote={initialMyVote}
          initialUpvotesCount={initialUpvotesCount}
          initialDownvotesCount={initialDownvotesCount}
        />

        <ActionButton
          minimal
          icon={<MessageCircle className="h-4 w-4" />}
          label="Ответы"
          count={thread.post_count || 0}
          onClick={() => navigate(threadPath)}
        />
        <ActionButton
          minimal
          icon={<Share2 className="h-4 w-4" />}
          label="Поделиться"
          disabled={!currentUserId}
          onClick={() => setShareOpen(true)}
        />
        {currentUserId && (
          <div className="ml-auto">
            <FavoriteButton itemType="thread" itemId={thread.id} />
          </div>
        )}
      </PostCardActions>
    </PostCardShell>

    {galleryItems && (
      <Lightbox
        items={galleryItems}
        initialIndex={galleryIndex}
        onClose={() => setGalleryItems(null)}
      />
    )}

    <ShareSheet
      open={shareOpen}
      onOpenChange={setShareOpen}
      target={{ type: "thread", id: thread.id }}
      url={`${window.location.origin}${threadPath}`}
      title={threadDisplayLabel(thread, "Запись", 80)}
    />
    </>
  );
};

export { ThreadCard };
