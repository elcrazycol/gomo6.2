import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { motion, useReducedMotion } from "motion/react";
import { Loader2, Search } from "lucide-react";
import {
  SPATIAL_OFFSET,
  spatialEnter,
  springFor,
  travelDirection,
} from "@/lib/motion";
import type { GlobalSearchResult } from "@/utils/globalSearch";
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
  type RecentSearchEntity,
  type SearchCategory,
} from "@/utils/searchHistory";
import {
  SearchQuickPeerCircle,
  SearchResultRow,
  SearchSectionBar,
} from "@/components/search/SearchResultRow";

export interface TelegramSearchPanelProps {
  query: string;
  loading: boolean;
  results: GlobalSearchResult;
  /** Distinguish pill layoutIds when mobile and desktop exist in the tree. */
  instanceId?: string;
  /** Controlled or uncontrolled category tab. */
  category?: SearchCategory;
  onCategoryChange?: (category: SearchCategory) => void;
  /** Called when the user picks a result link (both click and touch pointerup). */
  onNavigateHref: (href: string, touchTriggered?: boolean) => void;
  /** Called when the user clicks "Показать все результаты". */
  onShowAllResults: (category?: SearchCategory) => void;
  /** Ref to the active search input so scrolling the list can dismiss the mobile keyboard. */
  inputRef?: React.RefObject<HTMLInputElement | null>;
  className?: string;
}

export const SEARCH_CATEGORIES: ReadonlyArray<{
  id: SearchCategory;
  labelKey: string;
  fallback: string;
}> = [
  { id: "all", labelKey: "nav.searchTabAll", fallback: "Все" },
  { id: "users", labelKey: "nav.users", fallback: "Пользователи" },
  { id: "boards", labelKey: "nav.boardsAndSubs", fallback: "Доски и G-сабы" },
  { id: "threads", labelKey: "nav.threads", fallback: "Записи" },
  { id: "posts", labelKey: "nav.posts", fallback: "Посты" },
  { id: "wall_posts", labelKey: "nav.wallPosts", fallback: "Записи на стене" },
];

type NormalisedItem = Omit<RecentSearchEntity, "key" | "visitedAt">;

const scrollTimers = new WeakMap<HTMLElement, number>();

export function markElementScrolling(element: HTMLElement | null) {
  if (!element || typeof window === "undefined") return;
  element.dataset.scrolling = "true";
  const prev = scrollTimers.get(element);
  if (prev !== undefined) window.clearTimeout(prev);
  const timer = window.setTimeout(() => {
    delete element.dataset.scrolling;
    scrollTimers.delete(element);
  }, 450);
  scrollTimers.set(element, timer);
}

