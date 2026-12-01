import type { MouseEvent } from "react";
import { FileText, Hash, MessageSquare, Sparkles, StickyNote, X } from "lucide-react";
import { NavigationLink } from "@/components/NavigationLink";
import { UserAvatar } from "@/components/UserAvatar";
import { HighlightText } from "@/components/search/HighlightText";
import type { RecentEntityKind, RecentSearchEntity } from "@/utils/searchHistory";

export interface SearchResultRowProps {
  item: Omit<RecentSearchEntity, "key" | "visitedAt"> & { key?: string };
  query?: string;
  onSelect?: (item: Omit<RecentSearchEntity, "key" | "visitedAt">) => void;
  onRemove?: () => void;
  removeLabel?: string;
  active?: boolean;
  testId?: string;
}

function KindAvatar({
  kind,
  id,
  title,
  avatarUrl,
  userId,
  isGomosub,
}: {
  kind: RecentEntityKind;
  id: string;
  title: string;
  avatarUrl?: string | null;
  userId?: string | null;
  isGomosub?: boolean | null;
}) {
  if (kind === "user" || kind === "post") {
    return (
      <UserAvatar
        src={avatarUrl}
        userId={userId || id}
        alt={title}
        className="h-11 w-11 shrink-0 text-sm"
      />
    );
  }

  if (kind === "board") {
    if (avatarUrl) {
      return (
        <UserAvatar
          src={avatarUrl}
          userId={id}
          alt={title}
          className="h-11 w-11 shrink-0 text-sm"
        />
      );
    }
    return (
      <span className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary ring-1 ring-inset ring-primary/25">
        {isGomosub ? <Sparkles className="h-5 w-5" /> : <Hash className="h-5 w-5" />}
      </span>
    );
  }

  if (kind === "thread") {
    return (
      <span className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary ring-1 ring-inset ring-primary/20">
        <FileText className="h-5 w-5" />
      </span>
    );
  }

  if (kind === "wall_post") {
    if (avatarUrl || userId) {
      return (
        <UserAvatar
          src={avatarUrl}
          userId={userId || id}
          alt={title}
          className="h-11 w-11 shrink-0 text-sm"
        />
      );
    }
    return (
      <span className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary ring-1 ring-inset ring-primary/20">
        <StickyNote className="h-5 w-5" />
      </span>
    );
  }

  return (
    <span className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary ring-1 ring-inset ring-primary/20">
      <MessageSquare className="h-5 w-5" />
    </span>
  );
}

/**
 * Splits a subtitle like "@durov_russia · 971 161 подписчик" into the handle
 * token and the rest so the handle renders with Telegram's accent highlight.
 */
function renderSubtitle(subtitle: string, query: string) {
  const trimmed = subtitle.trim();
  if (!trimmed) return null;

  const handleMatch = trimmed.match(/^(@[\w.-]+|g\/[\w.-]+|\/[\w.-]+)(.*)$/);
  if (handleMatch) {
    const [, handleToken, rest] = handleMatch;
    return (
      <>
        <span className="text-primary/90 font-medium">
          <HighlightText
            text={handleToken}
            query={query}
            className="rounded-sm bg-primary/20 px-0.5 text-primary font-semibold"
          />
        </span>
        {rest ? (
          <span className="text-muted-foreground">
            <HighlightText
              text={rest}
              query={query}
              className="rounded-sm bg-primary/20 px-0.5 text-foreground"
            />
          </span>
        ) : null}
      </>
    );
  }

  return (
    <HighlightText
      text={trimmed}
      query={query}
      className="rounded-sm bg-primary/20 px-0.5 text-foreground"
    />
  );
}

/**
 * Single Telegram-style search result row: 44px circular avatar/icon on the
 * left, bold primary title + subtle secondary metadata line on the right,
 * and an optional trailing dismiss button for recent history rows.
 */
export function SearchResultRow({
  item,
  query = "",
  onSelect,
  onRemove,
  removeLabel = "Удалить из недавних",
  active = false,
  testId,
}: SearchResultRowProps) {
  const handleRemove = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    onRemove?.();
  };

  return (
    <div
      className={`group relative flex items-center transition-colors ${
        active ? "bg-primary/10" : "hover:bg-muted/45 active:bg-muted/65"
      }`}
    >
      <NavigationLink
        to={item.href}
        data-testid={testId}
        onClick={() => onSelect?.(item)}
        className="flex flex-1 min-w-0 items-center gap-3.5 px-4 py-2.5 focus-visible:outline-none focus-visible:bg-primary/10"
      >
        <KindAvatar
          kind={item.kind}
          id={item.id}
          title={item.title}
          avatarUrl={item.avatarUrl}
          userId={item.userId}
          isGomosub={item.isGomosub}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold leading-tight text-foreground">
            <HighlightText
              text={item.title}
              query={query}
              className="rounded-sm bg-primary/20 px-0.5 text-primary font-semibold"
            />
          </div>
          {item.subtitle && (
            <div className="mt-0.5 truncate text-[13px] leading-snug text-muted-foreground">
              {renderSubtitle(item.subtitle, query)}
            </div>
          )}
        </div>
      </NavigationLink>

      {onRemove && (
        <button
          type="button"
          onClick={handleRemove}
          aria-label={removeLabel}
          className="mr-2 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground/70 transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

/**
 * Horizontal 56px quick-peer avatar circle shown at the top of the empty
 * search state (Telegram Screenshot 2).
 */
export function SearchQuickPeerCircle({
  item,
  onSelect,
}: {
  item: RecentSearchEntity;
  onSelect?: (item: RecentSearchEntity) => void;
}) {
  const rawCaption = item.title || item.handle || item.subtitle;
  const caption = rawCaption.replace(/^@/, "");
  return (
    <NavigationLink
      to={item.href}
      onClick={() => onSelect?.(item)}
      className="group flex w-[68px] shrink-0 flex-col items-center gap-1.5 rounded-xl py-1 text-center transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="relative h-14 w-14 overflow-hidden rounded-full ring-1 ring-border/50 transition-shadow group-hover:ring-primary/50">
        {item.kind === "board" && !item.avatarUrl ? (
          <span className="flex h-full w-full items-center justify-center bg-primary/15 text-primary">
            {item.isGomosub ? <Sparkles className="h-6 w-6" /> : <Hash className="h-6 w-6" />}
          </span>
        ) : (
          <UserAvatar
            src={item.avatarUrl}
            userId={item.userId || item.id}
            alt={caption}
            className="h-14 w-14 text-base"
          />
        )}
      </div>
      <span className="w-full truncate px-0.5 text-[12px] font-medium leading-tight text-foreground/90">
        {caption}
      </span>
    </NavigationLink>
  );
}

/**
 * Telegram-style section divider bar ("Недавние / Очистить все",
 * "Глобальный поиск / Показать больше").
 */
export function SearchSectionBar({
  title,
  actionLabel,
  onAction,
  actionTestId,
}: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  actionTestId?: string;
}) {
  return (
    <div className="flex items-center justify-between bg-muted/45 px-4 py-1.5 text-[12px] font-semibold tracking-tight text-muted-foreground border-y border-border/35">
      <span>{title}</span>
      {actionLabel && onAction ? (
        <button
          type="button"
          onClick={onAction}
          data-testid={actionTestId}
          className="rounded px-1.5 py-0.5 text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}
