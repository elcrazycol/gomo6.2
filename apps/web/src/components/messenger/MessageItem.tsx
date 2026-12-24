import { memo } from "react";
import type { MessageView } from "./types";
import { messageKey } from "./core/messageModel";
import type { MessageRenderExtras, RenderMessage } from "./core/messageListTypes";

// ── Message item ───────────────────────────────────────────────────────────
// A plain, normal-flow row: no position, no transform, no spacer, and no
// `content-visibility`. Every mounted row IS laid out — a row whose height the
// engine does not know is a row that moves everything below it the moment it is
// rendered, which is the stutter this list used to have on WebKit.

interface MessageItemProps {
  message: MessageView;
  prev: MessageView | null;
  extras: MessageRenderExtras;
  flash: boolean;
  renderVersion: unknown;
  render: RenderMessage;
}

export const MessageItem = memo(
  function MessageItem({ message, prev, extras, flash, render }: MessageItemProps) {
    return (
      <div
        // `.message-row` is kept for the existing long-press/menu host hooks.
        className={`message-item message-row chat-native-row${flash ? " is-flash" : ""}`}
        data-message-id={message.id}
        data-message-key={messageKey(message)}
      >
        {render(message, prev, extras)}
      </div>
    );
  },
  (a, b) =>
    a.message === b.message &&
    a.prev === b.prev &&
    a.flash === b.flash &&
    a.extras.dateLabel === b.extras.dateLabel &&
    a.extras.isConsecutive === b.extras.isConsecutive &&
    a.extras.quoted === b.extras.quoted &&
    a.extras.peerReceipt === b.extras.peerReceipt &&
    Object.is(a.renderVersion, b.renderVersion),
);

