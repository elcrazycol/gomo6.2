import { useEffect, useState, useCallback } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { ArrowLeft, ChevronRight, Download, Loader2, Package, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/integrations/api/compat';
import { useEmojiData } from '@/contexts/EmojiDataContext';
import { storageUrl } from '@/utils/storage';

interface PackData {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  icon_url: string | null;
  emoji_count: number;
  subscriber_count: number;
}

function PackIcon({ pack, size = 'md' }: { pack: Pick<PackData, 'icon_url' | 'name'>; size?: 'md' | 'sm' }) {
  const cls = size === 'md' ? 'h-11 w-11 rounded-2xl' : 'h-9 w-9 rounded-xl';
  if (pack.icon_url) {
    return (
      <img
        src={storageUrl('emojis', pack.icon_url) || ''}
        alt={pack.name}
        loading="lazy"
        draggable={false}
        className={`${cls} shrink-0 select-none bg-muted/20 object-contain p-1`}
      />
    );
  }
  return (
    <div className={`${cls} grid shrink-0 place-items-center bg-muted/20 text-muted-foreground`}>
      <Package className={size === 'md' ? 'h-5 w-5' : 'h-4 w-4'} strokeWidth={1.7} />
    </div>
  );
}

export default function EmojiMyPacks() {
  const navigate = useNavigate();
  const { subscribedPacks, unsubscribeFromPack } = useEmojiData();
  const [myPacks, setMyPacks] = useState<PackData[]>([]);
  const [loading, setLoading] = useState(true);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const { data: { user } } = await api.auth.getUser();
      if (!user) {
        navigate('/auth');
        return;
      }
      const { data } = await api
        .from('emoji_packs')
        .select('*')
        .eq('author_id', user.id)
        .order('created_at', { ascending: false });
      setMyPacks((data || []) as PackData[]);
    } catch (err) {
      console.error('Error loading packs:', err);
    } finally {
      setLoading(false);
    }
  }, [navigate]);

  useEffect(() => { void loadData(); }, [loadData]);

  const handleUninstall = async (packId: string) => {
    setRemovingId(packId);
    try {
      const ok = await unsubscribeFromPack(packId);
      toast.success(ok ? 'Пак убран из установленных' : 'Не удалось убрать пак');
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <main className="mx-auto w-full max-w-xl px-4 pb-24 pt-2">
      <header className="flex items-center gap-1.5 py-2">
        <button
          type="button"
          onClick={() => navigate(-1)}
          aria-label="Назад"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ArrowLeft className="h-[18px] w-[18px]" />
        </button>
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight">Мои паки</h1>
        <Link
          to="/emojis/create"
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-primary px-3.5 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <Plus className="h-4 w-4" />
          Создать
        </Link>
      </header>

      <section className="pt-4">
        <div className="mb-1 flex items-center justify-between gap-2 px-1">
          <h2 className="text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground">
            Созданные
          </h2>
          <span className="text-[11px] tabular-nums text-muted-foreground">{myPacks.length}</span>
        </div>

        {loading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : myPacks.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border/60 px-4 py-10 text-center">
            <p className="text-sm text-muted-foreground">Вы ещё не создали ни одного пака</p>
            <Link
              to="/emojis/create"
              className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-full border border-border/70 px-4 text-xs font-semibold text-foreground transition-colors hover:border-primary/45 hover:text-primary"
            >
              <Plus className="h-4 w-4" />
              Создать пак
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-border/40">
            {myPacks.map((pack) => (
              <Link
                key={pack.id}
                to={`/emojis/edit/${pack.id}`}
                className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-muted/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <PackIcon pack={pack} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{pack.name}</div>
                  <div className="mt-0.5 truncate text-xs text-muted-foreground">
                    {pack.emoji_count} эмодзи · {pack.subscriber_count} подписчиков
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60" />
              </Link>
            ))}
          </div>
        )}
      </section>

      <section className="pt-8">
        <div className="mb-1 flex items-center justify-between gap-2 px-1">
          <h2 className="text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground">
            Установленные
          </h2>
          <span className="text-[11px] tabular-nums text-muted-foreground">{subscribedPacks.length}</span>
        </div>

        {subscribedPacks.length === 0 ? (
          <div className="flex flex-col items-center rounded-2xl border border-dashed border-border/60 px-4 py-10 text-center">
            <Download className="mb-2 h-6 w-6 text-muted-foreground/60" strokeWidth={1.6} />
            <p className="text-sm text-muted-foreground">Вы не установили ни одного пака</p>
            <Link
              to="/emojis"
              className="mt-3 inline-flex h-9 items-center rounded-full border border-border/70 px-4 text-xs font-semibold text-foreground transition-colors hover:border-primary/45 hover:text-primary"
            >
              Найти паки
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-border/40">
            {subscribedPacks.map((pack) => (
              <div key={pack.id} className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-2.5">
                <PackIcon pack={pack} />
                <Link to={`/emojis/pack/${pack.slug}`} className="min-w-0 flex-1 py-0.5">
                  <div className="truncate text-sm font-medium">{pack.name}</div>
                  <div className="mt-0.5 truncate text-xs text-muted-foreground">
                    {pack.emoji_count} эмодзи
                  </div>
                </Link>
                <button
                  type="button"
                  onClick={() => void handleUninstall(pack.id)}
                  disabled={removingId === pack.id}
                  className="inline-flex h-8 shrink-0 items-center rounded-full px-2.5 text-xs text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                >
                  {removingId === pack.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Убрать'}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
