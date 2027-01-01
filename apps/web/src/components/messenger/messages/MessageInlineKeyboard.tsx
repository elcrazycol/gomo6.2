import { useState } from "react";
import { AppWindow, Check, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { copyTextToClipboard } from "@/utils/clipboard";
import { openBotDropsPayment } from "@/utils/botDropsPayment";

export type InlineKeyboardButton = {
  text?: string;
  url?: string;
  web_app?: { url?: string };
  callback_data?: string;
  switch_inline_query?: string;
  switch_inline_query_current_chat?: string;
  drops_payment_id?: string;
  copy_text?: string;
  style?: string;
  disabled?: boolean;
};

interface Props {
  keyboard: InlineKeyboardButton[][];
  senderUsername?: string;
  onBotCallback?: (messageId: string, data: string) => void;
  onBotSwitchInline?: (botUsername: string, query: string) => void;
  onBotWebApp?: (url: string, buttonText?: string) => void;
  messageId?: string;
}

/** Renders a bot inline keyboard; preserves the existing DOM classes/styles. */
export function MessageInlineKeyboard({
  keyboard,
  senderUsername,
  onBotCallback,
  onBotSwitchInline,
  onBotWebApp,
  messageId,
}: Props) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  if (!keyboard || keyboard.length === 0) return null;
  const copyText = (key: string, text: string) => {
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) {
        toast.error("Не удалось скопировать");
        return;
      }
      setCopiedKey(key);
      toast.success("Скопировано");
      window.setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 1500);
    });
  };
  return (
    <div className="msg-inline-keyboard" role="group" aria-label="Кнопки бота">
      {keyboard.map((row, rowIndex) => (
        <div key={rowIndex} className="msg-inline-keyboard-row">
          {row.map((button, buttonIndex) => {
            const key = `${rowIndex}-${buttonIndex}`;
            const style = button.style && ["primary", "success", "danger", "link"].includes(button.style)
              ? ` is-${button.style}`
              : "";
            const className = `msg-inline-keyboard-button${style}${button.disabled ? " is-disabled" : ""}`;
            if (button.disabled) {
              return (
                <button key={key} type="button" className={className} disabled>
                  {button.text}
                </button>
              );
            }
            if (button.copy_text) {
              return (
                <button
                  key={key}
                  type="button"
                  className={className}
                  onClick={(event) => {
                    event.stopPropagation();
                    copyText(key, button.copy_text as string);
                  }}
                >
                  {copiedKey === key ? (<><Check size={12} aria-hidden="true" /> Скопировано</>) : button.text}
                </button>
              );
            }
            if (button.web_app?.url) {
              return (
                <button
                  key={key}
                  type="button"
                  className={className}
                  onClick={(event) => {
                    event.stopPropagation();
                    onBotWebApp?.(button.web_app?.url ?? "", button.text);
                  }}
                >
                  <AppWindow size={12} aria-hidden="true" />
                  {button.text}
                </button>
              );
            }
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
              const internal = button.url.startsWith("/") && !button.url.startsWith("//");
              return (
                <a
                  key={key}
                  className={className}
                  href={button.url}
                  target={internal ? undefined : "_blank"}
                  rel="noopener noreferrer"
                  onClick={(event) => event.stopPropagation()}
                >
                  {button.text}
                  {!internal && <ExternalLink size={11} className="msg-inline-keyboard-external" aria-hidden="true" />}
                </a>
              );
            }
            return (
              <button
                key={key}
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
