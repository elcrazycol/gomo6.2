import type { BotReplyMarkup } from "./types";

interface Props {
  markup: BotReplyMarkup;
  onPress: (text: string) => void;
}

/** Persistent reply keyboard shown above the composer for bot chats. */
export function BotReplyKeyboard({ markup, onPress }: Props) {
  const rows = markup.reply_keyboard ?? [];
  if (rows.length === 0) return null;
  return (
    <div className="bot-reply-keyboard" role="group" aria-label="Клавиатура бота">
      {rows.map((row, rowIndex) => (
        <div key={rowIndex} className="bot-reply-keyboard-row">
          {row.map((button, buttonIndex) => (
            <button
              key={`${rowIndex}-${buttonIndex}`}
              type="button"
              className="bot-reply-keyboard-button"
              onClick={() => onPress(button.text)}
            >
              {button.text}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
