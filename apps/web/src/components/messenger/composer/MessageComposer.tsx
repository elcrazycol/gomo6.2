import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { AppWindow, SendHorizontal, Pencil, Paperclip, Smile, Sticker, Search, Keyboard, Square } from "lucide-react";
import { GomoRichEditor, type GomoRichEditorHandle } from "@/components/GomoRichEditor";
import {
  EmojiPanel,
  type EmojiKeyboardTransitionInfo,
  type EmojiPanelHandle,
  type PickedSticker,
} from "@/components/emoji/EmojiPanel";

import { useEmojiKeyboardSwap } from "@/hooks/useEmojiKeyboardSwap";
import { useMobileKeyboard } from "@/hooks/useMobileKeyboard";
import {
  getMobileKeyboardState,
  isEditableElement,
  subscribeMobileKeyboard,
} from "@/lib/mobileKeyboard";
import { hapticSuccess, hapticTick } from "@/lib/haptics";
import { EMPTY_EDITOR_STATE } from "@/utils/contentConverter";
import {
  prosemirrorToMessengerText,
  messengerTextToProsemirror,
  messengerTextToPlain,
  isMessengerTextEmpty,
} from "../messengerRichTextUtils";
import type { Attachment, BotCommand, BotMenuButton, BotReplyMarkup, InlineQueryResult, MessageView, UploadingFile } from "../types";
import { VoiceRecorder } from "../VoiceRecorder";
import { ComposerBanners } from "../ComposerBanners";
import { ComposerAttachSheet } from "../ComposerAttachSheet";
import { BotReplyKeyboard, BotReplyKeyboardSheet } from "../BotReplyKeyboard";

interface Props {
  draft: string;
  setDraft: (value: string) => void;
  isSending: boolean;
  onSend: () => void;
  /** A finished voice note, already uploaded; the parent sends the message. */
  onSendVoice?: (attachment: Attachment) => void;
  /** A sticker picked in the shared emoji/sticker keyboard: sent immediately. */
  onSendSticker?: (sticker: PickedSticker) => void;
  composerRef: RefObject<GomoRichEditorHandle | null>;
  onTyping?: (isTyping: boolean) => void;
  editingMessageId?: string | null;
  editingContent?: string;
  onCancelEdit?: () => void;
  onSaveEdit?: (messageId: string, content: string) => void;
  replyToMessage?: MessageView | null;
  replySenderLabel?: string;
  onCancelReply?: () => void;
  pendingAttachments?: Attachment[];
  onAttachmentsChange?: (attachments: Attachment[]) => void;
  /** In-flight uploads shown as progress chips (uploadingFiles=[] hides the row). */
  uploadingFiles?: UploadingFile[];
  /** Starts uploading files; progress is reported back via `uploadingFiles`. */
  onAttachFiles?: (files: File[]) => void;
  /** Slash-command menu of a bot chat (shown while the draft is "/query"). */
  botCommands?: BotCommand[];
  /** Send a no-args command immediately from the command menu. */
  onSendCommand?: (command: string) => void;
  /** Inline mode: @bot query search + choosing a result. */
  onInlineQuery?: (username: string, query: string, offset?: string) => Promise<{
    inline_query_id: string;
    results: InlineQueryResult[];
    next_offset?: string;
    cache_time?: number;
    is_personal?: boolean;
    switch_pm_text?: string;
    switch_pm_parameter?: string;
    bot_user_id?: string;
    bot_username?: string;
  }>;
  onInlineResult?: (inlineQueryId: string, result: InlineQueryResult) => Promise<void>;
  /** Inline switch_pm action: open the bot's chat (optionally with /start param). */
  onInlineSwitchPm?: (botUserId: string, parameter: string) => void;
  /** Latest bot reply keyboard markup (a button in the composer toggles it). */
  botReplyMarkup?: BotReplyMarkup | null;
  /** Send a reply-keyboard button's text immediately. */
  onBotReplyKeyboardPress?: (text: string) => void;
  /** Reply-keyboard request_user button: open the user picker. */
  onBotRequestUser?: (button: import("../types").BotReplyButton) => void;
  /** Open a Web App (Mini App) URL from a bot button/menu. */
  onBotWebApp?: (url: string, buttonText?: string) => void;
  /** Bot's chat menu button (web_app opens a Mini App). */
  botMenuButton?: BotMenuButton | null;
  /** Streaming bot draft can be stopped: show the Stop button in the send slot. */
  canStopDraft?: boolean;
  onStopDraft?: () => void;
  placeholder?: string;
  /** Increment to open the attachment flow from outside (chat menu). */
  attachSignal?: number;
}

/**
 * Messenger composer — always visible, autogrowing input (Telegram/Discord
 * style):
 *
 *  • the input grows with its content up to a max height, then scrolls;
 *  • the emoji button (right, before send) opens the shared overlay
 *    EmojiPanel — Telegram-style keyboard slot on touch, compact dialog on
 *    desktop;
 *  • the ▢ button opens the "full" composer: the formatting toolbar (bold /
 *    color / blur / …) slides in above the input;
 *  • reply / edit / attachment / upload banners stay in flow above the input.
 *
 * The draft is stored in the messenger wire format (BBCode + [e:…] tokens, see
 * messengerRichText.ts) and is edited through GomoRichEditor, so emojis render
 * inline as images and formatting survives the round-trip.
 */
import {
  MAX_LENGTH,
  TYPING_DEBOUNCE_MS,
  DOCUMENT_ACCEPT,
  EMOJI_EXIT_MS,
  getPastedFiles,
} from "./composerUtils";

