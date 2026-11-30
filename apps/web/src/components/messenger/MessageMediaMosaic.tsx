import { useMemo } from "react";
import { Play } from "lucide-react";
import type { Attachment } from "./types";
import {
  getAttachmentAspectRatio,
  isAnimatedAttachment,
  parseImageMeta,
  rememberMeasuredAttachmentRatio,
  thumbHashToPlaceholderDataUrl,
  useAttachmentSource,
  useDelayedFlag,
  useLazyVisible,
  videoPosterKey,
} from "./attachmentMedia";
import { AttachmentProgressRing } from "./AttachmentProgressRing";
import { formatClipDuration } from "./mediaStaging";

export type MessageMediaMosaicProps = {
  attachments: Attachment[];
  onOpen: (index: number) => void;
};

function MosaicTile({ attachment, index, onOpen }: { attachment: Attachment; index: number; onOpen: (index: number) => void }) {
  const meta = useMemo(() => parseImageMeta(attachment), [attachment]);
  const isVideo = attachment.type === "video";
  const animated = isAnimatedAttachment(attachment);
  // A tile is a STILL frame, always an <img>: for a photo its preview, for a
  // clip its poster. Albums used to hand the poster (or the whole .mp4) to a
  // <video> element, which never fired `loadedmetadata` — the tile stayed on
  // its placeholder forever and the grid quietly downloaded clips it could not
  // display.
  const stillKey = isVideo ? videoPosterKey(attachment) : meta.preview_key || attachment.url;
  // A staged file is already on the device: its local object URL paints the
  // tile instantly, and the authenticated loader must not ask for a row that
  // the server has not received yet.
  const localPreviewUrl = attachment.localPreviewUrl ?? null;
  const { ref: nearRef, near } = useLazyVisible(Boolean(stillKey) || Boolean(localPreviewUrl));
  const source = useAttachmentSource(attachment, stillKey, near && !localPreviewUrl);
  const url = localPreviewUrl ?? source.url;
  // An animated clip autoplays in the grid once its tile is near; it rides the
  // same latch as the poster, so the tile keeps one observer instead of two.
  const clip = useAttachmentSource(attachment, attachment.url, animated && near && !localPreviewUrl);
  const progress = typeof attachment.uploadProgress === "number" ? attachment.uploadProgress : null;
  const isUploading = progress !== null && progress < 100;
  const placeholder = useMemo(
    () => thumbHashToPlaceholderDataUrl(meta.thumb_hash) ?? meta.lqip ?? null,
    [meta.thumb_hash, meta.lqip],
  );
  const isLoaded = Boolean(url);
  const showRing = useDelayedFlag(source.loading && !source.ready);
  const duration = meta.duration ?? null;

  const handleImageLoad = (event: React.SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    if (naturalWidth > 0 && naturalHeight > 0 && !attachment.meta) {
      rememberMeasuredAttachmentRatio(attachment, naturalWidth / naturalHeight);
    }
  };

  const setRefs = (node: HTMLButtonElement | null) => {
    nearRef.current = node;
  };

  return (
    <button
      ref={setRefs}
      type="button"
      className={`msg-media-mosaic-tile msg-attachment-image tile-${index + 1}${isLoaded ? " is-loaded" : " is-loading"}${source.instant ? " is-instant" : ""}`}
      onClick={() => onOpen(index)}
      aria-label={`Открыть ${attachment.name}`}
    >
      {placeholder && <img className="msg-attachment-lqip" src={placeholder} alt="" aria-hidden="true" />}
      {url && (
        <img
          className="msg-media-mosaic-image msg-attachment-preview"
          src={url}
          alt={attachment.name}
          decoding="async"
          onLoad={handleImageLoad}
        />
      )}
      {animated && clip.url && (
        <video
          className="msg-media-mosaic-image msg-media-mosaic-loop"
          src={clip.url}
          muted
          loop
          autoPlay
          playsInline
          preload="metadata"
          aria-hidden="true"
        />
      )}
      {!url && placeholder && <span className="msg-attachment-loading-shimmer" aria-hidden="true" />}
      {!url && !placeholder && <span className="msg-attachment-legacy-placeholder" aria-hidden="true">Открыть фото</span>}
      {isVideo && !animated && (
        <span className="msg-media-mosaic-video" aria-hidden="true">
          <Play size={22} fill="currentColor" />
          {duration !== null && <span className="msg-media-mosaic-duration">{formatClipDuration(duration)}</span>}
        </span>
      )}
      {showRing && <AttachmentProgressRing percent={source.progress} size={36} />}
      {isUploading && <AttachmentProgressRing percent={progress} size={40} />}
    </button>
  );
}

// Telegram's album geometry, simplified: 2 side-by-side squares, 3 = one
// large left + two stacked right, 4 = 2×2, 5/6 = 3 across in two rows. The
// container ratio is fixed per count so the grid never depends on the photos'
// own ratios (cover crops each tile, like Telegram).
function mosaicRatio(count: number): number {
  if (count === 2) return 2;
  if (count === 3) return 4 / 3;
  if (count === 4) return 1;
  return 4 / 3;
}

export function MessageMediaMosaic({ attachments, onOpen }: MessageMediaMosaicProps) {
  const count = Math.min(Math.max(attachments.length, 1), 6);
  const ratio = count === 1 ? getAttachmentAspectRatio(attachments[0]) : mosaicRatio(count);

  return (
    <div
      className={`msg-media-mosaic mosaic-count-${count}`}
      style={{ "--mosaic-ratio": ratio } as React.CSSProperties}
      data-count={count}
    >
      {attachments.slice(0, 6).map((attachment, index) => (
        <MosaicTile key={attachment.id || `${attachment.url}-${index}`} attachment={attachment} index={index} onOpen={onOpen} />
      ))}
    </div>
  );
}
