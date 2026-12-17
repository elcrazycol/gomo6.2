import { useEffect, useState } from "react";
import { apiClient } from "@/integrations/api/client";
import { EMPTY_TAGS_CATALOG, type TagsCatalog } from "@/utils/tags";

// One shared catalog per session: the trusted dictionary changes only through
// admin review, so every composer/card reuses the same response. Admin actions
// call invalidateTagsCatalog() to refresh it everywhere.
let cached: TagsCatalog | null = null;
let inflight: Promise<TagsCatalog> | null = null;
let catalogVersion = 0;
const listeners = new Set<(catalog: TagsCatalog) => void>();

export const invalidateTagsCatalog = (): void => {
  cached = null;
  inflight = null;
  catalogVersion++;
  void loadTagsCatalog().then((catalog) => {
    listeners.forEach((listener) => listener(catalog));
  });
};

export const loadTagsCatalog = (): Promise<TagsCatalog> => {
  if (cached) return Promise.resolve(cached);
  if (inflight) return inflight;
  const url = catalogVersion ? `/api/v1/tags?v=${catalogVersion}` : "/api/v1/tags";
  inflight = apiClient
    .rawRequest<TagsCatalog>(url)
    .then(({ data, error }) => {
      if (error || !data) throw error ?? new Error("tags catalog unavailable");
      const payload = data as unknown as Partial<TagsCatalog>;
      const catalog: TagsCatalog = {
        tags: Array.isArray(payload.tags) ? payload.tags : [],
        aliases: Array.isArray(payload.aliases) ? payload.aliases : [],
        blocked: Array.isArray(payload.blocked) ? payload.blocked : [],
      };
      cached = catalog;
      return catalog;
    })
    .catch(() => EMPTY_TAGS_CATALOG)
    .finally(() => {
      inflight = null;
    });
  return inflight;
};

export const useTagsCatalog = (enabled = true): TagsCatalog => {
  const [catalog, setCatalog] = useState<TagsCatalog>(cached ?? EMPTY_TAGS_CATALOG);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    if (cached) {
      setCatalog(cached);
    } else {
      void loadTagsCatalog().then((next) => {
        if (alive) setCatalog(next);
      });
    }
    const listener = (next: TagsCatalog) => {
      if (alive) setCatalog(next);
    };
    listeners.add(listener);
    return () => {
      alive = false;
      listeners.delete(listener);
    };
  }, [enabled]);

  return catalog;
};
