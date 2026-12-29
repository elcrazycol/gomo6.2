import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Clock, PackagePlus, Plus } from "lucide-react";
import { useStickerData } from "@/contexts/StickerDataContext";
import type { EmojiPackData } from "@/contexts/EmojiDataContext";
import { storageUrl } from "@/utils/storage";
import { cn } from "@/lib/utils";
import { addRecentSticker, getRecentStickers, subscribeRecentStickers } from "@/lib/recentStickers";
import { usePreviewLongPress } from "./usePreviewLongPress";
import { EmojiPreviewOverlay } from "./EmojiPreviewOverlay";

export interface PickedSticker {
  stickerId: string;
  packId: string;
  name: string;
  /** Storage key (`userId/packId/file.webp`). */
  imageUrl: string;
  /** Resolved display URL. */
  url: string;
  isAnimated: boolean;
}

interface StickerPickerPaneProps {
  onSelect: (sticker: PickedSticker) => void;
  onNavigate?: () => void;
}

interface StickerItem {
  key: string;
  sticker: PickedSticker;
}

const StickerTile = memo(function StickerTile({
  item,
  onPick,
  onPointerDown,
  consumePreviewClick,
}: {
  item: StickerItem;
  onPick: (sticker: PickedSticker) => void;
  onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void;
  consumePreviewClick: () => boolean;
}) {
  return (
    <button
      type="button"
      data-preview-key={item.key}
      title={item.sticker.name}
      aria-label={item.sticker.name}
      onClick={() => {
        if (consumePreviewClick()) return;
        onPick(item.sticker);
      }}
      onPointerDown={onPointerDown}
      onContextMenu={(event) => event.preventDefault()}
      style={{ WebkitTouchCallout: "none" }}
      className="grid aspect-square w-full place-items-center rounded-lg p-1.5 transition-colors duration-100 hover:bg-foreground/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <img
        src={item.sticker.url}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        className="pointer-events-none h-full w-full select-none object-contain"
      />
    </button>
  );
});

