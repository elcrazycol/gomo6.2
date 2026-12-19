import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { motion, useReducedMotion } from "motion/react";
import { Link } from "react-router-dom";
import { SmilePlus } from "lucide-react";
import { toast } from "sonner";
import { EmojiInline } from "@/components/EmojiInline";
import { UserAvatar } from "@/components/UserAvatar";
import { CustomEmojiPicker } from "@/components/emoji/CustomEmojiPicker";
import {
  reactionsApi,
  type ReactionChoice,
  type ReactionGroup,
  type ReactionKind,
  type ReactionSummary,
  type ReactionUser,
} from "@/services/reactionsApi";
import { springFor } from "@/lib/motion";
import { hapticSelect } from "@/lib/haptics";
import { cn } from "@/lib/utils";
import { profileUrl } from "@/utils/entityUrl";

type PostReactionKind = Exclude<ReactionKind, "post">;

const choiceKey = (choice: ReactionChoice) =>
  "custom_emoji_id" in choice && choice.custom_emoji_id
    ? `custom:${choice.custom_emoji_id}`
    : `emoji:${"emoji" in choice ? choice.emoji : ""}`;

const groupKey = (group: ReactionGroup) =>
  group.custom_emoji_id ? `custom:${group.custom_emoji_id}` : `emoji:${group.emoji}`;

const groupChoice = (group: ReactionGroup): ReactionChoice =>
  group.custom_emoji_id ? { custom_emoji_id: group.custom_emoji_id } : { emoji: group.emoji };

const sameChoice = (a: ReactionChoice | null, b: ReactionChoice | null) =>
  a !== null && b !== null && choiceKey(a) === choiceKey(b);

const sortGroups = (groups: ReactionGroup[]) =>
  [...groups].sort((a, b) => b.count - a.count || groupKey(a).localeCompare(groupKey(b)));

/** Optimistically folds the viewer's reaction change into the aggregate row. */
const applyLocalReaction = (
  groups: ReactionGroup[],
  current: ReactionChoice | null,
  next: ReactionChoice | null,
): ReactionGroup[] => {
  const byKey = new Map(groups.map((group) => [groupKey(group), { ...group }]));
  if (current) {
    const key = choiceKey(current);
    const existing = byKey.get(key);
    if (existing) {
      if (existing.count <= 1) byKey.delete(key);
      else existing.count -= 1;
    }
  }
  if (next) {
    const key = choiceKey(next);
    const existing = byKey.get(key);
    if (existing) existing.count += 1;
    else {
      byKey.set(key, {
        emoji: "emoji" in next && next.emoji ? next.emoji : "❤️",
        ...("custom_emoji_id" in next && next.custom_emoji_id
          ? { custom_emoji_id: next.custom_emoji_id }
          : {}),
        count: 1,
      });
    }
  }
  return sortGroups([...byKey.values()]);
};

const ReactionGlyph = ({
  group,
  size = 16,
}: {
  group: Pick<ReactionGroup, "emoji" | "custom_emoji_id">;
  size?: number;
}) => {
  if (group.custom_emoji_id) {
    return <EmojiInline emojiId={group.custom_emoji_id} size={size} />;
  }
  return (
    <span
      aria-hidden="true"
      className="inline-flex items-center justify-center leading-none"
      style={{ fontSize: size }}
    >
      {group.emoji}
    </span>
  );
};

interface PopoverStyle {
  left: number;
  top?: number;
  bottom?: number;
  width: number;
  maxHeight: number;
}

/** Fixed-position popover anchored to a button, kept inside the viewport. */
const computePopover = (anchor: HTMLElement, desiredWidth: number): PopoverStyle => {
  const rect = anchor.getBoundingClientRect();
  const margin = 8;
  const width = Math.max(220, Math.min(desiredWidth, window.innerWidth - margin * 2));
  const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
  const spaceAbove = rect.top - margin * 2;
  const spaceBelow = window.innerHeight - rect.bottom - margin * 2;
  const openUp = spaceAbove >= Math.min(340, spaceBelow);
  if (openUp) {
    const maxHeight = Math.min(420, Math.max(200, rect.top - margin * 2 - 6));
    return { left, bottom: window.innerHeight - rect.top + 6, width, maxHeight };
  }
  const maxHeight = Math.min(420, Math.max(200, window.innerHeight - rect.bottom - margin * 2 - 6));
  return { left, top: rect.bottom + 6, width, maxHeight };
};

