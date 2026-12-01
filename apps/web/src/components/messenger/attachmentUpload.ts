// ─── Attachment upload helpers ───────────────────────────────────────────────
// The upload starts only when the reader presses «Отправить» on the preview
// screen. Everything here works on an already-staged local file; there is no
// implicit picker/editor round-trip left in this path.
import type { Attachment } from "./types";
import type { StagedAttachment } from "./mediaStaging";
import { messengerApi } from "@/services/messengerApi";
import { prepareMessengerImage } from "@/lib/imageProcessing";

/**
 * Uploads one staged file and returns the server attachment.
 *
 * Images are compressed/processed first so the server returns preview variants.
 * Videos carry the trim/crop picked in the editor (`videoEdit`) — the server
 * applies it during transcoding, so the uploaded clip is already the final one.
 */
export async function uploadStagedAttachment(
  item: StagedAttachment,
  onProgress?: (percent: number) => void,
): Promise<Attachment> {
  const { file, type } = item;
  const prepared = type === "image" ? await prepareMessengerImage(file) : null;
  const uploadSource = prepared?.file ?? file;

  const uploaded = await messengerApi.uploadFile(
    uploadSource,
    (percent) => {
      // Real byte progress, capped below 100 until the server answers: the last
      // percent is reserved for the finished response.
      onProgress?.(Math.min(95, Math.max(2, percent)));
    },
    item.videoEdit ?? null,
  );
  onProgress?.(100);

  if (type === "image" && !uploaded.variants) {
    throw new Error("Сервер не вернул preview для изображения");
  }

  const imageMeta = type === "image" && uploaded.variants
    ? {
        width: uploaded.variants.width || item.width || 0,
        height: uploaded.variants.height || item.height || 0,
        preview_key: uploaded.variants.preview_key,
        // ThumbHash (~30 bytes) is the placeholder for new attachments — the
        // LQIP data URL (1-3KB) was dropped to keep the DB payload tiny. Old
        // messages still carry lqip and render through the fallback path.
        thumb_hash: uploaded.variants.thumb_hash,
        pipeline: "messenger-image-v2",
        source_size: file.size,
        stored_size: uploadSource.size,
      }
    : null;

  // Soundless clip (editor "GIF" mode): keep the flag so renderers can
  // autoplay/loop it without a player, plus the dimensions so the feed
  // reserves the box.
  const videoMeta = type === "video" && uploaded.video
    ? {
        ...(uploaded.video.animated ? { animated: true } : {}),
        ...(uploaded.video.width ? { width: uploaded.video.width } : {}),
        ...(uploaded.video.height ? { height: uploaded.video.height } : {}),
        // Length of the finished clip: the media grid labels the tile with it
        // instead of probing the video a second time.
        ...(uploaded.video.duration ? { duration: uploaded.video.duration } : {}),
        // The server's JPEG poster, so a grid can show a still frame instead of
        // trying to decode the clip as an image.
        ...(uploaded.video.poster_key ? { preview_key: uploaded.video.poster_key } : {}),
        // The poster's ThumbHash: the tile paints a real colour blur instantly
        // instead of a flat grey box while the poster downloads.
        ...(uploaded.video.thumb_hash ? { thumb_hash: uploaded.video.thumb_hash } : {}),
      }
    : null;

  const hasVideoMeta = videoMeta && Object.keys(videoMeta).length > 0;

  return {
    url: uploaded.path,
    type,
    name: file.name,
    size: uploadSource.size,
    mime: uploadSource.type || file.type || "application/octet-stream",
    ...(imageMeta
      ? { meta: JSON.stringify(imageMeta) }
      : hasVideoMeta
        ? { meta: JSON.stringify(videoMeta) }
        : {}),
  };
}

/** Parses the JSON `meta` of a just-uploaded attachment, defensively. */
export function attachmentMetaOf(attachment: Attachment): Record<string, unknown> {
  if (!attachment.meta) return {};
  try {
    const parsed = JSON.parse(attachment.meta) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
