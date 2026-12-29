import { useEffect, useMemo, useState } from "react";
import { Play } from "lucide-react";
import type { SharedAttachment } from "@/services/messengerApi";
import type { Attachment } from "../types";
import { useAuthenticatedAttachmentUrl } from "../attachmentMedia";

/**
 * Clip lengths probed from the video itself, by attachment id. Uploads carry
 * their duration in the meta (the server measured the finished file), but
 * anything older than that field has to be asked once — and a media grid must
 * not pay for the same probe twice per session.
 */
const probedVideoDurations = new Map<string, number>();

/** `0:20` / `1:05` — the tile badge, not a player clock. */
const formatClipLength = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

export function SharedMediaTile({ item, onOpen }: { item: SharedAttachment; onOpen: () => void }) {
  const meta = useMemo(() => {
    if (!item.meta) return {} as { preview_key?: string; thumb_hash?: string; lqip?: string; duration?: number };
    try {
      return JSON.parse(item.meta) as { preview_key?: string; thumb_hash?: string; lqip?: string; duration?: number };
    } catch {
      return {};
    }
  }, [item.meta]);

  const attachment = useMemo<Attachment>(() => ({
    id: item.id,
    url: item.url,
    type: item.type === "video" ? "video" : "image",
    name: item.name,
    size: item.size,
    mime: item.mime,
    meta: item.meta,
  }), [item]);

  const isVideo = item.type === "video";
  const metaDuration = typeof meta.duration === "number" && meta.duration > 0 ? meta.duration : null;
  const [probedDuration, setProbedDuration] = useState<number | null>(
    () => probedVideoDurations.get(item.id) ?? null,
  );
  const needsProbe = isVideo && metaDuration === null && probedDuration === null;

  // The thumbnail is always a still frame: the stored poster for a video, the
  // image itself otherwise. (Old uploads predate `preview_key` in the meta, but
  // every processed clip got a `<key>.poster.jpg` next to it.)
  const posterKey = meta.preview_key || (isVideo ? `${item.url}.poster.jpg` : item.url);
  const src = useAuthenticatedAttachmentUrl(attachment, posterKey, true);
  // Reading the length off the clip needs the clip itself — only fetched when
  // the meta has no duration and the session has not probed it yet.
  const videoSrc = useAuthenticatedAttachmentUrl(attachment, item.url, needsProbe);

  // Older uploads predate the meta field: read the length off the clip's own
  // metadata (a small range request, once per attachment per session).
  useEffect(() => {
    if (!needsProbe || !videoSrc) return;
    let cancelled = false;
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    const settle = (seconds: number) => {
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute("src");
      if (cancelled) return;
      const value = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
      probedVideoDurations.set(item.id, value);
      setProbedDuration(value);
    };
    video.onloadedmetadata = () => settle(video.duration);
    video.onerror = () => settle(0);
    video.src = videoSrc;
    return () => {
      cancelled = true;
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute("src");
    };
  }, [needsProbe, videoSrc, item.id]);

  const clipLength = metaDuration ?? (probedDuration && probedDuration > 0 ? probedDuration : null);

  return (
    <button type="button" className="user-info-media-tile" onClick={onOpen} title={item.name}>
      {src ? (
        <img src={src} alt={item.name} loading="lazy" decoding="async" />
      ) : (
        <span className="user-info-media-placeholder" aria-hidden="true" />
      )}
      {isVideo && (
        // Same thumbnail as a photo, with the clip's badge in the bottom-left
        // corner: a filled triangle and how long it runs.
        <span className="user-info-media-badge" aria-hidden="true">
          <Play size={9} fill="currentColor" strokeWidth={0} />
          {clipLength !== null && <span>{formatClipLength(clipLength)}</span>}
        </span>
      )}
    </button>
  );
}
