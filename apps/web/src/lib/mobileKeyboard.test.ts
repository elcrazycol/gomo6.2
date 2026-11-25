import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeKeyboardMetrics,
  initMobileKeyboard,
  isEditableElement,
  isStaleUpwardJump,
  resolveSheetBottomAction,
  subscribeMobileKeyboard,
  getMobileKeyboardState,
} from "./mobileKeyboard";

// ── Pure helpers ─────────────────────────────────────────────────────────────

describe("computeKeyboardMetrics", () => {
  it("passes values through verbatim with no visualViewport support", () => {
    const r = computeKeyboardMetrics({ innerHeight: 800, visualViewportHeight: null, isTouch: true });
    expect(r).toEqual({ isOpen: false, keyboardInset: 0, keyboardHeight: 0, viewportHeight: 800 });
  });

  it("treats a delta below the threshold as URL-bar noise", () => {
    const r = computeKeyboardMetrics({ innerHeight: 800, visualViewportHeight: 780, isTouch: true });
    expect(r.isOpen).toBe(false);
    expect(r.keyboardInset).toBe(0);
    expect(r.viewportHeight).toBe(780);
  });

  it("reports the keyboard and subtracts the iOS URL-bar offsetTop", () => {
    const r = computeKeyboardMetrics({
      innerHeight: 800,
      visualViewportHeight: 450,
      visualViewportOffsetTop: 75,
      isTouch: true,
    });
    expect(r.isOpen).toBe(true);
    expect(r.keyboardInset).toBe(275); // 800 - (450 + 75)
    expect(r.keyboardHeight).toBe(275); // the same here: the layout did not move
    expect(r.viewportHeight).toBe(450);
  });

  it("asks for no lift when the engine resizes the layout viewport with the keyboard", () => {
    // Android (interactive-widget=resizes-content): innerHeight shrank by the
    // keyboard height, so the layout already ends above the keyboard and the
    // panel must not move itself — the browser did it, in the keyboard's own
    // frames. The keyboard's real height is still known from the baseline.
    const r = computeKeyboardMetrics({
      innerHeight: 500,
      visualViewportHeight: 500,
      stableHeight: 800,
      isTouch: true,
    });
    expect(r.isOpen).toBe(true);
    expect(r.keyboardInset).toBe(0);
    expect(r.keyboardHeight).toBe(300);
  });

  it("ignores a URL-bar-only shrink", () => {
    // 50px of missing window is the browser's chrome, not a keyboard.
    const r = computeKeyboardMetrics({
      innerHeight: 750,
      visualViewportHeight: 750,
      stableHeight: 800,
      isTouch: true,
    });
    expect(r.isOpen).toBe(false);
    expect(r.keyboardInset).toBe(0);
    expect(r.keyboardHeight).toBe(0);
  });

  it("never opens on desktop", () => {
    const r = computeKeyboardMetrics({ innerHeight: 800, visualViewportHeight: 450, isTouch: false });
    expect(r).toEqual({ isOpen: false, keyboardInset: 0, keyboardHeight: 0, viewportHeight: 450 });
  });
});

describe("resolveSheetBottomAction", () => {
  it("tracks live geometry while focus is in the sheet", () => {
    expect(resolveSheetBottomAction({ viewportOpen: true, closing: false, focusedInSheet: true })).toBe("track");
  });

  it("ignores a stale open once the close glide owns the bar", () => {
    expect(resolveSheetBottomAction({ viewportOpen: true, closing: true, focusedInSheet: false })).toBe("ignore");
  });

  it("begins the close when the keyboard left but focus stayed", () => {
    expect(resolveSheetBottomAction({ viewportOpen: false, closing: false, focusedInSheet: true })).toBe("begin-close");
  });

  it("settles to zero when closed and idle", () => {
    expect(resolveSheetBottomAction({ viewportOpen: false, closing: false, focusedInSheet: false })).toBe("settle-zero");
    expect(resolveSheetBottomAction({ viewportOpen: false, closing: true, focusedInSheet: true })).toBe("ignore");
  });
});

describe("isStaleUpwardJump", () => {
  const base = {
    appliedBottom: 200,
    liveInset: 300,
    msSinceLastEvent: 200,
    msSinceFallStart: 120,
    intentAfterFallStart: false,
  };

  it("fires for a silent upward transient reversing a fresh fall", () => {
    expect(isStaleUpwardJump(base)).toBe(true);
  });

  it("never fires without direction reversal, with intent, or without silence", () => {
    expect(isStaleUpwardJump({ ...base, liveInset: 200 })).toBe(false);
    expect(isStaleUpwardJump({ ...base, intentAfterFallStart: true })).toBe(false);
    expect(isStaleUpwardJump({ ...base, msSinceLastEvent: 100 })).toBe(false);
    expect(isStaleUpwardJump({ ...base, msSinceFallStart: 2000 })).toBe(false);
  });
});

