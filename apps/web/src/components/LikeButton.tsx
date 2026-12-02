import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Heart, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/UserAvatar";
import { EmojiInline } from "@/components/EmojiInline";
import { useEmojiData } from "@/contexts/EmojiDataContext";
import { useLikesCache } from "@/contexts/LikesCacheContext";
import { useReactionSettings } from "@/hooks/useReactionSettings";
import { hapticTick, hapticSelect } from "@/lib/haptics";
import {
  reactionsApi,
  type ReactionChoice,
  type ReactionDetails,
  type ReactionGroup,
  type ReactionUser,
} from "@/services/reactionsApi";
import { springFor } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { profileUrl } from "@/utils/entityUrl";

interface LikeButtonProps {
  postId: string;
  currentUserId: string | null;
  postAuthorId?: string | null;
  onLikeChange?: (liked: boolean, count: number) => void;
  isThread?: boolean;
  initialLikesCount?: number;
  initialUserLiked?: boolean;
  /** Enables the author-only reaction audience panel on a thread's detail page. */
  isDetailPage?: boolean;
}

const HOLD_MS = 340;

const choiceKey = (choice: ReactionChoice) =>
  "custom_emoji_id" in choice ? `custom:${choice.custom_emoji_id}` : `emoji:${choice.emoji}`;

const sameChoice = (a: ReactionChoice | null, b: ReactionChoice) =>
  a !== null && choiceKey(a) === choiceKey(b);

const choiceFrom = (
  emoji: string | null | undefined,
  customEmojiId: string | null | undefined,
): ReactionChoice | null => {
  if (customEmojiId) return { custom_emoji_id: customEmojiId };
  if (emoji) return { emoji };
  return null;
};

const groupChoice = (group: ReactionGroup): ReactionChoice =>
  group.custom_emoji_id ? { custom_emoji_id: group.custom_emoji_id } : { emoji: group.emoji };

/**
 * The heart keeps the original LikeButton look: a lucide outline that fills
 * with the theme accent once the viewer reacted. Custom reactions render the
 * pack image instead.
 */
