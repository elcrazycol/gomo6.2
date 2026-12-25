import { memo, useCallback, useEffect, useState, useRef } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "motion/react";
import { useDrag } from "@use-gesture/react";
import { Pencil, Trash2, Pin, PinOff, RefreshCw, CornerDownRight, Reply, Copy, Forward, Folder, Tag, Tags, CheckCheck, Check, SquareCheck, Clock, ExternalLink } from "lucide-react";
import { SPRING, springFor } from "@/lib/motion";
import { runDeleteExit } from "./core/deleteAnimation";

/** The action panel's exit, mirrored in `msg-panel-out` and in the floated
 *  group's `.is-closing` duration (messenger.css): the panel fades down while
 *  the message glides back to its slot, then the overlay unmounts. */
const MENU_EXIT_MS = 200;

/**
 * The panel's poses. It drops in from above the message and leaves the same
 * way — a fast SPRING back down, never a fade-in-place: the fade is only the
 * last breath of the exit (after the movement is already on its way), so the
 * panel reads as an object being let go instead of a bitmap dissolving.
 */
const MENU_PANEL_ENTER = { opacity: 0, y: -6, scale: 0.96 } as const;
const MENU_PANEL_REST = { opacity: 1, y: 0, scale: 1 } as const;
const MENU_PANEL_EXIT = { opacity: 0, y: 12, scale: 0.93 } as const;
/** Movement keeps the spring; only opacity gets a short tail. */
const MENU_PANEL_EXIT_TRANSITION = {
  ...SPRING.snappy,
  opacity: { duration: 0.07, delay: 0.09, ease: "linear" },
} as const;

/**
 * Open action menus by message id. The exit is animated, so two overlays could
 * briefly coexist — and both mark the SAME chat with `.has-message-menu`: the
 * first one's cleanup would then un-blur the chat under the second panel.
 * `openMenu` therefore closes every other menu instantly before mounting.
 */
const openMenuClosers = new Map<string, () => void>();
/** A tap that dismissed an open menu must not fall through and open another
 *  one on the message underneath it. Set at the outside pointerdown. */
let suppressRowClickUntil = 0;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { formatTime, formatReadAt } from "./utils";
import { MessageContent } from "./MessageContent";
import { MessageContentBoundary } from "./ErrorBoundary";
import { messengerPlainPreview } from "./messengerRichTextUtils";
import { MessageActionOverlay } from "./MessageActionOverlay";
import type { MessageView } from "./types";
import { replyMarkupOf } from "./core/botMarkup";
import { useLanguageStore } from "@/stores/languageStore";
import { hapticTick, hapticSuccess } from "@/lib/haptics";
import { ReactionChips } from "./ReactionChips";
import { ReactionBar } from "./ReactionBar";
import { isVoiceAttachment } from "./voice";

const LONG_PRESS_DELAY = 400;
/** Max horizontal pull of the swipe reply, in px (leftwards) — 40% shorter
 *  than the original 120px, so the reply arms before the bubble travels far. */
const SWIPE_MAX_X = -72;
/** The reply arms at 70% of the max pull: reply badge + haptic + the reply
 *  banner in the composer appear together and stay until the finger lifts. */
const SWIPE_ARM_X = Math.round(Math.abs(SWIPE_MAX_X) * 0.7);
/** Half the reply badge's width (32px from messenger.css) — the badge is
 *  centred on the message's right edge, so half of it overlaps the bubble. */
const REPLY_BADGE_HALF = 16;
/** Acceptance cone for the swipe START direction: the thumb may drift up to
 *  40° off the horizontal (tan 40° ≈ 0.84) and the gesture still counts as a
 *  reply swipe — a slightly diagonal start is the native path for a thumb.
 *  Beyond 40° the movement is treated as a scroll and handed to the browser. */
const SWIPE_MAX_ANGLE_TAN = Math.tan((40 * Math.PI) / 180);
/** The finger must travel at least this far before the scroll-vs-swipe
 *  direction is locked — small enough to beat the browser's own scroll slop,
 *  large enough to ignore idle finger wiggles. */
const SWIPE_LOCK_SLOP = 5;
/** Clicks inside these controls belong to them, not to the row's tap-to-open-menu. */
const ROW_CLICK_IGNORE_SELECTOR = [
  // Real controls keep their own tap. Broad content regions (attachments,
  // media stacks, quotes, inline keyboards, voice bubbles) are NOT ignored as
  // a whole: only their buttons/links/sliders are, so tapping the text or
  // empty part of those messages still opens the action popover.
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "video",
  "audio",
  "[role='button']",
  "[role='slider']",
  "[contenteditable='true']",
  ".voice-wave",
  ".message-failed",
  ".msg-action-panel",
  ".msg-reaction-bar",
].join(",");

interface Props {
  message: MessageView;
  isMine: boolean;
  isConsecutive: boolean;
  isPinned: boolean;
  isGroup?: boolean;
  /** Notes self-chat: show quick pin button + folder/tag chips. */
  notesControls?: boolean;
  /** Notes self-chat: open the organize dialog for this note. */
  onNotesOrganize?: (message: MessageView) => void;
  senderName?: string;
  onEdit: (id: string, content: string) => void;
  onDelete: (id: string) => void;
  onTogglePin: (id: string) => void;
  /** Toggles my reaction; absent in read-only surfaces (a shared card, a test). */
  onToggleReaction?: (messageId: string, emoji: string) => void;
  onRetry: (message: MessageView) => void;
  /** Sets the reply. `focus: false` arms it mid-swipe (banner only — the
   *  keyboard must NOT pop up under the moving finger); the default focuses
   *  the composer (menu / double-click / swipe lift). */
  onReply: (message: MessageView, opts?: { focus?: boolean }) => void;
  onCopy: (text: string) => void;
  quotedMessage?: MessageView | null;
  /**
   * Jump to the quoted message when the reader taps the quote (Telegram's
   * behaviour: the quote is a link, not decoration). Optional — a bubble without
   * it renders the quote as plain text.
   */
  onJumpToMessage?: (messageId: string) => void;
  peerReadAt?: string | null;
  /** The reader's user id — reaction labels say "Вы" for their own chip. */
  viewerId?: string;
  /** An incoming voice note started playing (drops its unheard dot). */
  onVoiceListen?: () => void;
  /** Bot chat only: tapping a `/command` in the message sends it immediately. */
  onBotCommand?: (command: string) => void;
  /** Shows the "unheard" dot on a voice note (computed by the chat view). */
  voiceUnheard?: boolean;
  /** Bot inline-keyboard callback button pressed. */
  onBotCallback?: (messageId: string, data: string) => void;
  /** Bot inline-keyboard switch_inline_query button pressed. */
  onBotSwitchInline?: (botUsername: string, query: string) => void;
  /** Opens the forward picker for this message. */
  onForward?: (messageId: string) => void;
  /** Navigates to a user's profile (forward header username). */
  onOpenProfile?: (userId: string) => void;
  /** Selection mode: rows show check circles and taps toggle selection. */
  selectionMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (messageId: string) => void;
  onStartSelection?: (messageId: string) => void;
}

