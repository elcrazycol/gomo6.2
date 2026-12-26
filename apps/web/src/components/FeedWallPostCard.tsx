import { useCallback, useMemo } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

import { ProcessedContent } from "@/components/ProcessedContent";
import { WallAttachments } from "@/components/WallAttachments";
import { MediaAttachmentsProvider } from "@/components/editor/media/mediaViewContext";
import { docHasMediaNodes, getDocCover } from "@/components/editor/media/mediaSchema";
import { isFeatureEnabled } from "@/lib/featureFlags";
import { VoteButtons } from "@/components/VoteButtons";
import { FavoriteButton } from "@/components/FavoriteButton";
import {
  PostCardShell,
  PostCardHeader,
  PostCardActions,
} from "@/components/post/PostCardChrome";

import { pauseAllInlineMedia } from "@/utils/mediaPlayback";
import { needsPostTeaser } from "@/utils/postTeaser";
import { PostTeaser } from "@/components/wall/PostTeaser";
import { PostCover } from "@/components/wall/PostCover";
import { usePostViewTracking } from "@/hooks/usePostViewTracking";
import { PostActionsMenu } from "@/components/PostActionsMenu";
import { VotePairIcon } from "@/components/votes/VotePairIcon";
import { queueFeedClick } from "@/services/feedEvents";
import {
  type WallPost,
  normalizeAttachments,
  getWallPostPath,
} from "@/utils/wallNormalizers";
import type { LightboxItem } from "@/components/Lightbox";

interface FeedWallPostCardProps {
  post: WallPost;
  currentUserId: string | null;
  currentUsername: string;
  currentUserColor?: string;
  onImageClick: (items: LightboxItem[], index: number) => void;
}

/**
 * Lightweight wall-post card for the unified feed. Reuses the same rendering
 * primitives as the full WallPostCard (author, processed content, progressive
 * attachments) but stays read-only: no editor, no pin, no repost flow. The
 * vote control is live; everything else navigates to the post's own page.
 */
export const FeedWallPostCard = ({
  post,
  currentUserId,
  currentUsername,
  currentUserColor,
  onImageClick,
}: FeedWallPostCardProps) => {
  const navigate = useNavigate();
  const location = useLocation();
  const attachments = useMemo(() => normalizeAttachments(post), [post]);
  const hasMediaNodes = useMemo(() => docHasMediaNodes(post.content_json), [post.content_json]);
  const inlineMedia = isFeatureEnabled("wallInlineMedia") && hasMediaNodes;
  const hasContent = Boolean(post.content?.trim()) || hasMediaNodes;
  // Reports the post as viewed once the card becomes visible in the viewport.
  const viewTrackingRef = usePostViewTracking(post.id);
  const postPath = getWallPostPath({ id: post.user_id, public_id: post.user_public_id }, post);
  const coverId = useMemo(() => getDocCover(post.content_json), [post.content_json]);
  const hiddenMediaIds = useMemo(
    () => (coverId && !coverId.placements.includes("inline") ? new Set([coverId.id]) : undefined),
    [coverId],
  );
  // Long, media-heavy posts are teased on the feed; the full post opens on its
  // own page.
  const teaserMode = needsPostTeaser(post.content_json, post.content);


  const handleOpenPost = useCallback(() => {
    // The post opens as an overlay over the feed; stop any inline clip that is
    // playing underneath so it does not keep running behind the post page.
    pauseAllInlineMedia();
    queueFeedClick("wall_post", post.id);
    // Carry the already rendered card to the post page (removes the skeleton
    // flash) and keep the feed mounted underneath via backgroundLocation so the
    // post opens as a draggable overlay over it.
    navigate(postPath, { state: { wallPost: post, backgroundLocation: location } });
  }, [navigate, post, postPath, location]);

  return (
    <>
    <PostCardShell
      ref={viewTrackingRef}
      onOpen={handleOpenPost}
    >
      <PostCardHeader
        userPublicId={post.author.public_id}
        userId={post.author_id}
        username={post.author.username}
        displayName={post.author.display_name}
        emojiId={post.author.nickname_emoji_id}
        isAnonymous={post.author.is_anonymous}
        avatarUrl={post.author.avatar_url}
        createdAt={post.created_at}
        trailing={
          currentUserId ? (
            <PostActionsMenu
              subtle
              triggerTitle="Меню поста"
            >
              <DropdownMenuItem
                onClick={() => navigate(`/votes/wall/${post.id}`)}
                className="cursor-pointer hover:bg-primary/15 hover:text-primary focus:bg-primary/15 focus:text-primary transition-colors px-3 py-2"
                title="Голоса"
              >
                <VotePairIcon className="h-4 w-4 mr-3" />
                Голоса
              </DropdownMenuItem>
            </PostActionsMenu>
          ) : undefined
        }
      />

      <MediaAttachmentsProvider
        value={{
          attachments,
          inlineMedia,
          galleryKey: `feed-${post.id}`,
          hiddenMediaIds,
          onImageClick,
        }}
      >
      {coverId?.placements.includes("top") && <PostCover attachmentId={coverId.id} />}
      {teaserMode ? (
        <PostTeaser contentJson={post.content_json} onOpenPost={handleOpenPost} />
      ) : (
        <>
          {hasContent && (
            <div className="break-words text-[15px] leading-[1.6]">
              <ProcessedContent
                content={(post.content as string) || ""}
                contentJson={post.content_json}
                currentUserId={currentUserId}
                isAdmin={false}
                currentUsername={currentUsername}
                currentUserColor={currentUserColor}
                postAuthorId={post.author_id}
                postAuthorPublicId={post.author.public_id}
                authorUsername={post.author.username}
                showHiddenIndicators={false}
              />
            </div>
          )}

          {attachments.length > 0 && !inlineMedia && (
            <WallAttachments
              attachments={attachments}
              galleryKey={`feed-${post.id}`}
              onImageClick={onImageClick}
            />
          )}
        </>
      )}
      </MediaAttachmentsProvider>

      <PostCardActions>
        {currentUserId && <FavoriteButton itemType="wall_post" itemId={post.id} />}
        <div className="ml-auto">
          <VoteButtons
            kind="wall"
            targetId={post.id}
            currentUserId={currentUserId}
            initialVoteScore={Number(post.vote_score ?? 0)}
            initialMyVote={Number(post.my_vote ?? 0)}
            initialUpvotesCount={typeof post.upvotes_count === "number" ? post.upvotes_count : undefined}
            initialDownvotesCount={typeof post.downvotes_count === "number" ? post.downvotes_count : undefined}
          />
        </div>
      </PostCardActions>
    </PostCardShell>
    </>
  );
};
