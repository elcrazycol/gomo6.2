import { ExternalLink } from "lucide-react";
import { openBotDropsPayment } from "@/utils/botDropsPayment";

export type InlineKeyboardButton = {
  text?: string;
  url?: string;
  callback_data?: string;
  switch_inline_query?: string;
  switch_inline_query_current_chat?: string;
  drops_payment_id?: string;
};

interface Props {
  keyboard: InlineKeyboardButton[][];
  senderUsername?: string;
  onBotCallback?: (messageId: string, data: string) => void;
  onBotSwitchInline?: (botUsername: string, query: string) => void;
  messageId?: string;
}

/** Renders a bot inline keyboard; preserves the existing DOM classes/styles. */
export function MessageInlineKeyboard({
  keyboard,
  senderUsername,
  onBotCallback,
  onBotSwitchInline,
  messageId,
}: Props) {
  if (!keyboard || keyboard.length === 0) return null;
  return (
    <div className="msg-inline-keyboard" role="group" aria-label="Кнопки бота">
      {keyboard.map((row, rowIndex) => (
        <div key={rowIndex} className="msg-inline-keyboard-row">
          {row.map((button, buttonIndex) => {
            const className = "msg-inline-keyboard-button";
            if (button.drops_payment_id) {
              return (
                <button
                  key={`${rowIndex}-${buttonIndex}`}
                  type="button"
                  className={className}
                  onClick={(event) => {
                    event.stopPropagation();
                    openBotDropsPayment(button.drops_payment_id as string);
                  }}
                >
                  {button.text}
                </button>
              );
            }
            const switchQuery = button.switch_inline_query_current_chat !== undefined
              ? button.switch_inline_query_current_chat
              : button.switch_inline_query;
            if (switchQuery !== undefined) {
              return (
                <button
                  key={`${rowIndex}-${buttonIndex}`}
                  type="button"
                  className={className}
                  onClick={(event) => {
                    event.stopPropagation();
                    onBotSwitchInline?.(senderUsername || "", switchQuery);
                  }}
                >
                  {button.text}
                </button>
              );
            }
            if (button.url) {
              return (
                <a
                  key={`${rowIndex}-${buttonIndex}`}
                  className={className}
                  href={button.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => event.stopPropagation()}
                >
                  {button.text}
                  <ExternalLink size={11} className="msg-inline-keyboard-external" aria-hidden="true" />
                </a>
              );
            }
            return (
              <button
                key={`${rowIndex}-${buttonIndex}`}
                type="button"
                className={className}
                onClick={(event) => {
                  event.stopPropagation();
                  if (button.callback_data && onBotCallback && messageId) onBotCallback(messageId, button.callback_data);
                }}
              >
                {button.text}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
