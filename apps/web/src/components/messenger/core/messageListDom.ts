import type { MessageView } from "../types";
import { messageKey, sentAtMs } from "./messageModel";
import type { KeyWindow } from "./slicing";

// ── DOM helpers ────────────────────────────────────────────────────────────

/** Every mounted row, in document order (row offsets are monotonic). */
export function collectRows(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(".message-item[data-message-key]"));
}

export function findRowByKey(rows: HTMLElement[], key: string): HTMLElement | null {
  for (const row of rows) {
    if (row.dataset.messageKey === key) return row;
  }
  return null;
}

export function findRowById(rows: HTMLElement[], id: string): HTMLElement | null {
  for (const row of rows) {
    if (row.dataset.messageId === id) return row;
  }
  return null;
}

/** The message behind a row, or undefined when it is no longer loaded. */
export function messageAt(
  row: HTMLElement,
  index: ReadonlyMap<string, number>,
  messages: readonly MessageView[],
): MessageView | undefined {
  const key = row.dataset.messageKey;
  if (key === undefined) return undefined;
  const at = index.get(key);
  return at === undefined ? undefined : messages[at];
}

/** The first row that intersects the viewport (its bottom is below the fold). */
export function findTopVisibleRowIndex(rows: HTMLElement[], scrollTop: number): number {
  let low = 0;
  let high = rows.length - 1;
  let candidate = -1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    if (rows[mid].offsetTop + rows[mid].offsetHeight > scrollTop) {
      candidate = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }

  return candidate;
}

/**
 * The newest row that INTERSECTS the viewport (even partially), or -1.
 *
 * Deliberately not "the newest row that is fully visible": a message taller than
 * the viewport is never fully visible, so a read line built on that rule stalls
 * one message short of the newest one — and the chat then stays unread no matter
 * how often the reader scrolls to the bottom. Telegram marks read on
 * intersection (`useMessageObservers` → `markMessageListRead({ maxId })`).
 */
export function findNewestIntersectingRowIndex(
  rows: HTMLElement[],
  scrollTop: number,
  fold: number,
): number {
  let low = 0;
  let high = rows.length - 1;
  let candidate = -1;

  // The last row whose top is above the fold…
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (rows[mid].offsetTop < fold) {
      candidate = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  // …walking back over the ones that are entirely above the viewport's top edge.
  while (candidate >= 0 && rows[candidate].offsetTop + rows[candidate].offsetHeight <= scrollTop) {
    candidate -= 1;
  }

  return candidate;
}

/**
 * The first loaded message the reader has not read: everything newer than the
 * read-through boundary, skipping their own.
 *
 * `undefined` means the caller said nothing about the boundary (no divider);
 * `null` means "nothing is known to be read", i.e. everything not the reader's
 * own is unread — which is what a chat the reader has never opened looks like.
 */
export function findFirstUnreadKey(
  messages: readonly MessageView[],
  boundaryAt: string | null | undefined,
  ownId: string | undefined,
): string | null {
  if (boundaryAt === undefined) return null;

  const boundary = boundaryAt ? Date.parse(boundaryAt) : Number.NEGATIVE_INFINITY;

  for (const message of messages) {
    if (message.is_deleted || message.deleting) continue;
    if (ownId && message.sender_user_id === ownId) continue;
    if (sentAtMs(message) > boundary) return messageKey(message);
  }

  return null;
}

// ── Window math ────────────────────────────────────────────────────────────

/** A key window for an explicit `[start, end)` slice. */
export function windowFromSlice(
  messages: readonly MessageView[],
  start: number,
  end: number,
  followTail: boolean,
): KeyWindow {
  const first = messages[start];
  const last = messages[end - 1];
  return {
    first: first ? messageKey(first) : null,
    last: followTail ? null : last ? messageKey(last) : null,
  };
}
