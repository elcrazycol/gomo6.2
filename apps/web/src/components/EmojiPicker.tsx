import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useEmojiData, EmojiData, EmojiPackData } from '@/contexts/EmojiDataContext';
import { storageUrl } from '@/utils/storage';
import { Button } from '@/components/ui/button';
import { Smile, Clock, Plus, PackagePlus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useMobileKeyboard } from '@/hooks/useMobileKeyboard';
import {
  getRecentEmojis,
  addRecentEmoji,
  subscribeRecentEmojis,
  RecentEmoji,
} from '@/lib/recentEmojis';

interface EmojiPickerProps {
  onEmojiSelect: (data: { emojiId: string; packId: string; url: string; name: string }) => void;
  children?: React.ReactNode;
  triggerRef?: React.RefObject<HTMLElement>;
  /** Close the panel right after picking an emoji (e.g. one-shot pickers). */
  closeOnSelect?: boolean;
  /**
   * Mobile keyboard-replacement mode (touch only): the trigger swaps the soft
   * keyboard for this panel — the panel is sized to the exact keyboard height
   * and slides in with the same ease as the native keyboard. Visibility is
   * controlled by the parent via swapOpen / swapHeight / onSwapToggle /
   * onSwapClose (see useEmojiKeyboardSwap). Desktop keeps the normal popover.
   */
  keyboardSwap?: boolean;
  /** Controlled open state (keyboardSwap mode). */
  swapOpen?: boolean;
  /** Panel height in px — the captured keyboard height (keyboardSwap mode). */
  swapHeight?: number;
  /** Fixed top edge (px from the viewport top) of the keyboard/sheet slot. */
  swapAnchorTop?: number;
  /**
   * True when the panel replaced an OPEN keyboard. In that case it appears
   * directly in the keyboard's slot (the OS keyboard uncovers it) instead of
   * playing its own slide animation.
   */
  swapHandover?: boolean;
  /** Closing because the keyboard is returning: stay in the slot, get covered. */
  swapClosingToKeyboard?: boolean;
  /** Trigger toggled while in keyboardSwap mode. */
  onSwapToggle?: () => void;
  /** Close requested without returning the keyboard (outside tap / Escape). */
  onSwapClose?: () => void;
  /** Extra classes for the trigger wrapper (styling the anchor, not the panel). */
  triggerClassName?: string;
  /** Accessible name for the trigger wrapper (it has role="button"). */
  triggerAriaLabel?: string;
}

const TILE_CLASS =
  'grid aspect-square w-full place-items-center rounded-xl p-1 transition-colors duration-100 hover:bg-muted/60 active:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50';

const EmojiTile = memo(function EmojiTile({
  url,
  name,
  title,
  onClick,
}: {
  url: string;
  name: string;
  title: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className={TILE_CLASS} onClick={onClick} title={title} aria-label={name || title}>
      <img
        src={url}
        alt={name}
        loading="lazy"
        decoding="async"
        draggable={false}
        className="pointer-events-none h-full w-full select-none object-contain"
      />
    </button>
  );
});

const EmojiGrid = memo(function EmojiGrid({
  emojis,
  onPick,
}: {
  emojis: Array<{ key: string; url: string; name: string; title: string }>;
  onPick: (key: string) => void;
}) {
  return (
    <div className="grid grid-cols-8 gap-0.5">
      {emojis.map((emoji) => (
        <EmojiTile
          key={emoji.key}
          url={emoji.url}
          name={emoji.name}
          title={emoji.title}
          onClick={() => onPick(emoji.key)}
        />
      ))}
    </div>
  );
});

type PickerTab =
  | { id: 'recent'; kind: 'recent'; title: string; count: number }
  | { id: string; kind: 'pack'; title: string; count: number; pack: EmojiPackData };

