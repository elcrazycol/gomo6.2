import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";

// ─── Anchored action popover for a message ─────────────────────────────────
// The message stays exactly where it is. This layer only places the reaction
// bar above the bubble and the action panel below it (or over the bubble when
// the chat bottom is close), using the bubble's viewport rect measured once on
// open. No cloning, no hiding the original, no lifting the message — the panel
// simply floats above the conversation inside the chat panel.

const EDGE_BREATH = 8; // never let the panel poke out of the chat panel

interface MessageActionOverlayProps {
  /** The message bubble the popover points at. */
  hostEl: HTMLElement;
  /** `.chat-panel` — the absolute-positioning base. */
  portalEl: HTMLElement;
  isMine: boolean;
  /** Rendered above the bubble (the reaction bar). */
  topSlot?: ReactNode;
  /** The panel is playing its exit. */
  closing?: boolean;
  /** The action panel JSX. */
  children: ReactNode;
}

export function MessageActionOverlay({
  hostEl,
  portalEl,
  isMine,
  topSlot,
  closing,
  children,
}: MessageActionOverlayProps) {
  const anchorRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;

    const place = () => {
      const base = portalEl.getBoundingClientRect();
      const rect = hostEl.getBoundingClientRect();
      anchor.style.left = `${rect.left - base.left}px`;
      anchor.style.top = `${rect.top - base.top}px`;
      anchor.style.width = `${rect.width}px`;
      anchor.style.height = `${rect.height}px`;

      const panel = anchor.querySelector<HTMLElement>(".msg-action-panel");
      if (!panel) return;
      // Measure the panel's natural height, then place it below the bubble;
      // if it would fall under the chat bottom, put it above; if neither side
      // fits, clamp it over the bubble itself (the message never moves).
      const panelHeight = panel.offsetHeight;
      // The reaction bar floats above the bubble (bottom: 100% + 6px), so the
      // flipped panel must clear the whole reactions row plus the same 8px
      // breathing gap — otherwise it sits right on top of the reactions.
      const reactionBar = anchor.querySelector<HTMLElement>(".msg-reaction-bar");
      const reactionsOffset = reactionBar && reactionBar.offsetHeight > 0
        ? reactionBar.offsetHeight + 6
        : 0;
      const areaTop = base.top + EDGE_BREATH;
      const areaBottom = base.bottom - EDGE_BREATH;
      const belowAbsTop = rect.bottom + 8;
      if (belowAbsTop + panelHeight <= areaBottom) {
        panel.style.top = `${rect.height + 8}px`;
        return;
      }
      const aboveAbsTop = rect.top - reactionsOffset - 8 - panelHeight;
      if (aboveAbsTop >= areaTop) {
        panel.style.top = `${-panelHeight - 8 - reactionsOffset}px`;
        return;
      }
      const clampedAbsTop = Math.max(areaTop, Math.min(belowAbsTop, areaBottom - panelHeight));
      panel.style.top = `${clampedAbsTop - rect.top}px`;
    };

    place();
    // One more pass after fonts/layout settle (and on resize while open).
    const raf = requestAnimationFrame(place);
    window.addEventListener("resize", place);
    // The reaction bar can expand in place ("more" grid) after opening; its
    // height change must move a flipped panel above it, not under it.
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(place);
      const panel = anchor.querySelector<HTMLElement>(".msg-action-panel");
      const bar = anchor.querySelector<HTMLElement>(".msg-reaction-bar");
      if (panel) observer.observe(panel);
      if (bar) observer.observe(bar);
    }
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", place);
      observer?.disconnect();
    };
  }, [hostEl, portalEl, isMine, closing]);

  return createPortal(
    <div
      ref={anchorRef}
      className={`msg-action-popover${isMine ? " is-mine" : ""}${closing ? " is-closing" : ""}`}
    >
      {topSlot}
      {children}
    </div>,
    portalEl,
  );
}