const ReactionGlyph = ({
  choice,
  size = 18,
  filled = false,
}: {
  choice: ReactionChoice;
  size?: number;
  filled?: boolean;
}) => {
  if ("custom_emoji_id" in choice) {
    return <EmojiInline emojiId={choice.custom_emoji_id} size={size} />;
  }
  if (choice.emoji === "❤️") {
    return (
      <Heart
        aria-hidden="true"
        strokeWidth={filled ? 1.7 : 2}
        style={{ width: size, height: size }}
        className={filled ? "fill-current" : "fill-transparent"}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="inline-flex items-center justify-center leading-none"
      style={{ fontSize: size }}
    >
      {choice.emoji}
    </span>
  );
};

interface TabUsers {
  key: string;
  users: ReactionUser[];
  count: number;
  hasMore: boolean;
}

/** Stable row placeholders — no spinner, no text swap, no layout jump. */
const UserRowSkeleton = () => (
  <div className="flex items-center gap-2 px-1.5 py-1.5" aria-hidden="true">
    <span className="h-7 w-7 shrink-0 rounded-[4px] bg-foreground/[0.06]" />
    <span className="h-2.5 w-24 rounded-[2px] bg-foreground/[0.06]" />
  </div>
);

/**
 * Author-only reaction audience. Deliberately plain: hairline chrome, squared
 * corners, real avatars. Switching reaction tabs reuses a per-tab cache, so a
 * revisit paints instantly; a first visit shows fixed-height skeletons instead
 * of a "loading" label that would flicker the whole panel.
 */
const ReactionDetailsPanel = ({
  isThread,
  postId,
  openToLeft,
}: {
  isThread: boolean;
  postId: string;
  openToLeft: boolean;
}) => {
  const { t } = useTranslation();
  const reduceMotion = useReducedMotion();
  const [groups, setGroups] = useState<ReactionGroup[] | null>(null);
  const [selected, setSelected] = useState<ReactionChoice | undefined>();
  const [tab, setTab] = useState<TabUsers | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const cache = useRef(new Map<string, TabUsers>());

  useEffect(() => {
    let active = true;
    void reactionsApi.details(isThread, postId)
      .then((result) => {
        if (!active) return;
        setGroups(result.reactions);
        if (result.reactions[0]) setSelected(groupChoice(result.reactions[0]));
      })
      .catch((error) => {
        console.error("Could not load reaction details:", error);
        if (active) setGroups([]);
      });
    return () => { active = false; };
  }, [isThread, postId]);

  useEffect(() => {
    if (!selected) return;
    const key = choiceKey(selected);
    const cached = cache.current.get(key);
    if (cached) {
      setTab(cached);
      return;
    }
    let active = true;
    setTab(null);
    void reactionsApi.details(isThread, postId, selected)
      .then((result: ReactionDetails) => {
        if (!active) return;
        const next: TabUsers = {
          key,
          users: result.users,
          count: result.count,
          hasMore: !!result.has_more,
        };
        cache.current.set(key, next);
        setTab(next);
      })
      .catch((error) => {
        console.error("Could not load reaction audience:", error);
        if (active) setTab({ key, users: [], count: 0, hasMore: false });
      });
    return () => { active = false; };
  }, [selected, isThread, postId]);

  const activeKey = selected ? choiceKey(selected) : null;
  const shown = tab && tab.key === activeKey ? tab : null;

  const loadMore = async () => {
    if (!selected || !shown?.hasMore || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await reactionsApi.details(isThread, postId, selected, {
        limit: 50,
        offset: shown.users.length,
      });
      const merged: TabUsers = {
        key: shown.key,
        users: [...shown.users, ...next.users],
        count: next.count,
        hasMore: !!next.has_more,
      };
      cache.current.set(merged.key, merged);
      setTab(merged);
    } catch (error) {
      console.error("Could not load more reaction users:", error);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <motion.div
      role="dialog"
      aria-label={t("reactionSettings.audienceTitle")}
      initial={reduceMotion ? false : { opacity: 0, x: openToLeft ? 10 : -10, y: 6, scale: 0.97 }}
      animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
      exit={reduceMotion ? { opacity: 0 } : { opacity: 0, x: openToLeft ? 6 : -6, y: 4, scale: 0.98 }}
      transition={springFor("snappy", reduceMotion)}
      className={cn(
        "reaction-panel absolute bottom-full z-[70] mb-2 w-[min(19rem,calc(100vw-2rem))] overflow-hidden rounded-lg border border-border/70 bg-popover text-popover-foreground shadow-[0_14px_36px_-14px_oklch(0_0_0/0.55)]",
        openToLeft ? "right-0 left-auto" : "left-0 right-auto",
      )}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div
        role="tablist"
        aria-label={t("reactionSettings.reactionTabs")}
        className="flex gap-1 overflow-x-auto border-b border-border/60 px-1.5 py-1.5"
      >
        {groups === null ? (
          <span aria-hidden="true" className="h-6 w-24 rounded-[3px] bg-foreground/[0.06]" />
        ) : (
          groups.map((group) => {
            const choice = groupChoice(group);
            const active = selected && choiceKey(selected) === choiceKey(choice);
            return (
              <button
                key={choiceKey(choice)}
                type="button"
                role="tab"
                aria-selected={!!active}
                onClick={() => setSelected(choice)}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-[5px] px-1.5 py-1 text-xs transition-colors",
                  active
                    ? "bg-foreground/[0.07] text-foreground"
                    : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                )}
              >
                <span className={cn("grid h-4 w-4 place-items-center", active ? "text-primary" : "")}>
                  <ReactionGlyph choice={choice} size={15} filled={active} />
                </span>
                <span className="tabular-nums">{group.count}</span>
              </button>
            );
          })
        )}
      </div>

      <div className="min-h-[7.5rem] max-h-56 overflow-y-auto p-1">
        {groups !== null && groups.length === 0 ? (
          <p className="px-1.5 py-3 text-xs text-muted-foreground">{t("reactionSettings.emptyReactions")}</p>
        ) : !shown ? (
          <>
            <UserRowSkeleton />
            <UserRowSkeleton />
            <UserRowSkeleton />
          </>
        ) : shown.users.length === 0 ? (
          <p className="px-1.5 py-3 text-xs text-muted-foreground">{t("reactionSettings.emptyAudience")}</p>
        ) : (
          <>
            {shown.users.map((user) => (
              <Link
                key={user.id}
                to={profileUrl({ id: user.id, public_id: user.public_id })}
                onClick={(event) => event.stopPropagation()}
                className="flex items-center gap-2 rounded-[5px] px-1.5 py-1.5 transition-colors hover:bg-foreground/[0.05]"
              >
                <UserAvatar
                  src={user.avatar_url ?? null}
                  userId={user.id}
                  square
                  className="h-7 w-7 shrink-0 overflow-hidden rounded-[4px]"
                />
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                  {user.display_name || user.username}
                </span>
                {user.display_name && (
                  <span className="max-w-[45%] shrink-0 truncate text-[11px] text-muted-foreground">
                    @{user.username}
                  </span>
                )}
              </Link>
            ))}
            {shown.hasMore && (
              <button
                type="button"
                onClick={() => void loadMore()}
                disabled={loadingMore}
                className="mt-0.5 w-full rounded-[5px] px-1.5 py-2 text-left text-xs font-medium text-primary transition-colors hover:bg-primary/5 disabled:opacity-50"
              >
                {t("reactionSettings.showMorePeople")}
              </button>
            )}
          </>
        )}
      </div>
    </motion.div>
  );
};