const StickerPickerPane = memo(function StickerPickerPane({ onSelect, onNavigate }: StickerPickerPaneProps) {
  const { subscribedPacks, ownedPacks, isLoading } = useStickerData();
  const [activeTabId, setActiveTabId] = useState<string>("recent");
  const [recent, setRecent] = useState(() => getRecentStickers());

  useEffect(() => subscribeRecentStickers(() => setRecent(getRecentStickers())), []);

  const packs = useMemo(() => {
    const seen = new Set<string>();
    const list: EmojiPackData[] = [];
    for (const pack of [...subscribedPacks, ...ownedPacks]) {
      if (seen.has(pack.id)) continue;
      seen.add(pack.id);
      list.push(pack);
    }
    return list;
  }, [subscribedPacks, ownedPacks]);

  const recentItems = useMemo<StickerItem[]>(
    () => recent.map((entry) => ({
      key: `recent:${entry.stickerId}`,
      sticker: {
        stickerId: entry.stickerId,
        packId: entry.packId,
        name: entry.name,
        imageUrl: entry.imageUrl,
        url: entry.url,
        isAnimated: entry.isAnimated,
      },
    })),
    [recent],
  );

  const packItemsById = useMemo(() => {
    const map = new Map<string, StickerItem[]>();
    for (const pack of packs) {
      const items = (pack.emojis ?? []).map((sticker) => ({
        key: `${pack.id}:${sticker.id}`,
        sticker: {
          stickerId: sticker.id,
          packId: pack.id,
          name: sticker.name,
          imageUrl: sticker.image_url,
          url: storageUrl("emojis", sticker.image_url) || "",
          isAnimated: Boolean(sticker.is_animated),
        },
      }));
      map.set(pack.id, items);
    }
    return map;
  }, [packs]);

  const tabs = useMemo(
    () => [
      { id: "recent", title: "Недавние", pack: null as EmojiPackData | null },
      ...packs.map((pack) => ({ id: pack.id, title: pack.name, pack })),
    ],
    [packs],
  );

  useEffect(() => {
    setActiveTabId((prev) => {
      if (prev && tabs.some((tab) => tab.id === prev)) return prev;
      return tabs[0]?.id ?? "recent";
    });
  }, [tabs]);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];
  const activeItems = useMemo<StickerItem[]>(() => {
    if (!activeTab) return [];
    return activeTab.id === "recent"
      ? recentItems
      : packItemsById.get(activeTab.id) ?? [];
  }, [activeTab, recentItems, packItemsById]);
  const itemsByKey = useMemo(() => {
    const map = new Map<string, PickedSticker>();
    for (const item of activeItems) map.set(item.key, item.sticker);
    return map;
  }, [activeItems]);
  const preview = usePreviewLongPress<PickedSticker>({
    lookup: useCallback((key: string) => itemsByKey.get(key) ?? null, [itemsByKey]),
  });

  const handlePick = useCallback((sticker: PickedSticker) => {
    addRecentSticker(sticker);
    onSelect(sticker);
  }, [onSelect]);

  const hasAnyContent = packs.length > 0 || recentItems.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {hasAnyContent && (
        <>
          <div className="flex shrink-0 items-center gap-0.5 border-b border-border/40 pr-1">
            <div
              role="tablist"
              aria-label="Стикеры"
              data-emoji-panel-scroll
              className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto px-1.5 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {tabs.map((tab) => {
              const active = tab.id === activeTab?.id;
              const firstSticker = tab.pack?.emojis?.[0];
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  title={tab.title}
                  aria-label={tab.title}
                  onClick={() => setActiveTabId(tab.id)}
                  className={cn(
                    "grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                    active
                      ? "bg-primary/15 text-primary ring-1 ring-inset ring-primary/25"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  )}
                >
                  {tab.id === "recent" ? (
                    <Clock className="h-4 w-4" strokeWidth={1.8} />
                  ) : tab.pack?.icon_url || firstSticker ? (
                    <img
                      src={storageUrl("emojis", tab.pack?.icon_url || firstSticker?.image_url || "") || ""}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                      className="h-5 w-5 select-none object-contain"
                    />
                  ) : (
                    <span className="text-xs font-semibold">{tab.pack?.name.charAt(0)}</span>
                  )}
                </button>
              );
              })}
            </div>
            <Link
              to="/stickers"
              onClick={onNavigate}
              title="Стикер-паки"
              aria-label="Стикер-паки"
              className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors duration-100 hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <Plus className="h-4 w-4" strokeWidth={1.8} />
            </Link>
          </div>

          <div className="flex shrink-0 items-baseline justify-between gap-2 px-2.5 pb-0.5 pt-1.5">
            <h3 className="truncate text-xs font-medium leading-tight text-muted-foreground">
              {activeTab?.title ?? ""}
            </h3>
            <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground/70">
              {activeItems.length}
            </span>
          </div>
        </>
      )}

      <div
        data-emoji-panel-scroll
        data-testid="sticker-picker-scroll"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-[max(3rem,calc(env(safe-area-inset-bottom,0px)+2.5rem))] [scrollbar-width:thin]"
      >
        {!hasAnyContent ? (
          <div className="flex flex-col items-center justify-center px-5 py-8 text-center">
            {isLoading ? (
              <div className="h-6 w-6 animate-spin rounded-full border-b-2 border-primary" />
            ) : (
              <>
                <PackagePlus className="mb-2 h-8 w-8 text-muted-foreground/50" />
                <p className="text-sm text-muted-foreground">Нет установленных стикер-паков</p>
                <Link
                  to="/stickers"
                  onClick={onNavigate}
                  className="mt-4 inline-flex h-9 items-center justify-center rounded-full border border-border px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted/60"
                >
                  Найти стикеры
                </Link>
              </>
            )}
          </div>
        ) : activeItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-5 py-8 text-center">
            {activeTab?.id === "recent" ? (
              <>
                <Clock className="mb-2 h-8 w-8 text-muted-foreground/50" />
                <p className="text-sm text-muted-foreground">Здесь появятся недавние стикеры</p>
                <p className="mt-1 text-xs text-muted-foreground/70">
                  Отправьте стикер — и он окажется в этом списке
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">В паке пока нет стикеров</p>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-4 gap-1 sm:grid-cols-5">
            {activeItems.map((item) => (
              <StickerTile
                key={item.key}
                item={item}
                onPick={handlePick}
                onPointerDown={(event) => preview.startPress(event, item.key)}
                consumePreviewClick={preview.consumeClick}
              />
            ))}
          </div>
        )}
      </div>

      {preview.preview && (
        <EmojiPreviewOverlay
          testId="sticker-preview-overlay"
          src={preview.preview.url}
          previewKey={preview.previewKey ?? preview.preview.stickerId}
        />
      )}
    </div>
  );
});

export default StickerPickerPane;
