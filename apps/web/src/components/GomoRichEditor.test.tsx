import { render } from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { GomoRichEditor } from "./GomoRichEditor";

// jsdom may not provide requestAnimationFrame, and ProseMirror schedules its
// DOM updates on it — shim it with a timer-based fallback.
const origRAF = window.requestAnimationFrame;
const origCAF = window.cancelAnimationFrame;

function stubRAF() {
  window.requestAnimationFrame = ((cb: FrameRequestCallback) =>
    window.setTimeout(() => cb(0), 16) as unknown as number) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = ((id: number) =>
    window.clearTimeout(id)) as typeof window.cancelAnimationFrame;
}

// The editor (and its CustomEmojiNode extension) pull emoji data from the
// context; a static empty dataset is enough for an empty document.
vi.mock("@/contexts/EmojiDataContext", () => ({
  useEmojiData: () => ({
    allEmojis: new Map(),
    resolveEmojis: vi.fn().mockResolvedValue(undefined),
    getEmojiUrl: () => null,
    customEmojiList: [],
  }),
}));

// Drive the slash-popup flag deterministically (Enter must not submit while the
// slash menu is open — it selects the highlighted item instead).
let mockSlashPopupActive = false;
vi.mock("@/components/editor/slash/slashCommands", () => ({
  isSlashPopupActive: () => mockSlashPopupActive,
}));

afterEach(() => {
  window.requestAnimationFrame = origRAF;
  window.cancelAnimationFrame = origCAF;
});

const editableClass = (container: HTMLElement): string => {
  const el = container.querySelector("[contenteditable]") as HTMLElement | null;
  expect(el).not.toBeNull();
  return el!.className;
};

// A controlled mock for document.fonts so the font-swap caret fix can be
// driven deterministically (jsdom has no FontFaceSet by default).
const installFontsMock = () => {
  let resolveReady!: () => void;
  const ready = new Promise<void>((res) => {
    resolveReady = res;
  });
  const loadingdoneListeners = new Set<() => void>();
  const fontsMock = {
    ready,
    addEventListener: (_type: string, cb: () => void) => loadingdoneListeners.add(cb),
    removeEventListener: (_type: string, cb: () => void) => loadingdoneListeners.delete(cb),
    // Test helper: fire a fresh font batch load completion.
    _fireLoadingDone: () => loadingdoneListeners.forEach((cb) => cb()),
    _resolveReady: () => resolveReady(),
  };
  const desc = Object.getOwnPropertyDescriptor(document, "fonts");
  Object.defineProperty(document, "fonts", { value: fontsMock, configurable: true, writable: true });
  return {
    fontsMock,
    restore: () => {
      if (desc) {
        Object.defineProperty(document, "fonts", desc);
      } else {
        delete (document as unknown as { fonts?: unknown }).fonts;
      }
    },
  };
};

describe("GomoRichEditor maxHeightClassName", () => {
  it("shows paragraph alignment controls only when text alignment is enabled", () => {
    stubRAF();
    const { queryByTitle, unmount } = render(<GomoRichEditor onChange={vi.fn()} />);
    expect(queryByTitle("По центру")).not.toBeInTheDocument();
    unmount();

    const enabled = render(<GomoRichEditor onChange={vi.fn()} enableTextAlign defaultTextAlign="center" />);
    expect(enabled.getByTitle("По левому краю")).toBeInTheDocument();
    expect(enabled.getByTitle("По центру")).toHaveAttribute("aria-pressed", "true");
    expect(enabled.getByTitle("По правому краю")).toBeInTheDocument();
  });

  it("merges maxHeightClassName into the contenteditable class alongside the min height", () => {
    stubRAF();
    const { container } = render(
      <GomoRichEditor
        onChange={vi.fn()}
        minHeightClassName="min-h-[120px] sm:min-h-[140px]"
        maxHeightClassName="max-h-[45vh] overflow-y-auto overscroll-contain"
      />
    );

    const cls = editableClass(container);
    // The caller's min-height still applies…
    expect(cls).toContain("min-h-[120px]");
    // …and the cap + internal scrolling land on the editable itself.
    expect(cls).toContain("max-h-[45vh]");
    expect(cls).toContain("overflow-y-auto");
    expect(cls).toContain("overscroll-contain");
  });

  it("keeps the default min height and adds no cap when maxHeightClassName is omitted", () => {
    stubRAF();
    const { container } = render(<GomoRichEditor onChange={vi.fn()} />);

    const cls = editableClass(container);
    // Default min-height applies…
    expect(cls).toContain("min-h-[120px]");
    // …but nothing height-capping leaks into the class.
    expect(cls).not.toContain("max-h-[");
    expect(cls).not.toContain("overflow-y-auto");
  });

  it("does not collapse the class list when only maxHeightClassName is provided", () => {
    stubRAF();
    const { container } = render(
      <GomoRichEditor
        onChange={vi.fn()}
        maxHeightClassName="max-h-[40vh] overflow-y-auto"
      />
    );

    const cls = editableClass(container);
    expect(cls).toContain("min-h-[120px]"); // default min-height preserved
    expect(cls).toContain("max-h-[40vh]");
    expect(cls).toContain("overflow-y-auto");
    expect(cls).toContain("outline-none"); // base editor classes intact
    expect(cls).toContain("relative");
  });
});

