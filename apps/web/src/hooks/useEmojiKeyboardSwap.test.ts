import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetState = vi.fn();
const mockIsEditable = vi.fn();

vi.mock("@/lib/mobileKeyboard", () => ({
  getMobileKeyboardState: (...args: any[]) => mockGetState(...args),
  isEditableElement: (...args: any[]) => mockIsEditable(...args),
}));

vi.mock("@/hooks/useMobileKeyboard", () => ({
  useMobileKeyboard: () => ({ isTouch: true, isOpen: false, keyboardInset: 0, keyboardHeight: 0, viewportHeight: 800 }),
}));

import { useEmojiKeyboardSwap } from "./useEmojiKeyboardSwap";

describe("useEmojiKeyboardSwap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetState.mockReturnValue({ isTouch: true, isOpen: true, keyboardInset: 0, keyboardHeight: 300, viewportHeight: 500 });
    mockIsEditable.mockReturnValue(true);
  });

  const makeEditorRef = () => ({ current: { focus: vi.fn(), insertText: vi.fn(), insertEmoji: vi.fn() } });

  it("reports the panel as visible while it slides out", () => {
    // Regression: a tap on the trigger during the exit slide used to reopen the
    // panel, so the button looked broken on a second press.
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const ref = makeEditorRef();
    const { result } = renderHook(() => useEmojiKeyboardSwap(ref as any));

    act(() => result.current.toggle());
    expect(result.current.isSheetVisible()).toBe(true);

    act(() => result.current.closePanel(false));
    expect(result.current.open).toBe(false);
    expect(result.current.isSheetVisible()).toBe(true); // still animating out

    now = 1400;
    expect(result.current.isSheetVisible()).toBe(false);
  });

  it("opens with the exact keyboard height and blurs the focused editor", () => {
    const ref = makeEditorRef();
    const el = document.createElement("textarea");
    document.body.appendChild(el);
    const blurSpy = vi.fn();
    el.blur = blurSpy;
    el.focus();

    const { result } = renderHook(() => useEmojiKeyboardSwap(ref as any));

    act(() => result.current.toggle());

    expect(result.current.open).toBe(true);
    expect(result.current.height).toBe(300); // the keyboard's real height
    expect(result.current.handover).toBe(true); // replacing a live keyboard
    expect(result.current.closingToKeyboard).toBe(false);
    expect(blurSpy).toHaveBeenCalled();

    el.remove();
  });

  it("marks a cold open as non-handover and marks refocus closes as closing-to-keyboard", () => {
    mockGetState.mockReturnValue({ isTouch: true, isOpen: false, keyboardInset: 0, keyboardHeight: 0, viewportHeight: 800 });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    mockIsEditable.mockReturnValue(false);

    const ref = makeEditorRef();
    const { result } = renderHook(() => useEmojiKeyboardSwap(ref as any));

    act(() => result.current.toggle());
    expect(result.current.handover).toBe(false);
    expect(result.current.height).toBe(320); // 40% of 800
    expect(result.current.anchorTop).toBe(480); // 800 - 320

    act(() => result.current.closePanel(true));
    expect(result.current.closingToKeyboard).toBe(true);
    expect(ref.current.focus).toHaveBeenCalled();
  });

  it("anchors a handover at the keyboard top on both resizes-content and inset engines", () => {
    Object.defineProperty(window, "innerHeight", { value: 500, configurable: true });
    // Android resizes-content: innerHeight already excludes the keyboard.
    mockGetState.mockReturnValue({ isTouch: true, isOpen: true, keyboardInset: 0, keyboardHeight: 300, viewportHeight: 500 });
    mockIsEditable.mockReturnValue(false);
    const first = renderHook(() => useEmojiKeyboardSwap(makeEditorRef() as any));
    act(() => first.result.current.toggle());
    expect(first.result.current.handover).toBe(true);
    expect(first.result.current.anchorTop).toBe(500);
    expect(first.result.current.height).toBe(300);

    // iOS/overlay engine: innerHeight is full, keyboardInset is the keyboard height.
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    mockGetState.mockReturnValue({ isTouch: true, isOpen: true, keyboardInset: 300, keyboardHeight: 300, viewportHeight: 500 });
    const second = renderHook(() => useEmojiKeyboardSwap(makeEditorRef() as any));
    act(() => second.result.current.toggle());
    expect(second.result.current.anchorTop).toBe(500);
  });

  it("falls back to a provisional height when the keyboard was never open", () => {
    mockGetState.mockReturnValue({ isTouch: true, isOpen: false, keyboardInset: 0, keyboardHeight: 0, viewportHeight: 800 });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    mockIsEditable.mockReturnValue(false);

    const ref = makeEditorRef();
    const { result } = renderHook(() => useEmojiKeyboardSwap(ref as any));

    act(() => result.current.toggle());

    expect(result.current.open).toBe(true);
    // 40% of 800 = 320, clamped to [280, 420]
    expect(result.current.height).toBe(320);
  });

  it("toggles closed and refocuses the editor (keyboard returns)", () => {
    const ref = makeEditorRef();
    const { result } = renderHook(() => useEmojiKeyboardSwap(ref as any));

    act(() => result.current.toggle());
    expect(result.current.open).toBe(true);

    act(() => result.current.toggle());
    expect(result.current.open).toBe(false);
    expect(ref.current.focus).toHaveBeenCalledTimes(1);
  });

  it("closePanel(false) closes without refocusing", () => {
    const ref = makeEditorRef();
    const { result } = renderHook(() => useEmojiKeyboardSwap(ref as any));

    act(() => result.current.toggle());
    act(() => result.current.closePanel(false));

    expect(result.current.open).toBe(false);
    expect(ref.current.focus).not.toHaveBeenCalled();
  });

  it("closes the panel when focus lands on an editable (user taps the editor)", () => {
    const ref = makeEditorRef();
    const el = document.createElement("textarea");
    document.body.appendChild(el);

    const { result } = renderHook(() => useEmojiKeyboardSwap(ref as any));

    act(() => result.current.toggle());
    expect(result.current.open).toBe(true);

    mockIsEditable.mockReturnValue(true);
    act(() => {
      el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });

    expect(result.current.open).toBe(false);
    el.remove();
  });

  it("keeps the panel open when the page scrolls (only explicit actions close it)", () => {
    const ref = makeEditorRef();
    const { result } = renderHook(() => useEmojiKeyboardSwap(ref as any));

    act(() => result.current.toggle());
    expect(result.current.open).toBe(true);

    // Scrolling — the panel is a scrollable surface itself, so page scroll
    // must never dismiss it; only outside click / Escape / trigger / focus do.
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    expect(result.current.open).toBe(true);
  });
});
