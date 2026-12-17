import { NavigationLink } from "@/components/NavigationLink";
import { cn } from "@/lib/utils";
import type { TopicTag } from "@/utils/tags";

interface TagChipsProps {
  tags: TopicTag[];
  className?: string;
  /** Compact pills used inside dense headers/cards. */
  size?: "sm" | "md";
  onNavigate?: () => void;
}

/**
 * Renders a post's topic tags.
 *
 * Trusted tags are links into the tag feed and use the primary accent colour.
 * Pending ("grey") tags are deliberately NOT clickable, use a neutral muted
 * colour and carry a tooltip explaining they are awaiting review.
 */
export const TagChips = ({ tags, className, size = "sm", onNavigate }: TagChipsProps) => {
  if (!tags || tags.length === 0) return null;
  const base =
    size === "md"
      ? "inline-flex items-center rounded-md border px-2 py-1 text-[12.5px] font-medium leading-none transition-colors"
      : "inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11.5px] font-medium leading-none transition-colors";

  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {tags.map((tag) => {
        if (tag.status === "trusted") {
          return (
            <NavigationLink
              key={`${tag.status}-${tag.slug}`}
              to={`/tag/${encodeURIComponent(tag.slug)}`}
              onClick={(event) => {
                event.stopPropagation();
                onNavigate?.();
              }}
              title={`Все темы с тегом #${tag.name}`}
              className={cn(
                base,
                "border-primary/25 bg-primary/[0.08] text-primary hover:bg-primary/15",
              )}
            >
              #{tag.name}
            </NavigationLink>
          );
        }
        if (tag.status === "pending") {
          return (
            <span
              key={`${tag.status}-${tag.slug}`}
              title="Тег на проверке — появится в словаре после одобрения"
              aria-disabled="true"
              className={cn(base, "cursor-default border-border/60 bg-muted/40 text-muted-foreground")}
            >
              #{tag.name}
            </span>
          );
        }
        return null;
      })}
    </div>
  );
};
