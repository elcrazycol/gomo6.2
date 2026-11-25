/**
 * Global mobile virtual-keyboard handling — minimal core (iOS Safari /
 * Android Chrome / Android Firefox / tablets), built on the native Visual
 * Viewport API.
 *
 * ## One rule: the panel's box is the visible box
 *
 * Nothing is translated. The chat panel is bottom-anchored at `--kb-inset`
 * (see messenger.css), and `--kb-inset` is *the part of the window the
 * keyboard covers that the layout has not already given up*:
 *
 *   **`innerHeight − (visualViewport.height + visualViewport.offsetTop)`**
 *
 * That single formula is the whole engine-difference handling:
 *  • **Android** (`interactive-widget=resizes-content`, index.html) resizes the
 *    LAYOUT viewport with the keyboard, so `innerHeight` shrinks by exactly the
 *    keyboard height and the formula yields **0** — the browser moves the
 *    composer, in the same frame as the keyboard, with no JS write at all.
 *  • **iOS** never resizes the layout viewport, so `innerHeight` stays put and
 *    the formula yields the keyboard height — the panel's `bottom` moves up,
 *    the header stays pinned, the message list shrinks.
 *
 * `keyboardHeight` in the published state is the keyboard's REAL height (the
 * `stable` max height minus the visible area). It is only needed for the emoji
 * panel, which replaces the keyboard 1:1 — on Android the layout has already
 * given the space back by the time the panel opens, so `keyboardInset` alone
 * cannot size it.
 *
 * `--app-vh` is the visible height itself, published for engines that do not
 * resize the layout viewport (the iOS path, and the `?kbmode=native` A/B).
 *
 * ## Riding the keyboard's animation (`--kb-lift`)
 *
 * The formula above is *late* on every engine: the layout resize and the
 * visual-viewport shrink are both reported only once the keyboard has already
 * landed, so a composer positioned by them arrives after it — the "keyboard is
 * already up, now the composer teleports" report.
 *
 * Chromium's VirtualKeyboard API is the one signal that arrives WHILE the
 * keyboard slides (`geometrychange` fires several times per open), so when it
 * is present we additionally publish `--kb-lift`:
 *
 *     lift = max(0, apiHeight − (layoutHeightWithKeyboardClosed − innerHeight))
 *
 * i.e. the keyboard height MINUS whatever the layout has already given up. The
 * panel's bottom is `max(--kb-sheet, var(--kb-lift, var(--kb-inset)))`, so with
 * the API the panel rides the real animation, and without it (or with
 * `?kbmode=native`) the value falls straight back to `--kb-inset`, i.e. today's
 * behaviour. Nothing can end up mispositioned: at rest the lift is 0 and the
 * layout owns the truth.
 *
 * ## No smoothing, deliberately
 *
 * There is no CSS transition on the lifted edge: `visualViewport.height` is a
 * LIVE property and the per-frame follow loop samples it, so the panel tracks
 * the keyboard frame by frame. A transition would retarget on every step and
 * produce a second, independent motion — that is what read as "the composer
 * jumps after the keyboard, too far, then snaps back".
 *
 * Two WebKit quirks are absorbed without timers:
 *  • the keyboard-open animation can end with ONE transient resize reporting
 *    the pre-keyboard geometry (false close while an editable still has
 *    focus) — close reports that arrive while focus is live are ignored up to
 *    a few frames; a close that persists is accepted (a real close whose blur
 *    hasn't been delivered yet);
 *  • right after a committed close, one stale "open" transient can arrive
 *    while the keyboard is actually gone — opens without live focus are
 *    suppressed for a moment after each close.
 *
 * The document itself is made unscrollable while a chat is open
 * (`body.messenger-mobile-chat-active`), so Safari cannot pan it to "reveal"
 * the focused input — no scroll pinning needed.
 *
 * Only touch devices ((pointer: coarse)) get keyboard handling; desktop is
 * untouched.
 */