const usePopoverPositionForElement = (
  open: boolean,
  anchor: HTMLElement | null,
  desiredWidth: number,
): PopoverStyle | null => {
  const [pos, setPos] = useState<PopoverStyle | null>(null);
  useEffect(() => {
    if (!open || !anchor) {
      setPos(null);
      return;
    }
    const update = () => setPos(computePopover(anchor, desiredWidth));
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, anchor, desiredWidth]);
  return pos;
};

// ─── Author audience panel ──────────────────────────────────────────────────

const UserRowSkeleton = () => (
  <div className="flex items-center gap-2 px-1.5 py-1.5" aria-hidden="true">
    <span className="h-7 w-7 shrink-0 rounded-[4px] bg-foreground/[0.06]" />
    <span className="h-2.5 w-24 rounded-[2px] bg-foreground/[0.06]" />
  </div>
);

interface AudiencePanelProps {
  kind: PostReactionKind;
  targetId: string;
  position: PopoverStyle;
  panelRef: React.RefObject<HTMLDivElement>;
  initialChoice?: ReactionChoice | null;
}

const ReactionDetailsPanel = ({ kind, targetId, position, panelRef, initialChoice }: AudiencePanelProps) => {
  const { t } = useTranslation();
  const [groups, setGroups] = useState<ReactionGroup[] | null>(null);
  const [selected, setSelected] = useState<ReactionChoice | undefined>();
  const [tab, setTab] = useState<{ key: string; users: ReactionUser[]; count: number; hasMore: boolean } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const cache = useRef(new Map<string, { key: string; users: ReactionUser[]; count: number; hasMore: boolean }>());

  useEffect(() => {
    let active = true;
    void reactionsApi.details(kind, targetId)
      .then((result) => {
        if (!active) return;
        setGroups(result.reactions);
        const wanted = initialChoice
          ? result.reactions.find((group) => choiceKey(groupChoice(group)) === choiceKey(initialChoice))
          : undefined;
        const chosen = wanted ?? result.reactions[0];
        if (chosen) setSelected(groupChoice(chosen));
      })
      .catch((error) => {
        console.error("Could not load reaction details:", error);
        if (active) setGroups([]);
      });
    return () => {
      active = false;
    };
  }, [kind, targetId, initialChoice]);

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
    void reactionsApi.details(kind, targetId, selected)
      .then((result) => {
        if (!active) return;
        const next = {
          key,
          users: result.users ?? [],
          count: result.count ?? 0,
          hasMore: !!result.has_more,
        };
        cache.current.set(key, next);
        setTab(next);
      })
      .catch((error) => {
        console.error("Could not load reaction audience:", error);
        if (active) setTab({ key, users: [], count: 0, hasMore: false });
      });
    return () => {
      active = false;
    };
  }, [kind, targetId, selected]);

  const activeKey = selected ? choiceKey(selected) : null;
  const shown = tab && tab.key === activeKey ? tab : null;

  const loadMore = async () => {
    if (!selected || !shown?.hasMore || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await reactionsApi.details(kind, targetId, selected, {
        limit: 50,
        offset: shown.users.length,
      });
      const merged = {
        key: shown.key,
        users: [...shown.users, ...(next.users ?? [])],
        count: next.count ?? shown.count,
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

  return createPortal(
    <motion.div
      ref={panelRef}
      role="dialog"
      aria-label={t("reactionSettings.audienceTitle")}
      initial={{ opacity: 0, y: 6, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={springFor("snappy", false)}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      style={{
        position: "fixed",
        left: position.left,
        top: position.top,
        bottom: position.bottom,
        width: position.width,
        maxHeight: position.maxHeight,
        zIndex: 80,
      }}
      className="reaction-panel flex flex-col overflow-hidden rounded-xl border border-border/70 bg-popover text-popover-foreground shadow-[0_18px_44px_-16px_oklch(0_0_0/0.6)]"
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
                key={groupKey(group)}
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
                  <ReactionGlyph group={group} size={15} />
                </span>
                <span className="tabular-nums">{group.count}</span>
              </button>
            );
          })
        )}
      </div>
      <div className="min-h-[7.5rem] flex-1 overflow-y-auto p-1">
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
    </motion.div>,
    document.body,
  );
};

