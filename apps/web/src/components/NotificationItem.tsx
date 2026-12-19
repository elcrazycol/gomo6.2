import { useEffect, useState, type ComponentType } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Award,
  Bell,
  Check,
  CornerDownRight,
  Gift,
  MessageCircle,
  Pencil,
  Repeat2,
  Gavel,
  Trophy,
  Undo2,
  UserCheck,
  UserPlus,
  X,
} from "lucide-react";

import type { Notification } from "@/integrations/api/client";
import { UserAvatar } from "@/components/UserAvatar";
import { NotificationThumb } from "@/components/NotificationThumb";
import { BadgeNotificationCard } from "@/components/BadgeNotificationCard";
import { useProfileCache } from "@/contexts/ProfileCacheContext";
import { notificationLink, notificationTitle } from "@/utils/notifications";
import { profileUrl } from "@/utils/entityUrl";
import { useFriendsStore } from "@/stores/friendsStore";
import { storageUrl } from "@/utils/storage";
import { safeDate } from "@/utils/safeDate";
import { formatShortRelativeTime } from "@/utils/relativeTimeShort";
import { ReplySnippet } from "@/components/notifications/ReplySnippet";
import { Gomo6Mark } from "@/components/Gomo6Mark";
import { VotePairIcon } from "@/components/votes/VotePairIcon";

const AUTOGUY_USER_ID = "00000000-0000-0000-0000-000000000000";

interface TypeStyle {
  Icon: ComponentType<{ className?: string }>;
  text: string;
  bg: string;
}

const TYPE_STYLES: Record<string, TypeStyle> = {
  like: { Icon: VotePairIcon, text: "text-primary", bg: "bg-primary/15" },
  wall_post_like: { Icon: VotePairIcon, text: "text-primary", bg: "bg-primary/15" },
  reply: { Icon: CornerDownRight, text: "text-sky-500", bg: "bg-sky-500/15" },
  wall_comment: { Icon: MessageCircle, text: "text-sky-500", bg: "bg-sky-500/15" },
  wall_comment_reply: { Icon: CornerDownRight, text: "text-sky-500", bg: "bg-sky-500/15" },
  wall_repost: { Icon: Repeat2, text: "text-emerald-500", bg: "bg-emerald-500/15" },
  wall_post: { Icon: Pencil, text: "text-sky-500", bg: "bg-sky-500/15" },
  friend_request: { Icon: UserPlus, text: "text-sky-500", bg: "bg-sky-500/15" },
  friend_accepted: { Icon: UserCheck, text: "text-emerald-500", bg: "bg-emerald-500/15" },
  new_subscriber: { Icon: UserPlus, text: "text-sky-500", bg: "bg-sky-500/15" },
  friend_mutual: { Icon: UserCheck, text: "text-emerald-500", bg: "bg-emerald-500/15" },
  gift_received: { Icon: Gift, text: "text-purple-500", bg: "bg-purple-500/15" },
  achievement_unlock: { Icon: Trophy, text: "text-amber-500", bg: "bg-amber-500/15" },
  badge_granted: { Icon: Trophy, text: "text-amber-500", bg: "bg-amber-500/15" },
  award_granted: { Icon: Award, text: "text-amber-500", bg: "bg-amber-500/15" },
  award_revoked: { Icon: Undo2, text: "text-muted-foreground", bg: "bg-muted" },
  sanction: { Icon: Gavel, text: "text-destructive", bg: "bg-destructive/15" },
};

