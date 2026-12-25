import { useCallback, useEffect, useRef, useState } from "react";
import { getChatUnderlayFrame } from "@/components/messenger/core/chatDepth";
import { isEditableElement } from "@/lib/mobileKeyboard";

// ─── Swipe-right-to-go-back (mobile chat → conversation list) ──────────────
// The chat panel follows the finger horizontally, revealing the conversation
// list beneath it. Same gesture vocabulary as swipe-to-reply:
//   • ±40° cone — diagonal thumb paths are accepted from the very first px;
//   • a dead zone (SWIPE_BACK_ARM_PX) — sub-slop jitter on the screen never
//     moves the panel, so ordinary vertical list scrolling stays untouched;
//   • rightward-only — leftward drags fall through to the reply swipe on
//     message rows (which is leftward-only itself, so the two never contend).
// Once committed, every touchmove is preventDefault'ed (the browser cannot
// steal the gesture as a scroll).
//
// Open/close is a CSS transform transition on `.chat-panel` (mobile block in
// 04-media-panels.css): the compositor owns the motion, with no per-frame JS
// work or React renders. Only an active finger drag writes transforms
// directly; releasing hands the panel back to the CSS transition. This is
// what keeps the push smooth even while ChatView mounts its message window.

const SWIPE_BACK_ARM_PX = 16; // rightward travel before the panel starts moving
const SWIPE_BACK_ANGLE_TAN = Math.tan((40 * Math.PI) / 180);
const SWIPE_BACK_EXIT_FRACTION = 0.32; // of the viewport width
const SWIPE_BACK_EXIT_SPEED = 0.55; // px/ms — a deliberate flick exits even short
const CHAT_PANEL_EXIT_TIMEOUT_MS = 320; // fallback if transitionend never fires
const CHAT_PANEL_SLIDE_MS = 260; // CSS transition is 220ms + a little slack

interface UnderlayParts {
  panel: HTMLElement;
  sidebar: HTMLElement | null;
  scrim: HTMLElement | null;
}

function readUnderlayParts(panel: HTMLElement | null): UnderlayParts | null {
  if (!panel) return null;
  const shell = panel.closest(".messenger-shell");
  return {
    panel,
    sidebar: shell?.querySelector<HTMLElement>(".sidebar-panel") ?? null,
    scrim: shell?.querySelector<HTMLElement>(".sidebar-depth-scrim") ?? null,
  };
}

