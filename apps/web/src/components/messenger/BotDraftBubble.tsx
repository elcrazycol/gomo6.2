import { memo, useMemo } from "react";
import { CornerDownRight } from "lucide-react";
import type { BotDraft, MessageView } from "./types";
import { parseRichMessageContent } from "./core/richMessage";
import { parseStickerPayload } from "./core/stickers";
import { richMessagePlainText } from "./core/richMessage";
import { MessengerRichText } from "./MessengerRichText";
import { RichMessageContent } from "./RichMessageContent";

interface Props {
  draft: BotDraft;
  /** The message this draft replies to, resolved from the loaded history. */
  quotedMessage?: MessageView | null;
}

/**
 * Streaming bot draft shown exactly like a regular incoming message bubble at
 * the tail of the chat (Telegram Bot API sendMessageDraft/sendRichMessageDraft).
 * It has no timestamp and no chrome; the bottom line fades while generating.
 * The Stop button lives in the composer's send slot when `can_stop` is true.
 */
export const BotDraftBubble = memo(function BotDraftBubble({ draft, quotedMessage }: Props) {
  const richDoc = useMemo(
    () => (draft.type === "rich" ? parseRichMessageContent(draft.content) : null),
    [draft.type, draft.content],
  );
  const empty = !draft.content.trim() || (draft.type === "rich" && !richDoc);
  return (
    <div className="message-row bubble-row is-bot-draft bot-draft-bubble" role="status" aria-live="polite" aria-label="Черновик ответа бота">
      <div className="bubble-row-inner">
        <div className="message-bubble is-rich-bubble bot-draft-bubble-inner">
          {quotedMessage && (
            <div className="quoted-message">
              <CornerDownRight size={12} />
              <span className="quoted-author">
                {quotedMessage.sender_user_id === draft.senderUserId ? "Вы" : "Собеседник"}
              </span>
              <span className="quoted-text">
                {parseStickerPayload(quotedMessage.payload)
                  ? "Стикер"
                  : quotedMessage.type === "rich"
                    ? (richMessagePlainText(parseRichMessageContent(quotedMessage.content)) || "Сообщение")
                    : (quotedMessage.content || "Сообщение")}
              </span>
            </div>
          )}
          <div className={`bot-draft-content${empty ? " is-empty" : ""}`}>
            {empty ? (
              <span className="bot-draft-thinking" aria-label="Думает…">
                <span className="rich-message-thinking-dots" aria-hidden="true"><i /><i /><i /></span>
              </span>
            ) : richDoc ? (
              <RichMessageContent doc={richDoc} />
            ) : (
              <MessengerRichText text={draft.content} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
