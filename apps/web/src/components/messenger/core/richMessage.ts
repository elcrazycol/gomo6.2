/**
 * Simplified Gomo6 analog of Telegram Rich Messages.
 *
 * Bot-sent rich posts are stored as canonical JSON in the message content
 * (`type: "rich"`):
 *
 *   { "v": 1, "blocks": [ { "type": "heading", "level": 2, "text": "…" }, … ] }
 *
 * Inline text inside blocks uses the messenger wire format (BBCode-ish marks
 * and `[e:emojiId]` custom emoji tokens), so it renders through the existing
 * MessengerRichText renderer. This module only parses/validates the document
 * shape and extracts preview/copy text; the renderer lives in
 * `components/messenger/RichMessageContent.tsx`.
 */

export interface RichListItem {
  text: string;
  checked?: boolean;
}

export interface RichImage {
  url: string;
  caption?: string;
  credit?: string;
}

export interface RichButton {
  text: string;
  url?: string;
  web_app?: { url?: string };
  callback_data?: string;
  drops_payment_id?: string;
  copy_text?: string;
  switch_inline_query?: string;
  style?: string;
  disabled?: boolean;
}

export interface RichBlock {
  type: string;
  level?: number;
  text?: string;
  ordered?: boolean;
  items?: RichListItem[];
  author?: string;
  language?: string;
  url?: string;
  caption?: string;
  credit?: string;
  images?: RichImage[];
  header?: string[];
  rows?: string[][];
  align?: string;
  buttons?: RichButton[];
  name?: string;
  mime?: string;
  size?: number;
}

export interface RichMessageDoc {
  v: number;
  blocks: RichBlock[];
}

const SUPPORTED_BLOCKS = new Set([
  "heading",
  "paragraph",
  "list",
  "quote",
  "code",
  "divider",
  "image",
  "gallery",
  "table",
  "buttons",
  "thinking",
  "document",
]);

/** Parses canonical rich-message JSON; returns null for ordinary text. */
export function parseRichMessageContent(content: string | null | undefined): RichMessageDoc | null {
  if (!content) return null;
  const trimmed = content.trim();
  if (!trimmed.startsWith("{") || !trimmed.includes("\"blocks\"")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const raw = parsed as Record<string, unknown>;
  if (raw.v !== 1 && raw.v !== undefined) return null;
  if (!Array.isArray(raw.blocks) || raw.blocks.length === 0) return null;
  const blocks: RichBlock[] = [];
  for (const item of raw.blocks) {
    if (!item || typeof item !== "object") continue;
    const b = item as Record<string, unknown>;
    const type = typeof b.type === "string" ? b.type : "paragraph";
    if (!SUPPORTED_BLOCKS.has(type)) continue;
    blocks.push({ ...(b as object), type } as RichBlock);
  }
  if (blocks.length === 0) return null;
  return { v: 1, blocks };
}

export function isRichMessageContent(content: string | null | undefined): boolean {
  return parseRichMessageContent(content) !== null;
}

const WIRE_TAG_RE = /\[\/?(?:b|i|u|s|spoiler|blur|mark|code|sub|sup|col|size|url|br|e)(?:[=:][^\]]*)?\]/gi;

/** Strips messenger wire marks/emoji tokens from inline rich text. */
export function richWireToPlain(text: string | undefined): string {
  if (!text) return "";
  return text
    .replace(/\[e:[^\]]*\]/gi, "")
    .replace(/\[br\]/gi, " ")
    .replace(WIRE_TAG_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Compact plain text for previews, copy and accessibility labels. */
export function richMessagePlainText(doc: RichMessageDoc | null | undefined, maxLength?: number): string {
  if (!doc) return "";
  const parts: string[] = [];
  const push = (value: string | undefined) => {
    const plain = richWireToPlain(value);
    if (plain) parts.push(plain);
  };
  for (const block of doc.blocks) {
    switch (block.type) {
      case "heading":
      case "paragraph":
      case "quote":
        push(block.text);
        if (block.type === "quote") push(block.author);
        break;
      case "list":
        for (const item of block.items ?? []) push(item.text);
        break;
      case "thinking":
        if (block.text?.trim()) parts.push(block.text.trim());
        break;
      case "document":
        push(block.name);
        push(block.caption);
        push(block.credit);
        break;
      case "code":
        if (block.text?.trim()) parts.push(block.text.trim());
        break;
      case "image":
        push(block.caption);
        push(block.credit);
        break;
      case "gallery":
        for (const img of block.images ?? []) {
          push(img.caption);
          push(img.credit);
        }
        break;
      case "table":
        for (const cell of block.header ?? []) push(cell);
        for (const row of block.rows ?? []) for (const cell of row) push(cell);
        break;
      case "buttons":
        for (const button of block.buttons ?? []) push(button.text);
        break;
      default:
        break;
    }
  }
  const plain = parts.join(" ");
  if (!maxLength || plain.length <= maxLength) return plain;
  const cut = plain.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > maxLength * 0.6 ? lastSpace : maxLength).trimEnd()}…`;
}

/** Only http(s) URLs or root-relative Gomo6 paths may be used for rich media/buttons. */
export function isSafeRichUrl(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (/^https?:\/\/[^\s]+$/i.test(trimmed)) return trimmed;
  if (/^\/(?!\/)[^\s]*$/.test(trimmed)) return trimmed;
  return "";
}

/** Web App URLs are absolute http(s) URLs (https in production). */
export function isSafeWebAppUrl(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  return /^https?:\/\/[^\s]+$/i.test(trimmed) ? trimmed : "";
}

/** Button action discriminator for the renderer. */
export function richButtonKind(button: RichButton): "disabled" | "web_app" | "url" | "callback" | "payment" | "copy" | "switch_inline" | "none" {
  if (button.disabled) return "disabled";
  if (button.web_app?.url && isSafeWebAppUrl(button.web_app.url)) return "web_app";
  if (button.url && isSafeRichUrl(button.url)) return "url";
  if (button.callback_data) return "callback";
  if (button.drops_payment_id) return "payment";
  if (button.copy_text) return "copy";
  if (button.switch_inline_query !== undefined) return "switch_inline";
  return "none";
}
