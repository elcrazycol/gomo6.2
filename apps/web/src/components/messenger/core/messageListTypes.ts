import type { ReactNode } from "react";
import type { MessageView, ReceiptRow } from "../types";

export interface MessageRenderExtras {
  dateLabel: string | null;
  isConsecutive: boolean;
  /**
   * The reply target, resolved against the FULL loaded history (a reply can
   * quote a message that is outside the mounted window). Passed through the
   * renderer so a message item's memo comparator can see a changed quote.
   */
  quoted: MessageView | null;
  /** The other side's receipt row for this message, or null. */
  peerReceipt: ReceiptRow | null;
}

export interface MessageListHandle {
  /** Jump to the newest message (send / FAB). */
  scrollToBottom: () => void;
  /** Centre a message, paging older history until it is loaded. */
  scrollToMessage: (messageId: string) => void;
  /** Report the currently visible/tail read line and send it immediately. */
  flushRead: () => void;
}

export interface MessageListProps {
  renderMessage: (message: MessageView, prev: MessageView | null, extras: MessageRenderExtras) => ReactNode;
  /**
   * Identity of the *ambient* render inputs (receipts map, pinned id, group /
   * notes flags). The list compares it to decide whether mounted rows must be
   * re-rendered even though their own message did not change.
   */
  renderVersion?: unknown;
  /** Notes self-chat: a filtered view of the store messages (folder filter).
   *  When omitted the full store list is used. */
  messagesOverride?: MessageView[];
  /**
   * The timestamp the conversation is known to be read up to, captured when the
   * chat was opened (`getConversationReadThrough`). Read on mount ONLY: the marker
   * of where the reader left off must not move while they are reading it — it is
   * recomputed on the next open, exactly like Telegram Web's
   * `memoUnreadDividerBeforeIdRef`.
   */
  unreadBoundaryAt?: string | null;
  /** Ephemeral trailing content (bot streaming draft) rendered as the last row
   *  inside the scroller so it scrolls with the history like a normal bubble. */
  trailing?: ReactNode;
  /** Changes when trailing content grows/changes so the scroll writer keeps the
   *  tail pinned while following. */
  trailingKey?: string | number | null;
}

export type RenderMessage = MessageListProps["renderMessage"];
