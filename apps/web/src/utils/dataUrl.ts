// ─── data: URL helpers ──────────────────────────────────────────────────────
// Canvas output (the photo editor, croppers, avatar tools) is a `data:` URL.
// To upload it we need a Blob — but `fetch(dataUrl)` is NOT a safe way to get
// one: the production CSP sets `connect-src 'self' wss: …` (no `data:`), so the
// request is blocked and the whole save fails with a network error. Decoding the
// payload in memory needs no network at all and works under any CSP.

/**
 * Decode a `data:` URL into a Blob.
 *
 * Handles both base64 (`;base64,`) and percent-encoded payloads, and keeps the
 * declared MIME type. Throws for anything that is not a data URL, so a caller
 * cannot silently upload an empty blob.
 */
export function dataUrlToBlob(dataUrl: string): Blob {
  if (!dataUrl.startsWith("data:")) throw new Error("Not a data URL");
  const comma = dataUrl.indexOf(",");
  if (comma < 0) throw new Error("Malformed data URL");

  const header = dataUrl.slice("data:".length, comma);
  const payload = dataUrl.slice(comma + 1);
  const mime = header.split(";")[0] || "application/octet-stream";

  if (/;base64$/i.test(header)) {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  return new Blob([decodeURIComponent(payload)], { type: mime });
}

/** The file extension that matches a data URL's MIME type. */
export function dataUrlExtension(dataUrl: string): string {
  const header = dataUrl.slice(0, Math.max(0, dataUrl.indexOf(",")));
  const mime = header.slice("data:".length).split(";")[0] || "";
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  if (mime === "image/gif") return "gif";
  if (mime === "image/avif") return "avif";
  return "png";
}