export interface MobileKeyboardState {
  /** True while a software keyboard covers part of the viewport (touch only). */
  isOpen: boolean;
  /**
   * Pixels the layout has NOT given up for the keyboard — what the panel must
   * lift itself by. 0 on engines that resize the layout viewport (Android
   * `resizes-content`), the keyboard height on iOS.
   */
  keyboardInset: number;
  /**
   * The keyboard's real height in px — the slot the emoji panel replaces.
   * Unlike {@link keyboardInset} this is independent of who moved the layout.
   */
  keyboardHeight: number;
  /** Current visual viewport height in px (screen minus URL bar/keyboard). */
  viewportHeight: number;
  /** True on touch devices — keyboard handling is active there. */
  isTouch: boolean;
}

type Listener = () => void;

const TOUCH_QUERY = "(pointer: coarse)";
/** Below this the shrink is URL-bar noise, not a keyboard. */
const OPEN_THRESHOLD_PX = 100;
/** After a committed close, stale "open" transients without live focus are
 *  ignored for this long — the keyboard cannot genuinely come back with no
 *  editable owner. */
const POST_CLOSE_SUPPRESS_MS = 300;
/** Close reports arriving while an editable still has focus are ignored for up
 *  to this many follow-loop frames (the one-frame WebKit false-close); a close
 *  that persists longer is accepted as real. */
const FOCUSED_CLOSE_TOLERANCE_FRAMES = 8;

const listeners = new Set<Listener>();
let initialized = false;
let state: MobileKeyboardState = {
  isOpen: false,
  keyboardInset: 0,
  keyboardHeight: 0,
  viewportHeight: typeof window === "undefined" ? 0 : window.innerHeight,
  isTouch: false,
};
/**
 * Tallest layout height seen since the last rotation: the window with the URL
 * bar collapsed and no keyboard. `stable − visible` is the keyboard's real
 * height on every engine, including the ones that also shrink `innerHeight`
 * (where it is the only way to still know the keyboard's size).
 */
let stableHeight = typeof window === "undefined" ? 0 : window.innerHeight;
// Last published geometry (equality guard: skip redundant DOM writes).
let lastInset = -1;
let lastVh = -1;
let lastLift: number | null = null;
/** `?kbmode=native` (or `localStorage["kb-mode"]`) pins the platform path. */
const MODE_STORAGE_KEY = "kb-mode";

/**
 * Chromium's VirtualKeyboard API (not in `lib.dom` yet).
 *
 * The platform reports the keyboard's geometry while it ANIMATES
 * (`geometrychange` fires several times during the slide), which is the only
 * per-frame keyboard signal a web page can get: neither `innerHeight`, nor
 * `visualViewport.height`, nor the layout resize tells you anything until the
 * keyboard has already landed — that is why the composer used to arrive after
 * it. `boundingRect.height` is read live, per frame, by the follow loop.
 */
