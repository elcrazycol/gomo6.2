import { useCallback, useMemo, useState, type CSSProperties } from "react";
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
import { calculateAlbumLayout, type AlbumTileRect } from "./albumLayout";
import { AttachmentProgressRing } from "./AttachmentProgressRing";
import { formatClipDuration } from "./mediaStaging";

/** Telegram's album gutter: 2px between tiles, flush at the outer edges. */
const TILE_GAP = 2;

export type MessageMediaMosaicProps = {
  attachments: Attachment[];
  onOpen: (index: number) => void;
};

function tileStyle(rect: AlbumTileRect): CSSProperties {
  // Gaps are carved out of the tile box, but never at the album's outer edge —
  // otherwise every album would show a 2px sliver of bubble on the right and
  // at the bottom.
  const touchesRight = rect.left + rect.width >= 0.999;
  const touchesBottom = rect.top + rect.height >= 0.999;
  return {
    left: `${rect.left * 100}%`,
    top: `${rect.top * 100}%`,
    width: touchesRight ? `${rect.width * 100}%` : `calc(${rect.width * 100}% - ${TILE_GAP}px)`,
    height: touchesBottom ? `${rect.height * 100}%` : `calc(${rect.height * 100}% - ${TILE_GAP}px)`,
  };
}

type MosaicTileProps = {
  attachment: Attachment;
  index: number;
  rect: AlbumTileRect;
  onOpen: (index: number) => void;
  onMeasured: (url: string, ratio: number) => void;
};

function MosaicTile({ attachment, index, rect, onOpen, onMeasured }: MosaicTileProps) {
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
    if (naturalWidth <= 0 || naturalHeight <= 0) return;
    const ratio = naturalWidth / naturalHeight;
    rememberMeasuredAttachmentRatio(attachment, ratio);
    // A legacy photo carries no width/height, so the album was laid out from a
    // guessed 4:3 box. Report the real ratio once and let the grid re-flow.
    if (!attachment.meta) onMeasured(attachment.url, ratio);
  };

  return (
    <button
      ref={(node) => {
        nearRef.current = node;
      }}
      type="button"
      style={tileStyle(rect)}
      className={`msg-media-mosaic-tile msg-attachment-image${isLoaded ? " is-loaded" : " is-loading"}${source.instant ? " is-instant" : ""}`}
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

/**
 * Telegram-style photo album: every row is justified to the full width, so a
 * tile keeps the photo's own aspect ratio instead of being squeezed into a
 * square. Two vertical photos therefore sit side by side in a taller box and
 * are shown whole, where the old fixed 2-column square grid cut half of each
 * away. Geometry comes from `calculateAlbumLayout` (see albumLayout.ts).
 */
export function MessageMediaMosaic({ attachments, onOpen }: MessageMediaMosaicProps) {
  // Legacy photos (no `meta.width/height`) report their real ratio after the
  // preview decodes; the album re-flows once instead of keeping the guess.
  const [measuredRatios, setMeasuredRatios] = useState<Record<string, number>>({});
  const handleMeasured = useCallback((url: string, ratio: number) => {
    setMeasuredRatios((prev) => (prev[url] ? prev : { ...prev, [url]: ratio }));
  }, []);

  const layout = useMemo(
    () => calculateAlbumLayout(
      attachments.map((attachment) => measuredRatios[attachment.url] ?? getAttachmentAspectRatio(attachment)),
    ),
    [attachments, measuredRatios],
  );

  return (
    <div
      className={`msg-media-mosaic mosaic-count-${attachments.length}`}
      style={{ aspectRatio: layout.aspectRatio }}
      data-count={attachments.length}
    >
      {attachments.map((attachment, index) => (
        <MosaicTile
          key={attachment.id || `${attachment.url}-${index}`}
          attachment={attachment}
          index={index}
          rect={layout.tiles[index]}
          onOpen={onOpen}
          onMeasured={handleMeasured}
        />
      ))}
    </div>
  );
}
