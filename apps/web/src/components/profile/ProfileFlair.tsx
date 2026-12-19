import { Fragment, Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Smile, X } from "lucide-react";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { EmojiInline } from "@/components/EmojiInline";
import { useEmojiData } from "@/contexts/EmojiDataContext";
import { cn } from "@/lib/utils";
import { storageUrl } from "@/utils/storage";
import { parseCssToStyle } from "@/utils/profileCustomization";

const EmojiPanel = lazy(() =>
  import("@/components/emoji/EmojiPanel").then((m) => ({ default: m.EmojiPanel })),
);

/**
 * Hard cap on visible profile flair length. Plain text counts per Unicode code
 * point; each custom emoji token (`[e:<uuid>]`) counts as ONE character.
 * Kept in sync with `profiles.MaxFlairLength` in apps/backend-go/internal/profiles/flair.go
 * and `users_flair_length` in 181_flair_custom_emoji_length.sql.
 */
export const FLAIR_MAX_LENGTH = 100;

/** Removes C0/C1 control characters without a control-character regex literal. */
function stripControlChars(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += ch;
  }
  return out;
}

const FLAIR_TOKEN_RE = /^\[e:([^\]]+)\]$/;
const FLAIR_TOKEN_SPLIT_RE = /(\[e:[^\]]+\])/g;

/** Splits a flair string into visible units: each emoji token or code point. */
function splitFlairUnits(value: string): string[] {
  const units: string[] = [];
  let last = 0;
  for (const match of value.matchAll(FLAIR_TOKEN_SPLIT_RE)) {
    const index = match.index ?? 0;
    for (const ch of Array.from(value.slice(last, index))) units.push(ch);
    units.push(match[0]);
    last = index + match[0].length;
  }
  for (const ch of Array.from(value.slice(last))) units.push(ch);
  return units;
}

/**
 * Counts visible flair characters: each Unicode code point is 1 and each
 * custom emoji token (`[e:<uuid>]`) is also 1.
 */
export function countFlairCodePoints(value: string): number {
  return splitFlairUnits(value).length;
}

/**
 * Cleans live input/paste text without trimming trailing spaces while typing:
 * newlines/tabs become spaces, control bytes are removed, and length is capped
 * at FLAIR_MAX_LENGTH visible units (custom emoji tokens count as one).
 */
export function sanitizeFlairDraft(raw: string): string {
  const singleLine = stripControlChars(raw.replace(/[\r\n\t]+/g, " "));
  const units = splitFlairUnits(singleLine);
  if (units.length <= FLAIR_MAX_LENGTH) return singleLine;
  return units.slice(0, FLAIR_MAX_LENGTH).join("");
}

/** Serializes a contenteditable flair DOM back to the raw wire string. */
function serializeFlairDom(node: Node): string {
  let out = "";
  node.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      out += child.textContent ?? "";
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as HTMLElement;
      const token = el.dataset.flairToken;
      if (token) out += token;
      else out += serializeFlairDom(el);
    }
  });
  return out;
}

/**
 * Canonical normalized flair (mirrors backend `profiles.NormalizeFlair`):
 * collapses whitespace runs to a single space and trims ends.
 */
