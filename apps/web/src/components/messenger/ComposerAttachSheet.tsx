import { createPortal } from "react-dom";
import { Camera, ChevronRight, FileText, Image as ImageIcon } from "lucide-react";

export type AttachOption = "camera" | "gallery" | "file";

interface Props {
  open: boolean;
  closing: boolean;
  height: number;
  onClose: () => void;
  onOption: (option: AttachOption) => void;
}

/**
 * Touch attach sheet — occupies the keyboard's slot (same swap machinery as
 * the emoji panel). The native picker only opens after an explicit source
 * choice; the editor stays blurred and the composer lifted, so nothing in the
 * flow depends on iOS.
 */
export function ComposerAttachSheet({ open, closing, height, onClose, onOption }: Props) {
  if (!open && !closing) return null;
  return createPortal(
    <div
      className={`composer-attach-sheet${closing ? " is-closing" : ""}`}
      data-testid="attach-sheet"
      style={{ height: height || 300 }}
    >
      <button
        type="button"
        className="composer-attach-backdrop"
        aria-label="Закрыть меню"
        onClick={onClose}
      />
      <div className="composer-attach-panel">
        <div className="composer-attach-head">
          <span className="composer-attach-heading">Отправить</span>
          {/* The camera is the rare path: a small chip, not a full tile. */}
          <button type="button" className="composer-attach-camera" onClick={() => onOption("camera")}>
            <Camera size={14} />
            <span>Камера</span>
          </button>
        </div>
        {/* The 80% path gets the big tile: one tap opens the phone's own grid
            with photos AND videos in it. */}
        <button
          type="button"
          className="composer-attach-action is-primary"
          onClick={() => onOption("gallery")}
        >
          <span className="composer-attach-icon"><ImageIcon size={20} /></span>
          <span className="composer-attach-copy">
            <span className="composer-attach-title">Фото и видео</span>
            <span className="composer-attach-hint">Из галереи</span>
          </span>
          <ChevronRight size={16} className="composer-attach-chevron" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="composer-attach-action"
          onClick={() => onOption("file")}
        >
          <span className="composer-attach-icon"><FileText size={20} /></span>
          <span className="composer-attach-copy">
            <span className="composer-attach-title">Файл</span>
            <span className="composer-attach-hint">Документ, архив или аудио</span>
          </span>
          <ChevronRight size={16} className="composer-attach-chevron" aria-hidden="true" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
