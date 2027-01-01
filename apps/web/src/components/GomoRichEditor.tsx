import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { InkBar, InkButton } from "@/components/ui/ink-bar";
import { useEditor, EditorContent, useEditorState, type Editor as ReactEditor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import type { Editor, Extensions } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import { MentionExtension } from "@/components/editor/MentionExtension";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyle } from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import { AlignCenter, AlignLeft, AlignRight, Bold, Check, Eye, Italic, Link2, Palette, Strikethrough, Trash2, Type, UnderlineIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Popover, PopoverPanel, PopoverTrigger } from "@/components/ui/popover";
import { ColorPicker } from "@/components/ui/color-picker";
import { EMPTY_EDITOR_STATE, normalizeContent, prosemirrorToPlainText } from "@/utils/contentConverter";
import { SpoilerMark } from "@/components/emoji/SpoilerMark";
import { HashtagMark } from "@/components/emoji/HashtagMark";
import { PasteCleanup } from "@/components/PasteCleanup";
import { CharacterCount } from "@tiptap/extension-character-count";
import { isMentionPopupActive, mentionSuggestion } from "@/components/editor/mentionSuggestions";
import { CustomTabExtension } from "@/components/CustomTabExtension";
import { CustomEmojiNode } from "@/components/emoji/CustomEmojiNode";
import { createTagSuggestionsExtension, isTagPopupActive } from "@/components/editor/tagSuggestions";
import { useTagsCatalog } from "@/hooks/useTagsCatalog";
import { isSlashPopupActive } from "@/components/editor/slash/slashCommands";
import {
  handleBeforeInputEmojiDelete,
  handleKeyDownEmojiDelete,
} from "@/components/editor/deleteEmojiGrapheme";

interface GomoRichEditorProps {
  contentJson?: unknown;
  legacyContent?: string | null;
  placeholder?: string;
  minHeightClassName?: string;
  resetKey?: string | number;
  /** Maximum number of characters (plain text). Omit for no limit. */
  maxLength?: number;
  /** Cap the editing area's height (e.g. "max-h-[45vh] overflow-y-auto") so
      long text scrolls INSIDE the editor instead of growing the composer and
      fighting the mobile keyboard's scroll corrections. Omit for no cap. */
  maxHeightClassName?: string;
  /** Hide the formatting toolbar while a compact composer is idle. */
  showToolbar?: boolean;
  /** Enable per-paragraph alignment controls (profile bio). */
  enableTextAlign?: boolean;
  /** Default paragraph alignment when text-align is enabled (default center for bio). */
  defaultTextAlign?: "left" | "center" | "right";
  /** Show the selection bubble (bold / italic / underline / strike / spoiler)
   *  instead of a persistent toolbar. Used by the messenger composer: the
   *  formatting lives where the text is, not in a row above the input. */
  showSelectionToolbar?: boolean;
  /** Extra class on the formatting toolbar row (e.g. entrance animation). */
  toolbarClassName?: string;
  /** Focus the editor as soon as it is ready. */
  autoFocus?: boolean;
  /** Extra tiptap extensions appended to the default set (e.g. media nodes). */
  extraExtensions?: Extensions;
  /** Enable inline hashtag autocomplete from the topic-tag dictionary. */
  enableTagSuggestions?: boolean;
  /** Enable the ProseMirror dropcursor and hand dropped files to onFilesDropped. */
  enableMediaDrop?: boolean;
  /** Files dropped into the editor; `pos` is the drop position (null = unknown). */
  onFilesDropped?: (files: File[], pos: number | null) => void;
  /** Files pasted into the editor; `pos` is the paste position (null = unknown). */
  onFilesPasted?: (files: File[], pos: number | null) => void;
  onChange: (value: { json: unknown; text: string }) => void;
  onSubmit?: () => void;
}

