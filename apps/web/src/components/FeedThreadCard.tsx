import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Forward, Hash } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { toast } from "sonner";

import { VoteButtons } from "@/components/VoteButtons";
import { ProcessedContent } from "@/components/ProcessedContent";
import { WallAttachments } from "@/components/WallAttachments";
import { MediaAttachmentsProvider } from "@/components/editor/media/mediaViewContext";
import { docHasMediaNodes, ensureAttachmentIds, getDocCover } from "@/components/editor/media/mediaSchema";
import { isFeatureEnabled } from "@/lib/featureFlags";
import { PostCover } from "@/components/wall/PostCover";
import { ActionButton } from "@/components/WallActionButton";
import { ShareSheet } from "@/components/share/ShareSheet";
import { FavoriteButton } from "@/components/FavoriteButton";
import {
  PostCardShell,
  PostCardHeader,
  PostCardHeading,
  PostCardActions,
  PostSourceChip,
} from "@/components/post/PostCardChrome";
import { PostActionsMenu } from "@/components/PostActionsMenu";
import { postTagViews } from "@/utils/tags";
import { threadDisplayLabel, threadTitle } from "@/utils/threadDisplay";
import { VotePairIcon } from "@/components/votes/VotePairIcon";
import { useContentViewTracking } from "@/hooks/usePostViewTracking";
import { submitNotInterested } from "@/services/feedFeedback";
import { queueFeedClick } from "@/services/feedEvents";
import { buildThreadAttachments } from "@/utils/threadAttachments";
import { pauseAllInlineMedia } from "@/utils/mediaPlayback";
import type { LightboxItem } from "@/components/Lightbox";
import { entityParam } from "@/utils/entityUrl";

/** Thread shape the unified feed hands to the card (derived from a feed item
 * or the subscriptions query in Index.tsx). */
