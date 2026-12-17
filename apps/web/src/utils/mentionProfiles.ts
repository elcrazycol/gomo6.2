/**
 * Batched resolver for rendered @-mention chips.
 *
 * Every mention chip on a page only carries the typed handle. This module is a
 * small DataLoader: all chips mounting in one commit queue their handles and
 * the next macrotask issues ONE `GET /api/v1/profiles/mentions?usernames=…`
 * request. The backend applies the full privacy rules (avatar audience,
 * public-avatar stand-in, blocks, anonymous mode, profile_visibility=nobody)
 * and returns the already-resolved profile projection.
 *
 * Live updates: profile edits and privacy saves broadcast
 * `profile-cache:invalidate` (locally and over WebSocket via
 * useProfileRealtimeInvalidation). A scoped event drops the affected user's
 * entry and notifies mounted chips, which clear the old avatar immediately and
 * request a fresh privacy-resolved row. An unscoped event clears everything.
 */
import { useEffect, useState } from "react";
import { apiClient } from "@/integrations/api/client";
import { PROFILE_CACHE_INVALIDATE_EVENT, profileCacheInvalidateUserId } from "@/utils/profileCacheEvents";

export interface MentionProfile {
  id: string;
  public_id?: number | null;
  username: string;
  display_name?: string | null;
  avatar_url?: string | null;
  hidden?: boolean;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const MISS_TTL_MS = 30 * 1000;
const MAX_BATCH = 50;

interface CacheEntry {
  profile: MentionProfile | null;
  at: number;
}

const cache = new Map<string, CacheEntry>();
const waiters = new Map<string, Array<(profile: MentionProfile | null) => void>>();
const listeners = new Set<() => void>();
let queue = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let generation = 0;

const keyOf = (value: string): string => value.trim().replace(/^@+/, "").toLowerCase();

const readCache = (key: string): MentionProfile | null | undefined => {
  const entry = cache.get(key);
  if (!entry) return undefined;
  const ttl = entry.profile ? CACHE_TTL_MS : MISS_TTL_MS;
  if (Date.now() - entry.at > ttl) {
    cache.delete(key);
    return undefined;
  }
  return entry.profile;
};

const notify = () => {
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // A broken subscriber must not stop the others.
    }
  }
};

function scheduleFlush(): void {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flush();
  }, 0);
}

async function flush(): Promise<void> {
  if (queue.size === 0) return;
  const currentGeneration = generation;
  const batch = Array.from(queue);
  queue = new Set();

  for (let offset = 0; offset < batch.length; offset += MAX_BATCH) {
    const chunk = batch.slice(offset, offset + MAX_BATCH);
    const rows: MentionProfile[] = [];
    let ok = false;
    try {
      const query = chunk.map(encodeURIComponent).join(",");
      const res = await apiClient.request<MentionProfile[]>(
        `/api/v1/profiles/mentions?usernames=${query}`,
      );
      const data: unknown = res.data;
      if (Array.isArray(data)) {
        rows.push(...(data as MentionProfile[]));
        ok = true;
      }
    } catch {
      ok = false;
    }

    // The cache was invalidated while this request was in flight — the payload
    // may carry an old avatar or visibility decision. Drop it and re-fetch so
    // the privacy change is respected; leave the waiters pending.
    if (currentGeneration !== generation) {
      // Re-queue this chunk and every later chunk from the batch: all of them
      // were fetched across the invalidation boundary.
      for (const key of batch.slice(offset)) queue.add(key);
      scheduleFlush();
      return;
    }

    const resolved = new Map<string, MentionProfile | null>();
    for (const key of chunk) resolved.set(key, null);
    if (ok) {
      const chunkSet = new Set(chunk);
      for (const row of rows) {
        if (!row || typeof row.username !== "string") continue;
        const usernameKey = keyOf(row.username);
        const idKey = typeof row.id === "string" ? keyOf(row.id) : "";
        if (chunkSet.has(usernameKey)) resolved.set(usernameKey, row);
        if (idKey && chunkSet.has(idKey)) resolved.set(idKey, row);
      }
    }

    const now = Date.now();
    for (const key of chunk) {
      const profile = resolved.get(key) ?? null;
      // A failed request is a transient miss (short TTL) rather than a cached
      // "user does not exist" verdict.
      cache.set(key, { profile: ok ? profile : null, at: now });
      const pending = waiters.get(key);
      if (pending) {
        waiters.delete(key);
        for (const resolve of pending) resolve(profile);
      }
    }
    notify();
  }
}