describe("GomoRichEditor font-swap caret realignment", () => {
  // A focused editor + a spy on the native selection. Restored in every path.
  const setupFocusedEditor = () => {
    const selection = {
      removeAllRanges: vi.fn(),
      addRange: vi.fn(),
    } as unknown as Selection;
    const getSelectionSpy = vi
      .spyOn(window, "getSelection")
      .mockReturnValue(selection);
    return { selection, getSelectionSpy };
  };

  it("re-applies the DOM selection once fonts finish loading while focused", async () => {
    stubRAF();
    const { fontsMock, restore } = installFontsMock();
    const { selection, getSelectionSpy } = setupFocusedEditor();
    try {
      const { container } = render(<GomoRichEditor onChange={vi.fn()} />);
      const editable = container.querySelector("[contenteditable]") as HTMLElement | null;
      expect(editable).not.toBeNull();
      editable!.focus();

      // Fonts still loading: nothing re-applied yet.
      expect(selection.removeAllRanges).not.toHaveBeenCalled();

      // Font finishes loading → the focused editor re-applies its selection
      // so the browser re-measures the caret with the final font metrics.
      fontsMock._resolveReady();
      await fontsMock.ready;
      await Promise.resolve();

      expect(selection.removeAllRanges).toHaveBeenCalled();
      expect(selection.addRange).toHaveBeenCalled();
    } finally {
      getSelectionSpy.mockRestore();
      restore();
    }
  });

  it("does not touch the selection when the editor is not focused", async () => {
    stubRAF();
    const { fontsMock, restore } = installFontsMock();
    const { selection, getSelectionSpy } = setupFocusedEditor();
    try {
      render(<GomoRichEditor onChange={vi.fn()} />);

      fontsMock._resolveReady();
      await fontsMock.ready;
      await Promise.resolve();

      expect(selection.removeAllRanges).not.toHaveBeenCalled();
      expect(selection.addRange).not.toHaveBeenCalled();
    } finally {
      getSelectionSpy.mockRestore();
      restore();
    }
  });

  it("also realigns on a loadingdone batch while ready is still pending", async () => {
    stubRAF();
    const { fontsMock, restore } = installFontsMock();
    const { selection, getSelectionSpy } = setupFocusedEditor();
    try {
      const { container } = render(<GomoRichEditor onChange={vi.fn()} />);
      const editable = container.querySelector("[contenteditable]") as HTMLElement | null;
      editable!.focus();

      expect(selection.removeAllRanges).not.toHaveBeenCalled();

      // A font batch finishes (e.g. the @font-face stylesheet arriving late)
      // while fonts.ready is still pending → the loadingdone listener must
      // realign the caret too.
      fontsMock._fireLoadingDone();
      await Promise.resolve();

      expect(selection.removeAllRanges).toHaveBeenCalled();
      expect(selection.addRange).toHaveBeenCalled();
    } finally {
      getSelectionSpy.mockRestore();
      restore();
    }
  });
});

describe("GomoRichEditor Enter-to-submit", () => {
  it("submits on Enter when no popup is open", () => {
    stubRAF();
    const onSubmit = vi.fn();
    const { container } = render(<GomoRichEditor onChange={vi.fn()} onSubmit={onSubmit} />);
    const editable = container.querySelector("[contenteditable]") as HTMLElement;

    editable.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("does not submit when the slash menu is open", () => {
    stubRAF();
    mockSlashPopupActive = true;
    try {
      const onSubmit = vi.fn();
      const { container } = render(<GomoRichEditor onChange={vi.fn()} onSubmit={onSubmit} />);
      const editable = container.querySelector("[contenteditable]") as HTMLElement;

      editable.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

      expect(onSubmit).not.toHaveBeenCalled();
    } finally {
      mockSlashPopupActive = false;
    }
  });

  it("intercepts Enter before ProseMirror: no paragraph is inserted", () => {
    stubRAF();
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    const { container } = render(
      <GomoRichEditor
        onChange={onChange}
        onSubmit={onSubmit}
        contentJson={{
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
        }}
      />
    );
    onChange.mockClear();
    const editable = container.querySelector("[contenteditable]") as HTMLElement;

    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    editable.dispatchEvent(event);

    expect(onSubmit).toHaveBeenCalledTimes(1);
    // Cancelled in the capture phase, so the base keymap never ran — the doc is
    // untouched and nothing flashes.
    expect(event.defaultPrevented).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("lets Shift+Enter insert a line break without submitting", () => {
    stubRAF();
    const onSubmit = vi.fn();
    const { container } = render(<GomoRichEditor onChange={vi.fn()} onSubmit={onSubmit} />);
    const editable = container.querySelector("[contenteditable]") as HTMLElement;

    editable.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true })
    );

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("ignores Enter while an IME composition is active", () => {
    stubRAF();
    const onSubmit = vi.fn();
    const { container } = render(<GomoRichEditor onChange={vi.fn()} onSubmit={onSubmit} />);
    const editable = container.querySelector("[contenteditable]") as HTMLElement;

    editable.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })
    );

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("leaves Enter as a plain newline when no onSubmit is provided", () => {
    stubRAF();
    const onChange = vi.fn();
    const { container } = render(<GomoRichEditor onChange={onChange} />);
    onChange.mockClear();
    const editable = container.querySelector("[contenteditable]") as HTMLElement;

    editable.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    // Not intercepted: ProseMirror handles it and the doc changes.
    expect(onChange).toHaveBeenCalled();
  });
});