export function normalizeFlairText(raw: string | null | undefined): string {
  if (!raw) return "";
  return stripControlChars(raw.replace(/[\r\n\t]+/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export interface ProfileFlairProps {
  flair?: string | null;
  /** Owner's flair paint from the Profile Studio (solid colour or gradient CSS). */
  css?: string | null;
  centered?: boolean;
  onClick?: () => void;
  className?: string;
}

/** Renders flair text with its `[e:…]` custom emoji tokens resolved inline. */
export function renderFlairContent(text: string): React.ReactNode {
  return text.split(FLAIR_TOKEN_SPLIT_RE).map((part, index) => {
    const match = FLAIR_TOKEN_RE.exec(part);
    if (match) return <EmojiInline key={`emoji-${index}`} emojiId={match[1]} />;
    return <Fragment key={`text-${index}`}>{part}</Fragment>;
  });
}

/**
 * Plain tagline text shown directly underneath `@username · онлайн` and above
 * the profile action buttons — no bubble/pill chrome, just the text. Default
 * paint is plain foreground (white, like the bio); the owner can restyle it in
 * the Profile Studio. Renders nothing when empty or hidden by privacy.
 */
export function ProfileFlair({
  flair,
  css,
  centered = true,
  onClick,
  className,
}: ProfileFlairProps) {
  const text = normalizeFlairText(flair);
  if (!text) return null;

  const textClasses = cn(
    "inline-block max-w-[min(100%,34rem)] p-0 text-[17px] font-bold leading-snug tracking-tight text-foreground sm:text-[20px] [overflow-wrap:anywhere]",
    centered ? "text-center" : "text-left",
    onClick &&
      "cursor-pointer transition-[filter] hover:brightness-110 focus-visible:outline-none focus-visible:underline",
    className,
  );
  const style = css ? parseCssToStyle(css) : undefined;

  if (onClick) {
    return (
      <button
        type="button"
        dir="auto"
        data-testid="profile-flair"
        onClick={onClick}
        style={style}
        className={textClasses}
      >
        {renderFlairContent(text)}
      </button>
    );
  }

  return (
    <div
      dir="auto"
      data-testid="profile-flair"
      style={style}
      className={textClasses}
    >
      {renderFlairContent(text)}
    </div>
  );
}

export interface ProfileFlairFieldProps {
  value: string;
  onChange: (value: string) => void;
  inputId?: string;
}

/**
 * Single-line flair editor placed in ProfileEditPanel under the description.
 * A contenteditable renders custom emoji tokens as inline images immediately
 * (never raw `[e:<uuid>]` text) and counts each of them as one character.
 */
export function ProfileFlairField({
  value,
  onChange,
  inputId = "profile-flair-input",
}: ProfileFlairFieldProps) {
  const { t } = useTranslation();
  const emojiData = useEmojiData();
  const rootRef = useRef<HTMLDivElement>(null);
  const savedRangeRef = useRef<Range | null>(null);
  const emojiRef = useRef(emojiData);
  emojiRef.current = emojiData;
  const count = countFlairCodePoints(value);
  const atLimit = count >= FLAIR_MAX_LENGTH;

  const createTokenElement = useCallback(
    (token: string, hint?: { url: string; name: string }): HTMLElement => {
      const { allEmojis, failedEmojiIds, resolveEmojis } = emojiRef.current;
      const id = token.slice(3, -1);
      const el = document.createElement("span");
      el.dataset.flairToken = token;
      el.setAttribute("contenteditable", "false");
      el.className = "mx-0.5 inline-flex select-none items-center align-[-0.2em]";
      const emoji = allEmojis.get(id);
      if (emoji || hint) {
        el.dataset.emojiId = id;
        const img = document.createElement("img");
        img.src = emoji
          ? storageUrl("emojis", emoji.image_url) || emoji.image_url
          : hint!.url;
        img.alt = emoji?.name ?? hint?.name ?? "";
        img.draggable = false;
        img.className = "inline-block h-[1.25em] w-auto";
        el.appendChild(img);
      } else {
        const placeholder = document.createElement("span");
        placeholder.className = "inline-block h-[1.2em] w-[1.2em] rounded bg-muted/40";
        placeholder.setAttribute("aria-hidden", "true");
        el.appendChild(placeholder);
        if (!failedEmojiIds.has(id)) void resolveEmojis([id]);
      }
      return el;
    },
    [],
  );

  const appendFlairContent = useCallback(
    (parent: Node, text: string): Node | null => {
      let last: Node | null = null;
      for (const part of text.split(FLAIR_TOKEN_SPLIT_RE)) {
        if (!part) continue;
        const node = FLAIR_TOKEN_RE.test(part)
          ? createTokenElement(part)
          : document.createTextNode(part);
        parent.appendChild(node);
        last = node;
      }
      return last;
    },
    [createTokenElement],
  );

  const rebuildDom = useCallback(
    (next: string) => {
      const root = rootRef.current;
      if (!root) return;
      root.replaceChildren();
      if (next) appendFlairContent(root, next);
    },
    [appendFlairContent],
  );

  const refreshTokenElements = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    root.querySelectorAll<HTMLElement>("[data-flair-token]").forEach((el) => {
      const token = el.dataset.flairToken ?? "";
      const id = token.slice(3, -1);
      const emoji = emojiRef.current.allEmojis.get(id);
      if (emoji && el.dataset.emojiId !== id) {
        const fresh = createTokenElement(token);
        el.replaceChildren(...Array.from(fresh.childNodes));
        el.dataset.emojiId = id;
      }
    });
  }, [createTokenElement]);

  const captureSelection = useCallback(() => {
    const root = rootRef.current;
    const selection = window.getSelection();
    if (!root || !selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (root.contains(range.commonAncestorContainer)) {
      savedRangeRef.current = range.cloneRange();
    }
  }, []);

  // Keep the editable DOM in sync with the external wire value, and refresh
  // emoji images as soon as their metadata resolves.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (serializeFlairDom(root) !== value) {
      rebuildDom(value);
      savedRangeRef.current = null;
    } else {
      refreshTokenElements();
    }
  }, [value, emojiData.allEmojis, emojiData.failedEmojiIds, rebuildDom, refreshTokenElements]);

  useEffect(() => {
    document.addEventListener("selectionchange", captureSelection);
    return () => document.removeEventListener("selectionchange", captureSelection);
  }, [captureSelection]);

  const resolveRange = useCallback((): Range | null => {
    const root = rootRef.current;
    if (!root) return null;
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      if (root.contains(range.commonAncestorContainer)) return range.cloneRange();
    }
    if (
      savedRangeRef.current &&
      root.contains(savedRangeRef.current.commonAncestorContainer)
    ) {
      return savedRangeRef.current.cloneRange();
    }
    const range = document.createRange();
    range.selectNodeContents(root);
    range.collapse(false);
    return range;
  }, []);

  const insertEmoji = (picked: { emojiId: string; url?: string; name?: string }) => {
    if (count >= FLAIR_MAX_LENGTH) {
      toast.error(t("error.flair_too_long", { max: FLAIR_MAX_LENGTH }));
      return;
    }
    const root = rootRef.current;
    const range = resolveRange();
    if (!root || !range) return;
    range.deleteContents();
    const token = createTokenElement(
      `[e:${picked.emojiId}]`,
      picked.url ? { url: picked.url, name: picked.name ?? "" } : undefined,
    );
    range.insertNode(token);
    const after = document.createRange();
    after.setStartAfter(token);
    after.collapse(true);
    const domSelection = window.getSelection();
    domSelection?.removeAllRanges();
    domSelection?.addRange(after);
    savedRangeRef.current = after.cloneRange();
    onChange(serializeFlairDom(root));
  };

  const handleInput = () => {
    const root = rootRef.current;
    if (!root) return;
    const raw = serializeFlairDom(root);
    const clean = sanitizeFlairDraft(raw);
    if (clean !== raw) {
      rebuildDom(clean);
      const range = document.createRange();
      range.selectNodeContents(root);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      savedRangeRef.current = range.cloneRange();
    } else {
      captureSelection();
    }
    onChange(clean);
  };

  const handleBeforeInput = (event: React.FormEvent<HTMLDivElement>) => {
    const native = event.nativeEvent as InputEvent;
    if (native.inputType === "insertParagraph" || native.inputType === "insertLineBreak") {
      event.preventDefault();
      return;
    }
    if (native.inputType === "insertText" && typeof native.data === "string") {
      const cleaned = stripControlChars(native.data.replace(/[\r\n\t]+/g, " "));
      const remaining = FLAIR_MAX_LENGTH - countFlairCodePoints(value);
      if (remaining <= 0 || splitFlairUnits(cleaned).length > remaining) {
        event.preventDefault();
      }
    }
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const cleaned = sanitizeFlairDraft(event.clipboardData.getData("text/plain"));
    if (!cleaned) return;
    const root = rootRef.current;
    const range = resolveRange();
    if (!root || !range) return;
    range.deleteContents();
    const remaining = FLAIR_MAX_LENGTH - countFlairCodePoints(serializeFlairDom(root));
    if (remaining <= 0) return;
    const insertion = splitFlairUnits(cleaned).slice(0, remaining).join("");
    if (!insertion) return;
    const fragment = document.createDocumentFragment();
    const last = appendFlairContent(fragment, insertion);
    if (!last) return;
    range.insertNode(fragment);
    const after = document.createRange();
    after.setStartAfter(last);
    after.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(after);
    savedRangeRef.current = after.cloneRange();
    onChange(serializeFlairDom(root));
  };

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <Label
          htmlFor={inputId}
          className="text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground"
        >
          {t("profile.flair")}
        </Label>
        <span
          data-testid="profile-flair-counter"
          className={cn(
            "text-[11px] tabular-nums transition-colors",
            atLimit ? "font-medium text-primary" : "text-muted-foreground/70",
          )}
        >
          {count}/{FLAIR_MAX_LENGTH}
        </span>
      </div>
      <div className="relative">
        {value.length === 0 && (
          <span className="pointer-events-none absolute left-0 top-1/2 -translate-y-1/2 select-none text-[15px] leading-relaxed text-muted-foreground/45">
            {t("profile.flairPlaceholder")}
          </span>
        )}
        <div
          id={inputId}
          ref={rootRef}
          role="textbox"
          aria-label={t("profile.flair")}
          aria-multiline={false}
          aria-placeholder={t("profile.flairPlaceholder")}
          tabIndex={0}
          contentEditable
          suppressContentEditableWarning
          dir="auto"
          data-testid="profile-flair-input"
          data-value={value}
          onInput={handleInput}
          onBeforeInput={handleBeforeInput}
          onPaste={handlePaste}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          onKeyUp={captureSelection}
          onMouseUp={captureSelection}
          onFocus={captureSelection}
          onBlur={captureSelection}
          className={cn(
            "min-h-9 w-full whitespace-pre-wrap break-words border-0 border-b border-transparent bg-transparent px-0 py-1 text-[15px] leading-relaxed text-foreground outline-none ring-0 shadow-none transition-colors hover:border-border/40 focus:border-border/70",
            value.length > 0 ? "pr-14" : "pr-8",
          )}
        />
        <Suspense fallback={null}>
          <EmojiPanel
            title={t("profile.flairEmoji")}
            triggerAriaLabel={t("profile.flairEmoji")}
            triggerClassName="absolute right-0 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center"
            onEmojiSelect={(selection) => insertEmoji(selection)}
          >
            <span
              title={t("profile.flairEmoji")}
              className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground/60 transition-colors hover:bg-muted/60 hover:text-foreground"
            >
              <Smile className="h-4 w-4" />
            </span>
          </EmojiPanel>
        </Suspense>
        {value.length > 0 && (
          <button
            type="button"
            onClick={() => {
              savedRangeRef.current = null;
              onChange("");
            }}
            title={t("profile.flairClear")}
            aria-label={t("profile.flairClear")}
            className="absolute right-7 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center text-muted-foreground/60 transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
