import { useCallback, useEffect, useState } from "react";
import { Play } from "lucide-react";
import {
  isAnimatedAttachment,
  parseImageMeta,
  thumbHashToPlaceholderDataUrl,
  useAttachmentSource,
  useDelayedFlag,
  useLazyVisible,
  videoPosterKey,
} from "./attachmentMedia";
import { AttachmentProgressRing } from "./AttachmentProgressRing";
import { AnimatedVideo } from "@/components/AnimatedVideo";
import { formatClipDuration } from "./mediaStaging";
import type { Attachment } from "./types";

type BubbleProps = {
  attachment: Attachment;
  /** Fires when the still frame is on screen (drives the parent's blur-up). */
  onReady?: () => void;
};

function useClipFacts(attachment: Attachment) {
  const meta = parseImageMeta(attachment);
  const placeholder = thumbHashToPlaceholderDataUrl(meta.thumb_hash) ?? meta.lqip ?? null;
  const duration = meta.duration ?? null;
  return { placeholder, duration };
}

/**
 * A clip in the feed, Telegram-style: a sharp still frame with a play button
 * and its length, and nothing else downloaded until the reader asks for it.
 *
 * The clip itself (up to 50 MB) is fetched only after the tap — before this,
 * the row pulled the whole `.mp4` through the authenticated blob pipeline just
 * to show a frame, and a grid tile could even hand a JPEG poster to a
 * `<video>` element and wait forever for metadata that never came.
 */
export function VideoBubble({ attachment, onReady }: BubbleProps) {
  const { placeholder, duration } = useClipFacts(attachment);
  const poster = useAttachmentSource(attachment, videoPosterKey(attachment), true);
  const [started, setStarted] = useState(false);
  const clip = useAttachmentSource(attachment, attachment.url, started);
  // `useAttachmentSource` hands back a cached blob URL even when it was not
  // asked to load (`enabled=false`), because the bytes are already on device.
  // For a clip that is exactly the trap: re-entering a chat mounted a <video>
  // with the cached src and `autoPlay` — playing the video on every visit
  // without a tap. The player exists only after the reader pressed play.
  const clipUrl = started ? clip.url : null;
  const showClipRing = useDelayedFlag(started && clip.loading && !clip.ready);
  const showPosterRing = useDelayedFlag(poster.loading && !poster.ready);

  useEffect(() => {
    if (poster.ready) onReady?.();
  }, [poster.ready, onReady]);

  const start = useCallback(() => setStarted(true), []);

  return (
    <div className={`msg-video-bubble${poster.ready ? " is-loaded" : ""}${poster.instant ? " is-instant" : ""}`}>
      {placeholder && !poster.ready && (
        <img className="msg-video-lqip" src={placeholder} alt="" aria-hidden="true" />
      )}
      {poster.url && (
        <img
          className="msg-video-poster"
          src={poster.url}
          alt={attachment.name}
          decoding="async"
        />
      )}

      {clipUrl ? (
        <video
          className="msg-video-player"
          src={clipUrl}
          controls
          autoPlay
          playsInline
          aria-label={attachment.name}
        />
      ) : (
        <button type="button" className="msg-video-play" onClick={start} aria-label={`Воспроизвести ${attachment.name}`}>
          <Play size={26} fill="currentColor" strokeWidth={0} />
        </button>
      )}

      {duration !== null && !clipUrl && (
        <span className="msg-video-duration">{formatClipDuration(duration)}</span>
      )}

      {showPosterRing && <AttachmentProgressRing percent={poster.progress} size={40} />}
      {showClipRing && <AttachmentProgressRing percent={clip.progress} size={40} />}
    </div>
  );
}

/**
 * A soundless short clip (Telegram's "GIF"): the poster paints instantly and
 * the loop starts on its own once the row is near the viewport.
 */
export function AnimatedBubble({ attachment, onReady }: BubbleProps) {
  const { placeholder } = useClipFacts(attachment);
  const animated = isAnimatedAttachment(attachment);
  const { ref, near } = useLazyVisible(true, "600px");
  const poster = useAttachmentSource(attachment, videoPosterKey(attachment), true);
  const clip = useAttachmentSource(attachment, attachment.url, animated && near);
  const showRing = useDelayedFlag(clip.loading && !clip.ready && near);

  useEffect(() => {
    if (poster.ready) onReady?.();
  }, [poster.ready, onReady]);

  return (
    <div
      ref={ref as React.RefObject<HTMLDivElement>}
      className={`msg-video-bubble is-animated${poster.ready ? " is-loaded" : ""}${poster.instant ? " is-instant" : ""}`}
    >
      {placeholder && !poster.ready && (
        <img className="msg-video-lqip" src={placeholder} alt="" aria-hidden="true" />
      )}
      {poster.url && (
        <img className="msg-video-poster" src={poster.url} alt="" decoding="async" />
      )}
      {clip.url && (
        <AnimatedVideo
          className="msg-video-loop"
          src={clip.url}
          interactive={false}
          ariaLabel={attachment.name}
        />
      )}
      {showRing && <AttachmentProgressRing percent={clip.progress} size={40} />}
    </div>
  );
}