const LONG_PRESS_MS = 420;

const ReactionChip = ({
  mine,
  baseClass,
  content,
  ariaLabel,
  title,
  onToggle,
  onLongPress,
}: {
  mine: boolean;
  baseClass: string;
  content: React.ReactNode;
  ariaLabel: string;
  title: string;
  onToggle: () => void;
  onLongPress: (anchor: HTMLElement) => void;
}) => {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longFiredRef = useRef(false);

  const clear = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };
  useEffect(() => clear, []);

  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.94 }}
      onPointerDown={(event) => {
        if (event.button !== 0 && event.pointerType !== "touch") return;
        clear();
        longFiredRef.current = false;
        const anchor = event.currentTarget;
        timerRef.current = setTimeout(() => {
          longFiredRef.current = true;
          onLongPress(anchor);
          if (typeof navigator !== "undefined" && "vibrate" in navigator) {
            try { navigator.vibrate?.(10); } catch { /* ignore */ }
          }
        }, LONG_PRESS_MS);
      }}
      onPointerUp={clear}
      onPointerCancel={clear}
      onPointerLeave={clear}
      onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation();
        if (longFiredRef.current) {
          longFiredRef.current = false;
          return;
        }
        onToggle();
      }}
      aria-pressed={mine}
      aria-label={ariaLabel}
      title={title}
      className={cn(
        baseClass,
        "hover:border-primary/40 hover:bg-primary/10 hover:text-primary",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
      )}
    >
      {content}
    </motion.button>
  );
};

// ─── Public component ───────────────────────────────────────────────────────

interface PostReactionsProps {
  kind: PostReactionKind;
  targetId: string;
  currentUserId: string | null;
  postAuthorId?: string | null;
  className?: string;
}

type DesiredReaction = { action: "set"; choice: ReactionChoice } | { action: "remove" } | null;

