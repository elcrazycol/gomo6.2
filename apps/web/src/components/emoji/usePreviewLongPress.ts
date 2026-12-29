import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

export interface PreviewLongPressOptions<T> {
  /** Delay before a stationary press opens the centred preview. */
  delayMs?: number;
  /** Movement before the preview opens is treated as a scroll and cancels it. */
  moveCancelPx?: number;
  /** Resolve a tile key from `data-preview-key` to the preview payload. */
  lookup: (key: string) => T | null;
}

interface ActivePress {
  pointerId: number;
  key: string;
  startX: number;
  startY: number;
  previewing: boolean;
}

/**
 * Shared long-press preview controller for emoji/sticker grids.
 *
 * - Press and hold: opens the centred preview after `delayMs`.
 * - Move before it opens: cancels (the grid scrolls normally).
 * - Move after it opens: finds the tile under the finger via
 *   `elementFromPoint` + `data-preview-key`, and switches the preview instead
 *   of dismissing it. Touch scrolling is suppressed while previewing so the
 *   preview stays pinned under the finger.
 * - Release: closes the preview and suppresses the synthetic click so the
 *   inspected tile is not picked/sent.
 *
 * Tile elements must carry `data-preview-key={key}` and call
 * `startPress(event, key)`; their click handler calls `consumeClick()`.
 */
export function usePreviewLongPress<T>({
  delayMs = 420,
  moveCancelPx = 8,
  lookup,
}: PreviewLongPressOptions<T>) {
  const [preview, setPreview] = useState<T | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);

  const lookupRef = useRef(lookup);
  lookupRef.current = lookup;
  const timerRef = useRef<number | null>(null);
  const pressRef = useRef<ActivePress | null>(null);
  const listenersRef = useRef<{
    move: (event: PointerEvent) => void;
    end: (event: PointerEvent) => void;
  } | null>(null);
  const suppressClickUntilRef = useRef(0);
  const clickConsumedWhilePreviewingRef = useRef(false);
  const touchBlockerRef = useRef<((event: TouchEvent) => void) | null>(null);

  const removeListeners = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const listeners = listenersRef.current;
    if (listeners) {
      window.removeEventListener("pointermove", listeners.move);
      window.removeEventListener("pointerup", listeners.end);
      window.removeEventListener("pointercancel", listeners.end);
      listenersRef.current = null;
    }
    if (touchBlockerRef.current) {
      window.removeEventListener("touchmove", touchBlockerRef.current);
      touchBlockerRef.current = null;
    }
  }, []);

  const clear = useCallback(() => {
    removeListeners();
    pressRef.current = null;
    setPreview(null);
    setPreviewKey(null);
  }, [removeListeners]);

  const closeAfterInteraction = useCallback(() => {
    const wasPreviewing = Boolean(pressRef.current?.previewing);
    removeListeners();
    pressRef.current = null;
    if (wasPreviewing) {
      // A release after a long press (or a drag across tiles) must not fire
      // the tile's click action. If a click was already consumed during the
      // press (synthetic click order differs across engines/tests), do not
      // poison the next real tap after release.
      suppressClickUntilRef.current = clickConsumedWhilePreviewingRef.current
        ? 0
        : performance.now() + 400;
      clickConsumedWhilePreviewingRef.current = false;
    }
    setPreview(null);
    setPreviewKey(null);
  }, [removeListeners]);

  useEffect(() => () => clear(), [clear]);

  const showKey = useCallback((key: string, initial?: T) => {
    const next = lookupRef.current(key) ?? initial ?? null;
    if (!next) return;
    setPreviewKey(key);
    setPreview(next);
  }, []);

  const startPress = useCallback(
    (event: ReactPointerEvent<HTMLElement>, key: string) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      clear();
      suppressClickUntilRef.current = 0;
      clickConsumedWhilePreviewingRef.current = false;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      pressRef.current = { pointerId, key, startX, startY, previewing: false };

      const move = (moveEvent: PointerEvent) => {
        const press = pressRef.current;
        if (!press || moveEvent.pointerId !== press.pointerId) return;
        if (!press.previewing) {
          if (Math.hypot(moveEvent.clientX - press.startX, moveEvent.clientY - press.startY) > moveCancelPx) {
            clear();
          }
          return;
        }
        // Preview is already open: slide across the grid and switch the
        // previewed tile instead of cancelling it.
        const el = typeof document.elementFromPoint === "function"
          ? document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)
          : null;
        const tile = el?.closest?.("[data-preview-key]") as HTMLElement | null;
        const nextKey = tile?.dataset?.previewKey;
        if (nextKey && nextKey !== press.key) {
          const next = lookupRef.current(nextKey);
          if (next) {
            press.key = nextKey;
            setPreviewKey(nextKey);
            setPreview(next);
          }
        }
      };

      const end = (endEvent: PointerEvent) => {
        const press = pressRef.current;
        if (!press || endEvent.pointerId !== press.pointerId) return;
        closeAfterInteraction();
      };

      listenersRef.current = { move, end };
      window.addEventListener("pointermove", move, { passive: true });
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);

      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const press = pressRef.current;
        if (!press) return;
        const item = lookupRef.current(key);
        if (!item) {
          clear();
          return;
        }
        press.previewing = true;
        // Suppress any still-pending/synthetic click from this press until
        // the finger lifts (closeAfterInteraction replaces this timestamp).
        suppressClickUntilRef.current = Number.POSITIVE_INFINITY;
        // Keep the preview pinned while the finger slides: prevent the list
        // from scrolling underneath it.
        const blocker = (touchEvent: TouchEvent) => {
          touchEvent.preventDefault();
        };
        touchBlockerRef.current = blocker;
        window.addEventListener("touchmove", blocker, { passive: false });
        showKey(key, item);
      }, delayMs);
    },
    [clear, closeAfterInteraction, delayMs, moveCancelPx, showKey],
  );

  /** True when the synthetic click after a preview interaction must be ignored. */
  const consumeClick = useCallback(() => {
    if (performance.now() <= suppressClickUntilRef.current) {
      if (suppressClickUntilRef.current === Number.POSITIVE_INFINITY) {
        clickConsumedWhilePreviewingRef.current = true;
      } else {
        suppressClickUntilRef.current = 0;
      }
      return true;
    }
    return false;
  }, []);

  return {
    preview,
    previewKey,
    startPress,
    consumeClick,
    clear,
    isPreviewing: Boolean(preview),
  };
}
