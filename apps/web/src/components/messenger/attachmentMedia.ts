import { useEffect, useRef, useState, type CSSProperties } from "react";
import { thumbHashToDataURL } from "thumbhash";
import { storageUrl } from "@/utils/storage";
import { apiClient } from "@/integrations/api/client";
import {
  getAttachmentAspectRatio as getCachedAspectRatio,
  rememberAttachmentAspectRatio,
  fallbackAttachmentAspectRatio,
} from "@/utils/attachmentRatioCache";
import {
  getCachedAttachmentUrl,
  getOrLoadAttachmentUrl,
  releaseAttachmentUrl,
  retainAttachmentUrl,
  subscribeAttachmentProgress,
} from "./attachmentBlobCache";
import type { Attachment } from "./types";

// ─── Shared media helpers ───────────────────────────────────────────────────
// Extracted from MessageContent so the carousel and the lightbox can reuse the
// exact same fetch/auth/ratio logic without circular imports.

export function parseImageMeta(attachment: Attachment): {
  width?: number;
  height?: number;
  preview_key?: string;
  lqip?: string;
  thumb_hash?: string;
  /** Length of a clip in seconds (videos only). */
  duration?: number;
} {
  if (!attachment.meta) return {};
  try {
    const parsed = JSON.parse(attachment.meta) as Record<string, unknown>;
    return {
      ...(typeof parsed.width === "number" ? { width: parsed.width } : {}),
      ...(typeof parsed.height === "number" ? { height: parsed.height } : {}),
      ...(typeof parsed.preview_key === "string" ? { preview_key: parsed.preview_key } : {}),
      ...(typeof parsed.lqip === "string" && parsed.lqip.startsWith("data:image/") ? { lqip: parsed.lqip } : {}),
      ...(typeof parsed.thumb_hash === "string" ? { thumb_hash: parsed.thumb_hash } : {}),
      ...(typeof parsed.duration === "number" && parsed.duration > 0 ? { duration: parsed.duration } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * The still frame a clip shows in the feed: its stored poster. Every processed
 * video has one at `<key>.poster.jpg`, even when the meta predates the field —
 * so a grid tile never has to download the clip itself to show something.
 */
export function videoPosterKey(attachment: Attachment): string {
  const parsed = parseImageMeta(attachment);
  return parsed.preview_key || `${attachment.url}.poster.jpg`;
}

// The placeholder PNG for a ThumbHash is pure CPU (atob + PNG assembly) and the
// same hash repeats on every render of every row, so memoize it.
const placeholderCache = new Map<string, string | null>();

/**
 * Render a ThumbHash (base64, ~30 bytes) as a small colored PNG data URL that
 * paints instantly — the placeholder for every new messenger image. Pure JS
 * (no canvas), so it works anywhere and costs nothing on re-renders when
 * memoized by the caller. Returns null for missing/garbage hashes (legacy
 * attachments fall back to their LQIP instead).
 */
export function thumbHashToPlaceholderDataUrl(thumbHash?: string): string | null {
  if (!thumbHash) return null;
  const cached = placeholderCache.get(thumbHash);
  if (cached !== undefined) return cached;
  let result: string | null = null;
  try {
    const binary = atob(thumbHash);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    result = thumbHashToDataURL(bytes);
  } catch {
    result = null;
  }
  placeholderCache.set(thumbHash, result);
  return result;
}

const decodeImageWithTimeout = async (url: string, timeoutMs = 8000): Promise<boolean> => {
  const image = new Image();
  image.src = url;
  if (typeof image.decode !== "function") return true;

  let timer: number | undefined;
  try {
    await Promise.race([
      image.decode(),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error("Image decode timed out")), timeoutMs);
      }),
    ]);
    return true;
  } catch {
    // A slow (or unsupported) decode must never fail the load: the <img> can
    // still paint the bytes itself, just without the head start.
    return false;
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
};

/**
 * Read a response body while reporting real byte progress. `Content-Length` is
 * present for every storage object (the API streams a decrypted blob), so the
 * ring shows actual percentages instead of an abstract spinner. Environments
 * without a stream (or a chunked response) fall back to a single read.
 */
async function readBlobWithProgress(
  response: Response,
  onProgress: (percent: number) => void,
): Promise<Blob> {
  const total = Number(response.headers.get("Content-Length") ?? 0);
  const body = response.body as ReadableStream<Uint8Array> | null;
  if (!body || typeof body.getReader !== "function" || !Number.isFinite(total) || total <= 0) {
    return response.blob();
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      chunks.push(value);
      received += value.byteLength;
      // 100 is reserved for "decoded and on screen".
      onProgress(Math.min(99, Math.round((received / total) * 100)));
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Already released by an abort.
    }
  }
  return new Blob(chunks as unknown as BlobPart[], {
    type: response.headers.get("Content-Type") ?? "",
  });
}

