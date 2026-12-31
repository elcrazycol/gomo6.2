import { memo, useMemo } from "react";
import { Square } from "lucide-react";
import type { BotDraft } from "./types";
import { parseRichMessageContent } from "./core/richMessage";
import { RichMessageContent } from "./RichMessageContent";
import { MessengerRichText } from "./MessengerRichText";

interface Props {
  draft: BotDraft;
  onStop: () => void;
}

/**
 * Streaming bot draft shown as a regular incoming message bubble at the tail
 * of the history (Telegram Bot API sendMessageDraft/sendRichMessageDraft).
 * It is ephemeral and never persisted; the final message replaces it.
 */
export const BotDraftBubble = memo(function BotDraftBubble({ draft, onStop }: Props) {
  const richDoc = useMemo(
    () => (draft.type === "rich" ? parseRichMessageContent(draft.content) : null),
    [draft.type, draft.content],
  );
  const empty = !draft.content.trim() || (draft.type === "rich" && !richDoc);
  return (
    <div className="bubble-row is-bot-draft bot-draft-bubble" role="status" aria-live="polite" aria-label="Черновик ответа бота">
      <div className="bubble-row-inner">
        <div className="message-bubble is-rich-bubble bot-draft-bubble-inner">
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
          {draft.canStop && (
            <div className="bot-draft-actions">
              <button type="button" className="bot-draft-stop" onClick={onStop}>
                <Square size={9} fill="currentColor" aria-hidden="true" />
                Стоп
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
