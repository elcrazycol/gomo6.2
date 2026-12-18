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
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { Clock, PackagePlus, Plus, Smile, X } from "lucide-react";

import { useEmojiData, type EmojiData, type EmojiPackData } from "@/contexts/EmojiDataContext";
import { getMobileKeyboardState, isEditableElement } from "@/lib/mobileKeyboard";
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

interface EmojiPanelProps {
  /** A custom emoji was picked. The panel records it in recents itself. */
  onEmojiSelect: (data: PickedCustomEmoji) => void;
  /** Enables the standard Unicode tab (and a text insertion callback). */
  onUnicodeEmojiSelect?: (emoji: string) => void;
  /** Close the panel right after a pick (one-shot pickers). */
  closeOnSelect?: boolean;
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
}

const TILE_CLASS =
  "grid aspect-square w-full place-items-center rounded-xl p-1 transition-colors duration-100 hover:bg-muted/60 active:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50";

const EmojiTile = memo(function EmojiTile({
  item,
  onPick,
}: {
  item: EmojiGridItem;
  onPick: (item: EmojiGridItem) => void;
}) {
  return (
    <button
      type="button"
      title={item.title}
      aria-label={item.name || item.title}
      onClick={() => onPick(item)}
      className={TILE_CLASS}
    >
      {item.kind === "unicode" ? (
        <span aria-hidden="true" className="select-none text-[26px] leading-none">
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
}: {
  items: EmojiGridItem[];
  onPick: (item: EmojiGridItem) => void;
}) {
  return (
    <div className="grid grid-cols-8 gap-0.5">
      {items.map((item) => (
        <EmojiTile key={item.key} item={item} onPick={onPick} />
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

export const EmojiPanel = ({
  onEmojiSelect,
  onUnicodeEmojiSelect,
  closeOnSelect = false,
  children,
  triggerRef,
  triggerClassName,
  triggerAriaLabel,
  title = "Эмодзи",
  onRestoreFocus,
}: EmojiPanelProps) => {
  const { subscribedPacks, ownedPacks, isLoading = false } = useEmojiData();
  const unicodeEnabled = Boolean(onUnicodeEmojiSelect);

  const [open, setOpen] = useState(false);
  const [geometry, setGeometry] = useState({ width: 0, height: 0 });
  const [recent, setRecent] = useState<RecentEmoji[]>(() => getRecentEmojis());
  const [activeTabId, setActiveTabId] = useState<string>("recent");
  const [activeUnicodeCategory, setActiveUnicodeCategory] = useState<string>(
    () => UNICODE_EMOJIS[0]?.id ?? "smileys",
  );

  const panelRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const restoreTargetRef = useRef<HTMLElement | null>(null);
  const hadFocusRef = useRef(false);
  // Captured on pointerdown BEFORE any browser default focus change: some
  // touch browsers blur the editor on tap, which would otherwise hide the
  // fact that the keyboard belonged to it and break "keyboard comes back".
  const pendingFocusRef = useRef<HTMLElement | null>(null);

  // Keep the latest callbacks in refs so the pick handler and tile props stay
  // referentially stable for the whole lifetime of the panel.
  const callbacksRef = useRef({ onEmojiSelect, onUnicodeEmojiSelect, onRestoreFocus, closeOnSelect });
  callbacksRef.current = { onEmojiSelect, onUnicodeEmojiSelect, onRestoreFocus, closeOnSelect };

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

  const closePanel = useCallback((restoreFocus = true) => {
    setOpen(false);
    const target = restoreTargetRef.current;
    const hadFocus = hadFocusRef.current;
    restoreTargetRef.current = null;
    hadFocusRef.current = false;
    if (!restoreFocus || !hadFocus || !target) return;
    // Calling focus synchronously brings the keyboard back in the same spot
    // before the overlay disappears.
    if (target.isConnected) {
      const handled = callbacksRef.current.onRestoreFocus?.(target);
      if (!handled && typeof target.focus === "function") {
        target.focus({ preventScroll: true });
      }
    }
  }, []);

  const openPanel = useCallback(() => {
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

    // Snapshot the full screen BEFORE the keyboard starts closing: the panel
    // keeps this fixed box while the OS keyboard animates away, so the
    // overlay and its sheet never resize or jump.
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
    setOpen(true);

    // Dismiss the software keyboard AFTER taking the geometry snapshot.
    if (restoreTarget) restoreTarget.blur();
  }, [availablePacks, unicodeEnabled]);

  const handleTriggerClick = useCallback(() => {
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

  // Unmounting (e.g. route change) must release the saved focus target.
  useEffect(
    () => () => {
      restoreTargetRef.current = null;
      pendingFocusRef.current = null;
      hadFocusRef.current = false;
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
        <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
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

  const panelOverlay = open
    ? createPortal(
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
              className="emoji-panel-sheet-in pointer-events-auto flex h-[75%] max-h-[620px] min-h-[240px] w-full flex-col overflow-hidden rounded-t-2xl border-t border-border/60 bg-background shadow-2xl outline-none sm:h-[600px] sm:max-h-full sm:w-[420px] sm:rounded-2xl sm:border"
            >
              <div className="flex shrink-0 items-center gap-2 border-b border-border/50 px-3 py-2">
                <h2 className="truncate text-sm font-semibold">{title}</h2>
                <div className="flex-1" />
                <button
                  type="button"
                  title="Закрыть"
                  aria-label="Закрыть"
                  onClick={() => closePanel()}
                  className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-muted-foreground transition-colors duration-100 hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <X className="h-[18px] w-[18px]" strokeWidth={1.8} />
                </button>
              </div>

              <div className="flex shrink-0 items-center gap-1 border-b border-border/50 pr-1.5">
                <div
                  role="tablist"
                  aria-label="Эмодзи"
                  data-emoji-panel-scroll
                  className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-2 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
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
                          "grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                          active
                            ? "bg-primary/15 text-primary ring-1 ring-inset ring-primary/25"
                            : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                        )}
                      >
                        {tab.kind === "recent" ? (
                          <Clock className="h-[18px] w-[18px]" strokeWidth={1.8} />
                        ) : tab.kind === "unicode" ? (
                          <Smile className="h-[18px] w-[18px]" strokeWidth={1.8} />
                        ) : tab.pack.icon_url ? (
                          <img
                            src={storageUrl("emojis", tab.pack.icon_url) || ""}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            draggable={false}
                            className="h-6 w-6 select-none object-contain"
                          />
                        ) : (
                          <span className="text-sm font-semibold">{tab.pack.name.charAt(0)}</span>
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
                  className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-muted-foreground transition-colors duration-100 hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <Plus className="h-[18px] w-[18px]" strokeWidth={1.8} />
                </Link>
              </div>

              {showUnicodeCategories && (
                <div
                  role="tablist"
                  aria-label="Категории эмодзи"
                  data-emoji-panel-scroll
                  className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border/40 px-2 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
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
                          "shrink-0 rounded-full px-2.5 py-1 text-xs font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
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

              {activeTab && (
                <div className="flex shrink-0 items-baseline justify-between gap-2 px-3 pb-1 pt-2.5">
                  <h3 className="truncate text-base font-medium leading-tight text-muted-foreground">
                    {captionTitle}
                  </h3>
                  <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/70">
                    {activeItems.length}
                  </span>
                </div>
              )}

              <div
                ref={scrollRef}
                data-emoji-panel-scroll
                data-testid="emoji-panel-scroll"
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 [scrollbar-width:thin]"
              >
                {emptyState ?? (
                  <EmojiGrid items={activeItems} onPick={handlePick} />
                )}
              </div>
            </div>
          </div>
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
    </>
  );
};

export default EmojiPanel;
