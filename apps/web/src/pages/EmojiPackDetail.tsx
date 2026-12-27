import { useEffect, useState, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { EmojiPackData, EmojiData } from '@/contexts/EmojiDataContext';
import { normalizeStickerPack } from '@/contexts/StickerDataContext';
import { PACK_KIND_CONFIG, usePackData, type PackKind } from '@/lib/assetPacks';
import { toast } from 'sonner';
import { ArrowLeft, Check, Loader2, Pencil, Plus, Users } from 'lucide-react';
import { EmojiGrid } from '@/components/emoji/EmojiGrid';
import { PackThumb } from '@/components/emoji/EmojiPackCard';

export default function EmojiPackDetail({ kind = 'emoji' }: { kind?: PackKind }) {
  const config = PACK_KIND_CONFIG[kind];
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { subscribedPackIds, subscribeToPack, unsubscribeFromPack, ownedPacks } = usePackData(kind);
  const [pack, setPack] = useState<EmojiPackData | null>(null);
  const [emojis, setEmojis] = useState<EmojiData[]>([]);
  const [loading, setLoading] = useState(true);
  const [subscribing, setSubscribing] = useState(false);

  const loadPack = useCallback(async () => {
    if (!slug) return;
    try {
      const res = await fetch(`/api/v1/${config.packsTable}/by-slug/${encodeURIComponent(slug)}`, {
        credentials: 'include',
        cache: 'no-store',
      });
      const json = await res.json();
      if (json.success && json.data) {
        const normalized = kind === 'sticker'
          ? normalizeStickerPack(json.data)
          : (json.data as EmojiPackData);
        setPack(normalized);
        setEmojis(normalized.emojis || []);
      } else {
        toast.error('Пак не найден');
        navigate(config.basePath);
      }
    } catch (err) {
      console.error('Error loading pack:', err);
      toast.error('Ошибка загрузки');
    } finally {
      setLoading(false);
    }
  }, [config.basePath, config.packsTable, kind, slug, navigate]);

  useEffect(() => { void loadPack(); }, [loadPack]);

  const isSubscribed = pack ? subscribedPackIds.has(pack.id) : false;
  const isOwned = pack ? ownedPacks.some((item) => item.id === pack.id) : false;

  const handleToggleSubscribe = async () => {
    if (!pack) return;
    setSubscribing(true);
    try {
      if (isSubscribed) {
        const ok = await unsubscribeFromPack(pack.id);
        if (ok) {
          setPack((prev) => (prev ? { ...prev, subscriber_count: Math.max(0, prev.subscriber_count - 1) } : prev));
        }
        toast.success(ok ? 'Пак убран из установленных' : 'Не удалось отписаться');
      } else {
        const ok = await subscribeToPack(pack.id, pack);
        if (ok) {
          setPack((prev) => (prev ? { ...prev, subscriber_count: prev.subscriber_count + 1 } : prev));
        }
        toast.success(ok ? 'Пак установлен' : 'Не удалось установить пак');
      }
    } finally {
      setSubscribing(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center bg-background">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!pack) return null;

  const thumbPack: EmojiPackData = { ...pack, emojis };

  return (
    <main className="mx-auto w-full max-w-2xl px-4 pb-24 pt-2">
      <header className="flex items-center gap-1.5 py-2">
        <button
          type="button"
          onClick={() => navigate(-1)}
          aria-label="Назад"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ArrowLeft className="h-[18px] w-[18px]" />
        </button>
        <span className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight">{config.packDetailTitle}</span>
      </header>

      <section className="mt-2 rounded-lg bg-foreground/[0.035] px-3 py-2.5">
        <div className="flex items-center gap-2.5">
          <PackThumb pack={thumbPack} className="h-11 w-11" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="min-w-0 flex-1 truncate text-sm font-semibold leading-tight tracking-tight">
                {pack.name}
              </h1>
              {isOwned ? (
                <Link
                  to={`${config.basePath}/edit/${pack.id}`}
                  title="Редактировать"
                  aria-label="Редактировать"
                  className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-foreground/[0.07] text-foreground transition-colors hover:bg-foreground/[0.11] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                >
                  <Pencil className="h-3 w-3" />
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleToggleSubscribe()}
                  disabled={subscribing}
                  title={isSubscribed ? 'Установлен — убрать' : 'Установить'}
                  aria-label={isSubscribed ? 'Установлен' : 'Установить'}
                  className={`grid h-7 w-7 shrink-0 place-items-center rounded-md transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
                    isSubscribed
                      ? 'bg-foreground/[0.07] text-foreground hover:bg-foreground/[0.11]'
                      : 'bg-primary text-primary-foreground hover:opacity-90'
                  }`}
                >
                  {subscribing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : isSubscribed ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                </button>
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
              {pack.author_username && <span>@{pack.author_username}</span>}
              <span>{emojis.length} эмодзи</span>
              <span className="inline-flex items-center gap-1">
                <Users className="h-3 w-3" />
                {pack.subscriber_count}
              </span>
              {!pack.is_public && <span>Приватный</span>}
            </div>
            {pack.description && (
              <p className="mt-1 line-clamp-2 whitespace-pre-line text-xs leading-snug text-muted-foreground">
                {pack.description}
              </p>
            )}
          </div>
        </div>
      </section>

      <section className="pt-5">
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <h2 className="text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground">
            {kind === 'sticker' ? 'Стикеры' : 'Эмодзи'}
          </h2>
          <span className="text-[11px] tabular-nums text-muted-foreground">{emojis.length}</span>
        </div>
        <EmojiGrid
          emojis={emojis}
          variant={kind}
          columnsClassName={kind === 'sticker' ? 'grid-cols-4 sm:grid-cols-5' : 'grid-cols-8 sm:grid-cols-10 md:grid-cols-12'}
          empty={kind === 'sticker' ? 'В паке пока нет стикеров' : 'В паке пока нет эмодзи'}
        />
      </section>
    </main>
  );
}
