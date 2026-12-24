import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { AdminBadge } from "./AdminBadge";
import { BotBadge } from "./BotBadge";
import { NicknameEmoji } from "./NicknameEmoji";
import { BadgeFace, badgeSearchText } from "./profile/BadgeFace";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  getCachedProfileSummary,
  requestProfileSummary,
  subscribeProfileSummaries,
  type ProfileSummary,
} from "@/utils/profileSummaryLoader";
import { featuredBadgeToTrophy, trophyName, type Trophy } from "@/utils/trophies";

/**
 * Inline user badges — the single place that decides which small badges sit
 * next to a nickname everywhere in the app (UserBadge, profile header, hover
 * card, header username, comments, member lists, …).
 *
 * ADDING A NEW BADGE IS ONE ENTRY BELOW: append to `INLINE_USER_BADGES` before
 * the `admin` slot (admin is intentionally always the rightmost badge) and it
 * appears on every surface that renders `<UserInlineBadges>`. Keep the entry
 * declarative — data comes from the shared profile-summary loader, so a new
 * badge costs no extra per-author requests unless it must fetch its own state.
 */
export interface InlineUserBadgeContext {
  userId: string;
  emojiId?: string | null;
  summary: ProfileSummary | null;
  featuredTrophy: Trophy | null;
  isThreadOpener?: boolean;
  emojiClassName?: string;
  emojiSizeClassName?: string;
  badgeSizeClassName?: string;
  hideFeatured?: boolean;
  onFeaturedClick?: () => void;
}

export interface InlineUserBadgeDefinition {
  id: string;
  render: (ctx: InlineUserBadgeContext) => ReactNode;
}

const FeaturedInlineBadge = ({
  trophy,
  sizeClassName,
  onClick,
}: {
  trophy: Trophy;
  sizeClassName?: string;
  onClick?: () => void;
}) => {
  const { t } = useTranslation();
  const title = trophyName(t, trophy);
  const label = badgeSearchText(t, trophy);
  const face = (
    <BadgeFace
      trophy={trophy}
      flat
      className={cn(sizeClassName ?? "h-[1em] w-[1em]", "shrink-0")}
    />
  );
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={title}
        aria-label={label}
        data-testid="featured-badge"
        data-featured-badge="true"
        className="inline-flex shrink-0 items-center justify-center rounded-md transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        {face}
      </button>
    );
  }
  return (
    <span
      title={title}
      aria-label={label}
      role="img"
      data-testid="featured-badge"
      data-featured-badge="true"
      className="inline-flex shrink-0 items-center justify-center"
    >
      {face}
    </span>
  );
};

/** The ordered list of inline badges. `admin` must stay the final entry. */
export const INLINE_USER_BADGES: InlineUserBadgeDefinition[] = [
  {
    id: "nickname-emoji",
    render: ({ emojiId, emojiClassName, emojiSizeClassName }) =>
      emojiId ? (
        <NicknameEmoji
          emojiId={emojiId}
          className={emojiClassName}
          sizeClassName={emojiSizeClassName ?? (emojiClassName ? undefined : "h-[1em] w-auto")}
        />
      ) : null,
  },
  {
    id: "featured-badge",
    render: ({ featuredTrophy, hideFeatured, badgeSizeClassName, onFeaturedClick }) =>
      featuredTrophy && !hideFeatured ? (
        <FeaturedInlineBadge
          trophy={featuredTrophy}
          sizeClassName={badgeSizeClassName}
          onClick={onFeaturedClick}
        />
      ) : null,
  },
  {
    id: "thread-opener",
    render: ({ isThreadOpener }) =>
      isThreadOpener ? (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="px-1.5 py-0.5 text-[10px] font-bold bg-primary text-primary-foreground rounded cursor-help">
                TO
              </span>
            </TooltipTrigger>
            <TooltipContent>
              <p>открыватель записи:D</p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ) : null,
  },
  {
    id: "bot",
    render: ({ summary, badgeSizeClassName }) =>
      summary?.is_bot ? (
        <BotBadge iconClassName={badgeSizeClassName ?? "h-[1em] w-[1em]"} />
      ) : null,
  },
  {
    id: "admin",
    render: ({ userId, badgeSizeClassName }) => (
      // Same square size as the nickname emoji / featured badge — the admin
      // mark is just another badge, never a visually larger one.
      <AdminBadge userId={userId} iconClassName={badgeSizeClassName ?? "h-[1em] w-[1em]"} />
    ),
  },
];

