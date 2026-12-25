import { useEffect, useState, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useEmojiData, EmojiPackData, EmojiData } from '@/contexts/EmojiDataContext';
import { storageUrl } from '@/utils/storage';
import { toast } from 'sonner';
import { ArrowLeft, Check, Loader2, Package, Pencil, Plus, Users } from 'lucide-react';
import { EmojiGrid } from '@/components/emoji/EmojiGrid';

export default function EmojiPackDetail() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { subscribedPackIds, subscribeToPack, unsubscribeFromPack, ownedPacks } = useEmojiData();
  const [pack, setPack] = useState<EmojiPackData | null>(null);
  const [emojis, setEmojis] = useState<EmojiData[]>([]);
  const [loading, setLoading] = useState(true);
  const [subscribing, setSubscribing] = useState(false);

  const loadPack = useCallback(async () => {
    if (!slug) return;
    try {
      const res = await fetch(`/api/v1/emoji_packs/by-slug/${encodeURIComponent(slug)}`, {
        credentials: 'include',
        cache: 'no-store',
      });
      const json = await res.json();
      if (json.success && json.data) {
        setPack(json.data);
        setEmojis(json.data.emojis || []);
      } else {
        toast.error('Пак не найден');
        navigate('/emojis');
      }
    } catch (err) {
      console.error('Error loading pack:', err);
      toast.error('Ошибка загрузки');
    } finally {
      setLoading(false);
    }
  }, [slug, navigate]);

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

  const previewEmojis = emojis.slice(0, 8);

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-24 pt-2">
      <header className="flex items-center gap-1.5 py-2">
        <button
          type="button"
          onClick={() => navigate(-1)}
          aria-label="Назад"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ArrowLeft className="h-[18px] w-[18px]" />
        </button>
        <span className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight">Пак эмодзи</span>
      </header>

      <section className="mt-2 rounded-lg border border-border/60 bg-card/35 p-4">
        <div className="flex items-start gap-3">
          {pack.icon_url ? (
            <img
              src={storageUrl('emojis', pack.icon_url) || ''}
              alt={pack.name}
              className="h-16 w-16 shrink-0 rounded-lg border border-border/50 bg-muted/20 object-contain p-1.5"
              draggable={false}
            />
          ) : (
            <div className="grid h-16 w-16 shrink-0 place-items-center rounded-lg border border-border/50 bg-muted/20 text-muted-foreground">
              <Package className="h-7 w-7" strokeWidth={1.6} />
            </div>
          )}

          <div className="min-w-0 flex-1">
            <h1 className="break-words text-lg font-bold leading-tight tracking-tight sm:text-xl">
              {pack.name}
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
              {pack.author_username && <span>@{pack.author_username}</span>}
              <span>{emojis.length} эмодзи</span>
              <span className="inline-flex items-center gap-1">
                <Users className="h-3.5 w-3.5" />
                {pack.subscriber_count}
              </span>
              {!pack.is_public && <span>Приватный</span>}
            </div>
            {pack.description && (
              <p className="mt-2 max-w-xl whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
                {pack.description}
              </p>
            )}
          </div>
        </div>

        {previewEmojis.length > 0 && (
          <div className="mt-3 flex h-11 items-center gap-1.5 overflow-hidden rounded-md bg-muted/20 px-2.5">
            {previewEmojis.map((emoji) => (
              <img
                key={emoji.id}
                src={storageUrl('emojis', emoji.image_url) || ''}
                alt=""
                loading="lazy"
                decoding="async"
                draggable={false}
                className="h-7 w-7 shrink-0 object-contain"
              />
            ))}
            {emojis.length > previewEmojis.length && (
              <span className="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground/70">
                ещё {emojis.length - previewEmojis.length}
              </span>
            )}
          </div>
        )}

        <div className="mt-4 flex flex-col items-start gap-2 border-t border-border/50 pt-3 sm:flex-row sm:items-center">
          {isOwned ? (
            <Link
              to={`/emojis/edit/${pack.id}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border/70 bg-background px-3 text-sm font-medium text-foreground transition-colors hover:border-primary/45 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <Pencil className="h-3.5 w-3.5" />
              Редактировать
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => void handleToggleSubscribe()}
              disabled={subscribing}
              className={`inline-flex h-9 items-center gap-1.5 rounded-md px-4 text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
                isSubscribed
                  ? 'border border-border/70 bg-background text-foreground'
                  : 'bg-primary text-primary-foreground'
              }`}
            >
              {subscribing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isSubscribed ? (
                <Check className="h-4 w-4" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              {isSubscribed ? 'Установлен' : 'Установить'}
            </button>
          )}
          <span className="text-xs text-muted-foreground">
            {isOwned
              ? 'Добавляйте и редактируйте эмодзи в редакторе'
              : 'Пак появится в выборе эмодзи в редакторах и мессенджере'}
          </span>
        </div>
      </section>

      <section className="pt-5">
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <h2 className="text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground">
            Эмодзи
          </h2>
          <span className="text-[11px] tabular-nums text-muted-foreground">{emojis.length}</span>
        </div>
        <div className="rounded-lg border border-border/60 bg-card/25 p-2">
          <EmojiGrid
            emojis={emojis}
            columnsClassName="grid-cols-5 sm:grid-cols-8 md:grid-cols-10"
            empty="В паке пока нет эмодзи"
          />
        </div>
      </section>
    </main>
  );
}
