import { Link } from "react-router-dom";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { PostTagView } from "@/utils/tags";
import { cn } from "@/lib/utils";

interface PostTagsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tags: PostTagView[];
}

const chipClass =
  "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium leading-none";

/**
 * The only surface that shows a post's tags. Opened from the three-dot menu
 * item «Показать теги записи» — trusted topic tags link to their tag feed,
 * grey/pending ones are shown as plain muted chips.
 */
export const PostTagsDialog = ({ open, onOpenChange, tags }: PostTagsDialogProps) => {
  const hasPending = tags.some((tag) => tag.hint);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Теги записи</DialogTitle>
        </DialogHeader>

        <div className="flex flex-wrap gap-1.5" data-testid="post-tags-list">
          {tags.map((tag, index) =>
            tag.slug && tag.trusted ? (
              <Link
                key={`${tag.label}-${index}`}
                to={`/tag/${encodeURIComponent(tag.slug)}`}
                onClick={() => onOpenChange(false)}
                title={`Все записи с тегом ${tag.label}`}
                className={cn(
                  chipClass,
                  "bg-primary/10 text-primary transition-colors hover:bg-primary/15",
                )}
              >
                {tag.label}
              </Link>
            ) : (
              <span
                key={`${tag.label}-${index}`}
                title={tag.hint}
                className={cn(
                  chipClass,
                  "bg-foreground/[0.06] text-muted-foreground",
                )}
              >
                {tag.label}
              </span>
            ),
          )}
        </div>

        {hasPending && (
          <p className="text-xs text-muted-foreground">
            Теги на проверке станут доступны для поиска после одобрения.
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
};
