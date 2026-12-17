import { Link } from 'react-router-dom';
import { storageUrl } from '@/utils/storage';
import { Check, Package, Users } from 'lucide-react';
import { EmojiPackData } from '@/contexts/EmojiDataContext';

interface EmojiPackCardProps {
  pack: EmojiPackData;
}

export function EmojiPackCard({ pack }: EmojiPackCardProps) {
  const preview = (pack.emojis ?? []).slice(0, 6);
  return (
    <Link
      to={`/emojis/pack/${pack.slug}`}
      className="group flex min-w-0 flex-col gap-3 rounded-2xl border border-border/60 bg-card/40 p-3.5 transition-colors duration-150 hover:border-primary/35 hover:bg-muted/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <div className="flex items-center gap-3">
        {pack.icon_url ? (
          <img
            src={storageUrl('emojis', pack.icon_url) || ''}
            alt={pack.name}
            loading="lazy"
            decoding="async"
            draggable={false}
            className="h-12 w-12 shrink-0 select-none rounded-xl bg-muted/30 object-contain p-1"
          />
        ) : (
          <div className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-muted/30 text-muted-foreground">
            <Package className="h-5 w-5" strokeWidth={1.8} />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-semibold">{pack.name}</span>
            {pack.is_subscribed && (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-primary/12 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                <Check className="h-2.5 w-2.5" />
                Установлен
              </span>
            )}
          </div>
          <div className="mt-0.5 truncate text-xs text-muted-foreground">
            {pack.author_username ? `@${pack.author_username} · ` : ''}
            {pack.description || `${pack.emoji_count} эмодзи`}
          </div>
        </div>
      </div>

      {preview.length > 0 && (
        <div className="flex h-10 items-center gap-1 overflow-hidden rounded-xl bg-muted/15 px-2">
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

      <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
        <span>{pack.emoji_count} эмодзи</span>
        <span className="inline-flex items-center gap-1">
          <Users className="h-3 w-3" />
          {pack.subscriber_count}
        </span>
      </div>
    </Link>
  );
}
