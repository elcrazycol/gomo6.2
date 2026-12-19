import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AdminBadge } from "./AdminBadge";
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
