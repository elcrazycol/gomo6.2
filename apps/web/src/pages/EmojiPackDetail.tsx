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
      const res = await fetch(`/api/v1/emoji_packs/by-slug/${encodeURIComponent(slug)}`);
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

  return (
    <main className="mx-auto w-full max-w-2xl px-4 pb-24 pt-2">
      <header className="flex items-center gap-1.5 py-2">
        <button
          type="button"
          onClick={() => navigate(-1)}
          aria-label="Назад"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ArrowLeft className="h-[18px] w-[18px]" />
        </button>
        <span className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight">Пак эмодзи</span>
      </header>

      <section className="flex flex-col items-center px-2 pb-5 pt-4 text-center">
        {pack.icon_url ? (
          <img
            src={storageUrl('emojis', pack.icon_url) || ''}
            alt={pack.name}
            className="h-20 w-20 rounded-3xl bg-muted/20 object-contain p-2"
            draggable={false}
          />
        ) : (
          <div className="grid h-20 w-20 place-items-center rounded-3xl bg-muted/20 text-muted-foreground">
            <Package className="h-8 w-8" strokeWidth={1.6} />
          </div>
        )}
        <h1 className="mt-3 max-w-full break-words text-xl font-bold tracking-tight sm:text-2xl">
          {pack.name}
        </h1>
        {pack.author_username && (
          <p className="mt-0.5 text-xs text-muted-foreground">@{pack.author_username}</p>
        )}
        {pack.description && (
          <p className="mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">
            {pack.description}
          </p>
        )}
        <div className="mt-3 flex items-center gap-3 text-xs text-muted-foreground">
          <span>{emojis.length} эмодзи</span>
          <span className="inline-flex items-center gap-1">
            <Users className="h-3.5 w-3.5" />
            {pack.subscriber_count}
          </span>
        </div>

        <div className="mt-4">
          {isOwned ? (
            <Link
              to={`/emojis/edit/${pack.id}`}
              className="inline-flex h-10 items-center gap-1.5 rounded-full border border-border/70 px-4 text-sm font-semibold text-foreground transition-colors hover:border-primary/45 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <Pencil className="h-4 w-4" />
              Редактировать пак
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => void handleToggleSubscribe()}
              disabled={subscribing}
              className={`inline-flex h-10 items-center gap-1.5 rounded-full px-5 text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
                isSubscribed
                  ? 'border border-border/70 text-foreground'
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
        </div>
      </section>

      <section className="border-t border-border/50 pt-4">
        <EmojiGrid
          emojis={emojis}
          columnsClassName="grid-cols-5 sm:grid-cols-7 md:grid-cols-8"
          empty="В паке пока нет эмодзи"
        />
      </section>
    </main>
  );
}