const useProfileSummaryForBadges = (userId: string): ProfileSummary | null => {
  const [summary, setSummary] = useState<ProfileSummary | null>(() =>
    userId ? getCachedProfileSummary(userId) : null,
  );

  useEffect(() => {
    if (!userId) {
      setSummary(null);
      return;
    }
    let alive = true;
    const sync = () => {
      if (!alive) return;
      setSummary(getCachedProfileSummary(userId));
    };
    sync();
    if (!getCachedProfileSummary(userId)) {
      void requestProfileSummary(userId)
        .then((value) => {
          if (alive) setSummary(value);
        })
        .catch(() => {});
    }
    const unsubscribe = subscribeProfileSummaries(sync);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [userId]);

  return summary;
};

/**
 * Activity Pass level circle shown LEFT of the nickname everywhere. Styled in
 * the nickname's own colour (username_css `color`, or inherited currentColor),
 * sized in `em` so it scales with the surrounding nickname. Renders nothing
 * until the user has earned level 1 in the live season.
 */
export function UserLevelBadge({
  userId,
  nicknameStyle,
  className,
  sizeClassName,
}: {
  userId: string;
  /** The nickname's own parsed username_css style (colour or gradient). */
  nicknameStyle?: CSSProperties;
  className?: string;
  sizeClassName?: string;
}) {
  const { t } = useTranslation();
  const summary = useProfileSummaryForBadges(userId);
  const [open, setOpen] = useState(false);
  const [tipPos, setTipPos] = useState<{ left: number; top: number; placed: boolean } | null>(null);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  const level = summary?.pass_level ?? 0;
  const levelXP = summary?.pass_level_xp ?? 0;
  const span = summary?.pass_level_span ?? 0;
  const tooltipText =
    span > 0
      ? t("pass.tooltip", { level, xp: levelXP, span })
      : t("pass.tooltipMaxed", { level });

  const showTip = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setTipPos({ left: rect.left + rect.width / 2, top: rect.top - 8, placed: false });
    setOpen(true);
  }, []);
  const hideTip = useCallback(() => setOpen(false), []);

  // After the tooltip mounts, clamp it inside the viewport and flip it below
  // the badge when there is no room above (e.g. a header at the very top).
  useLayoutEffect(() => {
    if (!open || !tipRef.current || !anchorRef.current) return;
    const anchor = anchorRef.current.getBoundingClientRect();
    const tip = tipRef.current.getBoundingClientRect();
    const left = Math.min(
      window.innerWidth - tip.width - 8,
      Math.max(8, anchor.left + anchor.width / 2 - tip.width / 2),
    );
    let top = anchor.top - tip.height - 8;
    if (top < 8) top = anchor.bottom + 8;
    setTipPos((prev) =>
      prev && prev.placed && Math.abs(prev.left - left) < 0.5 && Math.abs(prev.top - top) < 0.5
        ? prev
        : { left, top, placed: true },
    );
  }, [open, tipPos, tooltipText]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (event: PointerEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDocDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hideTip, true);
    window.addEventListener("resize", hideTip);
    return () => {
      document.removeEventListener("pointerdown", onDocDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hideTip, true);
      window.removeEventListener("resize", hideTip);
    };
  }, [open, hideTip]);

  if (!userId || level <= 0) return null;

  // Nicknames are often a gradient (background-clip: text + transparent fill),
  // so a plain `color` would be invisible: a gradient nickname paints the
  // circle with the same gradient and a white number, otherwise the circle
  // wears the nickname colour (or the foreground colour when no CSS is set).
  const bgImage = typeof nicknameStyle?.backgroundImage === "string" ? nicknameStyle.backgroundImage : "";
  const isGradient = /gradient\(/i.test(bgImage);
  const flatColor =
    typeof nicknameStyle?.color === "string" && nicknameStyle.color !== "transparent"
      ? nicknameStyle.color
      : undefined;
  const circleStyle: CSSProperties = isGradient
    ? {
        backgroundImage: bgImage,
        color: "#ffffff",
        borderColor: "transparent",
        WebkitTextFillColor: "currentColor",
        textShadow: "0 1px 2px rgba(0,0,0,0.35)",
      }
    : {
        color: flatColor ?? "var(--foreground)",
        WebkitTextFillColor: "currentColor",
        backgroundColor: `color-mix(in srgb, ${flatColor ?? "var(--foreground)"} 14%, transparent)`,
      };

  return (
    <>
      <span
        ref={anchorRef}
        role="button"
        tabIndex={0}
        aria-label={tooltipText}
        aria-expanded={open}
        data-testid="pass-level-badge"
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") showTip();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") hideTip();
        }}
        onFocus={showTip}
        onBlur={hideTip}
        onClick={(event) => {
          // The badge often sits inside a profile Link: tapping it must show
          // the tooltip instead of navigating away.
          event.preventDefault();
          event.stopPropagation();
          if (open) hideTip();
          else showTip();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            if (open) hideTip();
            else showTip();
          }
        }}
        className={cn(
          "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full border-[1.5px] border-current font-extrabold leading-none tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
          sizeClassName ?? "h-[1.25em] w-[1.25em] text-[0.68em]",
          className,
        )}
        style={circleStyle}
      >
        {level}
      </span>
      {open &&
        tipPos &&
        typeof document !== "undefined" &&
        createPortal(
          <span
            ref={tipRef}
            role="tooltip"
            style={{
              position: "fixed",
              left: tipPos.left,
              top: tipPos.top,
              transform: tipPos.placed ? undefined : "translate(-50%, -100%)",
              zIndex: 9999,
            }}
            className="pointer-events-none whitespace-nowrap rounded-lg border border-border/60 bg-popover px-2.5 py-1 text-[11px] font-medium leading-none text-popover-foreground shadow-lg"
          >
            {tooltipText}
          </span>,
          document.body,
        )}
    </>
  );
}

