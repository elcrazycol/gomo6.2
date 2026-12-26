import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { ArrowBigUp, MessageCircle } from "lucide-react";

import { UserAvatar } from "@/components/UserAvatar";
import { UserBadge } from "@/components/UserBadge";
import { FavoriteButton } from "@/components/FavoriteButton";
import { formatShortRelativeTime } from "@/utils/relativeTimeShort";
import { toFeedThread, type ThreadApiRow } from "@/utils/threadFeedItem";
import { entityParam } from "@/utils/entityUrl";
import { threadDisplayLabel } from "@/utils/threadDisplay";
import { cn } from "@/lib/utils";

/** Latest reply of a thread (right column + hover preview). */
export interface ThreadLastPost {
  user_id: string | null;
  username: string | null;
  avatar_url?: string | null;
  created_at: string;
}

const PREVIEW_WIDTH = 340;
const PREVIEW_DELAY_MS = 200;
const PREVIEW_MARGIN = 12;
/** Gap between the card and the row it is anchored to. */
const PREVIEW_GAP = 8;
/**
 * Card height assumed for the very first paint, before the real card has been
 * measured (see ThreadHoverPreview). Only ever used for one frame.
 */
const PREVIEW_FALLBACK_HEIGHT = 240;

/**
 * Where the floating preview goes: above the row when the card fits there,
 * otherwise below it.
 *
 * `cardHeight` is the card's MEASURED height. Anchoring the decision on the real
 * height is what lets a short card open upward even when its row sits close to
 * the top of the viewport — a fixed estimate (the old 240px) was too pessimistic
 * and dropped the panel down while there was clearly room above.
 */
const placePreview = (
  rect: DOMRect,
  cardHeight: number,
): { top: number | null; bottom: number | null } => {
  if (rect.top >= cardHeight + PREVIEW_MARGIN) {
    // Anchor by `bottom` (not `top`) so the card stays glued just above the
    // row's top edge whatever its height is.
    return { top: null, bottom: window.innerHeight - rect.top + PREVIEW_GAP };
  }
  return {
    top: Math.min(rect.bottom + PREVIEW_GAP, window.innerHeight - cardHeight - PREVIEW_MARGIN),
    bottom: null,
  };
};

const threadPath = (row: ThreadApiRow): string => {
  const slug = row.boards?.slug || "";
  const prefix = row.boards?.is_gomosub ? "/g" : "";
  return slug ? `${prefix}/${slug}/thread/${entityParam(row)}` : `/thread/${entityParam(row)}`;
};

interface CompactThreadListProps {
  rows: ThreadApiRow[];
  votes?: Map<string, { voteScore: number; myVote: number }>;
  /** threadId → latest reply, when the thread has any. */
  lastPosts?: Map<string, ThreadLastPost>;
  currentUserId: string | null;
  /**
   * Extra per-row controls rendered as a trailing column, right of the last
   * poster — hidden until the row is hovered/focused (always on for touch), the
   * same affordance as the bookmark slot. Used by the profile's «Закреплённые
   * темы» block for its «три точки» menu (issue #518).
   */
  renderRowActions?: (row: ThreadApiRow) => ReactNode;
  /**
   * Hide the trailing last-poster column (author + avatar + activity time).
   * The profile's pinned block shows only the thread's own meta line, so the
   * whole right column goes away.
   */
  hideLastPoster?: boolean;
  /** Hide the per-row bookmark button (it lives inside the last-poster column). */
  hideBookmark?: boolean;
  /**
   * Root container classes. Defaults to the tag-page surface (translucent
   * `bg-surface/40`); the profile passes its own panel classes so the rows sit
   * on the same opaque surface as the rest of the page.
   */
  containerClassName?: string;
}

/**
 * Dense forum-style thread list: one line per topic with author/date/replies/
 * score on the left and the last poster + activity time on the right. Hovering
 * a row (desktop) pops a mini preview of the first post. This is the «компактно»
 * variant of the tag list; the card variant stays in TagFeed.
 */