export interface GomoRichEditorHandle {
  focus: () => void;
  /** Insert plain text (e.g. a Unicode emoji). `focus: false` keeps the
      current selection and does NOT summon the soft keyboard — used by the
      overlay emoji panel while the editor stays blurred. */
  insertText: (text: string, opts?: { focus?: boolean }) => void;
  /** Wipe the editor content synchronously (used to clear the composer in the
      same tick as send, instead of waiting for the parent's async round-trip). */
  clear: () => void;
  insertEmoji: (
    data: { emojiId: string; packId: string; url: string; name: string },
    opts?: { focus?: boolean }
  ) => void;
  /** Live tiptap editor instance — lets parents render the formatting Toolbar
      outside the editor (e.g. a full-width panel above the input pill). */
  getEditor: () => Editor | null;
}

const normalizeHexColor = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const prefixed = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(prefixed) ? prefixed : null;
};

const FONT_SIZES = Array.from({ length: 17 }, (_, index) => 10 + index);

const ToolButton = ({
  active = false,
  title,
  onClick,
  children,
}: {
  active?: boolean;
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) => (
  <InkButton
    size="sm"
    active={active}
    aria-pressed={active}
    title={title}
    onMouseDown={(event) => event.preventDefault()}
    onClick={onClick}
  >
    {children}
  </InkButton>
);

export const Toolbar = ({ editor, className = "" }: { editor: Editor; className?: string }) => {
  const [isColorDialogOpen, setIsColorDialogOpen] = useState(false);
  const [colorDraft, setColorDraft] = useState("#ff5500");
  const [isLinkDialogOpen, setIsLinkDialogOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState("");
  const [isSizeDialogOpen, setIsSizeDialogOpen] = useState(false);
  const hasTextAlign = editor.extensionManager.extensions.some((ext) => ext.name === "textAlign");

  // Re-render the toolbar when the selection/marks change so toggle buttons
  // can show their active state (editor.isActive at the caret).
  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const charExtension = e.extensionManager.extensions.find((ext) => ext.name === "characterCount");
      const textAlignExt = e.extensionManager.extensions.find((ext) => ext.name === "textAlign");
      const defaultAlign =
        (textAlignExt?.options as { defaultAlignment?: string | null } | undefined)?.defaultAlignment ?? null;
      return {
        bold: e.isActive("bold"),
        italic: e.isActive("italic"),
        underline: e.isActive("underline"),
        strike: e.isActive("strike"),
        link: e.isActive("link"),
        spoiler: e.isActive("spoiler"),
        textAlign:
          (e.getAttributes("paragraph") as { textAlign?: string | null } | undefined)?.textAlign ??
          defaultAlign ??
          "left",
        characters: (e.storage.characterCount as { characters?: () => number } | undefined)?.characters?.() ?? 0,
        limit: (charExtension?.options as { limit?: number | null } | undefined)?.limit ?? null,
        fontSize: (e.getAttributes("textStyle") as { fontSize?: string } | undefined)?.fontSize ?? null,
      };
    },
  });

  const toggleTextFormat = (format: "bold" | "italic" | "underline" | "strikethrough") => {
    const chain = editor.chain().focus();
    switch (format) {
      case "bold": chain.toggleBold(); break;
      case "italic": chain.toggleItalic(); break;
      case "underline": chain.toggleUnderline(); break;
      case "strikethrough": chain.toggleStrike(); break;
    }
    chain.run();
  };

  const applyLink = () => {
    const trimmed = linkDraft.trim();
    if (trimmed.length === 0) {
      editor.chain().focus().unsetLink().run();
    } else {
      // Only treat explicit schemes as-is (https://, http://, mailto:, tel: …);
      // anything else gets https:// prepended ("localhost:3000/x" must not be
      // parsed as the "localhost" scheme).
      const hasScheme =
        /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || /^(mailto|tel|sms|ftp):/i.test(trimmed);
      const href = hasScheme ? trimmed : `https://${trimmed}`;
      editor.chain().focus().setLink({ href }).run();
    }
    setIsLinkDialogOpen(false);
  };

  const toggleBlur = () => {
    editor.chain().focus().toggleSpoiler().run();
  };

  const applyColor = (nextColor: string) => {
    if (!nextColor) {
      editor.chain().focus().unsetColor().run();
    } else {
      editor.chain().focus().setColor(nextColor).run();
    }
    setIsColorDialogOpen(false);
  };

  const handleApplyColor = () => {
    const normalized = normalizeHexColor(colorDraft);
    if (normalized === null) return;
    applyColor(normalized);
  };

  const applySize = (px: number) => {
    editor.chain().focus().setMark("textStyle", { fontSize: `${px}px` }).run();
    setIsSizeDialogOpen(false);
  };

  // Floating glass capsule: centered, grouped, with a live character count and
  // an "ink" blob that springs under the hovered/focused button.
  return (
    <InkBar
      blobClassName="h-8 w-8"
      className={`sticky top-2 z-20 mx-auto flex w-fit max-w-full items-center gap-0.5 overflow-x-auto scrollbar-hide rounded-full border border-border/60 bg-background/70 p-1 shadow-lg shadow-black/5 backdrop-blur-md ${className}`}
    >
      <div className="flex items-center gap-0.5">
        <ToolButton active={active.bold} title="Жирный" onClick={() => toggleTextFormat("bold")}><Bold className="h-4 w-4" /></ToolButton>
        <ToolButton active={active.italic} title="Курсив" onClick={() => toggleTextFormat("italic")}><Italic className="h-4 w-4" /></ToolButton>
        <ToolButton active={active.underline} title="Подчёркнутый" onClick={() => toggleTextFormat("underline")}><UnderlineIcon className="h-4 w-4" /></ToolButton>
        <ToolButton active={active.strike} title="Зачёркнутый" onClick={() => toggleTextFormat("strikethrough")}><Strikethrough className="h-4 w-4" /></ToolButton>
      </div>

      <span className="mx-0.5 h-5 w-px shrink-0 bg-border/70" aria-hidden="true" />

      <div className="flex items-center gap-0.5">
        <Popover
          open={isLinkDialogOpen}
          onOpenChange={(open) => {
            if (open) setLinkDraft((editor.getAttributes("link") as { href?: string })?.href ?? "");
            setIsLinkDialogOpen(open);
          }}
        >
          <PopoverTrigger asChild>
            <InkButton size="sm" active={active.link} title="Ссылка" onMouseDown={(event) => event.preventDefault()}>
              <Link2 className="h-4 w-4" />
            </InkButton>
          </PopoverTrigger>
          <PopoverPanel side="bottom" align="center" className="z-[80] w-72">
            <div className="px-3 py-3">
              <Input
                autoFocus
                className="h-9 focus-visible:ring-1 focus-visible:ring-primary/40 focus-visible:ring-offset-0"
                value={linkDraft}
                onChange={(event) => setLinkDraft(event.target.value)}
                placeholder="https://…"
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    applyLink();
                  }
                }}
              />
            </div>
            <div className="flex justify-end border-t border-border/60 px-1.5 py-1">
              <button type="button" onClick={applyLink} className="rounded px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground">
                Вставить
              </button>
            </div>
          </PopoverPanel>
        </Popover>

        <Popover
          open={isColorDialogOpen}
          onOpenChange={(open) => {
            if (open) setColorDraft((editor.getAttributes("textStyle") as { color?: string } | undefined)?.color ?? "#ffffff");
            setIsColorDialogOpen(open);
          }}
        >
          <PopoverTrigger asChild>
            <InkButton size="sm" title="Цвет текста" onMouseDown={(event) => event.preventDefault()}>
              <Palette className="h-4 w-4" />
            </InkButton>
          </PopoverTrigger>
          <PopoverPanel side="bottom" align="center" className="z-[80] w-[300px]">
            <div className="p-3">
              <ColorPicker value={colorDraft} onChange={setColorDraft} />
            </div>
            <div className="flex items-center justify-between border-t border-border/60 px-2 py-1.5">
              <button
                type="button"
                onClick={() => applyColor("")}
                title="Убрать цвет"
                className="flex h-8 w-8 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
              >
                <Trash2 className="h-4 w-4" />
              </button>
              <button type="button" onClick={handleApplyColor} className="rounded px-4 py-1.5 text-sm font-medium text-primary transition-colors hover:bg-foreground/5">
                OK
              </button>
            </div>
          </PopoverPanel>
        </Popover>

        <Popover open={isSizeDialogOpen} onOpenChange={setIsSizeDialogOpen}>
          <PopoverTrigger asChild>
            <InkButton size="sm" title="Размер шрифта" onMouseDown={(event) => event.preventDefault()}>
              <Type className="h-4 w-4" />
            </InkButton>
          </PopoverTrigger>
          <PopoverPanel side="bottom" align="center" className="z-[80] w-24">
            <div className="max-h-64 overflow-y-auto py-1">
              {FONT_SIZES.map((px) => {
                const selected = active.fontSize === `${px}px`;
                return (
                  <button
                    key={px}
                    type="button"
                    onClick={() => applySize(px)}
                    className={`flex w-full items-center justify-between px-3 py-1.5 text-sm transition-colors hover:bg-foreground/5 ${selected ? "text-primary" : "text-foreground/90"}`}
                  >
                    <span>{px}</span>
                    {selected && <Check className="h-3.5 w-3.5" />}
                  </button>
                );
              })}
            </div>
          </PopoverPanel>
        </Popover>

        <ToolButton active={active.spoiler} title="Спойлер (размытие)" onClick={toggleBlur}><Eye className="h-4 w-4" /></ToolButton>
      </div>

      {hasTextAlign && (
        <>
          <span className="mx-0.5 h-5 w-px shrink-0 bg-border/70" aria-hidden="true" />
          <div className="flex items-center gap-0.5">
            <ToolButton
              active={active.textAlign === "left"}
              title="По левому краю"
              onClick={() => editor.chain().focus().setTextAlign("left").run()}
            >
              <AlignLeft className="h-4 w-4" />
            </ToolButton>
            <ToolButton
              active={active.textAlign === "center"}
              title="По центру"
              onClick={() => editor.chain().focus().setTextAlign("center").run()}
            >
              <AlignCenter className="h-4 w-4" />
            </ToolButton>
            <ToolButton
              active={active.textAlign === "right"}
              title="По правому краю"
              onClick={() => editor.chain().focus().setTextAlign("right").run()}
            >
              <AlignRight className="h-4 w-4" />
            </ToolButton>
          </div>
        </>
      )}

      <span className="mx-1 hidden shrink-0 px-1 font-mono text-[11px] tabular-nums text-muted-foreground sm:inline">
        {active.limit ? `${active.characters}/${active.limit}` : active.characters}
      </span>
    </InkBar>
  );
};

