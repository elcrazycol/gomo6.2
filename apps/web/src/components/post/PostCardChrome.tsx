import {
  createContext,
  forwardRef,
  useContext,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import { Eye, EyeOff, Pin } from "lucide-react";

import { Card, CardContent } from "@/components/ui/card";
import { UserAvatar } from "@/components/UserAvatar";
import { UserBadge } from "@/components/UserBadge";
import { cn } from "@/lib/utils";
import { isInteractiveTarget } from "@/utils/wallNormalizers";
import { safeDate } from "@/utils/safeDate";
import { formatShortRelativeTime } from "@/utils/relativeTimeShort";
import { useDateLocale, getIntlLanguage } from "@/i18n/dateLocale";
import { useTranslation } from "react-i18next";
import { profileUrl } from "@/utils/entityUrl";

/**
 * Shared chrome for every post card (feed, profile wall, g-sub board, topics).
 *
 * Two surfaces, one language:
 *
 *  - `row` — the stream surface. Posts sit in ONE panel and are separated by a
 *    hairline, like a single continuous feed rather than a stack of floating
 *    boxes. This is what the feed, sections, profile and favourites use.
 *  - `card` — the stand-alone surface, for places that render a post outside a
 *    list (embedded quotes, previews, skeletons without a stream parent).
 *
 * The post itself carries the identity: a two-line header (author + time, then
 * the source it came from), a title that reads like a headline and a quiet row
 * of actions. Nothing else is drawn around it.
 */

type PostSurface = "card" | "row";

const PostSurfaceContext = createContext<PostSurface>("card");

/**
 * The stream container: one surface, hairline dividers, no gaps.
 *
 * Dividers come from the parent so a post never has to know whether it is the
 * first or the last row. Children must be block-level (the cards are).
 */
export const PostStream = ({
  children,
  className,
  bleed = true,
}: {
  children: ReactNode;
  className?: string;
  /** On phones the stream runs edge to edge; from `sm` up it is a panel again. */
  bleed?: boolean;
}) => (
  <PostSurfaceContext.Provider value="row">
    <div
      data-testid="post-stream"
      className={cn(
        "divide-y divide-border/45 overflow-clip bg-surface",
        bleed
          ? "-mx-4 border-y border-border/45 sm:mx-0 sm:rounded-[var(--card-radius)] sm:border sm:border-border/60"
          : "rounded-[var(--card-radius)] border border-border/60",
        className,
      )}
    >
      {children}
    </div>
  </PostSurfaceContext.Provider>
);

/**
 * Base geometry shared by both surfaces.
 *
 * NOTE: do NOT put `content-visibility: auto` (or contain-intrinsic-size) on
 * post cards. Off-screen cards are skipped by that optimization, and after a
 * re-render / fast scroll Chromium can leave them painted as blank placeholder
 * boxes — posts visibly disappear from the feed until a full reload. Card
 * height is cheap; correctness wins.
 */
const POST_CARD_BASE = "relative overflow-clip";

/** Stand-alone card surface (kept exported for the perf guard test). */
export const POST_CARD_CLASS = cn(
  POST_CARD_BASE,
  "rounded-[var(--card-radius)] border border-border/60 bg-surface transition-colors hover:border-border/80",
);

interface PostCardShellProps {
  children: ReactNode;
  /**
   * When provided the whole card becomes a click target (and Enter/Space
   * activate it); clicks on links/buttons inside are left alone.
   */
  onOpen?: () => void;
  className?: string;
  contentClassName?: string;
  /** Accessible name for the clickable card. */
  ariaLabel?: string;
}

export const PostCardShell = forwardRef<HTMLDivElement, PostCardShellProps>(
  ({ children, onOpen, className, contentClassName, ariaLabel }, ref) => {
    const surface = useContext(PostSurfaceContext);
    const interactive = Boolean(onOpen);

    const handleClick = (event: MouseEvent<HTMLDivElement>) => {
      if (!onOpen) return;
      if (isInteractiveTarget(event.target, event.currentTarget)) return;
      onOpen();
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      if (!onOpen) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onOpen();
      }
    };

    return (
      <Card
        ref={ref}
        className={cn(
          surface === "row"
            ? cn(
                POST_CARD_BASE,
                "rounded-none border-0 bg-transparent transition-colors hover:bg-foreground/[0.025] active:bg-foreground/[0.045]",
              )
            : POST_CARD_CLASS,
          "group/card",
          interactive &&
            "cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset",
          className,
        )}
        onClick={interactive ? handleClick : undefined}
        onKeyDown={interactive ? handleKeyDown : undefined}
        role={interactive ? "button" : undefined}
        tabIndex={interactive ? 0 : undefined}
        aria-label={ariaLabel}
      >
        <CardContent
          className={cn(
            "space-y-3",
            surface === "row"
              ? "px-4 pb-1.5 pt-3.5 sm:px-5 sm:pb-2 sm:pt-4"
              : "p-3 pb-2 sm:p-4 sm:pb-2.5",
            contentClassName,
          )}
        >
          {children}
        </CardContent>
      </Card>
    );
  },
);
PostCardShell.displayName = "PostCardShell";

