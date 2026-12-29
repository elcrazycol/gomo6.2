import { useEffect, useMemo, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Check, Loader2, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '@/integrations/api/client';
import { normalizeStickerPack, type StickerData } from '@/contexts/StickerDataContext';
import type { EmojiData, EmojiPackData } from '@/contexts/EmojiDataContext';
import { PACK_KIND_CONFIG, usePackData, type PackKind } from '@/lib/assetPacks';
import { EmojiGrid } from './EmojiGrid';
import { PackThumb } from './EmojiPackCard';
import './PackPreviewSheet.css';

interface StickerPackApi {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  icon_url: string | null;
  author_id: string;
  author_username?: string;
  sticker_count?: number;
  emoji_count?: number;
  subscriber_count: number;
  is_public: boolean;
  created_at: string;
  updated_at: string;
  stickers?: StickerData[];
  emojis?: StickerData[];
}

interface PackPreviewSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: PackKind;
  /** Packs to show, in order. Packs already installed are read from the
   *  shared store; the rest are fetched by id through the public by-id gate. */
  packIds: string[];
  /** Shown when a sticker pack can no longer be loaded (stale message). */
  fallbackItems?: EmojiData[];
}

async function fetchPackById(kind: PackKind, packId: string): Promise<EmojiPackData> {
  const config = PACK_KIND_CONFIG[kind];
  const res = await apiClient.rawRequest<unknown>(
    `/api/v1/${config.packsTable}/by-id/${encodeURIComponent(packId)}`,
  );
  const data = res.data as EmojiPackData | StickerPackApi | null;
  if (!data) throw new Error('pack not found');
  return kind === 'sticker'
    ? normalizeStickerPack(data as StickerPackApi)
    : (data as EmojiPackData);
}

function packItems(pack: EmojiPackData): EmojiData[] {
  return pack.emojis ?? [];
}

function packCountLabel(kind: PackKind, pack: EmojiPackData, items: EmojiData[]): string {
  const count = items.length || pack.emoji_count || 0;
  if (kind === 'sticker') return `${count} стикеров`;
  return `${count} эмодзи`;
}

/**
 * Telegram-style bottom sheet that previews one or more sticker / emoji packs
 * and lets the reader install (or remove) them without leaving the chat.
 */
