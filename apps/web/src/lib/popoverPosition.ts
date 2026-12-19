import { useEffect, useState } from "react";

export interface PopoverStyle {
  left: number;
  top?: number;
  bottom?: number;
  width: number;
  maxHeight: number;
}

/** Fixed-position popover anchored to an element, kept inside the viewport. */
export const computePopover = (anchor: HTMLElement, desiredWidth: number): PopoverStyle => {
  const rect = anchor.getBoundingClientRect();
  const margin = 8;
  const width = Math.max(220, Math.min(desiredWidth, window.innerWidth - margin * 2));
  const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
  const spaceAbove = rect.top - margin * 2;
  const spaceBelow = window.innerHeight - rect.bottom - margin * 2;
  const openUp = spaceAbove >= Math.min(340, spaceBelow);
  if (openUp) {
    const maxHeight = Math.min(420, Math.max(200, rect.top - margin * 2 - 6));
    return { left, bottom: window.innerHeight - rect.top + 6, width, maxHeight };
  }
  const maxHeight = Math.min(420, Math.max(200, window.innerHeight - rect.bottom - margin * 2 - 6));
  return { left, top: rect.bottom + 6, width, maxHeight };
};

export const usePopoverPositionForElement = (
  open: boolean,
  anchor: HTMLElement | null,
  desiredWidth: number,
): PopoverStyle | null => {
  const [pos, setPos] = useState<PopoverStyle | null>(null);
  useEffect(() => {
    if (!open || !anchor) {
      setPos(null);
      return;
    }
    const update = () => setPos(computePopover(anchor, desiredWidth));
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, anchor, desiredWidth]);
  return pos;
};