/**
 * Source marker: which section, board or wall a post came from.
 *
 * It renders as a small label next to the author, under the identity line —
 * the readers' first question about a post in a mixed feed is "where is this
 * from?", and a bare icon answered it only on hover.
 */
interface PostSourceChipProps {
  icon: ReactNode;
  /** Visible text and accessible name. */
  label: string;
  /** When set the marker links to that route. */
  to?: string;
  className?: string;
}

export const PostSourceChip = ({ icon, label, to, className }: PostSourceChipProps) => {
  const classes = cn(
    "inline-flex min-w-0 max-w-full shrink items-center gap-1 rounded-[6px] bg-foreground/[0.055] px-1.5 py-1",
    "text-[11.5px] font-medium leading-none text-muted-foreground",
    "[&_svg]:h-3 [&_svg]:w-3",
    to && "transition-colors hover:bg-foreground/[0.1] hover:text-foreground",
    className,
  );
  const body = (
    <>
      {icon}
      <span className="truncate">{label}</span>
    </>
  );

  if (to) {
    return (
      <Link
        to={to}
        className={classes}
        title={label}
        aria-label={label}
        onClick={(event) => event.stopPropagation()}
      >
        {body}
      </Link>
    );
  }
  return (
    <span className={classes} title={label} aria-label={label}>
      {body}
    </span>
  );
};

interface PostCardHeaderProps {
  userId: string | null;
  /** Public number of the author, for /profile/<n> links. */
  userPublicId?: number | null;
  username?: string | null;
  displayName?: string | null;
  emojiId?: string | null;
  isAnonymous?: boolean | null;
  avatarUrl?: string | null;
  /** Profile route target; defaults to `userId`. */
  profileId?: string | null;
  createdAt: string;
  /** `compact` (default) renders "5м"/"2д"; `relative` renders "5 минут назад". */
  timeStyle?: "compact" | "relative";
  /** Hide the timestamp in the compact mobile layout. */
  hideTimestampOnCompactMobile?: boolean;
  /** Chips rendered on the meta line under the author (source, pinned, …). */
  chips?: ReactNode;
  /** Pinned marker rendered as a small pin left of the timestamp. */
  pinned?: boolean;
  /** Wall-owner moderation marker: hidden entry visible only to the owner. */
  hiddenByOwner?: boolean;
  /** Shown as tiny `Nv` next to the timestamp (opened post pages only). */
  viewsCount?: number | null;
  /** Trailing slot at the far right of the identity line (management menu, …). */
  trailing?: ReactNode;
}

/**
 * Card header: avatar on the left, then a two-line identity block —
 * author + time on top, source chips underneath. The old single wrapped row
 * broke into three ragged lines with a long nickname and pushed the source
 * marker into the far corner; two fixed lines read the same for every post.
 */
