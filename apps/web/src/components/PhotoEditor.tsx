import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { PhotoEditorHub } from "./photoEditor/PhotoEditorHub";
import { PhotoCropView } from "./photoEditor/PhotoCropView";
import { PhotoPaintView } from "./photoEditor/PhotoPaintView";
import "./photoEditor/photoEditor.css";

export type PhotoEditorProps = {
  src: string;
  /** Called with the baked PNG when the reader leaves the editor with edits. */
  onApply: (dataUrl: string) => void;
  /** Called when the reader leaves without touching the photo. */
  onCancel: () => void;
  /** Caption of the staged batch; shown under the photo on the hub screen. */
  caption?: string;
  onCaptionChange?: (value: string) => void;
  /** «Отправить» from the hub: the caller commits the edit and sends the batch. */
  onSend?: (dataUrl: string | null) => void;
  /** «Фото 1 из 3» — the position inside the picked batch. */
  title?: string;
};

type View = "hub" | "crop" | "paint";

/**
 * Photo editor shell: four screens that share one working image.
 *
 *   hub   — the photo, the caption and the tool capsule (Telegram's preview);
 *   crop  — crop / straighten / flip / rotate, baked on «Обрезать»;
 *   paint — brush, arrow, blur, eraser and text plates, baked on ✓.
 *
 * Each tool bakes its result into the working image and returns to the hub, so
 * the reader always sees the current state and can chain tools freely. Nothing
 * is handed to the caller until they leave the editor with changes.
 */
export const PhotoEditor = ({
  src,
  onApply,
  onCancel,
  caption,
  onCaptionChange,
  onSend,
  title,
}: PhotoEditorProps) => {
  const [view, setView] = useState<View>("hub");
  const [current, setCurrent] = useState(src);
  const [edited, setEdited] = useState(false);

  const handleBack = useCallback(() => {
    if (edited) onApply(current);
    else onCancel();
  }, [edited, current, onApply, onCancel]);

  const handleSend = useCallback(() => {
    onSend?.(edited ? current : null);
  }, [onSend, edited, current]);

  // Escape steps back one screen; on the hub it leaves the editor entirely.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (view === "hub") {
        event.stopPropagation();
        handleBack();
        return;
      }
      setView("hub");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [view, handleBack]);

  const applyEdit = (dataUrl: string) => {
    setCurrent(dataUrl);
    setEdited(true);
    setView("hub");
  };

  return (
    <div className="pe-shell" role="dialog" aria-modal="true" aria-label="Редактор фото">
      {view === "hub" && (
        <PhotoEditorHub
          src={current}
          title={title}
          caption={caption}
          onCaptionChange={onCaptionChange}
          onBack={handleBack}
          onCrop={() => setView("crop")}
          onPaint={() => setView("paint")}
          onColor={() => {
            // Colour correction is the next tool in line; the slot exists now so
            // the capsule does not have to be rebuilt around it later.
            toast("Цветокоррекция скоро появится");
          }}
          onSend={onSend ? handleSend : undefined}
          edited={edited}
        />
      )}

      {view === "crop" && (
        <PhotoCropView src={current} onApply={applyEdit} onCancel={() => setView("hub")} />
      )}

      {view === "paint" && (
        <PhotoPaintView src={current} onApply={applyEdit} onCancel={() => setView("hub")} />
      )}
    </div>
  );
};

export default PhotoEditor;
