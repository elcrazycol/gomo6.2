import { forwardRef, useCallback, useEffect, useImperativeHandle, useState } from "react";
import { Loader2, User } from "lucide-react";
import { UserAvatar } from "@/components/UserAvatar";
import type { SuggestionKeyDownProps } from "@tiptap/suggestion";
import type { ProfileSearchResult } from "@/utils/searchProfiles";

export interface MentionListHandle {
  onKeyDown: (props: SuggestionKeyDownProps) => boolean;
}

interface MentionListProps {
  items: ProfileSearchResult[];
  command: (item: ProfileSearchResult) => void;
  query: string;
  loading?: boolean;
}

export const MentionList = forwardRef<MentionListHandle, MentionListProps>(
  ({ items, command, query, loading = false }, ref) => {
    const [selectedIndex, setSelectedIndex] = useState(0);

    useEffect(() => {
      setSelectedIndex(0);
    }, [items]);

    const selectItem = useCallback(
      (index: number) => {
        const item = items[index];
        if (item) command(item);
      },
      [items, command]
    );

    useImperativeHandle(
      ref,
      () => ({
        onKeyDown: ({ event }) => {
          if (event.key === "ArrowUp") {
            if (items.length === 0) return true;
            event.preventDefault();
            setSelectedIndex((prev) => (prev + items.length - 1) % items.length);
            return true;
          }
          if (event.key === "ArrowDown") {
            if (items.length === 0) return true;
            event.preventDefault();
            setSelectedIndex((prev) => (prev + 1) % items.length);
            return true;
          }
          if (event.key === "Enter") {
            if (items.length === 0) return true;
            event.preventDefault();
            selectItem(selectedIndex);
            return true;
          }
          // Escape is handled by the suggestion plugin itself
          return false;
        },
      }),
      [items, selectedIndex, selectItem]
    );

    if (loading && items.length === 0) {
      return (
        <div data-mention-menu="true" className="flex items-center gap-2 px-3 py-2.5 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Поиск...
        </div>
      );
    }

    const handle = query.trim().replace(/^@+/, "");

    return (
      <div data-mention-menu="true" className="py-1.5">
        <div className="mb-1 px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {handle ? `Упоминание @${handle}` : "Кого упомянуть"}
        </div>
        {items.length === 0 ? (
          <div className="px-3 py-2 text-sm text-muted-foreground">
            {loading ? "Поиск..." : "Никого не нашли"}
          </div>
        ) : (
          items.map((user, index) => (
            <button
              key={user.id}
              type="button"
              data-mention-item={user.username}
              className={`mx-1 flex w-[calc(100%-8px)] items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors ${
                index === selectedIndex ? "bg-muted" : "hover:bg-muted/60"
              }`}
              onMouseDown={(event) => {
                // Keep the editor selection/focus so the click below still
                // lands with the caret at the @query range.
                event.preventDefault();
              }}
              onClick={() => selectItem(index)}
              onMouseEnter={() => setSelectedIndex(index)}
            >
              {user.avatar_url ? (
                <UserAvatar
                  src={user.avatar_url}
                  userId={user.id}
                  alt={user.username}
                  className="h-7 w-7 shrink-0"
                />
              ) : (
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <User className="h-3.5 w-3.5" />
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-1.5">
                  <span className="truncate text-sm font-medium text-foreground">@{user.username}</span>
                  {user.public_id != null && (
                    <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                      №{user.public_id}
                    </span>
                  )}
                </span>
                {user.display_name && user.display_name !== user.username && (
                  <span className="block truncate text-xs text-muted-foreground">{user.display_name}</span>
                )}
              </span>
            </button>
          ))
        )}
      </div>
    );
  }
);

MentionList.displayName = "MentionList";