interface VirtualKeyboardLike {
  overlaysContent: boolean;
  readonly boundingRect: { readonly height: number };
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

let keyboardApi: VirtualKeyboardLike | null = null;
/**
 * The layout height with the keyboard CLOSED (whatever the URL bar is doing).
 * The lift is the keyboard height minus what the layout has already given up,
 * so it needs a baseline that is not polluted by the address bar collapsing
 * under the keyboard. Only ever grows while no keyboard is up.
 */
let closedInnerHeight = typeof window === "undefined" ? 0 : window.innerHeight;
/**
 * Distinct non-zero heights the API has reported since the keyboard started
 * rising. One report is a late snapshot (the platform telling us where the
 * keyboard LANDED, which is the behaviour we are trying to improve on) — two
 * or more is a stream, i.e. the platform is reporting the animation. The lift
 * is only trusted in the second case, so a browser whose API is quiet at the
 * wrong moment cannot make the panel worse than it is today.
 */
let apiSamples = 0;
let lastApiHeight = 0;
// Until this timestamp, "open" reports without live focus are stale
// post-close transients and are ignored.
let suppressOpenUntil = 0;
// Consecutive close reports ignored while an editable still has focus.
let focusedCloseFrames = 0;
// The per-frame geometry follow (see startFollowLoop).
let followRaf: number | null = null;
let followActive = false;

// ── Public API ───────────────────────────────────────────────────────────────

export function getMobileKeyboardState(): MobileKeyboardState {
  return state;
}

/** Subscribe to state changes (used by useSyncExternalStore). Returns unsubscribe. */
export function subscribeMobileKeyboard(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Idempotent. Call once from the app entry point. Returns a dispose fn. */
export function initMobileKeyboard(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => undefined;
  }
  if (initialized) return () => undefined;
  initialized = true;

  const vv = window.visualViewport;
  if (vv) {
    vv.addEventListener("resize", handleMetricsChanged);
    vv.addEventListener("scroll", handleMetricsChanged);
  }
  window.addEventListener("resize", handleMetricsChanged);
  window.addEventListener("orientationchange", handleOrientationChange);
  window.addEventListener("pageshow", handleMetricsChanged);
  document.addEventListener("focusin", handleFocusIn);

  // Opt-in A/B (`?kbmode=track`): the class lets CSS do the shrink in JS
  // instead of the platform so both paths can be felt on one build. Read once
  // — a mid-session flip would fight a live keyboard animation.
  attachKeyboardApi();

  // Seed the CSS variables immediately so full-screen surfaces are sized
  // correctly before the first user interaction. Reset everything first: a
  // previous (e.g. hot-reload) session must not resurrect its geometry — a
  // leftover open state would arm the stale-open suppression in the seed
  // itself, swallowing the next genuine open. The sentinel (-1) forces the
  // seed write through the equality guard.
  stableHeight = window.innerHeight;
  state = {
    isOpen: false,
    keyboardInset: 0,
    keyboardHeight: 0,
    viewportHeight: typeof window === "undefined" ? 0 : window.innerHeight,
    isTouch: state.isTouch,
  };
  lastInset = -1;
  lastVh = -1;
  lastLift = null;
  closedInnerHeight = window.innerHeight;
  apiSamples = 0;
  lastApiHeight = 0;
  suppressOpenUntil = 0;
  focusedCloseFrames = 0;
  applyState(computeRaw());

  return () => {
    initialized = false;
    if (vv) {
      vv.removeEventListener("resize", handleMetricsChanged);
      vv.removeEventListener("scroll", handleMetricsChanged);
    }
    window.removeEventListener("resize", handleMetricsChanged);
    window.removeEventListener("orientationchange", handleMetricsChanged);
    window.removeEventListener("pageshow", handleMetricsChanged);
    document.removeEventListener("focusin", handleFocusIn);
    suppressOpenUntil = 0;
    focusedCloseFrames = 0;
    if (followRaf !== null) cancelAnimationFrame(followRaf);
    followRaf = null;
    followActive = false;
  };
}

// ── Pure helpers (exported for tests and the composer-sheet writer) ─────────

export function computeKeyboardMetrics(input: {
  innerHeight: number;
  visualViewportHeight: number | null;
  /** iOS: the visual viewport is pushed down by the expanded URL bar
   *  (visualViewport.offsetTop ≈ URL-bar height, 0 when collapsed). */
  visualViewportOffsetTop?: number;
  /** Tallest layout height seen this session (defaults to `innerHeight`). */
  stableHeight?: number;
  isTouch: boolean;
}): Pick<MobileKeyboardState, "isOpen" | "keyboardInset" | "keyboardHeight" | "viewportHeight"> {
  const {
    innerHeight,
    visualViewportHeight,
    visualViewportOffsetTop = 0,
    stableHeight: stable = innerHeight,
    isTouch,
  } = input;
  if (visualViewportHeight === null) {
    return { isOpen: false, keyboardInset: 0, keyboardHeight: 0, viewportHeight: innerHeight };
  }
  // The part of the window the keyboard hides, measured from the stable
  // baseline (URL bar collapsed, no keyboard). The SAME number on engines that
  // resize the layout viewport and on engines that do not.
  const visible = visualViewportHeight + visualViewportOffsetTop;
  const covered = stable - visible;
  const isOpen = isTouch && covered >= OPEN_THRESHOLD_PX;
  return {
    isOpen,
    // What the LAYOUT has not already given up. Android's resizes-content
    // shrinks `innerHeight` by exactly the keyboard height, so this is 0 there;
    // on iOS the layout viewport is untouched, so it is the keyboard height.
    keyboardInset: isOpen ? Math.max(0, Math.round(innerHeight - visible)) : 0,
    // The keyboard's real height — the slot the emoji panel replaces 1:1.
    keyboardHeight: isOpen ? Math.max(0, Math.round(covered)) : 0,
    viewportHeight: Math.round(visualViewportHeight),
  };
}

/**
 * Decision of the composer-sheet writer for one visualViewport snapshot
 * (RichComposer sheet: the sheet owns one inline `bottom` writer).
 * One viewport event is never trusted on its own: WebKit emits a stale
 * "open" transient mid-close, and honouring it snaps the bar back up in the
 * middle of the close glide. The arbiter is focus — the keyboard cannot
 * genuinely come back without an editable owning it.
 */
export type SheetBottomAction =
  | "track" // follow the live keyboard height exactly (open / genuine re-open)
  | "begin-close" // keyboard really gone while focus stayed: glide down
  | "settle-zero" // closed and idle: glide to zero
  | "ignore"; // stale event: the close-glide transition owns `bottom`

export function resolveSheetBottomAction(input: {
  viewportOpen: boolean;
  closing: boolean;
  focusedInSheet: boolean;
}): SheetBottomAction {
  if (input.viewportOpen) {
    return input.focusedInSheet || !input.closing ? "track" : "ignore";
  }
  if (input.closing) return "ignore";
  return input.focusedInSheet ? "begin-close" : "settle-zero";
}

/**
 * Stale-upward-jump gate (composer sheet only, see RichComposer).
 * Mid-hide iOS goes silent, then emits one transient with the stale OPEN
 * geometry. Three tells separate it from a genuine rise, and all must hold:
 *  • it reverses the applied direction (live > applied);
 *  • it ends a silence (a gap with no viewport events);
 *  • it reverses a FRESH fall with no user intent after the fall started.
 */
export function isStaleUpwardJump(input: {
  appliedBottom: number;
  liveInset: number;
  /** ms since the previous viewport event (the freeze gap). */
  msSinceLastEvent: number;
  /** ms since the last applied downward move (the fall start). */
  msSinceFallStart: number;
  /** a tap/focus landed after the fall started. */
  intentAfterFallStart: boolean;
}): boolean {
  if (input.liveInset <= input.appliedBottom + 2) return false;
  if (input.intentAfterFallStart) return false;
  return input.msSinceLastEvent > 150 && input.msSinceFallStart < 1500;
}

/** Whether the element accepts text input (input/textarea/select/contenteditable). */
export function isEditableElement(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  // Attribute check covers jsdom (which never reports isContentEditable) and
  // contenteditable="false" subtrees.
  const contentEditable = el.getAttribute("contenteditable");
  if (contentEditable !== null && contentEditable !== "false") return true;
  return el.matches("input, textarea, select");
}

// ── Internal wiring ──────────────────────────────────────────────────────────

function computeRaw(): MobileKeyboardState {
  const isTouch = isTouchDevice();
  const innerHeight = typeof window === "undefined" ? 0 : window.innerHeight;
  // Only touch devices get the baseline: a desktop window can be resized DOWN
  // mid-session, and a stale max would read as a permanently open keyboard.
  if (isTouch && innerHeight > stableHeight) stableHeight = innerHeight;
  const vv = typeof window !== "undefined" ? window.visualViewport : null;
  return {
    isTouch,
    ...computeKeyboardMetrics({
      innerHeight,
      visualViewportHeight: vv ? vv.height : null,
      visualViewportOffsetTop: vv ? vv.offsetTop : 0,
      stableHeight: isTouch ? stableHeight : innerHeight,
      isTouch,
    }),
  };
}

function isTouchDevice(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(TOUCH_QUERY).matches
  );
}