export interface FeedThread {
  id: string;
  /** Public number of the thread, for /thread/<n> links. */
  public_id?: number | null;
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
  board_id: string;
  post_count: number;
  views_count?: number;
  tags?: Record<string, unknown>;
  profiles: {
    username: string;
    public_id?: number | null;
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
}

interface FeedThreadCardProps {
  thread: FeedThread;
  currentUserId: string | null;
  currentUsername: string;
  currentUserColor?: string;
  initialVoteScore?: number;
  initialMyVote?: number;
  initialUpvotesCount?: number;
  initialDownvotesCount?: number;
  onImageClick: (items: LightboxItem[], index: number) => void;
}

/**
 * Thread card for the unified feed, styled exactly like FeedWallPostCard so
 * threads and wall posts read as one design. Reuses the shared post chrome
 * (header with avatar + source chip + short time, progressive WallAttachments
 * and the icon-only action row). New threads carry attachment meta
 * (preview_key/lqip); legacy threads fall back to plain image URLs, which
 * render without the progressive fade.
 */
export const FeedThreadCard = ({
  thread,
  currentUserId,
  currentUsername,
  currentUserColor,
  initialVoteScore = 0,
  initialMyVote = 0,
  initialUpvotesCount,
  initialDownvotesCount,
  onImageClick,
}: FeedThreadCardProps) => {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const viewTrackingRef = useContentViewTracking("thread", thread.id);
  const attachments = useMemo(() => ensureAttachmentIds(buildThreadAttachments(thread)), [thread]);
  // Inline media is the new presentation; legacy threads keep the bottom gallery.
  const hasMediaNodes = useMemo(() => docHasMediaNodes(thread.content_json), [thread.content_json]);
  const inlineMedia = isFeatureEnabled("wallInlineMedia") && hasMediaNodes;
  const hasContent = Boolean(thread.content?.trim()) || hasMediaNodes;
  const coverId = useMemo(() => getDocCover(thread.content_json), [thread.content_json]);
  const hiddenMediaIds = useMemo(
    () => (coverId && !coverId.placements.includes("inline") ? new Set([coverId.id]) : undefined),
    [coverId],
  );

  const isGlobalTopic = !thread.boards?.slug;
  const boardPrefix = thread.boards?.is_gomosub ? "/g" : "";
  const boardSlug = thread.boards?.slug || "";
  const threadPath = isGlobalTopic
    ? `/thread/${entityParam(thread)}`
    : `${boardPrefix}/${boardSlug}/thread/${entityParam(thread)}`;

  const [shareOpen, setShareOpen] = useState(false);
  const tagViews = useMemo(() => postTagViews(thread.tags), [thread.tags]);

  const handleNotInterested = useCallback(async () => {
    const ok = await submitNotInterested("thread", thread.id);
    if (!ok) {
      toast.error("Не удалось скрыть запись");
      return;
    }
    toast.success("Скрыто из рекомендаций");
    window.dispatchEvent(
      new CustomEvent("feed:not-interested", {
        detail: { item_type: "thread", item_id: thread.id },
      }),
    );
  }, [thread.id]);

  const handleOpenThread = useCallback(() => {
    // Stop any inline clip playing on the feed before leaving for the thread.
    pauseAllInlineMedia();
    queueFeedClick("thread", thread.id);
    navigate(threadPath);
  }, [navigate, threadPath]);

  // Source marker: a g-sub thread shows a link to its board; a global topic has
  // no container (topics are organised by tags, not sections).
  const sourceChip = boardSlug ? (
    <PostSourceChip
      to={`${boardPrefix}/${boardSlug}`}
      icon={<Hash className="shrink-0 text-primary" />}
      label={`в ${boardPrefix || ""}/${boardSlug}/`}
    />
  ) : null;

  return (
    <>
    <PostCardShell ref={viewTrackingRef} onOpen={handleOpenThread}>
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
          chips={sourceChip}
          trailing={
            currentUserId || tagViews.length > 0 ? (
              <PostActionsMenu
                subtle
                triggerTitle="Меню записи"
                tags={tagViews}
                onNotInterested={currentUserId ? () => void handleNotInterested() : undefined}
              >
                {currentUserId && (
                  <DropdownMenuItem
                    onClick={() => navigate(`/votes/thread/${thread.id}`)}
                    className="cursor-pointer px-3 py-2 hover:bg-primary/15 hover:text-primary focus:bg-primary/15 focus:text-primary"
                    title="Голоса"
                  >
                    <VotePairIcon className="mr-3 h-4 w-4" />
                    Голоса
                  </DropdownMenuItem>
                )}
              </PostActionsMenu>
            ) : undefined
          }
        />

        {threadTitle(thread) && (
          <h3 className="break-words text-[17px] font-semibold leading-[1.35] tracking-[-0.01em] [text-wrap:balance] sm:text-[19px]">
            {threadTitle(thread)}
          </h3>
        )}
      </PostCardHeading>

      <MediaAttachmentsProvider
        value={{
          attachments,
          inlineMedia,
          galleryKey: `feed-thread-${thread.id}`,
          hiddenMediaIds,
          onImageClick,
        }}
      >
        {coverId?.placements.includes("top") && <PostCover attachmentId={coverId.id} />}
        {hasContent && (
          <div className="break-words text-[15px] leading-[1.6]">
            <ProcessedContent
              content={thread.content || ""}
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
        )}

        {attachments.length > 0 && !inlineMedia && (
          <WallAttachments
            attachments={attachments}
            galleryKey={`feed-thread-${thread.id}`}
            onImageClick={onImageClick}
          />
        )}
      </MediaAttachmentsProvider>

      <PostCardActions>
        <ActionButton
          minimal
          icon={<Forward className="h-4 w-4" />}
          label={t("share.title")}
          disabled={!currentUserId}
          onClick={() => setShareOpen(true)}
        />
        {currentUserId && <FavoriteButton itemType="thread" itemId={thread.id} />}
        <div className="ml-auto">
          <VoteButtons
            targetId={thread.id}
            kind="thread"
            currentUserId={currentUserId}
            initialVoteScore={initialVoteScore}
            initialMyVote={initialMyVote}
            initialUpvotesCount={initialUpvotesCount}
            initialDownvotesCount={initialDownvotesCount}
          />
        </div>
      </PostCardActions>
    </PostCardShell>
    {/* Rendered outside the Card so clicks inside the sheet can never bubble
        into the card's navigate-on-click handler. */}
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
