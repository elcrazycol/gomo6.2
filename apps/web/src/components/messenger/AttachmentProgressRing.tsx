import { memo } from "react";

/**
 * The per-file spinner of the optimistic bubble: a circular arc that really
 * fills up with the upload's byte progress. Telegram's model — the reader sees
 * how far the file has got instead of an abstract indefinite spinner.
 *
 * It is deliberately small and overlay-sized: it sits on top of the local
 * preview (photo/video tile) or beside a file card's icon and disappears the
 * moment the file reaches 100%.
 */
export const AttachmentProgressRing = memo(function AttachmentProgressRing({
  percent,
  size = 46,
  inline = false,
}: {
  percent: number;
  size?: number;
  /** Draws the ring without the dark plate (file cards already have a surface). */
  inline?: boolean;
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  const stroke = inline ? 2.5 : 3;
  const radius = (size - stroke * 2) / 2;
  const circumference = 2 * Math.PI * radius;
  const filled = (clamped / 100) * circumference;

  return (
    <span
      className={`attachment-progress-ring${inline ? " is-inline" : ""}`}
      style={{ width: size, height: size }}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped)}
      aria-label={`Загрузка ${Math.round(clamped)}%`}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          className="attachment-progress-track"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={stroke}
        />
        <circle
          className="attachment-progress-fill"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${filled} ${circumference - filled}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="attachment-progress-value">{Math.round(clamped)}</span>
    </span>
  );
});
