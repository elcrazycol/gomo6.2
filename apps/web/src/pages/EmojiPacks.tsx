import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Package, Plus, Search } from 'lucide-react';
import { EmojiPackCard } from '@/components/emoji/EmojiPackCard';
import type { EmojiPackData } from '@/contexts/EmojiDataContext';
import { normalizeStickerPack } from '@/contexts/StickerDataContext';
import { PACK_KIND_CONFIG, usePackData, type PackKind } from '@/lib/assetPacks';
import { cn } from '@/lib/utils';

type Tab = 'catalog' | 'mine' | 'installed';

const TABS: { id: Tab; label: string }[] = [
  { id: 'catalog', label: 'Каталог' },
  { id: 'mine', label: 'Мои паки' },
  { id: 'installed', label: 'Установленные' },
];

export default function EmojiPacks({ kind = 'emoji' }: { kind?: PackKind }) {
  const config = PACK_KIND_CONFIG[kind];
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { ownedPacks, subscribedPacks, isLoading: packsLoading } = usePackData(kind);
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
        const res = await fetch(`/api/v1/${config.packsTable}/catalog?${params.toString()}`, {
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal,
        });
        const json = await res.json();
        if (json?.success && Array.isArray(json.data)) {
          setPacks(
            kind === 'sticker'
              ? (json.data as Parameters<typeof normalizeStickerPack>[0][]).map(normalizeStickerPack)
              : (json.data as EmojiPackData[]),
          );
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
  }, [config.packsTable, kind, search, tab]);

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
    <main className="mx-auto w-full max-w-2xl px-4 pb-24 pt-2">
      <header className="flex items-center gap-1.5 py-2">
        <button
          type="button"
          onClick={() => navigate(-1)}
          aria-label="Назад"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ArrowLeft className="h-[18px] w-[18px]" />
        </button>
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight">{config.catalogTitle}</h1>
        <Link
          to={config.otherPath}
          className="inline-flex h-8 shrink-0 items-center rounded-full px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          {config.otherLabel}
        </Link>
        <Link
          to={`${config.basePath}/create`}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-primary/15 px-3 text-xs font-medium text-primary transition-colors hover:bg-primary/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <Plus className="h-3.5 w-3.5" />
          Создать
        </Link>
      </header>

      <div className="flex flex-col gap-2.5 pb-3 pt-1 sm:flex-row sm:items-center sm:justify-between">
        <div className="-mx-1 flex items-center gap-0.5 overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
                  'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                  active
                    ? 'bg-foreground/[0.08] text-foreground'
                    : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground',
                )}
              >
                {item.label}
                {count !== null && (
                  <span className="text-[11px] tabular-nums opacity-60">{count}</span>
                )}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Поиск паков"
            aria-label="Поиск паков"
            className="h-8 w-full rounded-full border-0 bg-foreground/[0.04] pl-8 pr-3 text-sm outline-none placeholder:text-muted-foreground focus:bg-foreground/[0.07]"
          />
        </div>
      </div>

      {loadingNow && visible.length === 0 ? (
        <div className="flex flex-col gap-1.5">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="h-[62px] animate-pulse rounded-lg bg-foreground/[0.035]" />
          ))}
        </div>
      ) : empty ? (
        <div className="flex flex-col items-center rounded-lg bg-foreground/[0.03] px-4 py-12 text-center text-muted-foreground">
          <Package className="mb-2 h-7 w-7 opacity-40" strokeWidth={1.5} />
          <p className="text-sm">
            {hasQuery
              ? 'Ничего не найдено'
              : tab === 'mine'
                ? `Вы ещё не создали ни одного ${kind === 'sticker' ? 'стикер-пака' : 'пака'}`
                : tab === 'installed'
                  ? `Вы не установили ни одного ${kind === 'sticker' ? 'стикер-пака' : 'пака'}`
                  : `Пока нет публичных ${kind === 'sticker' ? 'стикер-паков' : 'паков'}`}
          </p>
          {!hasQuery && tab === 'mine' && (
            <Link
              to={`${config.basePath}/create`}
              className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-md bg-background/60 px-3 text-xs font-semibold text-foreground transition-colors hover:bg-background"
            >
              <Plus className="h-3.5 w-3.5" />
              Создать пак
            </Link>
          )}
          {!hasQuery && tab === 'installed' && (
            <button
              type="button"
              onClick={() => setTab('catalog')}
              className="mt-3 inline-flex h-8 items-center rounded-md bg-background/60 px-3 text-xs font-semibold text-foreground transition-colors hover:bg-background"
            >
              Открыть каталог
            </button>
          )}
          {!hasQuery && tab === 'catalog' && (
            <Link
              to={`${config.basePath}/create`}
              className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-md bg-background/60 px-3 text-xs font-semibold text-foreground transition-colors hover:bg-background"
            >
              <Plus className="h-3.5 w-3.5" />
              Создать первый
            </Link>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {visible.map((pack) => (
            <EmojiPackCard
              key={pack.id}
              pack={pack}
              kind={kind}
              variant={tab === 'mine' ? 'owned' : tab === 'installed' ? 'installed' : 'catalog'}
            />
          ))}
        </div>
      )}
    </main>
  );
}