export const MessageComposer = memo(function MessageComposer({
  draft,
  setDraft,
  isSending,
  onSend,
  onSendVoice,
  onSendSticker,
  composerRef,
  onTyping,
  editingMessageId,
  editingContent,
  onCancelEdit,
  onSaveEdit,
  replyToMessage,
  replySenderLabel,
  onCancelReply,
  pendingAttachments = [],
  onAttachmentsChange,
  uploadingFiles = [],
  onAttachFiles,
  botCommands,
  onSendCommand,
  onInlineQuery,
  onInlineResult,
  onInlineSwitchPm,
  botReplyMarkup,
  onBotReplyKeyboardPress,
  onBotRequestUser,
  onBotWebApp,
  botMenuButton,
  canStopDraft = false,
  onStopDraft,
  placeholder,
  attachSignal = 0,
}: Props) {
  const editorRef = useRef<GomoRichEditorHandle>(null);
  // Stable editor ref callback: keeps the local handle and mirrors it into
  // composerRef (ChatView/MessengerView focus). The tiptap instance itself is
  // captured by the effect below (a ref callback runs during commit / render in
  // tests, so it must not call setState).
  const handleEditorRef = useCallback((node: GomoRichEditorHandle | null) => {
    editorRef.current = node;
    if (composerRef) {
      (composerRef as React.MutableRefObject<GomoRichEditorHandle | null>).current = node;
    }
  }, [composerRef]);
  const rootRef = useRef<HTMLDivElement>(null);
  // Pending native-picker session (launched from the touch attach sheet):
  // while it is up the app has visibly handed the screen to iOS; the close
  // signal (window focus) ends the attach session deterministically.
  const fileSheetFocusRef = useRef<(() => void) | null>(null);
  // While a keyboard-swap sheet (emoji panel / attach sheet) is up, the soft
  // keyboard is gone — but the composer must stay exactly where it was. The
  // sheet session below freezes the chat panel to a fixed top-anchored height
  // (the old keyboard top) for the handover, so no per-frame offset maths is
  // involved and the composer never moves while the OS keyboard animates.
  const sheetSlotRef = useRef(0);
  const sheetAnchorRef = useRef(0);
  const swapTransitionTimerRef = useRef<number | null>(null);
  // The touch attach sheet still uses the keyboard-swap hook (the emoji panel
  // is the shared overlay EmojiPanel with its own keyboard-slot lifecycle).
  // `activeSheet` is "attach" while that sheet occupies the slot.
  const swap = useEmojiKeyboardSwap(editorRef);
  const { isTouch } = useMobileKeyboard();
  const [activeSheet, setActiveSheet] = useState<"attach" | "bot" | null>(null);
  const emojiPanelRef = useRef<EmojiPanelHandle>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const emojiOpenRef = useRef(false);
  // The emoji panel keeps the chat panel pinned above its keyboard-height slot.
  const emojiChatFrozenRef = useRef(false);
  const emojiFreezeWatchCleanupRef = useRef<(() => void) | null>(null);
  const emojiUnfreezeTimerRef = useRef<number | null>(null);
  // Switching from the new emoji panel to the attach sheet (or back): the
  // next owner takes over the frozen slot instead of bouncing it open.
  const switchingToAttachRef = useRef(false);
  const skipAttachCloseAnimationRef = useRef(false);
  // While a swap sheet (attach / bot keyboard) is closing it stays mounted
  // (with the exit slide) and unmounts after a short delay — so closing reads
  // as one smooth motion.
  const [closingSheet, setClosingSheet] = useState<"attach" | "bot" | null>(null);
  const attachCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevActiveSheetRef = useRef(activeSheet);
  // Desktop bot reply keyboard (inline panel above the composer row).
  const [botKeyboardOpen, setBotKeyboardOpen] = useState(false);
  const botKeyboardAvailable = Boolean(
    onBotReplyKeyboardPress && botReplyMarkup?.reply_keyboard && botReplyMarkup.reply_keyboard.length > 0,
  );
  const botKeyboardSignature = useMemo(
    () => (botKeyboardAvailable ? JSON.stringify(botReplyMarkup?.reply_keyboard ?? []) : ""),
    [botKeyboardAvailable, botReplyMarkup],
  );
  const lastBotKeyboardSignatureRef = useRef("");
  useEffect(() => {
    if (!botKeyboardAvailable) {
      lastBotKeyboardSignatureRef.current = "";
      return;
    }
    if (isTouch || !botKeyboardSignature) return;
    if (lastBotKeyboardSignatureRef.current === botKeyboardSignature) return;
    lastBotKeyboardSignatureRef.current = botKeyboardSignature;
    // Telegram shows a bot's reply keyboard the moment the message carrying it
    // arrives; desktop shows it as the compact panel above the composer.
    setBotKeyboardOpen(true);
  }, [botKeyboardAvailable, botKeyboardSignature, isTouch]);

  useEffect(() => () => {
    if (attachCloseTimerRef.current) clearTimeout(attachCloseTimerRef.current);
  }, []);

  // Drop a pending native-picker session listener on unmount (chat closed
  // while the picker is up).
  useEffect(() => () => {
    if (fileSheetFocusRef.current) {
      window.removeEventListener("focus", fileSheetFocusRef.current);
      fileSheetFocusRef.current = null;
    }
  }, []);
  // Bumped when the editor content must be re-seeded from `draft` (edit start,
  // external clear after send) — never on the editor's own keystrokes.
  const [editorResetKey, setEditorResetKey] = useState(0);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTypingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The exact draft value the editor last emitted (null until its first
  // change). Used to tell an EXTERNAL clear (send / cancel-edit empties the
  // parent draft) apart from the editor itself emptying. A boolean
  // "last change came from the editor" flag goes stale when the editor
  // re-emits a value that serializes to the SAME wire text — pressing Enter
  // appends a paragraph whose trailing newline is trimmed by the serializer,
  // so `setDraft` is a no-op, no re-render happens, and the flag stays true;
  // the send-clear then skipped the editor reset and left the text in the box.
  // Seeded with the initial draft (not null): an external change that lands
  // before the editor ever emitted a keystroke (e.g. tapping "inline by @bot"
  // or a switch_inline_query button in an empty composer) must still re-seed
  // the editor, otherwise the parent draft holds "@bot " while the input stays
  // visibly empty.
  const lastEditorDraftRef = useRef<string | null>(draft);
  const prevDraftRef = useRef(draft);
  const prevEditingIdRef = useRef(editingMessageId);

  const isEditing = editingMessageId != null;
  const plainDraft = useMemo(() => messengerTextToPlain(draft), [draft]);
  const hasContent = plainDraft.length > 0;
  // Recording a voice note — or holding an unsent one — owns the row: the input
  // is inert for the whole time, so a click or Tab can never land in the text
  // field underneath.
  const [voiceRowLocked, setVoiceRowLocked] = useState(false);
  const remaining = MAX_LENGTH - plainDraft.length;

  // A message already on its way never blocks the next one (Telegram's clock
  // exists precisely so the reader can keep writing).
  const canSend = isEditing
    ? hasContent
    : uploadingFiles.length === 0 && (hasContent || pendingAttachments.length > 0);

  const editorJson = useMemo(
    () => (draft.trim() ? messengerTextToProsemirror(draft) : EMPTY_EDITOR_STATE),
    [draft],
  );

  // ── Bot command suggestions (typing "/" in a bot chat) ───────────────────
  const botCommandQuery = useMemo(() => {
    if (!botCommands || botCommands.length === 0 || isEditing) return null;
    if (pendingAttachments.length > 0 || uploadingFiles.length > 0) return null;
    // Use the raw draft (not plainDraft, which trims): a trailing space after
    // the command must close the menu, not leave it stuck open.
    const raw = draft;
    if (!raw.startsWith("/") || raw.includes(" ") || raw.includes("\n")) return null;
    const query = raw.slice(1).toLowerCase();
    if (!/^[a-z0-9_]*$/.test(query)) return null;
    return query;
  }, [botCommands, isEditing, pendingAttachments.length, uploadingFiles.length, draft]);
  const commandSuggestions = useMemo(() => {
    if (botCommandQuery === null || !botCommands) return [] as BotCommand[];
    return botCommands
      .filter((cmd) => cmd.command.toLowerCase().startsWith(botCommandQuery))
      .slice(0, 8);
  }, [botCommands, botCommandQuery]);
  const [commandIndex, setCommandIndex] = useState(0);
  useEffect(() => {
    setCommandIndex(0);
  }, [botCommandQuery]);

  // ── Editor re-seeding ──────────────────────────────────────────────────────
  // Editing starts → load the message content. Draft cleared externally
  // (send / cancel edit) → wipe the editor. Both bump the reset key.
  useEffect(() => {
    if (editingMessageId !== prevEditingIdRef.current) {
      prevEditingIdRef.current = editingMessageId;
      setEditorResetKey((key) => key + 1);
    }
  }, [editingMessageId]);

  useEffect(() => {
    prevDraftRef.current = draft;
    // External draft change (parent cleared after send, started editing, or
    // inserted an @bot query from a switch_inline_query button): the draft no
    // longer matches what the editor last emitted, so re-seed the editor.
    // The editor's own keystrokes update lastEditorDraftRef before setDraft,
    // so they never trigger a reset and the caret is never yanked mid-edit.
    if (draft !== lastEditorDraftRef.current) {
      lastEditorDraftRef.current = draft;
      setEditorResetKey((key) => key + 1);
    }
  }, [draft]);

  // ── Typing indicator ───────────────────────────────────────────────────────
  const stopTyping = useCallback(() => {
    if (isTypingRef.current) {
      isTypingRef.current = false;
      onTyping?.(false);
    }
    if (typingTimer.current) {
      clearTimeout(typingTimer.current);
      typingTimer.current = null;
    }
  }, [onTyping]);

  useEffect(() => () => {
    if (typingTimer.current) clearTimeout(typingTimer.current);
  }, []);

  const applyBotCommand = useCallback((cmd: BotCommand) => {
    if (!cmd.takes_args && onSendCommand) {
      // A command without arguments is sent at once — no extra tap.
      stopTyping();
      editorRef.current?.clear();
      hapticSuccess();
      onSendCommand(cmd.command);
      return;
    }
    // Commands that expect arguments (or no sender callback) fill "/cmd "
    // and keep the editor focused for the user's text.
    const next = `/${cmd.command} `;
    lastEditorDraftRef.current = next;
    setDraft(next);
    setEditorResetKey((key) => key + 1);
    requestAnimationFrame(() => editorRef.current?.focus());
  }, [setDraft, onSendCommand, stopTyping]);

  // ── Inline mode (@botusername query) ─────────────────────────────────────
  const inlineMatch = useMemo(() => {
    if (!onInlineQuery || isEditing) return null;
    const match = draft.match(/(?:^|\s)@([A-Za-z0-9_]{1,32}bot)(?:\s+([\s\S]*))?$/);
    if (!match) return null;
    const query = (match[2] ?? "").trim();
    return { username: match[1], query, key: `${match[1]}:${query}` };
  }, [draft, isEditing, onInlineQuery]);
  type InlineEntry = { result: InlineQueryResult; queryId: string };
  const [inlineState, setInlineState] = useState<{
    key: string;
    queryId: string;
    results: InlineEntry[];
    nextOffset: string;
    loading: boolean;
    loadingMore: boolean;
    error: string | null;
    switchPmText: string;
    switchPmParameter: string;
    botUserId: string;
    botUsername: string;
  } | null>(null);
  const inlineGenerationRef = useRef(0);
  useEffect(() => {
    const generation = ++inlineGenerationRef.current;
    if (!inlineMatch || !onInlineQuery) {
      setInlineState(null);
      return;
    }
    setInlineState((prev) => (prev && prev.key === inlineMatch.key
      ? prev
      : {
          key: inlineMatch.key, queryId: "", results: [], nextOffset: "", loading: true, loadingMore: false, error: null,
          switchPmText: "", switchPmParameter: "", botUserId: "", botUsername: "",
        }));
    const timer = setTimeout(() => {
      void onInlineQuery(inlineMatch.username, inlineMatch.query)
        .then((res) => {
          if (generation !== inlineGenerationRef.current) return;
          setInlineState({
            key: inlineMatch.key,
            queryId: res.inline_query_id,
            results: (res.results ?? []).map((result) => ({ result, queryId: res.inline_query_id })),
            nextOffset: res.next_offset ?? "",
            loading: false,
            loadingMore: false,
            error: null,
            switchPmText: res.switch_pm_text ?? "",
            switchPmParameter: res.switch_pm_parameter ?? "",
            botUserId: res.bot_user_id ?? "",
            botUsername: res.bot_username ?? "",
          });
        })
        .catch(() => {
          if (generation !== inlineGenerationRef.current) return;
          setInlineState({
            key: inlineMatch.key, queryId: "", results: [], nextOffset: "", loading: false, loadingMore: false,
            error: "Не удалось получить подсказки", switchPmText: "", switchPmParameter: "", botUserId: "", botUsername: "",
          });
        });
    }, 220);
    return () => clearTimeout(timer);
  }, [inlineMatch, onInlineQuery]);
  const inlineMenuOpen = Boolean(inlineMatch && inlineState && inlineState.key === inlineMatch.key);
  const inlineEntries = useMemo(
    () => (inlineMenuOpen && inlineState ? inlineState.results : []),
    [inlineMenuOpen, inlineState],
  );
  const inlineResults = useMemo(() => inlineEntries.map((entry) => entry.result), [inlineEntries]);
  const inlineNextOffset = inlineMenuOpen && inlineState ? inlineState.nextOffset : "";
  const inlineLoadingMore = Boolean(inlineState?.loadingMore);
  const [inlineIndex, setInlineIndex] = useState(0);
  useEffect(() => {
    setInlineIndex(0);
  }, [inlineState?.key, inlineResults.length]);
  const loadMoreInline = useCallback(async () => {
    const match = inlineMatch;
    const state = inlineState;
    if (!match || !state || !onInlineQuery || !state.nextOffset || state.loadingMore) return;
    const generation = inlineGenerationRef.current;
    const key = state.key;
    setInlineState((prev) => (prev && prev.key === key ? { ...prev, loadingMore: true } : prev));
    try {
      const res = await onInlineQuery(match.username, match.query, state.nextOffset);
      if (generation !== inlineGenerationRef.current) return;
      setInlineState((prev) => {
        if (!prev || prev.key !== key) return prev;
        const appended = (res.results ?? []).map((result) => ({ result, queryId: res.inline_query_id }));
        return {
          ...prev,
          results: [...prev.results, ...appended],
          nextOffset: res.next_offset ?? "",
          loadingMore: false,
          switchPmText: res.switch_pm_text ?? prev.switchPmText,
          switchPmParameter: res.switch_pm_parameter ?? prev.switchPmParameter,
          botUserId: res.bot_user_id ?? prev.botUserId,
          botUsername: res.bot_username ?? prev.botUsername,
        };
      });
    } catch {
      if (generation !== inlineGenerationRef.current) return;
      setInlineState((prev) => (prev && prev.key === key ? { ...prev, loadingMore: false, error: "Не удалось получить подсказки" } : prev));
    }
  }, [inlineMatch, inlineState, onInlineQuery]);
  const applyInlineResult = useCallback((entry: InlineEntry) => {
    if (!entry.queryId || !onInlineResult) return;
    const pending = onInlineResult(entry.queryId, entry.result);
    editorRef.current?.clear();
    lastEditorDraftRef.current = "";
    setInlineState(null);
    void pending.catch(() => {});
  }, [onInlineResult]);

  const handleCommandKeyDownCapture = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (commandSuggestions.length === 0 && !inlineMenuOpen) return;
    if (inlineMenuOpen) {
      if (inlineEntries.length === 0) return;
      const last = inlineEntries.length - 1;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        if (inlineIndex >= last && inlineNextOffset && !inlineLoadingMore) {
          void loadMoreInline();
        } else {
          setInlineIndex((index) => (index >= last ? 0 : index + 1));
        }
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        setInlineIndex((index) => (index <= 0 ? last : index - 1));
      } else if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        const chosen = inlineEntries[Math.min(inlineIndex, last)];
        if (chosen) applyInlineResult(chosen);
      }
      return;
    }
    const last = commandSuggestions.length - 1;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      setCommandIndex((index) => (index >= last ? 0 : index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      setCommandIndex((index) => (index <= 0 ? last : index - 1));
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      const chosen = commandSuggestions[Math.min(commandIndex, last)];
      if (chosen) applyBotCommand(chosen);
    }
  }, [applyBotCommand, commandIndex, commandSuggestions, inlineMenuOpen, inlineEntries, inlineNextOffset, inlineLoadingMore, loadMoreInline, inlineIndex, applyInlineResult]);


  const handleEditorChange = useCallback(
    ({ json, text }: { json: unknown; text: string }) => {
      const next = prosemirrorToMessengerText(json);
      lastEditorDraftRef.current = next;
      setDraft(next);

      if (onTyping && text.trim().length > 0) {
        if (!isTypingRef.current) {
          isTypingRef.current = true;
          onTyping(true);
        }
        if (typingTimer.current) clearTimeout(typingTimer.current);
        typingTimer.current = setTimeout(() => {
          isTypingRef.current = false;
          onTyping(false);
          typingTimer.current = null;
        }, TYPING_DEBOUNCE_MS);
      } else if (onTyping) {
        stopTyping();
      }
    },
    [setDraft, onTyping, stopTyping],
  );

  // ── Submit (send button, desktop Enter via GomoRichEditor) ─────────────────
  const handleSubmit = useCallback(() => {
    if (isEditing) {
      const meaningful = !isMessengerTextEmpty(draft);
      if (meaningful && draft.trim() !== editingContent && editingMessageId) {
        onSaveEdit?.(editingMessageId, draft.trim());
      } else {
        onCancelEdit?.();
      }
      return;
    }
    if (uploadingFiles.length === 0 && (hasContent || pendingAttachments.length > 0)) {
      stopTyping();
      // Wipe the editor in the SAME tick as the send: the optimistic store call
      // resolves only after a network round-trip, and waiting for it left the
      // sent text visible (and, on desktop, its Enter-inserted empty line) for
      // as long as the request took. clear() emits onChange, so the parent
      // draft lands on "" immediately too.
      editorRef.current?.clear();
      // The send is the one action a reader wants confirmed by touch; Telegram
      // ticks here too. Android gets the OS haptic, iOS a very quiet click.
      hapticSuccess();
      onSend();
    }
  }, [isEditing, draft, editingContent, editingMessageId, onSaveEdit, onCancelEdit, uploadingFiles, hasContent, pendingAttachments, stopTyping, onSend]);

  // ── Touch attach sheet (paperclip) ────────────────────────────────────────
  // On touch the paperclip does NOT open the native picker directly — iOS
  // steals the keyboard for the sheet and never hands it back (the 2026-08
  // attach bug: the keyboard "уезжает" ~2s after the tap, and the header
  // janks on the next open). Instead an in-app sheet takes the keyboard's
  // slot through the same swap machinery as the emoji panel: the editor blurs
  // deliberately, the composer stays lifted, nothing is left to chance. The
  // native picker only opens AFTER an explicit source choice, and the session
  // ends deterministically (window focus / files picked / any sheet close
  // path) — with the keyboard returning, since the editor is blurred by the
  // swap, so focus() reliably reopens it.
  const endAttachSession = useCallback(() => {
    if (fileSheetFocusRef.current) {
      window.removeEventListener("focus", fileSheetFocusRef.current);
      fileSheetFocusRef.current = null;
    }
    setActiveSheet(null);
    if (swap.open) swap.closePanel(true); // keyboard returns
  }, [swap]);

  const handleSheetClose = useCallback(() => {
    // Outside-tap / Escape: close WITHOUT the keyboard returning — the
    // composer glides down in sync with the sheet's exit slide.
    setActiveSheet(null);
    if (swap.open) swap.closePanel(false);
  }, [swap]);

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    onAttachFiles?.(Array.from(files));
    if (fileInputRef.current) fileInputRef.current.value = "";
    // A picker session produced files — end the attach session (keyboard back).
    endAttachSession();
  }, [onAttachFiles, endAttachSession]);

  // Desktop keeps the plain native dialog — no keyboard to protect there.
  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleAttachOption = useCallback((option: "camera" | "gallery" | "file") => {
    const input = fileInputRef.current;
    if (!input) return;
    // One hidden input serves all three sources — reconfigure it per pick.
    // The gallery takes photos AND videos in one pass (the phone's own grid),
    // the camera is a single photo, and "Файл" is documents only.
    input.removeAttribute("capture");
    input.setAttribute("multiple", "");
    if (option === "camera") {
      input.setAttribute("accept", "image/*");
      input.setAttribute("capture", "environment");
      input.removeAttribute("multiple");
    } else if (option === "gallery") {
      input.setAttribute("accept", "image/*,video/*");
    } else {
      input.setAttribute("accept", DOCUMENT_ACCEPT);
    }
    // The native picker takes over; regaining window focus ends the attach
    // session and returns the keyboard (see endAttachSession).
    if (fileSheetFocusRef.current) {
      window.removeEventListener("focus", fileSheetFocusRef.current);
      fileSheetFocusRef.current = null;
    }
    const onWindowFocus = () => {
      window.removeEventListener("focus", onWindowFocus);
      fileSheetFocusRef.current = null;
      endAttachSession();
    };
    fileSheetFocusRef.current = onWindowFocus;
    window.addEventListener("focus", onWindowFocus);
    input.click();
  }, [endAttachSession]);

  // Closing a swap sheet (attach / bot keyboard) when the emoji trigger is
  // tapped — the new EmojiPanel owns opening itself, so we only hand the slot
  // over and let the sheet unmount immediately (no exit slide over the emoji).
  const handleEmojiTriggerClick = useCallback(() => {
    // Empty composer → stickers first; once the user is typing → emoji first.
    const preferred = hasContent || !onSendSticker ? "emoji" : "stickers";
    emojiPanelRef.current?.setPickerMode?.(preferred);
    if (swap.open && activeSheet) {
      skipAttachCloseAnimationRef.current = true;
      setClosingSheet(null);
      setActiveSheet(null);
      swap.closePanel(false);
    }
  }, [activeSheet, swap, hasContent, onSendSticker]);

  // Paperclip / attach sheet (touch): opens in the keyboard slot; switching
  // from the emoji panel transfers the frozen slot without a bounce.
  const handleAttachTrigger = useCallback(() => {
    setClosingSheet(null);
    if (swap.open && activeSheet === "attach") {
      setActiveSheet(null);
      swap.closePanel(true);
      return;
    }
    // Already closing (the exit slide keeps it visible for ~240ms): a press in
    // that window means "close", and closing always returns the keyboard.
    if (!swap.open && activeSheet !== "attach" && swap.isSheetVisible()) {
      setActiveSheet(null);
      swap.closePanel(true);
      return;
    }
    if (emojiPanelRef.current?.isOpen()) {
      switchingToAttachRef.current = true;
      emojiPanelRef.current.close(false);
    }
    if (swap.open) {
      // The bot keyboard sheet already owns the keyboard slot: hand it over.
      setActiveSheet("attach");
      return;
    }
    setActiveSheet("attach");
    hapticTick(6);
    swap.toggle();
  }, [activeSheet, swap]);

  const lastAttachSignalRef = useRef(attachSignal);
  useEffect(() => {
    if (attachSignal === lastAttachSignalRef.current) return;
    lastAttachSignalRef.current = attachSignal;
    if (isTouch) handleAttachTrigger();
    else openFilePicker();
  }, [attachSignal, isTouch, handleAttachTrigger, openFilePicker]);

  // Bot reply keyboard trigger (inside the input pill, left of emoji).
  // Touch: opens the buttons in the software keyboard's slot, like the emoji
  // panel. Desktop: toggles a compact inline panel above the composer row.
  const handleBotKeyboardTrigger = useCallback(() => {
    if (!botKeyboardAvailable) return;
    hapticTick(6);
    if (!isTouch) {
      const emojiWasOpen = Boolean(emojiPanelRef.current?.isOpen());
      if (emojiWasOpen) emojiPanelRef.current?.close(false);
      setBotKeyboardOpen(emojiWasOpen ? true : (open) => !open);
      return;
    }
    setClosingSheet(null);
    if (swap.open && activeSheet === "bot") {
      setActiveSheet(null);
      swap.closePanel(true);
      return;
    }
    // The bot sheet is mid exit-slide: a press means "close", return keyboard.
    if (!swap.open && activeSheet === "bot" && swap.isSheetVisible()) {
      setActiveSheet(null);
      swap.closePanel(true);
      return;
    }
    if (emojiPanelRef.current?.isOpen()) {
      switchingToAttachRef.current = true;
      emojiPanelRef.current.close(false);
    }
    if (swap.open) {
      // The attach sheet already owns the slot: hand it over.
      setActiveSheet("bot");
      return;
    }
    setActiveSheet("bot");
    swap.toggle();
  }, [activeSheet, botKeyboardAvailable, isTouch, swap]);

  // A bot removing its reply keyboard must also close an open panel.
  useEffect(() => {
    if (botKeyboardAvailable) return;
    setBotKeyboardOpen(false);
    if (activeSheet === "bot") {
      setActiveSheet(null);
      if (swap.open) swap.closePanel(false);
    }
  }, [activeSheet, botKeyboardAvailable, swap]);

  // Desktop: an outside press / Escape closes the inline bot keyboard.
  useEffect(() => {
    if (!botKeyboardOpen || isTouch) return;
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest(".composer")) return;
      if (target.closest("[data-testid='bot-keyboard-sheet']")) return;
      setBotKeyboardOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setBotKeyboardOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [botKeyboardOpen, isTouch]);

  const handleEditorPaste = useCallback((e: React.ClipboardEvent<HTMLElement>) => {
    const files = getPastedFiles(e);
    if (files.length === 0) return; // plain text — let the editor handle it
    e.preventDefault();
    onAttachFiles?.(files);
  }, [onAttachFiles]);

  const handleRemoveAttachment = useCallback((index: number) => {
    if (onAttachmentsChange) {
      onAttachmentsChange(pendingAttachments.filter((_, i) => i !== index));
    }
  }, [pendingAttachments, onAttachmentsChange]);

  // ── Focus retention on the composer chrome ────────────────────────────────
  // A press on the composer's non-interactive parts (pill padding, empty row
  // space, banners…) must not move focus AWAY: the browser would blur the
  // editor and on mobile the soft keyboard flies away as a result. preventDefault on mousedown cancels the browser's default focus
  // move; interactive targets — the editor itself, enabled buttons, links,
  // form fields — fall through and keep their native behaviour. Disabled
  // buttons are covered here as well: on iOS a tap on an inert control
  // dismisses the keyboard with no event to intercept on the button itself.
  // While NOTHING is focused, the chrome press claims the editor directly
  // (synchronously, in the same gesture) so the very first tap — e.g. right
  // after a reply — opens the keyboard cleanly instead of doing a cold open
  // on the next tap.
  const handleComposerMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (
      target.closest(
        "button:not(:disabled), a[href], input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='button'], label",
      )
    ) {
      return;
    }
    e.preventDefault();
    // A press on the composer chrome (pill padding, reply/edit banner…) while
    // the editor is NOT focused — e.g. the very first tap right after a reply
    // was armed — claims focus SYNCHRONOUSLY in the same gesture, so the soft
    // keyboard opens cleanly with the tap. Without this the tap is eaten here
    // (preventDefault, nothing happens) and the NEXT tap on the editor does a
    // cold keyboard open that makes the composer jump. With an emoji/attach
    // sheet session up, the chrome belongs to that session — keep the old
    // no-op.
    if (!swap.open) {
      const active = typeof document !== "undefined" ? document.activeElement : null;
      const editing = !!active && active !== document.body && isEditableElement(active);
      if (!editing) editorRef.current?.focus();
    }
  }, [swap.open]);

  // ── Emoji ────────────────────────────────────────────────────────────────
  // The shared EmojiPanel owns the keyboard slot and keeps the editor blurred:
  // insert at the saved caret without refocusing so several emojis can be
  // added in a row without the keyboard flashing back between them.
  const handleStickerSelect = useCallback((sticker: PickedSticker) => {
    onSendSticker?.(sticker);
  }, [onSendSticker]);

  const handleEmojiSelect = useCallback((data: { emojiId: string; packId: string; url: string; name: string }) => {
    editorRef.current?.insertEmoji(data, { focus: false });
  }, []);

  const handleUnicodeEmojiSelect = useCallback((emoji: string) => {
    editorRef.current?.insertText(emoji, { focus: false });
  }, []);

  const restoreComposerFocus = useCallback((target: HTMLElement | null) => {
    const handle = editorRef.current;
    const dom = handle?.getEditor?.()?.view?.dom;
    if (target && dom && (target === dom || dom.contains(target))) {
      handle?.focus();
      return true;
    }
    return false;
  }, []);

  // ── Emoji panel ↔ keyboard: freeze the chat panel above the panel's slot ──
  // The shared EmojiPanel occupies the exact keyboard height and waits until
  // the OS keyboard has fully retracted. During that handover we pin the chat
  // panel to its current geometry, so the composer never rides the keyboard
  // animation. On close the chat panel stays pinned until the keyboard has
  // climbed back (settled), then the CSS rules take over with identical
  // geometry.
  const clearEmojiFreezeWatch = useCallback(() => {
    const cleanup = emojiFreezeWatchCleanupRef.current;
    emojiFreezeWatchCleanupRef.current = null;
    cleanup?.();
  }, []);

  const clearEmojiUnfreezeTimer = useCallback(() => {
    if (emojiUnfreezeTimerRef.current !== null) {
      window.clearTimeout(emojiUnfreezeTimerRef.current);
      emojiUnfreezeTimerRef.current = null;
    }
  }, []);

  const unfreezeEmojiChatPanel = useCallback((animate = false) => {
    clearEmojiFreezeWatch();
    clearEmojiUnfreezeTimer();
    if (!emojiChatFrozenRef.current) return;
    emojiChatFrozenRef.current = false;
    const chatPanel = rootRef.current?.closest<HTMLElement>(".chat-panel");
    if (!chatPanel) return;
    if (animate) {
      // Outside tap / Escape: the keyboard is not coming back, so expand the
      // chat panel back to full height with the same soft cadence as the
      // panel's exit instead of snapping the list.
      const kb = getMobileKeyboardState();
      const target = Math.max(0, Math.round(window.innerHeight - kb.keyboardInset));
      chatPanel.style.transition = "height 220ms cubic-bezier(0.22, 1, 0.36, 1)";
      void chatPanel.offsetHeight;
      chatPanel.style.height = `${target}px`;
      emojiUnfreezeTimerRef.current = window.setTimeout(() => {
        emojiUnfreezeTimerRef.current = null;
        chatPanel.style.removeProperty("transition");
        chatPanel.style.removeProperty("height");
        chatPanel.style.removeProperty("bottom");
      }, 240);
      return;
    }
    chatPanel.style.removeProperty("transition");
    chatPanel.style.removeProperty("height");
    chatPanel.style.removeProperty("bottom");
  }, [clearEmojiFreezeWatch, clearEmojiUnfreezeTimer]);

  const handleEmojiKeyboardTransitionStart = useCallback(
    ({ keyboardOpen, slotHeight }: EmojiKeyboardTransitionInfo) => {
      clearEmojiFreezeWatch();
      clearEmojiUnfreezeTimer();
      const chatPanel = rootRef.current?.closest<HTMLElement>(".chat-panel");
      if (!chatPanel) return;
      emojiChatFrozenRef.current = true;
      const rect = chatPanel.getBoundingClientRect();
      const currentHeight = chatPanel.offsetHeight;
      chatPanel.style.removeProperty("transition");
      chatPanel.style.bottom = "auto";
      chatPanel.style.height = `${currentHeight}px`;
      if (!keyboardOpen) {
        // No keyboard to retract: glide the chat panel up to sit directly
        // above the panel's keyboard-height slot (same cadence as the panel).
        const targetHeight = Math.max(
          0,
          Math.round(window.innerHeight - rect.top - slotHeight),
        );
        if (Math.abs(targetHeight - currentHeight) > 0.5) {
          chatPanel.style.transition = "height 220ms cubic-bezier(0.22, 1, 0.36, 1)";
          void chatPanel.offsetHeight;
          chatPanel.style.height = `${targetHeight}px`;
        }
      }
    },
    [clearEmojiFreezeWatch, clearEmojiUnfreezeTimer],
  );

  const waitForEmojiKeyboardReturn = useCallback(() => {
    let settleTimer = 0;
    let fallbackTimer = 0;
    let unsubscribe: (() => void) | null = null;
    const stop = () => {
      if (settleTimer) window.clearTimeout(settleTimer);
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      settleTimer = 0;
      fallbackTimer = 0;
      unsubscribe?.();
      unsubscribe = null;
      if (emojiFreezeWatchCleanupRef.current === stop) {
        emojiFreezeWatchCleanupRef.current = null;
      }
    };
    const done = () => {
      stop();
      unfreezeEmojiChatPanel();
    };
    const schedule = () => {
      if (settleTimer) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(done, 90);
    };
    unsubscribe = subscribeMobileKeyboard(() => {
      if (getMobileKeyboardState().isOpen) schedule();
    });
    emojiFreezeWatchCleanupRef.current = stop;
    if (getMobileKeyboardState().isOpen) schedule();
    fallbackTimer = window.setTimeout(done, 900);
  }, [unfreezeEmojiChatPanel]);

  const handleEmojiPanelClose = useCallback(
    (keyboardReturning: boolean) => {
      if (!emojiChatFrozenRef.current) return;
      if (switchingToAttachRef.current) {
        // The attach sheet takes over the same slot: keep the pinned panel
        // for the swap effect to animate from, just drop our ownership.
        switchingToAttachRef.current = false;
        clearEmojiFreezeWatch();
        clearEmojiUnfreezeTimer();
        emojiChatFrozenRef.current = false;
        return;
      }
      if (!keyboardReturning) {
        unfreezeEmojiChatPanel(true);
        return;
      }
      waitForEmojiKeyboardReturn();
    },
    [clearEmojiFreezeWatch, clearEmojiUnfreezeTimer, unfreezeEmojiChatPanel, waitForEmojiKeyboardReturn],
  );

  const handleEmojiKeyboardTransitionCancel = useCallback(() => {
    // The pending open was aborted because the user refocused an editable:
    // the keyboard is on its way back, so keep the pinned geometry until it
    // has settled.
    if (isEditableElement(document.activeElement)) {
      if (!emojiChatFrozenRef.current) return;
      waitForEmojiKeyboardReturn();
    } else {
      unfreezeEmojiChatPanel(true);
    }
  }, [unfreezeEmojiChatPanel, waitForEmojiKeyboardReturn]);

  useEffect(() => () => clearEmojiFreezeWatch(), [clearEmojiFreezeWatch]);

  // ── Keyboard-slot sheet (emoji / touch attach) ↔ keyboard ─────────────────
  // Minimal handover: while a sheet owns the bottom slot we FREEZE the chat
  // panel's geometry to a fixed top-anchored height (the old keyboard's top
  // edge). The OS keyboard animates away/up on its own; nothing in the layout
  // depends on its intermediate height and nothing needs per-frame JS — the
  // message list keeps its exact height, so it never reflows or jumps.
  // When the sheet closes we hold the same geometry until the keyboard has
  // climbed back into the slot, then release it in one step.
  useLayoutEffect(() => {
    const chatPanel = rootRef.current?.closest<HTMLElement>(".chat-panel");
    if (!chatPanel) return;

    if (emojiOpenRef.current) {
      // The new EmojiPanel owns the keyboard slot — leave its frozen chat
      // panel alone and drop the attach sheet's bookkeeping.
      sheetSlotRef.current = 0;
      sheetAnchorRef.current = 0;
      if (swapTransitionTimerRef.current !== null) {
        window.clearTimeout(swapTransitionTimerRef.current);
        swapTransitionTimerRef.current = null;
      }
      return;
    }

    if (swap.open) {
      const anchor = swap.anchorTop ?? swap.height;
      if (sheetSlotRef.current === 0 && !swap.handover) {
        // Cold open: let the height glide down in sync with the sheet's slide.
        chatPanel.style.transition = "height 240ms cubic-bezier(0.22, 1, 0.36, 1)";
        void chatPanel.offsetHeight;
        if (swapTransitionTimerRef.current !== null) {
          window.clearTimeout(swapTransitionTimerRef.current);
        }
        swapTransitionTimerRef.current = window.setTimeout(() => {
          chatPanel.style.removeProperty("transition");
          swapTransitionTimerRef.current = null;
        }, 280);
      } else {
        chatPanel.style.removeProperty("transition");
      }
      sheetSlotRef.current = swap.height;
      sheetAnchorRef.current = anchor;
      chatPanel.style.bottom = "auto";
      chatPanel.style.height = `${anchor}px`;
      return () => {
        if (swapTransitionTimerRef.current !== null) {
          window.clearTimeout(swapTransitionTimerRef.current);
          swapTransitionTimerRef.current = null;
        }
      };
    }

    const held = sheetSlotRef.current;
    if (held === 0) return;
    const anchor = sheetAnchorRef.current;
    const keyboardReturning =
      typeof document !== "undefined" && isEditableElement(document.activeElement);
    const release = (animate: boolean) => {
      sheetSlotRef.current = 0;
      if (animate) {
        const kb = getMobileKeyboardState();
        const target = Math.max(anchor, Math.round(window.innerHeight - kb.keyboardInset));
        chatPanel.style.transition = "height 220ms cubic-bezier(0.22, 1, 0.36, 1)";
        void chatPanel.offsetHeight;
        chatPanel.style.height = `${target}px`;
        if (swapTransitionTimerRef.current !== null) {
          window.clearTimeout(swapTransitionTimerRef.current);
        }
        swapTransitionTimerRef.current = window.setTimeout(() => {
          chatPanel.style.removeProperty("transition");
          chatPanel.style.removeProperty("bottom");
          chatPanel.style.removeProperty("height");
          swapTransitionTimerRef.current = null;
        }, 240);
      } else {
        chatPanel.style.removeProperty("transition");
        chatPanel.style.removeProperty("bottom");
        chatPanel.style.removeProperty("height");
      }
    };
    // No keyboard coming back (outside tap / Escape): let the chat panel glide
    // back to full height together with the sheet's slide-down instead of
    // leaving a growing gap under the composer waiting for a timer.
    if (!keyboardReturning) {
      release(true);
      return;
    }
    // Hand back once the keyboard has ACTUALLY filled the slot. Engine-
    // agnostic signal: `keyboardHeight` grows with the keyboard on every
    // engine (on Android the layout shrinks natively, inset stays 0).
    let raf = 0;
    const poll = () => {
      const kb = getMobileKeyboardState();
      if (Math.max(kb.keyboardInset, kb.keyboardHeight) >= held - 4) {
        release(false);
        return;
      }
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    const timer = setTimeout(() => release(false), 1200);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [swap.open, swap.height, swap.anchorTop, swap.handover]);

  // The composer floats over the message list (like the header), so the list
  // reserves its height as bottom padding — measured here because the composer
  // grows: reply/edit banners, attachment previews, the editor itself, the
  // safe-area pad. Published on the chat root so the scroller and the
  // "to the newest message" button can read it from CSS.
  useEffect(() => {
    const el = rootRef.current;
    const host = el?.closest<HTMLElement>(".chat-view-dnd-root");
    if (!el || !host) return;
    const publish = () => {
      host.style.setProperty("--chat-composer-height", `${el.offsetHeight}px`);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      host.style.removeProperty("--chat-composer-height");
    };
  }, []);

  // Keyboard-geometry diagnostics strip: live numbers pinned to the screen
  // (visualViewport vs state vs the composer's sheet slot). The whole
  // sheet↔keyboard choreography depends on values that cannot be reproduced in

  // jsdom — on-device recordings with these numbers show exactly what the engine
  // reports at the moment of a jump.
  //
  // Opt-in only: the strip used to appear in every dev build, which put a green
  // panel over the chat for anyone running the dev stack (it is not something a
  // messenger user should have to ignore). Enable it when debugging:
  //   ?kb-diag=1 in the URL (a phone has no console) or
  //   localStorage.setItem("kb-diag", "1")  + reload
  // and remove the key (or clear site data) to get rid of it.
  useEffect(() => {
    let fromUrl = false;
    try {
      fromUrl = new URLSearchParams(window.location.search).get("kb-diag") === "1";
    } catch {
      fromUrl = false;
    }
    const enabled =
      fromUrl || (typeof localStorage !== "undefined" && localStorage.getItem("kb-diag") === "1");
    if (!enabled) return;
    const strip = document.createElement("div");
    strip.id = "kb-diag";
    strip.style.cssText =
      "position:fixed;top:4px;left:50%;transform:translateX(-50%);z-index:99999;" +
      "background:rgba(10,10,10,.82);color:#7dfc9b;font:11px/1.5 ui-monospace,Menlo,monospace;" +
      "padding:4px 8px;border-radius:6px;pointer-events:none;white-space:pre;" +
      "max-width:96vw;overflow:hidden;text-align:left;";
    document.body.appendChild(strip);
    let raf = 0;
    const render = () => {
      const vv = typeof window !== "undefined" ? window.visualViewport : null;
      const kb = getMobileKeyboardState();
      const panel = rootRef.current?.closest<HTMLElement>(".chat-panel");
      const local = panel ? panel.style.height || panel.style.getPropertyValue("--kb-sheet") || "''" : "—";
      const active =
        typeof document !== "undefined" && document.activeElement
          ? document.activeElement.tagName
          : "—";
      const lines = [
        `open:${String(swap.open)} emoji:${String(emojiOpen)} sheet:${String(activeSheet)} h:${swap.height} lift:${document.documentElement.style.getPropertyValue("--kb-lift") || "—"}`,
        `kb:${kb.keyboardInset}/${kb.keyboardHeight} vv:${vv ? Math.round(vv.height) : "—"} / ${typeof window !== "undefined" ? window.innerHeight : "—"} offT:${vv ? Math.round(vv.offsetTop) : "—"}`,
        `sheet:${local}`,
        `focus:${active} scroll:${typeof window !== "undefined" ? window.scrollY : "—"}`,
      ].join("\n");
      if (strip.textContent !== lines) strip.textContent = lines;
      raf = requestAnimationFrame(render);
    };
    raf = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(raf);
      strip.remove();
    };
  }, [swap.open, emojiOpen, activeSheet, swap.height]);

  // Clean up the sheet slot on unmount.
  useEffect(() => () => {
    if (swapTransitionTimerRef.current !== null) {
      window.clearTimeout(swapTransitionTimerRef.current);
      swapTransitionTimerRef.current = null;
    }
    clearEmojiFreezeWatch();
    clearEmojiUnfreezeTimer();
    const panel = rootRef.current?.closest<HTMLElement>(".chat-panel");
    panel?.style.removeProperty("transition");
    panel?.style.removeProperty("bottom");
    panel?.style.removeProperty("height");
    emojiChatFrozenRef.current = false;
    emojiOpenRef.current = false;
  }, [clearEmojiFreezeWatch, clearEmojiUnfreezeTimer]);

  // The attach sheet exits with a slide whenever the swap closes from ANY
// path — trigger re-tap, outside tap/Escape, or the hook's own focusin when
// the user taps back into the editor (keyboard returning). Done as a
// RENDER-PHASE adjustment (React re-renders immediately, BEFORE committing):
// an effect-driven version would unmount the sheet for a frame and re-mount
// it to play the exit animation — the visible "panel flies up then slides
// down" pop.
if (!swap.open && prevActiveSheetRef.current && !closingSheet) {
  if (skipAttachCloseAnimationRef.current) {
    skipAttachCloseAnimationRef.current = false;
  } else {
    setClosingSheet(prevActiveSheetRef.current);
  }
}
useEffect(() => {
  prevActiveSheetRef.current = activeSheet;
}, [activeSheet]);
// The swap hook can close itself (e.g. the user taps the editor while a sheet
// is docked); drop the sheet name so the render-phase exit logic settles.
useEffect(() => {
  if (!swap.open && activeSheet) setActiveSheet(null);
}, [swap.open, activeSheet]);
useEffect(() => {
  if (swap.open) {
    if (attachCloseTimerRef.current !== null) {
      clearTimeout(attachCloseTimerRef.current);
      attachCloseTimerRef.current = null;
    }
    return;
  }
  if (!closingSheet) return;
  if (attachCloseTimerRef.current === null) {
    attachCloseTimerRef.current = setTimeout(() => {
      attachCloseTimerRef.current = null;
      setClosingSheet(null);
    }, EMOJI_EXIT_MS);
  }
}, [swap.open, closingSheet]);

  // Outside tap / Escape closes the attach sheet WITHOUT the keyboard (the
  // composer glides down in sync) — same semantics as the emoji panel. The
  // sheet is a body portal, so the composer's own mousedown guard cannot
  // cover it; listen at the document level instead.
  useEffect(() => {
    if (!(swap.open && activeSheet)) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target?.closest(".composer-attach-sheet, .composer-bot-keyboard-sheet")) return;
      // A tap on the composer chrome (pill / toolbar — where BOTH panel
      // triggers live) while a sheet is up is a SWITCH or the trigger's own
      // re-tap business, not an outside tap: closing here would glide the
      // composer down to the bottom while the other panel opens (the
      // "composer drops on attach↔emoji switch").
      if (target?.closest(".composer")) return;
      // A tap on an editable (the composer's editor) must NOT close the sheet
      // here: the tap's own focus closes the swap through the hook's focusin,
      // and the lift is held + the keyboard returns smoothly (refocus path).
      // Closing here would glide the composer DOWN while the keyboard rises —
      // the "blink" on switching back to typing.
      if (target?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
      handleSheetClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleSheetClose();
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [swap.open, activeSheet, handleSheetClose]);

  // Telegram's rule: an empty composer offers the microphone, typing swaps it
  // for send. Editing an existing message never records.
  const showVoiceRecorder = Boolean(onSendVoice)
    && !isEditing
    && !hasContent
    && pendingAttachments.length === 0
    && uploadingFiles.length === 0;

  // `inert` blocks pointer events, focus and the accessibility tree in one go;
  // the opaque draft bar covers the row visually.
  useEffect(() => {
    const row = rootRef.current?.querySelector(".composer-row");
    if (!row) return;
    const targets = Array.from(
      row.querySelectorAll<HTMLElement>(".composer-input-pill > *:not(.composer-action-slot)"),
    );
    targets.forEach((element) => element.toggleAttribute("inert", voiceRowLocked));
    return () => targets.forEach((element) => element.removeAttribute("inert"));
  }, [voiceRowLocked]);

  const sendButton = (
    <button
      type="button"
      className={`send-button${isEditing ? " is-edit" : ""}`}
      disabled={!canSend}
      aria-label={isEditing ? "Сохранить" : "Отправить"}
      onMouseDown={(e) => e.preventDefault()}
      onClick={handleSubmit}
    >
      {isEditing ? <Pencil size={18} /> : <SendHorizontal size={18} />}
    </button>
  );

  const emojiPicker = (
    <EmojiPanel
      ref={emojiPanelRef}
      dockSheet
      onEmojiSelect={handleEmojiSelect}
      onUnicodeEmojiSelect={handleUnicodeEmojiSelect}
      onStickerSelect={onSendSticker ? handleStickerSelect : undefined}
      onRestoreFocus={restoreComposerFocus}
      onOpenChange={(nextOpen) => {
        emojiOpenRef.current = nextOpen;
        setEmojiOpen(nextOpen);
        if (nextOpen) {
          setBotKeyboardOpen(false);
          hapticTick(6);
        }
      }}
      onKeyboardTransitionStart={handleEmojiKeyboardTransitionStart}
      onKeyboardTransitionCancel={handleEmojiKeyboardTransitionCancel}
      onPanelClose={handleEmojiPanelClose}
    >
      <button
        type="button"
        className={`composer-emoji-btn${emojiOpen ? " is-active" : ""}`}
        title={emojiOpen ? "Скрыть эмодзи" : onSendSticker ? "Эмодзи и стикеры" : "Добавить эмодзи"}
        aria-label={emojiOpen ? "Скрыть эмодзи" : onSendSticker ? "Эмодзи и стикеры" : "Добавить эмодзи"}
        aria-pressed={emojiOpen}
        onClick={handleEmojiTriggerClick}
      >
        {hasContent ? <Smile size={18} /> : <Sticker size={18} />}
      </button>
    </EmojiPanel>
  );

  const botKeyboardActive = isTouch
    ? swap.open && activeSheet === "bot"
    : botKeyboardOpen;
  const botMenuWebApp = botMenuButton?.type === "web_app" && botMenuButton.web_app?.url ? botMenuButton : null;
  const botMenuButtonEl = botMenuWebApp ? (
    <button
      type="button"
      className="composer-bot-menu-btn"
      title={botMenuWebApp.text || "Открыть Web App"}
      aria-label={botMenuWebApp.text || "Открыть Web App"}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => onBotWebApp?.(botMenuWebApp.web_app.url, botMenuWebApp.text)}
    >
      <AppWindow size={15} aria-hidden="true" />
      <span>{botMenuWebApp.text || "Web App"}</span>
    </button>
  ) : null;

  const botKeyboardTrigger = botKeyboardAvailable ? (
    <button
      type="button"
      className={`composer-bot-keyboard-btn${botKeyboardActive ? " is-active" : ""}`}
      title={botKeyboardActive ? "Скрыть клавиатуру бота" : "Клавиатура бота"}
      aria-label={botKeyboardActive ? "Скрыть клавиатуру бота" : "Показать клавиатуру бота"}
      aria-pressed={botKeyboardActive}
      onMouseDown={(e) => e.preventDefault()}
      onClick={handleBotKeyboardTrigger}
    >
      <Keyboard size={18} />
    </button>
  ) : null;

  const attachFileInput = (
    <input
      ref={fileInputRef}
      type="file"
      multiple
      accept={`image/*,video/*,audio/*,${DOCUMENT_ACCEPT}`}
      onChange={handleFileSelect}
      style={{ display: "none" }}
    />
  );

  const attachButton = (
    <button
      type="button"
      className="composer-attach-btn"
      onClick={isTouch ? handleAttachTrigger : openFilePicker}
      onMouseDown={(e) => e.preventDefault()}
      aria-label="Прикрепить файл"
    >
      <Paperclip size={18} />
    </button>
  );

  return (
    // The mousedown guard is not an interaction — it only cancels the
    // browser's default focus move on the chrome (see handleComposerMouseDown).
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      ref={rootRef}
      onMouseDown={handleComposerMouseDown}
      onKeyDownCapture={handleCommandKeyDownCapture}
      className={`composer${isSending ? " is-sending" : ""}${swap.open || emojiOpen ? " is-sheet-open" : ""}`}
    >
      {attachFileInput}
      {inlineMenuOpen && (
        <div className="composer-command-menu composer-inline-menu" role="listbox" aria-label="Inline-подсказки">
          {inlineState!.loading ? (
            <div className="composer-inline-state">Ищем у @{inlineMatch!.username}…</div>
          ) : inlineState!.error ? (
            <div className="composer-inline-state is-error">{inlineState!.error}</div>
          ) : inlineEntries.length === 0 ? (
            <div className="composer-inline-state">Ничего не найдено</div>
          ) : (
            <>
              {inlineEntries.map((entry, index) => {
                const result = entry.result;
                const active = index === Math.min(inlineIndex, inlineEntries.length - 1);
                return (
                  <button
                    key={`${entry.queryId}:${result.id}`}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`composer-command-item composer-inline-item${active ? " is-active" : ""}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => applyInlineResult(entry)}
                  >
                    {result.thumb_url ? (
                      <img className="composer-inline-thumb" src={result.thumb_url} alt="" loading="lazy" />
                    ) : (
                      <span className="composer-inline-icon" aria-hidden="true"><Search size={14} /></span>
                    )}
                    <span className="composer-inline-copy">
                      <span className="composer-inline-title">{result.title}</span>
                      {result.description && <span className="composer-inline-desc">{result.description}</span>}
                    </span>
                  </button>
                );
              })}
              {inlineNextOffset && (
                <button
                  type="button"
                  className="composer-inline-more"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void loadMoreInline()}
                  disabled={inlineLoadingMore}
                >
                  {inlineLoadingMore ? "Загружаем…" : "Показать ещё"}
                </button>
              )}
            </>
          )}
          {inlineState?.switchPmText && onInlineSwitchPm && (
            <button
              type="button"
              className="composer-inline-switchpm"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                editorRef.current?.clear();
                lastEditorDraftRef.current = "";
                setInlineState(null);
                onInlineSwitchPm(inlineState.botUserId, inlineState.switchPmParameter);
              }}
            >
              ↗ {inlineState.switchPmText}
            </button>
          )}
        </div>
      )}
      {commandSuggestions.length > 0 && (
        <div className="composer-command-menu" role="listbox" aria-label="Команды бота">
          {commandSuggestions.map((cmd, index) => (
            <button
              key={cmd.command}
              type="button"
              role="option"
              aria-selected={index === Math.min(commandIndex, commandSuggestions.length - 1)}
              className={`composer-command-item${index === Math.min(commandIndex, commandSuggestions.length - 1) ? " is-active" : ""}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyBotCommand(cmd)}
            >
              <span className="composer-command-name">/{cmd.command}</span>
              <span className="composer-command-desc">{cmd.description}</span>
            </button>
          ))}
        </div>
      )}
      <ComposerBanners
        replyToMessage={replyToMessage}
        replySenderLabel={replySenderLabel}
        onCancelReply={onCancelReply}
        isEditing={isEditing}
        onCancelEdit={onCancelEdit}
        uploadingFiles={uploadingFiles}
        pendingAttachments={pendingAttachments}
        onRemoveAttachment={handleRemoveAttachment}
        onFocusEditor={() => editorRef.current?.focus()}
      />

      {!isTouch && botKeyboardAvailable && botKeyboardOpen && botReplyMarkup && onBotReplyKeyboardPress && (
        <BotReplyKeyboard
          markup={botReplyMarkup}
          onPress={onBotReplyKeyboardPress}
          onRequestUser={onBotRequestUser}
          onWebApp={onBotWebApp}
          className="is-inline"
        />
      )}

      <div className="composer-row">
        {/* One unified pill: paperclip, text field, bot/emoji controls and the
            mic/send action all live inside the same capsule. */}
        <div className={`composer-input-pill${botKeyboardAvailable ? " has-bot-keyboard-trigger" : ""}${botMenuButtonEl ? " has-bot-menu-button" : ""}`}>
          {botMenuButtonEl}
          {emojiPicker}
          <div className="composer-input-area" onPaste={handleEditorPaste}>
            {!isEditing && (
              <span className="composer-input-placeholder" aria-hidden="true">
                {placeholder ?? "Сообщение"}
              </span>
            )}
            <GomoRichEditor
              ref={handleEditorRef}
              resetKey={editorResetKey}
              maxLength={MAX_LENGTH}
              contentJson={editorJson}
              onChange={handleEditorChange}
              onSubmit={handleSubmit}
              placeholder={isEditing ? "" : placeholder ?? "Сообщение"}
              minHeightClassName="min-h-[20px]"
              maxHeightClassName="max-h-[128px] overflow-y-auto overscroll-contain"
              showToolbar={false}
              showSelectionToolbar
            />
          </div>

          {!hasContent && botKeyboardTrigger}

          {!hasContent && (
            <div className="composer-attach-btn-wrap">
              {attachButton}
            </div>
          )}

          {remaining < 100 && plainDraft.length > 0 && (
            <span className={`composer-counter ${remaining < 20 ? "is-critical" : ""}`}>
              {remaining}
            </span>
          )}

          {/* Telegram's single round action button: microphone while the field
              is empty, send as soon as there is something to send. One fixed
              slot inside the pill, so the swap is a quiet pop, not a reflow. */}
          <div className="composer-action-slot">
            {canStopDraft && onStopDraft ? (
              <button
                type="button"
                className="send-button is-stop"
                aria-label="Остановить генерацию"
                title="Остановить генерацию"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onStopDraft}
              >
                <Square size={12} fill="currentColor" aria-hidden="true" />
              </button>
            ) : showVoiceRecorder && onSendVoice ? (
              <VoiceRecorder
                onSend={onSendVoice}
                onRowLockChange={setVoiceRowLocked}
              />
            ) : (
              sendButton
            )}
          </div>
        </div>
      </div>

      <ComposerAttachSheet
        open={swap.open && activeSheet === "attach"}
        closing={closingSheet === "attach"}
        height={swap.height || 300}
        onClose={handleSheetClose}
        onOption={handleAttachOption}
      />

      {isTouch && (
        <BotReplyKeyboardSheet
          open={swap.open && activeSheet === "bot"}
          closing={closingSheet === "bot"}
          markup={botKeyboardAvailable ? botReplyMarkup : null}
          height={swap.height || 300}
          onPress={(text) => onBotReplyKeyboardPress?.(text)}
          onRequestUser={onBotRequestUser}
          onWebApp={onBotWebApp}
        />
      )}
    </div>
  );
});
