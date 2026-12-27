// Overlay emoji panel — the single picker outside the messenger.
//
// Why it is an overlay instead of a keyboard-swapping sheet:
//  • tapping the trigger snapshots the focused editor, blurs it (the soft
//    keyboard closes) and paints ONE fixed full-viewport panel over the
//    screen. The layout never resizes against the panel, so opening,
//    scrolling and picking never shake the page or fight the keyboard;
//  • closing restores focus to the exact editable that owned the keyboard
//    before the panel opened (if any), so the keyboard comes back in place;
//  • picking keeps the panel open (composers insert at the saved ProseMirror
//    selection without refocusing), so several emojis can be added without
//    the keyboard flashing between them;
//  • only the active tab's grid is mounted — recents, standard Unicode
//    categories and one custom pack at a time — keeping it instant even with
//    huge custom packs.

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  forwardRef,
  useImperativeHandle,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { Clock, PackagePlus, Plus, Smile } from "lucide-react";

import { useEmojiData, type EmojiData, type EmojiPackData } from "@/contexts/EmojiDataContext";
import {
  getMobileKeyboardState,
  isEditableElement,
  subscribeMobileKeyboard,
} from "@/lib/mobileKeyboard";
import {
  addRecentEmoji,
  addRecentUnicodeEmoji,
  getRecentEmojis,
  subscribeRecentEmojis,
  type RecentEmoji,
} from "@/lib/recentEmojis";
import { UNICODE_EMOJIS } from "@/data/unicodeEmojis";
import { storageUrl } from "@/utils/storage";
import { cn } from "@/lib/utils";
import StickerPickerPane, { type PickedSticker } from "@/components/emoji/StickerPickerPane";

export interface PickedCustomEmoji {
  emojiId: string;
  packId: string;
  url: string;
  name: string;
}

type ChosenEmoji =
  | { kind: "custom"; data: PickedCustomEmoji; title: string }
  | { kind: "unicode"; unicode: string; name: string };

type EmojiGridItem =
  | {
      kind: "custom";
      key: string;
      data: PickedCustomEmoji;
      url: string;
      name: string;
      title: string;
    }
  | {
      kind: "unicode";
      key: string;
      unicode: string;
      name: string;
      title: string;
    };

type PanelTab =
  | { id: "recent"; kind: "recent"; title: string; count: number }
  | { id: "unicode"; kind: "unicode"; title: string; count: number }
  | { id: string; kind: "pack"; title: string; count: number; pack: EmojiPackData };

export type { PickedSticker };

export interface EmojiPanelHandle {
  /** Close the panel programmatically. */
  close: (restoreFocus?: boolean, keyboardExpected?: boolean) => void;
  /** True while the panel is mounted/open. */
  isOpen: () => boolean;
}

export interface EmojiKeyboardTransitionInfo {
  /** Height of the keyboard slot the panel occupies (px). */
  slotHeight: number;
  /** True when the soft keyboard was open and must retract first. */
  keyboardOpen: boolean;
}

interface EmojiPanelProps {
  /** A custom emoji was picked. The panel records it in recents itself. */
  onEmojiSelect: (data: PickedCustomEmoji) => void;
  /** Enables the standard Unicode tab (and a text insertion callback). */
  onUnicodeEmojiSelect?: (emoji: string) => void;
  /** Enables the sticker mode switch and selection. Selecting a sticker sends
   *  it while keeping the sticker keyboard open. */
  onStickerSelect?: (sticker: PickedSticker) => void;
  /** Close the panel right after a pick (one-shot pickers). */
  closeOnSelect?: boolean;
  /**
   * Mobile keyboard-style dock: the panel sits in the soft keyboard's slot
   * and the host keeps its composer sheet above it. Without this, tapping the
   * page outside the panel closes it (one-shot page pickers).
   */
  dockSheet?: boolean;
  /** Trigger contents (defaults to a plain smile icon). */
  children?: ReactNode;
  triggerRef?: RefObject<HTMLElement>;
  triggerClassName?: string;
  triggerAriaLabel?: string;
  /** Dialog title / accessible name. */
  title?: string;
  /**
   * Called when closing the panel while an editable owned focus before it
   * opened. Return true if handled (e.g. focusing a ProseMirror editor via
   * its imperative handle); otherwise the panel focuses the saved element.
   */
  onRestoreFocus?: (target: HTMLElement | null) => boolean | void;
  /** Notified when the panel becomes visible / closes. */
  onOpenChange?: (open: boolean) => void;
  /**
   * The panel is taking the keyboard slot (touch devices). `keyboardOpen` is
   * true when the OS keyboard is up and will retract first; hosts freeze/dock
   * their composer sheet above `slotHeight` until the panel closes.
   */
  onKeyboardTransitionStart?: (info: EmojiKeyboardTransitionInfo) => void;
  /** The pending open was aborted before the panel appeared. */
  onKeyboardTransitionCancel?: () => void;
  /**
   * The panel closed. `keyboardReturning` is true when an editable was
   * focused again (or the user tapped one) and the keyboard will come back;
   * hosts hold the frozen geometry until it settles.
   */
  onPanelClose?: (keyboardReturning: boolean) => void;
}

