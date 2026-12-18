import { createRef } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GomoRichEditor, type GomoRichEditorHandle } from "@/components/GomoRichEditor";
import {
  handleBeforeInputEmojiDelete,
  handleKeyDownEmojiDelete,
} from "./deleteEmojiGrapheme";

vi.mock("@/contexts/EmojiDataContext", () => ({
  useEmojiData: () => ({
    allEmojis: new Map(),
    resolveEmojis: vi.fn().mockResolvedValue(undefined),
    getEmojiUrl: () => null,
    customEmojiList: [],
  }),
}));

const origRAF = window.requestAnimationFrame;
const origCAF = window.cancelAnimationFrame;
function stubRAF() {
  window.requestAnimationFrame = ((cb: FrameRequestCallback) =>
    window.setTimeout(() => cb(0), 0) as unknown as number) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = ((id: number) =>
    window.clearTimeout(id)) as typeof window.cancelAnimationFrame;
}

afterEach(() => {
  window.requestAnimationFrame = origRAF;
  window.cancelAnimationFrame = origCAF;
});

const mountEditor = async () => {
  stubRAF();
  const ref = createRef<GomoRichEditorHandle>();
  const onChange = vi.fn();
  render(<GomoRichEditor ref={ref} onChange={onChange} />);
  await waitFor(() => expect(ref.current?.getEditor()).toBeTruthy());
  const editor = ref.current!.getEditor()!;
  return { ref, editor, onChange };
};

const key = (k: "Backspace" | "Delete") => {
  const event = new KeyboardEvent("keydown", { key: k, cancelable: true });
  return event;
};

describe("emoji backspace deletion", () => {
  it("deletes a whole surrogate-pair emoji with one beforeinput delete (Android path)", async () => {
    const { ref, editor } = await mountEditor();
    act(() => {
      ref.current!.insertText("😀😃", { focus: false });
    });
    expect(editor.getText()).toBe("😀😃");

    const event = new InputEvent("beforeinput", {
      inputType: "deleteContentBackward",
      bubbles: true,
      cancelable: true,
    });
    let handled = false;
    act(() => {
      handled = handleBeforeInputEmojiDelete(editor.view, event);
    });

    expect(handled).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(editor.getText()).toBe("😀");
  });

  it("deletes variation-selector, ZWJ and flag emoji in one keydown backspace", async () => {
    const { ref, editor } = await mountEditor();
    act(() => {
      ref.current!.insertText("❤️👨‍👩‍👧‍👦🇷🇺", { focus: false });
    });
    expect(editor.getText()).toBe("❤️👨‍👩‍👧‍👦🇷🇺");

    act(() => {
      handleKeyDownEmojiDelete(editor.view, key("Backspace"));
    });
    expect(editor.getText()).toBe("❤️👨‍👩‍👧‍👦");
    act(() => {
      handleKeyDownEmojiDelete(editor.view, key("Backspace"));
    });
    expect(editor.getText()).toBe("❤️");
    act(() => {
      handleKeyDownEmojiDelete(editor.view, key("Backspace"));
    });
    expect(editor.getText()).toBe("");
  });

  it("deletes a forward emoji with Delete in one press", async () => {
    const { ref, editor } = await mountEditor();
    act(() => {
      ref.current!.insertText("😀😃", { focus: false });
    });
    // Put the cursor before the first emoji.
    act(() => {
      editor.commands.setTextSelection(1);
    });

    act(() => {
      handleKeyDownEmojiDelete(editor.view, key("Delete"));
    });
    expect(editor.getText()).toBe("😃");
  });

  it("leaves plain ASCII and custom-emoji atoms to ProseMirror", async () => {
    const { ref, editor } = await mountEditor();
    act(() => {
      ref.current!.insertText("ab", { focus: false });
    });
    act(() => {
      editor.commands.setTextSelection(3);
    });
    const asciiEvent = key("Backspace");
    expect(handleKeyDownEmojiDelete(editor.view, asciiEvent)).toBe(false);
    expect(asciiEvent.defaultPrevented).toBe(false);
    expect(editor.getText()).toBe("ab");

    act(() => {
      ref.current!.insertEmoji(
        { emojiId: "custom-1", packId: "p", url: "/x.webp", name: "fox" },
        { focus: false },
      );
    });
    // Cursor is right after the atom node now.
    const atomEvent = key("Backspace");
    expect(handleKeyDownEmojiDelete(editor.view, atomEvent)).toBe(false);
    expect(atomEvent.defaultPrevented).toBe(false);
  });
});