export const PostReactions = memo(function PostReactions({
  kind,
  targetId,
  currentUserId,
  postAuthorId,
  className,
}: PostReactionsProps) {
  const { t } = useTranslation();
  const reduceMotion = useReducedMotion();
  const [summary, setSummary] = useState<ReactionSummary | null>(null);
  const [audienceOpen, setAudienceOpen] = useState(false);
  const summaryRef = useRef<ReactionSummary | null>(null);
  summaryRef.current = summary;
  const confirmedRef = useRef<ReactionSummary>({ reactions: [], my_reaction: null });
  const desiredRef = useRef<DesiredReaction>(null);
  const syncingRef = useRef(false);
  const mutationInFlight = useRef(false);
  const audiencePanelRef = useRef<HTMLDivElement>(null);
  const [audienceAnchor, setAudienceAnchor] = useState<HTMLElement | null>(null);
  const [audienceChoice, setAudienceChoice] = useState<ReactionChoice | null>(null);

  const audiencePosition = usePopoverPositionForElement(audienceOpen, audienceAnchor, 300);

  // Initial load (and reload on identity change). The endpoint is public, so
  // guests see the aggregate chips; my_reaction is null for them.
  useEffect(() => {
    let active = true;
    setSummary(null);
    summaryRef.current = null;
    confirmedRef.current = { reactions: [], my_reaction: null };
    void reactionsApi.list(kind, targetId)
      .then((result) => {
        if (!active || mutationInFlight.current) return;
        setSummary(result);
        summaryRef.current = result;
        confirmedRef.current = result;
      })
      .catch((error) => {
        console.error("Could not load reactions:", error);
        if (!active) return;
        const empty = { reactions: [], my_reaction: null };
        setSummary(empty);
        confirmedRef.current = empty;
      });
    return () => {
      active = false;
    };
  }, [kind, targetId, currentUserId]);

  // Close the audience panel on outside pointer / Escape.
  useEffect(() => {
    if (!audienceOpen) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!audiencePanelRef.current?.contains(target)) setAudienceOpen(false);
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAudienceOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeEscape);
    };
  }, [audienceOpen]);

  const publish = useCallback((next: ReactionSummary) => {
    summaryRef.current = next;
    setSummary(next);
  }, []);

  const runSync = useCallback(async () => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    mutationInFlight.current = true;
    try {
      while (desiredRef.current !== null) {
        const desired = desiredRef.current;
        desiredRef.current = null;
        try {
          const result = desired.action === "set"
            ? await reactionsApi.set(kind, targetId, desired.choice)
            : await reactionsApi.remove(kind, targetId);
          confirmedRef.current = result;
          if (desiredRef.current === null) publish(result);
        } catch (error) {
          if (desiredRef.current === null) {
            publish(confirmedRef.current);
            console.error("Error setting reaction:", error);
            toast.error(t("reactionSettings.reactionError"));
          }
        }
      }
    } finally {
      syncingRef.current = false;
      mutationInFlight.current = false;
    }
  }, [kind, publish, t, targetId]);

  const applyReaction = useCallback(
    (choice: ReactionChoice) => {
      if (!currentUserId) return;
      const current = summaryRef.current ?? { reactions: [], my_reaction: null };
      const nextChoice = sameChoice(current.my_reaction, choice) ? null : choice;
      const optimistic: ReactionSummary = {
        ...current,
        reactions: applyLocalReaction(current.reactions, current.my_reaction, nextChoice),
        my_reaction: nextChoice,
      };
      publish(optimistic);
      hapticSelect();
      desiredRef.current = nextChoice ? { action: "set", choice: nextChoice } : { action: "remove" };
      void runSync();
    },
    [currentUserId, publish, runSync],
  );

  const toggleChip = useCallback(
    (group: ReactionGroup) => {
      applyReaction(groupChoice(group));
    },
    [applyReaction],
  );

  const reactions = summary?.reactions ?? [];
  const loaded = summary !== null;

  if (!currentUserId && (!loaded || reactions.length === 0)) return null;

  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)} data-testid="post-reactions">
      {!loaded && currentUserId && (
        <span aria-hidden="true" className="h-7 w-16 animate-pulse rounded-full bg-foreground/[0.05]" />
      )}
      {loaded && reactions.map((group) => {
        const mine = sameChoice(summary?.my_reaction ?? null, groupChoice(group));
        const glyph = <ReactionGlyph group={group} size={16} />;
        const content = (
          <>
            {glyph}
            <span className="tabular-nums leading-none">{group.count}</span>
          </>
        );
        const baseClass = cn(
          "inline-flex h-7 items-center gap-1.5 rounded-full border px-2 text-xs font-medium transition-colors",
          mine
            ? "border-primary/45 bg-primary/10 text-primary"
            : "border-border/70 bg-background/40 text-muted-foreground",
        );
        if (!currentUserId) {
          return (
            <span key={groupKey(group)} className={baseClass}>
              {content}
            </span>
          );
        }
        return (
          <ReactionChip
            key={groupKey(group)}
            mine={mine}
            baseClass={baseClass}
            content={content}
            ariaLabel={t("reactions.reactWith", { emoji: group.emoji })}
            title={mine ? t("reactions.removeReaction") : t("reactions.reactWith", { emoji: group.emoji })}
            onToggle={() => toggleChip(group)}
            onLongPress={(anchor) => {
              setAudienceChoice(groupChoice(group));
              setAudienceAnchor(anchor);
              setAudienceOpen(true);
            }}
          />
        );
      })}

      {currentUserId && (
        <CustomEmojiPicker
          label={t("reactions.addReaction")}
          title={t("reactionSettings.chooseReaction")}
          onSelect={(emoji) => {
            setAudienceOpen(false);
            applyReaction({ custom_emoji_id: emoji.id });
          }}
          className={cn(
            "inline-flex h-7 w-7 items-center justify-center rounded-full border border-border/50 text-muted-foreground transition-colors",
            "hover:border-primary/40 hover:bg-primary/5 hover:text-primary",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
          )}
        >
          <SmilePlus className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
        </CustomEmojiPicker>
      )}

      {audienceOpen && audiencePosition && audienceChoice && (
        <ReactionDetailsPanel
          kind={kind}
          targetId={targetId}
          position={audiencePosition}
          panelRef={audiencePanelRef}
          initialChoice={audienceChoice}
        />
      )}
    </div>
  );
});

PostReactions.displayName = "PostReactions";