const TILE_CLASS =
  "grid aspect-square w-full place-items-center rounded-lg p-0.5 transition-colors duration-100 hover:bg-muted/60 active:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50";

/** Long-press opens a big centred preview instead of inserting the emoji. */
const EMOJI_PREVIEW_DELAY_MS = 420;
const EMOJI_PREVIEW_MOVE_PX = 8;

type CustomEmojiItem = Extract<EmojiGridItem, { kind: "custom" }>;

const EmojiTile = memo(function EmojiTile({
  item,
  onPick,
  onPreview,
}: {
  item: EmojiGridItem;
  onPick: (item: EmojiGridItem) => void;
  onPreview: (item: CustomEmojiItem | null) => void;
}) {
  const timerRef = useRef<number | null>(null);
  const listenersRef = useRef<{
    move: (event: PointerEvent) => void;
    end: (event: PointerEvent) => void;
  } | null>(null);
  const pressRef = useRef<{ x: number; y: number; pointerId: number | undefined } | null>(null);
  const longPressFiredRef = useRef(false);
  const previewingRef = useRef(false);

  const finishPreview = useCallback(() => {
    if (!previewingRef.current) return;
    previewingRef.current = false;
    onPreview(null);
  }, [onPreview]);

  const cancelPress = useCallback(
    (hidePreview: boolean) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const listeners = listenersRef.current;
      if (listeners) {
        window.removeEventListener("pointermove", listeners.move);
        window.removeEventListener("pointerup", listeners.end);
        window.removeEventListener("pointercancel", listeners.end);
        listenersRef.current = null;
      }
      pressRef.current = null;
      if (hidePreview) finishPreview();
    },
    [finishPreview],
  );

  useEffect(() => () => cancelPress(true), [cancelPress]);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (item.kind !== "custom") return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      longPressFiredRef.current = false;
      cancelPress(true);

      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      pressRef.current = { x: startX, y: startY, pointerId };

      const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        if (
          Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) >
          EMOJI_PREVIEW_MOVE_PX
        ) {
          // A finger that travels is scrolling the grid, not inspecting the emoji.
          cancelPress(true);
        }
      };
      const end = (endEvent: PointerEvent) => {
        if (endEvent.pointerId !== pointerId) return;
        cancelPress(true);
      };
      listenersRef.current = { move, end };
      window.addEventListener("pointermove", move, { passive: true });
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);

      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (!pressRef.current) return;
        longPressFiredRef.current = true;
        previewingRef.current = true;
        onPreview(item);
      }, EMOJI_PREVIEW_DELAY_MS);
    },
    [cancelPress, item, onPreview],
  );

  const handleClick = useCallback(() => {
    if (longPressFiredRef.current) {
      // Releasing the long press must not insert the inspected emoji.
      longPressFiredRef.current = false;
      return;
    }
    onPick(item);
  }, [item, onPick]);

  return (
    <button
      type="button"
      title={item.title}
      aria-label={item.name || item.title}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      onContextMenu={item.kind === "custom" ? (event) => event.preventDefault() : undefined}
      className={TILE_CLASS}
      style={item.kind === "custom" ? { WebkitTouchCallout: "none" } : undefined}
    >
      {item.kind === "unicode" ? (
        <span aria-hidden="true" className="select-none text-[20px] leading-none">
          {item.unicode}
        </span>
      ) : (
        <img
          src={item.url}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className="pointer-events-none h-full w-full select-none object-contain"
        />
      )}
    </button>
  );
});

const EmojiGrid = memo(function EmojiGrid({
  items,
  onPick,
  onPreview,
}: {
  items: EmojiGridItem[];
  onPick: (item: EmojiGridItem) => void;
  onPreview: (item: CustomEmojiItem | null) => void;
}) {
  return (
    <div className="grid grid-cols-9 gap-0.5">
      {items.map((item) => (
        <EmojiTile key={item.key} item={item} onPick={onPick} onPreview={onPreview} />
      ))}
    </div>
  );
});

/** Raw viewport height including the area a currently-open keyboard hides. */
function fullViewportSize(): { width: number; height: number } {
  if (typeof window === "undefined") return { width: 0, height: 0 };
  const kb = getMobileKeyboardState();
  const vv = window.visualViewport;
  const innerHeight = window.innerHeight || 0;
  const visible = vv?.height ?? innerHeight;
  // iOS: innerHeight already spans the screen while vv shrinks. Android
  // (resizes-content): innerHeight itself shrinks, so add the keyboard back.
  const height = Math.max(innerHeight, visible + (kb.isOpen ? kb.keyboardHeight : 0));
  const width = Math.max(window.innerWidth || 0, vv?.width ?? 0);
  return { width: Math.round(width), height: Math.round(height) };
}

const KEYBOARD_HEIGHT_STORAGE_KEY = "gomo6:emoji-panel-keyboard-height:v1";
const PICKER_MODE_STORAGE_KEY = "gomo6:emoji-panel-picker-mode:v1";

function readSavedPickerMode(): "emoji" | "stickers" {
  try {
    const saved = window.localStorage.getItem(PICKER_MODE_STORAGE_KEY);
    return saved === "stickers" ? "stickers" : "emoji";
  } catch {
    return "emoji";
  }
}