/**
 * Fetch an authenticated attachment and hand the object URL to the LRU cache.
 * Shared by concurrent callers through `getOrLoadAttachmentUrl`, so the
 * at-rest decryption runs once per key.
 */
async function loadAttachmentBlob(
  key: string,
  signal: AbortSignal,
  onProgress: (percent: number) => void,
): Promise<{ url: string; bytes: number } | null> {
  const sourceUrl = storageUrl("uploads", key);
  const token = apiClient.getToken();
  if (!sourceUrl || (!token && !apiClient.getCSRFToken())) return null;

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let candidateUrl: string | null = null;
    try {
      const response = await fetch(sourceUrl, {
        credentials: "include",
        signal,
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
      if (!response.ok) {
        const permanent = response.status === 401 || response.status === 403 || response.status === 404;
        const error = new Error(`Attachment request failed: ${response.status}`);
        if (permanent) {
          // A missing/forbidden object will not appear on the second try:
          // retrying only delays the placeholder by a second.
          if (!signal.aborted) console.debug("Attachment preview unavailable", error);
          return null;
        }
        throw error;
      }
      const blob = await readBlobWithProgress(response, onProgress);
      if (signal.aborted) return null;
      candidateUrl = URL.createObjectURL(blob);

      // Decode before swapping the URL into the DOM: the blur-up transition
      // then begins with a renderable frame instead of a blank box.
      if (blob.type.startsWith("image/")) {
        await decodeImageWithTimeout(candidateUrl);
      }
      if (signal.aborted) {
        URL.revokeObjectURL(candidateUrl);
        return null;
      }
      return { url: candidateUrl, bytes: blob.size };
    } catch (error) {
      if (candidateUrl) URL.revokeObjectURL(candidateUrl);
      lastError = error;
      if (signal.aborted || attempt === 2) break;
      await new Promise((resolve) => window.setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  if (!signal.aborted) console.debug("Attachment preview failed after retries", lastError);
  return null;
}

/** What a media row needs to paint itself, in one object. */
export type AttachmentSource = {
  /** Object URL of the bytes, or null while they are not available yet. */
  url: string | null;
  /** Download progress 0–100 of the bytes behind `url`. */
  progress: number;
  /** A download is in flight. */
  loading: boolean;
  /** The URL was already in memory when the row mounted: paint it sharp on the
   *  first frame, with no blur-up and no spinner. */
  instant: boolean;
  /** A renderable, already-decoded URL exists. */
  ready: boolean;
};

function initialSource(key: string): AttachmentSource & { key: string } {
  const cached = getCachedAttachmentUrl(key);
  return {
    key,
    url: cached,
    progress: cached ? 100 : 0,
    loading: false,
    instant: Boolean(cached),
    ready: Boolean(cached),
  };
}

/**
 * Resolve an authenticated attachment key to a displayable object URL.
 *
 * Two behaviours make the feed feel like Telegram:
 *
 *  - a URL already in memory is used **synchronously** on mount, so scrolling
 *    back to a photo paints it sharp in the first frame instead of replaying
 *    the placeholder and its transition;
 *  - once a URL exists it is **never dropped** while the row is mounted. The
 *    old version reset the URL whenever the row scrolled out of the observer
 *    window, which is exactly why a photo came back blurred until the list was
 *    nudged.
 */
export function useAttachmentSource(
  attachment: Attachment,
  requestedKey: string = attachment.url,
  enabled = true,
): AttachmentSource {
  const [state, setState] = useState<AttachmentSource & { key: string }>(() => initialSource(requestedKey));

  useEffect(() => {
    const cached = getCachedAttachmentUrl(requestedKey);
    if (cached) {
      retainAttachmentUrl(requestedKey);
      setState((prev) => (prev.key === requestedKey && prev.url === cached
        ? prev
        : { key: requestedKey, url: cached, progress: 100, loading: false, instant: true, ready: true }));
      return () => releaseAttachmentUrl(requestedKey);
    }

    // Nothing cached for this key: never keep a different attachment's picture.
    setState((prev) => (prev.key === requestedKey && prev.url === null && !prev.loading
      ? prev
      : { key: requestedKey, url: null, progress: 0, loading: false, instant: false, ready: false }));

    if (!enabled) return;

    let active = true;
    setState((prev) => ({ ...prev, key: requestedKey, loading: true }));

    const unsubscribe = subscribeAttachmentProgress(requestedKey, (progress) => {
      if (!active) return;
      setState((prev) => (prev.url ? prev : { ...prev, progress }));
    });

    const { promise, release } = getOrLoadAttachmentUrl(requestedKey, (signal, onProgress) =>
      loadAttachmentBlob(requestedKey, signal, onProgress));
    promise
      .then((url) => {
        if (!active) return;
        if (url) setState({ key: requestedKey, url, progress: 100, loading: false, instant: false, ready: true });
        else setState((prev) => ({ ...prev, loading: false }));
      })
      .catch(() => {
        if (active) setState((prev) => ({ ...prev, loading: false }));
      });

    return () => {
      active = false;
      unsubscribe();
      release();
    };
  }, [attachment.url, requestedKey, enabled]);

  return state;
}

/**
 * Backwards-compatible wrapper: callers that only need the URL (voice notes,
 * profile media, lightbox thumbnails) keep their simple signature.
 */
export function useAuthenticatedAttachmentUrl(
  attachment: Attachment,
  requestedKey: string = attachment.url,
  enabled = true,
): string | null {
  return useAttachmentSource(attachment, requestedKey, enabled).url;
}

/**
 * One-way "has this row ever come near the viewport" latch.
 *
 * It is deliberately a latch and not a live visibility flag: starting a
 * download when a row approaches is useful, aborting it when the row leaves is
 * not — the reader is usually still scrolling toward it, and a photo that was
 * half downloaded would start over. The margin is generous (1200px) so the
 * bytes are already in flight by the time the picture is actually on screen.
 */
export function useLazyVisible<T extends Element>(enabled = true, margin = "1200px") {
  const ref = useRef<T | null>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (!enabled || near) return;
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      setNear(true);
      observer.disconnect();
    }, { rootMargin: margin });
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, margin, near]);

  return { ref, near };
}

