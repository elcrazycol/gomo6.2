export const MAX_LENGTH = 4000;
export const TYPING_DEBOUNCE_MS = 1000;
// The document picker's allow-list, mirroring the backend's upload allow-list.
// Images/videos are deliberately absent: a native picker can only include
// types, never exclude them, so the "Файл" source biases towards documents
// instead of reopening the gallery with every photo in it.
export const DOCUMENT_ACCEPT = [
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".odt", ".ods", ".odp", ".csv", ".json", ".txt", ".md", ".rtf", ".epub",
  ".zip", ".rar", ".7z", ".tar", ".gz",
  // Audio files are files too: the gallery tile only covers photos and
  // videos, so this is the only way to send a track from the phone.
  ".mp3", ".ogg", ".wav", ".flac", ".m4a", ".aac",
].join(",");
// Duration of the attach sheet's exit slide (240ms) before it unmounts.
export const EMOJI_EXIT_MS = 240;

/**
 * Extract files pasted via Ctrl+V. clipboardData.items is the source of truth
 * (a pasted screenshot appears in both `files` and `items` — using items first
 * avoids attaching the same image twice); `files` is the fallback for browsers
 * that only populate it (e.g. Firefox for files copied from disk).
 */
export function getPastedFiles(e: React.ClipboardEvent<HTMLElement>): File[] {
  const items = e.clipboardData?.items;
  if (items && items.length > 0) {
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file") {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) return files;
  }
  return Array.from(e.clipboardData?.files ?? []);
}