/** Minimum usable slot: a partially-animated keyboard report (or a stale
 *  short saved height) must never collapse the picker into a clipped strip
 *  that hides the emoji/sticker switcher. */
function minSlotHeight(viewportHeight: number): number {
  return Math.min(320, Math.max(220, Math.round(viewportHeight * 0.34)));
}

function clampSlotHeight(height: number, viewportHeight: number): number {
  const max = Math.max(180, Math.round(viewportHeight * 0.72));
  const min = Math.min(max, minSlotHeight(viewportHeight));
  return Math.max(min, Math.min(Math.round(height), max));
}

/** Real keyboard height when open; otherwise the last one seen / 40% guess. */
function resolveKeyboardSlotHeight(keyboardHeight: number, keyboardOpen: boolean): number {
  const vh = typeof window !== "undefined" ? window.innerHeight || 0 : 0;
  if (keyboardOpen && keyboardHeight >= 120) {
    const height = clampSlotHeight(keyboardHeight, vh);
    try {
      window.localStorage.setItem(KEYBOARD_HEIGHT_STORAGE_KEY, String(height));
    } catch {
      // ignore storage failures
    }
    return height;
  }
  let saved = 0;
  try {
    saved = Number(window.localStorage.getItem(KEYBOARD_HEIGHT_STORAGE_KEY)) || 0;
  } catch {
    saved = 0;
  }
  if (saved >= 160 && saved <= vh * 0.75) return clampSlotHeight(saved, vh);
  return clampSlotHeight(vh * 0.4, vh);
}

