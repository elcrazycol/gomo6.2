import type { BotReplyMarkup, MessageView } from "../types";

/** Extracts the bot reply_markup stored in a message payload, if any. */
export function replyMarkupOf(message: Pick<MessageView, "payload">): BotReplyMarkup | null {
  const payload = message.payload;
  if (!payload || typeof payload !== "object") return null;
  const raw = (payload as Record<string, unknown>).reply_markup;
  if (!raw || typeof raw !== "object") return null;
  return raw as BotReplyMarkup;
}
