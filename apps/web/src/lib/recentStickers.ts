// Device-local recently-used sticker list (messenger picker). Stores the
// storage key + resolved URL + pack metadata so the picker can paint a recent
// tab instantly and send from it without a network round-trip.

export interface RecentSticker {
  stickerId: string;
  packId: string;
  name: string;
  /** Storage key (e.g. `userId/packId/file.webp`) — sent as the optimistic payload. */
  imageUrl: string;
  /** Fully resolved URL for rendering. */
  url: string;
  isAnimated: boolean;
}

const STORAGE_KEY = "gomo6:recent-stickers:v1";
const MAX_RECENT = 24;

type Listener = () => void;
const listeners = new Set<Listener>();

function read(): RecentSticker[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is RecentSticker => {
      if (!entry || typeof entry !== "object") return false;
      const value = entry as Record<string, unknown>;
      return typeof value.stickerId === "string"
        && typeof value.packId === "string"
        && typeof value.imageUrl === "string"
        && typeof value.url === "string";
    }).map((entry) => ({ ...entry, name: entry.name || "Стикер", isAnimated: Boolean(entry.isAnimated) }));
  } catch {
    return [];
  }
}

function write(entries: RecentSticker[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_RECENT)));
  } catch {
    // storage unavailable (private mode / quota) — recents are best-effort
  }
  for (const listener of listeners) listener();
}

export function getRecentStickers(): RecentSticker[] {
  return read();
}

export function addRecentSticker(sticker: RecentSticker): void {
  const current = read().filter((entry) => entry.stickerId !== sticker.stickerId);
  write([sticker, ...current].slice(0, MAX_RECENT));
}

export function subscribeRecentStickers(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
