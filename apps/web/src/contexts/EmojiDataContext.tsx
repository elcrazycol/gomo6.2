import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/integrations/api/compat';
import { apiClient } from '@/integrations/api/client';
import { storageUrl } from '@/utils/storage';
import { loadEmojiCache, saveEmojiCache } from '@/utils/emojiCache';

export interface EmojiData {
  id: string;
  pack_id: string;
  name: string;
  image_url: string;
  is_animated: boolean;
  unicode_triggers: string[];
}

export interface EmojiPackData {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  icon_url: string | null;
  author_id: string;
  author_username?: string;
  emoji_count: number;
  subscriber_count: number;
  is_public: boolean;
  is_subscribed?: boolean;
  created_at: string;
  updated_at: string;
  emojis?: EmojiData[];
}

interface EmojiDataContextValue {
  allEmojis: Map<string, EmojiData>;
  /** Ids the server confirmed missing (deleted emoji) — skip re-requesting them. */
  failedEmojiIds: Set<string>;
  subscribedPackIds: Set<string>;
  subscribedPacks: EmojiPackData[];
  ownedPacks: EmojiPackData[];
  isLoading: boolean;
  resolveEmojis: (ids: string[]) => Promise<void>;
  /** Installs a pack instantly (optimistic) and resolves to whether the server accepted it. */
  subscribeToPack: (packId: string, pack?: EmojiPackData) => Promise<boolean>;
  /** Removes a pack instantly (optimistic) and resolves to whether the server accepted it. */
  unsubscribeFromPack: (packId: string) => Promise<boolean>;
  refreshData: () => Promise<void>;
  getEmojiUrl: (emojiId: string) => string | null;
  customEmojiList: EmojiData[];
}

const EmojiDataContext = createContext<EmojiDataContextValue | null>(null);

/** Every emoji id currently owned by one of the given packs. */
const collectPackEmojiIds = (packs: EmojiPackData[]): Set<string> => {
  const ids = new Set<string>();
  for (const pack of packs) {
    for (const emoji of pack.emojis ?? []) ids.add(emoji.id);
  }
  return ids;
};

// Freshness window for the subscriptions snapshot: the picker reads it on
// every open, so background re-reads only need to heal drift.
const EMOJI_DATA_TTL_MS = 60_000;

