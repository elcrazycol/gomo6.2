import { useCallback, useEffect, useRef, useState } from "react";
import { useMobileKeyboard } from "@/hooks/useMobileKeyboard";
import { getMobileKeyboardState, isEditableElement } from "@/lib/mobileKeyboard";
import type { GomoRichEditorHandle } from "@/components/GomoRichEditor";

/**
 * Below this inset the keyboard is not up (or the platform reports the
 * keyboard via a layout resize instead of a visual-viewport delta) — fall
 * back to a provisional height and re-measure as the layout grows back.
 */
const MIN_KB_HEIGHT = 60;
/** Provisional panel height: typical soft keyboard ≈ 40% of the screen. */
const PROVISIONAL_RATIO = 0.4;
const PROVISIONAL_MAX = 420;
const PROVISIONAL_MIN = 280;
/**
 * The panel's exit slide. A tap on the trigger while the panel is still
 * animating out must not reopen it — the sheet is visibly there for this long,
 * and reopening made the button read as "does nothing".
 */
const CLOSE_ANIMATION_MS = 300;

/**
 * Mobile touch attach-sheet ↔ soft-keyboard swap ("Telegram-style").
 *
 * On touch devices tapping the emoji trigger no longer opens a popover —
 * instead the soft keyboard slides away and an emoji panel slides up into
 * exactly the space the keyboard occupied:
 *
 *  • the panel height is the REAL keyboard height — `keyboardHeight` from the
 *    global keyboard module, which is the same number on every engine (on
 *    Android the layout viewport has already given the space back, so the
 *    panel's inset would be 0 there);
 *  • the focused editor is blurred to dismiss the keyboard, but ProseMirror
 *    keeps the caret in its own state — nothing is lost;
 *  • tapping the trigger again closes the panel and refocuses the editor, so
 *    the keyboard returns with the caret where it was;
 *  • emoji insertions go through insertEmoji(data, { focus: false }) — no
 *    refocus, so the keyboard stays hidden and you can insert as many as you
 *    want;
 *  • the panel only closes on an explicit outside action: tapping the editor
 *    (focus lands on an editable), an outside click / Escape, or the trigger
 *    itself. Scrolling — inside the panel (the stacked pack list) or the page
 *    behind it — never dismisses it, so the picker is free to be a full
 *    scrollable surface.
 *
 * Desktop is untouched: the hook's state simply never activates (isTouch is
 * false there, and consumers gate the swap UI on it).
 */
export function useEmojiKeyboardSwap(
  editorRef: React.RefObject<GomoRichEditorHandle | null>
) {
  const { isTouch } = useMobileKeyboard();
  const [open, setOpen] = useState(false);
  const [height, setHeight] = useState(0);
  /** Fixed top edge (px from the viewport top) of the keyboard/sheet slot. */
  const [anchorTop, setAnchorTop] = useState(0);
  /**
   * True when the panel is replacing an OPEN keyboard. The picker then shows
   * itself in the keyboard's exact slot (no slide-down/slide-up dance): the OS
   * keyboard slides away and reveals the panel underneath while the composer
   * stays pinned. A cold open (keyboard already closed) uses the normal slide.
   */
  const [handover, setHandover] = useState(false);
  /**
   * True when the close was requested by returning the keyboard (trigger
   * re-tap / focusing the editor), so the panel should stay in the slot and be
   * covered by the rising keyboard instead of sliding down first.
   */
  const [closingToKeyboard, setClosingToKeyboard] = useState(false);
  const openRef = useRef(open);
  /** Until this timestamp the panel is still sliding out (and still visible). */
  const closingUntilRef = useRef(0);
  openRef.current = open;

  const openPanel = useCallback(() => {
    // Snapshot the geometry BEFORE blurring: the blur starts the keyboard
    // dismissal. Everything the handover needs is captured as ONE fixed top
    // coordinate + one height — the composer and panel then hold those exact
    // numbers while the OS keyboard animates away, so no per-frame JS
    // compensation is needed and the chat list never reflows.
    const kb = getMobileKeyboardState();
    const keyboard = kb.keyboardHeight;
    const provisional = Math.round(
      Math.max(PROVISIONAL_MIN, Math.min(PROVISIONAL_MAX, window.innerHeight * PROVISIONAL_RATIO))
    );
    const handoverNow = kb.isOpen && keyboard >= MIN_KB_HEIGHT;
    const sheetHeight = handoverNow ? keyboard : provisional;
    // Screen y of the keyboard's top edge (which is also the final top edge of
    // the sheet):
    //  - handover: innerHeight already excludes the keyboard on Android
    //    resizes-content; engines that overlay the keyboard report the covered
    //    part in keyboardInset.
    //  - cold open: the sheet sits above the bottom edge of the window.
    const top = handoverNow
      ? Math.max(0, Math.round(window.innerHeight - kb.keyboardInset))
      : Math.max(0, Math.round(window.innerHeight - sheetHeight));
    setHeight(sheetHeight);
    setAnchorTop(top);
    setHandover(handoverNow);
    setClosingToKeyboard(false);
    setOpen(true);

    // Dismiss the keyboard: blur whatever editable is focused. ProseMirror
    // keeps the caret in its state, so the insertion point survives. The
    // trigger cancels mousedown focus so this is the moment the keyboard
    // actually starts closing — after the geometry snapshot above.
    const active = document.activeElement;
    if (active instanceof HTMLElement && isEditableElement(active)) {
      active.blur();
    }
  }, []);

  const closePanel = useCallback(
    (refocus: boolean) => {
      closingUntilRef.current = performance.now() + CLOSE_ANIMATION_MS;
      setClosingToKeyboard(refocus);
      setOpen(false);
      if (refocus) {
        // Bring the keyboard back with the caret intact.
        editorRef.current?.focus();
      }
    },
    [editorRef]
  );

  /** True while the panel is open OR still sliding out (still visible). */
  const isSheetVisible = useCallback(
    () => openRef.current || performance.now() < closingUntilRef.current,
    [],
  );

  const toggle = useCallback(() => {
    if (openRef.current) closePanel(true);
    else openPanel();
  }, [closePanel, openPanel]);

  // If the user taps the editor (or any editable) while the panel is up, the
  // keyboard returns on its own — just dismiss the panel, don't fight it.
  useEffect(() => {
    if (!open) return;
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target;
      if (t instanceof HTMLElement && isEditableElement(t)) {
        // Tapping the editor while the panel is up returns the keyboard: let
        // the panel be covered by the rising keyboard instead of sliding down.
        setClosingToKeyboard(true);
        setOpen(false);
      }
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [open]);

  // Deliberately NO page-scroll close: the panel is a scrollable surface
  // itself (stacked packs), and scrolling the page behind the bottom sheet
  // must not dismiss it — only an outside click / Escape / trigger / tapping
  // the editor does (all handled above and by the attach sheet outside handler).

  return { isTouch, open, height, anchorTop, toggle, closePanel, isSheetVisible, handover, closingToKeyboard };
}
