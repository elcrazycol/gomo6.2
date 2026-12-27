import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { votesApi, type VoteKind, type VoteStateWithId, type VoteValue } from "@/services/votesApi";

export type { VoteKind, VoteValue };

export interface VoteData {
  voteScore: number;
  myVote: VoteValue;
  upvotesCount: number;
  downvotesCount: number;
  timestamp: number;
}

interface VotesCacheContextType {
  getVoteData: (id: string, kind: VoteKind) => VoteData | null;
  loadVoteData: (
    id: string,
    userId: string | null,
    kind: VoteKind,
    options?: { force?: boolean },
  ) => Promise<VoteData>;
  loadVoteDataBatch: (ids: string[], userId: string | null, kind: VoteKind) => Promise<void>;
  updateVoteData: (
    id: string,
    kind: VoteKind,
    voteScore: number,
    myVote: VoteValue,
    upvotesCount?: number,
    downvotesCount?: number,
  ) => void;
  clearCache: () => void;
}

const VotesCacheContext = createContext<VotesCacheContextType | undefined>(undefined);

const CACHE_TTL = 30_000;
const MAX_CACHE_SIZE = 400;

const cacheKey = (id: string, kind: VoteKind) => `${kind}:${id}`;

const emptyVote = (timestamp = Date.now()): VoteData => ({
  voteScore: 0,
  myVote: 0,
  upvotesCount: 0,
  downvotesCount: 0,
  timestamp,
});