/** Hand transform/opacity back to the stylesheet (class-driven open/closed). */
function clearInlineMotion(parts: UnderlayParts) {
  parts.panel.style.transition = "";
  parts.panel.style.transform = "";
  if (parts.sidebar) {
    parts.sidebar.style.transition = "";
    parts.sidebar.style.transform = "";
  }
  if (parts.scrim) {
    parts.scrim.style.transition = "";
    parts.scrim.style.opacity = "";
  }
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

/** Mark the shell as sliding so the CSS drops the blurred strips inside the
 *  chat for the duration of the transform transition (see 04-media-panels). */
function setChatSliding(panel: HTMLElement, on: boolean) {
  const shell = panel.closest(".messenger-shell");
  if (!shell) return;
  if (on) (shell as HTMLElement).dataset.chatSliding = "true";
  else delete (shell as HTMLElement).dataset.chatSliding;
}

export function useSwipeBackToClose(options: {
  enabled: boolean;
  /** Whether the chat panel is currently open (drives the CSS class). */
  open: boolean;
  onBack: () => void;
}) {
  const { enabled, open, onBack } = options;
  const panelRef = useRef<HTMLElement | null>(null);
  const [isBackDragging, setIsBackDragging] = useState(false);

  // Live mirrors so the native listeners never race a stale closure (the
  // enabled flag can flip mid-session when the viewport crosses the mobile
  // breakpoint).
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const closingRef = useRef(false);
  const exitCleanupRef = useRef<(() => void) | null>(null);
  const slidingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearSlidingTimer = useCallback(() => {
    if (slidingTimerRef.current !== null) {
      clearTimeout(slidingTimerRef.current);
      slidingTimerRef.current = null;
    }
  }, []);

  const scheduleSlidingEnd = useCallback((panel: HTMLElement) => {
    clearSlidingTimer();
    slidingTimerRef.current = setTimeout(() => {
      slidingTimerRef.current = null;
      setChatSliding(panel, false);
    }, CHAT_PANEL_SLIDE_MS);
  }, [clearSlidingTimer]);

  // Whenever open/closed flips through React (open, back button, external
  // selection), drop any inline drag styles so the stylesheet owns the state.
  useEffect(() => {
    exitCleanupRef.current?.();
    exitCleanupRef.current = null;
    closingRef.current = false;
    const parts = readUnderlayParts(panelRef.current);
    if (parts) clearInlineMotion(parts);
  }, [open]);

  // Close the panel with the same CSS transition the class toggle uses. The
  // caller's `onBack` runs once the slide is done (immediately for reduced
  // motion). Idempotent while an exit is already in flight.
  const close = useCallback(() => {
    if (closingRef.current) return;
    const parts = readUnderlayParts(panelRef.current);
    if (!parts) {
      onBackRef.current();
      return;
    }
    if (prefersReducedMotion()) {
      clearInlineMotion(parts);
      onBackRef.current();
      return;
    }

    closingRef.current = true;
    clearSlidingTimer();
    setChatSliding(parts.panel, true);
    // Re-enable the stylesheet transition (a drag left `transition: none` on
    // the inline style) and target the off-screen side. The browser animates
    // from the current computed transform in the same frame.
    parts.panel.style.transition = "";
    parts.panel.style.transform = `translate3d(${window.innerWidth}px, 0, 0)`;
    if (parts.sidebar) {
      parts.sidebar.style.transition = "";
      parts.sidebar.style.transform = "translate3d(0, 0, 0)";
    }
    if (parts.scrim) {
      parts.scrim.style.transition = "";
      parts.scrim.style.opacity = "0";
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    let done = false;
    let onEnd: ((event: TransitionEvent) => void) | null = null;
    const cleanup = () => {
      if (onEnd) parts.panel.removeEventListener("transitionend", onEnd);
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      setChatSliding(parts.panel, false);
      exitCleanupRef.current = null;
      closingRef.current = false;
    };
    const finish = () => {
      if (done) return;
      done = true;
      cleanup();
      onBackRef.current();
    };
    onEnd = (event: TransitionEvent) => {
      if (event.target === parts.panel && event.propertyName === "transform") finish();
    };
    parts.panel.addEventListener("transitionend", onEnd);
    exitCleanupRef.current = cleanup;
    timer = setTimeout(finish, CHAT_PANEL_EXIT_TIMEOUT_MS);
  }, [clearSlidingTimer]);

  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;

    let anchor: { x: number; y: number } | null = null;
    let dragging = false;
    let prevX = 0;
    let prevT = 0;
    let lastX = 0;
    let lastT = 0;

    const onTouchStart = (e: TouchEvent) => {
      // The press-and-hold message panel owns the screen while it is open —
      // taps and drags belong to it, not to the peek-back gesture.
      if (closingRef.current || el.classList.contains("has-message-menu")) return;
      // Selection mode: the gesture budget belongs to native text selection
      // (and tapping checkboxes), not to closing the chat.
      if (el.querySelector(".chat-view-dnd-root.has-selection")) return;
      // Overlays above the chat own their own horizontal gesture. The mobile
      // profile page is a fixed full-screen sheet inside the chat panel; its
      // touch events used to bubble here and drag the chat behind it too.
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest(
        ".user-info-panel, .user-info-panel-backdrop, .msg-action-panel, .msg-reaction-bar, .composer-attach-sheet, .emoji-panel, [data-no-swipe-close]",
      )) return;
      // Only a single-finger, enabled (mobile) gesture.
      if (!enabledRef.current || e.touches.length > 1) return;
      const t = e.touches[0];
      anchor = { x: t.clientX, y: t.clientY };
      dragging = false;
      prevX = lastX = 0;
      prevT = lastT = 0;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!anchor) return;
      const t = e.touches[0];
      const dx = t.clientX - anchor.x;
      const dy = t.clientY - anchor.y;

      if (!dragging) {
        // Dead zone: leave sub-slop movement to the browser (list scrolling).
        if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_BACK_ARM_PX) return;
        // Commit only to a rightward swipe inside the ±40° cone. Vertical
        // scrolls and leftward swipes (the reply on a message row) fall
        // through untouched.
        if (dx > 0 && Math.abs(dy) <= dx * SWIPE_BACK_ANGLE_TAN) {
          // The reader may have been typing with the soft keyboard up. The
          // swipe has won the gesture: drop focus so the keyboard closes while
          // the panel follows the finger, instead of staying glued above it
          // (and instead of disabling swipe-back entirely while typing).
          const active = document.activeElement;
          if (active && isEditableElement(active)) (active as HTMLElement).blur();
          dragging = true;
          setIsBackDragging(true);
          clearSlidingTimer();
          setChatSliding(el, true);
          // The finger owns the transform: no easing while dragging.
          const parts = readUnderlayParts(el);
          if (parts) {
            parts.panel.style.transition = "none";
            if (parts.sidebar) parts.sidebar.style.transition = "none";
            if (parts.scrim) parts.scrim.style.transition = "none";
          }
        } else {
          anchor = null;
          return;
        }
      }

      // Committed: secure the gesture and follow the finger 1:1 (dead zone
      // subtracted so the panel does not jump by the arm distance).
      e.preventDefault();
      const width = window.innerWidth;
      const v = Math.max(0, Math.min(width, dx - SWIPE_BACK_ARM_PX));
      prevX = lastX;
      prevT = lastT;
      lastX = v;
      lastT = performance.now();

      const parts = readUnderlayParts(el);
      if (!parts) return;
      const frame = getChatUnderlayFrame(v, width, true);
      parts.panel.style.transform = `translate3d(${v}px, 0, 0)`;
      if (parts.sidebar) {
        parts.sidebar.style.transform = `translate3d(${frame.x}px, 0, 0)`;
      }
      if (parts.scrim) {
        parts.scrim.style.opacity = String(frame.dim);
      }
    };

    const settle = () => {
      if (!anchor) return;
      const wasDragging = dragging;
      anchor = null;
      dragging = false;
      if (!wasDragging) return;
      setIsBackDragging(false);

      const vx = lastT > prevT ? (lastX - prevX) / (lastT - prevT) : 0;
      const width = window.innerWidth;
      const shouldExit = lastX > width * SWIPE_BACK_EXIT_FRACTION || vx > SWIPE_BACK_EXIT_SPEED;
      if (shouldExit) {
        close();
        return;
      }

      // Snap back: clearing the inline styles makes the CSS class target win
      // and the stylesheet transition glides the panel home from its dropped
      // position.
      const parts = readUnderlayParts(el);
      if (parts) clearInlineMotion(parts);
      scheduleSlidingEnd(el);
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", settle, { passive: true });
    el.addEventListener("touchcancel", settle, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", settle);
      el.removeEventListener("touchcancel", settle);
    };
  }, [close, clearSlidingTimer, scheduleSlidingEnd]);

  // Drop any pending exit/sliding timer if the view unmounts mid-animation.
  useEffect(() => () => {
    exitCleanupRef.current?.();
    exitCleanupRef.current = null;
    clearSlidingTimer();
    const panel = panelRef.current;
    if (panel) setChatSliding(panel, false);
  }, [clearSlidingTimer]);

  return { panelRef, isBackDragging, close };
}
