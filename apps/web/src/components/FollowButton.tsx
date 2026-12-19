import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { useFriendsStore } from "@/stores/friendsStore";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SPRING } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { Plus, Check, UserMinus } from "lucide-react";
import { toast } from "sonner";

interface FollowButtonProps {
  userId: string;
  isOwnProfile?: boolean;
  /** Render a labelled button (forum panel) instead of the compact icon. */
  withLabel?: boolean;
  className?: string;
}

/** Compact action button, shared with the friend/message/dots buttons. */
export const COMPACT_ACTION_BTN =
  "h-9 w-9 shrink-0 rounded-full border border-border/60 bg-background/85 backdrop-blur-md transition-all duration-150 hover:bg-background active:scale-90 outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0";

const ICON_ANIM = {
  initial: { scale: 0.3, rotate: -90, opacity: 0 },
  animate: { scale: 1, rotate: 0, opacity: 1 },
  exit: { scale: 0.3, rotate: 90, opacity: 0 },
  transition: SPRING.pop,
};

type Pulse = "follow" | "unfollow";

const PULSE_RING: Record<Pulse, string> = {
  follow: "ring-primary/60",
  unfollow: "ring-destructive/40",
};

/**
 * Follow control: one-directional subscription, independent of friendship.
 * Not following → click follows. Following → the button opens a menu with
 * «Отписаться» so unfollowing stays deliberate.
 */
export const FollowButton = ({ userId, isOwnProfile = false, withLabel = false, className }: FollowButtonProps) => {
  const { t } = useTranslation();
  const { relationshipMap, follow, unfollow, checkStatus } = useFriendsStore();
  const [loading, setLoading] = useState(false);
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAllowedRef = useRef(false);

  const relationship = relationshipMap[userId];
  const isFollowing = relationship?.following ?? false;
  const followsYou = relationship?.followsYou ?? false;

  const prevFollowingRef = useRef<boolean | null>(null);
  const syncedRef = useRef(false);

  useEffect(() => {
    if (isOwnProfile || !userId) return;
    let cancelled = false;
    syncedRef.current = false;
    prevFollowingRef.current = null;
    checkStatus(userId).then((rel) => {
      if (cancelled) return;
      prevFollowingRef.current = rel.following;
      syncedRef.current = true;
    });
    return () => {
      cancelled = true;
    };
  }, [userId, isOwnProfile, checkStatus]);

  // Pulse on every real transition, whether triggered here or by a refetch.
  useEffect(() => {
    if (prevFollowingRef.current === null) return;
    if (prevFollowingRef.current === isFollowing) return;
    prevFollowingRef.current = isFollowing;
    if (syncedRef.current) setPulse(isFollowing ? "follow" : "unfollow");
  }, [isFollowing]);

  useEffect(() => {
    if (!pulse) return;
    const timer = setTimeout(() => setPulse(null), 650);
    return () => clearTimeout(timer);
  }, [pulse]);

  if (isOwnProfile) return null;

  const handleFollow = async () => {
    setLoading(true);
    try {
      await follow(userId);
      toast.success(t("profile.followSuccess"));
    } catch {
      toast.error(t("profile.followError"));
    } finally {
      setLoading(false);
    }
  };

  const handleUnfollow = async () => {
    setLoading(true);
    try {
      await unfollow(userId);
      toast.success(t("profile.unfollowSuccess"));
    } catch {
      toast.error(t("profile.unfollowError"));
    } finally {
      setLoading(false);
    }
  };

  const icon = isFollowing ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />;

  const title = isFollowing
    ? t("profile.following")
    : followsYou
      ? `${t("profile.followsYou")} · ${t("profile.follow")}`
      : t("profile.follow");

  const labelText = isFollowing ? t("profile.following") : t("profile.follow");

  const button = withLabel ? (
    <Button
      variant="default"
      disabled={loading}
      onClick={isFollowing ? undefined : handleFollow}
      title={title}
      className={cn(
        "h-9 w-full gap-1.5 rounded-lg px-4 text-xs font-medium outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0",
        isFollowing && "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        className,
      )}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span key={isFollowing ? "following" : "follow"} {...ICON_ANIM} className="flex items-center justify-center">
          {icon}
        </motion.span>
      </AnimatePresence>
      <span>{labelText}</span>
    </Button>
  ) : (
    <Button
      variant="outline"
      size="icon"
      disabled={loading}
      onClick={isFollowing ? undefined : handleFollow}
      title={title}
      aria-label={title}
      className={cn(
        COMPACT_ACTION_BTN,
        isFollowing ? "text-primary" : "hover:border-primary/40 hover:text-primary",
        className,
      )}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span key={isFollowing ? "following" : "follow"} {...ICON_ANIM} className="flex items-center justify-center">
          {icon}
        </motion.span>
      </AnimatePresence>
    </Button>
  );

  return (
    <span className={cn("relative", withLabel ? "flex w-full" : "inline-flex")}>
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
            menuAllowedRef.current = isFollowing;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") menuAllowedRef.current = isFollowing;
          }}
        >
          {button}
        </DropdownMenuTrigger>
        {isFollowing && (
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onClick={handleUnfollow}
              className="text-destructive focus:bg-destructive/10 focus:text-destructive"
            >
              <UserMinus className="h-4 w-4" />
              {t("profile.unfollow")}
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
