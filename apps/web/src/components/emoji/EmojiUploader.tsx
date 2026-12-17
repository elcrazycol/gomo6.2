import { useCallback, useRef, useState } from 'react';
import { ImagePlus, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

interface EmojiUploaderProps {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  busy?: boolean;
  busyLabel?: string;
}

const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';

/**
 * Minimal multi-file dropzone for custom emojis. Processing/compression and
 * uploading are owned by the parent so the queue can show optimistic tiles;
 * this component only turns a drop or picker selection into a File[].
 */
export function EmojiUploader({ onFiles, disabled = false, busy = false, busyLabel = 'Обрабатываем…' }: EmojiUploaderProps) {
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
        'group flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-4 py-8 text-center transition-colors duration-150',
        dragOver
          ? 'border-primary/60 bg-primary/[0.06]'
          : 'border-border/70 bg-muted/10 hover:border-primary/40 hover:bg-muted/20',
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
      {busy ? (
        <Loader2 className="h-5 w-5 animate-spin text-primary" />
      ) : (
        <ImagePlus className="h-5 w-5 text-muted-foreground transition-colors group-hover:text-primary" strokeWidth={1.8} />
      )}
      <div>
        <p className="text-sm font-medium">
          {busy ? busyLabel : 'Перетащите картинки сюда'}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          PNG, JPG, WebP или GIF — сожмём автоматически. Можно сразу несколько.
        </p>
      </div>
      {!busy && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            openPicker();
          }}
          className="mt-1 inline-flex h-9 items-center rounded-full border border-border/70 bg-background px-4 text-xs font-semibold text-foreground transition-colors hover:border-primary/50 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          Выбрать файлы
        </button>
      )}
    </div>
  );
}
