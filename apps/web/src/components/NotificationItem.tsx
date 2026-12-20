import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Check, X } from "lucide-react";

import type { Notification } from "@/integrations/api/client";
import { UserAvatar } from "@/components/UserAvatar";
import { UserBadge } from "@/components/UserBadge";
import { NotificationThumb } from "@/components/NotificationThumb";
import { BadgeNotificationCard } from "@/components/BadgeNotificationCard";
import { WallPostSnippet } from "@/components/notifications/WallPostSnippet";
import { storageUrl } from "@/utils/storage";
import { useProfileCache } from "@/contexts/ProfileCacheContext";
import { milestoneDescription, milestoneName, notificationLink, notificationTitle } from "@/utils/notifications";
import { profileUrl } from "@/utils/entityUrl";
import { useFriendsStore } from "@/stores/friendsStore";
import { safeDate } from "@/utils/safeDate";
import { formatShortRelativeTime } from "@/utils/relativeTimeShort";
import { ReplySnippet } from "@/components/notifications/ReplySnippet";

const AUTOGUY_USER_ID = "00000000-0000-0000-0000-000000000000";

interface TypeStyle {
  /** Left accent bar — toned-down, theme-aware colour. */
  bar: string;
}

const TYPE_STYLES: Record<string, TypeStyle> = {
  like: { bar: "bg-primary/60" },
  wall_post_like: { bar: "bg-primary/60" },
  reply: { bar: "bg-primary/45" },
  wall_comment: { bar: "bg-primary/45" },
  wall_comment_reply: { bar: "bg-primary/45" },
  wall_repost: { bar: "bg-primary/35" },
  wall_post: { bar: "bg-primary/45" },
  friend_request: { bar: "bg-primary/35" },
  friend_accepted: { bar: "bg-primary/35" },
  new_subscriber: { bar: "bg-primary/35" },
  friend_mutual: { bar: "bg-primary/35" },
  gift_received: { bar: "bg-primary/50" },
  achievement_unlock: { bar: "bg-primary/70" },
  badge_granted: { bar: "bg-primary/70" },
  award_granted: { bar: "bg-primary/70" },
  award_revoked: { bar: "bg-muted-foreground/35" },
  sanction: { bar: "bg-destructive/50" },
};

const DEFAULT_STYLE: TypeStyle = { bar: "bg-muted-foreground/30" };

interface NotificationItemProps {
  notification: Notification;
  /** Board slug resolved for forum (thread) notifications. */
  threadSlug?: string;
  /** Called when the row is opened — the store marks it read. */
  onOpen?: (id: string) => void;
  /** Hide the unread indicator (used when the page already groups by read state). */
  hideUnreadDot?: boolean;
}

