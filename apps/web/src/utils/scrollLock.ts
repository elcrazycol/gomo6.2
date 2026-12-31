/**
 * Reference-counted page scroll lock.
 *
 * Several overlays (wall/topic composer, emoji panel, lightbox, wall-post
 * overlay, story viewer, video editor) lock html/body scroll while open. When
 * two of them overlap — e.g. the emoji panel inside the composer — the
 * previous per-effect "save and restore" pattern breaks if they unmount
 * out of order: the outer overlay restores the unlocked value first, then the
 * inner cleanup restores the `hidden` value it captured, leaving the whole
 * page permanently unscrollable until reload.
 *
 * This manager remembers the real unlocked state once (when the first lock is
 * taken) and only restores it when the last holder releases, regardless of
 * release order. Each call returns an idempotent release function.
 */
interface SavedScrollState {
  htmlOverflow: string;
  bodyOverflow: string;
  htmlOverscroll: string;
}

let lockCount = 0;
let savedState: SavedScrollState | null = null;

export function lockPageScroll(): () => void {
  if (typeof document === "undefined") return () => {};

  if (lockCount === 0) {
    savedState = {
      htmlOverflow: document.documentElement.style.overflow,
      bodyOverflow: document.body.style.overflow,
      htmlOverscroll: document.documentElement.style.overscrollBehavior,
    };
  }
  lockCount += 1;

  document.documentElement.style.overflow = "hidden";
  document.body.style.overflow = "hidden";
  document.documentElement.style.overscrollBehavior = "none";

  let released = false;
  return () => {
    if (released) return;
    released = true;
    lockCount = Math.max(0, lockCount - 1);
    if (lockCount > 0 || !savedState) return;
    const restore = savedState;
    savedState = null;
    document.documentElement.style.overflow = restore.htmlOverflow;
    document.body.style.overflow = restore.bodyOverflow;
    document.documentElement.style.overscrollBehavior = restore.htmlOverscroll;
  };
}