export const VotesCacheProvider = ({ children }: { children: ReactNode }) => {
  const [cache, setCache] = useState<Map<string, VoteData>>(new Map());
  const pendingRequests = useRef(new Map<string, Promise<VoteData>>());
  const pendingBatchRequests = useRef(new Map<string, Promise<VoteStateWithId[]>>());
  const coalesceWaiters = useRef(new Map<string, Array<(d: VoteData) => void>>());
  const coalesceMeta = useRef(new Map<string, { id: string; userId: string | null; kind: VoteKind }>());
  const coalesceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const getVoteData = useCallback(
    (id: string, kind: VoteKind): VoteData | null => {
      const key = cacheKey(id, kind);
      const cached = cache.get(key);
      if (!cached) return null;
      if (Date.now() - cached.timestamp > CACHE_TTL) {
        setCache((prev) => {
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
        return null;
      }
      return cached;
    },
    [cache],
  );

  const fetchBatchData = useCallback(
    async (
      idsToFetch: string[],
      userId: string | null,
      kind: VoteKind,
      force = false,
    ): Promise<VoteStateWithId[]> => {
      const uniqueIds = [...new Set(idsToFetch)].filter(Boolean);
      if (uniqueIds.length === 0) return [];

      const fetchedFromCache: VoteStateWithId[] = [];
      const missing: string[] = [];
      for (const id of uniqueIds) {
        const cached = force ? null : getVoteData(id, kind);
        if (cached) {
          fetchedFromCache.push({
            id,
            vote_score: cached.voteScore,
            my_vote: cached.myVote,
            upvotes_count: cached.upvotesCount,
            downvotes_count: cached.downvotesCount,
          });
        } else {
          missing.push(id);
        }
      }
      if (missing.length === 0) return fetchedFromCache;

      const batchKey = `batch:${kind}:${missing.join(",")}:${userId || "anon"}`;
      const pending = pendingBatchRequests.current.get(batchKey);
      if (pending) {
        try {
          const rows = await pending;
          return [...fetchedFromCache, ...rows.filter((r) => missing.includes(r.id))];
        } catch {
          return fetchedFromCache;
        }
      }

      const startedAt = Date.now();
      const request = (async (): Promise<VoteStateWithId[]> => {
        try {
          const rows = await votesApi.batch(kind, missing, userId);
          const now = Date.now();
          setCache((prev) => {
            const next = new Map(prev);
            for (const row of rows) {
              const key = cacheKey(row.id, kind);
              const existing = next.get(key);
              // A local optimistic write that happened while this batch was in
              // flight is newer than the response — keep it.
              if (existing && existing.timestamp > startedAt) continue;
              if (next.size >= MAX_CACHE_SIZE && !next.has(key)) {
                const firstKey = next.keys().next().value;
                if (firstKey) next.delete(firstKey);
              }
              next.set(key, {
                voteScore: row.vote_score,
                myVote: row.my_vote,
                upvotesCount: Number(row.upvotes_count ?? 0),
                downvotesCount: Number(row.downvotes_count ?? 0),
                timestamp: now,
              });
            }
            return next;
          });
          return rows;
        } catch (error) {
          console.warn("Failed to load votes batch:", (error as Error).message);
          return [];
        } finally {
          pendingBatchRequests.current.delete(batchKey);
        }
      })();

      pendingBatchRequests.current.set(batchKey, request);
      try {
        const rows = await request;
        return [...fetchedFromCache, ...rows.filter((r) => missing.includes(r.id))];
      } catch {
        return fetchedFromCache;
      }
    },
    [getVoteData],
  );

  const loadVoteDataBatch = useCallback(
    async (ids: string[], userId: string | null, kind: VoteKind): Promise<void> => {
      await fetchBatchData(ids, userId, kind);
    },
    [fetchBatchData],
  );

  const flushCoalesce = useCallback(async () => {
    if (coalesceTimer.current !== null) {
      clearTimeout(coalesceTimer.current);
      coalesceTimer.current = null;
    }
    const waitersMap = coalesceWaiters.current;
    const metaMap = coalesceMeta.current;
    if (waitersMap.size === 0) return;
    coalesceWaiters.current = new Map();
    coalesceMeta.current = new Map();

    const groups = new Map<string, { userId: string | null; kind: VoteKind; ids: string[] }>();
    for (const [key] of waitersMap) {
      const meta = metaMap.get(key);
      if (!meta) continue;
      const groupKey = `${meta.kind}:${meta.userId || "anon"}`;
      let group = groups.get(groupKey);
      if (!group) {
        group = { userId: meta.userId, kind: meta.kind, ids: [] };
        groups.set(groupKey, group);
      }
      group.ids.push(meta.id);
    }

    const results = new Map<string, VoteStateWithId>();
    for (const group of groups.values()) {
      const fetched = await fetchBatchData(group.ids, group.userId, group.kind);
      for (const item of fetched) results.set(cacheKey(item.id, group.kind), item);
    }

    const now = Date.now();
    for (const [key, resolvers] of waitersMap) {
      const meta = metaMap.get(key);
      const res = meta ? results.get(cacheKey(meta.id, meta.kind)) : undefined;
      const data: VoteData = res
        ? {
            voteScore: res.vote_score,
            myVote: res.my_vote,
            upvotesCount: Number(res.upvotes_count ?? 0),
            downvotesCount: Number(res.downvotes_count ?? 0),
            timestamp: now,
          }
        : emptyVote(now);
      for (const resolve of resolvers) resolve(data);
      pendingRequests.current.delete(key);
    }
  }, [fetchBatchData]);

  const loadVoteData = useCallback(
    async (
      id: string,
      userId: string | null,
      kind: VoteKind,
      options?: { force?: boolean },
    ): Promise<VoteData> => {
      if (options?.force) {
        // Revalidate directly against the server. A cached entry may have been
        // captured while the session token was still restoring (guest my_vote=0)
        // or before the same item was voted in another tab; the fresh response
        // overwrites the cache unless a newer local optimistic write exists.
        const rows = await fetchBatchData([id], userId, kind, true);
        const row = rows.find((r) => r.id === id);
        if (row) {
          return {
            voteScore: row.vote_score,
            myVote: row.my_vote,
            upvotesCount: Number(row.upvotes_count ?? 0),
            downvotesCount: Number(row.downvotes_count ?? 0),
            timestamp: Date.now(),
          };
        }
        return getVoteData(id, kind) ?? emptyVote();
      }
      const cached = getVoteData(id, kind);
      if (cached) return cached;
      const key = cacheKey(id, kind);
      const pending = pendingRequests.current.get(key);
      if (pending) return pending;

      const request = new Promise<VoteData>((resolve) => {
        const waiters = coalesceWaiters.current.get(key) || [];
        waiters.push(resolve);
        coalesceWaiters.current.set(key, waiters);
        coalesceMeta.current.set(key, { id, userId, kind });
        if (coalesceTimer.current === null) {
          coalesceTimer.current = setTimeout(() => {
            void flushCoalesce();
          }, 0);
        }
      });
      pendingRequests.current.set(key, request);
      return request;
    },
    [getVoteData, fetchBatchData, flushCoalesce],
  );

  const updateVoteData = useCallback(
    (
      id: string,
      kind: VoteKind,
      voteScore: number,
      myVote: VoteValue,
      upvotesCount?: number,
      downvotesCount?: number,
    ) => {
      const key = cacheKey(id, kind);
      setCache((prev) => {
        const next = new Map(prev);
        if (next.size >= MAX_CACHE_SIZE && !next.has(key)) {
          const firstKey = next.keys().next().value;
          if (firstKey) next.delete(firstKey);
        }
        const existing = next.get(key);
        const up = upvotesCount ?? existing?.upvotesCount ?? Math.max(voteScore, 0);
        const down = downvotesCount ?? existing?.downvotesCount ?? Math.max(-voteScore, 0);
        next.set(key, {
          voteScore,
          myVote,
          upvotesCount: up,
          downvotesCount: down,
          timestamp: Date.now(),
        });
        return next;
      });
    },
    [],
  );

  const clearCache = useCallback(() => {
    if (coalesceTimer.current !== null) {
      clearTimeout(coalesceTimer.current);
      coalesceTimer.current = null;
    }
    const now = Date.now();
    for (const [, resolvers] of coalesceWaiters.current) {
      for (const resolve of resolvers) resolve(emptyVote(now));
    }
    coalesceWaiters.current = new Map();
    coalesceMeta.current = new Map();
    setCache(new Map());
    pendingRequests.current.clear();
    pendingBatchRequests.current.clear();
  }, []);

  const value = useMemo(
    () => ({
      getVoteData,
      loadVoteData,
      loadVoteDataBatch,
      updateVoteData,
      clearCache,
    }),
    [getVoteData, loadVoteData, loadVoteDataBatch, updateVoteData, clearCache],
  );

  return <VotesCacheContext.Provider value={value}>{children}</VotesCacheContext.Provider>;
};

export const useVotesCache = () => {
  const context = useContext(VotesCacheContext);
  if (!context) {
    throw new Error("useVotesCache must be used within VotesCacheProvider");
  }
  return context;
};