export const PostCardHeader = ({
  userId,
  userPublicId,
  username,
  displayName,
  emojiId,
  isAnonymous,
  avatarUrl,
  profileId,
  createdAt,
  timeStyle = "compact",
  hideTimestampOnCompactMobile = false,
  chips,
  pinned = false,
  hiddenByOwner = false,
  viewsCount,
  trailing,
}: PostCardHeaderProps) => {
  const dateLocale = useDateLocale();
  const { i18n } = useTranslation();
  const date = safeDate(createdAt);
  const name = displayName?.trim() || username || undefined;
  const timeClass = hideTimestampOnCompactMobile ? "compact-mobile-hide" : undefined;

  const avatar = (
    <UserAvatar
      src={isAnonymous ? null : avatarUrl}
      userId={isAnonymous ? null : userId}
      alt={name || ""}
      className="h-9 w-9"
    />
  );
  const linkId = profileId ?? userId;
  const avatarNode =
    isAnonymous || !linkId ? (
      <span className="flex shrink-0 items-center">{avatar}</span>
    ) : (
      <Link
        to={profileUrl({ id: linkId, public_id: userPublicId })}
        onClick={(event) => event.stopPropagation()}
        className="flex shrink-0 items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        {avatar}
      </Link>
    );

  const timeNode =
    timeStyle === "compact" ? (
      <time
        className={cn(
          "shrink-0 text-xs font-medium tabular-nums text-muted-foreground/80",
          timeClass,
        )}
        dateTime={date.toISOString()}
        title={date.toLocaleString(getIntlLanguage(i18n.language))}
      >
        {formatShortRelativeTime(date, i18n.language)}
      </time>
    ) : (
      <span className={cn("shrink-0 text-xs text-muted-foreground/80", timeClass)}>
        {formatShortRelativeTime(date, i18n.language)}
      </span>
    );

  return (
    <div className="flex items-start gap-2.5">
      {avatarNode}

      <div className="min-w-0 flex-1">
        {/* `flex` (not a plain block) so the badge is centred as a flex item —
            as an inline-flex inside a block it baseline-aligns against the line
            box and drifts below the avatar's centre. The source chip rides on
            the same line, pushed to the right, so the identity strip is one row
            instead of two. */}
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center">
            <UserBadge
              userId={userId}
              userPublicId={userPublicId}
              username={username || "Аноним"}
              displayName={displayName}
              emojiId={emojiId}
              isAnonymous={Boolean(isAnonymous)}
              disableLink={false}
              stopPropagationOnClick
            />
          </div>
          {chips}
          <span className="inline-flex shrink-0 items-baseline gap-1">
            {pinned && (
              <span
                title="Закреплено"
                aria-label="Закреплено"
                className="inline-flex shrink-0 self-center text-muted-foreground/80"
              >
                <Pin className="h-3 w-3" aria-hidden="true" />
              </span>
            )}
            {hiddenByOwner && (
              <span
                data-testid="wall-post-hidden-icon"
                title="Скрыта с вашей стены — видна только вам"
                aria-label="Скрыта с вашей стены"
                className="inline-flex shrink-0 self-center text-muted-foreground/70"
              >
                <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            )}
            {timeNode}
            {viewsCount != null && (
              <span
                title={`${viewsCount} просмотров`}
                className="inline-flex shrink-0 items-center gap-0.5 text-xs font-medium tabular-nums text-muted-foreground/45"
              >
                {viewsCount}
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            )}
          </span>
          {trailing}
        </div>
      </div>
    </div>
  );
};

/** Quiet row of actions shared by every post card. */
export const PostCardActions = ({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) => {
  const surface = useContext(PostSurfaceContext);
  return (
    <div
      data-testid="post-actions"
      className={cn(
        "flex flex-wrap items-center gap-1 px-2",
        surface === "card" && "border-t border-border/50 pt-2",
        className,
      )}
    >
      {children}
    </div>
  );
};

/**
 * Grouped header + title block for cards that carry a title.
 *
 * The title sits right under the author row; there is no rule under it any
 * more — a headline plus its body already read as one block, and the extra
 * hairline turned every post into a form.
 */
export const PostCardHeading = ({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) => <div className={cn("space-y-1.5", className)}>{children}</div>;
