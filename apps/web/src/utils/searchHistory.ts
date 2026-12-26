import { useSyncExternalStore } from "react";
import { entityParam, profileUrl, wallPostUrl } from "@/utils/entityUrl";
import type {
  SearchGomoSub,
  SearchPost,
  SearchThread,
  SearchUser,
  SearchWallPost,
} from "@/utils/globalSearch";

export type SearchCategory = "all" | "users" | "boards" | "threads" | "posts" | "wall_posts";

export type RecentEntityKind = "user" | "board" | "thread" | "post" | "wall_post";

export interface RecentSearchEntity {
  /** Stable deduplication key: `${kind}:${id}`. */
  key: string;
  kind: RecentEntityKind;
  id: string;
  title: string;
  subtitle: string;
  /** Optional handle/slug used for circle caption & secondary matching. */
  handle?: string | null;
  avatarUrl?: string | null;
  userId?: string | null;
  isGomosub?: boolean | null;
  href: string;
  visitedAt: number;
}

const STORAGE_KEY = "gomo6:search-recent:v1";
const MAX_RECENT_ITEMS = 20;
const MAX_QUICK_PEERS = 12;

let cachedRaw: string | null = null;
let cachedItems: RecentSearchEntity[] = [];
const listeners = new Set<() => void>();

function emitChange() {
  for (const listener of listeners) {
    listener();
  }
}

function isValidItem(value: unknown): value is RecentSearchEntity {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<RecentSearchEntity>;
  return (
    typeof item.key === "string" &&
    typeof item.kind === "string" &&
    typeof item.id === "string" &&
    typeof item.title === "string" &&
    typeof item.subtitle === "string" &&
    typeof item.href === "string" &&
    typeof item.visitedAt === "number"
  );
}

export function getRecentSearchItems(): RecentSearchEntity[] {
  if (typeof window === "undefined") return cachedItems;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cachedItems;
    cachedRaw = raw;
    if (!raw) {
      cachedItems = [];
      return cachedItems;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedItems = [];
      return cachedItems;
    }
    cachedItems = parsed.filter(isValidItem).slice(0, MAX_RECENT_ITEMS);
    return cachedItems;
  } catch {
    cachedItems = [];
    return cachedItems;
  }
}

function writeItems(next: RecentSearchEntity[]): RecentSearchEntity[] {
  const clamped = next.slice(0, MAX_RECENT_ITEMS);
  cachedItems = clamped;
  if (typeof window !== "undefined") {
    try {
      const serialised = JSON.stringify(clamped);
      cachedRaw = serialised;
      window.localStorage.setItem(STORAGE_KEY, serialised);
    } catch {
      // Ignore quota / storage errors
    }
  }
  emitChange();
  return clamped;
}

export function recordSearchVisit(
  input: Omit<RecentSearchEntity, "key" | "visitedAt">,
): RecentSearchEntity[] {
  const key = `${input.kind}:${input.id}`;
  const current = getRecentSearchItems();
  const entry: RecentSearchEntity = {
    ...input,
    key,
    visitedAt: Date.now(),
  };
  const next = [entry, ...current.filter((item) => item.key !== key)];
  return writeItems(next);
}

export function removeRecentSearchItem(key: string): RecentSearchEntity[] {
  const current = getRecentSearchItems();
  const next = current.filter((item) => item.key !== key);
  if (next.length === current.length) return current;
  return writeItems(next);
}

export function clearRecentSearchItems(): void {
  cachedItems = [];
  cachedRaw = null;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
  emitChange();
}

