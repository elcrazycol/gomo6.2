import { memo, useCallback, useEffect, useMemo } from 'react';
import { EmojiData } from '@/contexts/EmojiDataContext';
import { storageUrl } from '@/utils/storage';
import { Trash2 } from 'lucide-react';
import { usePreviewLongPress } from './usePreviewLongPress';
import { EmojiPreviewOverlay } from './EmojiPreviewOverlay';

interface EmojiGridProps {
  emojis: EmojiData[];
  onRemove?: (emojiId: string) => void;
  onEdit?: (emoji: EmojiData) => void;
  selectable?: boolean;
  onSelect?: (emoji: EmojiData) => void;
  /** Tailwind grid-cols classes; defaults to a compact Telegram-like 5/7/8 grid. */
  columnsClassName?: string;
  /** Sticker packs use the keyboard's large sticker tiles instead of tiny emoji tiles. */
  variant?: 'emoji' | 'sticker';
  empty?: React.ReactNode;
}

/** Long-press opens a big centred preview instead of firing the tile action. */
function EmojiGridTile({
  emoji,
  variant,
  onClick,
  onRemove,
  onPointerDown,
  consumePreviewClick,
}: {
  emoji: EmojiData;
  variant: 'emoji' | 'sticker';
  onClick?: () => void;
  onRemove?: () => void;
  onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void;
  consumePreviewClick: () => boolean;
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
          className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-md bg-background/90 text-muted-foreground opacity-100 shadow-sm transition-colors hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 sm:opacity-0 sm:group-hover:opacity-100"
        >
          <Trash2 className="h-3 w-3" />
        </button>
      )}
    </>
  );

  const className = `group relative grid aspect-square w-full place-items-center transition-colors duration-100 hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${
    variant === 'sticker' ? 'rounded-lg p-1.5' : 'rounded-md p-1'
  }`;

  return (
    <button
      type="button"
      data-preview-key={emoji.id}
      className={className}
      title={title}
      aria-label={emoji.name || title}
      onClick={onClick ? () => { if (consumePreviewClick()) return; onClick(); } : undefined}
      onPointerDown={onPointerDown}
      onContextMenu={(event) => event.preventDefault()}
      style={{ WebkitTouchCallout: 'none' }}
    >
      {content}
    </button>
  );
}

const Tile = memo(function Tile({
  emoji,
  variant,
  onClick,
  onRemove,
  onPointerDown,
  consumePreviewClick,
}: {
  emoji: EmojiData;
  variant: 'emoji' | 'sticker';
  onClick?: () => void;
  onRemove?: () => void;
  onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void;
  consumePreviewClick: () => boolean;
}) {
  return (
    <EmojiGridTile
      emoji={emoji}
      variant={variant}
      onClick={onClick}
      onRemove={onRemove}
      onPointerDown={onPointerDown}
      consumePreviewClick={consumePreviewClick}
    />
  );
});

export function EmojiGrid({
  emojis,
  onRemove,
  onEdit,
  selectable,
  onSelect,
  columnsClassName,
  variant = 'emoji',
  empty,
}: EmojiGridProps) {
  const gridColumns = columnsClassName ?? (variant === 'sticker'
    ? 'grid-cols-4 sm:grid-cols-5'
    : 'grid-cols-8 sm:grid-cols-10 md:grid-cols-12');
  const emojisByKey = useMemo(() => {
    const map = new Map<string, EmojiData>();
    for (const emoji of emojis) map.set(emoji.id, emoji);
    return map;
  }, [emojis]);
  const preview = usePreviewLongPress<EmojiData>({
    lookup: useCallback((key: string) => emojisByKey.get(key) ?? null, [emojisByKey]),
  });
  const clearPreview = preview.clear;
  useEffect(() => {
    if (!preview.preview) return;
    const clear = () => clearPreview();
    window.addEventListener('scroll', clear, { passive: true });
    return () => window.removeEventListener('scroll', clear);
  }, [preview.preview, clearPreview]);

  if (emojis.length === 0) {
    return (
      <div className="py-10 text-center text-sm text-muted-foreground">
        {empty ?? 'Нет эмодзи. Добавьте первый!'}
      </div>
    );
  }

  const previewOverlay = preview.preview ? (
    <EmojiPreviewOverlay
      testId="emoji-preview-overlay"
      src={storageUrl('emojis', preview.preview.image_url) || ''}
      previewKey={preview.previewKey ?? preview.preview.id}
    />
  ) : null;

  return (
    <>
      <div className={`grid gap-1 ${gridColumns}`}>
        {emojis.map((emoji) => {
          const clickable = Boolean(selectable || onEdit || onSelect);
          return (
            <Tile
              key={emoji.id}
              emoji={emoji}
              variant={variant}
              onClick={
                clickable
                  ? () => {
                      if (selectable) onSelect?.(emoji);
                      else onEdit?.(emoji);
                    }
                  : undefined
              }
              onRemove={onRemove ? () => onRemove(emoji.id) : undefined}
              onPointerDown={(event) => preview.startPress(event, emoji.id)}
              consumePreviewClick={preview.consumeClick}
            />
          );
        })}
      </div>
      {previewOverlay}
    </>
  );
}