const DEFAULT_STYLE: TypeStyle = { Icon: Bell, text: "text-muted-foreground", bg: "bg-muted" };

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
  const [actor, setActor] = useState<{ avatarUrl?: string; username?: string } | null>(null);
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
      if (!cancelled) setActor({ avatarUrl: p.avatarUrl, username: p.username });
    });
    return () => {
      cancelled = true;
    };
  }, [actorId, loadProfile]);

  const baseStyle = TYPE_STYLES[notification.type] ?? DEFAULT_STYLE;
  const isDownvote =
    (notification.type === "like" || notification.type === "wall_post_like") &&
    notification.params?.downvote === true;
  const style = isDownvote
    ? { ...baseStyle, text: "text-destructive", bg: "bg-destructive/15" }
    : baseStyle;
  const { Icon } = style;
  const hideTypeBadge =
    notification.type === "achievement_unlock" || notification.type === "badge_granted";
  const link = notificationLink(notification, threadSlug);
  const avatarSrc = storageUrl("post-images", actor?.avatarUrl);
  const title = notificationTitle(notification, t, actor?.username);
  const fallback = (actor?.username || title.replace(/^@/, "")).trim().charAt(0).toUpperCase() || "?";
  const actorProfileUrl = actorId
    ? profileUrl({
        id: actorId,
        public_id: notification.related_user_public_id ?? (actorId === AUTOGUY_USER_ID ? 0 : undefined),
      })
    : "";
  const rawActor = typeof notification.params?.actor === "string" ? notification.params.actor : "";
  const isAutoGuy =
    actorId === AUTOGUY_USER_ID ||
    actor?.username?.toLowerCase() === "autoguy" ||
    rawActor.toLowerCase() === "autoguy" ||
    rawActor === "AutoGuy";

  // The title is "@username did something" — bold the leading @handle for the
  // X look. Friend/gift/achievement titles may not carry a handle, in which
  // case the whole title renders uniformly.
  const firstSpace = title.indexOf(" ");
  const lead = firstSpace > 0 ? title.slice(0, firstSpace) : title;
  const rest = firstSpace > 0 ? title.slice(firstSpace) : "";
  const leadIsHandle = lead.startsWith("@");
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
        className={`group flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 sm:px-4 ${
          !notification.is_read ? "bg-primary/[0.04]" : ""
        }`}
      >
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
          <p className="mt-0.5 text-xs text-muted-foreground">
            {formatShortRelativeTime(safeDate(notification.created_at), i18n.language)}
          </p>
        </div>
        {!hideUnreadDot && !notification.is_read && (
          <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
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

  const renderBody = (overlayRow: boolean) => (
    <div
      className={`group flex w-full items-start gap-3 px-4 py-3 text-left transition-colors sm:px-4 ${
        !notification.is_read ? "bg-primary/[0.04]" : overlayRow ? "group-hover:bg-muted/50" : "hover:bg-muted/50"
      } ${useOverlayLink ? "pointer-events-none" : ""}`}
    >
      <div className="relative shrink-0">
        {actorId ? (
          <UserAvatar
            src={avatarSrc}
            userId={actorId}
            alt={actor?.username || "Avatar"}
            className="h-9 w-9 border border-border/60"
            fallback={
              isAutoGuy ? (
                <span className="flex h-full w-full items-center justify-center rounded-full bg-primary/15 text-primary">
                  <Gomo6Mark className="h-5 w-5" strokeWidth={180} />
                </span>
              ) : (
                <span className="flex h-full w-full items-center justify-center bg-muted text-xs font-medium text-muted-foreground">
                  {fallback}
                </span>
              )
            }
          />
        ) : (
          <div className="flex h-9 w-9 items-center justify-center rounded-full border border-border/60 bg-muted">
            <Icon className="h-4 w-4 text-muted-foreground" />
          </div>
        )}
        {!hideTypeBadge && (
          <span className={`absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-background ring-1 ring-border/40`}>
            <span className={`flex h-4 w-4 items-center justify-center rounded-full ${style.bg}`}>
              <Icon className={`h-2.5 w-2.5 ${style.text}`} />
            </span>
          </span>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <p className="text-sm leading-5 text-foreground">
          {leadIsHandle ? (
            <>
              {hasActorHandleLink ? (
                <Link
                  to={actorProfileUrl}
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpen?.(notification.id);
                  }}
                  className="pointer-events-auto relative z-20 rounded-sm font-semibold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                >
                  {lead}
                </Link>
              ) : (
                <span className="font-semibold">{lead}</span>
              )}
              <span className="text-foreground/90">{rest}</span>
            </>
          ) : (
            <span className="font-medium">{title}</span>
          )}
          {notification.message ? (
            <span className="text-muted-foreground"> {notification.message}</span>
          ) : null}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {formatShortRelativeTime(safeDate(notification.created_at), i18n.language)}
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
        {(notification.type === "badge_granted" ||
          (notification.type === "award_granted" && (notification.params?.badge_key || notification.params?.award_key))) && (
          <BadgeNotificationCard notification={notification} />
        )}
      </div>

      {(notification.related_wall_post_id || notification.related_post_id || notification.related_thread_id) ? (
        <NotificationThumb notification={notification} />
      ) : null}

      {!hideUnreadDot && !notification.is_read && (
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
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
    <div>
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
