/**
 * Two-tier LRU cache of authenticated attachment object URLs.
 *
 * Private (messenger) media is fetched through the storage endpoint and
 * decrypted on every request, so the object URL is kept for as long as it is
 * useful. The cache is split in two tiers because the two kinds of media have
 * completely different lifetimes:
 *
 *  - **preview** — `.preview.jpg` / `.poster.jpg`, the ~100 KB derivative the
 *    feed paints. A whole chat's worth (hundreds) fits in a few dozen MB, so
 *    scrolling up and down never re-downloads or re-decrypts anything.
 *  - **heavy** — full-size photos and clips. Big, only needed while on screen,
 *    and bounded by both entry count and total bytes (16 large clips would
 *    otherwise hold hundreds of MB in the tab and mobile browsers would kill
 *    it). Clips larger than `transientBytes` are held only while on screen.
 *
 * Entries are ref-counted, so a URL currently on display is never evicted.
 * Object URLs are revoked only on eviction, transient release, or
 * `clearAttachmentBlobCache` (sign-out) — never on component unmount.
 *
 * Loads are single-flight per key (two components asking for the same key share
 * one fetch, so the at-rest decryption runs once) and go through a small
 * scheduler: an album of 20 photos must not open 20 sockets and starve the API.
 */

type Tier = "preview" | "heavy";

const MB = 1024 * 1024;

const TIER_LIMITS: Record<Tier, { entries: number; bytes: number; transientBytes: number }> = {
  // Feed derivatives: never transient — an entry stays until LRU evicts it.
  preview: { entries: 240, bytes: 48 * MB, transientBytes: Number.POSITIVE_INFINITY },
  // Full-size media: at most 32 entries / 64 MB, anything over 16 MB is held
  // only while something displays it.
  heavy: { entries: 32, bytes: 64 * MB, transientBytes: 16 * MB },
};

/** How many downloads may run at once, per tier. */
const SCHEDULER_LIMITS: Record<Tier, number> = { preview: 4, heavy: 2 };

/** The tier a storage key belongs to. Derivatives are always previews. */
function tierOf(key: string): Tier {
  const lower = key.toLowerCase();
  return lower.endsWith(".preview.jpg") || lower.endsWith(".poster.jpg") ? "preview" : "heavy";
}

type Entry = { url: string; refs: number; bytes: number };
const cache: Record<Tier, Map<string, Entry>> = { preview: new Map(), heavy: new Map() };
const bytesIn: Record<Tier, number> = { preview: 0, heavy: 0 };

/** In-flight (and queued) loads, one per key. Declared here because the sign-out
 *  reset below has to abort them. */
const flights = new Map<string, Flight>();

/** The cached object URL for a key, refreshing its LRU position. */
export function getCachedAttachmentUrl(key: string): string | null {
  const tier = tierOf(key);
  const map = cache[tier];
  const entry = map.get(key);
  if (!entry) return null;
  map.delete(key);
  map.set(key, entry);
  return entry.url;
}

/** Store (or refresh) the object URL for a key, then trim its tier. */
export function cacheAttachmentUrl(key: string, url: string, bytes: number): void {
  const tier = tierOf(key);
  const map = cache[tier];
  const existing = map.get(key);
  if (existing && existing.url === url) {
    bytesIn[tier] += bytes - existing.bytes;
    existing.bytes = bytes;
    map.delete(key);
    map.set(key, existing);
    evict(tier);
    return;
  }
  if (existing) {
    map.delete(key);
    bytesIn[tier] -= existing.bytes;
    if (existing.refs === 0) URL.revokeObjectURL(existing.url);
  }
  map.set(key, { url, refs: 0, bytes });
  bytesIn[tier] += bytes;
  evict(tier);
}

/** Mark a cached URL as in use so eviction cannot revoke it mid-display. */
export function retainAttachmentUrl(key: string): void {
  const entry = cache[tierOf(key)].get(key);
  if (entry) entry.refs += 1;
}

/** Drop one use of a cached URL; a released transient entry is revoked now. */
export function releaseAttachmentUrl(key: string): void {
  const tier = tierOf(key);
  const map = cache[tier];
  const entry = map.get(key);
  if (!entry) return;
  if (entry.refs > 0) entry.refs -= 1;
  if (entry.refs === 0 && entry.bytes > TIER_LIMITS[tier].transientBytes) {
    map.delete(key);
    bytesIn[tier] -= entry.bytes;
    URL.revokeObjectURL(entry.url);
  }
}

function evict(tier: Tier): void {
  const map = cache[tier];
  const limits = TIER_LIMITS[tier];
  for (const [key, entry] of map) {
    if (bytesIn[tier] <= limits.bytes && map.size <= limits.entries) return;
    if (entry.refs > 0) continue; // still on screen — never revoke
    map.delete(key);
    bytesIn[tier] -= entry.bytes;
    URL.revokeObjectURL(entry.url);
  }
}