export const LikeButton = memo(({
  postId,
  currentUserId,
  postAuthorId,
  onLikeChange,
  isThread = false,
  initialLikesCount = 0,
  initialUserLiked = false,
  isDetailPage = false,
}: LikeButtonProps) => {
  const { getLikeData, loadLikeData, updateLikeData } = useLikesCache();
  const { settings, save: saveSettings } = useReactionSettings(currentUserId);
  const { subscribedPacks, ownedPacks } = useEmojiData();
  const { t } = useTranslation();
  const [isLiked, setIsLiked] = useState(initialUserLiked);
  const [likesCount, setLikesCount] = useState(initialLikesCount);
  const [reactionEmoji, setReactionEmoji] = useState<string | null>(null);
  const [customEmojiId, setCustomEmojiId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [customExpanded, setCustomExpanded] = useState(false);
  const [openToLeft, setOpenToLeft] = useState(false);
  const reduceMotion = useReducedMotion();
  const mountedRef = useRef(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressClick = useRef(false);
  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const lastHapticAt = useRef(0);
  // While a reaction write is in flight, background cache reads must not
  // overwrite the optimistic state (a slow batch response used to flip the
  // heart back to "unfilled" mid-flight, where it could look stuck).
  const mutationInFlight = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
  }, []);

  useEffect(() => {
    if (mutationInFlight.current) return;
    let active = true;
    const loadData = async () => {
      const cached = getLikeData(postId, isThread);
      const data = cached ?? await loadLikeData(postId, currentUserId, isThread);
      if (!active) return;
      setIsLiked(data.isLiked);
      setLikesCount(data.count);
      setReactionEmoji(data.reactionEmoji ?? null);
      setCustomEmojiId(data.customEmojiId ?? null);
    };
    void loadData();
    return () => { active = false; };
  }, [postId, currentUserId, isThread, getLikeData, loadLikeData]);

  useEffect(() => {
    if (!pickerOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setPickerOpen(false);
        setCustomExpanded(false);
      }
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPickerOpen(false);
        setCustomExpanded(false);
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeEscape);
    };
  }, [pickerOpen]);

  const availableEmojis = useMemo(() => {
    const seen = new Set<string>();
    const packs = [...subscribedPacks, ...ownedPacks];
    return packs.flatMap((pack) => pack.emojis ?? []).filter((emoji) => {
      if (seen.has(emoji.id)) return false;
      seen.add(emoji.id);
      return true;
    });
  }, [ownedPacks, subscribedPacks]);

  const baseChoice = useMemo<ReactionChoice>(() => {
    const customId = settings.base_custom_emoji_id;
    // Trust the saved id: the server validates it on read, and EmojiInline
    // resolves the image by id — the icon must not fall back to the heart just
    // because the pack payload has not arrived yet.
    if (customId) {
      return { custom_emoji_id: customId } as ReactionChoice;
    }
    return { emoji: settings.base_emoji || "❤️" } as ReactionChoice;
  }, [settings.base_custom_emoji_id, settings.base_emoji]);

  const activeChoice = isLiked ? choiceFrom(reactionEmoji, customEmojiId) : null;
  // The button shows a plain heart until the viewer actually reacts. The
  // configured base (possibly a custom emoji) is only what a tap APPLIES; it
  // must never paint an unreacted button.
  const visibleChoice: ReactionChoice = isLiked
    ? activeChoice ?? { emoji: "❤️" }
    : { emoji: "❤️" };

  // Only the quick custom reactions the viewer pinned — the base reaction is
  // always first and never replaced by a standard unicode set.
  const baseKey = choiceKey(baseChoice);
  const quickChoices = useMemo(
    () => settings.quick_custom_emoji_ids
      .filter((id) => typeof id === "string" && id.length > 0 && `custom:${id}` !== baseKey)
      .slice(0, 3)
      .map((id) => ({ custom_emoji_id: id } as ReactionChoice)),
    [settings.quick_custom_emoji_ids, baseKey],
  );

  // Fire on pointerdown (the most reliable gesture moment on Android) and
  // dedupe the follow-up click, so one tap is exactly one pulse.
  const hapticTap = useCallback(() => {
    const now = Date.now();
    if (now - lastHapticAt.current < 180) return;
    lastHapticAt.current = now;
    hapticSelect();
  }, []);

  const applyReaction = useCallback(async (choice: ReactionChoice, forceRemove = false) => {
    if (!currentUserId || isLoading) return;
    const wasLiked = isLiked;
    const previousCount = likesCount;
    const previousChoice = choiceFrom(reactionEmoji, customEmojiId);
    // A regular tap on a post that already carries ANY reaction removes it,
    // even when the reaction is a different one than the base.
    const remove = wasLiked && (forceRemove || sameChoice(previousChoice, choice));
    const nextLiked = !remove;
    const nextCount = remove ? Math.max(0, previousCount - 1) : wasLiked ? previousCount : previousCount + 1;
    const nextChoice = remove ? null : choice;

    mutationInFlight.current = true;
    setIsLiked(nextLiked);
    setLikesCount(nextCount);
    setReactionEmoji(nextChoice && "emoji" in nextChoice ? nextChoice.emoji : null);
    setCustomEmojiId(nextChoice && "custom_emoji_id" in nextChoice ? nextChoice.custom_emoji_id : null);
    updateLikeData(
      postId,
      isThread,
      nextLiked,
      nextCount,
      nextChoice && "emoji" in nextChoice ? nextChoice.emoji : null,
      nextChoice && "custom_emoji_id" in nextChoice ? nextChoice.custom_emoji_id : null,
    );
    onLikeChange?.(nextLiked, nextCount);
    // Instant tap confirmation, no matter where the reaction was picked
    // (button tap, hold panel, quick custom emoji).
    hapticTap();
    setIsLoading(true);
    try {
      if (remove) await reactionsApi.remove(isThread, postId);
      else await reactionsApi.set(isThread, postId, choice);
    } catch (error) {
      setIsLiked(wasLiked);
      setLikesCount(previousCount);
      setReactionEmoji(previousChoice && "emoji" in previousChoice ? previousChoice.emoji : null);
      setCustomEmojiId(previousChoice && "custom_emoji_id" in previousChoice ? previousChoice.custom_emoji_id : null);
      updateLikeData(
        postId,
        isThread,
        wasLiked,
        previousCount,
        previousChoice && "emoji" in previousChoice ? previousChoice.emoji : null,
        previousChoice && "custom_emoji_id" in previousChoice ? previousChoice.custom_emoji_id : null,
      );
      onLikeChange?.(wasLiked, previousCount);
      console.error("Error setting reaction:", error);
      toast.error(t("reactionSettings.reactionError"));
    } finally {
      mutationInFlight.current = false;
      setIsLoading(false);
    }
  }, [
    currentUserId,
    isLoading,
    isLiked,
    likesCount,
    reactionEmoji,
    customEmojiId,
    updateLikeData,
    postId,
    isThread,
    onLikeChange,
    t,
    hapticTap,
  ]);

  const clearHoldTimer = () => {
    if (holdTimer.current !== null) {
      clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  };

  const openPicker = (element: HTMLElement, withHaptic = true) => {
    const bounds = element.getBoundingClientRect();
    setOpenToLeft(bounds.right > window.innerWidth * 0.62);
    setPickerOpen(true);
    // Fired on the exact frame the menu appears — the "armed" long-press cue.
    // Keyboard opens skip it: the iOS fallback is an audible tick and a
    // keyboard user is not holding a finger on the glass.
    if (withHaptic) hapticTick();
  };

  const onPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!currentUserId || event.button !== 0) return;
    hapticTap();
    pointerStart.current = { x: event.clientX, y: event.clientY };
    suppressClick.current = false;
    const trigger = event.currentTarget;
    clearHoldTimer();
    holdTimer.current = setTimeout(() => {
      suppressClick.current = true;
      openPicker(trigger);
    }, HOLD_MS);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const start = pointerStart.current;
    if (!start) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) {
      clearHoldTimer();
    }
  };

  const onPointerEnd = () => {
    clearHoldTimer();
    pointerStart.current = null;
  };

  const pickReaction = (choice: ReactionChoice) => {
    void applyReaction(choice);
    setPickerOpen(false);
    setCustomExpanded(false);
  };

  const attachCustomEmoji = (emojiId: string) => {
    const slots = settings.quick_custom_emoji_ids;
    const exists = slots.includes(emojiId);
    if (!exists && slots.length >= 3) return;
    hapticTap();
    const next = exists ? slots.filter((id) => id !== emojiId) : [...slots, emojiId];
    void saveSettings({
      base_emoji: "❤️",
      quick_custom_emoji_ids: next,
    }).catch((error) => {
      console.error("Could not update quick reaction:", error);
      toast.error(t("reactionSettings.saveError"));
    });
  };

  const isOwnPost = postAuthorId && currentUserId === postAuthorId;
  const showAudience = !!(isOwnPost && isThread && isDetailPage);

  if (!currentUserId) {
    return (
      <div className="inline-flex items-center gap-1 text-muted-foreground">
        <span className={cn("inline-flex", isLiked && "text-primary")}>
          <ReactionGlyph choice={visibleChoice} size={17} filled={isLiked} />
        </span>
        {likesCount > 0 && <span className="text-sm">{likesCount}</span>}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="reaction-root relative inline-flex select-none">
      <Button
        variant="ghost"
        size="sm"
              onClick={(event) => {
                event.stopPropagation();
                if (suppressClick.current) {
                  suppressClick.current = false;
                  event.preventDefault();
                  return;
                }
                void applyReaction(
                  isLiked ? activeChoice ?? baseChoice : baseChoice,
                  isLiked,
                );
              }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerEnd}
              onPointerCancel={onPointerEnd}
              onContextMenu={(event) => event.preventDefault()}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" || event.key === "ContextMenu") {
                  event.preventDefault();
                  openPicker(event.currentTarget, false);
                }
              }}
              aria-label={isLiked ? t("reactionSettings.removeReaction") : t("reactionSettings.pressToReact")}
              aria-pressed={isLiked}
              aria-busy={isLoading}
              aria-haspopup="dialog"
              aria-expanded={pickerOpen}
              className={cn(
                "flex h-auto min-h-8 items-center gap-1 p-1 hover:bg-transparent",
                isLiked ? "text-primary" : "text-muted-foreground hover:text-primary",
              )}
              style={{ touchAction: "pan-y", WebkitTouchCallout: "none" }}
            >
              <motion.span
                key={`${isLiked ? "active" : "rest"}:${choiceKey(visibleChoice)}`}
                initial={mountedRef.current && !reduceMotion ? { scale: 0.55 } : false}
                animate={{ scale: 1 }}
                transition={springFor("bouncy", reduceMotion)}
                className="inline-flex h-5 min-w-5 items-center justify-center"
              >
                <ReactionGlyph choice={visibleChoice} size={17} filled={isLiked} />
              </motion.span>
              {likesCount > 0 && (
                <motion.span
                  key={`count-${likesCount}`}
                  initial={mountedRef.current && !reduceMotion ? { scale: 1.35, opacity: 0.4 } : false}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={springFor("bouncy", reduceMotion)}
                  className={cn(
                    "text-sm font-medium tabular-nums",
                    isLiked ? "text-primary" : "text-muted-foreground",
                  )}
                >
                  {likesCount}
                </motion.span>
              )}
      </Button>

      <AnimatePresence>
          {pickerOpen && (
            showAudience ? (
              <ReactionDetailsPanel key="audience" isThread={isThread} postId={postId} openToLeft={openToLeft} />
            ) : (
              <motion.div
                key="picker"
                role="dialog"
                aria-label={t("reactionSettings.chooseReaction")}
                initial={reduceMotion ? false : { opacity: 0, x: openToLeft ? 14 : -14, y: 6, scale: 0.9 }}
                animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
                exit={reduceMotion ? { opacity: 0 } : { opacity: 0, x: openToLeft ? 8 : -8, y: 4, scale: 0.94 }}
                transition={springFor("snappy", reduceMotion)}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
                onContextMenu={(event) => event.preventDefault()}
                style={{ WebkitTouchCallout: "none" }}
                className={cn(
                  "reaction-pill absolute bottom-full z-[70] mb-2 select-none border border-border/70 bg-background/85 shadow-[0_10px_30px_-10px_oklch(0_0_0/0.45)] backdrop-blur-xl",
                  "transition-[border-radius,padding] duration-200 ease-out",
                  customExpanded ? "rounded-3xl p-1.5" : "rounded-full p-1",
                  openToLeft ? "right-0 left-auto" : "left-0 right-auto",
                )}
              >
                <div className="flex items-center gap-0.5">
                  {[baseChoice, ...quickChoices].map((choice) => {
                    const active = sameChoice(activeChoice, choice);
                    const isBase = choiceKey(choice) === baseKey;
                    const isHeart = !("custom_emoji_id" in choice) && choice.emoji === "❤️";
                    return (
                      <motion.button
                        key={choiceKey(choice)}
                        type="button"
                        whileTap={reduceMotion ? undefined : { scale: 0.86 }}
                        onClick={() => pickReaction(choice)}
                        aria-label={
                          isBase
                            ? (isHeart ? t("reactionSettings.baseReaction") : t("reactionSettings.baseLabel"))
                            : choiceKey(choice)
                        }
                        aria-pressed={active}
                        className="reaction-pill__item relative grid h-11 w-11 shrink-0 place-items-center rounded-full"
                      >
                        {active && (
                          <motion.span
                            layoutId={`reaction-active-${postId}`}
                            aria-hidden="true"
                            className="absolute inset-1 rounded-full bg-primary/20"
                            transition={springFor("snappy", reduceMotion)}
                          />
                        )}
                        <span className={cn(
                          "relative z-10 inline-flex items-center justify-center transition-transform duration-150",
                          active && "scale-110",
                          isHeart ? "text-primary" : "text-foreground",
                        )}>
                          <ReactionGlyph choice={choice} size={24} filled />
                        </span>
                      </motion.button>
                    );
                  })}
                  <button
                    type="button"
                    aria-label={customExpanded ? t("reactionSettings.collapseCustom") : t("reactionSettings.expandCustom")}
                    aria-expanded={customExpanded}
                    onClick={() => setCustomExpanded((value) => !value)}
                    className={cn(
                      "relative grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground",
                      customExpanded && "text-foreground",
                    )}
                  >
                    <motion.span animate={{ rotate: customExpanded ? 45 : 0 }} transition={springFor("snappy", reduceMotion)}>
                      <Plus className="h-5 w-5" strokeWidth={1.8} />
                    </motion.span>
                  </button>
                </div>

                <AnimatePresence initial={false}>
                  {customExpanded && (
                    <motion.div
                      initial={reduceMotion ? false : { height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
                      transition={springFor("soft", reduceMotion)}
                      className="overflow-hidden"
                    >
                      <div className="mx-1 mt-1.5 border-t border-border/60" />
                      {availableEmojis.length > 0 ? (
                        <div className="grid max-h-44 grid-cols-6 gap-0.5 overflow-y-auto px-0.5 pb-1 pt-1.5">
                          {availableEmojis.map((emoji) => {
                            const attached = settings.quick_custom_emoji_ids.includes(emoji.id);
                            const full = settings.quick_custom_emoji_ids.length >= 3;
                            const order = settings.quick_custom_emoji_ids.indexOf(emoji.id) + 1;
                            return (
                              <button
                                key={emoji.id}
                                type="button"
                                aria-label={t(attached ? "reactionSettings.detachEmoji" : "reactionSettings.attachEmoji", { name: emoji.name })}
                                aria-pressed={attached}
                                title={!attached && full ? t("reactionSettings.quickFull") : emoji.name}
                                disabled={!attached && full}
                                onClick={() => attachCustomEmoji(emoji.id)}
                                className={cn(
                                  "relative grid h-9 w-9 place-items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-35",
                                  attached ? "bg-primary/12" : "hover:bg-foreground/[0.06]",
                                )}
                              >
                                <EmojiInline emojiId={emoji.id} size={23} />
                                {attached && (
                                  <span className="absolute -right-0.5 -top-0.5 grid h-[15px] min-w-[15px] place-items-center rounded-full bg-primary px-0.5 text-[9px] font-semibold text-primary-foreground">
                                    {order}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="px-2.5 py-3 text-xs text-muted-foreground">{t("reactionSettings.subscribeForEmoji")}</p>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            )
          )}
          </AnimatePresence>
    </div>
  );
});

LikeButton.displayName = "LikeButton";
