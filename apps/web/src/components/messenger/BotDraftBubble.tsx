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

/** Ephemeral streaming draft bubble shown above the composer for 1:1 bot chats. */
export const BotDraftBubble = memo(function BotDraftBubble({ draft, onStop }: Props) {
  const richDoc = useMemo(
    () => (draft.type === "rich" ? parseRichMessageContent(draft.content) : null),
    [draft.type, draft.content],
  );
  const empty = !draft.content.trim() || (draft.type === "rich" && !richDoc);
  return (
    <div className="bot-draft-bubble" role="status" aria-live="polite" aria-label="Черновик ответа бота">
      <div className="bot-draft-head">
        <span className="bot-draft-sender">
          <span className="bot-draft-pulse" aria-hidden="true" />
          @{draft.senderUsername || "bot"} печатает…
        </span>
        {draft.canStop && (
          <button type="button" className="bot-draft-stop" onClick={onStop}>
            <Square size={9} fill="currentColor" aria-hidden="true" />
            Стоп
          </button>
        )}
      </div>
      <div className={`bot-draft-content${empty ? " is-empty" : ""}`}>
        {empty ? (
          "Думает…"
        ) : richDoc ? (
          <RichMessageContent doc={richDoc} />
        ) : (
          <MessengerRichText text={draft.content} />
        )}
      </div>
    </div>
  );
});