export const EmojiPanel = forwardRef<EmojiPanelHandle, EmojiPanelProps>(function EmojiPanel({
  onEmojiSelect,
  onUnicodeEmojiSelect,
  onStickerSelect,
  closeOnSelect = false,
  dockSheet = false,
  children,
  triggerRef,
  triggerClassName,
  triggerAriaLabel,
  title = "Эмодзи",
  onRestoreFocus,
  onKeyboardTransitionStart,
  onKeyboardTransitionCancel,
  onPanelClose,
  onOpenChange,
}, ref) {
  const { subscribedPacks, ownedPacks, isLoading = false } = useEmojiData();
  const unicodeEnabled = Boolean(onUnicodeEmojiSelect);

  const [open, setOpen] = useState(false);
  const [geometry, setGeometry] = useState({ width: 0, height: 0 });
  /** Touch devices: panel occupies the keyboard slot instead of a dialog. */
  const [keyboardMode, setKeyboardMode] = useState(false);
  const [slotHeight, setSlotHeight] = useState(0);
  const [recent, setRecent] = useState<RecentEmoji[]>(() => getRecentEmojis());
  const [activeTabId, setActiveTabId] = useState<string>("recent");
  const [activeUnicodeCategory, setActiveUnicodeCategory] = useState<string>(
    () => UNICODE_EMOJIS[0]?.id ?? "smileys",
  );
  const [previewEmoji, setPreviewEmoji] = useState<CustomEmojiItem | null>(null);
  const [pickerMode, setPickerModeState] = useState<"emoji" | "stickers">(readSavedPickerMode);
  const hasStickers = Boolean(onStickerSelect);
  const setPickerMode = useCallback((mode: "emoji" | "stickers") => {
    setPickerModeState(mode);
    try {
      window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, mode);
    } catch {
      // Storage unavailable — the in-session choice still works.
    }
  }, []);

  // Rotation / viewport changes while the keyboard-slot panel is open must
  // re-clamp the slot instead of leaving a clipped half-height picker.
  useEffect(() => {
    if (!open || !keyboardMode) return;
    const recalc = () => {
      const kb = getMobileKeyboardState();
      setSlotHeight(resolveKeyboardSlotHeight(kb.keyboardHeight, kb.isOpen));
    };
    window.addEventListener("resize", recalc);
    window.addEventListener("orientationchange", recalc);
    return () => {
      window.removeEventListener("resize", recalc);
      window.removeEventListener("orientationchange", recalc);
    };
  }, [open, keyboardMode]);

  const panelRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const restoreTargetRef = useRef<HTMLElement | null>(null);
  const hadFocusRef = useRef(false);
  // Captured on pointerdown BEFORE any browser default focus change: some
  // touch browsers blur the editor on tap, which would otherwise hide the
  // fact that the keyboard belonged to it and break "keyboard comes back".
  const pendingFocusRef = useRef<HTMLElement | null>(null);
  const pendingOpenCleanupRef = useRef<(() => void) | null>(null);
  const keyboardTransitionActiveRef = useRef(false);
  const openRef = useRef(false);

  // Keep the latest callbacks in refs so the pick handler and tile props stay
  // referentially stable for the whole lifetime of the panel.
  const callbacksRef = useRef({
    onEmojiSelect,
    onUnicodeEmojiSelect,
    onStickerSelect,
    onRestoreFocus,
    onKeyboardTransitionStart,
    onKeyboardTransitionCancel,
    onPanelClose,
    onOpenChange,
    closeOnSelect,
  });
  callbacksRef.current = {
    onEmojiSelect,
    onUnicodeEmojiSelect,
    onStickerSelect,
    onRestoreFocus,
    onKeyboardTransitionStart,
    onKeyboardTransitionCancel,
    onPanelClose,
    onOpenChange,
    closeOnSelect,
  };

  // Only listen to the shared history while the panel is mounted (open);
  // closed triggers stay completely idle.
  useEffect(() => {
    if (!open) return;
    return subscribeRecentEmojis(() => setRecent(getRecentEmojis()));
  }, [open]);

  const availablePacks = useMemo(() => {
    const seen = new Set<string>();
    const packs: EmojiPackData[] = [];
    for (const pack of [...subscribedPacks, ...ownedPacks]) {
      if (seen.has(pack.id)) continue;
      seen.add(pack.id);
      packs.push(pack);
    }
    return packs;
  }, [subscribedPacks, ownedPacks]);

  const recentItems = useMemo<EmojiGridItem[]>(() => {
    const items: EmojiGridItem[] = [];
    for (const entry of recent) {
      if (entry.kind === "unicode") {
        if (!unicodeEnabled) continue;
        const unicode = entry.unicode || entry.emojiId;
        items.push({
          kind: "unicode",
          key: `u:${unicode}`,
          unicode,
          name: entry.name || unicode,
          title: entry.name || unicode,
        });
      } else {
        items.push({
          kind: "custom",
          key: `c:${entry.emojiId}`,
          data: {
            emojiId: entry.emojiId,
            packId: entry.packId,
            url: entry.url,
            name: entry.name,
          },
          url: entry.url,
          name: entry.name,
          title: entry.name,
        });
      }
    }
    return items;
  }, [recent, unicodeEnabled]);

  const totalUnicodeCount = useMemo(
    () => UNICODE_EMOJIS.reduce((sum, category) => sum + category.emojis.length, 0),
    [],
  );

  const tabs = useMemo<PanelTab[]>(() => {
    const list: PanelTab[] = [
      { id: "recent", kind: "recent", title: "Недавние", count: recentItems.length },
    ];
    if (unicodeEnabled) {
      list.push({
        id: "unicode",
        kind: "unicode",
        title: "Обычные",
        count: totalUnicodeCount,
      });
    }
    for (const pack of availablePacks) {
      list.push({
        id: pack.id,
        kind: "pack",
        title: pack.name,
        count: pack.emojis?.length ?? 0,
        pack,
      });
    }
    return list;
  }, [recentItems.length, unicodeEnabled, totalUnicodeCount, availablePacks]);

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId],
  );

  const activeUnicodeCategoryData = useMemo(
    () => UNICODE_EMOJIS.find((category) => category.id === activeUnicodeCategory) ?? UNICODE_EMOJIS[0],
    [activeUnicodeCategory],
  );

  const activePackItems = useMemo<EmojiGridItem[]>(() => {
    if (activeTab?.kind !== "pack") return [];
    return (activeTab.pack.emojis ?? []).map((emoji: EmojiData) => {
      const url = storageUrl("emojis", emoji.image_url) || "";
      return {
        kind: "custom",
        key: `c:${emoji.id}`,
        data: { emojiId: emoji.id, packId: activeTab.pack.id, url, name: emoji.name },
        url,
        name: emoji.name,
        title: (emoji.unicode_triggers || []).join(" ") || emoji.name || "Кастомный эмодзи",
      };
    });
  }, [activeTab]);

  const activeUnicodeItems = useMemo<EmojiGridItem[]>(() => {
    if (!activeUnicodeCategoryData) return [];
    return activeUnicodeCategoryData.emojis.map((emoji, index) => ({
      kind: "unicode",
      key: `u:${activeUnicodeCategoryData.id}:${index}:${emoji.emoji}`,
      unicode: emoji.emoji,
      name: emoji.name,
      title: emoji.name,
    }));
  }, [activeUnicodeCategoryData]);

  const activeItems = useMemo<EmojiGridItem[]>(() => {
    if (activeTab?.kind === "recent") return recentItems;
    if (activeTab?.kind === "unicode") return activeUnicodeItems;
    if (activeTab?.kind === "pack") return activePackItems;
    return [];
  }, [activeTab, recentItems, activeUnicodeItems, activePackItems]);

  // Keep the active tab valid as packs/recents stream in.
  useEffect(() => {
    if (!open) return;
    setActiveTabId((prev) => {
      if (prev && tabs.some((tab) => tab.id === prev)) return prev;
      if (recentItems.length > 0) return "recent";
      if (unicodeEnabled) return "unicode";
      return tabs[0]?.id ?? "recent";
    });
  }, [open, tabs, recentItems.length, unicodeEnabled]);

  const closePanel = useCallback((restoreFocus = true, keyboardExpected = false) => {
    if (openRef.current) {
      openRef.current = false;
      callbacksRef.current.onOpenChange?.(false);
    }
    setOpen(false);
    const target = restoreTargetRef.current;
    const hadFocus = hadFocusRef.current;
    restoreTargetRef.current = null;
    hadFocusRef.current = false;
    const willRestore = restoreFocus && hadFocus && !!target && target.isConnected;
    if (keyboardTransitionActiveRef.current) {
      keyboardTransitionActiveRef.current = false;
      callbacksRef.current.onPanelClose?.(willRestore || keyboardExpected);
    }
    if (!willRestore) return;
    // Calling focus synchronously brings the keyboard back in the same spot
    // before the overlay disappears.
    const handled = callbacksRef.current.onRestoreFocus?.(target);
    if (!handled && typeof target.focus === "function") {
      target.focus({ preventScroll: true });
    }
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      close: (restoreFocus = true, keyboardExpected = false) =>
        closePanel(restoreFocus, keyboardExpected),
      isOpen: () => openRef.current,
    }),
    [closePanel],
  );

  const revealPanel = useCallback(() => {
    // The keyboard is fully gone here, so the snapshot is the final
    // full-screen box: the overlay never resizes or chases the keyboard.
    setGeometry(fullViewportSize());
    const freshRecent = getRecentEmojis();
    setRecent(freshRecent);
    const hasRecent = freshRecent.some((entry) => unicodeEnabled || entry.kind !== "unicode");
    const initialTab = hasRecent
      ? "recent"
      : unicodeEnabled
        ? "unicode"
        : availablePacks[0]?.id ?? "recent";
    setActiveTabId(initialTab);
    if (!openRef.current) {
      openRef.current = true;
      callbacksRef.current.onOpenChange?.(true);
    }
    setOpen(true);
  }, [availablePacks, unicodeEnabled]);

  const openPanel = useCallback(() => {
    if (pendingOpenCleanupRef.current) return;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    let restoreTarget =
      active instanceof HTMLElement && active !== document.body && isEditableElement(active)
        ? active
        : null;
    const pending = pendingFocusRef.current;
    pendingFocusRef.current = null;
    if (!restoreTarget && pending && pending.isConnected && isEditableElement(pending)) {
      restoreTarget = pending;
    }
    restoreTargetRef.current = restoreTarget;
    hadFocusRef.current = Boolean(restoreTarget);
    const kbState = getMobileKeyboardState();
    const kbOpen = kbState.isOpen;
    const coarse =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches;
    const useKeyboardSlot = Boolean(kbState.isTouch || kbOpen || coarse);
    if (useKeyboardSlot) {
      const height = resolveKeyboardSlotHeight(kbState.keyboardHeight, kbOpen);
      setKeyboardMode(true);
      setSlotHeight(height);
      keyboardTransitionActiveRef.current = true;
      callbacksRef.current.onKeyboardTransitionStart?.({
        slotHeight: height,
        keyboardOpen: kbOpen,
      });
    } else {
      setKeyboardMode(false);
      setSlotHeight(0);
    }
    // The full screen height before dismissing the keyboard — after it is
    // fully hidden the viewport must have grown back to (at least) this.
    const fullHeightBeforeClose =
      typeof window !== "undefined" && window.visualViewport ? fullViewportSize().height : 0;

    // Dismiss the software keyboard first. The panel must stay hidden until
    // the OS keyboard has fully retracted (not mid-animation).
    if (restoreTarget) restoreTarget.blur();

    if (!kbOpen) {
      revealPanel();
      return;
    }

    let finished = false;
    let unsubscribeKeyboard: (() => void) | null = null;
    let rafA = 0;
    let rafB = 0;
    let fallbackTimer = 0;
    let settleTimer = 0;
    let focusInHandler: ((event: FocusEvent) => void) | null = null;

    const finish = () => {
      if (finished) return;
      finished = true;
      unsubscribeKeyboard?.();
      unsubscribeKeyboard = null;
      if (rafA) cancelAnimationFrame(rafA);
      if (rafB) cancelAnimationFrame(rafB);
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      if (settleTimer) window.clearTimeout(settleTimer);
      if (focusInHandler) document.removeEventListener("focusin", focusInHandler);
      pendingOpenCleanupRef.current = null;
    };

    const cancel = () => {
      if (finished) return;
      finish();
      restoreTargetRef.current = null;
      hadFocusRef.current = false;
      if (keyboardTransitionActiveRef.current) {
        keyboardTransitionActiveRef.current = false;
        callbacksRef.current.onKeyboardTransitionCancel?.();
      }
    };

    focusInHandler = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && isEditableElement(target)) cancel();
    };

    const scheduleReveal = () => {
      if (finished || rafA || rafB) return;
      unsubscribeKeyboard?.();
      unsubscribeKeyboard = null;
      if (fallbackTimer) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = 0;
      }
      if (settleTimer) {
        window.clearTimeout(settleTimer);
        settleTimer = 0;
      }
      // Wait two animation frames after the keyboard reports closed so the
      // final viewport layout is committed before we snapshot and paint.
      rafA = requestAnimationFrame(() => {
        rafA = 0;
        rafB = requestAnimationFrame(() => {
          rafB = 0;
          if (finished) return;
          finish();
          revealPanel();
        });
      });
    };

    pendingOpenCleanupRef.current = cancel;
    unsubscribeKeyboard = subscribeMobileKeyboard(() => {
      if (finished || rafA || rafB) return;
      if (getMobileKeyboardState().isOpen) return;
      const viewportNow = Math.max(
        window.innerHeight || 0,
        window.visualViewport?.height ?? 0,
      );
      if (fullHeightBeforeClose <= 0 || viewportNow >= fullHeightBeforeClose - 2) {
        scheduleReveal();
      } else if (!settleTimer) {
        // The keyboard state already reports closed but the viewport is still
        // catching up on this engine — give it one short settle window.
        settleTimer = window.setTimeout(() => {
          settleTimer = 0;
          if (!finished) scheduleReveal();
        }, 250);
      }
    });
    fallbackTimer = window.setTimeout(() => {
      if (finished) return;
      finish();
      revealPanel();
    }, 1200);
    document.addEventListener("focusin", focusInHandler);
  }, [revealPanel]);

  const handleTriggerClick = useCallback(() => {
    if (pendingOpenCleanupRef.current) return;
    if (open) closePanel();
    else openPanel();
  }, [open, closePanel, openPanel]);

  // Focus the panel once open (keyboard stays closed: the panel is not an
  // editable) and keep tabbing/ARIA inside the dialog.
  useLayoutEffect(() => {
    if (!open) return;
    panelRef.current?.focus({ preventScroll: true });
  }, [open]);

  // Escape, scroll lock and touch isolation while the overlay is up.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closePanel();
    };
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    const prevOverscroll = document.documentElement.style.overscrollBehavior;
    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    document.documentElement.style.overscrollBehavior = "none";
    const onTouchMove = (event: TouchEvent) => {
      const target = event.target as Element | null;
      if (target?.closest("[data-emoji-panel-scroll]")) return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("touchmove", onTouchMove, { passive: false, capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("touchmove", onTouchMove, { capture: true } as EventListenerOptions);
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overscrollBehavior = prevOverscroll;
    };
  }, [open, closePanel]);

  // Keyboard-slot mode has no full-screen backdrop: tapping an editable
  // returns the keyboard (panel closes without stealing focus), tapping the
  // page outside closes it, while the docked composer toolbar stays usable.
  useEffect(() => {
    if (!open || !keyboardMode) return;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        isEditableElement(target) &&
        !panelRef.current?.contains(target)
      ) {
        closePanel(false, true);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (target.closest('[data-testid="emoji-panel-trigger"]')) return;
      if (target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) {
        return;
      }
      if (
        dockSheet &&
        target.closest('[data-kb-sheet], [data-testid="wall-post-composer"], .composer')
      ) {
        return;
      }
      closePanel(false);
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, keyboardMode, dockSheet, closePanel]);

  // Unmounting (e.g. route change) must release the saved focus target.
  useEffect(
    () => () => {
      pendingOpenCleanupRef.current?.();
      pendingOpenCleanupRef.current = null;
      if (keyboardTransitionActiveRef.current) {
        keyboardTransitionActiveRef.current = false;
        callbacksRef.current.onKeyboardTransitionCancel?.();
      }
      restoreTargetRef.current = null;
      pendingFocusRef.current = null;
      hadFocusRef.current = false;
      openRef.current = false;
    },
    [],
  );

  const scrollBodyToTop = useCallback(() => {
    const el = scrollRef.current;
    if (el && typeof el.scrollTo === "function") el.scrollTo({ top: 0 });
  }, []);

  const selectTab = useCallback((id: string) => {
    setActiveTabId(id);
    scrollBodyToTop();
  }, [scrollBodyToTop]);

  const selectUnicodeCategory = useCallback((id: string) => {
    setActiveUnicodeCategory(id);
    scrollBodyToTop();
  }, [scrollBodyToTop]);

  const chooseEmoji = useCallback(
    (chosen: ChosenEmoji) => {
      if (chosen.kind === "unicode") {
        const { onUnicodeEmojiSelect: onUnicode, closeOnSelect: shouldClose } = callbacksRef.current;
        if (!onUnicode) return;
        addRecentUnicodeEmoji(chosen.unicode, chosen.name);
        onUnicode(chosen.unicode);
        if (shouldClose) closePanel();
      } else {
        const { onEmojiSelect: onCustom, closeOnSelect: shouldClose } = callbacksRef.current;
        addRecentEmoji(chosen.data);
        onCustom(chosen.data);
        if (shouldClose) closePanel();
      }
    },
    [closePanel],
  );

  const handlePreview = useCallback((item: CustomEmojiItem | null) => {
    setPreviewEmoji(item);
  }, []);

  const handleStickerPick = useCallback((sticker: PickedSticker) => {
    callbacksRef.current.onStickerSelect?.(sticker);
    // The sticker keyboard stays open after sending (like Telegram): the
    // reader closes it themselves when they are done sending stickers.
  }, []);

  // Never leave the enlarged preview behind when the panel closes.
  useEffect(() => {
    if (!open) setPreviewEmoji(null);
  }, [open]);

  const handlePick = useCallback(
    (item: EmojiGridItem) => {
      if (item.kind === "unicode") {
        chooseEmoji({ kind: "unicode", unicode: item.unicode, name: item.name });
      } else {
        chooseEmoji({ kind: "custom", data: item.data, title: item.title });
      }
    },
    [chooseEmoji],
  );

  const closeWithoutRestore = useCallback(() => closePanel(false), [closePanel]);

  const renderEmptyState = () => {
    if (activeTab?.kind === "recent") {
      if (activeItems.length > 0) return null;
      if (isLoading && availablePacks.length === 0 && !unicodeEnabled) {
        return (
          <div className="flex min-h-40 items-center justify-center">
            <div className="h-6 w-6 animate-spin rounded-full border-b-2 border-primary" />
          </div>
        );
      }
      return (
        <div className="flex flex-col items-center justify-center px-5 py-8 text-center">
          {availablePacks.length === 0 && !unicodeEnabled ? (
            <>
              <PackagePlus className="mb-2 h-8 w-8 text-muted-foreground/50" />
              <p className="text-sm text-muted-foreground">Нет подписанных паков</p>
            </>
          ) : (
            <>
              <Clock className="mb-2 h-8 w-8 text-muted-foreground/50" />
              <p className="text-sm text-muted-foreground">Здесь появятся недавние эмодзи</p>
              <p className="mt-1 text-xs text-muted-foreground/70">
                Выберите эмодзи — и он окажется в этом списке
              </p>
            </>
          )}
          {availablePacks.length === 0 && (
            <Link
              to="/emojis"
              onClick={closeWithoutRestore}
              className="mt-4 inline-flex h-9 items-center justify-center rounded-full border border-border px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted/60"
            >
              Найти паки
            </Link>
          )}
        </div>
      );
    }
    if (activeTab?.kind === "pack" && activeItems.length === 0) {
      return (
        <div className="px-3 py-10 text-center text-sm text-muted-foreground">
          В паке пока нет эмодзи
        </div>
      );
    }
    return null;
  };

  const emptyState = renderEmptyState();
  const captionTitle =
    activeTab?.kind === "unicode"
      ? activeUnicodeCategoryData?.name ?? activeTab.title
      : activeTab?.title ?? "";
  const showUnicodeCategories = activeTab?.kind === "unicode";

  const keyboardModeActive = keyboardMode && slotHeight > 0;
  const renderPanelContent = () => (
    <>
      {hasStickers && pickerMode === "stickers" ? (
        <StickerPickerPane onSelect={handleStickerPick} onNavigate={closeWithoutRestore} />
      ) : (
      <>
      <div className="flex shrink-0 items-center gap-0.5 border-b border-border/50 pr-1">
        <div
          role="tablist"
          aria-label="Эмодзи"
          data-emoji-panel-scroll
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto px-1.5 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {tabs.map((tab) => {
            const active = tab.id === activeTab?.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                title={tab.title}
                aria-label={tab.title}
                onClick={() => selectTab(tab.id)}
                className={cn(
                  "grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                  active
                    ? "bg-primary/15 text-primary ring-1 ring-inset ring-primary/25"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                {tab.kind === "recent" ? (
                  <Clock className="h-4 w-4" strokeWidth={1.8} />
                ) : tab.kind === "unicode" ? (
                  <Smile className="h-4 w-4" strokeWidth={1.8} />
                ) : (tab.pack.icon_url || tab.pack.emojis?.[0]) ? (
                  <img
                    src={storageUrl("emojis", tab.pack.icon_url || tab.pack.emojis?.[0]?.image_url || "") || ""}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    className="h-5 w-5 select-none object-contain"
                  />
                ) : (
                  <span className="text-xs font-semibold">{tab.pack.name.charAt(0)}</span>
                )}
              </button>
            );
          })}
        </div>
        <Link
          to="/emojis"
          onClick={closeWithoutRestore}
          title="Все паки эмодзи"
          aria-label="Все паки эмодзи"
          className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors duration-100 hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <Plus className="h-4 w-4" strokeWidth={1.8} />
        </Link>
      </div>

      {showUnicodeCategories && (
        <div
          role="tablist"
          aria-label="Категории эмодзи"
          data-emoji-panel-scroll
          className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border/40 px-1.5 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {UNICODE_EMOJIS.map((category) => {
            const active = category.id === activeUnicodeCategoryData?.id;
            return (
              <button
                key={category.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => selectUnicodeCategory(category.id)}
                className={cn(
                  "shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                  active
                    ? "bg-primary/15 text-primary ring-1 ring-inset ring-primary/25"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                {category.name}
              </button>
            );
          })}
        </div>
      )}

      {activeTab && !keyboardModeActive && (
        <div className="flex shrink-0 items-baseline justify-between gap-2 px-2.5 pb-0.5 pt-1.5">
          <h3 className="truncate text-xs font-medium leading-tight text-muted-foreground">
            {captionTitle}
          </h3>
          <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground/70">
            {activeItems.length}
          </span>
        </div>
      )}

      <div
        ref={scrollRef}
        data-emoji-panel-scroll
        data-testid="emoji-panel-scroll"
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 [scrollbar-width:thin]",
          keyboardModeActive
            ? "pt-1"
            : "pt-0.5",
          hasStickers
            ? "pb-[max(3rem,calc(env(safe-area-inset-bottom,0px)+2.5rem))]"
            : keyboardModeActive
              ? "pb-[max(0.5rem,env(safe-area-inset-bottom,0px))]"
              : "pb-2",
        )}
      >
        {emptyState ?? <EmojiGrid items={activeItems} onPick={handlePick} onPreview={handlePreview} />}
      </div>
      </>
      )}
      {hasStickers && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center pb-[max(0.5rem,env(safe-area-inset-bottom,0px))]">
          <div
            role="tablist"
            aria-label="Эмодзи или стикеры"
            className="pointer-events-auto relative inline-flex items-center rounded-full border border-border/50 bg-background/85 p-0.5 shadow-lg backdrop-blur-md"
          >
            <span
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute inset-y-0.5 left-0.5 w-[86px] rounded-full bg-foreground/[0.09] transition-transform duration-150 ease-[cubic-bezier(0.34,1.35,0.64,1)] motion-reduce:transition-none",
                pickerMode === "stickers" ? "translate-x-full" : "translate-x-0",
              )}
            >
              <span
                key={pickerMode}
                className="emoji-switch-ink absolute inset-0 rounded-full bg-foreground/20"
              />
            </span>
            <button
              type="button"
              role="tab"
              aria-selected={pickerMode === "emoji"}
              onClick={() => setPickerMode("emoji")}
              className={cn(
                "relative z-[1] inline-flex h-7 w-[86px] items-center justify-center text-xs font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                pickerMode === "emoji"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Эмодзи
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={pickerMode === "stickers"}
              onClick={() => setPickerMode("stickers")}
              className={cn(
                "relative z-[1] inline-flex h-7 w-[86px] items-center justify-center text-xs font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                pickerMode === "stickers"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Стикеры
            </button>
          </div>
        </div>
      )}
    </>
  );

  const panelOverlay = open
    ? createPortal(
        keyboardModeActive ? (
          <div
            data-testid="emoji-panel-overlay"
            data-keyboard-mode="true"
            className="fixed inset-x-0 bottom-0 z-[160] select-none"
            style={{ height: slotHeight }}
          >
            <div
              ref={panelRef}
              role="dialog"
              aria-modal="true"
              aria-label={title}
              tabIndex={-1}
              data-testid="emoji-panel"
              data-keyboard-mode="true"
              className="emoji-keyboard-panel-in relative flex h-full w-full flex-col overflow-hidden border-t border-border/60 bg-background outline-none"
            >
              {renderPanelContent()}
            </div>
          </div>
        ) : (
          <div
            data-testid="emoji-panel-overlay"
            className="fixed left-0 top-0 z-[160] select-none"
            style={{ width: geometry.width || undefined, height: geometry.height || undefined }}
          >
            <div
              data-testid="emoji-panel-backdrop"
              aria-hidden="true"
              className="emoji-panel-backdrop-in absolute inset-0 bg-black/40"
              onPointerDown={(event) => {
                if (event.button === 0 || event.pointerType === "touch") closePanel();
              }}
            />
            <div className="pointer-events-none relative flex h-full w-full items-end justify-center sm:items-center sm:p-4">
              <div
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-label={title}
                tabIndex={-1}
                data-testid="emoji-panel"
                className="emoji-panel-sheet-in pointer-events-auto relative flex h-[50%] max-h-[410px] min-h-[180px] w-full flex-col overflow-hidden rounded-t-2xl border-t border-border/60 bg-background shadow-2xl outline-none sm:h-[400px] sm:max-h-full sm:w-[380px] sm:rounded-2xl sm:border"
              >
                {renderPanelContent()}
              </div>
            </div>
          </div>
        ),
        document.body,
      )
    : null;

  const previewOverlay = previewEmoji
    ? createPortal(
        <div
          data-testid="emoji-preview-overlay"
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[170] flex items-center justify-center p-6"
        >
          <div className="emoji-preview-backdrop-in absolute inset-0 bg-black/45 backdrop-blur-md" />
          <img
            src={previewEmoji.url}
            alt=""
            draggable={false}
            className="emoji-preview-image-in relative h-[min(52vmin,280px)] w-[min(52vmin,280px)] select-none object-contain drop-shadow-2xl"
          />
        </div>,
        document.body,
      )
    : null;

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        data-testid="emoji-panel-trigger"
        aria-label={triggerAriaLabel}
        aria-haspopup="dialog"
        aria-expanded={open || undefined}
        className={triggerClassName}
        ref={triggerRef as RefObject<HTMLDivElement> | undefined}
        onClick={handleTriggerClick}
        onPointerDownCapture={(event) => {
          if (event.button !== 0 && event.pointerType !== "touch") return;
          const active = typeof document !== "undefined" ? document.activeElement : null;
          if (
            active instanceof HTMLElement &&
            active !== document.body &&
            active !== event.currentTarget &&
            isEditableElement(active)
          ) {
            pendingFocusRef.current = active;
          }
        }}
        onMouseDown={(event) => {
          // Keep focus on the editor so the keyboard snapshot happens in the
          // click handler before we blur it ourselves.
          if (event.button === 0) event.preventDefault();
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            handleTriggerClick();
          }
        }}
      >
        {children || (
          <button
            type="button"
            title="Эмодзи"
            aria-label="Эмодзи"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
          >
            <Smile className="h-5 w-5" />
          </button>
        )}
      </div>

      {panelOverlay}
      {previewOverlay}
    </>
  );
});

export default EmojiPanel;