/**
 * Telegram-style selection bubble. It appears over a non-empty selection and
 * applies a mark to exactly that selection. `onMouseDown` is prevented so the
 * click never collapses the selection before the command runs.
 */
const SelectionToolbar = ({ editor }: { editor: ReactEditor }) => (
  <BubbleMenu
    editor={editor}
    className="rich-selection-menu"
    updateDelay={80}
    shouldShow={({ editor: current, from, to }) => current.isEditable && from !== to}
  >
    {[
      { title: "Жирный", icon: <Bold className="h-3.5 w-3.5" />, run: () => editor.chain().focus().toggleBold().run(), active: "bold" },
      { title: "Курсив", icon: <Italic className="h-3.5 w-3.5" />, run: () => editor.chain().focus().toggleItalic().run(), active: "italic" },
      { title: "Подчёркнутый", icon: <UnderlineIcon className="h-3.5 w-3.5" />, run: () => editor.chain().focus().toggleUnderline().run(), active: "underline" },
      { title: "Зачёркнутый", icon: <Strikethrough className="h-3.5 w-3.5" />, run: () => editor.chain().focus().toggleStrike().run(), active: "strike" },
      { title: "Спойлер", icon: <Eye className="h-3.5 w-3.5" />, run: () => editor.chain().focus().toggleSpoiler().run(), active: "spoiler" },
    ].map((item) => (
      <button
        key={item.title}
        type="button"
        title={item.title}
        aria-label={item.title}
        aria-pressed={editor.isActive(item.active)}
        className={`rich-selection-btn${editor.isActive(item.active) ? " is-active" : ""}`}
        onMouseDown={(event) => event.preventDefault()}
        onClick={item.run}
      >
        {item.icon}
      </button>
    ))}
  </BubbleMenu>
);