export function TelegramSearchPanel({
  query,
  loading,
  results,
  instanceId = "default",
  category: controlledCategory,
  onCategoryChange,
  onNavigateHref,
  onShowAllResults,
  inputRef,
  className = "",
}: TelegramSearchPanelProps) {
  const { t } = useTranslation();
  const reduceMotion = useReducedMotion();
  const recentItems = useRecentSearchItems();

  const [internalCategory, setInternalCategory] = useState<SearchCategory>("all");
  const [prevCategoryIndex, setPrevCategoryIndex] = useState(0);
  const hasSwitchedCategoryRef = useRef(false);

  const activeCategory = controlledCategory ?? internalCategory;
  const activeCategoryIndex = Math.max(
    0,
    SEARCH_CATEGORIES.findIndex((c) => c.id === activeCategory),
  );
  const direction = travelDirection(prevCategoryIndex, activeCategoryIndex);

  const selectCategory = (next: SearchCategory) => {
    const nextIdx = SEARCH_CATEGORIES.findIndex((c) => c.id === next);
    setPrevCategoryIndex(activeCategoryIndex);
    hasSwitchedCategoryRef.current = true;
    if (onCategoryChange) onCategoryChange(next);
    else setInternalCategory(next);
    if (nextIdx === -1) setPrevCategoryIndex(0);
  };

  // Map every currently rendered href → item metadata so a touch pointerup on
  // an anchor can record the visit in history before navigating.
  const itemByHrefRef = useRef<Map<string, NormalisedItem>>(new Map());

  const userItems = useMemo(() => results.users.map(recentFromUser), [results.users]);
  const boardItems = useMemo(() => results.boards.map(recentFromBoard), [results.boards]);
  const threadItems = useMemo(() => results.threads.map(recentFromThread), [results.threads]);
  const postItems = useMemo(() => results.posts.map(recentFromPost), [results.posts]);
  const wallPostItems = useMemo(
    () => results.wall_posts.map(recentFromWallPost),
    [results.wall_posts],
  );

  const trimmedQuery = query.trim();
  const hasSearchQuery = trimmedQuery.length >= 2;

  const filteredRecents = useMemo(
    () => filterRecentSearchItems(recentItems, trimmedQuery, activeCategory),
    [recentItems, trimmedQuery, activeCategory],
  );

  const quickPeers = useMemo(() => {
    if (hasSearchQuery) return [];
    if (activeCategory !== "all" && activeCategory !== "users" && activeCategory !== "boards") {
      return [];
    }
    const peers = getQuickPeerItems(recentItems);
    if (activeCategory === "users") return peers.filter((p) => p.kind === "user");
    if (activeCategory === "boards") return peers.filter((p) => p.kind === "board");
    return peers;
  }, [hasSearchQuery, activeCategory, recentItems]);

  const sections = useMemo(() => {
    const allSections: Array<{
      id: Exclude<SearchCategory, "all">;
      title: string;
      items: NormalisedItem[];
      previewCap: number;
    }> = [
      { id: "users", title: t("nav.users"), items: userItems, previewCap: 4 },
      { id: "boards", title: t("nav.boardsAndSubs"), items: boardItems, previewCap: 4 },
      { id: "threads", title: t("nav.threads"), items: threadItems, previewCap: 4 },
      { id: "posts", title: t("nav.posts"), items: postItems, previewCap: 4 },
      { id: "wall_posts", title: t("nav.wallPosts"), items: wallPostItems, previewCap: 4 },
    ];

    if (activeCategory === "all") {
      return allSections.filter((s) => s.items.length > 0);
    }
    return allSections.filter((s) => s.id === activeCategory && s.items.length > 0);
  }, [activeCategory, userItems, boardItems, threadItems, postItems, wallPostItems, t]);

  const totalCategoryHits = useMemo(
    () => sections.reduce((acc, section) => acc + section.items.length, 0),
    [sections],
  );

  const totalAllHits =
    userItems.length +
    boardItems.length +
    threadItems.length +
    postItems.length +
    wallPostItems.length;

  // Keep href → item lookup warm for touch pointerup navigation.
  const hrefMap = new Map<string, NormalisedItem>();
  for (const r of recentItems) hrefMap.set(r.href, r);
  for (const s of [userItems, boardItems, threadItems, postItems, wallPostItems]) {
    for (const item of s) hrefMap.set(item.href, item);
  }
  itemByHrefRef.current = hrefMap;

  // ── Touch tap handling (preserves iOS/Android tap reliability) ─────────────
  const tapStartRef = useRef<{ x: number; y: number; at: number; id: number } | null>(null);

  const handlePointerDown = (event: ReactPointerEvent) => {
    if (event.pointerType === "mouse") return;
    tapStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      at: Date.now(),
      id: event.pointerId,
    };
  };

  const handlePointerUp = (event: ReactPointerEvent) => {
    const start = tapStartRef.current;
    tapStartRef.current = null;
    if (event.pointerType === "mouse" || !start || start.id !== event.pointerId) return;
    const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
    if (moved > 12 || Date.now() - start.at > 900) return;

    const target = event.target as HTMLElement | null;
    // Ignore taps on buttons (category pills, clear/remove buttons, "show all").
    if (target?.closest("button")) return;

    const anchor = target?.closest?.("a[href]");
    const href = anchor?.getAttribute("href");
    if (!anchor || !href || !href.startsWith("/")) return;

    const meta = itemByHrefRef.current.get(href);
    if (meta) recordSearchVisit(meta);
    onNavigateHref(href, true);
  };

  const handleItemSelect = (item: NormalisedItem) => {
    recordSearchVisit(item);
    onNavigateHref(item.href, false);
  };

  const handleScrollList = (event: React.UIEvent<HTMLDivElement>) => {
    markElementScrolling(event.currentTarget);
    if (
      inputRef?.current &&
      typeof document !== "undefined" &&
      document.activeElement === inputRef.current
    ) {
      // Dismiss soft keyboard when user scrolls through results on mobile.
      // AppLayout's blur guard keeps the search panel open.
      inputRef.current.blur();
    }
  };

  const categoryCounts: Record<SearchCategory, number> = {
    all: totalAllHits,
    users: userItems.length,
    boards: boardItems.length,
    threads: threadItems.length,
    posts: postItems.length,
    wall_posts: wallPostItems.length,
  };

  return (
    <div
      className={`flex flex-col overflow-hidden bg-background sm:bg-card text-foreground ${className}`}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
    >
      {/* Telegram capsule category bar */}
      <div className="px-3 pt-2 pb-2 border-b border-border/50 bg-card">
        <div
          role="tablist"
          aria-label="Категории поиска"
          onScroll={(e) => markElementScrolling(e.currentTarget)}
          className="flex items-center gap-1 overflow-x-auto scrollbar-on-scroll rounded-full bg-muted p-1 border border-border/50"
        >
          {SEARCH_CATEGORIES.map((tab) => {
            const isActive = activeCategory === tab.id;
            const count = hasSearchQuery ? categoryCounts[tab.id] : 0;
            const label = t(tab.labelKey, tab.fallback);
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-testid={`search-tab-${tab.id}`}
                onClick={() => selectCategory(tab.id)}
                className={`relative shrink-0 rounded-full px-3.5 py-1.5 text-[13px] font-semibold leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  isActive
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {isActive && (
                  <motion.span
                    layoutId={`telegram-search-pill-${instanceId}`}
                    transition={springFor("snappy", reduceMotion)}
                    className="pointer-events-none absolute inset-0 rounded-full bg-primary/20 ring-1 ring-inset ring-primary/30 shadow-xs"
                  />
                )}
                <span className="relative z-10 inline-flex items-center gap-1.5">
                  <span>{label}</span>
                  {hasSearchQuery && tab.id !== "all" && count > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.2 text-[11px] font-medium ${
                        isActive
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
      </div>

      {/* Scrollable results body */}
      <div
        onScroll={handleScrollList}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain scrollbar-on-scroll"
      >
        <motion.div
          key={activeCategory}
          {...spatialEnter(
            direction,
            SPATIAL_OFFSET.tab,
            reduceMotion,
            hasSwitchedCategoryRef.current,
          )}
          transition={springFor("standard", reduceMotion)}
        >
          {!hasSearchQuery ? (
            /* ── State B: Empty query (Telegram Screenshot 2) ─────────────── */
            <div>
              {quickPeers.length > 0 && (
                <div
                  data-testid="search-quick-peers"
                  onScroll={(e) => markElementScrolling(e.currentTarget)}
                  className="flex items-center gap-2 overflow-x-auto scrollbar-on-scroll px-3.5 py-3 border-b border-border/30"
                >
                  {quickPeers.map((peer) => (
                    <SearchQuickPeerCircle
                      key={peer.key}
                      item={peer}
                      onSelect={handleItemSelect}
                    />
                  ))}
                </div>
              )}

              {filteredRecents.length > 0 ? (
                <div>
                  <SearchSectionBar
                    title={t("nav.recentSearches", "Недавние")}
                    actionLabel={t("nav.clearAll", "Очистить все")}
                    onAction={clearRecentSearchItems}
                    actionTestId="search-clear-recents"
                  />
                  <div className="divide-y divide-border/35">
                    {filteredRecents.map((item) => (
                      <SearchResultRow
                        key={item.key}
                        item={item}
                        query={trimmedQuery}
                        onSelect={handleItemSelect}
                        onRemove={() => removeRecentSearchItem(item.key)}
                      />
                    ))}
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
                  <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-muted/70 text-muted-foreground">
                    <Search className="h-5 w-5" />
                  </div>
                  <p className="text-sm font-medium text-foreground/90">
                    {t("nav.searchEmptyTitle", "Быстрый поиск по gomo6")}
                  </p>
                  <p className="mt-1 max-w-xs text-xs text-muted-foreground">
                    {t(
                      "nav.searchEmptyHint",
                      "Люди, G-сабы, доски, записи и комментарии — начни вводить минимум 2 символа",
                    )}
                  </p>
                </div>
              )}
            </div>
          ) : (
            /* ── State C: Live query (Telegram Screenshot 3) ──────────────── */
            <div>
              {/* Tier 1: Instant matching recents */}
              {filteredRecents.length > 0 && (
                <div>
                  <SearchSectionBar
                    title={t("nav.recentSearches", "Недавние")}
                    actionLabel={t("nav.clearShort", "Очистить")}
                    onAction={clearRecentSearchItems}
                    actionTestId="search-clear-recents"
                  />
                  <div className="divide-y divide-border/35">
                    {filteredRecents.slice(0, 3).map((item) => (
                      <SearchResultRow
                        key={`recent-${item.key}`}
                        item={item}
                        query={trimmedQuery}
                        onSelect={handleItemSelect}
                        onRemove={() => removeRecentSearchItem(item.key)}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Tier 2: Global search results */}
              <SearchSectionBar
                title={t("nav.globalSearch", "Глобальный поиск")}
                actionLabel={
                  totalAllHits > 0 ? t("nav.showMore", "Показать больше") : undefined
                }
                onAction={
                  totalAllHits > 0
                    ? () => onShowAllResults(activeCategory)
                    : undefined
                }
                actionTestId="search-show-more-header"
              />

              {loading && totalCategoryHits === 0 ? (
                <div className="flex items-center justify-center gap-2 px-4 py-8 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin text-primary" />
                  <span>{t("nav.searching")}</span>
                </div>
              ) : totalCategoryHits === 0 ? (
                <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                  {t("nav.nothingFound")}
                </div>
              ) : (
                <div>
                  {sections.map((section) => {
                    const visibleItems =
                      activeCategory === "all"
                        ? section.items.slice(0, section.previewCap)
                        : section.items;
                    const hasMoreInCategory =
                      activeCategory === "all" &&
                      section.items.length > section.previewCap;

                    return (
                      <div key={section.id}>
                        {activeCategory === "all" && sections.length > 1 && (
                          <div className="flex items-center justify-between bg-muted/25 px-4 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/90 border-b border-border/25">
                            <span>{section.title}</span>
                            {hasMoreInCategory && (
                              <button
                                type="button"
                                onClick={() => selectCategory(section.id)}
                                className="normal-case tracking-normal text-[12px] font-medium text-primary hover:underline"
                              >
                                {t("nav.showMore", "Показать больше")}
                              </button>
                            )}
                          </div>
                        )}
                        <div className="divide-y divide-border/35">
                          {visibleItems.map((item) => (
                            <SearchResultRow
                              key={`${section.id}-${item.id}`}
                              item={item}
                              query={trimmedQuery}
                              onSelect={handleItemSelect}
                            />
                          ))}
                        </div>
                      </div>
                    );
                  })}

                  <div className="p-3 border-t border-border/35 bg-card/40">
                    <button
                      type="button"
                      onClick={() => onShowAllResults(activeCategory)}
                      className="w-full rounded-full bg-muted/70 hover:bg-muted px-4 py-2 text-center text-[13px] font-semibold text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {t("nav.showAllResults")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </motion.div>
      </div>
    </div>
  );
}
