import { useState } from 'react';
import { Link } from 'react-router-dom';
import { storageUrl } from '@/utils/storage';
import { Check, Loader2, Package, Pencil, Plus, Users } from 'lucide-react';
import type { EmojiPackData } from '@/contexts/EmojiDataContext';
import { PACK_KIND_CONFIG, usePackData, type PackKind } from '@/lib/assetPacks';

interface EmojiPackCardProps {
  pack: EmojiPackData;
  /** `catalog` = marketplace row with install toggle, `owned` = authored pack,
   *  `installed` = subscribed pack with an uninstall action. */
  variant?: 'catalog' | 'owned' | 'installed';
  kind?: PackKind;
}

/** Pack icon, or the first emoji of the pack when no icon is set. */
export function PackThumb({ pack, className = 'h-11 w-11' }: { pack: EmojiPackData; className?: string }) {
  const firstEmoji = pack.emojis?.[0];
  const src = pack.icon_url
    ? storageUrl('emojis', pack.icon_url)
    : firstEmoji
      ? storageUrl('emojis', firstEmoji.image_url)
      : null;
  if (src) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        className={`${className} shrink-0 select-none rounded-md bg-foreground/[0.04] object-contain p-1`}
      />
    );
  }
  return (
    <div className={`${className} grid shrink-0 place-items-center rounded-md bg-foreground/[0.05] text-muted-foreground`}>
      <Package className="h-4 w-4" strokeWidth={1.8} />
    </div>
  );
}

export function EmojiPackCard({ pack, variant = 'catalog', kind = 'emoji' }: EmojiPackCardProps) {
  const config = PACK_KIND_CONFIG[kind];
  const {
    subscribedPackIds,
    ownedPacks,
    subscribeToPack,
    unsubscribeFromPack,
  } = usePackData(kind);
  const [busy, setBusy] = useState(false);

  const isOwned = ownedPacks.some((item) => item.id === pack.id);
  const isSubscribed = subscribedPackIds.has(pack.id);
  const to = variant === 'owned' ? `${config.basePath}/edit/${pack.id}` : `${config.basePath}/pack/${pack.slug}`;

  const handleToggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (isSubscribed) await unsubscribeFromPack(pack.id);
      else await subscribeToPack(pack.id, pack);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="group flex min-w-0 items-center gap-3 rounded-lg bg-foreground/[0.035] px-3 py-2.5 transition-colors hover:bg-foreground/[0.065]">
      <Link
        to={to}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <PackThumb pack={pack} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-medium">{pack.name}</span>
            {!pack.is_public && (
              <span className="shrink-0 text-[10px] font-medium text-muted-foreground">приватный</span>
            )}
          </div>
          <div className="mt-0.5 truncate text-xs text-muted-foreground">
            {pack.emoji_count} {config.itemMany}
            {pack.author_username ? ` · @${pack.author_username}` : ''}
          </div>
        </div>
      </Link>

      <div className="flex shrink-0 items-center gap-2">
        <span className="hidden items-center gap-1 text-[11px] tabular-nums text-muted-foreground sm:inline-flex">
          <Users className="h-3 w-3" />
          {pack.subscriber_count}
        </span>

        {variant === 'owned' ? (
          <Link
            to={`${config.basePath}/edit/${pack.id}`}
            className="inline-flex h-8 items-center gap-1 rounded-md bg-background/60 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <Pencil className="h-3 w-3" />
            <span className="hidden sm:inline">Редактировать</span>
          </Link>
        ) : variant === 'installed' ? (
          <button
            type="button"
            onClick={() => void handleToggle()}
            disabled={busy}
            className="inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Убрать'}
          </button>
        ) : isOwned ? (
          <Link
            to={`${config.basePath}/edit/${pack.id}`}
            className="inline-flex h-8 items-center gap-1 rounded-md bg-background/60 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <Pencil className="h-3 w-3" />
            <span className="hidden sm:inline">Мой пак</span>
          </Link>
        ) : (
          <button
            type="button"
            onClick={() => void handleToggle()}
            disabled={busy}
            title={isSubscribed ? 'Установлен — убрать' : 'Установить'}
            aria-label={isSubscribed ? 'Установлен' : 'Установить'}
            className={`grid h-8 w-8 place-items-center rounded-md transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
              isSubscribed
                ? 'bg-background/60 text-foreground hover:bg-background'
                : 'bg-primary text-primary-foreground hover:opacity-90'
            }`}
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : isSubscribed ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
          </button>
        )}
      </div>
    </article>
  );
}