export interface UserInlineBadgesProps {
  userId: string;
  emojiId?: string | null;
  /** Wrapper class; pass "contents" to let the parent flex row space children. */
  className?: string;
  /** Square size for every badge (nickname emoji, featured badge, admin mark). */
  sizeClassName?: string;
  emojiClassName?: string;
  emojiSizeClassName?: string;
  badgeSizeClassName?: string;
  /** Overrides the summary-resolved featured badge (e.g. full trophy from the wall). */
  featuredTrophy?: Trophy | null;
  hideFeatured?: boolean;
  onFeaturedClick?: () => void;
  isThreadOpener?: boolean;
}

export const UserInlineBadges = ({
  userId,
  emojiId,
  className,
  sizeClassName,
  emojiClassName,
  emojiSizeClassName,
  badgeSizeClassName,
  featuredTrophy: featuredTrophyOverride,
  hideFeatured,
  onFeaturedClick,
  isThreadOpener,
}: UserInlineBadgesProps) => {
  const summary = useProfileSummaryForBadges(userId);
  const resolvedEmojiId = emojiId !== undefined ? emojiId : summary?.nickname_emoji_id ?? null;
  const featuredTrophy = useMemo(() => {
    if (featuredTrophyOverride !== undefined) return featuredTrophyOverride;
    if (!summary?.featured_badge) return null;
    return featuredBadgeToTrophy(summary.featured_badge);
  }, [featuredTrophyOverride, summary?.featured_badge]);

  const ctx: InlineUserBadgeContext = {
    userId,
    emojiId: resolvedEmojiId,
    summary,
    featuredTrophy,
    isThreadOpener,
    emojiClassName,
    emojiSizeClassName: emojiSizeClassName ?? sizeClassName,
    badgeSizeClassName: badgeSizeClassName ?? sizeClassName,
    hideFeatured,
    onFeaturedClick,
  };

  return (
    <span
      className={className ?? "inline-flex min-w-0 items-center gap-1"}
      data-testid="user-inline-badges"
    >
      {INLINE_USER_BADGES.map((badge) => (
        <Fragment key={badge.id}>{badge.render(ctx)}</Fragment>
      ))}
    </span>
  );
};
