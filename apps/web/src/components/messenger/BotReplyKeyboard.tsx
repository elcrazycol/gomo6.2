import { useEffect, useMemo, useRef } from "react";
import { ChevronDown, Keyboard } from "lucide-react";
import type { BotReplyMarkup } from "./types";

interface Props {
  markup: BotReplyMarkup;
  onPress: (text: string) => void;
  onCollapse?: () => void;
}

/** Persistent reply keyboard shown above the composer for bot chats. */
export function BotReplyKeyboard({ markup, onPress, onCollapse }: Props) {
  const rows = useMemo(() => markup.reply_keyboard ?? [], [markup.reply_keyboard]);
  const rootRef = useRef<HTMLDivElement>(null);
  const rowsKey = useMemo(() => rows.map((row) => row.map((b) => b.text).join("|")).join("/"), [rows]);

  // Reserve the keyboard's height in the message list so the last bubble and
  // its inline buttons are never hidden behind the reply keyboard.
  useEffect(() => {
    const el = rootRef.current;
    const host = el?.closest<HTMLElement>(".chat-view-dnd-root");
    if (!el || !host) return;
    const publish = () => {
      host.style.setProperty("--chat-reply-keyboard-height", `${el.offsetHeight + 8}px`);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      host.style.removeProperty("--chat-reply-keyboard-height");
    };
  }, [rowsKey]);

  if (rows.length === 0) return null;
  return (
    <div ref={rootRef} className="bot-reply-keyboard" role="group" aria-label="Клавиатура бота">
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
            aria-label="Скрыть клавиатуру бота"
            title="Скрыть клавиатуру"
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


/** Small restore pill shown above the composer while the reply keyboard is hidden. */
export function BotReplyKeyboardRestore({ onShow }: { onShow: () => void }) {
  return (
    <button
      type="button"
      className="bot-reply-keyboard-restore"
      onClick={onShow}
      aria-label="Показать клавиатуру бота"
      title="Показать клавиатуру бота"
    >
      <Keyboard size={15} />
    </button>
  );
}
