import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
  /** Sticker packs use the keyboard's large sticker tiles instead of tiny emoji tiles. */
  variant?: 'emoji' | 'sticker';
  empty?: React.ReactNode;
}

/** Long-press opens a big centred preview instead of firing the tile action. */
const EMOJI_PREVIEW_DELAY_MS = 420;
const EMOJI_PREVIEW_MOVE_PX = 8;

function EmojiGridTile({
  emoji,
  variant,
  onClick,
  onRemove,
  onPreview,
}: {
  emoji: EmojiData;
  variant: 'emoji' | 'sticker';
  onClick?: () => void;
  onRemove?: () => void;
  onPreview: (emoji: EmojiData | null) => void;
}) {
  const timerRef = useRef<number | null>(null);
  const listenersRef = useRef<{
    move: (event: PointerEvent) => void;
    end: (event: PointerEvent) => void;
  } | null>(null);
  const pressRef = useRef<{ x: number; y: number; pointerId: number | undefined } | null>(null);
  const longPressFiredRef = useRef(false);
  const previewingRef = useRef(false);

  const finishPreview = useCallback(() => {
    if (!previewingRef.current) return;
    previewingRef.current = false;
    onPreview(null);
  }, [onPreview]);

  const cancelPress = useCallback(
    (hidePreview: boolean) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const listeners = listenersRef.current;
      if (listeners) {
        window.removeEventListener('pointermove', listeners.move);
        window.removeEventListener('pointerup', listeners.end);
        window.removeEventListener('pointercancel', listeners.end);
        listenersRef.current = null;
      }
      pressRef.current = null;
      if (hidePreview) finishPreview();
    },
    [finishPreview],
  );

  useEffect(() => () => cancelPress(true), [cancelPress]);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      longPressFiredRef.current = false;
      cancelPress(true);

      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      pressRef.current = { x: startX, y: startY, pointerId };

      const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > EMOJI_PREVIEW_MOVE_PX) {
          cancelPress(true);
        }
      };
      const end = (endEvent: PointerEvent) => {
        if (endEvent.pointerId !== pointerId) return;
        cancelPress(true);
      };
      listenersRef.current = { move, end };
      window.addEventListener('pointermove', move, { passive: true });
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);

      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (!pressRef.current) return;
        longPressFiredRef.current = true;
        previewingRef.current = true;
        onPreview(emoji);
      }, EMOJI_PREVIEW_DELAY_MS);
    },
    [cancelPress, emoji, onPreview],
  );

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

  const handleClick = () => {
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    onClick?.();
  };

  return (
    <button
      type="button"
      className={className}
      title={title}
      aria-label={emoji.name || title}
      onClick={onClick ? handleClick : undefined}
      onPointerDown={handlePointerDown}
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
  onPreview,
}: {
  emoji: EmojiData;
  variant: 'emoji' | 'sticker';
  onClick?: () => void;
  onRemove?: () => void;
  onPreview: (emoji: EmojiData | null) => void;
}) {
  return (
    <EmojiGridTile emoji={emoji} variant={variant} onClick={onClick} onRemove={onRemove} onPreview={onPreview} />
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
  const [previewEmoji, setPreviewEmoji] = useState<EmojiData | null>(null);
  const handlePreview = useCallback((emoji: EmojiData | null) => {
    setPreviewEmoji(emoji);
  }, []);

  useEffect(() => {
    if (!previewEmoji) return;
    const clear = () => setPreviewEmoji(null);
    window.addEventListener('scroll', clear, { passive: true });
    return () => window.removeEventListener('scroll', clear);
  }, [previewEmoji]);

  if (emojis.length === 0) {
    return (
      <div className="py-10 text-center text-sm text-muted-foreground">
        {empty ?? 'Нет эмодзи. Добавьте первый!'}
      </div>
    );
  }

  const previewOverlay = previewEmoji
    ? createPortal(
        <div
          data-testid="emoji-preview-overlay"
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[170] flex items-center justify-center p-6 select-none"
        >
          <div className="emoji-preview-backdrop-in absolute inset-0 bg-black/45 backdrop-blur-md" />
          <img
            src={storageUrl('emojis', previewEmoji.image_url) || ''}
            alt=""
            draggable={false}
            className="emoji-preview-image-in relative h-[min(52vmin,280px)] w-[min(52vmin,280px)] select-none object-contain drop-shadow-2xl"
          />
        </div>,
        document.body,
      )
    : null;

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
              onPreview={handlePreview}
            />
          );
        })}
      </div>
      {previewOverlay}
    </>
  );
}
