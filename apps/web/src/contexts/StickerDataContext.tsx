import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/integrations/api/compat';
import { apiClient } from '@/integrations/api/client';
import type { EmojiData, EmojiPackData } from '@/contexts/EmojiDataContext';

export interface StickerData {
  id: string;
  pack_id: string;
  name: string;
  image_url: string;
  is_animated: boolean;
}

interface StickerPackApi {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  icon_url: string | null;
  author_id: string;
  author_username?: string;
  sticker_count?: number;
  emoji_count?: number;
  subscriber_count: number;
  is_public: boolean;
  is_subscribed?: boolean;
  created_at: string;
  updated_at: string;
  stickers?: StickerData[];
  emojis?: StickerData[];
}

/**
 * Maps a sticker-pack API row onto the shared pack shape the pack components
 * render (emojis are the pack's items in that shape). Keeps the sticker UI
 * reusing the exact same editor/catalog/detail components as emoji packs.
 */
export function normalizeStickerPack(raw: StickerPackApi): EmojiPackData {
  const items = raw.stickers ?? raw.emojis ?? [];
  const emojis: EmojiData[] = items.map((sticker) => ({
    id: sticker.id,
    pack_id: sticker.pack_id,
    name: sticker.name,
    image_url: sticker.image_url,
    is_animated: sticker.is_animated,
    unicode_triggers: [],
  }));
  return {
    id: raw.id,
    name: raw.name,
    slug: raw.slug,
    description: raw.description,
    icon_url: raw.icon_url,
    author_id: raw.author_id,
    author_username: raw.author_username,
    emoji_count: raw.sticker_count ?? raw.emoji_count ?? emojis.length,
    subscriber_count: raw.subscriber_count,
    is_public: raw.is_public,
    is_subscribed: raw.is_subscribed,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
    emojis,
  };
}

interface StickerDataContextValue {
  subscribedPackIds: Set<string>;
  subscribedPacks: EmojiPackData[];
  ownedPacks: EmojiPackData[];
  isLoading: boolean;
  subscribeToPack: (packId: string, pack?: EmojiPackData) => Promise<boolean>;
  unsubscribeFromPack: (packId: string) => Promise<boolean>;
  refreshData: () => Promise<void>;
}

const StickerDataContext = createContext<StickerDataContextValue | null>(null);

const STICKER_DATA_TTL_MS = 60_000;

export const StickerDataProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [subscribedPackIds, setSubscribedPackIds] = useState<Set<string>>(new Set());
  const [subscribedPacks, setSubscribedPacks] = useState<EmojiPackData[]>([]);
  const [ownedPacks, setOwnedPacks] = useState<EmojiPackData[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const userIdRef = useRef<string | null>(null);
  const loadInFlightRef = useRef<Promise<void> | null>(null);
  const loadedUserRef = useRef<string | null>(null);
  const loadedAtRef = useRef(0);

  const { data: authUser } = useQuery({
    queryKey: ['auth', 'currentUser'],
    queryFn: () => apiClient.getCurrentUser(),
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    retry: 1,
  });
  const authUserId = authUser?.id ?? null;

  const loadData = useCallback(async (force?: boolean) => {
    if (loadInFlightRef.current) {
      await loadInFlightRef.current;
      return;
    }
    const active = (loadInFlightRef.current = (async () => {
      try {
        const { data: { user } } = await api.auth.getUser();
        const uid = user?.id ?? null;
        if (uid !== userIdRef.current) {
          setSubscribedPacks([]);
          setOwnedPacks([]);
          setSubscribedPackIds(new Set());
        }
        userIdRef.current = uid;
        if (!user) {
          setIsLoading(false);
          return;
        }
        if (!force && uid === loadedUserRef.current && Date.now() - loadedAtRef.current < STICKER_DATA_TTL_MS) {
          setIsLoading(false);
          return;
        }
        const [subsResult, ownResult] = await Promise.all([
          apiClient.rawRequest<StickerPackApi[]>('/api/v1/my-sticker-subscriptions'),
          apiClient.rawRequest<StickerPackApi[]>('/api/v1/my-sticker-packs'),
        ]);
        const toList = (data: unknown): EmojiPackData[] => {
          const rows = Array.isArray(data) ? (data as StickerPackApi[]) : data ? [data as StickerPackApi] : [];
          return rows.map(normalizeStickerPack);
        };
        const subscribed = toList(subsResult.data);
        const owned = toList(ownResult.data);
        setSubscribedPacks(subscribed);
        setOwnedPacks(owned);
        setSubscribedPackIds(new Set(subscribed.map((pack) => pack.id)));
        loadedUserRef.current = uid;
        loadedAtRef.current = Date.now();
      } catch (err) {
        console.error('Error loading sticker subscriptions:', err);
      } finally {
        setIsLoading(false);
        loadInFlightRef.current = null;
      }
    })());
    await active;
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (authUserId !== userIdRef.current) {
      void loadData();
    }
  }, [authUserId, loadData]);

  const subscribeToPack = useCallback(async (packId: string, pack?: EmojiPackData): Promise<boolean> => {
    const { data: { user } } = await api.auth.getUser();
    if (!user) return false;
    setSubscribedPackIds((prev) => new Set([...prev, packId]));
    if (pack) {
      setSubscribedPacks((prev) => (prev.some((p) => p.id === pack.id) ? prev : [pack, ...prev]));
    }
    const { error } = await api
      .from('user_sticker_subscriptions')
      .insert({ user_id: user.id, pack_id: packId });
    if (error) {
      setSubscribedPackIds((prev) => {
        const next = new Set(prev);
        next.delete(packId);
        return next;
      });
      if (pack) setSubscribedPacks((prev) => prev.filter((p) => p.id !== packId));
      console.error('Error subscribing to sticker pack:', error);
      return false;
    }
    void loadData(true);
    return true;
  }, [loadData]);

  const unsubscribeFromPack = useCallback(async (packId: string): Promise<boolean> => {
    const { data: { user } } = await api.auth.getUser();
    if (!user) return false;
    const pack = subscribedPacks.find((p) => p.id === packId);
    const wasSubscribed = subscribedPackIds.has(packId);
    setSubscribedPackIds((prev) => {
      const next = new Set(prev);
      next.delete(packId);
      return next;
    });
    setSubscribedPacks((prev) => prev.filter((p) => p.id !== packId));
    const { error } = await api
      .from('user_sticker_subscriptions')
      .delete()
      .eq('user_id', user.id)
      .eq('pack_id', packId);
    if (error) {
      if (wasSubscribed) setSubscribedPackIds((prev) => new Set([...prev, packId]));
      if (pack) setSubscribedPacks((prev) => (prev.some((p) => p.id === pack.id) ? prev : [pack, ...prev]));
      console.error('Error unsubscribing from sticker pack:', error);
      return false;
    }
    void loadData(true);
    return true;
  }, [loadData, subscribedPackIds, subscribedPacks]);

  const refreshData = useCallback(async () => {
    await loadData(true);
  }, [loadData]);

  return (
    <StickerDataContext.Provider
      value={{
        subscribedPackIds,
        subscribedPacks,
        ownedPacks,
        isLoading,
        subscribeToPack,
        unsubscribeFromPack,
        refreshData,
      }}
    >
      {children}
    </StickerDataContext.Provider>
  );
};

export const useStickerData = () => {
  const context = useContext(StickerDataContext);
  if (!context) {
    throw new Error('useStickerData must be used within StickerDataProvider');
  }
  return context;
};
