import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { useFriendsStore, type FriendshipStatus } from "@/stores/friendsStore";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SPRING } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { Clock, Check, Users, UserMinus, UserPlus, UserX, X } from "lucide-react";
import { toast } from "sonner";
import { COMPACT_ACTION_BTN } from "@/components/FollowButton";

interface FriendButtonProps {
  userId: string;
  isOwnProfile: boolean;
  /** Render a labelled button (forum panel) instead of the compact icon. */
  withLabel?: boolean;
  className?: string;
}

const ICON_ANIM = {
  initial: { scale: 0.3, rotate: -90, opacity: 0 },
  animate: { scale: 1, rotate: 0, opacity: 1 },
  exit: { scale: 0.3, rotate: 90, opacity: 0 },
  transition: SPRING.pop,
};

type Pulse = "request" | "friend" | "remove";

const PULSE_RING: Record<Pulse, string> = {
  request: "ring-primary/60",
  friend: "ring-primary/70",
  remove: "ring-destructive/40",
};

/**
 * Friendship control — completely independent from following.
 *
 * States:
 * - none     → «Добавить в друзья» sends a request
 * - outgoing → «Заявка отправлена» opens a menu with «Отменить заявку»
 * - incoming → two actions: «Принять» / «Отклонить»
 * - friends  → «Вы друзья» opens a menu with «Удалить из друзей»
 *
 * In the compact header variant incoming renders two icon buttons; in the
 * labelled forum-panel variant every action carries its label.
 */