export function PackPreviewSheet({
  open,
  onOpenChange,
  kind,
  packIds,
  fallbackItems,
}: PackPreviewSheetProps) {
  const store = usePackData(kind);
  const [remotePacks, setRemotePacks] = useState<Record<string, EmojiPackData | null>>({});
  const [busyPackId, setBusyPackId] = useState<string | null>(null);

  const cachedPacks = useMemo(() => {
    const map = new Map<string, EmojiPackData>();
    for (const pack of [...store.ownedPacks, ...store.subscribedPacks]) {
      if (!map.has(pack.id)) map.set(pack.id, pack);
    }
    return map;
  }, [store.ownedPacks, store.subscribedPacks]);

  const missingIds = useMemo(
    () => packIds.filter((id) => !cachedPacks.has(id) && !(id in remotePacks)),
    [packIds, cachedPacks, remotePacks],
  );
  const missingKey = missingIds.join(',');

  useEffect(() => {
    if (!open || !missingKey) return;
    let alive = true;
    const ids = missingKey.split(',');
    void Promise.all(
      ids.map(async (id) => {
        try {
          return [id, await fetchPackById(kind, id)] as const;
        } catch {
          return [id, null] as const;
        }
      }),
    ).then((entries) => {
      if (!alive) return;
      setRemotePacks((prev) => {
        const next = { ...prev };
        for (const [id, pack] of entries) next[id] = pack;
        return next;
      });
    });
    return () => {
      alive = false;
    };
  }, [open, kind, missingKey]);

  const packs = useMemo(
    () => packIds
      .map((id) => cachedPacks.get(id) ?? remotePacks[id] ?? null)
      .filter((pack): pack is EmojiPackData => pack !== null),
    [packIds, cachedPacks, remotePacks],
  );

  const isLoading = packIds.some(
    (id) => !cachedPacks.has(id) && !(id in remotePacks),
  );

  const handleToggle = async (pack: EmojiPackData) => {
    if (busyPackId) return;
    const isSubscribed = store.subscribedPackIds.has(pack.id);
    setBusyPackId(pack.id);
    try {
      if (isSubscribed) {
        const ok = await store.unsubscribeFromPack(pack.id);
        if (!ok) toast.error('Не удалось убрать пак');
      } else {
        const ok = await store.subscribeToPack(pack.id, pack);
        if (ok) toast.success('Пак добавлен');
        else toast.error('Не удалось добавить пак');
      }
    } finally {
      setBusyPackId(null);
    }
  };

  const title = kind === 'sticker' ? 'Набор стикеров' : 'Наборы эмодзи';
  const showFallback = kind === 'sticker'
    && !isLoading
    && packs.length === 0
    && Boolean(fallbackItems?.length);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="pack-sheet-overlay" />
        <DialogPrimitive.Content
          className="pack-sheet-content"
          aria-describedby={undefined}
        >
          <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
          <div className="pack-sheet-handle" aria-hidden="true" />
          <div className="pack-sheet-scroll">
            {packs.map((pack) => {
              const items = packItems(pack);
              const isOwned = store.ownedPacks.some((item) => item.id === pack.id);
              const isSubscribed = store.subscribedPackIds.has(pack.id);
              const busy = busyPackId === pack.id;
              return (
                <section key={pack.id} className="pack-sheet-section" data-testid={`pack-sheet-section-${pack.id}`}>
                  <header className="pack-sheet-header">
                    <PackThumb pack={pack} className="h-10 w-10" />
                    <div className="pack-sheet-heading">
                      <div className="pack-sheet-title">{pack.name}</div>
                      <div className="pack-sheet-sub">{packCountLabel(kind, pack, items)}</div>
                    </div>
                    {isOwned ? (
                      <span className="pack-sheet-add is-owned">Ваш пак</span>
                    ) : (
                      <button
                        type="button"
                        className={`pack-sheet-add${isSubscribed ? ' is-subscribed' : ''}`}
                        disabled={busy}
                        onClick={() => void handleToggle(pack)}
                        aria-label={isSubscribed ? 'Убрать пак из установленных' : 'Добавить пак'}
                        title={isSubscribed ? 'Убрать из установленных' : 'Добавить'}
                      >
                        {busy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : isSubscribed ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Plus className="h-3.5 w-3.5" />
                        )}
                        {isSubscribed ? 'Добавлено' : 'Добавить'}
                      </button>
                    )}
                  </header>
                  <EmojiGrid
                    emojis={items}
                    variant={kind}
                    columnsClassName={kind === 'sticker' ? 'grid-cols-4 sm:grid-cols-5' : 'grid-cols-8 sm:grid-cols-10'}
                    empty={kind === 'sticker' ? 'В паке нет стикеров' : 'В паке нет эмодзи'}
                  />
                </section>
              );
            })}

            {isLoading && (
              <div className="pack-sheet-loading" role="status">
                <Loader2 className="h-4 w-4 animate-spin" />
                Загружаем набор…
              </div>
            )}

            {!isLoading && packs.length === 0 && !showFallback && (
              <div className="pack-sheet-empty">Набор недоступен</div>
            )}

            {showFallback && (
              <section className="pack-sheet-section">
                <header className="pack-sheet-header">
                  <div className="pack-sheet-heading">
                    <div className="pack-sheet-title">Стикер</div>
                  </div>
                </header>
                <EmojiGrid
                  emojis={fallbackItems ?? []}
                  variant="sticker"
                  columnsClassName="grid-cols-4 sm:grid-cols-5"
                />
              </section>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
