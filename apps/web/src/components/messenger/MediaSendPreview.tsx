import { memo, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, FileText, Play, Plus, SendHorizontal, X } from "lucide-react";
import { formatFileSize, getAttachmentIcon } from "./core/display";
import { formatClipDuration, STAGE_ACCEPT, type StagedAttachment } from "./mediaStaging";

type Props = {
  items: StagedAttachment[];
  caption: string;
  onCaptionChange: (value: string) => void;
  onRemove: (id: string) => void;
  onReorder: (from: number, to: number) => void;
  /** Tap on a tile: the photo editor for an image, the clip editor for a video. */
  onEdit: (item: StagedAttachment) => void;
  /** «+» in the header / the picker it opens. */
  onAddMore: (files: File[]) => void;
  onSend: () => void;
  onClose: () => void;
  sending?: boolean;
  canSend?: boolean;
};

function pluralFiles(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return "файл";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "файла";
  return "файлов";
}

/**
 * Telegram's «Попередній перегляд» screen, in the site's own language: the
 * picked batch leaves the tiny strip above the composer and becomes the center
 * of the chat. Nothing has been uploaded yet — the mosaic paints local object
 * URLs, a tile tap opens the photo/video editor, and the round send button
 * carries the batch size. Only pressing it starts the upload.
 */
