import { useCallback, useEffect, useState } from "react";
import { reactionsApi, type ReactionSettings } from "@/services/reactionsApi";

export const DEFAULT_REACTION_SETTINGS: ReactionSettings = {
  base_emoji: "❤️",
  quick_custom_emoji_ids: [],
};

const cache = new Map<string, ReactionSettings>();
const loadedAt = new Map<string, number>();
const inFlight = new Map<string, Promise<ReactionSettings>>();
const EVENT_NAME = "gomo6:reaction-settings-change";
const STORAGE_PREFIX = "gomo6:reaction-settings:v1:";
/** Revalidate a cached snapshot at most once a minute per tab. */
const TTL_MS = 60_000;

const storageKey = (userId: string) => `${STORAGE_PREFIX}${userId}`;

/** Local mirror so every tab paints the saved base reaction immediately,
 *  before (and even if) the server read comes back. */
const readStored = (userId: string): ReactionSettings | null => {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ReactionSettings;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      base_emoji: typeof parsed.base_emoji === "string" ? parsed.base_emoji : "❤️",
      base_custom_emoji_id: parsed.base_custom_emoji_id || undefined,
      quick_custom_emoji_ids: Array.isArray(parsed.quick_custom_emoji_ids)
        ? parsed.quick_custom_emoji_ids.filter((id): id is string => typeof id === "string")
        : [],
    };
  } catch {
    return null;
  }
};

const writeStored = (userId: string, settings: ReactionSettings) => {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(settings));
  } catch {
    // Quota/private mode — the in-memory cache still works.
  }
};

const publish = (userId: string, settings: ReactionSettings) => {
  cache.set(userId, settings);
  loadedAt.set(userId, Date.now());
  writeStored(userId, settings);
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { userId, settings } }));
};

const load = (userId: string): Promise<ReactionSettings> => {
  const existing = inFlight.get(userId);
  if (existing) return existing;
  const cached = cache.get(userId);
  if (cached && Date.now() - (loadedAt.get(userId) ?? 0) < TTL_MS) {
    return Promise.resolve(cached);
  }
  const request = reactionsApi.getSettings()
    .then((settings) => {
      publish(userId, settings);
      return settings;
    })
    .finally(() => inFlight.delete(userId));
  inFlight.set(userId, request);
  return request;
};

export const useReactionSettings = (userId: string | null) => {
  const [settings, setSettings] = useState<ReactionSettings>(
    () => (userId ? cache.get(userId) ?? readStored(userId) : null) ?? DEFAULT_REACTION_SETTINGS,
  );

  useEffect(() => {
    if (!userId) {
      setSettings(DEFAULT_REACTION_SETTINGS);
      return;
    }
    const cached = cache.get(userId) ?? readStored(userId);
    if (cached) {
      cache.set(userId, cached);
      setSettings(cached);
    }
    // Always revalidate so another device's change lands here too.
    void load(userId).catch((error) => console.warn("Could not load reaction settings:", error));

    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<{ userId: string; settings: ReactionSettings }>).detail;
      if (detail.userId === userId) setSettings(detail.settings);
    };
    // `storage` is the cross-tab channel: saving the base reaction in one tab
    // must repaint the icons in every other open tab.
    const onStorage = (event: StorageEvent) => {
      if (event.key !== storageKey(userId) || !event.newValue) return;
      try {
        const next = JSON.parse(event.newValue) as ReactionSettings;
        cache.set(userId, next);
        loadedAt.set(userId, Date.now());
        setSettings(next);
      } catch {
        // Ignore malformed writes.
      }
    };
    window.addEventListener(EVENT_NAME, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(EVENT_NAME, onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, [userId]);

  const save = useCallback(async (next: ReactionSettings) => {
    if (!userId) return;
    const previous = cache.get(userId) ?? settings;
    publish(userId, next);
    try {
      const saved = await reactionsApi.updateSettings(next);
      publish(userId, saved);
    } catch (error) {
      publish(userId, previous);
      throw error;
    }
  }, [settings, userId]);

  return { settings, save };
};