/** Resolve one handle (or legacy UUID) through the batched endpoint. */
export function requestMentionProfile(raw: string): Promise<MentionProfile | null> {
  const key = keyOf(raw);
  if (!key) return Promise.resolve(null);
  const cached = readCache(key);
  if (cached !== undefined) return Promise.resolve(cached);

  const existing = waiters.get(key);
  if (existing) {
    return new Promise((resolve) => existing.push(resolve));
  }
  return new Promise((resolve) => {
    waiters.set(key, [resolve]);
    queue.add(key);
    scheduleFlush();
  });
}

/** Read a cached mention profile synchronously (undefined = not cached). */
export function peekMentionProfile(raw: string): MentionProfile | null | undefined {
  const key = keyOf(raw);
  if (!key) return null;
  return readCache(key);
}

/** Invalidates one user's cached mentions (scoped) or the whole cache. */
export function invalidateMentionProfiles(userId?: string): void {
  generation++;
  if (userId) {
    const target = keyOf(userId);
    for (const [key, entry] of cache) {
      if (key === target || (entry.profile && keyOf(entry.profile.id) === target)) {
        cache.delete(key);
      }
    }
  } else {
    cache.clear();
  }
  // Any listener that sees a missing entry refetches immediately; the await in
  // requestMentionProfile stays pending across the stale-response guard above.
  notify();
}

export function subscribeMentionProfiles(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export interface MentionProfileState {
  profile: MentionProfile | null;
  /** false while the first lookup for this handle is still pending. */
  loaded: boolean;
}

interface HookState extends MentionProfileState {
  key: string;
}

export function useMentionProfile(rawUsername: string): MentionProfileState {
  const key = keyOf(rawUsername);
  const [state, setState] = useState<HookState>(() => {
    const cached = key ? readCache(key) : null;
    return { key, profile: cached ?? null, loaded: cached !== undefined };
  });

  useEffect(() => {
    let active = true;
    const sync = () => {
      if (!key) {
        setState({ key, profile: null, loaded: true });
        return;
      }
      const cached = readCache(key);
      if (cached !== undefined) {
        setState((prev) =>
          prev.key === key && prev.loaded && prev.profile === cached
            ? prev
            : { key, profile: cached, loaded: true },
        );
        return;
      }
      // Privacy-safe transition: drop the old avatar immediately while the
      // fresh privacy-resolved row is fetched.
      setState((prev) =>
        prev.key === key && prev.profile === null && !prev.loaded
          ? prev
          : { key, profile: null, loaded: false },
      );
      void requestMentionProfile(key).then((profile) => {
        if (active) setState({ key, profile, loaded: true });
      });
    };
    sync();
    const unsubscribe = subscribeMentionProfiles(sync);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [key]);

  if (state.key === key) return { profile: state.profile, loaded: state.loaded };
  // The handle prop changed (e.g. reused mention slot): never render the old
  // user's avatar/link for a frame.
  const cached = key ? peekMentionProfile(key) : null;
  return { profile: cached ?? null, loaded: cached !== undefined };
}

/** Test/HMR escape hatch. */
export function resetMentionProfileLoader(): void {
  generation++;
  cache.clear();
  waiters.clear();
  queue = new Set();
  listeners.clear();
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

if (typeof window !== "undefined") {
  window.addEventListener(PROFILE_CACHE_INVALIDATE_EVENT, (event) => {
    invalidateMentionProfiles(profileCacheInvalidateUserId(event));
  });
}
