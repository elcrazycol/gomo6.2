import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Package, Plus, Search } from 'lucide-react';
import { EmojiPackCard } from '@/components/emoji/EmojiPackCard';
import { useEmojiData, type EmojiPackData } from '@/contexts/EmojiDataContext';
import { cn } from '@/lib/utils';

type Tab = 'catalog' | 'mine' | 'installed';

const TABS: { id: Tab; label: string }[] = [
  { id: 'catalog', label: 'Каталог' },
  { id: 'mine', label: 'Мои паки' },
  { id: 'installed', label: 'Установленные' },
];

export default function EmojiPacks() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { ownedPacks, subscribedPacks, isLoading: packsLoading } = useEmojiData();
  const [packs, setPacks] = useState<EmojiPackData[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  const rawTab = searchParams.get('tab');
  const tab: Tab = rawTab === 'mine' || rawTab === 'installed' ? rawTab : 'catalog';

  useEffect(() => {
    if (tab !== 'catalog') return;
    const controller = new AbortController();
    const query = search.trim();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ limit: '60' });
        if (query) params.set('q', query);
        const res = await fetch(`/api/v1/emoji_packs/catalog?${params.toString()}`, {
          credentials: 'include',
          cache: 'no-store',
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
  }, [search, tab]);

  const setTab = (next: Tab) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'catalog') params.delete('tab');
    else params.set('tab', next);
    setSearchParams(params, { replace: true });
  };

  const filterLocal = (list: EmojiPackData[]) => {
    const query = search.trim().toLowerCase();
    if (!query) return list;
    return list.filter((pack) =>
      [pack.name, pack.description ?? '', pack.author_username ?? '', pack.slug]
        .join(' ')
        .toLowerCase()
        .includes(query),
    );
  };

  const visible = useMemo(() => {
    if (tab === 'mine') return filterLocal(ownedPacks);
    if (tab === 'installed') return filterLocal(subscribedPacks);
    return packs;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, ownedPacks, subscribedPacks, packs, search]);

  const loadingNow = tab === 'catalog' ? loading : packsLoading;
  const empty = !loadingNow && visible.length === 0;
  const hasQuery = Boolean(search.trim());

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
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight">Эмодзи-паки</h1>
        <Link
          to="/emojis/create"
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <Plus className="h-4 w-4" />
          Создать
        </Link>
      </header>

      <div className="flex flex-wrap items-center gap-2 pb-3 pt-1">
        <div className="inline-flex items-center rounded-md border border-border/60 bg-muted/15 p-0.5">
          {TABS.map((item) => {
            const active = item.id === tab;
            const count =
              item.id === 'mine'
                ? ownedPacks.length
                : item.id === 'installed'
                  ? subscribedPacks.length
                  : null;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                  active
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {item.label}
                {count !== null && (
                  <span className="tabular-nums text-[10px] text-muted-foreground">{count}</span>
                )}
              </button>
            );
          })}
        </div>

        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Поиск паков"
            aria-label="Поиск паков"
            className="h-9 w-full rounded-md border border-border/60 bg-muted/15 pl-8 pr-3 text-sm outline-none placeholder:text-muted-foreground focus:border-primary/45"
          />
        </div>
      </div>

      {loadingNow && visible.length === 0 ? (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="h-[132px] animate-pulse rounded-lg bg-muted/20" />
          ))}
        </div>
      ) : empty ? (
        <div className="flex flex-col items-center rounded-lg border border-dashed border-border/60 px-4 py-12 text-center text-muted-foreground">
          <Package className="mb-2 h-7 w-7 opacity-40" strokeWidth={1.5} />
          <p className="text-sm">
            {hasQuery
              ? 'Ничего не найдено'
              : tab === 'mine'
                ? 'Вы ещё не создали ни одного пака'
                : tab === 'installed'
                  ? 'Вы не установили ни одного пака'
                  : 'Пока нет публичных паков'}
          </p>
          {!hasQuery && tab === 'mine' && (
            <Link
              to="/emojis/create"
              className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-md border border-border/70 px-3 text-xs font-semibold text-foreground transition-colors hover:border-primary/45 hover:text-primary"
            >
              <Plus className="h-3.5 w-3.5" />
              Создать пак
            </Link>
          )}
          {!hasQuery && tab === 'installed' && (
            <button
              type="button"
              onClick={() => setTab('catalog')}
              className="mt-3 inline-flex h-8 items-center rounded-md border border-border/70 px-3 text-xs font-semibold text-foreground transition-colors hover:border-primary/45 hover:text-primary"
            >
              Открыть каталог
            </button>
          )}
          {!hasQuery && tab === 'catalog' && (
            <Link
              to="/emojis/create"
              className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-md border border-border/70 px-3 text-xs font-semibold text-foreground transition-colors hover:border-primary/45 hover:text-primary"
            >
              <Plus className="h-3.5 w-3.5" />
              Создать первый
            </Link>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {visible.map((pack) => (
            <EmojiPackCard
              key={pack.id}
              pack={pack}
              variant={tab === 'mine' ? 'owned' : tab === 'installed' ? 'installed' : 'catalog'}
            />
          ))}
        </div>
      )}
    </main>
  );
}
