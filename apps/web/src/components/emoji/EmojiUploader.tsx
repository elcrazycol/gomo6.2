import { useCallback, useRef, useState } from 'react';
import { ImagePlus, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

interface EmojiUploaderProps {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  busy?: boolean;
  busyLabel?: string;
  /** In create mode files are staged until the pack exists. */
  hint?: string;
  actionLabel?: string;
}

const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';

/**
 * Compact multi-file dropzone for custom emojis. Processing/compression and
 * uploading are owned by the parent so the queue can show optimistic tiles;
 * this component only turns a drop or picker selection into a File[].
 */
export function EmojiUploader({
  onFiles,
  disabled = false,
  busy = false,
  busyLabel = 'Обрабатываем…',
  hint = 'PNG, JPG, WebP или GIF — сожмём автоматически, можно несколько.',
  actionLabel = 'Выбрать файлы',
}: EmojiUploaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const [dragOver, setDragOver] = useState(false);

  const openPicker = useCallback(() => {
    if (disabled || busy) return;
    inputRef.current?.click();
  }, [disabled, busy]);

  const handleChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length > 0) onFiles(files);
  }, [onFiles]);

  const handleDrop = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    if (disabled || busy) return;
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length > 0) onFiles(files);
  }, [disabled, busy, onFiles]);

  return (
    <div
      data-testid="emoji-uploader"
      onClick={openPicker}
      onDragEnter={(event) => {
        event.preventDefault();
        dragDepth.current += 1;
        setDragOver(true);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragOver(false);
      }}
      onDrop={handleDrop}
      className={cn(
        'group flex cursor-pointer items-center gap-3 rounded-lg border border-dashed px-3.5 py-3 transition-colors duration-150',
        dragOver
          ? 'border-primary/60 bg-primary/[0.06]'
          : 'border-border/70 bg-muted/10 hover:border-primary/45 hover:bg-muted/20',
        (disabled || busy) && 'pointer-events-none opacity-60',
      )}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPT}
        className="hidden"
        onChange={handleChange}
        disabled={disabled || busy}
      />
      <div className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-border/60 bg-background/50 text-muted-foreground transition-colors group-hover:text-primary">
        {busy ? (
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
        ) : (
          <ImagePlus className="h-4 w-4" strokeWidth={1.8} />
        )}
      </div>
      <div className="min-w-0 flex-1 text-left">
        <p className="truncate text-sm font-medium">{busy ? busyLabel : 'Добавить эмодзи'}</p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">{hint}</p>
      </div>
      {!busy && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            openPicker();
          }}
          className="hidden h-8 shrink-0 items-center rounded-md border border-border/70 bg-background px-3 text-xs font-semibold text-foreground transition-colors hover:border-primary/50 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 sm:inline-flex"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
