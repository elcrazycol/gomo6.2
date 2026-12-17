import { forwardRef, useCallback, useEffect, useImperativeHandle, useState } from "react";
import type { SuggestionKeyDownProps } from "@tiptap/suggestion";
import type { TagSuggestionItem } from "./tagSuggestions";

export interface TagSuggestionListHandle {
  onKeyDown: (props: SuggestionKeyDownProps) => boolean;
}

interface TagSuggestionListProps {
  items: TagSuggestionItem[];
  command: (item: TagSuggestionItem) => void;
  query: string;
}

/**
 * Inline hashtag autocomplete shown while typing `#…` inside the post body.
 * Trusted dictionary tags are accent-coloured; an unknown word offers "создать"
 * (it becomes a grey pending tag after publishing), aliases show the trusted
 * tag that will replace them.
 */
export const TagSuggestionList = forwardRef<TagSuggestionListHandle, TagSuggestionListProps>(
  ({ items, command, query }, ref) => {
    const [selectedIndex, setSelectedIndex] = useState(0);

    useEffect(() => {
      setSelectedIndex(0);
    }, [items, query]);

    const selectItem = useCallback(
      (index: number) => {
        const item = items[index];
        if (item) command(item);
      },
      [items, command],
    );

    useImperativeHandle(
      ref,
      () => ({
        onKeyDown: ({ event }) => {
          if (items.length === 0) return false;
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setSelectedIndex((prev) => (prev + items.length - 1) % items.length);
            return true;
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setSelectedIndex((prev) => (prev + 1) % items.length);
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault();
            selectItem(selectedIndex);
            return true;
          }
          return false;
        },
      }),
      [items, selectedIndex, selectItem],
    );

    return (
      <div data-tag-menu="true" className="py-1.5">
        <div className="mb-1 px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Теги
        </div>
        {items.length === 0 ? (
          <div className="px-3 py-2 text-sm text-muted-foreground">
            {query ? "Ничего не найдено" : "Пока нет тегов"}
          </div>
        ) : (
          items.map((item, index) => {
            const isNew = item.kind === "new";
            const isAlias = item.kind === "alias";
            const label = isAlias ? item.targetName || item.name : item.name;
            return (
              <button
                key={`${item.kind}-${item.slug}-${index}`}
                type="button"
                data-tag-item={`${item.kind}:${item.slug}`}
                className={`mx-1 flex w-[calc(100%-8px)] items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                  index === selectedIndex ? "bg-muted" : "hover:bg-muted/60"
                }`}
                onMouseDown={(event) => {
                  // Keep editor focus/selection so the click still replaces
                  // the #query range at the caret.
                  event.preventDefault();
                }}
                onClick={() => selectItem(index)}
                onMouseEnter={() => setSelectedIndex(index)}
              >
                <span
                  className={`min-w-0 flex-1 truncate text-sm font-medium ${
                    isNew ? "text-muted-foreground" : "text-primary"
                  }`}
                >
                  #{label}
                </span>
                {isNew && (
                  <span className="shrink-0 text-[10px] text-muted-foreground/80">новый · на проверку</span>
                )}
                {isAlias && (
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    вместо #{item.name}
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
    );
  },
);

TagSuggestionList.displayName = "TagSuggestionList";
