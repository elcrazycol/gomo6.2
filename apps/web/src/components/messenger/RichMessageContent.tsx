import { memo, useCallback, useState, type CSSProperties } from "react";
import { ExternalLink } from "lucide-react";
import { openBotDropsPayment } from "@/utils/botDropsPayment";
import { MessengerRichText } from "./MessengerRichText";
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
  botUsername,
}: {
  block: RichBlock;
  messageId?: string;
  onBotCallback?: (messageId: string, data: string) => void;
  onBotSwitchInline?: (botUsername: string, query: string) => void;
  botUsername?: string;
}) {
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const copy = useCallback((text: string, index: number) => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedIndex(index);
      window.setTimeout(() => setCopiedIndex((current) => (current === index ? null : current)), 1500);
    }).catch(() => {});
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
  botUsername,
  onCopy,
}: {
  button: RichButton;
  index: number;
  copied: boolean;
  messageId?: string;
  onBotCallback?: (messageId: string, data: string) => void;
  onBotSwitchInline?: (botUsername: string, query: string) => void;
  botUsername?: string;
  onCopy: (text: string, index: number) => void;
}) {
  const style = button.style && ["primary", "success", "danger", "link"].includes(button.style)
    ? ` is-${button.style}`
    : "";
  const className = `rich-message-button${style}`;
  const kind = richButtonKind(button);
  if (kind === "url") {
    return (
      <a
        className={className}
        href={isSafeRichUrl(button.url)}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => event.stopPropagation()}
      >
        {button.text}
        <ExternalLink size={11} aria-hidden="true" />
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

function RichBlockView({
  block,
  messageId,
  onBotCommand,
  onBotCallback,
  onBotSwitchInline,
  botUsername,
}: {
  block: RichBlock;
  messageId?: string;
  onBotCommand?: (command: string) => void;
  onBotCallback?: (messageId: string, data: string) => void;
  onBotSwitchInline?: (botUsername: string, query: string) => void;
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
    case "code":
      return (
        <div className="rich-message-code">
          {block.language && <div className="rich-message-code-language">{block.language}</div>}
          <pre>
            <code>{block.text ?? ""}</code>
          </pre>
        </div>
      );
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
          botUsername={botUsername}
        />
      ))}
    </div>
  );
});