describe("isEditableElement", () => {
  it("detects native editables and contenteditable", () => {
    expect(isEditableElement(document.createElement("input"))).toBe(true);
    expect(isEditableElement(document.createElement("textarea"))).toBe(true);
    const ce = document.createElement("div");
    ce.setAttribute("contenteditable", "true");
    expect(isEditableElement(ce)).toBe(true);
    expect(isEditableElement(document.createElement("div"))).toBe(false);
    expect(isEditableElement(null)).toBe(false);
  });
});

// ── Integration: the real wired module ───────────────────────────────────────

// initMobileKeyboard is module-global: dispose in afterEach (not just in
// try/finally) so a mid-test failure can never leak `initialized` into the
// other tests of this file.
let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  vi.unstubAllGlobals();
  delete (window as any).visualViewport;
  delete (window as any).innerHeight;
  Object.defineProperty(navigator, "virtualKeyboard", { value: undefined, configurable: true });
  window.localStorage.clear();
  document.body.innerHTML = "";
  document.documentElement.style.removeProperty("--kb-inset");
  document.documentElement.style.removeProperty("--app-vh");
  document.documentElement.style.removeProperty("--kb-lift");
  document.documentElement.classList.remove("kb-open");
});

/** Touch device with a fully controlled visual viewport + innerHeight. */
const stubTouchViewport = () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query === "(pointer: coarse)",
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
  const vv = {
    height: 800,
    offsetTop: 0,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
  return vv;
};

describe("initMobileKeyboard", () => {
  it("seeds the CSS variables from the initial geometry", () => {
    stubTouchViewport();
    expect((window as any).innerHeight).toBe(800);
    dispose = initMobileKeyboard();
    expect(document.documentElement.style.getPropertyValue("--app-vh")).toBe("800px");
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("0px");
    expect(getMobileKeyboardState().isOpen).toBe(false);
  });

  it("publishes the keyboard geometry and notifies on open", async () => {
    const vv = stubTouchViewport();
    const seen: number[] = [];
    dispose = initMobileKeyboard();
    const unsubscribe = subscribeMobileKeyboard(() => {
      seen.push(getMobileKeyboardState().keyboardInset);
    });

    vv.height = 500; // keyboard covers 300px
    window.dispatchEvent(new Event("resize"));

    expect(getMobileKeyboardState().isOpen).toBe(true);
    expect(getMobileKeyboardState().keyboardInset).toBe(300);
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("300px");
    expect(document.documentElement.style.getPropertyValue("--app-vh")).toBe("500px");
    expect(document.documentElement.classList.contains("kb-open")).toBe(true);
    expect(seen).toContain(300);
    unsubscribe();
  });

  it("tracks the live visual viewport with the follow loop while an editable is focused", async () => {
    vi.useFakeTimers();
    const vv = stubTouchViewport();
    dispose = initMobileKeyboard();

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    // The keyboard slides up WITHOUT any visual-viewport event (iOS re-focus
    // quirk): the per-frame loop still detects it via the live vv.height.
    vv.height = 500;
    await vi.advanceTimersByTimeAsync(120);
    expect(getMobileKeyboardState().isOpen).toBe(true);
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("300px");
  });

  it("swallows the one-frame WebKit false close while focus stays live", async () => {
    vi.useFakeTimers();
    const vv = stubTouchViewport();
    dispose = initMobileKeyboard();

    vv.height = 500;
    window.dispatchEvent(new Event("resize"));
    expect(getMobileKeyboardState().isOpen).toBe(true);

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();

    // The bogus transient: reports the pre-keyboard geometry for one event.
    vv.height = 800;
    window.dispatchEvent(new Event("resize"));
    // Ignored: focus is live, the composer never moves.
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("300px");

    // Reality takes over: the next live report says open again.
    vv.height = 500;
    window.dispatchEvent(new Event("resize"));
    expect(getMobileKeyboardState().isOpen).toBe(true);
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("300px");

    // A close that persists for frames with focus live is real (late blur):
    // accepted after the tolerance window, exactly once.
    vv.height = 800;
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(400);
    expect(getMobileKeyboardState().isOpen).toBe(false);
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("0px");
  });

  it("commits the close in one instant step the moment the viewport reports it", async () => {
    vi.useFakeTimers();
    const vv = stubTouchViewport();
    dispose = initMobileKeyboard();

    vv.height = 500;
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("300px");

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    input.blur();

    // No JS descent, no waiting: the close viewport event writes the closed
    // geometry immediately — the single CSS transition glides the panel down.
    vv.height = 800;
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("0px");
    expect(document.documentElement.style.getPropertyValue("--app-vh")).toBe("800px");
    expect(document.documentElement.classList.contains("kb-open")).toBe(false);

    // Repeated closed events change nothing: the close never re-plays.
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(500);
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("0px");
    expect(document.documentElement.classList.contains("kb-open")).toBe(false);
  });

  it("swallows a stale post-close open transient, then honors a genuinely late open", async () => {
    vi.useFakeTimers();
    const vv = stubTouchViewport();
    dispose = initMobileKeyboard();

    vv.height = 500;
    window.dispatchEvent(new Event("resize"));

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    input.blur();
    // Run the descent to completion (blur frame + 240ms slide).
    await vi.advanceTimersByTimeAsync(40);
    vv.height = 800;
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(260);
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("0px");
    expect(document.documentElement.classList.contains("kb-open")).toBe(false);

    // A stale "open" transient with no focus owner, right after the descent:
    // swallowed — no second motion.
    vv.height = 500;
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(60);
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("0px");
    expect(document.documentElement.classList.contains("kb-open")).toBe(false);

    // Past the suppression window an open report is honored again.
    await vi.advanceTimersByTimeAsync(500);
    vv.height = 500;
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("300px");
    expect(document.documentElement.classList.contains("kb-open")).toBe(true);
  });

  it("re-opens live on refocus after a close", async () => {
    vi.useFakeTimers();
    const vv = stubTouchViewport();
    dispose = initMobileKeyboard();

    vv.height = 500;
    window.dispatchEvent(new Event("resize"));

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    input.blur();
    vv.height = 800;
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("0px");

    // Re-tap: fresh focus drops any suppression and the live geometry lifts
    // the panel again — one motion, no cancel dance.
    input.focus();
    vv.height = 500;
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(80);
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("300px");
    expect(document.documentElement.classList.contains("kb-open")).toBe(true);
  });
});

