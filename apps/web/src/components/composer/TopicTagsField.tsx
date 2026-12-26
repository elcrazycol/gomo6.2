// Minimal topic-tags input shown at the bottom of the post composer.
//
// Tags live in their own field instead of inline #hashtags in the post body:
// the row stays visible (one quiet line under the editor) so authors don't
// forget about it, accepts comma/Enter-separated entries and suggests trusted
// dictionary tags while typing. Selected tags are kept to a compact chip line
// and never rendered on the published post itself.

import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Hash, X } from "lucide-react";

import { useTagsCatalog } from "@/hooks/useTagsCatalog";
import {
  buildTagSuggestions,
  type TagSuggestionItem,
} from "@/components/editor/tagSuggestions";
import {
  MAX_TOPIC_TAGS,
  resolveSelectedTag,
  type SelectedTag,
} from "@/utils/tags";
import { cn } from "@/lib/utils";

const suggestionToSelected = (item: TagSuggestionItem): SelectedTag => {
  if (item.kind === "trusted") {
    return { slug: item.slug, name: item.name, trusted: true };
  }
  if (item.kind === "alias") {
    return {
      slug: item.targetSlug ?? item.slug,
      name: item.targetName ?? item.name,
      trusted: true,
    };
  }
  return { slug: item.slug, name: item.name, trusted: false };
};

interface TopicTagsFieldProps {
  value: SelectedTag[];
  onChange: (next: SelectedTag[]) => void;
  disabled?: boolean;
  maxTags?: number;
  testId?: string;
}

export const TopicTagsField = ({
  value,
  onChange,
  disabled = false,
  maxTags = MAX_TOPIC_TAGS,
  testId = "topic-tags-field",
}: TopicTagsFieldProps) => {
  const catalog = useTagsCatalog();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const atLimit = value.length >= maxTags;

  const suggestions = useMemo(() => {
    if (!focused || disabled || atLimit) return [];
    const selectedSlugs = new Set(value.map((tag) => tag.slug));
    return buildTagSuggestions(catalog, query)
      .map((item) => ({
        item,
        targetSlug:
          item.kind === "alias" ? (item.targetSlug ?? item.slug) : item.slug,
      }))
      .filter(({ targetSlug }) => !selectedSlugs.has(targetSlug))
      .slice(0, 8);
  }, [catalog, disabled, focused, atLimit, query, value]);

  const addTag = (tag: SelectedTag | null) => {
    if (!tag) return;
    if (value.some((existing) => existing.slug === tag.slug)) return;
    if (value.length >= maxTags) return;
    onChange([...value, tag]);
  };

  const commitRaw = () => {
    const raw = query.trim();
    if (!raw) return;
    addTag(resolveSelectedTag(raw, catalog));
    setQuery("");
    setActiveIndex(0);
  };

  const removeAt = (index: number) => {
    onChange(value.filter((_, i) => i !== index));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const items = suggestions.map(({ item }) => item);

    if (event.key === "ArrowDown" && items.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % items.length);
      return;
    }
    if (event.key === "ArrowUp" && items.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev + items.length - 1) % items.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (query.trim() && items.length > 0) {
        addTag(suggestionToSelected(items[Math.min(activeIndex, items.length - 1)]));
        setQuery("");
        setActiveIndex(0);
      } else {
        commitRaw();
      }
      return;
    }
    if (event.key === "Tab" && query.trim() && items.length > 0) {
      event.preventDefault();
      addTag(suggestionToSelected(items[Math.min(activeIndex, items.length - 1)]));
      setQuery("");
      setActiveIndex(0);
      return;
    }
    if (event.key === "," || event.key === "，") {
      event.preventDefault();
      commitRaw();
      return;
    }
    if (event.key === "Backspace" && query === "" && value.length > 0) {
      event.preventDefault();
      removeAt(value.length - 1);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setFocused(false);
      inputRef.current?.blur();
    }
  };

  return (
    <div className="relative" data-testid={testId}>
      {focused && suggestions.length > 0 && (
        <div
          data-tag-picker-menu="true"
          className="absolute bottom-full left-2 right-2 z-50 mb-1.5 max-h-56 overflow-y-auto rounded-xl border border-border/60 surface-panel py-1 shadow-lg"
        >
          <div className="px-2.5 pb-0.5 pt-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            Теги
          </div>
          {suggestions.map(({ item }, index) => {
            const isNew = item.kind === "new";
            const isAlias = item.kind === "alias";
            const label = isAlias ? item.targetName || item.name : item.name;
            return (
              <button
                key={`${item.kind}-${item.slug}-${index}`}
                type="button"
                data-tag-picker-item={`${item.kind}:${item.slug}`}
                className={cn(
                  "mx-1 flex w-[calc(100%-8px)] items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors",
                  index === activeIndex ? "bg-muted" : "hover:bg-muted/60",
                )}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  addTag(suggestionToSelected(item));
                  setQuery("");
                  setActiveIndex(0);
                  inputRef.current?.focus();
                }}
                onMouseEnter={() => setActiveIndex(index)}
              >
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate font-medium",
                    isNew ? "text-muted-foreground" : "text-primary",
                  )}
                >
                  #{label}
                </span>
                {isNew && (
                  <span className="shrink-0 text-[10px] text-muted-foreground/80">
                    новый · на проверку
                  </span>
                )}
                {isAlias && (
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    вместо #{item.name}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      <label
        htmlFor={inputId}
        className="flex min-h-9 cursor-text flex-wrap items-center gap-1.5 py-1.5"
      >
        <Hash className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
        {value.map((tag, index) => (
          <span
            key={tag.slug}
            className={cn(
              "inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium leading-none",
              tag.trusted
                ? "bg-primary/10 text-primary"
                : "bg-foreground/[0.06] text-muted-foreground",
            )}
            title={
              tag.trusted
                ? `#${tag.name}`
                : "Тег на проверке — станет доступен в поиске после одобрения"
            }
          >
            <span className="truncate">#{tag.name}</span>
            {!disabled && (
              <button
                type="button"
                aria-label={`Убрать тег ${tag.name}`}
                onClick={(event) => {
                  event.stopPropagation();
                  removeAt(index);
                }}
                className="-mr-0.5 rounded-sm p-0.5 opacity-60 transition-opacity hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </span>
        ))}
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          value={query}
          aria-label="Добавить тег"
          disabled={disabled || atLimit}
          placeholder={
            atLimit
              ? "Максимум тегов"
              : value.length === 0
                ? "Добавить теги — помогут в рекомендациях"
                : "Ещё тег…"
          }
          className="min-w-[9rem] flex-1 border-0 bg-transparent p-0 text-[13px] text-foreground outline-none placeholder:text-muted-foreground/65 disabled:cursor-default sm:text-sm"
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            commitRaw();
            setFocused(false);
            setActiveIndex(0);
          }}
          onKeyDown={handleKeyDown}
        />
        {value.length > 0 && (
          <span className="shrink-0 text-[11px] text-muted-foreground/70">
            {value.length}/{maxTags}
          </span>
        )}
      </label>
    </div>
  );
};
