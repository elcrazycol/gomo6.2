import { useMemo, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";

import { useTagsCatalog } from "@/hooks/useTagsCatalog";
import { cn } from "@/lib/utils";
import { displayTag, normalizeTag, type SelectedTag } from "@/utils/tags";

interface TagInputProps {
  value: SelectedTag[];
  onChange: (next: SelectedTag[]) => void;
  maxTags?: number;
}

/**
 * Topic tag picker for the composer.
 *
 * - Trusted dictionary tags autocomplete and become coloured (primary) chips.
 * - Unknown tags can be created and stay grey (pending) until an admin reviews
 *   them — neutral, non-clickable in the post, not counted/indexed.
 * - Aliases (merged grey tags) are transparently replaced by their trusted
 *   target, both in the suggestion list and when committing typed text.
 * - Rejected/blocked tags cannot be added at all.
 */
export const TagInput = ({ value, onChange, maxTags = 5 }: TagInputProps) => {
  const catalog = useTagsCatalog();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const slug = normalizeTag(query);
  const display = displayTag(query);
  const selectedSlugs = useMemo(() => new Set(value.map((t) => t.slug)), [value]);

  const alias = useMemo(
    () =>
      slug
        ? catalog.aliases.find((a) => a.slug === slug || normalizeTag(a.name) === slug) ?? null
        : null,
    [catalog.aliases, slug],
  );
  const isBlocked = Boolean(slug) && catalog.blocked.includes(slug);
  const exactTrusted = useMemo(
    () => (slug ? catalog.tags.find((t) => t.slug === slug) ?? null : null),
    [catalog.tags, slug],
  );

  const suggestions = useMemo(() => {
    const list = catalog.tags.filter((t) => !selectedSlugs.has(t.slug));
    if (!slug) return list.slice(0, 8);
    return list
      .filter((t) => t.slug.includes(slug) || normalizeTag(t.name).includes(slug))
      .slice(0, 8);
  }, [catalog.tags, selectedSlugs, slug]);

  const canCreate =
    Boolean(slug && display) && !isBlocked && !alias && !exactTrusted && !selectedSlugs.has(slug);

  const add = (tag: SelectedTag) => {
    if (selectedSlugs.has(tag.slug)) {
      setQuery("");
      return;
    }
    if (value.length >= maxTags) {
      toast.error(`Можно добавить не больше ${maxTags} тегов`);
      return;
    }
    onChange([...value, tag]);
    setQuery("");
    setOpen(false);
    inputRef.current?.focus();
  };

  const commitTyped = () => {
    if (!slug || !display) return;
    if (isBlocked) {
      toast.error("Этот тег недоступен");
      return;
    }
    if (alias) {
      add({ slug: alias.target_slug, name: alias.target_name, trusted: true });
      return;
    }
    if (exactTrusted) {
      add({ slug: exactTrusted.slug, name: exactTrusted.name, trusted: true });
      return;
    }
    add({ slug, name: display, trusted: false });
  };

  const remove = (targetSlug: string) => {
    onChange(value.filter((t) => t.slug !== targetSlug));
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {value.map((tag) => (
          <span
            key={tag.slug}
            title={
              tag.trusted
                ? `#${tag.name}`
                : "Серый тег: на проверке, пока не показывается как ссылка и не учитывается"
            }
            className={cn(
              "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11.5px] font-medium leading-none",
              tag.trusted
                ? "border-primary/25 bg-primary/[0.08] text-primary"
                : "border-border/60 bg-muted/40 text-muted-foreground",
            )}
          >
            #{tag.name}
            <button
              type="button"
              aria-label={`Убрать тег ${tag.name}`}
              onClick={() => remove(tag.slug)}
              className="-mr-0.5 rounded-sm p-0.5 opacity-70 transition-opacity hover:opacity-100"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <div className="relative min-w-[150px] flex-1">
          <div className="flex items-center gap-1.5 rounded-md border border-border/60 bg-transparent px-2 py-1">
            <Plus className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" />
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              onBlur={() => setOpen(false)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === ",") {
                  event.preventDefault();
                  commitTyped();
                } else if (event.key === "Backspace" && !query && value.length > 0) {
                  onChange(value.slice(0, -1));
                } else if (event.key === "Escape") {
                  setOpen(false);
                }
              }}
              placeholder={value.length >= maxTags ? "Максимум тегов" : "Добавить тег…"}
              disabled={value.length >= maxTags}
              aria-label="Добавить тег"
              className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground/70 disabled:cursor-not-allowed"
            />
          </div>
          {open && value.length < maxTags && (
            <div className="absolute left-0 right-0 z-50 mt-1 max-h-56 overflow-y-auto rounded-lg border border-border/70 bg-surface p-1 shadow-lg">
              {query && isBlocked && (
                <div className="px-2 py-1.5 text-xs text-muted-foreground">
                  Тег «{display || query}» недоступен
                </div>
              )}
              {query && alias && (
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() =>
                    add({ slug: alias.target_slug, name: alias.target_name, trusted: true })
                  }
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted/60"
                >
                  <span className="min-w-0 flex-1 truncate text-primary">
                    #{alias.target_name}
                  </span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    заменит #{alias.name}
                  </span>
                </button>
              )}
              {suggestions.map((tag) => (
                <button
                  key={tag.id}
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => add({ slug: tag.slug, name: tag.name, trusted: true })}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted/60"
                >
                  <span className="min-w-0 flex-1 truncate text-primary">#{tag.name}</span>
                </button>
              ))}
              {canCreate && (
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => add({ slug, name: display, trusted: false })}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted/60"
                >
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    Создать «{display}»
                  </span>
                  <span className="shrink-0 text-[10px] text-muted-foreground/70">
                    на проверку
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground/80">
        До {maxTags} тегов, необязательно. Новые теги становятся серыми до проверки модератором.
      </p>
    </div>
  );
};
