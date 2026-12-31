import { useMemo } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Keyboard, UserRound } from "lucide-react";
import type { BotReplyButton, BotReplyMarkup } from "./types";

interface Props {
  markup: BotReplyMarkup;
  onPress: (text: string) => void;
  onRequestUser?: (button: BotReplyButton) => void;
  onCollapse?: () => void;
  /** Extra layout class (desktop inline panel vs. mobile keyboard-slot sheet). */
  className?: string;
}

/** Bot reply keyboard — labelled rows of send-on-tap buttons. */
export function BotReplyKeyboard({ markup, onPress, onRequestUser, onCollapse, className }: Props) {
  const rows = useMemo(() => markup.reply_keyboard ?? [], [markup.reply_keyboard]);
  if (rows.length === 0) return null;
  return (
    <div className={`bot-reply-keyboard${className ? ` ${className}` : ""}`} role="group" aria-label="Клавиатура бота">
      <div className="bot-reply-keyboard-head">
        <span className="bot-reply-keyboard-title">
          <Keyboard size={12} aria-hidden="true" />
          Клавиатура бота
        </span>
        {onCollapse && (
          <button
            type="button"
            className="bot-reply-keyboard-hide"
            onClick={onCollapse}
            aria-label="Свернуть клавиатуру бота"
            title="Свернуть клавиатуру"
          >
            <ChevronDown size={14} />
          </button>
        )}
      </div>
      {rows.map((row, rowIndex) => (
        <div key={rowIndex} className="bot-reply-keyboard-row">
          {row.map((button, buttonIndex) => (
            <button
              key={`${rowIndex}-${buttonIndex}`}
              type="button"
              className="bot-reply-keyboard-button"
              onClick={() => {
                if (button.request_user && onRequestUser) {
                  onRequestUser(button);
                } else if (!button.request_user) {
                  onPress(button.text);
                }
              }}
            >
              {button.request_user && <UserRound size={13} aria-hidden="true" />}
              {button.text}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

interface SheetProps {
  open: boolean;
  closing: boolean;
  markup: BotReplyMarkup | null | undefined;
  height: number;
  onPress: (text: string) => void;
  onRequestUser?: (button: BotReplyButton) => void;
  onClose: () => void;
}

/**
 * Touch keyboard-slot sheet: occupies the software keyboard's place above the
 * composer, with the same enter/exit motion as the emoji and attach sheets.
 */
export function BotReplyKeyboardSheet({ open, closing, markup, height, onPress, onRequestUser, onClose }: SheetProps) {
  if (!markup || (!open && !closing)) return null;
  const rows = markup.reply_keyboard ?? [];
  if (rows.length === 0) return null;
  return createPortal(
    <div
      className={`composer-bot-keyboard-sheet${closing ? " is-closing" : ""}`}
      data-testid="bot-keyboard-sheet"
      style={{ height: height || 300 }}
    >
      <BotReplyKeyboard markup={markup} onPress={onPress} onRequestUser={onRequestUser} onCollapse={onClose} className="is-sheet" />
    </div>,
    document.body,
  );
}
