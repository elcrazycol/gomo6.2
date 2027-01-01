import { render, screen, fireEvent, waitFor, act, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type RefObject } from "react";
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { MessageComposer } from "./MessageComposer";

// ─── Mocks ───────────────────────────────────────────────────────────────────

const { mockHaptics } = vi.hoisted(() => ({
  mockHaptics: { tick: vi.fn(), success: vi.fn() },
}));

vi.mock("@/lib/haptics", () => ({
  hapticTick: mockHaptics.tick,
  hapticSuccess: mockHaptics.success,
}));


const editorSpies = vi.hoisted(() => ({
  insertEmojiOpts: [] as any[],
  focusCalls: [] as boolean[],
  toolbarVisibility: [] as boolean[],
  clearCalls: 0,
  events: [] as string[],
  // Mutable so a test can attach a fake state/view/on/off for the caret.
  mockEditor: { isActive: () => false } as any,
}));

const makeDoc = (value: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
});

vi.mock("@/components/GomoRichEditor", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require("react");
  const mockEditor = editorSpies.mockEditor;
  return {
    GomoRichEditor: React.forwardRef(
      (
        {
          placeholder,
          onChange,
          onSubmit,
          resetKey,
          contentJson,
          minHeightClassName,
          maxHeightClassName,
          showToolbar,
          showSelectionToolbar,
          toolbarClassName,
        }: any,
        ref: any
      ) => {
        React.useEffect(() => {
          editorSpies.toolbarVisibility.push(Boolean(showToolbar));
        });
        const handle = {
          focus: () => {
            editorSpies.focusCalls.push(true);
          },
          insertText: (value: string) => {
            onChange?.({ json: makeDoc(value), text: value });
          },
          clear: () => {
            editorSpies.clearCalls += 1;
            editorSpies.events.push("clear");
            onChange?.({ json: makeDoc(""), text: "" });
          },
          insertEmoji: (
            data: { emojiId: string; packId: string; url: string; name: string },
            opts?: { focus?: boolean }
          ) => {
            editorSpies.insertEmojiOpts.push(opts ?? null);
            onChange?.({ json: makeDoc(`[e:${data.emojiId}]`), text: `[e:${data.emojiId}]` });
          },
          getEditor: () => mockEditor,
        };
        if (typeof ref === "function") {
          ref(handle);
        } else if (ref) {
          ref.current = handle;
        }
        return (
          <div
            data-testid="gomo-rich-editor"
            data-min-height={minHeightClassName}
            data-max-height={maxHeightClassName}
            data-show-toolbar={showToolbar ? "true" : "false"}
            data-selection-toolbar={showSelectionToolbar ? "true" : "false"}
            data-toolbar-class={toolbarClassName ?? ""}
            data-reset-key={resetKey}
          >
            <textarea
              data-testid="rich-editor-textarea"
              placeholder={placeholder}
              onKeyDown={(e: React.KeyboardEvent) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  onSubmit?.();
                }
              }}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                onChange?.({ json: makeDoc(e.target.value), text: e.target.value })
              }
            />
          </div>
        );
      }
    ),
    // The formatting panel renders the toolbar OUTSIDE the editor, so the
    // mock must expose it too.
    Toolbar: ({ editor, className }: any) => (
      <div data-testid="external-toolbar" data-editor={editor ? "yes" : "no"} data-class={className ?? ""}>
        toolbar
      </div>
    ),
    GomoRichEditorHandle: null,
  };
});

vi.mock("./VoiceRecorder", () => ({
  VoiceRecorder: ({ onRowLockChange }: { onRowLockChange?: (locked: boolean) => void }) => (
    <div className="voice-record is-ready" data-testid="voice-recorder">
      <button type="button" aria-label="Открыть черновик" onClick={() => onRowLockChange?.(true)}>
        open
      </button>
    </div>
  ),
}));

vi.mock("@/components/emoji/EmojiPanel", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require("react");
  const EmojiPanel = React.forwardRef(function MockEmojiPanel(
    {
      onEmojiSelect,
      onUnicodeEmojiSelect,
      onOpenChange,
      onKeyboardTransitionStart,
      onKeyboardTransitionCancel,
      onPanelClose,
      children,
    }: any,
    ref: any
  ) {
    const [open, setOpen] = React.useState(false);
    const openRef = React.useRef(false);
    openRef.current = open;
    const close = (restore = true, keyboardExpected = false) => {
      if (!openRef.current) return;
      openRef.current = false;
      setOpen(false);
      onOpenChange?.(false);
      onPanelClose?.(restore || keyboardExpected);
    };
    React.useImperativeHandle(ref, () => ({ close, isOpen: () => openRef.current, setPickerMode: () => {} }));
    return (
      <div data-testid="emoji-panel" data-open={open ? "true" : "false"}>
        <div
          onClick={() => {
            if (openRef.current) {
              close(true, false);
              return;
            }
            openRef.current = true;
            setOpen(true);
            onOpenChange?.(true);
            onKeyboardTransitionStart?.({ slotHeight: 300, keyboardOpen: false });
          }}
        >
          {children}
        </div>
        <button
          type="button"
          data-testid="insert-emoji"
          onClick={() =>
            onEmojiSelect({ emojiId: "test-emoji-id", packId: "test-pack", url: "/test.webp", name: "test" })
          }
        >
          custom
        </button>
        <button type="button" data-testid="insert-unicode" onClick={() => onUnicodeEmojiSelect?.("😀")}>
          unicode
        </button>
        {open && (
          <button type="button" data-testid="emoji-panel-close" onClick={() => close(true, false)}>
            close panel
          </button>
        )}
      </div>
    );
  });
  return { EmojiPanel };
});

const { mockEmojiSwap } = vi.hoisted(() => ({
  mockEmojiSwap: {
    isTouch: false,
    open: false,
    height: 0,
    toggle: vi.fn(),
    // Faithful to the real hook's closePanel: it flips the swap closed in
    // the same batch (so the sheet's exit slide and the composer's lift
    // handoff see the closed swap on the very next render, like on device).
    closePanel: vi.fn((refocus: boolean) => {
      mockEmojiSwap.open = false;
      mockEmojiSwap.isSheetVisible = () => true;
      void refocus;
    }),
    isSheetVisible: vi.fn(() => false),
  } as any,
}));

vi.mock("@/hooks/useEmojiKeyboardSwap", () => ({
  useEmojiKeyboardSwap: () => mockEmojiSwap,
}));

