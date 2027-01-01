import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { AppWindow, Check, Copy, ExternalLink, FileText } from "lucide-react";
import { openBotDropsPayment } from "@/utils/botDropsPayment";
import { copyTextToClipboard } from "@/utils/clipboard";
import { toast } from "sonner";
import { MessengerRichText } from "./MessengerRichText";
import { formatFileSize } from "./core/display";
import { MathFormula } from "./core/miniMath";
import {
  isSafeRichUrl,
  richButtonKind,
  type RichBlock,
  type RichButton,
  type RichImage,
  type RichMessageDoc,
} from "./core/richMessage";

interface RichMessageContentProps {
  doc: RichMessageDoc;
  /** Bot chat only: tapping a `/command` inside rich text sends it at once. */
  onBotCommand?: (command: string) => void;
  /** Bot chat only: callback button inside the message body. */
  onBotCallback?: (messageId: string, data: string) => void;
  /** Message id, needed by onBotCallback. */
  messageId?: string;
  /** Bot chat only: inline-query button opens the bot's inline mode. */
  onBotSwitchInline?: (botUsername: string, query: string) => void;
  /** Bot chat only: web_app button opens a Mini App. */
  onBotWebApp?: (url: string, buttonText?: string) => void;
  botUsername?: string;
}

function RichImageFigure({ image, single }: { image: RichImage; single?: boolean }) {
  const url = isSafeRichUrl(image.url);
  if (!url) return null;
  return (
    <figure className={`rich-message-figure${single ? " is-single" : ""}`}>
      <a
        className="rich-message-image-link"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => event.stopPropagation()}
      >
        <img className="rich-message-image" src={url} alt={image.caption ? image.caption : ""} loading="lazy" decoding="async" />
      </a>
      {(image.caption || image.credit) && (
        <figcaption className="rich-message-caption">
          {image.caption && (
            <span>
              <MessengerRichText text={image.caption} />
            </span>
          )}
          {image.credit && <cite className="rich-message-credit">{image.credit}</cite>}
        </figcaption>
      )}
    </figure>
  );
}

function RichButtons({
  block,
  messageId,
  onBotCallback,
  onBotSwitchInline,
  onBotWebApp,
  botUsername,
}: {
  block: RichBlock;
  messageId?: string;
  onBotCallback?: (messageId: string, data: string) => void;
  onBotSwitchInline?: (botUsername: string, query: string) => void;
  onBotWebApp?: (url: string, buttonText?: string) => void;
  botUsername?: string;
}) {
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const copy = useCallback((text: string, index: number) => {
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) {
        toast.error("Не удалось скопировать");
        return;
      }
      setCopiedIndex(index);
      toast.success("Скопировано");
      window.setTimeout(() => setCopiedIndex((current) => (current === index ? null : current)), 1500);
    });
  }, []);

  const buttons = block.buttons ?? [];
  const align = block.align === "center" || block.align === "right" ? block.align : "left";
  return (
    <div className={`rich-message-buttons is-${align}`} role="group" aria-label="Кнопки бота">
      {buttons.map((button, index) => (
        <RichButtonView
          key={`${index}-${button.text}`}
          button={button}
          index={index}
          copied={copiedIndex === index}
          messageId={messageId}
          onBotCallback={onBotCallback}
          onBotSwitchInline={onBotSwitchInline}
          onBotWebApp={onBotWebApp}
          botUsername={botUsername}
          onCopy={copy}
        />
      ))}
    </div>
  );
}