function activeEditable(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const el = document.activeElement;
  return el && isEditableElement(el) ? (el as HTMLElement) : null;
}

/**
 * Subscribe to the platform's live keyboard geometry when the browser has it.
 * Purely an ADDITION: the layout still resizes (the meta is unchanged), so if
 * the API is missing or quiet nothing changes — `--kb-lift` simply stays unset
 * and the panel keeps using `--kb-inset`.
 *
 * `?kbmode=native` (or `localStorage["kb-mode"] = "native"`) turns it off, so
 * the two paths can be compared on one build.
 */
function attachKeyboardApi(): void {
  if (typeof navigator === "undefined" || typeof window === "undefined") return;
  keyboardApi = null;
  // Desktop/keyboard-less devices: the layout never resizes there, nothing to
  // ride.
  if (!isTouchDevice()) return;
  let mode: string | null = null;
  try {
    mode = new URLSearchParams(window.location.search).get("kbmode");
    if (!mode) mode = window.localStorage.getItem(MODE_STORAGE_KEY);
  } catch {
    mode = null;
  }
  if (mode === "native") return;
  const api = (navigator as Navigator & { virtualKeyboard?: VirtualKeyboardLike }).virtualKeyboard;
  if (!api) return;
  try {
    api.overlaysContent = false;
    api.addEventListener("geometrychange", handleMetricsChanged);
    keyboardApi = api;
  } catch {
    keyboardApi = null;
  }
}

