import type { MessageView } from "@/components/messenger/types";

// ─── Notes indices (device-local) ───────────────────────────────────────────
// Notes organization is client-side E2E: the server only sees an opaque blob and
// cannot answer "which notes are pinned". The device keeps its own small id
// indices, so the pinned strip is rehydrated with ONE bounded by-ids request
// instead of walking the entire history page by page.
const NOTES_PINS_KEY = "gomo6:notes-pins:v1";
const FAVORITE_NOTES_KEY = "gomo6:favorite-notes:v1";

export function readPinnedNoteIds(conversationId: string): string[] {
  try {
    const raw = localStorage.getItem(NOTES_PINS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Record<string, string[]>;
    const ids = parsed?.[conversationId];
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function writePinnedNoteIds(conversationId: string, ids: string[]): void {
  try {
    const raw = localStorage.getItem(NOTES_PINS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string[]>) : {};
    if (ids.length > 0) parsed[conversationId] = ids;
    else delete parsed[conversationId];
    localStorage.setItem(NOTES_PINS_KEY, JSON.stringify(parsed));
  } catch {
    // Storage may be unavailable (private mode): the pin still works in-session.
  }
}

export function setNotePinnedLocally(conversationId: string, messageId: string, pinned: boolean): void {
  const ids = readPinnedNoteIds(conversationId);
  const next = pinned
    ? (ids.includes(messageId) ? ids : [...ids, messageId])
    : ids.filter((id) => id !== messageId);
  if (next.length !== ids.length || pinned) writePinnedNoteIds(conversationId, next);
}

/** Folds a decrypted page into the pin index: the page's meta is authoritative
 *  for the notes it contains (a pin toggled on another device is picked up). */
export function syncNotesPinIndex(conversationId: string, messages: MessageView[]): void {
  if (messages.length === 0) return;
  const ids = new Set(readPinnedNoteIds(conversationId));
  let changed = false;
  for (const message of messages) {
    if (message.is_deleted) continue;
    if (message.notesPinned && !ids.has(message.id)) {
      ids.add(message.id);
      changed = true;
    } else if (!message.notesPinned && ids.delete(message.id)) {
      changed = true;
    }
  }
  if (changed) writePinnedNoteIds(conversationId, [...ids]);
}

// A favorite's content is hashed rather than stored: the index maps the hash to
// the note id, so unfavoriting never needs to scan (or decrypt) the history.
function favoriteContentKey(content: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${content.length}:${(hash >>> 0).toString(36)}`;
}

export function rememberFavoriteNoteId(content: string, messageId: string): void {
  try {
    const raw = localStorage.getItem(FAVORITE_NOTES_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    parsed[favoriteContentKey(content)] = messageId;
    localStorage.setItem(FAVORITE_NOTES_KEY, JSON.stringify(parsed));
  } catch {
    // Best-effort: the fallback path is the in-memory recent chat.
  }
}

export function readFavoriteNoteId(content: string): string | null {
  try {
    const raw = localStorage.getItem(FAVORITE_NOTES_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed[favoriteContentKey(content)] ?? null;
  } catch {
    return null;
  }
}

export function forgetFavoriteNoteId(content: string): void {
  try {
    const raw = localStorage.getItem(FAVORITE_NOTES_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, string>;
    delete parsed[favoriteContentKey(content)];
    localStorage.setItem(FAVORITE_NOTES_KEY, JSON.stringify(parsed));
  } catch {
    // Best-effort.
  }
}