/**
 * True only once `value` has stayed true for `delayMs`. Used for download
 * rings: a photo that arrives from the browser cache in 40ms must not flash a
 * spinner for one frame.
 */
export function useDelayedFlag(value: boolean, delayMs = 140): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!value) {
      setOn(false);
      return;
    }
    const timer = window.setTimeout(() => setOn(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return on;
}

/** A soundless short clip the server flagged as animated (GIF-like). */
export function isAnimatedAttachment(attachment: Attachment): boolean {
  if (attachment.type !== "video" || !attachment.meta) return false;
  try {
    return (JSON.parse(attachment.meta) as { animated?: unknown }).animated === true;
  } catch {
    return false;
  }
}

export function getAttachmentAspectRatio(attachment: Attachment): number {
  const parsed = parseImageMeta(attachment);
  if (parsed.width && parsed.height && parsed.width > 0 && parsed.height > 0) {
    return parsed.width / parsed.height;
  }

  // Old photos have no width/height in the payload. Use the remembered ratio
  // from a previous session so the reserved space matches on re-opens.
  const remembered = getCachedAspectRatio(attachment.url);
  if (remembered !== null) return remembered;

  return attachment.type === "video" ? 16 / 9 : 4 / 3;
}

/**
 * Stable display size for a single image bubble. The box is sized from the
 * attachment's own width/height ratio ONLY — no visual-viewport reactivity,
 * no max-height clamp fighting the aspect-ratio. The keyboard / URL-bar
 * resizes (which shrink `visualViewport.height` on mobile) can no longer
 * reflow every photo in the list; the reserved space stays put and the row
 * never changes height. `width` is expressed as `min(100%, Xpx)` so the chat
 * column still shrinks the image on narrow screens without breaking the box.
 *
 * Legacy images without meta keep the remembered/fallback ratio; the box
 * corrects once on first load (see rememberMeasuredAttachmentRatio).
 */
export function getAttachmentDisplayStyle(
  ratio: number,
  opts: { maxWidth?: number; maxHeight?: number } = {},
): CSSProperties {
  const maxWidth = opts.maxWidth ?? 640;
  const maxHeight = opts.maxHeight ?? 480;
  // Tall images cap their WIDTH (never their height) so the aspect-ratio box
  // always matches the real proportions: width = min(maxWidth, maxHeight*ratio).
  const boxWidth = Math.min(maxWidth, Math.max(1, maxHeight * ratio));
  // A pixel width (not `min(100%, Xpx)`) is deliberate: the media bubble is
  // `fit-content`, and a percentage width contributes ZERO to intrinsic
  // sizing — the whole photo bubble collapsed to 0×0 on mobile. `max-width`
  // still keeps the box inside the chat column on narrow screens.
  return {
    width: `${Math.round(boxWidth)}px`,
    maxWidth: "100%",
    aspectRatio: ratio,
    "--attachment-ratio": ratio,
  } as CSSProperties;
}

export function rememberMeasuredAttachmentRatio(attachment: Attachment, ratio: number): void {
  if (ratio <= 0 || !Number.isFinite(ratio)) return;
  rememberAttachmentAspectRatio(
    attachment.url,
    ratio,
    fallbackAttachmentAspectRatio(attachment.type === "video" ? "video" : "image"),
  );
}