export const MediaSendPreview = memo(function MediaSendPreview({
  items,
  caption,
  onCaptionChange,
  onRemove,
  onReorder,
  onEdit,
  onAddMore,
  onSend,
  onClose,
  sending = false,
  canSend = true,
}: Props) {
  const captionRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{ id: string; startX: number; startY: number; moved: boolean } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  // The caption grows with its text, like the composer's own field.
  useEffect(() => {
    const field = captionRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, 120)}px`;
  }, [caption]);

  // Escape closes the preview, not the chat behind it (the chat's own Escape
  // handler listens on window; stopping the document-level event keeps it from
  // also navigating back to the conversation list).
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  // The preview owns the viewport while it is up.
  useEffect(() => {
    const bodyOverflow = document.body.style.overflow;
    const rootOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = bodyOverflow;
      document.documentElement.style.overflow = rootOverflow;
    };
  }, []);

  // Drag-to-reorder. Started from a tile's pointerdown (so the remove button,
  // which stops propagation, can never start a drag); the move/up listeners
  // live on the window so a fast finger that leaves the tile keeps working.
  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (!drag.moved) {
        if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 8) return;
        drag.moved = true;
        setDraggingId(drag.id);
      }
      const target = (document.elementFromPoint(event.clientX, event.clientY) as Element | null)
        ?.closest("[data-stage-id]");
      const targetId = target?.getAttribute("data-stage-id");
      if (!targetId || targetId === drag.id) return;
      const from = items.findIndex((item) => item.id === drag.id);
      const to = items.findIndex((item) => item.id === targetId);
      if (from < 0 || to < 0 || from === to) return;
      onReorder(from, to);
    };
    const handleUp = () => {
      const drag = dragRef.current;
      dragRef.current = null;
      setDraggingId(null);
      if (!drag || drag.moved) return;
      // A plain tap, not a drag: open the editor for that tile.
      const item = items.find((candidate) => candidate.id === drag.id);
      if (item) onEdit(item);
    };
    window.addEventListener("pointermove", handleMove, { passive: true });
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };
  }, [items, onReorder, onEdit]);

  const handlePickMore = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    if (files.length > 0) onAddMore(files);
    event.target.value = "";
  }, [onAddMore]);

  const visual = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.type === "image" || item.type === "video");
  const files = items.filter((item) => item.type === "file" || item.type === "audio");
  const visualCount = Math.min(visual.length, 9);

  return createPortal(
    <div
      className="media-send-preview"
      role="dialog"
      aria-modal="true"
      aria-label="Предпросмотр вложений"
    >
      <header className="msp-header">
        <button type="button" className="msp-icon-btn" onClick={onClose} aria-label="Назад">
          <ArrowLeft size={18} />
        </button>
        <div className="msp-heading">
          <span className="msp-title">Предпросмотр</span>
          <span className="msp-subtitle">
            {items.length} {pluralFiles(items.length)}
            {visual.length > 0 && files.length > 0 ? " · есть документы" : ""}
          </span>
        </div>
        <button
          type="button"
          className="msp-icon-btn"
          onClick={() => fileInputRef.current?.click()}
          aria-label="Добавить ещё"
        >
          <Plus size={18} />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={STAGE_ACCEPT}
          onChange={handlePickMore}
          style={{ display: "none" }}
        />
      </header>

      <div className="msp-scroll">
        {visual.length > 0 && (
          <div className={`msp-mosaic msp-count-${visualCount}`}>
            {visual.map(({ item, index }) => (
              <div
                key={item.id}
                data-stage-id={item.id}
                className={`msp-tile${draggingId === item.id ? " is-dragging" : ""}${item.type === "video" ? " is-video" : ""}`}
                style={visualCount === 1 && item.width && item.height
                  ? ({ "--msp-ratio": `${item.width} / ${item.height}` } as React.CSSProperties)
                  : undefined}
                role="button"
                tabIndex={0}
                aria-label={`Открыть ${item.file.name}`}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  onEdit(item);
                }}
                onPointerDown={(event) => {
                  if (event.pointerType === "mouse" && event.button !== 0) return;
                  dragRef.current = {
                    id: item.id,
                    startX: event.clientX,
                    startY: event.clientY,
                    moved: false,
                  };
                }}
                onDragStart={(event) => event.preventDefault()}
              >
                {item.previewUrl ? (
                  item.type === "video" ? (
                    <video
                      className="msp-tile-media"
                      src={item.previewUrl}
                      muted
                      playsInline
                      preload="metadata"
                    />
                  ) : (
                    <img
                      className="msp-tile-media"
                      src={item.previewUrl}
                      alt=""
                      draggable={false}
                    />
                  )
                ) : (
                  <span className="msp-tile-fallback"><FileText size={22} /></span>
                )}

                <span className="msp-index" aria-hidden="true">{index + 1}</span>

                <button
                  type="button"
                  className="msp-remove"
                  aria-label={`Убрать ${item.file.name}`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemove(item.id);
                  }}
                >
                  <X size={12} />
                </button>

                {item.type === "video" && (
                  <span className="msp-duration">
                    <Play size={11} fill="currentColor" aria-hidden="true" />
                    {item.videoEdit?.muted ? "GIF" : formatClipDuration(item.duration)}
                  </span>
                )}
                {item.edited && <span className="msp-edited">изм.</span>}
              </div>
            ))}
          </div>
        )}

        {files.length > 0 && (
          <div className="msp-files">
            {files.map((item) => (
              <div key={item.id} className="msp-file">
                <span className="msp-file-icon">{getAttachmentIcon(item.type)}</span>
                <span className="msp-file-copy">
                  <span className="msp-file-name">{item.file.name}</span>
                  <span className="msp-file-size">{formatFileSize(item.file.size)}</span>
                </span>
                <button
                  type="button"
                  className="msp-file-remove"
                  aria-label={`Убрать ${item.file.name}`}
                  onClick={() => onRemove(item.id)}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}

        {items.length > 1 && (
          <p className="msp-hint">Меняйте порядок перетаскиванием, нажмите на файл, чтобы отредактировать</p>
        )}
      </div>

      <footer className="msp-footer">
        <textarea
          ref={captionRef}
          className="msp-caption"
          rows={1}
          value={caption}
          placeholder="Добавить подпись..."
          onChange={(event) => onCaptionChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              if (canSend && !sending) onSend();
            }
          }}
        />
        <button
          type="button"
          className="msp-send"
          onClick={() => onSend()}
          disabled={sending || !canSend || items.length === 0}
          aria-label="Отправить"
        >
          <SendHorizontal size={18} />
          {items.length > 1 && <span className="msp-send-count">{items.length}</span>}
        </button>
      </footer>
    </div>,
    document.body,
  );
});