export const FriendButton = ({ userId, isOwnProfile, withLabel = false, className }: FriendButtonProps) => {
  const { t } = useTranslation();
  const {
    relationshipMap,
    sendFriendRequest,
    acceptFriendRequest,
    rejectFriendRequest,
    cancelFriendRequest,
    removeFriend,
    checkStatus,
  } = useFriendsStore();
  const [loading, setLoading] = useState(false);
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAllowedRef = useRef(false);

  const relationship = relationshipMap[userId];
  const friendship: FriendshipStatus = relationship?.friendship ?? "none";
  const requestId = relationship?.requestId ?? null;

  const prevStatusRef = useRef<FriendshipStatus | null>(null);
  const syncedRef = useRef(false);

  useEffect(() => {
    if (isOwnProfile || !userId) return;
    let cancelled = false;
    syncedRef.current = false;
    prevStatusRef.current = null;
    checkStatus(userId).then((rel) => {
      if (cancelled) return;
      prevStatusRef.current = rel.friendship;
      syncedRef.current = true;
    });
    return () => {
      cancelled = true;
    };
  }, [userId, isOwnProfile, checkStatus]);

  useEffect(() => {
    if (prevStatusRef.current === null) return;
    if (prevStatusRef.current === friendship) return;
    const prev = prevStatusRef.current;
    prevStatusRef.current = friendship;
    if (!syncedRef.current) return;
    if (friendship === "friends") setPulse("friend");
    else if (friendship === "outgoing") setPulse("request");
    else if (friendship === "none") setPulse(prev === "friends" ? "remove" : "request");
  }, [friendship]);

  useEffect(() => {
    if (!pulse) return;
    const timer = setTimeout(() => setPulse(null), 650);
    return () => clearTimeout(timer);
  }, [pulse]);

  if (isOwnProfile || friendship === "self") return null;

  const handleSend = async () => {
    setLoading(true);
    try {
      await sendFriendRequest(userId);
      const next = useFriendsStore.getState().relationshipMap[userId]?.friendship;
      toast.success(next === "friends" ? t("profile.friendAcceptedToast") : t("profile.friendRequestSentToast"));
    } catch {
      toast.error(t("profile.friendRequestError"));
    } finally {
      setLoading(false);
    }
  };

  const handleAccept = async () => {
    if (!requestId) {
      toast.error(t("profile.friendActionError"));
      return;
    }
    setLoading(true);
    try {
      await acceptFriendRequest(requestId, userId);
      toast.success(t("profile.friendAcceptedToast"));
    } catch {
      toast.error(t("profile.friendActionError"));
    } finally {
      setLoading(false);
    }
  };

  const handleReject = async () => {
    if (!requestId) {
      toast.error(t("profile.friendActionError"));
      return;
    }
    setLoading(true);
    try {
      await rejectFriendRequest(requestId, userId);
      toast.success(t("profile.friendRejectedToast"));
    } catch {
      toast.error(t("profile.friendActionError"));
    } finally {
      setLoading(false);
    }
  };

  const handleCancel = async () => {
    if (!requestId) {
      toast.error(t("profile.friendActionError"));
      return;
    }
    setLoading(true);
    try {
      await cancelFriendRequest(requestId, userId);
      toast.success(t("profile.friendRequestCanceled"));
    } catch {
      toast.error(t("profile.friendRequestCancelError"));
    } finally {
      setLoading(false);
    }
  };

  const handleRemove = async () => {
    setLoading(true);
    try {
      await removeFriend(userId);
      toast.success(t("profile.friendRemoved"));
    } catch {
      toast.error(t("profile.friendRemoveError"));
    } finally {
      setLoading(false);
    }
  };

  // Incoming request: two explicit actions instead of a dropdown.
  if (friendship === "incoming") {
    if (withLabel) {
      return (
        <span className="relative inline-flex min-w-0 flex-1 items-stretch gap-1.5">
          <Button
            variant="default"
            disabled={loading}
            onClick={handleAccept}
            className={cn("h-9 flex-1 gap-1 rounded-lg px-2 text-xs font-medium", className)}
          >
            <Check className="h-3.5 w-3.5" />
            {t("profile.acceptFriendRequest")}
          </Button>
          <Button
            variant="outline"
            disabled={loading}
            onClick={handleReject}
            title={t("profile.declineFriendRequest")}
            className="h-9 shrink-0 gap-1 rounded-lg border-border/60 px-2 text-xs font-medium"
          >
            <X className="h-3.5 w-3.5" />
            {t("profile.declineFriendRequest")}
          </Button>
        </span>
      );
    }
    return (
      <span className="relative inline-flex items-center gap-1">
        <Button
          variant="outline"
          size="icon"
          disabled={loading}
          onClick={handleAccept}
          title={t("profile.acceptFriendRequest")}
          aria-label={t("profile.acceptFriendRequest")}
          className={cn(COMPACT_ACTION_BTN, "text-primary hover:border-primary/40")}
        >
          <Check className="h-4 w-4" />
        </Button>
        <Button
          variant="outline"
          size="icon"
          disabled={loading}
          onClick={handleReject}
          title={t("profile.declineFriendRequest")}
          aria-label={t("profile.declineFriendRequest")}
          className={cn(COMPACT_ACTION_BTN, "hover:border-destructive/40 hover:text-destructive")}
        >
          <X className="h-4 w-4" />
        </Button>
      </span>
    );
  }

  const isFriends = friendship === "friends";
  const isOutgoing = friendship === "outgoing";
  const hasMenu = isFriends || isOutgoing;

  const icon = isFriends ? (
    <Users className="h-4 w-4" />
  ) : isOutgoing ? (
    <Clock className="h-4 w-4" />
  ) : (
    <UserPlus className="h-4 w-4" />
  );

  const labelText = isFriends
    ? t("profile.youAreFriends")
    : isOutgoing
      ? t("profile.friendRequestSent")
      : t("profile.addFriend");

  const title = labelText;

  const button = withLabel ? (
    <Button
      variant="outline"
      disabled={loading}
      onClick={hasMenu ? undefined : handleSend}
      title={title}
      className={cn(
        "h-9 w-full gap-1.5 rounded-lg border-border/60 px-3 text-xs font-medium outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0",
        isFriends
          ? "text-primary"
          : isOutgoing
            ? "text-muted-foreground hover:border-destructive/40 hover:text-destructive"
            : "hover:border-primary/40 hover:text-primary",
        className,
      )}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span key={friendship} {...ICON_ANIM} className="flex items-center justify-center">
          {icon}
        </motion.span>
      </AnimatePresence>
      <span className="truncate">{labelText}</span>
    </Button>
  ) : (
    <Button
      variant="outline"
      size="icon"
      disabled={loading}
      onClick={hasMenu ? undefined : handleSend}
      title={title}
      aria-label={title}
      className={cn(
        COMPACT_ACTION_BTN,
        isFriends
          ? "text-primary"
          : isOutgoing
            ? "text-muted-foreground hover:border-destructive/40 hover:text-destructive"
            : "hover:border-primary/40 hover:text-primary",
        className,
      )}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span key={friendship} {...ICON_ANIM} className="flex items-center justify-center">
          {icon}
        </motion.span>
      </AnimatePresence>
    </Button>
  );

  return (
    <span className={cn("relative", withLabel ? "flex min-w-0 flex-1" : "inline-flex")}>
      <DropdownMenu
        open={menuOpen}
        onOpenChange={(open) => {
          if (!open) {
            setMenuOpen(false);
            return;
          }
          if (menuAllowedRef.current) setMenuOpen(true);
          menuAllowedRef.current = false;
        }}
      >
        <DropdownMenuTrigger
          asChild
          onPointerDown={() => {
            menuAllowedRef.current = hasMenu;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") menuAllowedRef.current = hasMenu;
          }}
        >
          {button}
        </DropdownMenuTrigger>
        {isOutgoing && (
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onClick={handleCancel}
              className="text-destructive focus:bg-destructive/10 focus:text-destructive"
            >
              <UserX className="h-4 w-4" />
              {t("profile.cancelFriendRequest")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        )}
        {isFriends && (
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onClick={handleRemove}
              className="text-destructive focus:bg-destructive/10 focus:text-destructive"
            >
              <UserMinus className="h-4 w-4" />
              {t("profile.removeFriend")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        )}
      </DropdownMenu>

      <AnimatePresence>
        {pulse && (
          <motion.span
            key={pulse}
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute inset-0 ring-1",
              withLabel ? "rounded-lg" : "rounded-full",
              PULSE_RING[pulse],
            )}
            initial={{ opacity: 0.35, scale: 1 }}
            animate={{ opacity: 0, scale: 1.28 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.55, ease: "easeOut" }}
          />
        )}
      </AnimatePresence>
    </span>
  );
};
