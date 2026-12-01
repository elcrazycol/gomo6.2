// ─── Media staging (local-only attachments before the send) ──────────────────
// The paperclip / paste / drop path no longer uploads anything: picked files
// stay on the device as `StagedAttachment`s, the preview screen edits and
// reorders them, and only the explicit «Отправить» starts the upload. This
// module owns the local file → staged item conversion and the client-side
// validation that used to fail silently inside the upload loop.
import { toast } from "sonner";
import type { Attachment } from "./types";
import type { VideoEdit } from "@/components/videoEditor/types";

/** Mirrors the backend's upload cap (`maxUploadBytes`). */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/**
 * Mirrors `allowedUploadExtensions` on the backend. Validating here means an
 * unsupported file is refused with a toast at pick time instead of uploading
 * for a while and then failing silently.
 */
export const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  // Images
  ".jpg", ".jpeg", ".png", ".gif", ".webp",
  // Video
  ".mp4", ".webm", ".mov", ".m4v",
  // Audio
  ".mp3", ".ogg", ".wav", ".flac", ".m4a", ".aac", ".weba",
  // Documents
  ".pdf", ".txt", ".md",
  ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".odt", ".ods", ".odp", ".csv", ".json", ".rtf", ".epub",
  // Archives
  ".zip", ".rar", ".7z", ".tar", ".gz",
]);

/** What the preview's «+» picker and the composer's hidden input accept. */
export const STAGE_ACCEPT = [
  "image/*", "video/*", "audio/*",
  ...Array.from(ALLOWED_UPLOAD_EXTENSIONS),
].join(",");

/** One picked file, still entirely local. */
export type StagedAttachment = {
  id: string;
  file: File;
  type: Attachment["type"];
  /** `blob:` URL for image/video previews; null for documents and audio. */
  previewUrl: string | null;
  width?: number;
  height?: number;
  /** Video length in seconds (from local metadata, no server round-trip). */
  duration?: number;
  /** Trim/crop picked in the video editor; applied by the server on upload. */
  videoEdit?: VideoEdit | null;
  /** The file went through the photo/video editor (shows an «изм.» badge). */
  edited?: boolean;
};

export function detectAttachmentType(file: File): Attachment["type"] {
  // GIFs are transcoded to silent mp4 server-side, so they take the video path.
  if (file.type === "image/gif") return "video";
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("audio/")) return "audio";
  return "file";
}

function extensionOf(name: string): string {
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index).toLowerCase() : "";
}

/**
 * Filters a pick down to the files the server will actually accept, telling the
 * reader why the others were dropped. Returns the accepted subset in order.
 */
export function validatePickedFiles(files: File[]): File[] {
  const accepted: File[] = [];
  for (const file of files) {
    if (file.size <= 0) continue;
    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error(`«${file.name}» больше 50 МБ — прикрепите файл поменьше`);
      continue;
    }
    if (!ALLOWED_UPLOAD_EXTENSIONS.has(extensionOf(file.name))) {
      toast.error(`Формат «${file.name}» не поддерживается`);
      continue;
    }
    accepted.push(file);
  }
  return accepted;
}

function createPreviewUrl(file: File): string | null {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return null;
  return URL.createObjectURL(file);
}

function readMediaMeta(
  url: string,
  type: Attachment["type"],
): Promise<Pick<StagedAttachment, "width" | "height" | "duration">> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: Pick<StagedAttachment, "width" | "height" | "duration">) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    // Metadata is a nicety: a browser that never fires the event must not hold
    // the picker hostage (jsdom, a codec it cannot decode).
    const timer = setTimeout(() => finish({}), 2500);

    if (type === "image") {
      const image = new Image();
      image.onload = () => {
        clearTimeout(timer);
        finish({
          ...(image.naturalWidth ? { width: image.naturalWidth } : {}),
          ...(image.naturalHeight ? { height: image.naturalHeight } : {}),
        });
      };
      image.onerror = () => {
        clearTimeout(timer);
        finish({});
      };
      image.src = url;
      return;
    }

    if (type === "video") {
      const video = document.createElement("video");
      video.preload = "metadata";
      video.muted = true;
      video.onloadedmetadata = () => {
        clearTimeout(timer);
        finish({
          ...(video.videoWidth ? { width: video.videoWidth } : {}),
          ...(video.videoHeight ? { height: video.videoHeight } : {}),
          ...(Number.isFinite(video.duration) && video.duration > 0 ? { duration: video.duration } : {}),
        });
      };
      video.onerror = () => {
        clearTimeout(timer);
        finish({});
      };
      video.src = url;
      return;
    }

    clearTimeout(timer);
    finish({});
  });
}

let stagedSequence = 0;

/** Turns one picked file into a local preview item. Never uploads. */
export async function stageFile(file: File): Promise<StagedAttachment> {
  const type = detectAttachmentType(file);
  const previewUrl = type === "image" || type === "video" ? createPreviewUrl(file) : null;
  const meta = previewUrl ? await readMediaMeta(previewUrl, type) : {};
  stagedSequence += 1;
  return {
    id: `st_${Date.now().toString(36)}_${stagedSequence}_${Math.random().toString(36).slice(2, 6)}`,
    file,
    type,
    previewUrl,
    ...meta,
  };
}

/** Stages a batch, preserving the picker's order. */
export async function stageFiles(files: File[]): Promise<StagedAttachment[]> {
  const staged: StagedAttachment[] = [];
  for (const file of files) {
    staged.push(await stageFile(file));
  }
  return staged;
}

/** Frees the local preview of an item that will never be shown again. */
export function releaseStaged(item: StagedAttachment): void {
  if (!item.previewUrl) return;
  if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(item.previewUrl);
  }
}

export function releaseStagedList(items: StagedAttachment[]): void {
  items.forEach(releaseStaged);
}

/** `0:17` / `1:02:03` — the tile badge for a clip's length. */
export function formatClipDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}