function RichButtonView({
  button,
  index,
  copied,
  messageId,
  onBotCallback,
  onBotSwitchInline,
  onBotWebApp,
  botUsername,
  onCopy,
}: {
  button: RichButton;
  index: number;
  copied: boolean;
  messageId?: string;
  onBotCallback?: (messageId: string, data: string) => void;
  onBotSwitchInline?: (botUsername: string, query: string) => void;
  onBotWebApp?: (url: string, buttonText?: string) => void;
  botUsername?: string;
  onCopy: (text: string, index: number) => void;
}) {
  const style = button.style && ["primary", "success", "danger", "link"].includes(button.style)
    ? ` is-${button.style}`
    : "";
  const className = `rich-message-button${style}`;
  const kind = richButtonKind(button);
  if (kind === "web_app") {
    return (
      <button
        type="button"
        className={className}
        onClick={(event) => {
          event.stopPropagation();
          onBotWebApp?.(button.web_app?.url ?? "", button.text);
        }}
      >
        <AppWindow size={11} aria-hidden="true" />
        {button.text}
      </button>
    );
  }
  if (kind === "url") {
    const href = isSafeRichUrl(button.url);
    const internal = href.startsWith("/") && !href.startsWith("//");
    return (
      <a
        className={className}
        href={href}
        target={internal ? undefined : "_blank"}
        rel="noopener noreferrer"
        onClick={(event) => event.stopPropagation()}
      >
        {button.text}
        {!internal && <ExternalLink size={11} aria-hidden="true" />}
      </a>
    );
  }
  if (kind === "callback") {
    return (
      <button
        type="button"
        className={className}
        onClick={(event) => {
          event.stopPropagation();
          if (messageId && button.callback_data) onBotCallback?.(messageId, button.callback_data);
        }}
      >
        {button.text}
      </button>
    );
  }
  if (kind === "payment") {
    return (
      <button
        type="button"
        className={className}
        onClick={(event) => {
          event.stopPropagation();
          if (button.drops_payment_id) openBotDropsPayment(button.drops_payment_id);
        }}
      >
        {button.text}
      </button>
    );
  }
  if (kind === "copy") {
    return (
      <button
        type="button"
        className={className}
        onClick={(event) => {
          event.stopPropagation();
          if (button.copy_text) onCopy(button.copy_text, index);
        }}
      >
        {copied ? "Скопировано" : button.text}
      </button>
    );
  }
  if (kind === "switch_inline") {
    return (
      <button
        type="button"
        className={className}
        onClick={(event) => {
          event.stopPropagation();
          onBotSwitchInline?.(botUsername || "", button.switch_inline_query || "");
        }}
      >
        {button.text}
      </button>
    );
  }
  return (
    <button type="button" className={className} disabled>
      {button.text}
    </button>
  );
}

/** Rich code block: header row with language + one-click copy (Telegram-style). */
function RichCodeBlock({ text, language }: { text: string; language?: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  const copy = useCallback(() => {
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) {
        toast.error("Не удалось скопировать");
        return;
      }
      toast.success("Скопировано");
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1500);
    });
  }, [text]);
  const lang = (language ?? "").trim();
  return (
    <div className={`rich-message-code${copied ? " is-copied" : ""}`}>
      <div className="rich-message-code-header">
        <span className="rich-message-code-language">{lang || "Код"}</span>
        <button
          type="button"
          className="rich-message-code-copy"
          onClick={(event) => {
            event.stopPropagation();
            copy();
          }}
          aria-label="Скопировать код"
          title="Скопировать код"
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span>{copied ? "Скопировано" : "Копировать"}</span>
        </button>
      </div>
      <div
        className="rich-message-code-body"
        role="button"
        tabIndex={0}
        aria-label="Скопировать код"
        title="Нажмите, чтобы скопировать"
        onClick={(event) => {
          event.stopPropagation();
          if (window.getSelection?.()?.toString()) return;
          copy();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          copy();
        }}
      >
        <pre>
          <code>{text}</code>
        </pre>
      </div>
    </div>
  );
}