const { mockMobileKeyboard } = vi.hoisted(() => ({
  mockMobileKeyboard: { keyboardInset: 0, viewportHeight: 0 } as any,
}));

vi.mock("@/hooks/useMobileKeyboard", () => ({
  useMobileKeyboard: () => mockMobileKeyboard,
}));

// The composer's diagnostics strip reads the keyboard state directly via
// getMobileKeyboardState — point it at the same mock.
vi.mock("@/lib/mobileKeyboard", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/mobileKeyboard")>();
  return { ...mod, getMobileKeyboardState: () => mockMobileKeyboard };
});

// CSS.supports is not available in jsdom
beforeAll(() => {
  if (typeof CSS === "undefined") {
    (globalThis as any).CSS = { supports: vi.fn().mockReturnValue(false) };
  } else if (!CSS.supports) {
    CSS.supports = vi.fn().mockReturnValue(false) as any;
  }
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

function setup(overrides: {
  draft?: string;
  isSending?: boolean;
  onTyping?: (isTyping: boolean) => void;
  botReplyMarkup?: any;
  composerRef?: RefObject<{ focus: () => void; insertText: (text: string) => void; clear: () => void; insertEmoji: (data: unknown, opts?: { focus?: boolean }) => void; getEditor: () => null } | null>;
} = {}) {
  const setDraft = vi.fn();
  const onSend = vi.fn();
  const onTyping = overrides.onTyping ?? vi.fn();
  const composerRef = overrides.composerRef ?? { current: null };

  const utils = render(
    <MessageComposer
      draft={overrides.draft ?? ""}
      setDraft={setDraft}
      isSending={overrides.isSending ?? false}
      onSend={onSend}
      composerRef={composerRef}
      onTyping={onTyping}
      botReplyMarkup={overrides.botReplyMarkup}
      onBotReplyKeyboardPress={overrides.botReplyMarkup ? vi.fn() : undefined}
    />,
  );

  const textarea = screen.getByPlaceholderText("Сообщение") as HTMLTextAreaElement;
  const sendButton = screen.getByRole("button", { name: /send|отправить/i }) as HTMLButtonElement;

  return { ...utils, setDraft, onSend, onTyping, textarea, sendButton, composerRef };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("MessageComposer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    editorSpies.insertEmojiOpts.length = 0;
    editorSpies.focusCalls.length = 0;
    editorSpies.toolbarVisibility.length = 0;
    editorSpies.clearCalls = 0;
    editorSpies.events.length = 0;
    mockEmojiSwap.open = false;
    mockEmojiSwap.height = 0;
    mockEmojiSwap.isTouch = false;
    mockEmojiSwap.isSheetVisible = () => false;
    mockEmojiSwap.toggle = vi.fn();
    mockEmojiSwap.closePanel = vi.fn((refocus: boolean) => {
      mockEmojiSwap.open = false;
      void refocus;
    });
    mockMobileKeyboard.keyboardInset = 0;
    mockMobileKeyboard.keyboardHeight = 0;
    mockMobileKeyboard.viewportHeight = 0;
    mockMobileKeyboard.isTouch = false;
    delete editorSpies.mockEditor.state;
    delete editorSpies.mockEditor.view;
    delete editorSpies.mockEditor.on;
    delete editorSpies.mockEditor.off;
    delete editorSpies.mockEditor.isDestroyed;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the always-visible composer with emoji and send buttons", () => {
    const { textarea, sendButton } = setup();
    expect(textarea).toBeInTheDocument();
    expect(sendButton).toBeInTheDocument();
    // No article-editor toggle: formatting lives in the selection bubble.
    expect(screen.queryByRole("button", { name: "Развернуть компоузер" })).not.toBeInTheDocument();
    expect(screen.getByTestId("gomo-rich-editor")).toHaveAttribute("data-selection-toolbar", "true");
    // The editor is always at the full input height — no collapsed pill.
    expect(screen.getByTestId("gomo-rich-editor")).toHaveAttribute("data-min-height", "min-h-[20px]");
  });

  it("keeps the editor focused when pressing the composer chrome (pill padding, empty row space)", () => {
    const { container, textarea } = setup();
    textarea.focus();
    expect(document.activeElement).toBe(textarea);
    const blurSpy = vi.fn();
    textarea.addEventListener("blur", blurSpy);
    const press = (el: Element, button = 0) => {
      const ev = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button });
      el.dispatchEvent(ev);
      return ev;
    };
    // A press on non-interactive composer chrome is preventDefault'ed — the
    // browser's default focus move (blur → mobile keyboard dismiss) is
    // cancelled, so the editor keeps focus.
    const root = container.querySelector(".composer") as HTMLElement;
    const pill = container.querySelector(".composer-input-pill") as HTMLElement;
    expect(press(pill).defaultPrevented).toBe(true);
    expect(press(root).defaultPrevented).toBe(true);
    expect(blurSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(textarea);
    // Interactive controls keep their native behaviour — the emoji trigger
    // must still be pressable, its own handlers own the focus.
    expect(press(screen.getByLabelText("Добавить эмодзи")).defaultPrevented).toBe(false);
    // Non-primary buttons are left alone too (middle-click paste, etc.).
    expect(press(pill, 1).defaultPrevented).toBe(false);
  });

  it("keeps the editor focused when pressing the disabled send button (empty composer)", () => {
    const { sendButton } = setup();
    expect(sendButton).toBeDisabled();
    // A tap on the inert disabled button must not move focus (on iOS it would
    // dismiss the keyboard): the guard covers disabled buttons as chrome.
    const ev = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    sendButton.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });

  it("desktop: the paperclip opens the native picker directly, no attach sheet", () => {
    const { container } = setup();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const clickSpy = vi.spyOn(input, "click").mockImplementation(() => {});
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("attach-sheet")).not.toBeInTheDocument();
  });

  it("touch: the paperclip opens the attach sheet in the keyboard slot (no native picker)", () => {
    mockMobileKeyboard.isTouch = true;
    setup();
    mockEmojiSwap.open = true; // the shared keyboard slot came up
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));
    expect(screen.getByTestId("attach-sheet")).toBeInTheDocument();
    // The slot was already open — the trigger only switched its content, no
    // toggle (and no keyboard summoned).
    expect(mockEmojiSwap.toggle).not.toHaveBeenCalled();
  });

  it("touch: an attach option reconfigures the hidden input; window focus ends the session and returns the keyboard", () => {
    mockMobileKeyboard.isTouch = true;
    const { container } = setup();
    mockEmojiSwap.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "Камера" }));
    expect(input.getAttribute("accept")).toBe("image/*");
    expect(input.getAttribute("capture")).toBe("environment");
    // The native sheet closed (page regained focus): the attach session ends,
    // the keyboard returns via the swap's closePanel, and the attach sheet
    // exits with its slide (it unmounts after the exit animation).
    fireEvent.focus(window);
    expect(screen.getByTestId("attach-sheet")).toHaveClass("is-closing");
    expect(mockEmojiSwap.closePanel).toHaveBeenCalledWith(true);
  });

  it("touch: the gallery source takes photos AND videos, multiple", () => {
    mockMobileKeyboard.isTouch = true;
    const { container } = setup();
    mockEmojiSwap.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: /Фото и видео/ }));
    // One picker for the whole gallery: the phone's own grid decides what a
    // "photo or video" is, so no `capture` (which would open the camera app).
    expect(input.getAttribute("accept")).toBe("image/*,video/*");
    expect(input.hasAttribute("capture")).toBe(false);
    expect(input.hasAttribute("multiple")).toBe(true);
  });

  it("touch: the file source offers documents and archives, never images", () => {
    mockMobileKeyboard.isTouch = true;
    const { container } = setup();
    mockEmojiSwap.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: /^Файл/ }));
    const accept = input.getAttribute("accept") || "";
    expect(accept).toContain(".docx");
    expect(accept).toContain(".zip");
    expect(accept).toContain(".epub");
    // A native picker cannot exclude types, so the document source simply does
    // not mention them.
    expect(accept).not.toContain("image/");
    expect(accept).not.toContain("video/");
  });

  it("touch: the camera source is a single photo", () => {
    mockMobileKeyboard.isTouch = true;
    const { container } = setup();
    mockEmojiSwap.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "Камера" }));
    expect(input.hasAttribute("multiple")).toBe(false);
  });

  it("touch: re-tapping the paperclip closes the sheet and returns the keyboard", () => {
    mockMobileKeyboard.isTouch = true;
    setup();
    mockEmojiSwap.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));
    expect(screen.getByTestId("attach-sheet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));
    // The swap closes with the keyboard returning; the sheet exits with its
    // slide (it unmounts after the exit animation).
    expect(screen.getByTestId("attach-sheet")).toHaveClass("is-closing");
    expect(mockEmojiSwap.closePanel).toHaveBeenCalledWith(true);
  });

  it("touch: tapping outside the attach sheet closes it WITHOUT the keyboard", () => {
    mockMobileKeyboard.isTouch = true;
    setup();
    mockEmojiSwap.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));
    const sheet = screen.getByTestId("attach-sheet");
    // A tap inside the sheet (on an option) must NOT close it.
    fireEvent.mouseDown(screen.getByRole("button", { name: "Камера" }));
    expect(sheet).toBeInTheDocument();
    expect(mockEmojiSwap.closePanel).not.toHaveBeenCalled();
    // A tap outside (on the message list / page) closes it: the swap flips
    // closed inside closePanel (same batch), the panel exits with a glide
    // (is-closing) and the keyboard does NOT return — the editor was
    // deliberately blurred by the swap, so the composer slides down with the
    // departing sheet instead.
    fireEvent.mouseDown(document.body);
    expect(mockEmojiSwap.closePanel).toHaveBeenCalledWith(false);
    expect(sheet).toHaveClass("is-closing");
  });

  it("touch: tapping the editor does NOT close the attach sheet via the outside handler (the tap's own focus owns it)", () => {
    mockMobileKeyboard.isTouch = true;
    const { textarea } = setup();
    mockEmojiSwap.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));
    const sheet = screen.getByTestId("attach-sheet");
    // A tap on the editor must not close the sheet here: the focus lands on an
    // editable, the hook's focusin flips the swap closed, and the composer
    // keeps its lift while the keyboard returns (no glide-down blink).
    fireEvent.mouseDown(textarea);
    expect(sheet).toBeInTheDocument();
    expect(mockEmojiSwap.closePanel).not.toHaveBeenCalled();
    // Emulate the focusin close: the swap flips closed with the editor
    // focused — the sheet exits with its slide, keyboard returning.
    fireEvent.focus(textarea);
    mockEmojiSwap.open = false;
    fireEvent.mouseDown(document.body);
    expect(sheet).toHaveClass("is-closing");
  });

  it("touch: Escape closes the attach sheet WITHOUT the keyboard", () => {
    mockMobileKeyboard.isTouch = true;
    setup();
    mockEmojiSwap.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("attach-sheet")).toHaveClass("is-closing");
    expect(mockEmojiSwap.closePanel).toHaveBeenCalledWith(false);
  });

  it("touch: the paperclip switches the open slot from the emoji panel to the attach sheet", () => {
    mockMobileKeyboard.isTouch = true;
    setup();
    mockEmojiSwap.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));
    expect(screen.getByTestId("attach-sheet")).toBeInTheDocument();
    // Both sheets never stack: switching to attach leaves the emoji trigger
    // inactive.
    expect(screen.getByTestId("emoji-panel")).toHaveAttribute("data-open", "false");
    expect(screen.getByRole("button", { name: "Добавить эмодзи" })).toHaveAttribute("aria-pressed", "false");
  });

  it("touch: opening the attach sheet from the emoji panel hands the slot over without stacking", async () => {
    mockMobileKeyboard.isTouch = true;
    mockEmojiSwap.toggle.mockImplementation(() => {
      mockEmojiSwap.open = true;
      mockEmojiSwap.height = 300;
    });
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Добавить эмодзи" }));
    expect(screen.getByTestId("emoji-panel")).toHaveAttribute("data-open", "true");

    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));

    expect(screen.getByTestId("emoji-panel")).toHaveAttribute("data-open", "false");
    expect(mockEmojiSwap.toggle).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("attach-sheet")).toBeInTheDocument();
    expect(screen.getByTestId("attach-sheet")).not.toHaveClass("is-closing");
  });

  it("touch: opening the emoji panel from the attach sheet closes attach immediately", async () => {
    mockMobileKeyboard.isTouch = true;
    setup();
    mockEmojiSwap.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить файл" }));
    expect(screen.getByTestId("attach-sheet")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Добавить эмодзи" }));

    expect(screen.getByTestId("emoji-panel")).toHaveAttribute("data-open", "true");
    expect(screen.queryByTestId("attach-sheet")).not.toBeInTheDocument();
    expect(mockEmojiSwap.closePanel).toHaveBeenCalledWith(false);
  });

  it("keeps the full input height regardless of focus, paperclip always on the left", () => {
    const { textarea } = setup();
    fireEvent.focus(textarea);
    expect(screen.getByTestId("gomo-rich-editor")).toHaveAttribute("data-min-height", "min-h-[20px]");
    // The paperclip is always available; no formatting row above the field.
    expect(screen.getByRole("button", { name: "Прикрепить файл" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Развернуть компоузер" })).not.toBeInTheDocument();
  });

  it("stays at the full input height after blur (no collapsing animation)", () => {
    const { textarea } = setup();
    fireEvent.focus(textarea);
    expect(screen.getByTestId("gomo-rich-editor")).toHaveAttribute("data-min-height", "min-h-[20px]");

    fireEvent.blur(textarea);
    expect(screen.getByTestId("gomo-rich-editor")).toHaveAttribute("data-min-height", "min-h-[20px]");
  });

  it("does not collapse on blur when the draft is not empty", () => {
    const { textarea } = setup({ draft: "Hello" });
    fireEvent.focus(textarea);
    fireEvent.blur(textarea);
    expect(screen.getByTestId("gomo-rich-editor")).toHaveAttribute("data-min-height", "min-h-[20px]");
  });

  it("send button is disabled when draft is empty", () => {
    const { sendButton } = setup({ draft: "" });
    expect(sendButton).toBeDisabled();
  });

  it("send button is enabled when draft has content", () => {
    const { sendButton } = setup({ draft: "Hello" });
    expect(sendButton).not.toBeDisabled();
  });

  it("send button is enabled for an emoji-only draft", () => {
    const { sendButton } = setup({ draft: "[e:abc-123]" });
    expect(sendButton).not.toBeDisabled();
  });

  it("keeps the send button live while an earlier message is still sending", () => {
    // Telegram's clock is not a lock: a burst of messages is normal, and the
    // outbox delivers them in order.
    const { sendButton, onSend } = setup({ draft: "Second message", isSending: true });
    expect(sendButton).not.toBeDisabled();
    void userEvent.click(sendButton);
    return waitFor(() => expect(onSend).toHaveBeenCalled());
  });

  it("sends via the send button", async () => {
    const { sendButton, onSend } = setup({ draft: "Hello" });
    await userEvent.click(sendButton);
    await waitFor(() => expect(onSend).toHaveBeenCalled());
  });

  it("confirms a send with the tactile cue", async () => {
    mockHaptics.success.mockClear();
    const { sendButton } = setup({ draft: "Hello" });

    await userEvent.click(sendButton);

    expect(mockHaptics.success).toHaveBeenCalledTimes(1);
  });

  it("calls onSend when Enter is pressed (desktop)", async () => {
    const { textarea, onSend } = setup({ draft: "Hello" });
    await userEvent.type(textarea, "Hello");
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
    await waitFor(() => expect(onSend).toHaveBeenCalled());
  });

  it("does not send on Shift+Enter", async () => {
    const { textarea, onSend } = setup({ draft: "Hello" });
    await userEvent.type(textarea, "Hello");
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("clears the editor in the same tick as Enter, before onSend", async () => {
    // The optimistic send resolves only after the network round-trip. Clearing
    // must not wait for it — otherwise the sent text (and ProseMirror's Enter
    // paragraph) stays visible for the whole request.
    const onSend = vi.fn(() => editorSpies.events.push("send"));
    const composerRef = { current: null } as RefObject<{
      insertText: (text: string) => void;
    } | null>;

    function Host() {
      const [draft, setDraft] = useState("");
      return (
        <MessageComposer
          draft={draft}
          setDraft={setDraft}
          isSending={false}
          onSend={onSend}
          composerRef={composerRef as never}
        />
      );
    }

    render(<Host />);
    act(() => composerRef.current?.insertText("hi"));

    const textarea = screen.getByTestId("rich-editor-textarea");
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(editorSpies.clearCalls).toBe(1);
    // Synchronously, in this order — so the text is gone the moment it is sent.
    expect(editorSpies.events).toEqual(["clear", "send"]);
  });

  it("calls onTyping(true) when the user starts typing", () => {
    const onTyping = vi.fn();
    const { textarea } = setup({ onTyping, draft: "" });
    fireEvent.change(textarea, { target: { value: "H" } });
    expect(onTyping).toHaveBeenCalledWith(true);
  });

  it("serializes editor output into the messenger wire format", async () => {
    const { setDraft, textarea } = setup();
    await userEvent.type(textarea, "hi");
    expect(setDraft).toHaveBeenCalledWith("hi");
  });

  it("shows the counter when remaining < 100 chars", () => {
    const longText = "a".repeat(3901);
    setup({ draft: longText });
    expect(screen.getByText("99")).toBeInTheDocument();
  });

  it("applies the critical class when remaining < 20", () => {
    const longText = "a".repeat(3982);
    const { container } = render(
      <MessageComposer
        draft={longText}
        setDraft={vi.fn()}
        isSending={false}
        onSend={vi.fn()}
        composerRef={{ current: null }}
      />,
    );
    expect(container.querySelector(".is-critical")).toBeInTheDocument();
  });

  it("does not show the counter when remaining >= 100", () => {
    setup({ draft: "short" });
    expect(screen.queryByText(/\d+/)).not.toBeInTheDocument();
  });

  it("disables send while files are uploading and shows progress", () => {
    render(
      <MessageComposer
        draft="Привет"
        setDraft={vi.fn()}
        isSending={false}
        onSend={vi.fn()}
        composerRef={{ current: null }}
        uploadingFiles={[{ id: "u1", name: "photo.png", percent: 42, type: "image" }]}
      />,
    );
    const button = screen.getByRole("button", { name: /send|отправить/i }) as HTMLButtonElement;
    expect(button).toBeDisabled();
    expect(screen.getByText("photo.png")).toBeInTheDocument();
    expect(screen.getByText("42%")).toBeInTheDocument();
  });

  it("has no article editor, formatting row or fullscreen shell", () => {
    const { container } = setup({ draft: "Hello" });
    // Telegram's composer: field with emoji, mic/send. Nothing else.
    expect(container.querySelector(".composer-panel-row")).not.toBeInTheDocument();
    expect(container.querySelector(".composer-fs-overlay")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "На весь экран" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("external-toolbar")).not.toBeInTheDocument();
    // With text in the field the paperclip moves to the chat menu.
    expect(screen.queryByRole("button", { name: "Прикрепить файл" })).not.toBeInTheDocument();
    expect(screen.getByTestId("gomo-rich-editor")).toHaveAttribute("data-max-height", "max-h-[128px] overflow-y-auto overscroll-contain");
  });

  it("hides the paperclip and bot keyboard trigger while the draft has text", () => {
    setup({ draft: "", botReplyMarkup: { reply_keyboard: [[{ text: "Привет" }]] } });
    expect(screen.getByRole("button", { name: "Прикрепить файл" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /клавиатуру бота/i })).toBeInTheDocument();
    cleanup();
    setup({ draft: "Hello", botReplyMarkup: { reply_keyboard: [[{ text: "Привет" }]] } });
    expect(screen.queryByRole("button", { name: "Прикрепить файл" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /клавиатуру бота/i })).not.toBeInTheDocument();
  });

  it("opens the file picker when attachSignal increments", () => {
    const { container, rerender } = render(
      <MessageComposer
        draft="Hello"
        setDraft={vi.fn()}
        isSending={false}
        onSend={vi.fn()}
        composerRef={{ current: null }}
        attachSignal={0}
      />,
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const clickSpy = vi.spyOn(input, "click").mockImplementation(() => {});
    rerender(
      <MessageComposer
        draft="Hello"
        setDraft={vi.fn()}
        isSending={false}
        onSend={vi.fn()}
        composerRef={{ current: null }}
        attachSignal={1}
      />,
    );
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  describe("emoji panel ↔ keyboard", () => {
    /**
     * Mount the composer inside a chat panel — the element that owns the
     * bottom slot (`--kb-sheet`, see messenger.css). The keyboard's own slot
     * (`--kb-inset`) belongs to lib/mobileKeyboard and is mocked here.
     */
    const mountPanel = () => {
      const tree = () => (
        <div className="chat-panel">
          <MessageComposer
            draft=""
            setDraft={vi.fn()}
            isSending={false}
            onSend={vi.fn()}
            composerRef={{ current: null }}
          />
        </div>
      );
      const view = render(tree());
      const panel = view.container.querySelector(".chat-panel") as HTMLElement;
      // A re-render is how a test delivers new mock keyboard values (the real
      // component re-renders from useSyncExternalStore).
      const poke = () => view.rerender(tree());
      return { panel, poke };
    };

    it("freezes the panel to the sheet height the moment it opens (no flash at the bottom)", () => {
      mockEmojiSwap.open = true;
      mockEmojiSwap.height = 340;
      const { panel } = mountPanel();
      expect(panel.style.height).toBe("340px");
      expect(panel.style.bottom).toBe("auto");
    });

    it("holds the slot while the keyboard is still leaving — the composer does not ride", async () => {
      mockEmojiSwap.open = true;
      mockEmojiSwap.height = 340;
      const { panel } = mountPanel();
      // The keyboard reports its live geometry on the way out: irrelevant,
      // the panel is frozen to a fixed height now.
      mockMobileKeyboard.keyboardInset = 200;
      await waitFor(() => expect(panel.style.height).toBe("340px"));
      mockMobileKeyboard.keyboardInset = 0;
      await waitFor(() => expect(panel.style.height).toBe("340px"));
    });

    it("hands the slot back only once the keyboard has climbed into it", async () => {
      mockEmojiSwap.open = true;
      mockEmojiSwap.height = 340;
      const { panel, poke } = mountPanel();
      // Trigger re-tap / tapping the editor: focus moves back into an editable
      // (closePanel(true) focuses the editor synchronously), so the callback
      // keeps the frozen height until the keyboard actually arrives.
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.focus();
      mockEmojiSwap.open = false;
      poke();
      // Halfway up: the sheet still holds the slot, so the composer does not
      // drop to the bottom and rise again with the keyboard.
      mockMobileKeyboard.keyboardInset = 170;
      await waitFor(() => expect(panel.style.height).toBe("340px"));
      // The keyboard is fully back: the slot is handed over.
      mockMobileKeyboard.keyboardInset = 340;
      await waitFor(() => expect(panel.style.height).toBe(""));
      input.remove();
    });

    it("glides the slot back with the sheet's exit slide when the keyboard is not coming back", () => {
      vi.useFakeTimers();
      try {
        mockEmojiSwap.open = true;
        mockEmojiSwap.height = 300;
        const { panel, poke } = mountPanel();
        // Outside tap / Escape: the swap closes without refocusing, so the
        // keyboard never returns and the panel glides back to full height in
        // sync with the sheet's exit slide.
        mockEmojiSwap.open = false;
        poke();
        expect(panel.style.transition).toContain("height");
        act(() => {
          vi.advanceTimersByTime(600);
        });
        expect(panel.style.height).toBe("");
      } finally {
        vi.useRealTimers();
      }
    });

    it("takes a taller slot when a second sheet open measures more", () => {
      mockEmojiSwap.open = true;
      mockEmojiSwap.height = 320;
      const { panel, poke } = mountPanel();
      mockEmojiSwap.height = 340;
      poke();
      expect(panel.style.height).toBe("340px");
      expect(mockEmojiSwap.open).toBe(true);
    });

    it("never writes the old panel-wide inset override", () => {
      mockEmojiSwap.open = true;
      mockEmojiSwap.height = 340;
      const { panel } = mountPanel();
      expect(panel.style.getPropertyValue("--kb-inset")).toBe("");
    });
  });

  describe("bot reply keyboard", () => {
    const markup = {
      reply_keyboard: [
        [{ text: "/help" }, { text: "/time" }],
        [{ text: "Привет боту" }],
      ],
      resize_keyboard: true,
    };

    function renderBotComposer(onPress = vi.fn(), withMarkup = true) {
      const view = render(
        <MessageComposer
          draft=""
          setDraft={vi.fn()}
          isSending={false}
          onSend={vi.fn()}
          composerRef={{ current: null }}
          botReplyMarkup={withMarkup ? markup : null}
          onBotReplyKeyboardPress={onPress}
        />,
      );
      return { ...view, onPress };
    }

    it("places emoji and the keyboard trigger inside the input pill", () => {
      const { container } = renderBotComposer();
      const pill = container.querySelector(".composer-input-pill") as HTMLElement;
      const keyboard = screen.getByRole("button", { name: "Скрыть клавиатуру бота" });
      const emoji = screen.getByRole("button", { name: /эмодзи/i });
      expect(pill).toContainElement(keyboard);
      expect(pill).toContainElement(emoji);
      expect(emoji.compareDocumentPosition(keyboard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("hides the trigger when the bot has no reply keyboard", () => {
      renderBotComposer(vi.fn(), false);
      expect(screen.queryByRole("button", { name: /клавиатуру бота/i })).not.toBeInTheDocument();
    });

    it("auto-opens the inline panel on desktop and toggles it, sending button text on press", async () => {
      const { onPress } = renderBotComposer();
      // Telegram shows a bot's reply keyboard as soon as it arrives.
      expect(screen.getByRole("group", { name: "Клавиатура бота" })).toBeInTheDocument();
      const hide = screen.getByRole("button", { name: "Скрыть клавиатуру бота" });
      expect(hide).toHaveAttribute("aria-pressed", "true");

      await userEvent.click(hide);
      expect(screen.queryByRole("group", { name: "Клавиатура бота" })).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Показать клавиатуру бота" }));
      expect(screen.getByRole("group", { name: "Клавиатура бота" })).toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Привет боту" }));
      expect(onPress).toHaveBeenCalledWith("Привет боту");

      expect(screen.queryByText("Клавиатура бота")).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Скрыть клавиатуру бота" }));
      expect(screen.queryByRole("group", { name: "Клавиатура бота" })).not.toBeInTheDocument();
    });

    it("opens the keyboard in the mobile keyboard slot and returns the keyboard on close", async () => {
      mockMobileKeyboard.isTouch = true;
      mockEmojiSwap.open = false;
      mockEmojiSwap.isSheetVisible = () => false;
      mockEmojiSwap.toggle = vi.fn(() => {
        mockEmojiSwap.open = true;
      });
      const { onPress } = renderBotComposer();
      const trigger = screen.getByRole("button", { name: "Показать клавиатуру бота" });
      await userEvent.click(trigger);
      expect(mockEmojiSwap.toggle).toHaveBeenCalledTimes(1);
      const sheet = screen.getByTestId("bot-keyboard-sheet");
      expect(sheet).toBeInTheDocument();
      expect(trigger).toHaveAttribute("aria-pressed", "true");
      expect(trigger).toHaveAccessibleName("Скрыть клавиатуру бота");

      await userEvent.click(screen.getByRole("button", { name: "Привет боту" }));
      expect(onPress).toHaveBeenCalledWith("Привет боту");
      // Pressing a button keeps the bot keyboard open.
      expect(screen.getByTestId("bot-keyboard-sheet")).toBeInTheDocument();

      await userEvent.click(trigger);
      expect(mockEmojiSwap.closePanel).toHaveBeenCalledWith(true);
      expect(screen.getByRole("button", { name: "Показать клавиатуру бота" })).toHaveAttribute("aria-pressed", "false");
    });

    it("hands the keyboard slot over from the emoji panel", async () => {
      mockMobileKeyboard.isTouch = true;
      mockEmojiSwap.open = false;
      mockEmojiSwap.isSheetVisible = () => false;
      mockEmojiSwap.toggle = vi.fn(() => {
        mockEmojiSwap.open = true;
      });
      renderBotComposer();
      await userEvent.click(screen.getByRole("button", { name: /эмодзи/i }));
      expect(screen.getByTestId("emoji-panel")).toHaveAttribute("data-open", "true");
      await userEvent.click(screen.getByRole("button", { name: "Показать клавиатуру бота" }));
      expect(screen.getByTestId("emoji-panel")).toHaveAttribute("data-open", "false");
      expect(screen.getByTestId("bot-keyboard-sheet")).toBeInTheDocument();
    });
  });

  describe("emoji picker", () => {
    it("inserts a custom emoji through the editor handle without refocusing", async () => {
      const { setDraft } = setup();
      await userEvent.click(screen.getByTestId("insert-emoji"));
      await waitFor(() => expect(setDraft).toHaveBeenCalledWith("[e:test-emoji-id]"));
      expect(editorSpies.insertEmojiOpts).toEqual([{ focus: false }]);
      expect(editorSpies.focusCalls.length).toBe(0);
    });

    it("inserts a standard Unicode emoji through the editor handle without refocusing", async () => {
      const { setDraft } = setup();
      await userEvent.click(screen.getByTestId("insert-unicode"));
      await waitFor(() => expect(setDraft).toHaveBeenCalledWith("😀"));
      expect(editorSpies.focusCalls.length).toBe(0);
    });

    it("toggles the shared emoji panel via the composer trigger", async () => {
      setup();
      const trigger = screen.getByRole("button", { name: "Добавить эмодзи" });
      expect(screen.getByTestId("emoji-panel")).toHaveAttribute("data-open", "false");

      await userEvent.click(trigger);
      expect(screen.getByTestId("emoji-panel")).toHaveAttribute("data-open", "true");
      expect(screen.getByRole("button", { name: "Скрыть эмодзи" })).toHaveAttribute("aria-pressed", "true");
      expect(document.querySelector(".composer")).toHaveClass("is-sheet-open");

      await userEvent.click(screen.getByRole("button", { name: "Скрыть эмодзи" }));
      expect(screen.getByTestId("emoji-panel")).toHaveAttribute("data-open", "false");
      expect(screen.getByRole("button", { name: "Добавить эмодзи" })).toHaveAttribute("aria-pressed", "false");
    });

    it("inserts without refocusing while the emoji panel stays open", async () => {
      setup();
      await userEvent.click(screen.getByRole("button", { name: "Добавить эмодзи" }));
      await userEvent.click(screen.getByTestId("insert-emoji"));
      expect(editorSpies.insertEmojiOpts).toEqual([{ focus: false }]);
      expect(editorSpies.focusCalls.length).toBe(0);
      expect(screen.getByTestId("emoji-panel")).toHaveAttribute("data-open", "true");
    });
  });

  describe("paste (Ctrl+V)", () => {
    function renderComposer(onAttachFiles: (files: File[]) => void) {
      render(
        <MessageComposer
          draft=""
          setDraft={vi.fn()}
          isSending={false}
          onSend={vi.fn()}
          composerRef={{ current: null }}
          onAttachFiles={onAttachFiles}
        />,
      );
      return screen.getByPlaceholderText("Сообщение") as HTMLTextAreaElement;
    }

    it("makes the input inert while a voice draft owns the row", () => {
      // A recorded draft covers the composer; the text field underneath must be
      // unreachable — no click, no Tab focus (Telegram disables it the same way).
      render(
        <MessageComposer
          draft=""
          setDraft={vi.fn()}
          isSending={false}
          onSend={vi.fn()}
          onSendVoice={vi.fn()}
          composerRef={{ current: null }}
          onAttachFiles={vi.fn()}
        />,
      );

      const inputPill = document.querySelector(".composer-input-pill") as HTMLElement;
      expect(inputPill.hasAttribute("inert")).toBe(false);

      fireEvent.click(screen.getByRole("button", { name: "Открыть черновик" }));

      expect(inputPill.hasAttribute("inert")).toBe(false);
      expect(document.querySelector(".composer-input-area")?.hasAttribute("inert")).toBe(true);
      expect(document.querySelector(".composer-attach-btn-wrap")?.hasAttribute("inert")).toBe(true);
    });

    it("forwards pasted files to onAttachFiles exactly once", () => {
      const onAttachFiles = vi.fn();
      const textarea = renderComposer(onAttachFiles);
      const file = new File(["png-data"], "photo.png", { type: "image/png" });

      fireEvent.paste(textarea, {
        clipboardData: {
          files: [file],
          items: [{ kind: "file", getAsFile: () => file }],
        },
      });

      expect(onAttachFiles).toHaveBeenCalledTimes(1);
      expect(onAttachFiles).toHaveBeenCalledWith([file]);
    });

    it("falls back to clipboardData.files when items carry no files", () => {
      const onAttachFiles = vi.fn();
      const textarea = renderComposer(onAttachFiles);
      const file = new File(["data"], "doc.txt", { type: "text/plain" });

      fireEvent.paste(textarea, {
        clipboardData: { files: [file], items: [{ kind: "string" }] },
      });

      expect(onAttachFiles).toHaveBeenCalledWith([file]);
    });

    it("lets plain text paste through untouched", () => {
      const onAttachFiles = vi.fn();
      const textarea = renderComposer(onAttachFiles);

      fireEvent.paste(textarea, {
        clipboardData: { files: [], items: [{ kind: "string" }] },
      });

      expect(onAttachFiles).not.toHaveBeenCalled();
    });
  });

  describe("reply banner", () => {
    it("caps a long reply preview to one ellipsized line with the author prefix", () => {
      const long = "Не удалось загрузить страницу. Возможно, приложение обновилось или соединение прервалось. ".repeat(4);
      const { container } = render(
        <MessageComposer
          draft=""
          setDraft={vi.fn()}
          isSending={false}
          onSend={vi.fn()}
          composerRef={{ current: null }}
          replyToMessage={{ id: "m1", content: long, is_deleted: false } as any}
          replySenderLabel="Собеседник"
          onCancelReply={vi.fn()}
        />,
      );
      const banner = container.querySelector(".composer-reply-banner") as HTMLElement;
      expect(banner).toBeInTheDocument();
      // The author and the preview are separate flex children: the label is a
      // capped prefix, the preview carries the ellipsis (`min-width: 0` — a
      // nowrap flex child without it widened the whole composer).
      expect(banner.querySelector(".reply-label")).toHaveTextContent("Собеседник");
      const preview = banner.querySelector(".reply-text") as HTMLElement;
      expect(preview.textContent!.length).toBeLessThanOrEqual(121);
      expect(preview.textContent!.endsWith("…")).toBe(true);
      expect(banner.querySelector(".composer-reply-cancel")).toBeInTheDocument();
    });

    it("dismissing the reply keeps the composer focused (the X must not steal focus)", () => {
      const onCancelReply = vi.fn();
      render(
        <MessageComposer
          draft=""
          setDraft={vi.fn()}
          isSending={false}
          onSend={vi.fn()}
          composerRef={{ current: null }}
          replyToMessage={{ id: "m1", content: "Привет", is_deleted: false } as any}
          replySenderLabel="Вы"
          onCancelReply={onCancelReply}
        />,
      );
      const cancel = screen.getByRole("button", { name: "Отменить ответ" }) as HTMLButtonElement;
      const textarea = screen.getByPlaceholderText("Сообщение") as HTMLTextAreaElement;
      textarea.focus();
      expect(document.activeElement).toBe(textarea);
      const focusBefore = editorSpies.focusCalls.length;
      // The X is a pressable button, but its mousedown default would focus the
      // button — blurring the editor and dismissing the keyboard on iOS (and
      // leaving a focus ring). The guard cancels that default.
      const ev = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
      cancel.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(textarea);
      // The click still dismisses the reply, and the editor is re-focused in
      // the same gesture so the keyboard stays up.
      cancel.click();
      expect(onCancelReply).toHaveBeenCalledTimes(1);
      expect(editorSpies.focusCalls.length).toBeGreaterThan(focusBefore);
      expect(document.activeElement).toBe(textarea);
    });
  });

  describe("editing mode", () => {
    it("shows the edit banner and a save button", () => {
      render(
        <MessageComposer
          draft="[b]old[/b]"
          setDraft={vi.fn()}
          isSending={false}
          onSend={vi.fn()}
          composerRef={{ current: null }}
          editingMessageId="m1"
          editingContent="[b]old[/b]"
          onCancelEdit={vi.fn()}
          onSaveEdit={vi.fn()}
        />,
      );
      expect(screen.getByText("Редактирование")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /save|сохранить/i })).toBeInTheDocument();
    });

    it("saves the edit with the new wire content", async () => {
      const onSaveEdit = vi.fn();
      render(
        <MessageComposer
          draft="[b]new[/b]"
          setDraft={vi.fn()}
          isSending={false}
          onSend={vi.fn()}
          composerRef={{ current: null }}
          editingMessageId="m1"
          editingContent="[b]old[/b]"
          onSaveEdit={onSaveEdit}
        />,
      );
      await userEvent.click(screen.getByRole("button", { name: /save|сохранить/i }));
      expect(onSaveEdit).toHaveBeenCalledWith("m1", "[b]new[/b]");
    });

    it("cancels the edit when the draft did not change", async () => {
      const onCancelEdit = vi.fn();
      render(
        <MessageComposer
          draft="[b]same[/b]"
          setDraft={vi.fn()}
          isSending={false}
          onSend={vi.fn()}
          composerRef={{ current: null }}
          editingMessageId="m1"
          editingContent="[b]same[/b]"
          onCancelEdit={onCancelEdit}
          onSaveEdit={vi.fn()}
        />,
      );
      await userEvent.click(screen.getByRole("button", { name: /save|сохранить/i }));
      expect(onCancelEdit).toHaveBeenCalled();
    });
  });
});

describe("bot command suggestions", () => {
  function Controlled({
    initial,
    commands,
    onSendCommand,
    onInlineQuery,
    onInlineResult,
  }: {
    initial: string;
    commands: { command: string; description: string; takes_args?: boolean }[];
    onSendCommand?: (command: string) => void;
    onInlineQuery?: (username: string, query: string, offset?: string) => Promise<{ inline_query_id: string; results: import("./types").InlineQueryResult[]; next_offset?: string }>;
    onInlineResult?: (inlineQueryId: string, result: import("./types").InlineQueryResult) => Promise<void>;
  }) {
    const [draft, setDraft] = useState(initial);
    return (
      <>
        <span data-testid="draft-value">{draft}</span>
        <MessageComposer
          draft={draft}
          setDraft={setDraft}
          isSending={false}
          onSend={vi.fn()}
          composerRef={{ current: null }}
          botCommands={commands}
          onSendCommand={onSendCommand}
          onInlineQuery={onInlineQuery}
          onInlineResult={onInlineResult}
        />
      </>
    );
  }

  const commands = [
    { command: "start", description: "Начать" },
    { command: "help", description: "Помощь", takes_args: true },
    { command: "stats", description: "Статистика" },
  ];

  it("re-seeds the editor when a mention is inserted externally before any typing", async () => {
    function ExternalDraftHarness() {
      const [draft, setDraft] = useState("");
      return (
        <>
          <button type="button" onClick={() => setDraft("@demo_echo_bot ")}>insert-mention</button>
          <span data-testid="draft-value">{draft}</span>
          <MessageComposer
            draft={draft}
            setDraft={setDraft}
            isSending={false}
            onSend={vi.fn()}
            composerRef={{ current: null }}
            onInlineQuery={vi.fn().mockResolvedValue({ inline_query_id: "q", results: [] })}
          />
        </>
      );
    }

    render(<ExternalDraftHarness />);
    const resetBefore = screen.getByTestId("gomo-rich-editor").getAttribute("data-reset-key");
    fireEvent.click(screen.getByText("insert-mention"));

    await waitFor(() => expect(screen.getByTestId("draft-value").textContent).toBe("@demo_echo_bot "));
    expect(screen.getByTestId("gomo-rich-editor").getAttribute("data-reset-key")).not.toBe(resetBefore);
    expect(screen.getByTestId("rich-editor-textarea")).toBeInTheDocument();
  });

  it("shows matching commands while typing / and inserts the chosen one", async () => {
    render(<Controlled initial="/" commands={commands} />);
    expect(screen.getByRole("listbox", { name: "Команды бота" })).toBeInTheDocument();
    expect(screen.getByText("/start")).toBeInTheDocument();
    expect(screen.getByText("/help")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("option", { name: /\/help/ }));
    await waitFor(() => expect(screen.getByTestId("draft-value").textContent).toBe("/help "));
    expect(screen.queryByRole("listbox", { name: "Команды бота" })).not.toBeInTheDocument();
  });

  it("filters commands by the typed prefix and hides after a space", () => {
    const first = render(<Controlled initial="/he" commands={commands} />);
    expect(screen.queryByText("/start")).not.toBeInTheDocument();
    expect(screen.getByText("/help")).toBeInTheDocument();
    first.unmount();

    render(<Controlled initial="/help " commands={commands} />);
    expect(screen.queryByRole("listbox", { name: "Команды бота" })).not.toBeInTheDocument();
  });

  it("sends a no-args command immediately instead of inserting a space", async () => {
    const onSendCommand = vi.fn();
    render(<Controlled initial="/" commands={commands} onSendCommand={onSendCommand} />);
    fireEvent.click(screen.getByRole("option", { name: /\/start/ }));
    await waitFor(() => expect(onSendCommand).toHaveBeenCalledWith("start"));
    expect(screen.getByTestId("draft-value").textContent).toBe("");
    expect(screen.queryByRole("listbox", { name: "Команды бота" })).not.toBeInTheDocument();
  });

  it("shows inline results for an @bot query and sends the chosen result", async () => {
    const onInlineQuery = vi.fn().mockResolvedValue({
      inline_query_id: "q1",
      results: [
        {
          id: "r1",
          type: "article",
          title: "Эхо: тест",
          description: "Отправить от бота",
          input_message_content: { message_text: "<b>Инлайн:</b> тест", parse_mode: "HTML" },
        },
      ],
    });
    const onInlineResult = vi.fn().mockResolvedValue(undefined);
    render(
      <Controlled
        initial="@demo_echo_bot тест"
        commands={commands}
        onInlineQuery={onInlineQuery}
        onInlineResult={onInlineResult}
      />,
    );
    await waitFor(() => expect(screen.getByRole("option", { name: /Эхо: тест/ })).toBeInTheDocument());
    expect(screen.getByRole("listbox", { name: "Inline-подсказки" })).toBeInTheDocument();
    expect(onInlineQuery).toHaveBeenCalledWith("demo_echo_bot", "тест");
    fireEvent.click(screen.getByRole("option", { name: /Эхо: тест/ }));
    await waitFor(() => expect(onInlineResult).toHaveBeenCalled());
    expect(onInlineResult.mock.calls[0][0]).toBe("q1");
    expect(onInlineResult.mock.calls[0][1].id).toBe("r1");
  });

  it("loads more inline results with next_offset and sends with the page query id", async () => {
    const onInlineQuery = vi.fn()
      .mockResolvedValueOnce({
        inline_query_id: "q1",
        results: [{ id: "r1", type: "article", title: "Первый", input_message_content: { message_text: "1" } }],
        next_offset: "page2",
      })
      .mockResolvedValueOnce({
        inline_query_id: "q2",
        results: [{ id: "r2", type: "article", title: "Второй", input_message_content: { message_text: "2" } }],
        next_offset: "",
      });
    const onInlineResult = vi.fn().mockResolvedValue(undefined);
    render(
      <Controlled
        initial="@demo_echo_bot тест"
        commands={commands}
        onInlineQuery={onInlineQuery}
        onInlineResult={onInlineResult}
      />,
    );
    await waitFor(() => expect(screen.getByRole("option", { name: /Первый/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
    await waitFor(() => expect(screen.getByRole("option", { name: /Второй/ })).toBeInTheDocument());
    expect(onInlineQuery).toHaveBeenLastCalledWith("demo_echo_bot", "тест", "page2");
    fireEvent.click(screen.getByRole("option", { name: /Второй/ }));
    await waitFor(() => expect(onInlineResult).toHaveBeenCalled());
    expect(onInlineResult.mock.calls[0][0]).toBe("q2");
    expect(onInlineResult.mock.calls[0][1].id).toBe("r2");
  });

  it("supports ArrowDown/Enter selection", async () => {
    render(<Controlled initial="/" commands={commands} />);
    const textarea = screen.getByTestId("rich-editor-textarea");
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("draft-value").textContent).toBe("/help "));
  });
});