export const GomoRichEditor = forwardRef<GomoRichEditorHandle, GomoRichEditorProps>(({
  contentJson,
  legacyContent,
  placeholder = "Напишите сообщение…",
  minHeightClassName = "min-h-[120px]",
  maxHeightClassName,
  resetKey,
  maxLength,
  showToolbar = true,
  enableTextAlign = false,
  defaultTextAlign = "center",
  showSelectionToolbar = false,
  toolbarClassName,
  autoFocus = false,
  extraExtensions,
  enableTagSuggestions = false,
  enableMediaDrop = false,
  onFilesDropped,
  onFilesPasted,
  onChange,
  onSubmit,
}, ref) => {
  const editorContainerRef = useRef<HTMLDivElement>(null);
  // Keep the latest file handlers reachable from editorProps, which is only
  // read when the editor is created — a stale closure would break drop/paste.
  const onFilesDroppedRef = useRef(onFilesDropped);
  onFilesDroppedRef.current = onFilesDropped;
  const onFilesPastedRef = useRef(onFilesPasted);
  onFilesPastedRef.current = onFilesPasted;
  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;
  const tagsCatalog = useTagsCatalog(enableTagSuggestions);
  const tagsCatalogRef = useRef(tagsCatalog);
  tagsCatalogRef.current = tagsCatalog;
  const composerKey = useMemo(() => String(resetKey ?? "stable"), [resetKey]);
  // Start "handled" at the current key: useEditor already applies the initial
  // content at creation, so we only need to reset when resetKey changes.
  const lastResetKeyRef = useRef<string | null>(composerKey);

  const initialContent = useMemo(
    () => normalizeContent(contentJson, legacyContent),
    [contentJson, legacyContent]
  );

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        codeBlock: false,
        code: false,
        horizontalRule: false,
        dropcursor: enableMediaDrop ? { color: "oklch(var(--primary))", width: 2 } : false,
        link: false,
        underline: false,
      }),
      Underline,
      Link.configure({
        openOnClick: false,
        HTMLAttributes: { class: "text-primary underline" },
      }),
      MentionExtension.configure({
        HTMLAttributes: { class: "mention" },
        suggestion: mentionSuggestion,
      }),
      TextStyle,
      Color,
      Placeholder.configure({ placeholder }),
      SpoilerMark,
      HashtagMark,
      PasteCleanup,
      CharacterCount.configure({
        limit: maxLength ?? null,
        mode: "textSize",
        // ProseMirror exposes custom atoms through textBetween as a leaf
        // separator. Count each custom emoji as one character, not its UUID.
        textCounter: (text) => Array.from(text).length,
      }),
      CustomTabExtension,
      CustomEmojiNode,
      // The custom-emoji replacement popup ("Кастомные эмодзи для …") is
      // intentionally disabled for now — it appeared under every typed or
      // picked Unicode emoji.
      ...(enableTagSuggestions
        ? [createTagSuggestionsExtension(() => tagsCatalogRef.current)]
        : []),
      ...(enableTextAlign
        ? [
            TextAlign.configure({
              types: ["paragraph"],
              alignments: ["left", "center", "right"],
              defaultAlignment: defaultTextAlign,
            }),
          ]
        : []),
      ...(extraExtensions ?? []),
    ],
    [placeholder, maxLength, enableMediaDrop, enableTagSuggestions, extraExtensions, enableTextAlign, defaultTextAlign]
  );

  const handleChange = useCallback(
    (editor: Editor) => {
      const json = editor.getJSON();
      const text = prosemirrorToPlainText(json, "") || editor.getText().trimEnd();
      onChange({ json, text });
    },
    [onChange]
  );

  const editor = useEditor({
    extensions,
    content: initialContent || undefined,
    editorProps: {
      attributes: {
        class: `${minHeightClassName} ${maxHeightClassName ? `${maxHeightClassName} ` : ""}relative z-10 outline-none bg-transparent text-sm sm:text-base`,
        spellcheck: "true",
      },
      handleDrop: (view: EditorView, event: DragEvent) => {
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (files.length === 0 || !onFilesDroppedRef.current) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null;
        onFilesDroppedRef.current(files, pos);
        return true;
      },
      handlePaste: (view: EditorView, event: ClipboardEvent) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (files.length > 0 && onFilesPastedRef.current) {
          event.preventDefault();
          onFilesPastedRef.current(files, view.state.selection.from);
          return true;
        }
        // Copying "/command" from a message bubble brings a trailing newline;
        // pasting it used to create a second empty paragraph that stuck the
        // composer at two lines. Collapse single-line pastes to one line.
        const plain = event.clipboardData?.getData("text/plain") ?? "";
        if (plain && /^[^\r\n]+[\r\n]+\s*$/.test(plain)) {
          event.preventDefault();
          view.dispatch(view.state.tr.insertText(plain.trim()));
          return true;
        }
        return false;
      },
      handleKeyDown: (view: EditorView, event: KeyboardEvent) =>
        handleKeyDownEmojiDelete(view, event),
      handleDOMEvents: {
        beforeinput: (view: EditorView, event: Event) =>
          handleBeforeInputEmojiDelete(view, event),
      },
    },
    onUpdate: ({ editor: e }) => {
      handleChange(e);
    },
  });

  // Keep the placeholder in sync when the parent changes it without remounting
  // the editor (e.g. a bot's `force_reply` / `input_field_placeholder` arrives
  // while the composer is already open).
  useEffect(() => {
    if (!editor) return;
    const ext = editor.extensionManager.extensions.find((e) => e.name === "placeholder");
    if (ext) {
      (ext.options as { placeholder?: string }).placeholder = placeholder;
    }
    try {
      editor.view.dispatch(editor.state.tr);
    } catch {
      // The view can be mid-teardown during unmount.
    }
    editorContainerRef.current
      ?.querySelectorAll<HTMLElement>(".ProseMirror p")
      .forEach((p) => p.setAttribute("data-placeholder", placeholder));
  }, [editor, placeholder]);

  useEffect(() => {
    if (editor && autoFocus) {
      const el = editorContainerRef.current;
      if (el) {
        const editable = el.querySelector('[contenteditable]') as HTMLElement | null;
        if (editable) {
          // Capture scroll position and restore if browser forces a scroll
          const scrollY = window.scrollY;
          const scrollX = window.scrollX;
          editable.focus({ preventScroll: true });
          requestAnimationFrame(() => {
            if (window.scrollY !== scrollY || window.scrollX !== scrollX) {
              window.scrollTo({ top: scrollY, left: scrollX, behavior: 'instant' });
            }
          });
          return;
        }
      }
      editor.commands.focus("end");
    }
  }, [editor, autoFocus]);

  // The app loads the user's Google Font with font-display: swap, so on the
  // VERY first open of a composer the custom font can still be downloading
  // while the editor is already focused. Chromium lays out the caret using
  // fallback-font metrics, and when the font swaps in the glyphs shift but the
  // caret keeps its stale rect — it reads as sitting in the middle of the
  // letters instead of after them. On the second open the font is cached, so
  // the problem vanishes. Fix: once document.fonts.ready resolves (or any font
  // batch finishes loading), re-apply the DOM selection at the current
  // position — a fresh range makes the browser recompute the caret rect
  // against the final font metrics. Harmless no-op when the caret is already
  // correct (or the editor isn't focused).
  useEffect(() => {
    if (!editor) return;
    const fonts = typeof document !== "undefined" ? document.fonts : null;
    if (!fonts || typeof fonts.ready?.then !== "function") return;
    let cancelled = false;
    const realignCaret = () => {
      try {
        const view = editor.view;
        if (cancelled || editor.isDestroyed || !editor.isFocused || view.composing) return;
        const sel = view.state.selection;
        // Only the caret needs realigning. Skipping non-empty selections is
        // also what keeps a NodeSelection (e.g. a selected custom emoji atom)
        // from being collapsed by the re-applied range below.
        if (!sel.empty) return;
        // Force a synchronous reflow so the inline text is laid out with the
        // now-loaded font before the selection is re-applied — otherwise the
        // browser could still measure the caret against the stale layout.
        void view.dom.getBoundingClientRect();
        const pos = view.domAtPos(sel.from);
        if (!pos) return;
        // The editor lives in the top-level document (no shadow DOM), so
        // window.getSelection() is the right selection object.
        const domSel = window.getSelection?.();
        if (!domSel) return;
        const range = document.createRange();
        range.setStart(pos.node, pos.offset);
        range.collapse(true);
        domSel.removeAllRanges();
        domSel.addRange(range);
      } catch {
        // Realignment is best-effort — never let a font-load callback crash.
      }
    };
    fonts.ready.then(realignCaret).catch(() => {});
    // Also catch font batches that start loading after the editor mounted
    // (e.g. the user changes the font in Settings while a composer is open).
    fonts.addEventListener?.("loadingdone", realignCaret);
    return () => {
      cancelled = true;
      fonts.removeEventListener?.("loadingdone", realignCaret);
    };
  }, [editor]);

  // Reset the editor ONLY when the parent explicitly asks for it (resetKey changes).
  // The old code reset on every contentJson change — but parents echo the editor's own
  // output back via onChange, so this fired on every keystroke, calling setContent()
  // and yanking the cursor to the end of the text (and killing input after a spoiler).
  useEffect(() => {
    if (!editor || lastResetKeyRef.current === composerKey) return;
    lastResetKeyRef.current = composerKey;
    const nextContent = normalizeContent(contentJson, legacyContent);
    editor.commands.setContent(nextContent ?? EMPTY_EDITOR_STATE, { emitUpdate: false });
  }, [editor, composerKey, contentJson, legacyContent]);

  useImperativeHandle(ref, () => ({
    focus: () => {
      const el = editorContainerRef.current;
      if (!el) {
        editor?.commands.focus();
        return;
      }
      const editable = el.querySelector('[contenteditable]') as HTMLElement | null;
      if (!editable) {
        editor?.commands.focus();
        return;
      }
      // Capture scroll position BEFORE focus. Mobile browsers often ignore
      // preventScroll:true and force-scroll to the focused element. We restore
      // the position immediately in the next frame if it changed.
      const scrollY = window.scrollY;
      const scrollX = window.scrollX;
      editable.focus({ preventScroll: true });
      // If the browser still scrolled (it ignores preventScroll on mobile),
      // snap back instantly in the next frame.
      requestAnimationFrame(() => {
        if (window.scrollY !== scrollY || window.scrollX !== scrollX) {
          window.scrollTo({ top: scrollY, left: scrollX, behavior: 'instant' });
        }
      });
    },
    insertText: (text: string, opts) => {
      if (opts?.focus === false) {
        editor?.chain().insertContent(text).run();
      } else {
        editor?.chain().focus().insertContent(text).run();
      }
    },
    clear: () => {
      // Emits an update, so the parent's draft lands on "" in the same tick.
      editor?.commands.clearContent();
    },
    insertEmoji: (data, opts) => {
      const node = {
        type: 'customEmoji',
        attrs: { emojiId: data.emojiId, fallback: null, name: data.name },
      };
      if (opts?.focus === false) {
        // Insert at the preserved selection WITHOUT refocusing — used while the
        // emoji panel replaces the soft keyboard (focus() would summon the
        // keyboard right back over the panel). ProseMirror keeps the caret in
        // its state, so the insert lands exactly where the user was typing.
        editor?.chain().insertContent(node).run();
      } else {
        editor?.chain().focus().insertContent(node).run();
      }
    },
    getEditor: () => editor,
  }), [editor]);

  useEffect(() => {
    if (!editor) return;
    const el = editorContainerRef.current;
    if (!el) return;
    // Enter-to-submit is intercepted in the DOCUMENT CAPTURE phase — that runs
    // before ProseMirror's own keydown handler on the contenteditable, so the
    // base keymap never gets to insert the paragraph that used to flash an
    // empty next line on send (and sometimes survived the clear). The old
    // bubble-phase listener ran AFTER ProseMirror had already mutated the doc.
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter") return;
      // Document capture sees every keydown on the page — only the composer.
      const target = event.target as Node | null;
      if (!target || !el.contains(target)) return;
      // No submit handler → Enter is a plain newline (other GomoRichEditor
      // call sites, or a future one). Never swallow it.
      if (!onSubmitRef.current) return;
      // Don't submit while the @-mention/slash popup is open — Enter there
      // selects a user/item. Captured BEFORE ProseMirror runs, so the popup's
      // "active" flag is still set.
      if (
        isSlashPopupActive() ||
        isMentionPopupActive() ||
        isTagPopupActive() ||
        document.querySelector("[data-slash-menu]") !== null ||
        document.querySelector("[data-mention-menu]") !== null
      ) {
        return;
      }
      if (event.shiftKey) return; // Shift+Enter keeps the line break
      if (window.innerWidth < 768) return; // mobile: Enter inserts a newline
      // IME composition (CJK) — Enter commits the composition, it must not send.
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      onSubmitRef.current?.();
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [editor]);

  // Cancel Safari scroll-to-reveal on tap. The global handleAppShellScroll in
  // mobileKeyboard.ts fires too late (after the scroll already happened and
  // caused a visible jank). Instead, arm a flag on mousedown/touchstart and
  // intercept the focus event: blur + refocus with preventScroll, capturing
  // scroll position and restoring it if Safari still scrolled.
  useEffect(() => {
    const el = editorContainerRef.current?.querySelector('[contenteditable]') as HTMLElement | null;
    if (!el) return;
    let tapPending = false;
    let scrollY = 0;
    let scrollX = 0;

    const onTap = () => {
      if (document.activeElement === el) return; // already focused
      tapPending = true;
      scrollY = window.scrollY;
      scrollX = window.scrollX;
    };

    const onFocus = (e: FocusEvent) => {
      if (!tapPending) return;
      tapPending = false;
      // The browser already applied focus and may have scrolled. Blur and
      // refocus with preventScroll, then restore scroll position if it changed.
      e.preventDefault();
      el.blur();
      el.focus({ preventScroll: true });
      requestAnimationFrame(() => {
        if (window.scrollY !== scrollY || window.scrollX !== scrollX) {
          window.scrollTo({ top: scrollY, left: scrollX, behavior: 'instant' });
        }
      });
    };

    el.addEventListener('mousedown', onTap);
    el.addEventListener('touchstart', onTap);
    el.addEventListener('focus', onFocus);
    return () => {
      el.removeEventListener('mousedown', onTap);
      el.removeEventListener('touchstart', onTap);
      el.removeEventListener('focus', onFocus);
    };
  }, [editor]);

  if (!editor) return null;

  return (
    <div className="space-y-6">
      {showToolbar && <Toolbar editor={editor} className={toolbarClassName} />}
      {showSelectionToolbar && <SelectionToolbar editor={editor} />}
      <div ref={editorContainerRef}>
        <EditorContent editor={editor} />
      </div>
    </div>
  );
});

GomoRichEditor.displayName = "GomoRichEditor";