/** Chromium's live keyboard geometry: a mutable height, exactly like the real
 *  `boundingRect` during the keyboard's animation. */
const stubKeyboardApi = (initialHeight = 0) => {
  let height = initialHeight;
  const api = {
    overlaysContent: true,
    get boundingRect() {
      return { height };
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  Object.defineProperty(navigator, "virtualKeyboard", { value: api, configurable: true });
  return { api, setHeight: (next: number) => { height = next; } };
};

describe("the platform's live keyboard geometry", () => {
  it("lifts the panel by the keyboard height while the layout has not moved yet", () => {
    stubTouchViewport();
    const { setHeight } = stubKeyboardApi();
    dispose = initMobileKeyboard();

    // Mid-animation: a STREAM of heights (what Chromium reports while the
    // keyboard slides), the layout is untouched.
    setHeight(150);
    window.dispatchEvent(new Event("resize"));
    // One sample is not yet a stream: the panel stays with the layout.
    expect(document.documentElement.style.getPropertyValue("--kb-lift")).toBe("0px");
    setHeight(300);
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-lift")).toBe("300px");

    // The layout catches up (Android resizes it with the keyboard): the lift
    // hands the same distance over and the total does not move.
    Object.defineProperty(window, "innerHeight", { value: 500, configurable: true });
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-lift")).toBe("0px");
  });

  it("ignores a single late snapshot — there is nothing to ride", () => {
    stubTouchViewport();
    const { setHeight } = stubKeyboardApi();
    dispose = initMobileKeyboard();

    // One report only: the platform told us where the keyboard LANDED. Lifting
    // by it here would add a second jump on top of the layout's own one.
    setHeight(300);
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-lift")).toBe("0px");
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-lift")).toBe("0px");
  });

  it("never fights the layout on the way down", () => {
    stubTouchViewport();
    const { setHeight } = stubKeyboardApi();
    dispose = initMobileKeyboard();

    setHeight(300);
    Object.defineProperty(window, "innerHeight", { value: 500, configurable: true });
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-lift")).toBe("0px");

    // Closing: the layout is still shrunk while the keyboard descends, so the
    // panel keeps sitting on its top edge — the platform restores it at the
    // end, as it would without the API.
    setHeight(150);
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-lift")).toBe("0px");

    setHeight(0);
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-lift")).toBe("0px");

    // Restored: still nothing left to lift.
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-lift")).toBe("0px");
  });

  it("stays out of the way when the platform has no live geometry", () => {
    stubTouchViewport();
    dispose = initMobileKeyboard();
    // Unset (not 0) so CSS falls back to --kb-inset.
    expect(document.documentElement.style.getPropertyValue("--kb-lift")).toBe("");
  });

  it("is opt-out: ?kbmode=native keeps the platform path only", () => {
    stubTouchViewport();
    const { api } = stubKeyboardApi(300);
    window.localStorage.setItem("kb-mode", "native");
    dispose = initMobileKeyboard();
    expect(api.addEventListener).not.toHaveBeenCalled();
    expect(document.documentElement.style.getPropertyValue("--kb-lift")).toBe("");
  });
});
