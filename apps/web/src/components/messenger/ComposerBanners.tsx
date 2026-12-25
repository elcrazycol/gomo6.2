import { CornerDownRight, Pencil, X } from "lucide-react";
import type { Attachment, MessageView, UploadingFile } from "./types";
import { messengerPlainPreview } from "./messengerRichTextUtils";
import { parseStickerPayload } from "./core/stickers";
import { formatFileSize, getAttachmentIcon } from "./core/display";

interface Props {
  replyToMessage?: MessageView | null;
  replySenderLabel?: string;
  onCancelReply?: () => void;
  isEditing: boolean;
  onCancelEdit?: () => void;
  uploadingFiles: UploadingFile[];
  pendingAttachments: Attachment[];
  onRemoveAttachment: (index: number) => void;
  onFocusEditor: () => void;
}

/** Reply/edit headers + in-flight upload chips + pending attachment chips. */
export function ComposerBanners({
  replyToMessage,
  replySenderLabel,
  onCancelReply,
  isEditing,
  onCancelEdit,
  uploadingFiles,
  pendingAttachments,
  onRemoveAttachment,
  onFocusEditor,
}: Props) {
  return (
    <>
      {replyToMessage && (
        <div className="composer-reply-banner">
          <CornerDownRight size={14} style={{ color: "oklch(var(--primary))", flexShrink: 0 }} />
          <span className="reply-label">{replySenderLabel}</span>
          <span className="reply-text">
            {parseStickerPayload(replyToMessage.payload)
              ? "Стикер"
              : messengerPlainPreview(replyToMessage.content, 120)}
          </span>
          {/* The ✕ must NOT steal focus from the editor: the browser's mousedown
              default would blur it (dismissing the iOS keyboard) and leave a
              focus ring. preventDefault cancels that; the click still fires and
              the editor is re-focused synchronously in the same gesture. */}
          <button
            type="button"
            className="composer-reply-cancel"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onCancelReply?.();
              onFocusEditor();
            }}
            aria-label="Отменить ответ"
          >
            <X size={14} />
          </button>
        </div>
      )}
      {isEditing && (
        <div className="composer-edit-banner">
          <Pencil size={13} />
          <span>Редактирование</span>
          <button
            type="button"
            className="composer-edit-cancel"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onCancelEdit?.();
              onFocusEditor();
            }}
            aria-label="Отменить"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Uploading files progress */}
      {uploadingFiles.length > 0 && (
        <div className="composer-attachments-preview">
          {uploadingFiles.map((file) => (
            <div key={file.id} className="composer-uploading-chip">
              <span className="composer-attachment-icon">{getAttachmentIcon(file.type)}</span>
              <span className="composer-uploading-info">
                <span className="composer-attachment-name">{file.name}</span>
                <span className="composer-uploading-bar">
                  <span className="composer-uploading-bar-fill" style={{ width: `${file.percent}%` }} />
                </span>
              </span>
              <span className="composer-uploading-pct">{file.percent}%</span>
            </div>
          ))}
        </div>
      )}

      {/* Pending attachments preview */}
      {pendingAttachments.length > 0 && (
        <div className="composer-attachments-preview">
          {pendingAttachments.map((att, i) => (
            <div key={i} className="composer-attachment-chip">
              <span className="composer-attachment-icon">{getAttachmentIcon(att.type)}</span>
              <span className="composer-attachment-name">{att.name}</span>
              <span className="composer-attachment-size">{formatFileSize(att.size)}</span>
              <button
                type="button"
                className="composer-attachment-remove"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onRemoveAttachment(i)}
                aria-label="Удалить"
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