/** Drop every cached object URL (call on logout / account switch). */
export function clearAttachmentBlobCache(): void {
  for (const tier of ["preview", "heavy"] as Tier[]) {
    for (const entry of cache[tier].values()) URL.revokeObjectURL(entry.url);
    cache[tier].clear();
    bytesIn[tier] = 0;
  }
  for (const flight of flights.values()) flight.controller.abort();
  flights.clear();
}

// ─── Scheduler ───────────────────────────────────────────────────────────────
// Downloads are queued per tier. A preview that is already on screen jumps
// ahead of one that is merely mounted; nothing here blocks the UI thread.

const running: Record<Tier, number> = { preview: 0, heavy: 0 };
const queues: Record<Tier, Array<() => void>> = { preview: [], heavy: [] };

function schedule(tier: Tier, task: () => void): void {
  if (running[tier] < SCHEDULER_LIMITS[tier]) {
    running[tier] += 1;
    task();
    return;
  }
  queues[tier].push(task);
}

function releaseSlot(tier: Tier): void {
  running[tier] = Math.max(0, running[tier] - 1);
  const next = queues[tier].shift();
  if (next) {
    running[tier] += 1;
    next();
  }
}

// ─── Single-flight with progress ─────────────────────────────────────────────

export type AttachmentProgressListener = (percent: number) => void;

type Loader = (
  signal: AbortSignal,
  onProgress: (percent: number) => void,
) => Promise<{ url: string; bytes: number } | null>;

type Flight = {
  promise: Promise<string | null>;
  waiters: number;
  controller: AbortController;
  progress: number;
  listeners: Set<AttachmentProgressListener>;
  tier: Tier;
};


/**
 * Subscribe to the download progress (0–100) of a key that is currently in
 * flight. Returns a no-op unsubscribe when nothing is loading; a late
 * subscriber immediately receives the progress reached so far.
 */
export function subscribeAttachmentProgress(key: string, listener: AttachmentProgressListener): () => void {
  const flight = flights.get(key);
  if (!flight) return () => {};
  flight.listeners.add(listener);
  if (flight.progress > 0) listener(flight.progress);
  return () => {
    flight.listeners.delete(listener);
  };
}

export function getOrLoadAttachmentUrl(
  key: string,
  loader: Loader,
): { promise: Promise<string | null>; release: () => void } {
  let flight = flights.get(key);
  if (!flight) {
    const controller = new AbortController();
    const tier = tierOf(key);
    const created: Flight = {
      promise: Promise.resolve(null),
      waiters: 0,
      controller,
      progress: 0,
      listeners: new Set(),
      tier,
    };

    const report = (percent: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(percent)));
      if (clamped <= created.progress) return;
      created.progress = clamped;
      for (const listener of created.listeners) {
        try {
          listener(clamped);
        } catch {
          // A broken subscriber must never break the download.
        }
      }
    };

    created.promise = (async () => {
      const result = await new Promise<{ url: string; bytes: number } | null>((resolve) => {
        let settled = false;
        const settle = (value: { url: string; bytes: number } | null) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        schedule(tier, () => {
          if (controller.signal.aborted) {
            // Cancelled while queued: give the slot back, otherwise four
            // cancelled rows would permanently stall every later download.
            releaseSlot(tier);
            settle(null);
            return;
          }
          loader(controller.signal, report)
            .then((value) => settle(value))
            .catch(() => settle(null))
            .finally(() => releaseSlot(tier));
        });
      });
      if (!result) return null;
      // The last waiter may have left while the bytes were in flight: cache the
      // blob anyway only if somebody is still waiting, otherwise free it.
      if (created.waiters <= 0) {
        URL.revokeObjectURL(result.url);
        return null;
      }
      cacheAttachmentUrl(key, result.url, result.bytes);
      // The flight holds one ref for all its waiters; released when the last
      // one goes away, so a transient (large) entry is revoked at the right
      // time and never evicted while still on screen.
      retainAttachmentUrl(key);
      return result.url;
    })();
    void created.promise.catch(() => {});
    created.promise.finally(() => {
      created.listeners.clear();
      if (flights.get(key) === created) flights.delete(key);
    });
    flight = created;
    flights.set(key, flight);
  }

  flight.waiters += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const current = flight as Flight;
    current.waiters -= 1;
    if (current.waiters <= 0) {
      current.controller.abort();
      releaseAttachmentUrl(key);
      if (flights.get(key) === current) flights.delete(key);
    }
  };

  return { promise: flight.promise, release };
}

/** Test/diagnostics helpers. */
export function attachmentBlobCacheSize(): number {
  return cache.preview.size + cache.heavy.size;
}

export function attachmentBlobCacheBytes(): number {
  return bytesIn.preview + bytesIn.heavy;
}

/** Number of loads currently queued or running (diagnostics/tests). */
export function attachmentLoadsInFlight(): number {
  return flights.size;
}

/**
 * Test hook: forget every queued task and reset the slot counters. Production
 * code never needs this — it exists so a test that leaves a loader hanging
 * cannot starve the next one.
 */
export function __resetAttachmentScheduler(): void {
  for (const tier of ["preview", "heavy"] as Tier[]) {
    queues[tier].length = 0;
    running[tier] = 0;
  }
}