/**
 * Telegram-style emoji panel shared by every picker surface:
 *
 *  • header — horizontal pack tabs (history clock + one icon per pack) and a
 *    pinned catalog shortcut; tapping a tab switches instantly, no scroll-spy
 *    work and no stacked all-packs DOM;
 *  • body — a quiet pack-name caption and an 8-column grid showing ONLY the
 *    active pack. Picking an emoji from a large pack never mounts every other
 *    pack's images, which keeps opening/scrolling the keypad lightweight;
 *  • mobile touch — the trigger swaps the soft keyboard for a bottom sheet sized
 *    to the captured keyboard height (keyboardSwap mode, see
 *    useEmojiKeyboardSwap); desktop keeps an anchored popover.
 */
export const EmojiPicker = ({
  onEmojiSelect,
  children,
  triggerRef,
  closeOnSelect = false,
  keyboardSwap = false,
  swapOpen = false,
  swapHeight = 0,
  swapAnchorTop = 0,
  swapHandover = false,
  swapClosingToKeyboard = false,
  onSwapToggle,
  onSwapClose,
  triggerClassName,
  triggerAriaLabel,
}: EmojiPickerProps) => {
  const { subscribedPacks, ownedPacks, isLoading } = useEmojiData();
  const { isTouch } = useMobileKeyboard();
  const keyboardMode = keyboardSwap === true && isTouch;
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const [isMobileSheet, setIsMobileSheet] = useState(false);
  // Keep the keyboard-swap panel mounted through its exit animation after the
  // parent flips swapOpen off so it slides down like the keyboard instead of
  // popping. This must be a RENDER-PHASE adjustment (see below): firing it from
  // an effect would unmount the panel for a frame and re-mount it to play the
  // animation — the visible "panel flies up then slides down" pop on close.
  const [swapClosing, setSwapClosing] = useState(false);
  const swapCloseTimer = useRef<number | null>(null);
  const prevSwapOpen = useRef(swapOpen);
  const panelRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const [recent, setRecent] = useState<RecentEmoji[]>(() => getRecentEmojis());
  // The messenger picker inserts custom emoji nodes only; Unicode picks from
  // the overlay panel share the history store but are skipped here.
  const recentCustom = useMemo(
    () => recent.filter((emoji) => emoji.kind !== 'unicode'),
    [recent],
  );
  const [activeTabId, setActiveTabId] = useState('');

  // Keep open pickers in sync when another one records an emoji.
  useEffect(() => subscribeRecentEmojis(() => setRecent(getRecentEmojis())), []);

  if (keyboardMode && !swapOpen && prevSwapOpen.current && !swapClosing) {
    setSwapClosing(true);
  }

  useEffect(() => {
    if (!keyboardMode) return;
    const wasOpen = prevSwapOpen.current;
    prevSwapOpen.current = swapOpen;
    if (swapOpen) {
      if (swapCloseTimer.current !== null) {
        clearTimeout(swapCloseTimer.current);
        swapCloseTimer.current = null;
      }
      setSwapClosing(false);
      if (!wasOpen) {
        // Fresh open: always land on the top of the active tab.
        const el = scrollRef.current;
        if (el && typeof el.scrollTo === 'function') el.scrollTo({ top: 0 });
      }
      return;
    }
    if (wasOpen && swapCloseTimer.current === null) {
      // Handover closes have no slide animation (they wait underneath the
      // rising keyboard); keep them mounted a little longer so a slow keyboard
      // animation can never uncover a gap while the layout is still settling.
      const unmountDelay = swapClosingToKeyboard ? 520 : 300;
      swapCloseTimer.current = window.setTimeout(() => {
        setSwapClosing(false);
        swapCloseTimer.current = null;
      }, unmountDelay);
    }
    return () => {
      if (swapCloseTimer.current !== null) {
        clearTimeout(swapCloseTimer.current);
        swapCloseTimer.current = null;
      }
    };
  }, [keyboardMode, swapOpen, swapClosingToKeyboard]);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)');
    const update = () => setIsMobileSheet(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const updatePosition = useCallback(() => {
    if (isMobileSheet || !triggerRef?.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const panelWidth = Math.min(360, window.innerWidth - 16);
    const buttonCenter = rect.left + rect.width / 2;
    let panelLeft = buttonCenter - panelWidth / 2;
    panelLeft = Math.max(8, Math.min(panelLeft, window.innerWidth - panelWidth - 8));

    const panelHeight = panelRef.current?.offsetHeight || 460;
    let top = rect.top - panelHeight - 8;
    if (top < 8) {
      top = rect.bottom + 8;
      if (top + panelHeight > window.innerHeight - 8) {
        top = Math.max(8, window.innerHeight - panelHeight - 8);
      }
    }
    top = Math.max(8, Math.min(top, window.innerHeight - panelHeight - 8));

    setPosition({ top, left: panelLeft });
  }, [triggerRef, isMobileSheet]);

  useEffect(() => {
    if (!keyboardMode && open && triggerRef?.current) {
      requestAnimationFrame(updatePosition);
    }
  }, [open, keyboardMode, triggerRef, updatePosition]);

  useEffect(() => {
    if (keyboardMode || !open) return;
    const onResize = () => requestAnimationFrame(updatePosition);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [keyboardMode, open, updatePosition]);

  useEffect(() => {
    const active = keyboardMode ? swapOpen || swapClosing : open;
    if (!active) return;
    const handler = (e: MouseEvent) => {
      // A tap on an editable (the composer's editor) must NOT close via this
      // outside handler: the tap's own focus lets useEmojiKeyboardSwap's
      // focusin close the swap, and the composer keeps its lift while the
      // keyboard returns. Closing here would glide the composer down as the
      // keyboard rises (the visible blink on switching back to typing).
      const target = e.target as Element | null;
      if (target?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
      // A tap on the composer chrome (pill / toolbar — where the OTHER panel
      // trigger lives) is a switch, not an outside tap.
      if (keyboardMode && target?.closest('.composer')) return;
      const inPanel =
        (pickerRef.current && pickerRef.current.contains(e.target as Node)) ||
        (panelRef.current && panelRef.current.contains(e.target as Node));
      const inTrigger = triggerRef?.current && triggerRef.current.contains(e.target as Node);
      if (!inPanel && !inTrigger) {
        if (keyboardMode) onSwapClose?.();
        else setOpen(false);
      }
    };
    const escHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (keyboardMode) onSwapClose?.();
        else setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    document.addEventListener('keydown', escHandler);
    return () => {
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('keydown', escHandler);
    };
  }, [keyboardMode, swapOpen, swapClosing, open, triggerRef, onSwapClose]);

  const availablePacks = useMemo(
    () => [
      ...subscribedPacks,
      ...ownedPacks.filter((pack) => !subscribedPacks.some((subscribed) => subscribed.id === pack.id)),
    ],
    [subscribedPacks, ownedPacks]
  );

  const tabs = useMemo<PickerTab[]>(() => {
    const list: PickerTab[] = [];
    if (recentCustom.length > 0) {
      list.push({ id: 'recent', kind: 'recent', title: 'Недавние', count: recentCustom.length });
    }
    for (const pack of availablePacks) {
      list.push({
        id: pack.id,
        kind: 'pack',
        title: pack.name,
        count: pack.emojis?.length ?? 0,
        pack,
      });
    }
    return list;
  }, [recentCustom, availablePacks]);

  // Keep the active tab valid as packs stream in / history changes. Once a tab
  // is selected it stays selected even when history appears after a pick.
  useEffect(() => {
    if (tabs.length === 0) return;
    setActiveTabId((prev) => {
      if (prev && tabs.some((tab) => tab.id === prev)) return prev;
      return recentCustom.length > 0 ? 'recent' : tabs[0].id;
    });
  }, [tabs, recentCustom.length]);

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId]
  );

  const activeRecentItems = useMemo(
    () =>
      recentCustom.map((emoji) => ({
        key: emoji.emojiId,
        url: emoji.url,
        name: emoji.name,
        title: emoji.name,
      })),
    [recentCustom]
  );

  const activePackItems = useMemo(
    () =>
      (activeTab?.kind === 'pack' ? activeTab.pack.emojis ?? [] : []).map((emoji: EmojiData) => ({
        key: emoji.id,
        url: storageUrl('emojis', emoji.image_url) || '',
        name: emoji.name,
        title: (emoji.unicode_triggers || []).join(' ') || 'Кастомный эмодзи',
      })),
    [activeTab]
  );

  const pickEmoji = useCallback(
    (emoji: EmojiData, pack: EmojiPackData) => {
      const url = storageUrl('emojis', emoji.image_url) || '';
      const data = { emojiId: emoji.id, packId: pack.id, url, name: emoji.name };
      addRecentEmoji(data);
      onEmojiSelect(data);
      if (closeOnSelect) {
        if (keyboardMode) onSwapClose?.();
        else setOpen(false);
      }
    },
    [closeOnSelect, keyboardMode, onEmojiSelect, onSwapClose]
  );

  const pickRecent = useCallback(
    (emoji: RecentEmoji) => {
      // Re-picking a recent emoji bumps it to the front of the history.
      addRecentEmoji(emoji);
      onEmojiSelect(emoji);
      if (closeOnSelect) {
        if (keyboardMode) onSwapClose?.();
        else setOpen(false);
      }
    },
    [closeOnSelect, keyboardMode, onEmojiSelect, onSwapClose]
  );

  const handleRecentPick = useCallback(
    (emojiId: string) => {
      const emoji = recentCustom.find((item) => item.emojiId === emojiId);
      if (emoji) pickRecent(emoji);
    },
    [recentCustom, pickRecent]
  );

  const handlePackPick = useCallback(
    (emojiId: string) => {
      if (activeTab?.kind !== 'pack') return;
      const emoji = activeTab.pack.emojis?.find((item) => item.id === emojiId);
      if (emoji) pickEmoji(emoji, activeTab.pack);
    },
    [activeTab, pickEmoji]
  );

  const selectTab = useCallback((id: string) => {
    setActiveTabId(id);
    const el = scrollRef.current;
    if (el && typeof el.scrollTo === 'function') el.scrollTo({ top: 0 });
  }, []);

  const handleTriggerClick = () => {
    if (keyboardMode) onSwapToggle?.();
    else setOpen(!open);
  };

  const handleTriggerKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handleTriggerClick();
    }
  };

  const closePanel = () => {
    if (keyboardMode) onSwapClose?.();
    else setOpen(false);
  };

  // Shared panel body: pack tab strip + caption + single active grid.
  const renderBody = () => {
    if (isLoading) {
      return (
        <div className="flex min-h-48 flex-1 items-center justify-center">
          <div className="h-6 w-6 animate-spin rounded-full border-b-2 border-primary" />
        </div>
      );
    }
    if (tabs.length === 0) {
      return (
        <div className="p-6 text-center text-muted-foreground">
          <PackagePlus className="mx-auto mb-2 h-8 w-8 opacity-50" />
          <p className="mb-3 text-sm">Нет подписанных паков</p>
          <Link to="/emojis" onClick={closePanel}>
            <Button variant="outline" size="sm" className="rounded-full">
              Найти паки
            </Button>
          </Link>
        </div>
      );
    }
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-1 border-b border-border/50 pr-1.5">
          <div
            role="tablist"
            aria-label="Паки эмодзи"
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
                  onClick={() => selectTab(tab.id)}
                  className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${
                    active
                      ? 'bg-primary/15 text-primary ring-1 ring-inset ring-primary/25'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  }`}
                >
                  {tab.kind === 'recent' ? (
                    <Clock className="h-[18px] w-[18px]" strokeWidth={1.8} />
                  ) : tab.pack.icon_url ? (
                    <img
                      src={storageUrl('emojis', tab.pack.icon_url) || ''}
                      alt={tab.pack.name}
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
            onClick={closePanel}
            title="Все паки эмодзи"
            aria-label="Все паки эмодзи"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-muted-foreground transition-colors duration-100 hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Plus className="h-[18px] w-[18px]" strokeWidth={1.8} />
          </Link>
        </div>

        {activeTab && (
          <div className="flex shrink-0 items-baseline justify-between gap-2 px-3 pb-1 pt-2.5">
            <h3 className="truncate text-base font-medium leading-tight text-muted-foreground">
              {activeTab.title}
            </h3>
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/70">
              {activeTab.count}
            </span>
          </div>
        )}

        <div
          ref={scrollRef}
          data-testid="emoji-panel-scroll"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 [scrollbar-width:thin]"
        >
          {activeTab?.kind === 'recent' ? (
            <EmojiGrid emojis={activeRecentItems} onPick={handleRecentPick} />
          ) : activeTab?.kind === 'pack' ? (
            activePackItems.length > 0 ? (
              <EmojiGrid emojis={activePackItems} onPick={handlePackPick} />
            ) : (
              <div className="px-3 py-10 text-center text-sm text-muted-foreground">
                В паке пока нет эмодзи
              </div>
            )
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        data-testid="emoji-picker-trigger"
        aria-label={triggerAriaLabel}
        className={triggerClassName}
        onClick={handleTriggerClick}
        onMouseDown={(event) => {
          // Keep focus on the editor until the click handler snapshots the
          // keyboard geometry and blurs it itself. Letting the trigger steal
          // focus on mousedown starts the keyboard dismissal BEFORE the panel
          // measures it — the composer drops, then bounces back when the sheet
          // opens (the swap jump).
          if (event.button === 0) event.preventDefault();
        }}
        onKeyDown={handleTriggerKeyDown}
        ref={triggerRef as React.Ref<HTMLDivElement>}
      >
        {children || (
          <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0 rounded-xl">
            <Smile className="h-5 w-5" />
          </Button>
        )}
      </div>

      {keyboardMode ? (
        (swapOpen || swapClosing) && createPortal(
          <div
            ref={pickerRef}
            data-testid="emoji-keyboard-panel"
            className="fixed z-[100] flex flex-col overflow-hidden rounded-t-2xl border-t border-border bg-background shadow-[0_-12px_32px_rgba(0,0,0,0.16)]"
            style={{
              // Pin the panel by its TOP edge instead of `bottom: 0`. The slot
              // is a fixed screen coordinate (the old keyboard's top), so the
              // browser's own keyboard dismiss/reveal cannot move it and no
              // per-frame JS compensation is needed. Handover (replacing an
              // open keyboard) skips the slide animation: the panel simply sits
              // in the keyboard's place and is uncovered as the keyboard slides
              // away. Cold open / outside-tap close keep the slide keyframes.
              top: swapAnchorTop,
              left: 0,
              right: 0,
              height: swapHeight || 300,
              ...(swapHandover && (!swapClosing || swapClosingToKeyboard)
                ? {}
                : {
                    animation: swapClosing
                      ? 'emoji-sheet-down 240ms cubic-bezier(0.4, 0, 0.2, 1) both'
                      : 'emoji-sheet-up 260ms cubic-bezier(0.22, 1, 0.36, 1) both',
                  }),
            }}
            onAnimationEnd={(e) => {
              // Only the panel's own exit animation un-mounts it — bubbling
              // animationend from children (hover transitions etc.) is ignored.
              if (swapClosing && e.target === e.currentTarget) {
                setSwapClosing(false);
              }
            }}
          >
            {renderBody()}
          </div>,
          document.body
        )
      ) : (
        open && createPortal(
          <div
            ref={panelRef}
            data-testid="emoji-picker-popover"
            className="fixed z-[100] flex w-[360px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-2xl max-sm:inset-x-0 max-sm:bottom-0 max-sm:left-0 max-sm:top-auto max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none max-sm:rounded-t-2xl"
            style={
              isMobileSheet
                ? { height: 'min(520px, 75dvh)' }
                : { top: position.top, left: position.left, height: 'min(460px, 65vh)' }
            }
          >
            {renderBody()}
          </div>,
          document.body
        )
      )}
    </>
  );
};
