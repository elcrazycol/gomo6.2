import { useState } from 'react';
import { Link } from 'react-router-dom';
import { storageUrl } from '@/utils/storage';
import { Check, Loader2, Package, Pencil, Plus, Users } from 'lucide-react';
import { useEmojiData, type EmojiPackData } from '@/contexts/EmojiDataContext';

interface EmojiPackCardProps {
  pack: EmojiPackData;
  /** `catalog` = marketplace card with install toggle, `owned` = authored pack,
   *  `installed` = subscribed pack with an uninstall action. */
  variant?: 'catalog' | 'owned' | 'installed';
}

export function EmojiPackCard({ pack, variant = 'catalog' }: EmojiPackCardProps) {
  const {
    subscribedPackIds,
    ownedPacks,
    subscribeToPack,
    unsubscribeFromPack,
  } = useEmojiData();
  const [busy, setBusy] = useState(false);

  const isOwned = ownedPacks.some((item) => item.id === pack.id);
  const isSubscribed = subscribedPackIds.has(pack.id);
  const preview = (pack.emojis ?? []).slice(0, 8);
  const to = variant === 'owned' ? `/emojis/edit/${pack.id}` : `/emojis/pack/${pack.slug}`;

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
    <article className="group flex min-w-0 flex-col rounded-lg border border-border/60 bg-card/35 transition-colors duration-150 hover:border-primary/35 hover:bg-muted/20">
      <Link
        to={to}
        className="block min-w-0 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
      >
        <div className="flex items-center gap-2.5">
          {pack.icon_url ? (
            <img
              src={storageUrl('emojis', pack.icon_url) || ''}
              alt={pack.name}
              loading="lazy"
              decoding="async"
              draggable={false}
              className="h-10 w-10 shrink-0 select-none rounded-md border border-border/50 bg-muted/20 object-contain p-1"
            />
          ) : (
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-border/50 bg-muted/20 text-muted-foreground">
              <Package className="h-4 w-4" strokeWidth={1.8} />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-semibold">{pack.name}</span>
              {!pack.is_public && (
                <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  приватный
                </span>
              )}
            </div>
            <div className="mt-0.5 truncate text-xs text-muted-foreground">
              {pack.author_username ? `@${pack.author_username}` : `${pack.emoji_count} эмодзи`}
            </div>
          </div>
        </div>

        {pack.description && (
          <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted-foreground/90">
            {pack.description}
          </p>
        )}

        {preview.length > 0 && (
          <div className="mt-2.5 flex h-9 items-center gap-1 overflow-hidden rounded-md bg-muted/20 px-2">
            {preview.map((emoji) => (
              <img
                key={emoji.id}
                src={storageUrl('emojis', emoji.image_url) || ''}
                alt=""
                loading="lazy"
                decoding="async"
                draggable={false}
                className="h-6 w-6 shrink-0 select-none object-contain"
              />
            ))}
            {pack.emoji_count > preview.length && (
              <span className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground/70">
                +{pack.emoji_count - preview.length}
              </span>
            )}
          </div>
        )}
      </Link>

      <div className="mt-auto flex items-center gap-2 border-t border-border/40 px-3 py-2 text-[11px] text-muted-foreground">
        <span className="tabular-nums">{pack.emoji_count} эмодзи</span>
        <span className="inline-flex items-center gap-1 tabular-nums">
          <Users className="h-3 w-3" />
          {pack.subscriber_count}
        </span>
        <div className="flex-1" />

        {variant === 'owned' ? (
          <Link
            to={`/emojis/edit/${pack.id}`}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-border/70 bg-background px-2 text-[11px] font-medium text-foreground transition-colors hover:border-primary/45 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <Pencil className="h-3 w-3" />
            Редактировать
          </Link>
        ) : variant === 'installed' ? (
          <button
            type="button"
            onClick={() => void handleToggle()}
            disabled={busy}
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Убрать'}
          </button>
        ) : isOwned ? (
          <Link
            to={`/emojis/edit/${pack.id}`}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-border/70 bg-background px-2 text-[11px] font-medium text-foreground transition-colors hover:border-primary/45 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <Pencil className="h-3 w-3" />
            Мой пак
          </Link>
        ) : (
          <button
            type="button"
            onClick={() => void handleToggle()}
            disabled={busy}
            className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[11px] font-semibold transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
              isSubscribed
                ? 'border border-border/70 bg-background text-foreground hover:border-primary/45 hover:text-primary'
                : 'bg-primary text-primary-foreground hover:opacity-90'
            }`}
          >
            {busy ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : isSubscribed ? (
              <Check className="h-3 w-3" />
            ) : (
              <Plus className="h-3 w-3" />
            )}
            {isSubscribed ? 'Установлен' : 'Установить'}
          </button>
        )}
      </div>
    </article>
  );
}
