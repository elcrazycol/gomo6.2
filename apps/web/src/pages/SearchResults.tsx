import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { motion, useReducedMotion } from "motion/react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { searchGlobal, type GlobalSearchResult, type SearchFilters } from "@/utils/globalSearch";
import { Loader2, Search, X } from "lucide-react";
import { springFor } from "@/lib/motion";
import {
  clearRecentSearchItems,
  filterRecentSearchItems,
  getQuickPeerItems,
  recentFromBoard,
  recentFromPost,
  recentFromThread,
  recentFromUser,
  recentFromWallPost,
  recordSearchVisit,
  removeRecentSearchItem,
  useRecentSearchItems,
  type SearchCategory,
} from "@/utils/searchHistory";
import {
  SearchQuickPeerCircle,
  SearchResultRow,
  SearchSectionBar,
} from "@/components/search/SearchResultRow";
import { markElementScrolling } from "@/components/search/TelegramSearchPanel";

const CATEGORY_TABS: ReadonlyArray<{ value: SearchCategory; label: string }> = [
  { value: "all", label: "Все" },
  { value: "users", label: "Люди" },
  { value: "boards", label: "Доски и G-сабы" },
  { value: "threads", label: "Записи" },
  { value: "posts", label: "Посты" },
  { value: "wall_posts", label: "Стена" },
] as const;

const SINCE_OPTIONS = [
  { value: "any", label: "За всё время" },
  { value: "24h", label: "За сутки" },
  { value: "7d", label: "За неделю" },
  { value: "30d", label: "За месяц" },
  { value: "1y", label: "За год" },
] as const;

const SORT_OPTIONS = [
  { value: "relevance", label: "По релевантности" },
  { value: "recent", label: "Сначала новые" },
] as const;

const EMPTY: GlobalSearchResult = { users: [], boards: [], threads: [], posts: [], wall_posts: [] };

