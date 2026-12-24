import { createPortal } from "react-dom";
import { PhotoEditor } from "@/components/PhotoEditor";
import { MediaSendPreview } from "./MediaSendPreview";
import type { StagedAttachment } from "./mediaStaging";

interface Props {
  previewOpen: boolean;
  editingPhoto: StagedAttachment | null;
  stagedItems: StagedAttachment[];
  previewCaption: string;
  previewCaptionDirty: boolean;
  draftPlain: string;
  photoEditorTitle?: string;
  onCaptionChange: (value: string) => void;
  onRemove: (id: string) => void;
  onReorder: (from: number, to: number) => void;
  onEdit: (item: StagedAttachment) => void;
  onAddMore: (files: File[]) => void;
  onSend: (override?: StagedAttachment[]) => void;
  onClose: () => void;
  onEditorApply: (dataUrl: string) => void;
  onEditorCancel: () => void;
  onEditorSend: (dataUrl: string) => void;
}

/**
 * Staged media overlays: the picked batch preview (owns the screen until
 * «Отправить») and the photo editor opened from a tile (portaled to the body
 * because the chat panel would trap it under the preview's stacking context).
 */
export function ChatMediaPreviewLayer({
  previewOpen,
  editingPhoto,
  stagedItems,
  previewCaption,
  previewCaptionDirty,
  draftPlain,
  photoEditorTitle,
  onCaptionChange,
  onRemove,
  onReorder,
  onEdit,
  onAddMore,
  onSend,
  onClose,
  onEditorApply,
  onEditorCancel,
  onEditorSend,
}: Props) {
  const caption = previewCaptionDirty ? previewCaption : draftPlain;
  return (
    <>
      {previewOpen && !editingPhoto && (
        <MediaSendPreview
          items={stagedItems}
          caption={caption}
          onCaptionChange={onCaptionChange}
          onRemove={onRemove}
          onReorder={onReorder}
          onEdit={onEdit}
          onAddMore={onAddMore}
          onSend={onSend}
          onClose={onClose}
          canSend={stagedItems.length > 0}
        />
      )}

      {editingPhoto?.previewUrl && createPortal(
        <div className="msp-editor-layer">
          <PhotoEditor
            src={editingPhoto.previewUrl}
            title={photoEditorTitle}
            caption={caption}
            onCaptionChange={onCaptionChange}
            onApply={onEditorApply}
            onCancel={onEditorCancel}
            onSend={onEditorSend}
          />
        </div>,
        document.body,
      )}
    </>
  );
}
