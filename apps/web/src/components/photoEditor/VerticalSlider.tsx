import { useCallback, useEffect, useRef } from "react";

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * Vertical size slider (brush width, font size). Dragging up grows the value,
 * and the thumb itself grows with it, so "bigger" reads as "higher" without a
 * label. Window-level move/up listeners keep a fast drag working after the
 * finger leaves the track.
 */
export function VerticalSlider({
  value,
  min,
  max,
  onChange,
  label,
  format,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  label: string;
  format?: (value: number) => string;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const updateRef = useRef<(clientY: number) => void>(() => {});
  const pct = clamp(((value - min) / (max - min)) * 100, 0, 100);
  const thumbSize = 12 + pct * 0.22;

  updateRef.current = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return;
    const ratio = clamp(1 - (clientY - rect.top) / rect.height, 0, 1);
    onChange(Math.round(min + ratio * (max - min)));
  };

  const handleWindowMove = useCallback((event: PointerEvent) => {
    if (draggingRef.current) updateRef.current(event.clientY);
  }, []);

  const stopDrag = useCallback(() => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    window.removeEventListener("pointermove", handleWindowMove);
    window.removeEventListener("pointerup", stopDrag);
    window.removeEventListener("pointercancel", stopDrag);
  }, [handleWindowMove]);

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    draggingRef.current = true;
    updateRef.current(event.clientY);
    window.addEventListener("pointermove", handleWindowMove);
    window.addEventListener("pointerup", stopDrag);
    window.addEventListener("pointercancel", stopDrag);
  }, [handleWindowMove, stopDrag]);

  useEffect(() => stopDrag, [stopDrag]);

  return (
    <div className="pe-vsize">
      <div
        ref={trackRef}
        className="pe-vsize-track-wrap"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Math.round(value)}
        onPointerDown={handlePointerDown}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp") onChange(clamp(value + 1, min, max));
          if (event.key === "ArrowDown") onChange(clamp(value - 1, min, max));
        }}
      >
        <div className="pe-vsize-track">
          <div className="pe-vsize-fill" style={{ height: `${pct}%` }} />
        </div>
        <div
          className="pe-vsize-thumb"
          style={{ width: thumbSize, height: thumbSize, bottom: `calc(${pct}% - ${thumbSize / 2}px)` }}
        />
      </div>
      <span className="pe-vsize-value">{format ? format(value) : value}</span>
    </div>
  );
}
