import type { Attachment } from "./types";
import type { StagedAttachment } from "./mediaStaging";
import { attachmentMetaOf } from "./attachmentUpload";
import { cacheAttachmentUrl } from "./attachmentBlobCache";

/**
 * The optimistic attachment of a staged file: a `local:` placeholder URL (never
 * fetched), the local object URL the tile paints, and the ring's starting
 * progress. Images carry their measured dimensions so the bubble reserves the
 * right box before the server's variants exist.
 */
export function optimisticAttachment(item: StagedAttachment): Attachment {
  return {
    url: `local:${item.id}`,
    type: item.type,
    name: item.file.name,
    size: item.file.size,
    mime: item.file.type || "application/octet-stream",
    ...(item.previewUrl ? { localPreviewUrl: item.previewUrl } : {}),
    uploadProgress: 0,
    ...(item.type === "image" && item.width && item.height
      ? { meta: JSON.stringify({ width: item.width, height: item.height }) }
      : {}),
  };
}

/**
 * Hands the local object URL to the attachment blob cache under the server's
 * preview key, so the moment the optimistic bubble is replaced by the server
 * row the picture is already there — no second fetch, no flash.
 */
export function seedStagedPreviewCache(attachment: Attachment, item: StagedAttachment): void {
  if (attachment.type !== "image" || !item.previewUrl) return;
  const meta = attachmentMetaOf(attachment);
  const previewKey = typeof meta.preview_key === "string" ? meta.preview_key : null;
  if (!previewKey) return;
  cacheAttachmentUrl(previewKey, item.previewUrl, item.file.size);
}