function RichBlockView({
  block,
  messageId,
  onBotCommand,
  onBotCallback,
  onBotSwitchInline,
  onBotWebApp,
  botUsername,
}: {
  block: RichBlock;
  messageId?: string;
  onBotCommand?: (command: string) => void;
  onBotCallback?: (messageId: string, data: string) => void;
  onBotSwitchInline?: (botUsername: string, query: string) => void;
  onBotWebApp?: (url: string, buttonText?: string) => void;
  botUsername?: string;
}) {
  switch (block.type) {
    case "heading": {
      const level = Math.min(6, Math.max(1, Math.round(block.level ?? 2)));
      const style = { "--rich-heading-level": level } as CSSProperties;
      const Tag = `h${level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      return (
        <Tag className={`rich-message-heading is-level-${level}`} style={style}>
          <MessengerRichText text={block.text ?? ""} onBotCommand={onBotCommand} />
        </Tag>
      );
    }
    case "paragraph":
      return (
        <p className="rich-message-paragraph">
          <MessengerRichText text={block.text ?? ""} onBotCommand={onBotCommand} />
        </p>
      );
    case "quote":
      return (
        <blockquote className="rich-message-quote">
          <MessengerRichText text={block.text ?? ""} onBotCommand={onBotCommand} />
          {block.author && <cite className="rich-message-quote-author">{block.author}</cite>}
        </blockquote>
      );
    case "list": {
      const items = block.items ?? [];
      const ListTag = block.ordered ? "ol" : "ul";
      const isTaskList = items.some((item) => typeof item.checked === "boolean");
      return (
        <ListTag className={`rich-message-list${block.ordered ? " is-ordered" : ""}${isTaskList ? " is-tasks" : ""}`}>
          {items.map((item, index) => (
            <li key={index} className={`rich-message-list-item${item.checked ? " is-checked" : ""}`}>
              {typeof item.checked === "boolean" && (
                <input
                  className="rich-message-checkbox"
                  type="checkbox"
                  checked={item.checked}
                  readOnly
                  tabIndex={-1}
                  aria-label={item.checked ? "Выполнено" : "Не выполнено"}
                />
              )}
              <span>
                <MessengerRichText text={item.text ?? ""} onBotCommand={onBotCommand} />
              </span>
            </li>
          ))}
        </ListTag>
      );
    }
    case "code": {
      if ((block.language ?? "").trim().toLowerCase() === "math") {
        return (
          <div className="rich-message-math" role="math" aria-label={block.text ?? "Формула"}>
            <MathFormula tex={block.text ?? ""} />
          </div>
        );
      }
      return <RichCodeBlock text={block.text ?? ""} language={block.language} />;
    }
    case "thinking":
      return (
        <div
          className="rich-message-thinking"
          role="status"
          aria-label={block.text || "Думает…"}
          title={block.text || undefined}
        >
          <span className="rich-message-thinking-dots" aria-hidden="true"><i /><i /><i /></span>
        </div>
      );
    case "document": {
      const url = isSafeRichUrl(block.url);
      const metaParts = [block.mime, typeof block.size === "number" && block.size > 0 ? formatFileSize(block.size) : ""].filter(Boolean);
      return (
        <div className="rich-message-document-wrap">
          {url ? (
            <a
              className="rich-message-document"
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => event.stopPropagation()}
            >
              <span className="rich-message-document-icon" aria-hidden="true"><FileText size={18} /></span>
              <span className="rich-message-document-copy">
                <span className="rich-message-document-name">{block.name || "Файл"}</span>
                {metaParts.length > 0 && (
                  <span className="rich-message-document-meta">{metaParts.join(" · ")}</span>
                )}
              </span>
              <ExternalLink size={12} className="rich-message-document-open" aria-hidden="true" />
            </a>
          ) : (
            <div className="rich-message-document is-disabled">
              <span className="rich-message-document-icon" aria-hidden="true"><FileText size={18} /></span>
              <span className="rich-message-document-name">{block.name || "Файл"}</span>
            </div>
          )}
          {(block.caption || block.credit) && (
            <div className="rich-message-caption">
              {block.caption && (
                <span><MessengerRichText text={block.caption} onBotCommand={onBotCommand} /></span>
              )}
              {block.credit && <cite className="rich-message-credit">{block.credit}</cite>}
            </div>
          )}
        </div>
      );
    }
    case "divider":
      return <hr className="rich-message-divider" />;
    case "image":
      return (
        <RichImageFigure
          single
          image={{ url: block.url ?? "", caption: block.caption, credit: block.credit }}
        />
      );
    case "gallery": {
      const images = block.images ?? [];
      if (images.length === 0) return null;
      return (
        <div className={`rich-message-gallery${images.length === 1 ? " is-single" : ""}`}>
          {images.map((image, index) => (
            <RichImageFigure key={`${index}-${image.url}`} image={image} single={images.length === 1} />
          ))}
        </div>
      );
    }
    case "table": {
      const header = block.header ?? [];
      const rows = block.rows ?? [];
      if (header.length === 0 && rows.length === 0) return null;
      return (
        <div className="rich-message-table-wrap">
          <table className="rich-message-table">
            {header.length > 0 && (
              <thead>
                <tr>
                  {header.map((cell, index) => (
                    <th key={index}>
                      <MessengerRichText text={cell} onBotCommand={onBotCommand} />
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>
                      <MessengerRichText text={cell} onBotCommand={onBotCommand} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "buttons":
      return (
        <RichButtons
          block={block}
          messageId={messageId}
          onBotCallback={onBotCallback}
          onBotSwitchInline={onBotSwitchInline}
          onBotWebApp={onBotWebApp}
          botUsername={botUsername}
        />
      );
    default:
      return null;
  }
}

/**
 * Renders the canonical rich-message document inside a message bubble.
 * Text blocks reuse MessengerRichText (wire marks, links, mentions, custom
 * emoji); images and buttons are safe: only http(s) URLs, no script/html.
 */
export const RichMessageContent = memo(function RichMessageContent({
  doc,
  onBotCommand,
  onBotCallback,
  messageId,
  onBotSwitchInline,
  onBotWebApp,
  botUsername,
}: RichMessageContentProps) {
  return (
    <div className="rich-message">
      {doc.blocks.map((block, index) => (
        <RichBlockView
          key={`${index}-${block.type}`}
          block={block}
          messageId={messageId}
          onBotCommand={onBotCommand}
          onBotCallback={onBotCallback}
          onBotSwitchInline={onBotSwitchInline}
          onBotWebApp={onBotWebApp}
          botUsername={botUsername}
        />
      ))}
    </div>
  );
});
