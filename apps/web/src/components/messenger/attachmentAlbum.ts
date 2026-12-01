import type { Attachment } from "./types";

/**
 * Telegram's album limit: one message carries at most ten visual attachments.
 * The renderer's mosaic and the composer's chunker must agree on this number,
 * and so must the backend (`validateAttachments` rejects more than ten).
 */
export const MAX_ALBUM_ATTACHMENTS = 10;

/** Split pending attachments into ordered message-sized album chunks. */
export function chunkAttachments(attachments: Attachment[], chunkSize = MAX_ALBUM_ATTACHMENTS): Attachment[][] {
  if (chunkSize <= 0 || attachments.length === 0) return [];
  const chunks: Attachment[][] = [];
  for (let index = 0; index < attachments.length; index += chunkSize) {
    chunks.push(attachments.slice(index, index + chunkSize));
  }
  return chunks;
}