export const NotificationItem = ({ notification, threadSlug, onOpen, hideUnreadDot }: NotificationItemProps) => {
  const { t, i18n } = useTranslation();
  const { loadProfile } = useProfileCache();
  const acceptFriendRequest = useFriendsStore((s) => s.acceptFriendRequest);
  const rejectFriendRequest = useFriendsStore((s) => s.rejectFriendRequest);
  const textRef = useRef<HTMLParagraphElement | null>(null);
  const [singleLine, setSingleLine] = useState(false);
  const [actor, setActor] = useState<{
    avatarUrl?: string;
    username?: string;
    displayName?: string | null;
    emojiId?: string | null;
    publicId?: number | null;
  } | null>(null);
  const [friendRequestState, setFriendRequestState] = useState<"idle" | "accepted" | "rejected">("idle");
  const friendRequestId =
    notification.type === "friend_request" && typeof notification.params?.request_id === "string"
      ? notification.params.request_id
      : "";
  const friendRequesterId = notification.related_user_id || "";
  const canActOnFriendRequest = Boolean(friendRequestId && friendRequesterId);

  const handleFriendRequest = async (accept: boolean) => {
    if (!canActOnFriendRequest) return;
    try {
      if (accept) {
        await acceptFriendRequest(friendRequestId, friendRequesterId);
        setFriendRequestState("accepted");
        toast.success(t("profile.friendAcceptedToast"));
      } else {
        await rejectFriendRequest(friendRequestId, friendRequesterId);
        setFriendRequestState("rejected");
        toast.success(t("profile.friendRejectedToast"));
      }
    } catch {
      toast.error(t("profile.friendActionError"));
    }
  };

  // System milestone/badge notifications belong to the real AutoGuy service
  // account. New/backfilled rows already carry related_user_id; the constant
  // fallback keeps legacy rows (or optimistic WS payloads) on its avatar too.
  const systemAutoGuy =
    notification.type === "achievement_unlock" || notification.type === "badge_granted";
  const actorId = notification.related_user_id || (systemAutoGuy ? AUTOGUY_USER_ID : "");

  useEffect(() => {
    let cancelled = false;
    if (!actorId) {
      setActor(null);
      return;
    }
    loadProfile(actorId).then((p) => {
      if (!cancelled) {
        setActor({
          avatarUrl: p.avatarUrl,
          username: p.username,
          displayName: p.displayName ?? null,
          emojiId: p.nickname_emoji_id ?? null,
          publicId: p.public_id ?? null,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [actorId, loadProfile]);

  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const measure = () => {
      const lineHeight = parseFloat(window.getComputedStyle(el).lineHeight) || 20;
      setSingleLine(el.getBoundingClientRect().height <= lineHeight * 1.5);
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [notification.id, notification.message, actor?.username, actor?.displayName]);

  const baseStyle = TYPE_STYLES[notification.type] ?? DEFAULT_STYLE;
  const isDownvote =
    (notification.type === "like" || notification.type === "wall_post_like") &&
    notification.params?.downvote === true;
  const style = isDownvote ? { bar: "bg-destructive/50" } : baseStyle;
  const link = notificationLink(notification, threadSlug);
  const title = notificationTitle(notification, t, actor?.username);
  const actorProfileUrl = actorId
    ? profileUrl({
        id: actorId,
        public_id: notification.related_user_public_id ?? (actorId === AUTOGUY_USER_ID ? 0 : undefined),
      })
    : "";
  const time = formatShortRelativeTime(safeDate(notification.created_at), i18n.language);
  const showQuest = notification.type === "achievement_unlock";
  const questName = showQuest ? milestoneName(t, notification.params ?? {}) : null;
  const questDescription = showQuest ? milestoneDescription(t, notification.params ?? {}) : null;
  const avatarSrc = storageUrl("post-images", actor?.avatarUrl);
  const avatarFallback =
    (actor?.username || title.replace(/^@/, "")).trim().charAt(0).toUpperCase() || "?";

  // The title is "@username did something" — bold the leading @handle for the
  // X look. Friend/gift/achievement titles may not carry a handle, in which
  // case the whole title renders uniformly.
  const firstSpace = title.indexOf(" ");
  const lead = firstSpace > 0 ? title.slice(0, firstSpace) : title;
  const rest = firstSpace > 0 ? title.slice(firstSpace) : "";
  const leadIsHandle = lead.startsWith("@");
  const showHandle = leadIsHandle && Boolean(actorId);
  const hasActorHandleLink = leadIsHandle && Boolean(actorProfileUrl);

  const showReplySnippet =
    notification.type === "reply" ||
    notification.type === "wall_comment" ||
    notification.type === "wall_comment_reply";
  const useOverlayLink = hasActorHandleLink && !showReplySnippet;

  // Replies drop the whole actor header (avatar + «@anon ответил(а) вам»):
  // the row is just the explicit «К посту» link above the quoted branch. No
  // invisible full-row overlay link either.
  if (showReplySnippet) {
    const replyRow = (
      <div
        className={`group relative flex w-full items-start gap-3 bg-background px-4 py-3 text-left transition-colors sm:px-4 ${
          !notification.is_read ? "" : "hover:bg-foreground/[0.03]"
        }`}
        style={
          !notification.is_read
            ? { backgroundColor: "color-mix(in oklch, oklch(var(--primary)) 4%, oklch(var(--background)))" }
            : undefined
        }
      >
        <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-[2px] ${style.bar}`} />
        <div className="min-w-0 flex-1">
          {link !== "#" && (
            <Link
              to={link}
              onClick={() => onOpen?.(notification.id)}
              className="inline-flex text-xs font-medium text-primary hover:underline"
            >
              {t("notif.openPost")}
            </Link>
          )}
          <ReplySnippet notification={notification} fallbackMessage={notification.message || ""} />
        </div>
        {!hideUnreadDot && !notification.is_read && (
          <span className={`${singleLine ? "" : "mt-1.5"} h-2 w-2 shrink-0 rounded-full bg-primary`} />
        )}
      </div>
    );
    return link === "#" ? (
      <button type="button" className="block w-full" onClick={() => onOpen?.(notification.id)}>
        {replyRow}
      </button>
    ) : (
      <div className="block w-full">{replyRow}</div>
    );
  }

  const showWallPostSnippet = notification.type === "wall_post" && Boolean(notification.related_wall_post_id);
  const showBadgeCard =
    notification.type === "badge_granted" ||
    (notification.type === "award_granted" && Boolean(notification.params?.badge_key || notification.params?.award_key));

  const renderBody = (overlayRow: boolean) => (
    <div
      className={`group relative w-full bg-background px-4 py-3 text-left transition-colors ${
        !notification.is_read ? "" : overlayRow ? "group-hover:bg-foreground/[0.03]" : "hover:bg-foreground/[0.03]"
      } ${useOverlayLink ? "pointer-events-none" : ""}`}
      style={
        !notification.is_read
          ? { backgroundColor: "color-mix(in oklch, oklch(var(--primary)) 4%, oklch(var(--background)))" }
          : undefined
      }
    >
      <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-[2px] ${style.bar}`} />
      <div className={`flex w-full gap-3 ${singleLine ? "items-center" : "items-start"}`}>
        {showHandle && (
          <UserAvatar
            src={avatarSrc}
            userId={actorId}
            alt={actor?.username || "Avatar"}
            className={`${singleLine ? "" : "mt-0.5"} h-9 w-9 shrink-0 border border-border/60`}
            fallback={
              <span className="flex h-full w-full items-center justify-center bg-muted text-xs font-medium text-muted-foreground">
                {avatarFallback}
              </span>
            }
          />
        )}

        <div className="min-w-0 flex-1">
          <p ref={textRef} className="text-sm leading-5 text-foreground">
            {showHandle ? (
              <>
                <UserBadge
                  userId={actorId}
                  userPublicId={notification.related_user_public_id ?? actor?.publicId ?? null}
                  username={actor?.username || lead.replace(/^@/, "")}
                  displayName={actor?.displayName}
                  emojiId={actor?.emojiId}
                  stopPropagationOnClick
                  className="pointer-events-auto relative z-20 inline-flex max-w-full align-middle"
                />
                <span className="text-foreground/90">{rest}</span>
              </>
            ) : (
              <span className="font-medium">{title}</span>
            )}
            {notification.message && !showQuest ? (
              <span className="text-muted-foreground"> {notification.message}</span>
            ) : null}
            <span className="ml-1.5 whitespace-nowrap text-xs text-muted-foreground">{time}</span>
          </p>
          {notification.type === "friend_request" && canActOnFriendRequest && (
            <div
              className="pointer-events-auto relative z-20 mt-2 flex items-center gap-1.5"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
            >
              {friendRequestState === "idle" ? (
                <>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      void handleFriendRequest(true);
                    }}
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {t("profile.acceptFriendRequest")}
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      void handleFriendRequest(false);
                    }}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive"
                  >
                    <X className="h-3.5 w-3.5" />
                    {t("profile.declineFriendRequest")}
                  </button>
                </>
              ) : (
                <span className="text-xs text-muted-foreground">
                  {friendRequestState === "accepted"
                    ? t("profile.friendAcceptedToast")
                    : t("profile.friendRejectedToast")}
                </span>
              )}
            </div>
          )}
        </div>

        {!showWallPostSnippet && (notification.related_wall_post_id || notification.related_post_id || notification.related_thread_id) ? (
          <NotificationThumb notification={notification} />
        ) : null}

        {!hideUnreadDot && !notification.is_read && (
          <span className={`${singleLine ? "" : "mt-1.5"} h-2 w-2 shrink-0 rounded-full bg-primary`} />
        )}
      </div>

      {showQuest && (questName || questDescription) && (
        <div className="mt-2 w-full space-y-1">
          {questName && <p className="text-sm font-semibold leading-snug text-foreground">{questName}</p>}
          {questDescription && questDescription !== questName && (
            <p className="text-xs leading-relaxed text-muted-foreground">{questDescription}</p>
          )}
        </div>
      )}
      {showBadgeCard && <BadgeNotificationCard notification={notification} />}
      {showWallPostSnippet && (
        <WallPostSnippet notification={notification} fallbackMessage={notification.message || ""} />
      )}
    </div>
  );

  const body = renderBody(useOverlayLink);

  // A wall_post_like burst (>1 liked post) gets a footer that opens a
  // dedicated page listing exactly those posts — the X "show N posts" pattern.
  const likeCount = notification.related_wall_post_ids?.length ?? 0;
  const showLikes = notification.type === "wall_post_like" && likeCount > 1;

  const row = link === "#" ? (
    <button type="button" className="block w-full" onClick={() => onOpen?.(notification.id)}>
      {body}
    </button>
  ) : useOverlayLink ? (
    // The row link is an overlay sibling so the @handle inside the title can be
    // its own real link to the actor profile (no nested anchors).
    <div className="group relative block w-full">
      <Link
        to={link}
        className="absolute inset-0 z-0"
        onClick={() => onOpen?.(notification.id)}
        aria-label={title}
      >
        <span className="sr-only">{title}</span>
      </Link>
      {body}
    </div>
  ) : (
    <Link to={link} className="block w-full" onClick={() => onOpen?.(notification.id)}>
      {body}
    </Link>
  );

  if (!showLikes) {
    return row;
  }

  return (
    <div className="bg-background">
      {row}
      <Link
        to={`/notify/wall-likes/${notification.id}`}
        className="block w-full px-4 pb-3 text-left text-sm font-medium text-primary transition-colors hover:text-primary/80 sm:pl-16"
        onClick={(e) => {
          // Mark read without following the row link above.
          e.stopPropagation();
          onOpen?.(notification.id);
        }}
      >
        {t("notif.showPosts", { count: likeCount })}
      </Link>
    </div>
  );
};