export const EmojiDataProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Seed synchronously from the local cache so the very first paint already
  // has emojis and packs — no network round-trip before custom emojis render.
  const [cacheSeed] = useState(() => loadEmojiCache());
  const [allEmojis, setAllEmojis] = useState<Map<string, EmojiData>>(() => {
    const map = new Map<string, EmojiData>();
    if (cacheSeed) {
      for (const emoji of Object.values(cacheSeed.emojis)) map.set(emoji.id, emoji);
      for (const pack of cacheSeed.packs) {
        for (const emoji of pack.emojis ?? []) map.set(emoji.id, emoji);
      }
    }
    return map;
  });
  const [subscribedPackIds, setSubscribedPackIds] = useState<Set<string>>(
    () => new Set(cacheSeed?.subscribedPackIds ?? [])
  );
  const [subscribedPacks, setSubscribedPacks] = useState<EmojiPackData[]>(
    () => (cacheSeed ? cacheSeed.packs.filter(pack => cacheSeed.subscribedPackIds.includes(pack.id)) : [])
  );
  const [ownedPacks, setOwnedPacks] = useState<EmojiPackData[]>(
    () => (cacheSeed ? cacheSeed.packs.filter(pack => cacheSeed.ownedPackIds.includes(pack.id)) : [])
  );
  const [isLoading, setIsLoading] = useState(false);
  const [failedEmojiIds, setFailedEmojiIds] = useState<Set<string>>(new Set());
  const loadingRef = useRef(false);
  const initialLoadStartedRef = useRef(false);
  const userIdRef = useRef<string | null>(cacheSeed?.userId ?? null);
  // Latest values readable from the stable (ref-based) batched resolver without
  // re-creating it on every map update.
  const allEmojisRef = useRef(allEmojis);
  const failedEmojiIdsRef = useRef(failedEmojiIds);
  allEmojisRef.current = allEmojis;
  failedEmojiIdsRef.current = failedEmojiIds;
  // Ids that came from the subscribed/owned pack lists (as opposed to emojis
  // resolved individually from posts). When a pack is refreshed, an emoji was
  // deleted, or a pack is uninstalled, these ids must be pruned from
  // allEmojis — otherwise the stale emoji survives in localStorage/picker
  // until the 7-day cache TTL expires.
  const packEmojiIdsRef = useRef<Set<string>>(
    collectPackEmojiIds((cacheSeed?.packs ?? []).filter((pack) => cacheSeed?.ownedPackIds.includes(pack.id) || cacheSeed?.subscribedPackIds.includes(pack.id))),
  );
  const resolveQueueRef = useRef<string[]>([]);
  const resolveQueuedSetRef = useRef<Set<string>>(new Set());
  const resolveInFlightSetRef = useRef<Set<string>>(new Set());
  const resolveWaitersRef = useRef<Array<() => void>>([]);
  const resolveFlushScheduledRef = useRef(false);
  // Single-flight + freshness for the subscriptions fetch: every driver
  // (mount, auth-change, focus, background refresh) funnels through
  // loadSubscribedData, which collapses concurrent calls and reuses a fresh
  // load for the same user instead of refetching.
  const loadInFlightRef = useRef<Promise<void> | null>(null);
  const loadedUserRef = useRef<string | null>(null);
  const loadedAtRef = useRef(0);

  // Sync with the app's shared auth query (same key as useAuth): when the
  // authenticated user changes — login/logout in THIS tab or another — reload
  // the subscriptions. The query is deduped with the rest of the app, so this
  // costs no extra network calls.
  const { data: authUser } = useQuery({
    queryKey: ['auth', 'currentUser'],
    queryFn: () => apiClient.getCurrentUser(),
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    retry: 1,
  });
  const authUserId = authUser?.id ?? null;

  const loadSubscribedData = useCallback(async (force?: boolean) => {
    // Collapse every driver (mount, auth-change, focus, background refresh)
    // onto one request: concurrent callers share it, and a fresh load for the
    // same user is reused for 60s. Mutations pass force=true.
    if (loadInFlightRef.current) {
      await loadInFlightRef.current;
      return;
    }
    const active = loadInFlightRef.current = (async () => {
    try {
      const { data: { user } } = await api.auth.getUser();
      const uid = user?.id ?? null;
      // The localStorage cache may belong to a different user (shared browser,
      // stale session). Never render that user's packs: drop per-user state
      // first so a foreign pack list cannot flash or persist on a refresh error.
      if (uid !== userIdRef.current) {
        setSubscribedPacks([]);
        setOwnedPacks([]);
        setSubscribedPackIds(new Set());
      }
      userIdRef.current = uid;
      if (!user) {
        // Logged out: per-user state is already cleared above (privacy); the
        // emoji map stays so posts and nicknames keep rendering.
        setIsLoading(false);
        return;
      }
      if (!force && uid === loadedUserRef.current && Date.now() - loadedAtRef.current < EMOJI_DATA_TTL_MS) {
        setIsLoading(false);
        return;
      }

      // Fetch the installed and authored pack lists in parallel — the picker
      // needs both and waiting for two sequential round-trips delayed the first
      // tab bar paint.
      const [result, ownPacksResult] = await Promise.all([
        apiClient.rawRequest<EmojiPackData[]>('/api/v1/my-emoji-subscriptions'),
        apiClient.rawRequest<EmojiPackData[]>('/api/v1/my-emoji-packs'),
      ]);

      const toPackArray = (data: EmojiPackData | EmojiPackData[] | null): EmojiPackData[] => {
        if (Array.isArray(data)) return data as EmojiPackData[];
        return data ? [data as EmojiPackData] : [];
      };
      const subscribed = toPackArray(result.data as EmojiPackData | EmojiPackData[] | null);
      const owned = toPackArray(ownPacksResult.data as EmojiPackData | EmojiPackData[] | null);
      const packMap = new Map<string, EmojiPackData>();
      for (const pack of [...subscribed, ...owned]) packMap.set(pack.id, pack);
      const packs = Array.from(packMap.values());
      setSubscribedPacks(subscribed);
      setOwnedPacks(owned);
      setSubscribedPackIds(new Set(subscribed.map(p => p.id)));
      loadedUserRef.current = uid;
      loadedAtRef.current = Date.now();

      const emojiMap = new Map<string, EmojiData>();
      for (const pack of packs) {
        if (pack.emojis) {
          for (const emoji of pack.emojis) {
            emojiMap.set(emoji.id, emoji);
          }
        }
      }
      const nextPackEmojiIds = new Set(emojiMap.keys());
      const previousPackEmojiIds = packEmojiIdsRef.current;
      packEmojiIdsRef.current = nextPackEmojiIds;
      setAllEmojis(prev => {
        const next = new Map(prev);
        // Prune emojis from packs that are gone/deleted before adding fresh
        // rows; individually resolved emojis (not in any pack) are kept.
        for (const id of previousPackEmojiIds) {
          if (!nextPackEmojiIds.has(id)) next.delete(id);
        }
        for (const [k, v] of emojiMap) {
          next.set(k, v);
        }
        allEmojisRef.current = next;
        return next;
      });
      // Emojis that just arrived are known — unmark any stale failure records.
      setFailedEmojiIds(prev => {
        if (prev.size === 0 || emojiMap.size === 0) return prev;
        const next = new Set(prev);
        for (const id of emojiMap.keys()) next.delete(id);
        return next;
      });
    } catch (err) {
      console.error('Error loading emoji subscriptions:', err);
    } finally {
      setIsLoading(false);
      // Allow subsequent reloads (auth changes, refreshData). The initial-load
      // guard sets this true once so the watcher above cannot double-fetch.
      loadingRef.current = false;
      loadInFlightRef.current = null;
    }
    })();
    await active;
  }, []);

  useEffect(() => {
    if (!initialLoadStartedRef.current) {
      initialLoadStartedRef.current = true;
      loadingRef.current = true;
      loadSubscribedData();
    }
  }, [loadSubscribedData]);

  // React to auth changes (login/logout in this tab or another) AFTER the
  // initial load above — it is the single driver of the first fetch.
  useEffect(() => {
    if (!initialLoadStartedRef.current) return;
    if (authUserId !== userIdRef.current) {
      void loadSubscribedData();
    }
  }, [authUserId, loadSubscribedData]);

  // Persist the current emoji state to localStorage whenever it changes, so
  // the next visit seeds instantly. Debounced: an emoji-heavy page resolves
  // emojis one by one (each creating a new map), and serializing the whole
  // cache on every single resolve would jank the first paint.
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      const packMap = new Map<string, EmojiPackData>();
      for (const pack of subscribedPacks) packMap.set(pack.id, pack);
      for (const pack of ownedPacks) packMap.set(pack.id, pack);
      const packs = Array.from(packMap.values());
      saveEmojiCache({
        version: 1,
        userId: userIdRef.current,
        emojis: Object.fromEntries(allEmojis),
        packs,
        subscribedPackIds: Array.from(subscribedPackIds),
        ownedPackIds: packs.filter(pack => ownedPacks.some(p => p.id === pack.id)).map(pack => pack.id),
        savedAt: Date.now(),
      });
    }, 500);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [allEmojis, subscribedPacks, ownedPacks, subscribedPackIds]);

  // Reload when the authenticated user changes while the tab is open (login /
  // logout happens after the provider mounted): getUser is cached client-side,
  // so comparing ids costs nothing, and loadSubscribedData seeds the new
  // user's packs + writes their cache partition.
  useEffect(() => {
    const onFocus = () => {
      void (async () => {
        try {
          const { data: { user } } = await api.auth.getUser();
          const uid = user?.id ?? null;
          if (uid !== userIdRef.current) {
            loadingRef.current = false;
            await loadSubscribedData();
          }
        } catch {
          // ignore — next focus will retry
        }
      })();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [loadSubscribedData]);

  const mergeResolvedEmojis = useCallback((resolved: EmojiData[], requested: string[]) => {
    setAllEmojis(prev => {
      const next = new Map(prev);
      for (const emoji of resolved) next.set(emoji.id, emoji);
      allEmojisRef.current = next;
      return next;
    });
    setFailedEmojiIds(prev => {
      const next = new Set(prev);
      // Any id that came back is known — never mark it failed again this session.
      for (const emoji of resolved) next.delete(emoji.id);
      // Ids the server did not return are genuinely missing (deleted emoji):
      // remember them so we do not re-request them on every render.
      for (const id of requested) {
        if (!resolved.some(emoji => emoji.id === id)) next.add(id);
      }
      failedEmojiIdsRef.current = next;
      return next;
    });
  }, []);

  // Batched, deduplicated resolver. A feed with 30 inline emojis used to fire
  // one resolve request per component (and each duplicate id could race itself);
  // now every id requested in the same tick collapses into ONE REST call, with
  // in-flight/queued ids ignored by subsequent callers.
  const flushResolveQueue = useCallback(async () => {
    resolveFlushScheduledRef.current = false;
    const queue = resolveQueueRef.current;
    if (queue.length === 0) return;
    const ids = queue.splice(0, queue.length);
    const queued = resolveQueuedSetRef.current;
    const inFlight = resolveInFlightSetRef.current;
    for (const id of ids) {
      queued.delete(id);
      inFlight.add(id);
    }
    const waiters = resolveWaitersRef.current.splice(0, resolveWaitersRef.current.length);

    const toArray = (data: unknown): EmojiData[] => {
      if (Array.isArray(data)) return data as EmojiData[];
      return data ? [data as EmojiData] : [];
    };

    try {
      try {
        // Primary path: the REST endpoint through the shared client (cookies,
        // CSRF, refresh) — it is rate-limited under the generous generic budgets.
        const rest = await apiClient.rawRequest<unknown>('/api/v1/custom_emojis/resolve', {
          method: 'POST',
          body: JSON.stringify({ ids }),
        });
        const resolved = toArray(rest.data ?? rest);
        if (resolved.length > 0 || rest.data !== null) {
          mergeResolvedEmojis(resolved, ids);
          return;
        }
      } catch {
        // fall through to the RPC surface below
      }

      try {
        // Fallback: the public RPC endpoint (identical handler, stricter per-IP
        // budget — only hit when the primary path fails).
        const rpcResult = await api.rpc('resolve_emojis', { ids });
        if (rpcResult.error && !rpcResult.data) throw rpcResult.error;
        const resolved = toArray(rpcResult.data);
        mergeResolvedEmojis(resolved, ids);
      } catch (err) {
        // A failed resolve (429, network, 5xx) must NOT leave the ids unresolved:
        // every render would then re-fire this request, turning a transient
        // rate-limit into a self-sustaining storm. Mark the ids failed so the
        // components render a neutral placeholder and stop re-requesting; a
        // later loadSubscribedData / refreshData round-trip clears the failure.
        console.error('Error resolving emojis:', err);
        setFailedEmojiIds(prev => {
          const next = new Set(prev);
          for (const id of ids) next.add(id);
          failedEmojiIdsRef.current = next;
          return next;
        });
      }
    } finally {
      for (const id of ids) inFlight.delete(id);
      for (const resolve of waiters) resolve();
    }
  }, [mergeResolvedEmojis]);

  const resolveEmojis = useCallback((ids: string[]): Promise<void> => {
    const queue = resolveQueueRef.current;
    const queued = resolveQueuedSetRef.current;
    const inFlight = resolveInFlightSetRef.current;
    let added = false;
    for (const id of ids) {
      if (!id) continue;
      if (allEmojisRef.current.has(id) || failedEmojiIdsRef.current.has(id) || queued.has(id) || inFlight.has(id)) {
        continue;
      }
      queued.add(id);
      queue.push(id);
      added = true;
    }
    if (!added) return Promise.resolve();
    const done = new Promise<void>((resolve) => {
      resolveWaitersRef.current.push(resolve);
    });
    if (!resolveFlushScheduledRef.current) {
      resolveFlushScheduledRef.current = true;
      void Promise.resolve().then(flushResolveQueue);
    }
    return done;
  }, [flushResolveQueue]);

  const subscribeToPack = useCallback(async (packId: string, pack?: EmojiPackData): Promise<boolean> => {
    const { data: { user } } = await api.auth.getUser();
    if (!user) return false;

    // Optimistic: the pack is available in the picker the instant the user
    // taps install — no waiting for the subscriptions round-trip (which is
    // also why the pack used to appear only after a delay).
    setSubscribedPackIds(prev => new Set([...prev, packId]));
    const addedEmojiIds = (pack?.emojis ?? []).map((emoji) => emoji.id);
    if (pack) {
      for (const id of addedEmojiIds) packEmojiIdsRef.current.add(id);
      setSubscribedPacks(prev => prev.some(p => p.id === pack.id) ? prev : [pack, ...prev]);
      setAllEmojis(prev => {
        const next = new Map(prev);
        for (const emoji of pack.emojis ?? []) next.set(emoji.id, emoji);
        allEmojisRef.current = next;
        return next;
      });
    }

    const { error } = await api
      .from('user_emoji_subscriptions')
      .insert({ user_id: user.id, pack_id: packId });

    if (error) {
      // Roll back the optimistic update.
      setSubscribedPackIds(prev => {
        const next = new Set(prev);
        next.delete(packId);
        return next;
      });
      if (pack) {
        setSubscribedPacks(prev => prev.filter(p => p.id !== packId));
        if (addedEmojiIds.length > 0) {
          for (const id of addedEmojiIds) packEmojiIdsRef.current.delete(id);
          setAllEmojis(prev => {
            const next = new Map(prev);
            for (const id of addedEmojiIds) next.delete(id);
            allEmojisRef.current = next;
            return next;
          });
        }
      }
      console.error('Error subscribing to emoji pack:', error);
      return false;
    }

    // Background refresh keeps counts/ordering accurate without blocking the
    // UI — the pack is already visible from the optimistic update. Forced: the
    // server state just changed, so the TTL snapshot is stale by definition.
    void loadSubscribedData(true);
    return true;
  }, [loadSubscribedData]);

  const unsubscribeFromPack = useCallback(async (packId: string): Promise<boolean> => {
    const { data: { user } } = await api.auth.getUser();
    if (!user) return false;

    // Optimistic: hide the pack immediately, restore it if the server rejects.
    const pack = subscribedPacks.find(p => p.id === packId);
    const wasSubscribed = subscribedPackIds.has(packId);
    const removedEmojiIds = (pack?.emojis ?? []).map((emoji) => emoji.id);
    setSubscribedPackIds(prev => {
      const next = new Set(prev);
      next.delete(packId);
      return next;
    });
    setSubscribedPacks(prev => prev.filter(p => p.id !== packId));
    if (removedEmojiIds.length > 0) {
      for (const id of removedEmojiIds) packEmojiIdsRef.current.delete(id);
      setAllEmojis(prev => {
        const next = new Map(prev);
        for (const id of removedEmojiIds) next.delete(id);
        allEmojisRef.current = next;
        return next;
      });
    }

    const { error } = await api
      .from('user_emoji_subscriptions')
      .delete()
      .eq('user_id', user.id)
      .eq('pack_id', packId);

    if (error) {
      // Full rollback: restore BOTH the id set and the pack object, otherwise
      // the picker tab disappears while the detail page still says installed.
      if (wasSubscribed) setSubscribedPackIds(prev => new Set([...prev, packId]));
      if (pack) {
        setSubscribedPacks(prev => prev.some(p => p.id === pack.id) ? prev : [pack, ...prev]);
        if (removedEmojiIds.length > 0) {
          for (const id of removedEmojiIds) packEmojiIdsRef.current.add(id);
          setAllEmojis(prev => {
            const next = new Map(prev);
            for (const emoji of pack.emojis ?? []) next.set(emoji.id, emoji);
            allEmojisRef.current = next;
            return next;
          });
        }
      }
      console.error('Error unsubscribing from emoji pack:', error);
      return false;
    }

    void loadSubscribedData(true);
    return true;
  }, [subscribedPackIds, subscribedPacks, loadSubscribedData]);

  const refreshData = useCallback(async () => {
    loadingRef.current = false;
    // Mutations (adding/removing emojis, editing pack metadata) must bypass the
    // 60s freshness window — this was a no-op right after a write before.
    await loadSubscribedData(true);
  }, [loadSubscribedData]);

  const getEmojiUrl = useCallback((emojiId: string): string | null => {
    const emoji = allEmojis.get(emojiId);
    if (!emoji) return null;
    return storageUrl('emojis', emoji.image_url);
  }, [allEmojis]);

  return (
    <EmojiDataContext.Provider value={{
      allEmojis,
      failedEmojiIds,
      subscribedPackIds,
      subscribedPacks,
      ownedPacks,
      isLoading,
      resolveEmojis,
      subscribeToPack,
      unsubscribeFromPack,
      refreshData,
      getEmojiUrl,
      customEmojiList: Array.from(allEmojis.values()),
    }}>
      {children}
    </EmojiDataContext.Provider>
  );
};

/** Context-free read for components that also render outside the app shell
 *  (tests, standalone previews): returns null instead of throwing. */
export const useOptionalEmojiData = () => useContext(EmojiDataContext);

export const useEmojiData = () => {
  const context = useContext(EmojiDataContext);
  if (!context) {
    throw new Error('useEmojiData must be used within EmojiDataProvider');
  }
  return context;
};
