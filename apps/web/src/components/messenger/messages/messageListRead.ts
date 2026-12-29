import type { MessageView } from "../types";

/** A persisted message that can legally carry a read marker. */
export function isReadableMessage(message: MessageView | undefined): message is MessageView {
  // Only genuinely unconfirmed bubbles are unreadable. `localStatus: "sent"`
  // is what realtime/receipt-confirmed messages carry (see messengerWebSocket),
  // so `!message.localStatus` used to skip EVERY live arrival — the read line
  // froze at the last REST-loaded message and the next open showed an old
  // unread marker. Persisted "sent" messages are perfectly markable.
  const pending = message?.localStatus === "sending" || message?.localStatus === "failed";
  return Boolean(
    message
      && !message.is_deleted
      && !message.deleting
      && !pending
      && !message.id.startsWith("temp_"),
  );
}

/** Newest message that exists on the server (skips tombstones, pending sends). */
export function newestReadableMessage(messages: readonly MessageView[]): MessageView | null {
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at];
    if (isReadableMessage(message)) return message;
  }
  return null;
}


