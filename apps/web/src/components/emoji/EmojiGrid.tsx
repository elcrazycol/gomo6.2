import { memo } from 'react';
import { EmojiData } from '@/contexts/EmojiDataContext';
import { storageUrl } from '@/utils/storage';
import { Trash2 } from 'lucide-react';

interface EmojiGridProps {
  emojis: EmojiData[];
  onRemove?: (emojiId: string) => void;
  onEdit?: (emoji: EmojiData) => void;
  selectable?: boolean;
  onSelect?: (emoji: EmojiData) => void;
  /** Tailwind grid-cols classes; defaults to a compact Telegram-like 5/7/8 grid. */
  columnsClassName?: string;
  empty?: React.ReactNode;
}

const Tile = memo(function Tile({
  emoji,
  onClick,
  onRemove,
}: {
  emoji: EmojiData;
  onClick?: () => void;
  onRemove?: () => void;
}) {
  const title = (emoji.unicode_triggers || []).join(' ') || emoji.name || 'Кастомный эмодзи';
  const content = (
    <>
      <img
        src={storageUrl('emojis', emoji.image_url) || ''}
        alt={emoji.name}
        loading="lazy"
        decoding="async"
        draggable={false}
        className="pointer-events-none h-full w-full select-none object-contain"
      />
      {onRemove && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          title="Удалить эмодзи"
          aria-label={`Удалить ${emoji.name}`}
          className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-md border border-border/60 bg-background/90 text-muted-foreground opacity-100 transition-colors hover:border-destructive/40 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 sm:opacity-0 sm:group-hover:opacity-100"
        >
          <Trash2 className="h-3 w-3" />
        </button>
      )}
    </>
  );

  const className =
    'group relative grid aspect-square w-full place-items-center rounded-md border border-transparent p-1.5 transition-colors duration-100 hover:border-border/60 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50';

  if (onClick) {
    return (
      <button type="button" className={className} onClick={onClick} title={title} aria-label={emoji.name || title}>
        {content}
      </button>
    );
  }
  return (
    <div className={className} title={title}>
      {content}
    </div>
  );
});

export function EmojiGrid({
  emojis,
  onRemove,
  onEdit,
  selectable,
  onSelect,
  columnsClassName = 'grid-cols-5 sm:grid-cols-7 md:grid-cols-9',
  empty,
}: EmojiGridProps) {
  if (emojis.length === 0) {
    return (
      <div className="py-10 text-center text-sm text-muted-foreground">
        {empty ?? 'Нет эмодзи. Добавьте первый!'}
      </div>
    );
  }

  return (
    <div className={`grid gap-1.5 ${columnsClassName}`}>
      {emojis.map((emoji) => {
        const clickable = Boolean(selectable || onEdit || onSelect);
        return (
          <Tile
            key={emoji.id}
            emoji={emoji}
            onClick={
              clickable
                ? () => {
                    if (selectable) onSelect?.(emoji);
                    else onEdit?.(emoji);
                  }
                : undefined
            }
            onRemove={onRemove ? () => onRemove(emoji.id) : undefined}
          />
        );
      })}
    </div>
  );
}
