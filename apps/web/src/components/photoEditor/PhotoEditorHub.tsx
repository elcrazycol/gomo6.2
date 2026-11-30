import { memo } from "react";
import { ArrowLeft, Crop, Paintbrush, SendHorizontal, SlidersHorizontal } from "lucide-react";

type Props = {
  src: string;
  /** «Фото 1 из 3» — the batch position, when the caller knows it. */
  title?: string;
  caption?: string;
  onCaptionChange?: (value: string) => void;
  onBack: () => void;
  onCrop: () => void;
  onPaint: () => void;
  /** Colour correction is not implemented yet: the caller shows a hint. */
  onColor: () => void;
  onSend?: () => void;
  /** The photo carries edits (crop / drawing) in the current session. */
  edited?: boolean;
};

/**
 * Screen 1: the picked photo, full screen, before any tool is chosen.
 *
 * Telegram's «предпросмотр»: the picture owns the screen, the caption stays
 * reachable, and the three tools sit in a glass capsule at the bottom. Nothing
 * here is destructive — every tool opens its own screen and comes back.
 */
export const PhotoEditorHub = memo(function PhotoEditorHub({
  src,
  title,
  caption = "",
  onCaptionChange,
  onBack,
  onCrop,
  onPaint,
  onColor,
  onSend,
  edited = false,
}: Props) {
  return (
    <div className="pe-hub">
      <header className="pe-hub-head">
        <button type="button" className="pe-round" onClick={onBack} aria-label="Назад">
          <ArrowLeft size={20} />
        </button>
        <span className="pe-hub-title">
          {title ?? "Фото"}
          {edited && <span className="pe-hub-edited">изм.</span>}
        </span>
        <span className="pe-hub-head-spacer" aria-hidden="true" />
      </header>

      <div className="pe-hub-stage">
        <img className="pe-hub-image" src={src} alt="" draggable={false} />
      </div>

      <div className="pe-hub-bottom">
        {onCaptionChange && (
          <div className="pe-hub-caption">
            <textarea
              className="pe-hub-caption-field"
              rows={1}
              value={caption}
              placeholder="Добавить подпись..."
              onChange={(event) => onCaptionChange(event.target.value)}
            />
          </div>
        )}

        <div className="pe-hub-bar">
          <div className="pe-hub-tools" role="toolbar" aria-label="Инструменты">
            <button type="button" className="pe-hub-tool" onClick={onCrop} aria-label="Кадрировать и повернуть">
              <Crop size={19} />
            </button>
            <button type="button" className="pe-hub-tool" onClick={onPaint} aria-label="Рисунок и текст">
              <Paintbrush size={19} />
            </button>
            <button type="button" className="pe-hub-tool" onClick={onColor} aria-label="Цветокоррекция">
              <SlidersHorizontal size={19} />
            </button>
          </div>

          {onSend && (
            <button type="button" className="pe-hub-send" onClick={() => onSend()} aria-label="Отправить">
              <SendHorizontal size={19} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
