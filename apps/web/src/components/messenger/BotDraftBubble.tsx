import { memo, useMemo } from "react";
import type { BotDraft } from "./types";
import { parseRichMessageContent } from "./core/richMessage";
import { RichMessageContent } from "./RichMessageContent";
import { MessengerRichText } from "./MessengerRichText";

interface Props {
  draft: BotDraft;
}

/**
 * Streaming bot draft shown exactly like a regular incoming message bubble at
 * the tail of the chat (Telegram Bot API sendMessageDraft/sendRichMessageDraft).
 * It has no timestamp and no chrome; the bottom line fades while generating.
 * The Stop button lives in the composer's send slot when `can_stop` is true.
 */
export const BotDraftBubble = memo(function BotDraftBubble({ draft }: Props) {
  const richDoc = useMemo(
    () => (draft.type === "rich" ? parseRichMessageContent(draft.content) : null),
    [draft.type, draft.content],
  );
  const empty = !draft.content.trim() || (draft.type === "rich" && !richDoc);
  const long = draft.content.length > 140;
  return (
    <div className="bubble-row is-bot-draft bot-draft-bubble" role="status" aria-live="polite" aria-label="Черновик ответа бота">
      <div className="bubble-row-inner">
        <div className={`message-bubble is-rich-bubble bot-draft-bubble-inner${long ? " is-long" : ""}`}>
          <div className={`bot-draft-content${empty ? " is-empty" : ""}`}>
            {empty ? (
              <span className="bot-draft-thinking">
                <span className="bot-draft-pulse" aria-hidden="true" />
                Думает…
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
