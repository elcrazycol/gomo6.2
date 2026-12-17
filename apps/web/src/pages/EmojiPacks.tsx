import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Package, Plus, Search } from 'lucide-react';
import { EmojiPackCard } from '@/components/emoji/EmojiPackCard';
import type { EmojiPackData } from '@/contexts/EmojiDataContext';

export default function EmojiPacks() {
  const navigate = useNavigate();
  const [packs, setPacks] = useState<EmojiPackData[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const query = search.trim();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ limit: '30' });
        if (query) params.set('q', query);
        const res = await fetch(`/api/v1/emoji_packs/catalog?${params.toString()}`, {
          credentials: 'include',
          signal: controller.signal,
        });
        const json = await res.json();
        if (json?.success && Array.isArray(json.data)) {
          setPacks(json.data as EmojiPackData[]);
        }
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') {
          console.error('Error loading packs:', err);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, query ? 180 : 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [search]);

  const empty = !loading && packs.length === 0;

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-24 pt-2">
      <header className="flex items-center gap-1.5 py-2">
        <button
          type="button"
          onClick={() => navigate(-1)}
          aria-label="Назад"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ArrowLeft className="h-[18px] w-[18px]" />
        </button>
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight">Эмодзи</h1>
        <Link
          to="/emojis/my"
          title="Мои паки"
          aria-label="Мои паки"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <Package className="h-[18px] w-[18px]" />
        </Link>
        <Link
          to="/emojis/create"
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-primary px-3.5 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <Plus className="h-4 w-4" />
          Создать
        </Link>
      </header>

      <div className="relative pb-4 pt-2">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Поиск по названию, описанию или автору"
          aria-label="Поиск паков"
          className="h-11 w-full rounded-2xl border border-border/60 bg-muted/15 pl-9 pr-3 text-sm outline-none placeholder:text-muted-foreground focus:border-primary/45"
        />
      </div>

      {loading && packs.length === 0 ? (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="h-[124px] animate-pulse rounded-2xl bg-muted/20" />
          ))}
        </div>
      ) : empty ? (
        <div className="flex flex-col items-center py-16 text-center text-muted-foreground">
          <Package className="mb-3 h-9 w-9 opacity-40" strokeWidth={1.5} />
          <p className="text-sm">{search.trim() ? 'Ничего не найдено' : 'Пока нет публичных паков'}</p>
          <Link
            to="/emojis/create"
            className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-full border border-border/70 px-4 text-xs font-semibold text-foreground transition-colors hover:border-primary/45 hover:text-primary"
          >
            <Plus className="h-4 w-4" />
            Создать первый
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {packs.map((pack) => (
            <EmojiPackCard key={pack.id} pack={pack} />
          ))}
        </div>
      )}
    </main>
  );
}