/**
 * How far the panel must lift ITSELF, on top of what the layout has already
 * given up: `keyboard − layoutShrink`, floored at 0. While the keyboard opens
 * the layout has not moved yet, so this is the whole animation; once the
 * layout catches up the lift is 0 and the platform owns the position. On the
 * way back the layout is still shrunk while the keyboard descends, so the lift
 * stays 0 — the panel keeps sitting on the keyboard's top edge until the
 * platform restores it, exactly as it does without the API. `null` when the
 * platform has no live geometry (then `--kb-inset` alone is the answer).
 */
function currentLift(): number | null {
  if (!keyboardApi) return null;
  const apiHeight = Math.max(0, Math.round(keyboardApi.boundingRect.height));
  const innerHeight = typeof window === "undefined" ? 0 : window.innerHeight;
  if (apiHeight === 0) {
    // No keyboard: the window is at its resting height — remember it. Only
    // grow, so the first frames of a close (layout still shrunk) cannot
    // collapse the baseline under the subtraction.
    if (innerHeight > closedInnerHeight) closedInnerHeight = innerHeight;
    apiSamples = 0;
    lastApiHeight = 0;
    return 0;
  }
  if (apiHeight !== lastApiHeight) {
    lastApiHeight = apiHeight;
    apiSamples += 1;
  }
  // A single snapshot is late by definition — leave the position to the
  // layout (today's behaviour). Only a stream can be ridden.
  if (apiSamples < 2) return 0;
  return Math.max(0, apiHeight - Math.max(0, closedInnerHeight - innerHeight));
}

/** Instant write; skips the DOM when nothing changed (fewer style recalcs). */
function writeGeometryVars(inset: number, vh: number): void {
  const lift = currentLift();
  if (inset === lastInset && vh === lastVh && lift === lastLift) return;
  lastInset = inset;
  lastVh = vh;
  lastLift = lift;
  const root = document.documentElement;
  root.style.setProperty("--kb-inset", `${inset}px`);
  root.style.setProperty("--app-vh", `${vh}px`);
  // UNSET (not 0) without live geometry, so CSS can fall back to --kb-inset
  // through `var(--kb-lift, var(--kb-inset, 0px))`.
  if (lift === null) root.style.removeProperty("--kb-lift");
  else root.style.setProperty("--kb-lift", `${lift}px`);
}