export function subscribeRecentSearch(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRecentSearchItems(): RecentSearchEntity[] {
  return useSyncExternalStore(
    subscribeRecentSearch,
    getRecentSearchItems,
    () => cachedItems,
  );
}

const KIND_TO_CATEGORY: Record<RecentEntityKind, Exclude<SearchCategory, "all">> = {
  user: "users",
  board: "boards",
  thread: "threads",
  post: "posts",
  wall_post: "wall_posts",
};

export function matchesSearchCategory(kind: RecentEntityKind, category: SearchCategory): boolean {
  if (category === "all") return true;
  return KIND_TO_CATEGORY[kind] === category;
}

/**
 * Instant client-side filter for the "Недавние" tier while the user is typing
 * (0ms latency, before the network request finishes).
 */
export function filterRecentSearchItems(
  items: RecentSearchEntity[],
  query: string,
  category: SearchCategory = "all",
): RecentSearchEntity[] {
  // Wall posts stay inside profile walls and are never search results.
  const byCategory = items.filter(
    (item) => item.kind !== "wall_post" && matchesSearchCategory(item.kind, category),
  );
  const cleaned = query.trim().toLowerCase().replace(/^@+/, "");
  if (!cleaned) return byCategory;
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return byCategory;

  return byCategory.filter((item) => {
    const haystack = `${item.title} ${item.subtitle} ${item.handle ?? ""}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

/**
 * Top horizontal avatar strip (like Telegram's quick peer row on the empty
 * search screen): recently visited people and communities.
 */
export function getQuickPeerItems(items: RecentSearchEntity[]): RecentSearchEntity[] {
  return items
    .filter((item) => item.kind === "user" || item.kind === "board")
    .slice(0, MAX_QUICK_PEERS);
}

// ── Normalisers from API search hits to RecentSearchEntity ──────────────────

export function recentFromUser(user: SearchUser): Omit<RecentSearchEntity, "key" | "visitedAt"> {
  const displayName = user.display_name?.trim();
  const hasDistinctDisplayName = Boolean(displayName && displayName !== user.username);
  return {
    kind: "user",
    id: user.id,
    title: hasDistinctDisplayName ? displayName! : `@${user.username}`,
    subtitle: hasDistinctDisplayName ? `@${user.username}` : "",
    handle: user.username,
    avatarUrl: user.avatar_url ?? null,
    userId: user.id,
    href: profileUrl(user),
  };
}

export function recentFromBoard(board: SearchGomoSub): Omit<RecentSearchEntity, "key" | "visitedAt"> {
  const prefix = board.is_gomosub ? "g/" : "/";
  const handle = `${prefix}${board.slug}`;
  return {
    kind: "board",
    id: board.id,
    title: board.name || handle,
    subtitle: board.description?.trim() ? `${handle} · ${board.description.trim()}` : handle,
    handle: board.slug,
    avatarUrl: board.cover_image_url ?? null,
    isGomosub: Boolean(board.is_gomosub),
    href: board.is_gomosub ? `/g/${board.slug}` : `/${board.slug}`,
  };
}

export function recentFromThread(thread: SearchThread): Omit<RecentSearchEntity, "key" | "visitedAt"> {
  const isGomo = Boolean(thread.board_is_gomosub && thread.board_slug);
  const boardLabel = thread.board_name || (thread.board_slug ? (isGomo ? `g/${thread.board_slug}` : `/${thread.board_slug}`) : "");
  const snippet = (thread.content || "").replace(/\s+/g, " ").trim();
  const subtitle = [boardLabel, snippet].filter(Boolean).join(" · ") || "Запись";
  const title = thread.title?.trim() || snippet.slice(0, 90) || "Запись";
  return {
    kind: "thread",
    id: thread.id,
    title,
    subtitle,
    handle: thread.board_slug || null,
    isGomosub: isGomo,
    href: isGomo
      ? `/g/${thread.board_slug}/thread/${entityParam(thread)}`
      : `/thread/${entityParam(thread)}`,
  };
}

export function recentFromPost(post: SearchPost): Omit<RecentSearchEntity, "key" | "visitedAt"> {
  const isGomo = Boolean(post.board_is_gomosub && post.board_slug);
  const threadParam = entityParam({ id: post.thread_id, public_id: post.thread_public_id });
  const snippet = (post.content || "").replace(/\s+/g, " ").trim();
  const authorPrefix = post.username ? `@${post.username}: ` : "";
  return {
    kind: "post",
    id: post.id,
    title: post.thread_title || "Комментарий",
    subtitle: `${authorPrefix}${snippet}`.trim() || "Комментарий",
    handle: post.username ?? null,
    avatarUrl: post.avatar_url ?? null,
    userId: post.author_id ?? null,
    isGomosub: isGomo,
    href: isGomo
      ? `/g/${post.board_slug}/thread/${threadParam}`
      : `/thread/${threadParam}`,
  };
}

export function recentFromWallPost(wallPost: SearchWallPost): Omit<RecentSearchEntity, "key" | "visitedAt"> {
  const snippet = (wallPost.content || "").replace(/\s+/g, " ").trim();
  const title = wallPost.title?.trim() || snippet || "Запись на стене";
  const subtitle = wallPost.author_username
    ? `@${wallPost.author_username}${wallPost.title?.trim() && snippet ? ` · ${snippet}` : ""}`
    : snippet || "Стена";
  return {
    kind: "wall_post",
    id: wallPost.id,
    title,
    subtitle,
    handle: wallPost.author_username ?? null,
    userId: wallPost.author_id ?? wallPost.wall_user_id ?? null,
    href: wallPostUrl(
      { id: wallPost.wall_user_id },
      { id: wallPost.id, public_id: wallPost.public_id },
    ),
  };
}
