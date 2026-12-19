// Grapheme-aware Backspace/Delete for emoji in the shared rich editor.
//
// Why both beforeinput and keydown:
//  • Android soft keyboards often report keydown as keyCode 229 /
//    "Unidentified" and deliver the real intent through `beforeinput`
//    (`deleteContentBackward`). ProseMirror's built-in Android beforeinput
//    fallback then deletes `pos - 1` — ONE UTF-16 code unit — when the DOM
//    mutation did not land, so a surrogate-pair emoji needs two/three
//    presses and leaves broken halves or selection highlights behind.
//  • Desktop/iOS keyboards deliver a normal keydown; handling there keeps
//    the deletion synchronous and prevents the browser's partial delete.
//
// Custom emoji atoms are deliberately left to ProseMirror: when the node
// directly before the caret is an inline leaf (textBetween placeholder),
// these handlers bail out.

import type { EditorView } from "@tiptap/pm/view";
import { firstGrapheme, isComplexGrapheme, lastGrapheme } from "@/utils/emojiGraphemes";

const LEAF_PLACEHOLDER = "\uFFFC";
const CONTEXT_UNITS = 64;

/** Deletes the complex grapheme adjacent to an empty cursor. */
export function deleteComplexGraphemeAtSelection(
  view: EditorView,
  direction: "backward" | "forward",
): boolean {
  const { state } = view;
  const selection = state.selection;
  if (!selection.empty) return false;

  const $pos = selection.$from;
  const parent = $pos.parent;
  if (!parent.isTextblock) return false;
  const offset = $pos.parentOffset;

  if (direction === "backward") {
    if (offset <= 0) return false;
    const before = parent.textBetween(
      Math.max(0, offset - CONTEXT_UNITS),
      offset,
      undefined,
      LEAF_PLACEHOLDER,
    );
    if (!before || before.endsWith(LEAF_PLACEHOLDER)) return false;
    const grapheme = lastGrapheme(before);
    if (!isComplexGrapheme(grapheme)) return false;
    const from = $pos.pos - grapheme.length;
    if (from < $pos.start()) return false;
    view.dispatch(state.tr.delete(from, $pos.pos));
    return true;
  }

  const size = parent.content.size;
  if (offset >= size) return false;
  const after = parent.textBetween(
    offset,
    Math.min(size, offset + CONTEXT_UNITS),
    undefined,
    LEAF_PLACEHOLDER,
  );
  if (!after || after.startsWith(LEAF_PLACEHOLDER)) return false;
  const grapheme = firstGrapheme(after);
  if (!isComplexGrapheme(grapheme)) return false;
  const to = $pos.pos + grapheme.length;
  if (to > $pos.end()) return false;
  view.dispatch(state.tr.delete($pos.pos, to));
  return true;
}

/** `editorProps.handleDOMEvents.beforeinput` — Android soft-keyboard path. */
export function handleBeforeInputEmojiDelete(view: EditorView, event: Event): boolean {
  const input = event as InputEvent;
  if (input.inputType !== "deleteContentBackward" && input.inputType !== "deleteContentForward") {
    return false;
  }
  if (input.isComposing) return false;
  const direction = input.inputType === "deleteContentBackward" ? "backward" : "forward";
  if (!deleteComplexGraphemeAtSelection(view, direction)) return false;
  event.preventDefault();
  return true;
}

/** `editorProps.handleKeyDown` — hardware keyboard / iOS / desktop path. */
export function handleKeyDownEmojiDelete(view: EditorView, event: Event): boolean {
  const key = event as KeyboardEvent;
  if (key.key !== "Backspace" && key.key !== "Delete") return false;
  if (key.isComposing) return false;
  if (key.ctrlKey || key.metaKey || key.altKey) return false;
  const direction = key.key === "Backspace" ? "backward" : "forward";
  if (!deleteComplexGraphemeAtSelection(view, direction)) return false;
  key.preventDefault();
  return true;
}