export const CompactThreadList = ({
  rows,
  votes,
  lastPosts,
  currentUserId,
  renderRowActions,
  hideLastPoster,
  hideBookmark,
  containerClassName,
}: CompactThreadListProps) => {
  const [preview, setPreview] = useState<{
    row: ThreadApiRow;
    rect: DOMRect;
  } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const showPreview = useCallback(
    (row: ThreadApiRow, el: HTMLElement) => {
      clearTimer();
      timerRef.current = setTimeout(() => {
        setPreview({ row, rect: el.getBoundingClientRect() });
      }, PREVIEW_DELAY_MS);
    },
    [clearTimer],
  );

  const hidePreview = useCallback(() => {
    clearTimer();
    setPreview(null);
  }, [clearTimer]);

  // Hover preview is mouse-only: on touch devices (@media hover:none — iOS,
  // Android) a tap lands the pointer and fires mouseenter, popping the
  // floating preview over the tapped thread. Touch simply navigates.
  const [canHover] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(hover: hover)").matches,
  );

  useEffect(() => clearTimer, [clearTimer]);

  return (
    <>
      <div
        className={cn(
          "overflow-hidden",
          containerClassName ?? "rounded-[var(--card-radius)] border border-border/60 bg-surface/40",
        )}
      >
        {rows.map((row) => {
          const thread = toFeedThread(row);
          const vote = votes?.get(thread.id);
          const last = lastPosts?.get(thread.id);
          const lastAt = last?.created_at || thread.created_at;
          const lastUserId = last ? last.user_id : thread.user_id;
          const lastUsername = last?.username || thread.profiles?.username || "Аноним";
          const lastAvatar = last ? last.avatar_url : thread.profiles?.avatar_url;
          const label = threadDisplayLabel(thread);

          return (
            <div
              key={thread.id}
              // Hover preview only on hover-capable pointers: a touch tap
              // fires mouseenter and would hang the preview in place.
              {...(canHover && {
                onMouseEnter: (event: React.MouseEvent<HTMLElement>) => showPreview(row, event.currentTarget),
                onMouseLeave: hidePreview,
                onFocus: (event: React.FocusEvent<HTMLElement>) => showPreview(row, event.currentTarget),
                onBlur: hidePreview,
              })}
              className="group relative flex items-start gap-3 border-b border-border/50 px-3 py-3 transition-colors last:border-b-0 hover:bg-muted/40 focus-within:bg-muted/40 sm:px-4"
            >
              {/* Stretched link: the row opens the thread. The author links in
                  the content sit above it, so a nickname click goes to the
                  profile — an <a> nested in an <a> would be invalid. */}
              <Link
                to={threadPath(row)}
                aria-label={label || "Открыть тему"}
                className="absolute inset-0 z-0 focus-visible:outline-none"
              />

              <div className="pointer-events-none relative z-10 min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <h3 className="truncate text-[15px] font-semibold leading-6 text-foreground transition-colors group-hover:text-primary">
                    {label}
                  </h3>
                </div>

                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-muted-foreground">
                  <UserBadge
                    userId={thread.user_id}
                    userPublicId={thread.user_public_id}
                    username={thread.profiles?.username || "Аноним"}
                    displayName={thread.profiles?.display_name}
                    emojiId={thread.profiles?.nickname_emoji_id}
                    isAnonymous={thread.profiles?.is_anonymous}
                    className="pointer-events-auto max-w-[12rem] text-foreground"
                  />
                  <span aria-hidden="true">·</span>
                  <time dateTime={thread.created_at}>
                    {formatShortRelativeTime(thread.created_at)}
                  </time>
                  <span className="inline-flex items-center gap-1" title="Ответы">
                    <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    {thread.post_count}
                  </span>
                  <span className="inline-flex items-center gap-1" title="Рейтинг">
                    <ArrowBigUp className="h-3.5 w-3.5" aria-hidden="true" />
                    {vote?.voteScore ?? 0}
                  </span>
                </div>
              </div>

              {!hideLastPoster && (
                <div className="relative z-10 hidden w-[230px] shrink-0 items-center justify-end gap-2 text-right sm:flex">
                  {/* Bookmark: a reserved slot that fades in on hover, like the
                      feed card's corner action — no layout shift, and always on
                      for touch devices. */}
                  {currentUserId && !hideBookmark && (
                    <div className="pointer-events-none self-end translate-y-3 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100 motion-reduce:transition-none">
                      <FavoriteButton itemType="thread" itemId={thread.id} />
                    </div>
                  )}
                  <div className="pointer-events-none min-w-0">
                    <UserBadge
                      userId={lastUserId}
                      username={lastUsername}
                      displayName={last ? undefined : thread.profiles?.display_name}
                      emojiId={last ? undefined : thread.profiles?.nickname_emoji_id}
                      isAnonymous={last ? false : thread.profiles?.is_anonymous}
                      className="pointer-events-auto block max-w-full overflow-hidden text-foreground"
                    />
                    <time
                      dateTime={lastAt}
                      className="block text-[12px] text-muted-foreground"
                    >
                      {formatShortRelativeTime(lastAt)}
                    </time>
                  </div>
                  <UserAvatar
                    src={lastAvatar}
                    userId={last ? undefined : thread.user_id}
                    className="h-8 w-8 shrink-0"
                    alt={lastUsername}
                  />
                </div>
              )}

              {/* Trailing per-row controls (e.g. the pinned-thread menu). Kept
                  as its own column so it sits at the far right on every
                  viewport — the last-poster column above is sm+ only. */}
              {renderRowActions && (
                <div className="pointer-events-none relative z-20 flex shrink-0 items-center self-center opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100 motion-reduce:transition-none">
                  {renderRowActions(row)}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {preview && (
        // eslint-disable-next-line @typescript-eslint/no-use-before-define -- hoisted renderer, defined below for readability
        <ThreadHoverPreview row={preview.row} rect={preview.rect} />
      )}
    </>
  );
};

/** Floating mini preview of a thread's first post, anchored to its row. */
const ThreadHoverPreview = ({
  row,
  rect,
}: {
  row: ThreadApiRow;
  rect: DOMRect;
}) => {
  const thread = toFeedThread(row);
  const content = (thread.content || "").trim();
  const label = threadDisplayLabel(thread);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState(() => placePreview(rect, PREVIEW_FALLBACK_HEIGHT));

  // Measure the real card and re-place it before the browser paints: the
  // fallback estimate above is deliberately pessimistic and would otherwise
  // push a short preview below a row that has plenty of room above it.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    setPlacement(placePreview(rect, card.getBoundingClientRect().height));
  }, [rect, row]);

  const left = Math.min(
    Math.max(PREVIEW_MARGIN, rect.left),
    Math.max(PREVIEW_MARGIN, window.innerWidth - PREVIEW_WIDTH - PREVIEW_MARGIN),
  );

  return createPortal(
    <div
      role="tooltip"
      style={{
        left,
        width: PREVIEW_WIDTH,
        ...(placement.top != null ? { top: placement.top } : { bottom: placement.bottom ?? 0 }),
      }}
      className="pointer-events-none fixed z-50 animate-in fade-in-0 zoom-in-95 duration-150 motion-reduce:animate-none"
    >
      <div ref={cardRef} className="rounded-[var(--card-radius)] border border-border/70 bg-card p-3.5 shadow-xl shadow-black/20">
        <div className="flex items-start gap-3">
          <UserAvatar
            src={thread.profiles?.avatar_url}
            userId={thread.user_id}
            className="h-9 w-9 shrink-0"
            alt={thread.profiles?.username || "Аноним"}
          />
          <div className="min-w-0">
            <div className="truncate text-[15px] font-semibold leading-5 text-foreground">
              {label}
            </div>
            <div className="mt-1 text-[12px] text-muted-foreground">
              <span className="text-foreground/75">{thread.profiles?.username || "Аноним"}</span>
              {", "}
              {formatShortRelativeTime(thread.created_at)}
            </div>
          </div>
        </div>

        {content && (
          <>
            <div className="my-3 h-px bg-border/60" />
            <p className="line-clamp-4 whitespace-pre-wrap break-words text-[13px] leading-5 text-foreground/90">
              {content}
            </p>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
};