export const MessageBubble = memo(function MessageBubble({
  message,
  isMine,
  isConsecutive,
  isPinned,
  isGroup,
  notesControls,
  onNotesOrganize,
  senderName,
  onEdit,
  onDelete,
  onTogglePin,
  onToggleReaction,
  onRetry,
  onReply,
  onCopy,
  quotedMessage,
  onJumpToMessage,
  peerReadAt,
  viewerId = "",
  onVoiceListen,
  onBotCommand,
  voiceUnheard = false,
  onBotCallback,
  onBotSwitchInline,
  onForward,
  onOpenProfile,
  selectionMode = false,
  isSelected = false,
  onToggleSelect,
  onStartSelection,
}: Props) {
  // Framer springs collapse to instant transitions when the reader asked for
  // reduced motion (the panel/bar poses below go through `springFor`).
  const reduceMotion = useReducedMotion();
  // Message bubbles are memoized; subscribe explicitly so their timestamps
  // refresh when the language changes even if message props stay identical.
  const language = useLanguageStore((state) => state.language);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartPos = useRef({ x: 0, y: 0 });
  const ignoreClickUntilRef = useRef(0);
  const lastDismissAtRef = useRef(0);
  const scrollCancelRef = useRef<(() => void) | null>(null);
  const longPressTriggeredRef = useRef(false);
  // Set while the finger that triggered selection is still down. The selected
  // bubble turns selectable for native text copy, but switching that on under
  // a still-pressed finger made the browser select the text at once. Keep it
  // locked until release; a second long press on the text selects normally.
  const [selectionGestureLocked, setSelectionGestureLocked] = useState(false);
  const selectionModeRef = useRef(selectionMode);
  selectionModeRef.current = selectionMode;
  // A failed send is a property of ONE message. Its retry/delete menu must not
  // open the full action panel or shift the bubble.
  const [failedMenuOpen, setFailedMenuOpen] = useState(false);
  // Deleting is the one irreversible action in the panel: it asks once, in a
  // compact dialog. Radix focuses «Отмена» (the least destructive action), so
  // Esc or Enter both cancel and only an explicit «Удалить» erases.
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const messageBubbleRef = useRef<HTMLDivElement | null>(null);
  const rowInnerRef = useRef<HTMLDivElement | null>(null);
  const [isSwiping, setIsSwiping] = useState(false);
  // The reply-badge "armed" state: appears (with haptic + composer banner) at
  // 70% of the pull and stays until the finger lifts — even if the user pulls
  // back. Ref mirror so the drag handler never races a stale closure.
  const [replyArmed, setReplyArmed] = useState(false);
  const replyArmedRef = useRef(false);
  const [replyBadgeStyle, setReplyBadgeStyle] = useState<React.CSSProperties | undefined>(undefined);
  // Scroll-vs-swipe direction lock, decided natively (see the effect below):
  // once the finger has entered the reply cone the touchmove is
  // preventDefault'ed, so the browser can never steal the gesture by latching
  // onto its vertical component — a diagonal start keeps working all the way.
  const swipeModeRef = useRef<"swipe" | null>(null);
  const swipeAnchorRef = useRef({ x: 0, y: 0 });
  // Set only once the reply drag actually started moving. use-gesture invokes
  // the drag callback with `last: true` even for a filtered tap; suppressing
  // the click unconditionally there made taps randomly dead on touch devices.
  const swipeMovedRef = useRef(false);

  const clearLongPress = useCallback(() => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
    scrollCancelRef.current?.();
    scrollCancelRef.current = null;
    longPressTriggeredRef.current = false;
  }, []);

  // The press-and-hold / right-click actions panel, anchored BELOW the
  // message with a small gap. Local state + a ref mirror so the native touch
  // handlers (which fire outside React's synthetic pipeline) never race a
  // stale closure.
  const [menuOpen, setMenuOpen] = useState(false);
  // The panel is still mounted while it glides down after an action is chosen
  // (it leaves the way it arrived instead of blinking out).
  const [menuClosing, setMenuClosing] = useState(false);
  const menuCloseTimerRef = useRef<number | null>(null);
  const menuOpenRef = useRef(false);
  const actionPanelRef = useRef<HTMLDivElement | null>(null);
  // Whether the composer's editing surface was engaged when the panel opened
  // (editor focused, attach/emoji sheet open): an outside tap that dismisses
  // the panel must not yank that focus away — the soft keyboard would drop.
  const composerEngagedRef = useRef(false);
  const hasComposerEngaged = (chatEl: Element | null): boolean => {
    const active = document.activeElement;
    // The editor or any control inside the composer row (attach, emoji, send,
    // toolbar); the attach sheet and the emoji sheet render as body portals.
    const activeInComposer = Boolean(
      active
      && active !== document.body
      && (
        active.closest?.(".composer")
        || active.closest?.(".composer-attach-sheet")
        || active.closest?.('[data-testid="emoji-panel"], [data-testid="emoji-panel-overlay"]')
      ),
    );
    // ...or one of the swap sheets is actually open (its focus may already
    // have moved to <body> after the sheet replaced the keyboard).
    const sheetOpen = chatEl?.querySelector(".composer")?.classList.contains("is-sheet-open") ?? false;
    return activeInComposer || sheetOpen;
  };

  const finishMenuClose = useCallback(() => {
    if (menuCloseTimerRef.current !== null) {
      clearTimeout(menuCloseTimerRef.current);
      menuCloseTimerRef.current = null;
    }
    setMenuOpen(false);
    setMenuClosing(false);
  }, []);

  const openMenu = useCallback(() => {
    if (menuCloseTimerRef.current !== null) {
      clearTimeout(menuCloseTimerRef.current);
      menuCloseTimerRef.current = null;
    }
    // One floating group at a time: a second menu opened during the previous
    // one's animated exit would land under a half-removed scrim.
    for (const [id, close] of openMenuClosers) {
      if (id !== message.id) close();
    }
    setMenuClosing(false);
    composerEngagedRef.current = hasComposerEngaged(
      rowInnerRef.current?.closest(".chat-panel") ?? null,
    );
    menuOpenRef.current = true;
    setMenuOpen(true);
  }, [message.id]);

  /**
   * `animate` plays the panel's exit (it glides down) and the floated copy's
   * return trip to the message's real slot — choosing an action, an outside
   * tap and Escape all leave the way they arrived. Scrolling stacks instantly
   * instead: the message can leave the viewport (or be sliced out of the
   * mounted window) mid-flight, and the group would land on nothing.
   */
  const dismissMenu = useCallback((options?: { animate?: boolean }) => {
    if (!menuOpenRef.current) return;
    menuOpenRef.current = false;
    lastDismissAtRef.current = performance.now();
    clearLongPress();
    if (!options?.animate || prefersReducedMotion()) {
      finishMenuClose();
      return;
    }
    setMenuClosing(true);
    menuCloseTimerRef.current = window.setTimeout(finishMenuClose, MENU_EXIT_MS);
  }, [clearLongPress, finishMenuClose]);

  const isTouchDevice = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

  // Anchor the reply badge so it STRADDLES the message's right edge: exactly
  // half of the badge sits on the bubble, half sticks out to its right —
  // the same for every message. For own bubbles (flush with the row's right
  // edge) the protruding half lands in the list gutter, which is at least
  // as wide as the badge's half (gutter ≥16px), so nothing clips it.
  // The bubble is measured at arm time; the row's own translation affects
  // row and bubble equally, so the offset stays valid for the whole gesture.
  const computeReplyBadgeStyle = useCallback((): React.CSSProperties | undefined => {
    const bubbleEl = messageBubbleRef.current;
    const rowEl = rowInnerRef.current;
    if (!bubbleEl || !rowEl) return undefined;
    const rowRect = rowEl.getBoundingClientRect();
    const bubbleRect = bubbleEl.getBoundingClientRect();
    const bubbleRight = Math.round(bubbleRect.right - rowRect.left);
    return { left: bubbleRight - REPLY_BADGE_HALF };
  }, []);

  const bind = useDrag(
    ({ movement: [mx], last, active }) => {
      if (!isTouchDevice || menuOpenRef.current || selectionMode) return;

      if (active) {
        if (Math.abs(mx) > 0) swipeMovedRef.current = true;
        const offsetX = Math.max(SWIPE_MAX_X, Math.min(0, mx));
        setSwipeOffset(offsetX);
        setIsSwiping(true);
        // At 70% of the max pull the reply "arms": the badge pops in on the
        // right of the message, the haptic fires and the reply banner appears
        // in the composer — all at once. It stays armed (sticky) until the
        // finger lifts, so pulling back never loses the preview.
        if (!replyArmedRef.current && Math.abs(offsetX) >= SWIPE_ARM_X) {
          replyArmedRef.current = true;
          setReplyArmed(true);
          setReplyBadgeStyle(computeReplyBadgeStyle());
          hapticSuccess();
          // focus: false → banner only; the keyboard must not rise under the
          // moving finger (it is summoned on lift below).
          onReply(message, { focus: false });
        }
      } else if (last) {
        const swiped = swipeMovedRef.current || replyArmedRef.current;
        swipeMovedRef.current = false;
        if (replyArmedRef.current) {
          // Finger up — the reply (already in the composer) is committed; now
          // focus the composer so the soft keyboard opens for the answer.
          onReply(message, { focus: true });
        }
        replyArmedRef.current = false;
        setReplyArmed(false);
        setReplyBadgeStyle(undefined);
        setSwipeOffset(0);
        setIsSwiping(false);
        // Only a real swipe/drag consumes the following click; a plain tap
        // must reach handleRowClick and open the action panel.
        if (swiped) ignoreClickUntilRef.current = performance.now() + 250;
      } else {
        setSwipeOffset(0);
        setIsSwiping(false);
      }
    },
    {
      // NO axis lock: the gesture stays free — a thumb swipe that starts up
      // to 40° off the horizontal (up or down) is recognised from the very
      // first pixels. The bubble itself still moves only horizontally
      // (translateX above): the vertical part of the finger path is ignored
      // visually. touchAction: pan-y keeps vertical scrolling on the message
      // list intact; the direction lock lives in the native listener below.
      filterTaps: true,
      from: () => [0, 0],
      threshold: 5,
    },
  );

  // Native (non-passive) scroll-vs-swipe arbitration. With `touch-action:
  // pan-y` alone, the BROWSER decides the dominant direction at its own slop
  // (~8px), so a swipe that starts slightly diagonal can be stolen as a
  // scroll before the drag even begins. Here the element decides instead:
  // once the finger has moved past SWIPE_LOCK_SLOP px inside the ±40° reply
  // cone, EVERY subsequent touchmove is preventDefault'ed — the browser
  // cannot scroll, the pointer stream never cancels, and the reply swipe
  // plays out even if the thumb keeps drifting vertically mid-gesture.
  // Movements outside the cone are left untouched: they scroll the list.
  useEffect(() => {
    const el = rowInnerRef.current;
    if (!el) return;

    const onTouchStart = (e: TouchEvent) => {
      swipeModeRef.current = null;
      if (selectionModeRef.current) return;
      const t = e.touches[0];
      if (t) swipeAnchorRef.current = { x: t.clientX, y: t.clientY };
    };

    const onTouchMove = (e: TouchEvent) => {
      if (selectionModeRef.current) return;
      if (swipeModeRef.current === "swipe") {
        e.preventDefault();
        return;
      }
      const t = e.touches[0];
      if (!t) return;
      const dx = t.clientX - swipeAnchorRef.current.x;
      const dy = t.clientY - swipeAnchorRef.current.y;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_LOCK_SLOP) return;
      // Inside the cone (|angle from horizontal| ≤ 40°) → commit to the swipe
      // and secure it; outside → stay passive and let the browser scroll.
      if (Math.abs(dy) <= Math.abs(dx) * SWIPE_MAX_ANGLE_TAN) {
        swipeModeRef.current = "swipe";
        e.preventDefault();
      }
    };

    const onTouchEnd = () => {
      swipeModeRef.current = null;
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
    };
  }, []);

  const handleRowPointerDown = useCallback((e: React.PointerEvent) => {
    // Press-and-hold selection is a touch gesture; the desktop entry point is
    // the «Выбрать» item in the right-click action menu.
    if (e.pointerType === "mouse") return;
    if (e.button !== 0) return;
    // While the panel is open or selection mode is active the gesture budget
    // belongs to it — no new long-press timers from the message row.
    if (isSwiping || menuOpenRef.current || selectionMode) return;
    const target = e.target as Element | null;
    if (target?.closest(".msg-action-panel, .msg-reaction-bar, .msg-select-check")) return;

    touchStartPos.current = { x: e.clientX, y: e.clientY };
    const scrollContainer = e.currentTarget.closest(".message-scroll");
    const onScroll = () => clearLongPress();
    scrollContainer?.addEventListener("scroll", onScroll, { passive: true });
    scrollCancelRef.current = () => scrollContainer?.removeEventListener("scroll", onScroll);

    longPressTimer.current = setTimeout(() => {
      clearLongPress();
      longPressTriggeredRef.current = true;
      // A long press selects the message. Suppress the click that follows the
      // release so it does not immediately toggle the freshly selected row,
      // and keep native text selection locked until the finger lifts.
      ignoreClickUntilRef.current = performance.now() + 600;
      setSelectionGestureLocked(true);
      hapticTick(10);
      if (onStartSelection) onStartSelection(message.id);
      else openMenu();
    }, LONG_PRESS_DELAY);
  }, [clearLongPress, isSwiping, message.id, onStartSelection, openMenu, selectionMode]);

  const handleRowPointerMove = useCallback((e: React.PointerEvent) => {
    if (Math.abs(e.clientX - touchStartPos.current.x) > 10 || Math.abs(e.clientY - touchStartPos.current.y) > 10) {
      clearLongPress();
    }
  }, [clearLongPress]);

  const handleRowPointerEnd = useCallback(() => {
    if (longPressTriggeredRef.current) {
      // Release may come well after the 400ms mark; keep the synthetic click
      // suppressed relative to the release, not relative to the timer firing.
      ignoreClickUntilRef.current = performance.now() + 400;
    }
    setSelectionGestureLocked(false);
    clearLongPress();
  }, [clearLongPress]);

  // While the panel is open the rest of the chat stays untouched (no dim/blur);
  // the host row is flagged only for the swipe-back gate, and the panel
  // dismisses on scroll / outside tap / Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const rowEl = rowInnerRef.current;
    const chatEl = rowEl?.closest(".chat-panel");
    const hostEl = rowEl?.closest(".message-row") ?? rowEl?.closest(".notes-pinned-item") ?? null;
    const scroller = rowEl?.closest(".message-scroll");
    chatEl?.classList.add("has-message-menu");
    hostEl?.classList.add("is-menu-host");
    // Lets a second menu close this one instantly before it mounts (see
    // `openMenuClosers`): the exit animation must not race a new panel.
    openMenuClosers.set(message.id, () => dismissMenu());

    const onPointerDown = (e: PointerEvent) => {
      if (actionPanelRef.current?.contains(e.target as Node)) return;
      // The reaction bar is real UI in the same floated group (a sibling of the
      // cloned bubble), and this listener runs in the capture phase — React's
      // own stopPropagation on the bar cannot keep the panel open. Presses on
      // the bar apply a reaction, they do not dismiss.
      if ((e.target as Element | null)?.closest?.(".msg-reaction-bar")) return;
      // If the composer's editing surface was engaged when the panel opened,
      // an outside tap dismisses the panel but must not drop that focus: the
      // tap's default action (blurring the active element on a non-focusable
      // target) would collapse the soft keyboard. Suppress it unless the tap
      // itself landed on an interactive control that wants the focus anyway.
      if (composerEngagedRef.current) {
        const target = e.target as Element | null;
        const interactive = target?.closest?.(
          "input, textarea, select, button, a[href], [contenteditable], [role='button'], label",
        );
        if (!interactive) e.preventDefault();
      }
      // Any click outside dismisses this panel only — it must not also open a
      // new panel on the message that happened to be under that tap.
      suppressRowClickUntil = performance.now() + 350;
      dismissMenu({ animate: true });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Escape belongs to the open panel first: stop it before ChatView's
      // window listener interprets the same key as "leave the chat".
      e.stopPropagation();
      dismissMenu({ animate: true });
    };
    const onScroll = () => {
      // Scrolling takes the message away from the panel (and the row can even
      // be sliced out of the mounted window) — close instantly instead of
      // leaving a group that would fly back to a slot nobody can see. Nothing
      // scrolls programmatically while the menu is open, so every scroll event
      // here is genuinely user-driven.
      dismissMenu();
    };
    chatEl?.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    scroller?.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      openMenuClosers.delete(message.id);
      chatEl?.classList.remove("has-message-menu");
      hostEl?.classList.remove("is-menu-host");
      chatEl?.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      scroller?.removeEventListener("scroll", onScroll);
    };
  }, [menuOpen, dismissMenu, message.id]);

  const getStatusIcon = () => {
    // Telegram's clock while the outbox still owns the message.
    if (message.localStatus === "sending") {
      return <Clock size={11} className="status-clock" aria-label="Отправляется" />;
    }
    if (message.localStatus === "failed") {
      return <span className="status-failed" aria-label="Не отправлено">!</span>;
    }
    // Two states only: one grey tick (not read yet) and two ticks in the accent
    // colour (read). The "delivered to the device" step is deliberately gone —
    // it read as a third, unexplained state.
    if (peerReadAt) return <span className="status-double-check is-read" aria-label="Прочитано">✓✓</span>;
    return <span className="status-check" aria-label="Не прочитано">✓</span>;
  };

  void language;

  // The reaction a pick just applied, floated over the bubble while its chip
  // pops in (Telegram's confirmation cue).
  const [floatingEmoji, setFloatingEmoji] = useState<string | null>(null);
  const floatTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showFloatingEmoji = useCallback((emoji: string) => {
    if (floatTimerRef.current) clearTimeout(floatTimerRef.current);
    setFloatingEmoji(emoji);
    floatTimerRef.current = setTimeout(() => setFloatingEmoji(null), 700);
  }, []);

  // Mobile: one tap anywhere on the row opens the compact action popover.
  // Desktop: a single click does nothing (the menu is on right-click over the
  // message itself, and reply is a double-click on the row's free space).
  // In selection mode the same tap toggles the message's check circle,
  // unless the reader has an active text selection (then it belongs to copying).
  const handleRowClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (performance.now() < ignoreClickUntilRef.current) return;
    if (performance.now() < suppressRowClickUntil) return;
    if (lastDismissAtRef.current > 0 && performance.now() - lastDismissAtRef.current < 300) return;
    const target = event.target as Element | null;
    if (target?.closest(ROW_CLICK_IGNORE_SELECTOR)) return;
    if (selectionMode) {
      if (window.getSelection?.()?.toString()) return;
      onToggleSelect?.(message.id);
      return;
    }
    if (isTouchDevice === false) return;
    if (message.is_deleted || message.deleting) return;
    openMenu();
  }, [isTouchDevice, message.deleting, message.id, message.is_deleted, onToggleSelect, openMenu, selectionMode]);

  const handleRowContextMenu = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element | null;
    if (target?.closest("input, textarea, [contenteditable='true']")) return;
    // The long press that enters selection must not also raise the native
    // text-selection callout/noise; a later, deliberate long press on the
    // already-selected text still gets it.
    if (selectionGestureLocked) {
      event.preventDefault();
      return;
    }
    if (selectionMode) {
      // On an already-selected bubble the native text-selection menu is the
      // point (copy the highlighted part); elsewhere don't open the browser
      // context menu over the selection toolbar.
      if (isSelected && target?.closest(".message-bubble")) return;
      event.preventDefault();
      if (!isSelected) onToggleSelect?.(message.id);
      return;
    }
    if (target?.closest("a[href]")) return;
    event.preventDefault();
    // Desktop opens the action menu only when right-clicking the message
    // itself, never on the empty horizontal part of the row.
    if (!isTouchDevice && !target?.closest(".message-bubble")) return;
    openMenu();
  }, [isSelected, isTouchDevice, message.id, onToggleSelect, openMenu, selectionGestureLocked, selectionMode]);

  // Desktop reply: double-click the message row's free space (left of an
  // incoming bubble, right of an own one) — the mouse counterpart of the
  // mobile swipe-to-reply. The bubble itself is left alone so double-clicking
  // text keeps its native word selection. Mobile keeps using the swipe.
  const handleRowDoubleClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (isTouchDevice || selectionMode) return;
    const target = event.target as Element | null;
    if (target?.closest(".message-bubble, button, a, input, textarea, select, [contenteditable='true'], .msg-action-panel")) return;
    if (message.is_deleted || message.deleting) return;
    event.preventDefault();
    onReply(message);
  }, [isTouchDevice, message, onReply, selectionMode]);

  useEffect(() => {
    if (selectionMode) dismissMenu();
  }, [selectionMode, dismissMenu]);

  useEffect(() => () => {
    if (floatTimerRef.current) clearTimeout(floatTimerRef.current);
    if (menuCloseTimerRef.current !== null) clearTimeout(menuCloseTimerRef.current);
    clearLongPress();
  }, [clearLongPress]);

  useEffect(() => {
    if (!failedMenuOpen) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest(".message-failed")) return;
      setFailedMenuOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [failedMenuOpen]);

  // The delete exit: the bubble crumbles and the row collapses while the store
  // holds it in the list (see `core/deleteAnimation`). The row is dropped by the
  // store when the exit ends, so there is nothing to clean up here.
  const deleting = Boolean(message.deleting);
  useEffect(() => {
    if (!deleting) return;
    const bubble = messageBubbleRef.current;
    const row = bubble?.closest<HTMLElement>(".message-item");
    if (!bubble || !row) return;
    runDeleteExit({ row, bubble, seed: message.id });
  }, [deleting, message.id]);

  // The long-press panel applies a reaction and closes: the chip under the
  // message is the result, so the panel has nothing left to say.
  const handlePickReaction = useCallback((emoji: string) => {
    dismissMenu();
    onToggleReaction?.(message.id, emoji);
    showFloatingEmoji(emoji);
  }, [dismissMenu, message.id, onToggleReaction, showFloatingEmoji]);

  const hasVisualAttachments = message.attachments?.some(
    (attachment) => attachment.type === "image" || attachment.type === "video",
  ) ?? false;
  // A single voice note is its own bubble shape: the player needs a stable
  // width, and the inline time/status must not try to overlap it.
  const voiceAttachment = !quotedMessage && message.attachments?.length === 1 ? message.attachments[0] : null;
  const isVoiceBubble = Boolean(voiceAttachment && isVoiceAttachment(voiceAttachment));

  const isMediaBubble = !quotedMessage
    && message.localStatus !== "failed"
    && hasVisualAttachments
    && message.attachments?.every((attachment) => attachment.type === "image" || attachment.type === "video");

  // A shared post (__SHARE__) renders a full-height card instead of text: line
  // measurement does not apply, and the card reserves its own meta space, so
  // skip the whole inline-meta path for it.
  const isShareMessage = message.type === "share" || (message.content?.startsWith("__SHARE__") ?? false);
  const forwardRaw = message.payload?.forward_from;
  const forwardFrom = forwardRaw && typeof forwardRaw === "object"
    ? forwardRaw as { id?: string; username?: string; first_name?: string; is_bot?: boolean }
    : null;
  const forwardSenderHidden = message.payload?.forward_sender_hidden === true;
  const botMarkup = replyMarkupOf(message);
  const inlineKeyboard = botMarkup?.inline_keyboard ?? null;
  const hasInlineKeyboard = Boolean(inlineKeyboard && inlineKeyboard.length > 0);
  const canUseInlineMeta = !isVoiceBubble
    && !isMediaBubble
    && !isShareMessage
    && !hasInlineKeyboard
    && !message.attachments?.length
    && message.localStatus !== "failed";

  // Telegram Web's layout trick, with zero DOM reads: the timestamp/status pill
  // is rendered TWICE — once invisible, inline at the end of the text, where
  // the browser's own line breaking reserves exactly its width; and once
  // visible, absolutely positioned at the bubble's bottom-right. The text can
  // never run under the pill, and nothing is measured: no forced reflow
  // (`offsetWidth`), no Range.getClientRects, no per-bubble ResizeObserver and
  // no second layout pass after mount.
  const metaChildren = (
    <>
      {/* Telegram's media-unread dot: an incoming voice note nobody has
          listened to yet. It disappears on the first playback. */}
      {voiceUnheard && (
        <span
          className="message-unheard-dot"
          role="img"
          aria-label={isMine ? "Собеседник ещё не прослушал" : "Не прослушано"}
        />
      )}
      <span className="message-time">{formatTime(message.sent_at)}</span>
      {message.is_edited && <span className="edited-label">изм.</span>}
      {isMine && (
        <span className="message-status">{getStatusIcon()}</span>
      )}
    </>
  );

  // The floated action layer renders into the same chat surface the blur
  // lives on; both refs are guaranteed set by the time a user gesture opens
  // the menu (the bubble has already been committed to the DOM).
  const chatPanelEl = menuOpen ? (rowInnerRef.current?.closest(".chat-panel") as HTMLElement | null) ?? null : null;
  const hostBubbleEl = menuOpen ? messageBubbleRef.current : null;

  // use-gesture's binder returns React pointer props; compose them with our
  // long-press handlers instead of letting either spread overwrite the other.
  const gestureHandlers = bind();

  if (message.is_deleted) {
    // Deleted messages never reach the list (the store drops them and the
    // server only returns them to delta sync as contentless tombstones), so
    // there is nothing to render — a «Сообщение удалено» plate would be a
    // trace of something the reader asked to erase.
    return null;
  }

  return (
    // Row-level tap/context handlers: the row is a gesture surface, not a
    // button (message content itself stays non-interactive text).
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      className={`bubble-row${isMine ? " is-mine" : ""}${isConsecutive ? " is-consecutive" : ""}${deleting ? " is-deleting" : ""}${selectionMode ? " is-selecting" : ""}${isSelected ? " is-selected" : ""}`}
      onClick={handleRowClick}
      onContextMenu={handleRowContextMenu}
      onDoubleClick={handleRowDoubleClick}
    >
      {selectionMode && (
        <button
          type="button"
          className={`msg-select-check${isSelected ? " is-selected" : ""}`}
          role="checkbox"
          aria-checked={isSelected}
          aria-label={isSelected ? "Снять выбор с сообщения" : "Выбрать сообщение"}
          onClick={(event) => {
            event.stopPropagation();
            hapticTick(6);
            onToggleSelect?.(message.id);
          }}
        >
          {isSelected && <Check size={14} strokeWidth={3} aria-hidden="true" />}
        </button>
      )}
      <div
        ref={rowInnerRef}
        className={`bubble-row-inner${isSwiping ? " is-swiping" : ""}`}
        {...gestureHandlers}
        onPointerDown={(event) => {
          gestureHandlers.onPointerDown?.(event);
          handleRowPointerDown(event);
        }}
        onPointerMove={(event) => {
          gestureHandlers.onPointerMove?.(event);
          handleRowPointerMove(event);
        }}
        onPointerUp={(event) => {
          gestureHandlers.onPointerUp?.(event);
          handleRowPointerEnd();
        }}
        onPointerCancel={(event) => {
          gestureHandlers.onPointerCancel?.(event);
          handleRowPointerEnd();
        }}
        onPointerLeave={(event) => {
          gestureHandlers.onPointerLeave?.(event);
          handleRowPointerEnd();
        }}
        style={{ transform: selectionMode ? undefined : `translateX(${swipeOffset}px)`, touchAction: selectionMode ? "auto" : "pan-y" }}
      >
        {/* Reply badge — straddles the message's right edge (half on the bubble,
            half sticking out) when the swipe reaches 70% of its travel
            (armed); pulses subtly and stays until the finger lifts. */}
        {replyArmed && (
          <div className="swipe-reply-indicator" style={replyBadgeStyle}>
            <Reply size={18} />
          </div>
        )}

        {/* The message bubble. On touch a tap opens the action popover; on
            desktop it opens on right-click over the bubble. The bubble itself
            never moves or disappears. */}
        <div
          ref={messageBubbleRef}
          className={`message-bubble${isMine ? " is-mine" : ""}${isVoiceBubble ? " is-voice-bubble" : ""}${isPinned ? " is-pinned" : ""}${message.localStatus === "failed" ? " is-stuck" : ""}${isMediaBubble ? " is-media-bubble" : ""}${isMediaBubble && (message.attachments?.length ?? 0) > 1 ? " is-media-album" : ""}${isMediaBubble && message.content.trim() ? " has-caption" : ""}${isShareMessage ? " is-share-bubble" : ""}${hasInlineKeyboard ? " has-inline-keyboard" : ""}${isSelected ? " is-selected" : ""}${selectionGestureLocked ? " is-select-locked" : ""}`}
          data-message-id={message.id}
        >
          {quotedMessage && (() => {
            const quoteContent = (
              <>
                <CornerDownRight size={12} />
                <span className="quoted-author">
                  {quotedMessage.sender_user_id === message.sender_user_id ? "Вы" : "Собеседник"}
                </span>
                <span className="quoted-text">
                  {quotedMessage.attachments?.some((attachment) => isVoiceAttachment(attachment))
                    ? "Голосовое сообщение"
                    : messengerPlainPreview(quotedMessage.content)}
                </span>
              </>
            );

            if (!onJumpToMessage) {
              return <div className="quoted-message">{quoteContent}</div>;
            }

            return (
              <button
                type="button"
                className="quoted-message is-clickable"
                onClick={() => onJumpToMessage(quotedMessage.id)}
                title="Перейти к сообщению"
                aria-label="Перейти к сообщению"
              >
                {quoteContent}
              </button>
            );
          })()}

          {(forwardFrom || forwardSenderHidden) && (
            <div className="message-forward-header">
              <span>Переслано от</span>
              {forwardFrom?.username ? (
                <>
                  {" "}
                  <a
                    href={forwardFrom.id ? `/profile/${forwardFrom.id}` : `/profile/${forwardFrom.username}`}
                    className="message-forward-username"
                    onClick={(event) => {
                      event.stopPropagation();
                      if (forwardFrom.id && onOpenProfile) {
                        event.preventDefault();
                        onOpenProfile(forwardFrom.id);
                      }
                    }}
                  >
                    @{forwardFrom.username}
                  </a>
                </>
              ) : forwardFrom?.first_name ? (
                <>
                  {" "}
                  <span className="message-forward-name">{forwardFrom.first_name}</span>
                </>
              ) : null}
            </div>
          )}

          <MessageContentBoundary>
            <MessageContent
              content={message.content}
              payload={message.payload}
              attachments={message.attachments}
              hasQuotedMessage={Boolean(quotedMessage)}
              isMine={isMine}
              onVoiceListen={onVoiceListen}
              onBotCommand={onBotCommand}
              trailingMeta={canUseInlineMeta ? (
                <span className="message-meta-reserve" aria-hidden="true">
                  {metaChildren}
                </span>
              ) : undefined}
            />
          </MessageContentBoundary>

          {message.localStatus === "failed" && (
            <div className="message-failed">
              <button
                type="button"
                className="message-failed-dot"
                aria-label="Сообщение не отправлено"
                aria-haspopup="menu"
                aria-expanded={failedMenuOpen}
                onClick={(event) => {
                  event.stopPropagation();
                  setFailedMenuOpen((open) => !open);
                }}
              >
                !
              </button>
              {failedMenuOpen && (
                <div className="message-failed-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={(event) => {
                      event.stopPropagation();
                      setFailedMenuOpen(false);
                      onRetry(message);
                    }}
                  >
                    <RefreshCw size={13} />
                    Повторить
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="is-destructive"
                    onClick={(event) => {
                      event.stopPropagation();
                      setFailedMenuOpen(false);
                      onDelete(message.id);
                    }}
                  >
                    <Trash2 size={13} />
                    Удалить
                  </button>
                </div>
              )}
            </div>
          )}

          {inlineKeyboard && inlineKeyboard.length > 0 && (
            <div className="msg-inline-keyboard" role="group" aria-label="Кнопки бота">
              {inlineKeyboard.map((row, rowIndex) => (
                <div key={rowIndex} className="msg-inline-keyboard-row">
                  {row.map((button, buttonIndex) => {
                    const className = "msg-inline-keyboard-button";
                    const switchQuery = button.switch_inline_query_current_chat !== undefined
                      ? button.switch_inline_query_current_chat
                      : button.switch_inline_query;
                    if (switchQuery !== undefined) {
                      return (
                        <button
                          key={`${rowIndex}-${buttonIndex}`}
                          type="button"
                          className={className}
                          onClick={(event) => {
                            event.stopPropagation();
                            onBotSwitchInline?.(message.sender_username || "", switchQuery);
                          }}
                        >
                          {button.text}
                        </button>
                      );
                    }
                    if (button.url) {
                      return (
                        <a
                          key={`${rowIndex}-${buttonIndex}`}
                          className={className}
                          href={button.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(event) => event.stopPropagation()}
                        >
                          {button.text}
                          <ExternalLink size={11} className="msg-inline-keyboard-external" aria-hidden="true" />
                        </a>
                      );
                    }
                    return (
                      <button
                        key={`${rowIndex}-${buttonIndex}`}
                        type="button"
                        className={className}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (button.callback_data) onBotCallback?.(message.id, button.callback_data);
                        }}
                      >
                        {button.text}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}

          <div className="message-meta">{metaChildren}</div>

          {floatingEmoji && (
            <span className="reaction-float" key={floatingEmoji} aria-hidden="true">
              {floatingEmoji}
            </span>
          )}

          {notesControls && (message.notesFolder || (message.notesTags?.length ?? 0) > 0) && (
            <div className="notes-bubble-chips">
              {message.notesFolder && (
                <button
                  type="button"
                  className="notes-chip notes-folder-chip"
                  onClick={() => onNotesOrganize?.(message)}
                  title="Папка — нажми, чтобы изменить"
                >
                  <Folder size={10} />
                  <span>{message.notesFolder}</span>
                </button>
              )}
              {message.notesTags?.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className="notes-chip notes-tag-chip"
                  onClick={() => onNotesOrganize?.(message)}
                  title="Тег — нажми, чтобы изменить"
                >
                  <Tag size={10} />
                  <span>{tag}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {message.reactions && message.reactions.length > 0 && onToggleReaction && (
          <ReactionChips
            chips={message.reactions}
            viewerId={viewerId}
            onToggle={(emoji) => onToggleReaction(message.id, emoji)}
          />
        )}

        {/* Notes quick pin — sibling of the bubble so media bubbles' overflow
            cannot clip it; notes are a self-chat, so the bubble always sits at
            the row's right edge and the button lands on its corner. */}
        {notesControls && (
          <button
            type="button"
            className={`notes-quick-pin${message.notesPinned ? " is-pinned" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              onTogglePin(message.id);
            }}
            aria-label={message.notesPinned ? "Открепить заметку" : "Закрепить заметку"}
            title={message.notesPinned ? "Открепить заметку" : "Закрепить заметку"}
          >
            {message.notesPinned ? <PinOff size={13} /> : <Pin size={13} />}
          </button>
        )}
      </div>

      {/* Anchored action popover: the reaction bar above the bubble and the
          action panel below/over it, floating above the dimmed chat. The
          message itself stays exactly where it is. */}
      {chatPanelEl && hostBubbleEl && createPortal(
        <MessageActionOverlay
          hostEl={hostBubbleEl}
          portalEl={chatPanelEl}
          isMine={isMine}
          closing={menuClosing}
          topSlot={onToggleReaction ? (
            <ReactionBar
              chips={message.reactions ?? []}
              viewerId={viewerId}
              onPick={handlePickReaction}
              closing={menuClosing}
            />
          ) : undefined}
        >
          <motion.div
            ref={actionPanelRef}
            className={`msg-action-panel${menuClosing ? " is-closing" : ""}`}
            role="menu"
            tabIndex={-1}
            initial={MENU_PANEL_ENTER}
            animate={menuClosing ? MENU_PANEL_EXIT : MENU_PANEL_REST}
            transition={reduceMotion
              ? { duration: 0 }
              : menuClosing ? MENU_PANEL_EXIT_TRANSITION : springFor("snappy", reduceMotion)}
            onDoubleClick={(e) => e.stopPropagation()}
            // One tactile cue for every action in the panel (Telegram ticks on the
            // menu item, not on the menu itself).
            onClickCapture={() => hapticTick(8)}
          >
            <button type="button" role="menuitem" className="msg-action-item" onClick={() => { dismissMenu({ animate: true }); onReply(message); }}>
              <Reply size={15} /><span>Ответить</span>
            </button>
            {onForward && (
              <button type="button" role="menuitem" className="msg-action-item" onClick={() => { dismissMenu({ animate: true }); onForward(message.id); }}>
                <Forward size={15} /><span>Переслать</span>
              </button>
            )}
            <button type="button" role="menuitem" className="msg-action-item" onClick={() => { dismissMenu({ animate: true }); onCopy(message.content); }}>
              <Copy size={15} /><span>Копировать</span>
            </button>
            {!isTouchDevice && onStartSelection && (
              <button type="button" role="menuitem" className="msg-action-item" onClick={() => { dismissMenu({ animate: true }); onStartSelection(message.id); }}>
                <SquareCheck size={15} /><span>Выбрать</span>
              </button>
            )}
            <div className="msg-action-sep" role="separator" />
            {isMine && !message.is_deleted && (
              <>
                <button type="button" role="menuitem" className="msg-action-item" onClick={() => { dismissMenu({ animate: true }); onEdit(message.id, message.content); }}>
                  <Pencil size={15} /><span>Редактировать</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="msg-action-item msg-action-item-danger"
                  onClick={() => {
                    // The panel leaves first, then the question appears — the
                    // confirm never pops on top of a menu that is still there.
                    dismissMenu({ animate: true });
                    window.setTimeout(() => setConfirmDeleteOpen(true), prefersReducedMotion() ? 0 : MENU_EXIT_MS);
                  }}
                >
                  <Trash2 size={15} /><span>Удалить</span>
                </button>
                <div className="msg-action-sep" role="separator" />
              </>
            )}
            <button type="button" role="menuitem" className="msg-action-item" onClick={() => { dismissMenu({ animate: true }); onTogglePin(message.id); }}>
              {isPinned ? <PinOff size={15} /> : <Pin size={15} />}
              <span>{isPinned ? "Открепить" : "Закрепить"}</span>
            </button>
            {notesControls && (
              <>
                <div className="msg-action-sep" role="separator" />
                <button type="button" role="menuitem" className="msg-action-item" onClick={() => { dismissMenu({ animate: true }); onNotesOrganize?.(message); }}>
                  <Tags size={15} /><span>Папка и теги…</span>
                </button>
              </>
            )}
            {/* When the interlocutor read this message — an informational row,
                separate from the actions, with the exact time. */}
            {isMine && peerReadAt && (
              <>
                <div className="msg-action-sep" role="separator" />
                <div className="msg-action-item msg-action-item-read" aria-disabled="true">
                  <CheckCheck size={15} /><span>Прочитано: {formatReadAt(peerReadAt)}</span>
                </div>
              </>
            )}
          </motion.div>
        </MessageActionOverlay>,
        chatPanelEl,
      )}

      {/* One line, two buttons — nothing else. Focus starts on «Отмена»: the
          action that erases must be chosen on purpose. `aria-describedby` is
          cleared because the question is the whole content (Radix would
          otherwise warn about a missing description). */}
      <AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <AlertDialogContent
          aria-describedby={undefined}
          className="z-[150] w-auto min-w-[240px] max-w-[320px] gap-4 rounded-2xl p-5"
          // The message starts crumbling the moment «Удалить» is pressed, so the
          // dialog must not sit on top of it: the surface is gone in a blink
          // (1ms) and the veil is light, enough to focus without drowning the
          // animation behind it.
          overlayClassName="z-[149] bg-black/20"
          style={{ animationDuration: "1ms" }}
        >
          <AlertDialogTitle className="text-center text-[15px] font-semibold leading-5">
            Вы хотите удалить это сообщение?
          </AlertDialogTitle>
          <AlertDialogFooter className="flex-row justify-center gap-2 sm:space-x-0">
            <AlertDialogAction
              className="rounded-full bg-destructive px-4 text-destructive-foreground hover:bg-destructive/90"
              onClick={() => onDelete(message.id)}
            >
              Удалить
            </AlertDialogAction>
            <AlertDialogCancel className="mt-0 rounded-full">
              Отмена
            </AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
});