/**
 * Gate for the WebKit transients. Returns false for a report that must change
 * NOTHING — no vars, no state, no class — so no listener ever observes the
 * phantom geometry. Only used without live platform geometry: the
 * VirtualKeyboard API is authoritative and needs no guessing.
 */
function shouldPublish(next: MobileKeyboardState, focusLive: boolean): boolean {
  if (next.isOpen) {
    if (!focusLive && Date.now() < suppressOpenUntil) return false; // stale post-close "open"
    focusedCloseFrames = 0;
    return true;
  }
  if (focusLive) {
    // Close report while an editable still has focus: usually the one-frame
    // WebKit false-close at the end of the open animation. Tolerate a few
    // frames; a close that persists is real (its blur is just late).
    focusedCloseFrames += 1;
    if (focusedCloseFrames <= FOCUSED_CLOSE_TOLERANCE_FRAMES) return false;
    focusedCloseFrames = 0;
    if (state.isOpen) suppressOpenUntil = Date.now() + POST_CLOSE_SUPPRESS_MS;
    return true;
  }
  focusedCloseFrames = 0;
  // A genuine open→closed transition arms the stale-open suppression so a
  // trailing transient can't bounce the panel back up mid-glide.
  if (state.isOpen) suppressOpenUntil = Date.now() + POST_CLOSE_SUPPRESS_MS;
  return true;
}

function applyState(next: MobileKeyboardState): void {
  const focusLive = activeEditable() !== null;
  if (!keyboardApi && !shouldPublish(next, focusLive)) return;
  writeGeometryVars(next.keyboardInset, next.viewportHeight);

  const changed =
    next.isOpen !== state.isOpen ||
    next.keyboardInset !== state.keyboardInset ||
    next.keyboardHeight !== state.keyboardHeight ||
    next.viewportHeight !== state.viewportHeight ||
    next.isTouch !== state.isTouch;
  state = next;

  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("kb-open", next.isOpen);
  }
  if (changed) {
    for (const listener of listeners) listener();
  }
  startFollowLoop();
}

/**
 * Per-frame geometry follow. visualViewport.height is a LIVE property, so this
 * loop reads the keyboard's true position every frame — that is the whole
 * smoothing: the lifted edge is written in the same frame the keyboard moved,
 * with no transition that could retarget and double-play the motion. It also
 * covers keyboards that open without firing any visual-viewport event (iOS
 * re-focus) and keeps the panel glued between choppy events.
 */
function startFollowLoop(): void {
  // Guards against re-entrant chains: applyState runs INSIDE a step and calls
  // startFollowLoop — without the flag every frame would spawn an extra chain
  // that multiplies exponentially.
  if (followActive) return;
  followActive = true;
  const step = () => {
    const focused = activeEditable();
    applyState(computeRaw());
    if (focused || state.isOpen || state.keyboardInset > 0) {
      followRaf = requestAnimationFrame(step);
    } else {
      followActive = false;
    }
  };
  followRaf = requestAnimationFrame(step);
}

function handleMetricsChanged(): void {
  applyState(computeRaw());
}

/** A rotation changes both sides of the baseline: start it over. */
function handleOrientationChange(): void {
  stableHeight = window.innerHeight;
  applyState(computeRaw());
}

function handleFocusIn(): void {
  if (!state.isTouch) return;
  // Fresh focus re-arms everything: a real re-open always arrives with a live
  // focus owner, so any pending stale-open suppression is dropped and the
  // follow loop picks the live geometry up again.
  suppressOpenUntil = 0;
  focusedCloseFrames = 0;
  startFollowLoop();
}