const SearchResults = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const reduceMotion = useReducedMotion();
  const recentItems = useRecentSearchItems();

  const currentQuery = (searchParams.get("q") || "").trim();
  const typeParam = searchParams.get("type") || "";
  const sortParam = searchParams.get("sort") || "";
  const sinceParam = searchParams.get("since") || "";
  const authorParam = searchParams.get("author") || "";

  const [queryDraft, setQueryDraft] = useState(currentQuery);
  const [authorDraft, setAuthorDraft] = useState(authorParam);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<GlobalSearchResult>(EMPTY);

  const activeTypes = useMemo(
    () => typeParam.split(",").map((t) => t.trim()).filter(Boolean),
    [typeParam],
  );

  const activeCategory: SearchCategory = useMemo(() => {
    if (activeTypes.length === 1) {
      const candidate = activeTypes[0] as SearchCategory;
      if (CATEGORY_TABS.some((t) => t.value === candidate)) return candidate;
    }
    return "all";
  }, [activeTypes]);

  const hasFilters = activeTypes.length > 0 || !!sortParam || !!sinceParam || !!authorParam;

  useEffect(() => {
    setQueryDraft(currentQuery);
  }, [currentQuery]);

  useEffect(() => {
    setAuthorDraft(authorParam);
  }, [authorParam]);

  // Filters live in the URL, so a link to a filtered search is shareable and the
  // query re-runs whenever any of them changes.
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (currentQuery.length < 2) {
        setResults(EMPTY);
        setLoading(false);
        return;
      }
      setLoading(true);
      const filters: SearchFilters = {
        types: typeParam ? typeParam.split(",").map((t) => t.trim()).filter(Boolean) : undefined,
        author: authorParam || undefined,
        since: sinceParam || undefined,
        sort: sortParam === "recent" ? "recent" : undefined,
      };
      const data = await searchGlobal(
        currentQuery,
        { users: 24, boards: 24, threads: 60, posts: 30, wall_posts: 30 },
        filters,
      );
      if (cancelled) return;
      setResults(data);
      setLoading(false);
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [currentQuery, typeParam, sortParam, sinceParam, authorParam]);

  const userItems = useMemo(() => results.users.map(recentFromUser), [results.users]);
  const boardItems = useMemo(() => results.boards.map(recentFromBoard), [results.boards]);
  const threadItems = useMemo(() => results.threads.map(recentFromThread), [results.threads]);
  const postItems = useMemo(() => results.posts.map(recentFromPost), [results.posts]);
  const wallPostItems = useMemo(
    () => results.wall_posts.map(recentFromWallPost),
    [results.wall_posts],
  );

  const total =
    userItems.length +
    boardItems.length +
    threadItems.length +
    postItems.length +
    wallPostItems.length;

  const countsByCategory: Record<SearchCategory, number> = {
    all: total,
    users: userItems.length,
    boards: boardItems.length,
    threads: threadItems.length,
    posts: postItems.length,
    wall_posts: wallPostItems.length,
  };

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    setSearchParams(next);
  };

  const selectCategory = (category: SearchCategory) => {
    updateParam("type", category === "all" ? "" : category);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = new URLSearchParams(searchParams);
    const term = queryDraft.trim();
    if (term.length >= 2) next.set("q", term);
    else next.delete("q");

    const author = authorDraft.trim();
    if (author) next.set("author", author);
    else next.delete("author");

    setSearchParams(next);
  };

  const quickPeers = useMemo(() => getQuickPeerItems(recentItems), [recentItems]);
  const filteredRecents = useMemo(
    () => filterRecentSearchItems(recentItems, currentQuery, activeCategory),
    [recentItems, currentQuery, activeCategory],
  );

  const visibleSections = useMemo(() => {
    const all = [
      { id: "users" as const, title: "Пользователи", items: userItems },
      { id: "boards" as const, title: "Доски и G-сабы", items: boardItems },
      { id: "threads" as const, title: "Записи", items: threadItems },
      { id: "posts" as const, title: "Посты", items: postItems },
      { id: "wall_posts" as const, title: "Записи на стене", items: wallPostItems },
    ];
    if (activeCategory === "all") return all.filter((s) => s.items.length > 0);
    return all.filter((s) => s.id === activeCategory && s.items.length > 0);
  }, [activeCategory, userItems, boardItems, threadItems, postItems, wallPostItems]);

  return (
    <div className="max-w-3xl mx-auto p-3 sm:p-6 space-y-4">
      {/* Telegram-style search header card */}
      <div className="rounded-2xl border border-border/70 bg-card/95 backdrop-blur shadow-sm overflow-hidden">
        <div className="p-3 sm:p-4 space-y-3">
          {/* Capsule search input */}
          <form onSubmit={submit} className="flex items-center gap-2">
            <div className="relative flex flex-1 items-center rounded-full bg-muted/70 border border-border/50 px-3.5 h-10">
              <Search className="w-4 h-4 text-muted-foreground shrink-0 mr-2.5" />
              <Input
                value={queryDraft}
                onChange={(e) => setQueryDraft(e.target.value)}
                placeholder="Поиск: пользователь, доска, g-саб, запись..."
                className="h-9 flex-1 pl-0 pr-2 border-0 bg-transparent shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 text-[15px]"
              />
              {queryDraft && (
                <button
                  type="button"
                  aria-label="Очистить запрос"
                  onClick={() => setQueryDraft("")}
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <Button type="submit" className="rounded-full px-5 h-10">
              Найти
            </Button>
          </form>

          {/* Capsule category tabs */}
          <div
            role="tablist"
            aria-label="Категории поиска"
            onScroll={(e) => markElementScrolling(e.currentTarget)}
            className="flex items-center gap-1 overflow-x-auto scrollbar-on-scroll rounded-full bg-muted p-1 border border-border/50"
          >
            {CATEGORY_TABS.map((tab) => {
              const active = activeCategory === tab.value;
              const count = currentQuery.length >= 2 ? countsByCategory[tab.value] : 0;
              return (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => selectCategory(tab.value)}
                  className={`relative shrink-0 rounded-full px-3.5 py-1.5 text-[13px] font-semibold leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    active ? "text-primary" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="search-page-category-pill"
                      transition={springFor("snappy", reduceMotion)}
                      className="pointer-events-none absolute inset-0 rounded-full bg-primary/20 ring-1 ring-inset ring-primary/30"
                    />
                  )}
                  <span className="relative z-10 inline-flex items-center gap-1.5">
                    <span>{tab.label}</span>
                    {currentQuery.length >= 2 && count > 0 && (
                      <span
                        className={`rounded-full px-1.5 text-[11px] font-medium ${
                          active
                            ? "bg-primary/20 text-primary"
                            : "bg-foreground/10 text-muted-foreground"
                        }`}
                      >
                        {count}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Full-page filters: period, sort, author */}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <Select
              value={sinceParam || "any"}
              onValueChange={(value) => updateParam("since", value === "any" ? "" : value)}
            >
              <SelectTrigger className="h-8 w-[145px] rounded-full text-xs bg-muted/40 border-border/50">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SINCE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={sortParam || "relevance"}
              onValueChange={(value) => updateParam("sort", value === "relevance" ? "" : value)}
            >
              <SelectTrigger className="h-8 w-[165px] rounded-full text-xs bg-muted/40 border-border/50">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SORT_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Input
              value={authorDraft}
              onChange={(e) => setAuthorDraft(e.target.value)}
              placeholder="Автор (ник)"
              className="h-8 w-[155px] rounded-full text-xs bg-muted/40 border-border/50"
              aria-label="Фильтр по автору"
            />

            {hasFilters && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 rounded-full text-xs text-muted-foreground"
                onClick={() => setSearchParams(currentQuery ? { q: currentQuery } : {})}
              >
                <X className="w-3 h-3 mr-1" />
                Сбросить
              </Button>
            )}
          </div>
        </div>

        {/* Results stream inside the same unified surface */}
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 border-t border-border/40 text-sm text-muted-foreground">
            <Loader2 className="w-5 h-5 animate-spin text-primary" />
            <span>Ищу...</span>
          </div>
        ) : currentQuery.length < 2 ? (
          <div className="border-t border-border/40">
            {quickPeers.length > 0 && (
              <div
                onScroll={(e) => markElementScrolling(e.currentTarget)}
                className="flex items-center gap-2 overflow-x-auto scrollbar-on-scroll px-3.5 py-3 border-b border-border/30"
              >
                {quickPeers.map((peer) => (
                  <SearchQuickPeerCircle
                    key={peer.key}
                    item={peer}
                    onSelect={(item) => recordSearchVisit(item)}
                  />
                ))}
              </div>
            )}

            {filteredRecents.length > 0 ? (
              <div>
                <SearchSectionBar
                  title="Недавние"
                  actionLabel="Очистить все"
                  onAction={clearRecentSearchItems}
                />
                <div className="divide-y divide-border/35">
                  {filteredRecents.map((item) => (
                    <SearchResultRow
                      key={item.key}
                      item={item}
                      onSelect={(selected) => recordSearchVisit(selected)}
                      onRemove={() => removeRecentSearchItem(item.key)}
                    />
                  ))}
                </div>
              </div>
            ) : (
              <div className="py-10 px-4 text-center text-sm text-muted-foreground">
                Введи минимум 2 символа
              </div>
            )}
          </div>
        ) : total === 0 || visibleSections.length === 0 ? (
          <div className="border-t border-border/40 py-12 px-4 text-center text-sm text-muted-foreground">
            Ничего не найдено
          </div>
        ) : (
          <div className="border-t border-border/40">
            {visibleSections.map((section) => (
              <div key={section.id}>
                <SearchSectionBar
                  title={`${section.title} (${section.items.length})`}
                  actionLabel={
                    activeCategory === "all" && section.items.length > 6
                      ? "Только эта категория"
                      : undefined
                  }
                  onAction={
                    activeCategory === "all" && section.items.length > 6
                      ? () => selectCategory(section.id)
                      : undefined
                  }
                />
                <div className="divide-y divide-border/35">
                  {section.items.map((item) => (
                    <SearchResultRow
                      key={`${section.id}-${item.id}`}
                      item={item}
                      query={currentQuery}
                      onSelect={(selected) => recordSearchVisit(selected)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default SearchResults;
