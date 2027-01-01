import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AppWindow, Lock, MessageCircle, StickyNote, FileUp } from "lucide-react";
import { toast } from "sonner";
import { PentagramLoader } from "@/components/PentagramLoader";
import { isAnimatedAvatarUrl } from "@/components/UserAvatar";
import { storageUrl } from "@/utils/storage";
import { toViewportRect } from "@/utils/domRect";
import {
  getConversationReadThrough,
  isMessageDeleted,
  isSendCancelled,
  queueMarkDelivered,
  selectSelectedConversation,
  useDeletedMessagesVersion,
  useMessengerStore,
} from "@/stores/messengerStore";
import { useLanguageStore } from "@/stores/languageStore";
import { formatTime, getUserColorClass } from "../utils";
import { MessageBubble } from "../MessageBubble";
import { MessageComposer } from "../MessageComposer";
import type { PickedSticker } from "@/components/emoji/EmojiPanel";
import { PackPreviewSheet } from "@/components/emoji/PackPreviewSheet";
import type { PackKind } from "@/lib/assetPacks";
import { UserInfoPanel } from "../UserInfoPanel";
import { parseGiftContent, GiftDetailDialog } from "../MessageContent";
import { GiftMessageCard } from "../GiftMessage";
import { isVoiceUnheard } from "../voice";
import { MessageList, type MessageListHandle, type MessageRenderExtras } from "../MessageList";
import { NotesSettingsDialog } from "../NotesSettingsDialog";
import { NotesPinnedBanner } from "../NotesPinnedBanner";
import { ChatTopbar } from "../ChatTopbar";
import { ChatSelectionBar } from "../ChatSelectionBar";
import { ForwardPickerDialog } from "../ForwardPickerDialog";
import { PinnedMessagesBar } from "../PinnedMessagesBar";
import { ChatSearchHeader, ChatSearchResults, useChatSearch } from "../ChatSearch";
import { messengerApi } from "@/services/messengerApi";
import { useMessengerConnection } from "@/hooks/useMessengerConnection";
import { hasNotesKey, NOTES_LOCKED } from "@/utils/notesCrypto";
import { uploadStagedAttachment } from "../attachmentUpload";
import { releaseStaged, stageFile, stageFiles, validatePickedFiles, type StagedAttachment } from "../mediaStaging";
import { MAX_ALBUM_ATTACHMENTS } from "../attachmentAlbum";
import {
  forgetStagedBatch,
  rememberStagedBatch,
  takeStagedBatch,
} from "../stagedSendRegistry";
import { openVideoEditor } from "@/stores/videoEditorStore";
import { useFileDrop } from "@/hooks/useFileDrop";
import type { GomoRichEditorHandle } from "@/components/GomoRichEditor";
import { isMessengerTextEmpty, messengerTextToCopy, messengerTextToPlain } from "../messengerRichTextUtils";
import type { Attachment, BotCommand, BotMenuButton, BotReplyButton, BotReplyMarkup, InlineQueryResult, MessageView } from "../types";
import { BotDraftBubble } from "../BotDraftBubble";
import { BotWebAppOverlay, type BotWebAppSession } from "../BotWebAppOverlay";
import { BotUserPickerDialog, type PickedBotUser } from "../BotUserPickerDialog";
import { indexById } from "../core/messageModel";
import { flushDrafts, readDraft, writeDraft } from "../core/drafts";
import { dataUrlExtension, dataUrlToBlob } from "@/utils/dataUrl";
import { optimisticAttachment, seedStagedPreviewCache } from "../chatViewStaging";
import { ChatMediaPreviewLayer } from "../ChatMediaPreviewLayer";
import { replyMarkupOf } from "../core/botMarkup";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface Props {
  onBack: () => void;
  composerRef: React.RefObject<GomoRichEditorHandle | null>;
  typingUsername?: string | null;
  onTyping: (isTyping: boolean) => void;
}

export const ChatView = memo(function ChatView({
  onBack,
  composerRef,
  typingUsername,
  onTyping,
}: Props) {
  const language = useLanguageStore((state) => state.language);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const conversation = useMessengerStore(selectSelectedConversation);
  const messages = useMessengerStore((s) => s.messages);
  const lastMessageId = messages.length > 0 ? messages[messages.length - 1]?.id ?? null : null;
  // O(1) lookups by server id for quoted replies and the pinned message —
  // renderMessage used to scan the whole array per quoted bubble.
  const messageById = useMemo(() => indexById(messages), [messages]);
  const isLoading = useMessengerStore((s) => s.isMessagesLoading);
  const isSending = useMessengerStore((s) => s.isSending);
  const me = useMessengerStore((s) => s.me);
  const connection = useMessengerConnection();

  const sendMessage = useMessengerStore((s) => s.sendMessage);
  const clearBotDraft = useMessengerStore((s) => s.clearBotDraft);
  const botDrafts = useMessengerStore((s) => s.botDrafts);
  const insertPendingMessage = useMessengerStore((s) => s.insertPendingMessage);
  const updateAttachmentProgress = useMessengerStore((s) => s.updateAttachmentProgress);
  const failPendingMessage = useMessengerStore((s) => s.failPendingMessage);
  const editMessage = useMessengerStore((s) => s.editMessage);
  const deleteMessage = useMessengerStore((s) => s.deleteMessage);
  const forwardMessages = useMessengerStore((s) => s.forwardMessages);
  const togglePin = useMessengerStore((s) => s.togglePin);
  const toggleReaction = useMessengerStore((s) => s.toggleReaction);
  const markVoiceListened = useMessengerStore((s) => s.markVoiceListened);
  const toggleNotesPin = useMessengerStore((s) => s.toggleNotesPin);
  const toggleNotesReaction = useMessengerStore((s) => s.toggleNotesReaction);
  const setConversationBlockedByMe = useMessengerStore((s) => s.setConversationBlockedByMe);
  const loadConversations = useMessengerStore((s) => s.loadConversations);

  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState<string>("");
  const [requestUserPick, setRequestUserPick] = useState<{ requestId?: string } | null>(null);
  const [dismissedKeyboardId, setDismissedKeyboardId] = useState<string | null>(null);
  // Erasures are journaled outside React state; this tick re-runs the banner
  // cleanup below the moment one lands.
  const deletedMessagesVersion = useDeletedMessagesVersion();

  // The draft belongs to the open conversation, and the state says WHICH
  // conversation it belongs to. That is what makes a switch a single consistent
  // render: `ChatView` is not remounted when the reader switches chats, so a bare
  // piece of state would show the previous chat's text for one render — long
  // enough for the (keyed) composer to mount with it and for its editor to emit
  // it back into the *new* chat. Deriving the text during render removes that
  // window entirely.
  const activeConversationId = conversation?.id ?? null;
  const [draftState, setDraftState] = useState(() => ({
    conversationId: conversation?.id ?? null,
    text: conversation ? readDraft(conversation.id) : "",
  }));
  const draft = draftState.conversationId === activeConversationId
    ? draftState.text
    : activeConversationId
      ? readDraft(activeConversationId)
      : "";

  /**
   * Put text in the composer. `persist: false` is for text that is NOT the
   * reader's draft — the body of a message being edited, which would otherwise
   * overwrite the draft and be lost on cancel (the same for the restore below).
   */
  const applyDraft = useCallback((next: string, persist = true) => {
    setDraftState({ conversationId: activeConversationId, text: next });
    if (!persist || !activeConversationId) return;
    writeDraft(activeConversationId, next);
  }, [activeConversationId]);

  // While editing, the composer's text is the message's body: it must never
  // reach storage as a draft.
  const setDraft = useCallback((next: string) => {
    applyDraft(next, editingMessageId === null);
  }, [applyDraft, editingMessageId]);
  const [showUserInfo, setShowUserInfo] = useState(false);
  const [composerAttachSignal, setComposerAttachSignal] = useState(0);
  const [botCommands, setBotCommands] = useState<BotCommand[]>([]);
  const [botMenuButton, setBotMenuButton] = useState<BotMenuButton | null>(null);
  const [webAppSession, setWebAppSession] = useState<BotWebAppSession | null>(null);
  const [showNotesInfo, setShowNotesInfo] = useState(false);
  const [giftDetailId, setGiftDetailId] = useState<string | null>(null);
  const [giftDetailRecipientId, setGiftDetailRecipientId] = useState<string | null>(null);
  const [giftDetailRecordId, setGiftDetailRecordId] = useState<string | null>(null);
  const [packSheet, setPackSheet] = useState<{ kind: PackKind; packIds: string[] } | null>(null);
  const [unblocking, setUnblocking] = useState(false);
  const [replyToMessage, setReplyToMessage] = useState<MessageView | null>(null);
  // Staged files live only on the device until «Отправить» on the preview
  // screen. Nothing is uploaded while the reader edits/reorders them.
  const [stagedItems, setStagedItems] = useState<StagedAttachment[]>([]);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewCaption, setPreviewCaption] = useState("");
  const [previewCaptionDirty, setPreviewCaptionDirty] = useState(false);
  // Photo/video editors opened from a preview tile.
  const [editingPhoto, setEditingPhoto] = useState<StagedAttachment | null>(null);
  // «Фото 2 из 3» in the editor header — the position among the picked visuals.
  const photoEditorTitle = useMemo(() => {
    if (!editingPhoto) return undefined;
    const visual = stagedItems.filter((item) => item.type === "image" || item.type === "video");
    const index = visual.findIndex((item) => item.id === editingPhoto.id);
    return index >= 0 && visual.length > 1 ? `Фото ${index + 1} из ${visual.length}` : "Фото";
  }, [editingPhoto, stagedItems]);
  // Released on the next render: a same-tick double click must not send the
  // same draft twice, but a NEW message never waits for the previous one.
  const sendLockRef = useRef(false);
  useEffect(() => {
    sendLockRef.current = false;
  }, [draft]);
  // Cleanup of the preview's local object URLs on unmount. Failed batches live
  // in the module registry (they outlive a chat switch) and are freed when the
  // bubble is sent or deleted.
  const stagedItemsRef = useRef<StagedAttachment[]>([]);
  useEffect(() => {
    stagedItemsRef.current = stagedItems;
  }, [stagedItems]);
  useEffect(() => () => {
    stagedItemsRef.current.forEach(releaseStaged);
  }, []);
  // Message-list handle: send-time follow and the pinned-message jump.
  const messageListRef = useRef<MessageListHandle>(null);
  // In-chat search: opened by a long press on the header capsule.
  const [searchOpen, setSearchOpen] = useState(false);
  const handleBack = useCallback(() => {
    messageListRef.current?.flushRead();
    onBack();
  }, [onBack]);
  const handleSearchJump = useCallback((messageId: string) => {
    setSearchOpen(false);
    // Close the results overlay first, then centre/flash the message in the
    // already-mounted list (it pages older history on demand).
    requestAnimationFrame(() => messageListRef.current?.scrollToMessage(messageId));
  }, []);
  const search = useChatSearch({ conversation, messages, onJump: handleSearchJump });
  const openSearch = useCallback(() => {
    search.reset();
    setSearchOpen(true);
  }, [search.reset]);
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    search.reset();
  }, [search.reset]);
  // ── Multi-select mode (long-press a message on touch, «Выбрать» on desktop) ──
  // Selection lives in ChatView, not in the store: it is a view state of the
  // open chat, like search. Any non-empty set turns the topbar into the
  // selection toolbar and makes a tap toggle a message's check circle.
  const [selectedMessageIds, setSelectedMessageIds] = useState<Set<string>>(() => new Set());
  const [confirmDeleteSelected, setConfirmDeleteSelected] = useState(false);
  const [forwardMessageIds, setForwardMessageIds] = useState<string[] | null>(null);
  const selectionMode = selectedMessageIds.size > 0;
  const selectedMessages = useMemo(
    () => messages.filter((m) => selectedMessageIds.has(m.id) && !m.is_deleted && !m.deleting),
    [messages, selectedMessageIds],
  );
  // Telegram rule: any member may delete a message (own or peer's) in any
  // conversation — the server enforces the same boundary.
  const canDeleteSelected = selectedMessages.length > 0;

  const clearSelection = useCallback(() => {
    setSelectedMessageIds(new Set());
    setConfirmDeleteSelected(false);
    if (typeof window !== "undefined") window.getSelection?.()?.removeAllRanges?.();
  }, []);

  const openStickerPack = useCallback((packId: string) => {
    if (!packId) return;
    setPackSheet({ kind: "sticker", packIds: [packId] });
  }, []);

  const openEmojiPacks = useCallback((packIds: string[]) => {
    if (packIds.length === 0) return;
    setPackSheet({ kind: "emoji", packIds });
  }, []);

  const handleStartSelection = useCallback((messageId: string) => {
    if (!messageId) return;
    if (typeof document !== "undefined") {
      const active = document.activeElement;
      if (active instanceof HTMLElement) active.blur();
    }
    if (typeof window !== "undefined") window.getSelection?.()?.removeAllRanges?.();
    setSelectedMessageIds((prev) => {
      if (prev.has(messageId)) return prev;
      const next = new Set(prev);
      next.add(messageId);
      return next;
    });
  }, []);

  const handleToggleSelection = useCallback((messageId: string) => {
    setSelectedMessageIds((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) next.delete(messageId);
      else next.add(messageId);
      return next;
    });
  }, []);

  const handleDeleteSelected = useCallback(() => {
    const ids = [...selectedMessageIds];
    setConfirmDeleteSelected(false);
    setSelectedMessageIds(new Set());
    if (typeof window !== "undefined") window.getSelection?.()?.removeAllRanges?.();
    ids.forEach((id) => { void deleteMessage(id); });
  }, [deleteMessage, selectedMessageIds]);

  const handleForwardSingle = useCallback((messageId: string) => {
    if (!messageId) return;
    setForwardMessageIds([messageId]);
  }, []);

  const handleForwardSend = useCallback(async (targetConversationIds: string[]) => {
    const sourceId = conversation?.id;
    const ids = forwardMessageIds ?? [];
    if (!sourceId || ids.length === 0 || targetConversationIds.length === 0) return;

    const settled = await Promise.allSettled(
      targetConversationIds.map((targetId) => forwardMessages(sourceId, targetId, ids)),
    );
    const failures = settled.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    const successCount = settled.length - failures.length;

    if (successCount > 0) {
      setForwardMessageIds(null);
      if (selectionMode) clearSelection();
      const end = successCount === 1 ? "" : successCount < 5 ? "а" : "ов";
      toast.success(
        targetConversationIds.length === 1
          ? "Сообщение переслано"
          : `Переслано в ${successCount} чат${end}`,
      );
    }
    if (failures.length > 0) {
      const reason = failures[0].reason;
      const message = reason instanceof Error && reason.message ? reason.message : "Не удалось переслать";
      toast.error(message);
      if (successCount === 0) throw reason instanceof Error ? reason : new Error(message);
    }
  }, [clearSelection, conversation?.id, forwardMessageIds, forwardMessages, selectionMode]);

  // Leaving a conversation or hiding the selection must not leak the toolbar
  // into the next chat.
  useEffect(() => {
    setSelectedMessageIds(new Set());
    setConfirmDeleteSelected(false);
    setForwardMessageIds(null);
    setPackSheet(null);
  }, [activeConversationId]);

  // Selection takes over the header row; an open in-chat search panel would
  // otherwise stay over the message list behind the selection toolbar.
  useEffect(() => {
    if (selectionMode) setSearchOpen(false);
  }, [selectionMode]);

  // A selected message that disappeared (remote delete, window change) must
  // not keep the toolbar alive with a stale count.
  useEffect(() => {
    if (selectedMessageIds.size === 0) return;
    const alive = new Set(messages.filter((m) => !m.is_deleted).map((m) => m.id));
    let pruned = false;
    const next = new Set<string>();
    selectedMessageIds.forEach((id) => {
      if (alive.has(id)) next.add(id);
      else pruned = true;
    });
    if (pruned) setSelectedMessageIds(next);
  }, [messages, selectedMessageIds]);

  const latestMessageId = messages[messages.length - 1]?.id;
  const latestMessageSentAt = messages[messages.length - 1]?.sent_at;
  const isNotesChat = Boolean(conversation?.is_notes);
  const storedPinnedMessages = useMessengerStore((s) => s.pinnedMessages ?? []);
  const pinnedMessages = useMemo(() => {
    if (isNotesChat) return [] as MessageView[];
    const pinnedById = new Map<string, MessageView>();
    for (const pin of storedPinnedMessages) {
      if (pin.is_deleted || pin.deleting || isMessageDeleted(pin.id)) continue;
      pinnedById.set(pin.id, pin);
    }
    // Legacy / offline fallback: a single pin from the conversation row whose
    // message is already in the loaded window.
    const legacyId = conversation?.pinned_message_id;
    if (legacyId && !pinnedById.has(legacyId) && !isMessageDeleted(legacyId)) {
      const legacy = messageById.get(legacyId);
      if (legacy && !legacy.is_deleted && !legacy.deleting) pinnedById.set(legacyId, legacy);
    }
    return [...pinnedById.values()];
  }, [isNotesChat, storedPinnedMessages, conversation?.pinned_message_id, messageById, deletedMessagesVersion]);
  const pinnedIdSet = useMemo(() => new Set(pinnedMessages.map((pin) => pin.id)), [pinnedMessages]);

  const openConversationProfile = useCallback((element: HTMLElement) => {
    if (!conversation?.other_user_id || conversation.is_group || conversation.is_notes) return;

    const from = toViewportRect(element.getBoundingClientRect());
    const rawAvatar = conversation.other_avatar_url;
    const avatarSrc = rawAvatar ? storageUrl("post-images", rawAvatar) || rawAvatar : null;
    const profileAvatarOrigin = from && avatarSrc && !isAnimatedAvatarUrl(avatarSrc)
      ? { from, src: avatarSrc }
      : undefined;

    navigate(`/profile/${conversation.other_user_id}`, {
      state: profileAvatarOrigin
        ? { originAvatarRect: profileAvatarOrigin.from, originAvatarSrc: profileAvatarOrigin.src }
        : undefined,
    });
  }, [conversation, navigate]);

  const handleOpenUserProfile = useCallback((userId: string) => {
    if (!userId) return;
    navigate(`/profile/${userId}`);
  }, [navigate]);

  // Pinned notes are shown in a dedicated section on top of the chat. Notes
  // load page by page like any chat, so an older pinned note is hydrated by id
  // into `pinnedNotesById` (one bounded request) instead of forcing the whole
  // history to load. Deleted notes never stay in the curated pinned area.
  const pinnedNotesById = useMessengerStore((s) => s.pinnedNotes ?? []);
  const pinnedNotes = useMemo(() => {
    if (!isNotesChat) return [] as MessageView[];
    const byId = new Map<string, MessageView>();
    for (const message of messages) {
      if (message.notesPinned && !message.is_deleted) byId.set(message.id, message);
    }
    for (const message of pinnedNotesById) {
      if (!message.is_deleted) byId.set(message.id, message);
    }
    return [...byId.values()].sort(
      (left, right) => Date.parse(left.sent_at) - Date.parse(right.sent_at),
    );
  }, [isNotesChat, messages, pinnedNotesById]);

  // Notes key / conflict state (client-side E2E). The backup blob itself is
  // opaque; its presence tells us whether this key is protected cross-device.
  const [notesBackup, setNotesBackup] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!conversation?.is_notes) return;
    let cancelled = false;
    if (typeof messengerApi.getNotesKey !== "function") return;
    void messengerApi.getNotesKey()
      .then((resp) => {
        if (!cancelled) setNotesBackup(resp?.payload ?? null);
      })
      .catch(() => {
        // Network error: leave unknown so no misleading setup banner appears.
      });
    return () => {
      cancelled = true;
    };
  }, [conversation?.id, conversation?.is_notes, showNotesInfo]);

  const lockedNotesCount = useMemo(() => {
    if (!isNotesChat) return 0;
    return messages.filter((m) => !m.is_deleted && m.content === NOTES_LOCKED).length;
  }, [isNotesChat, messages]);

  const showsNotesKeyBanner = isNotesChat
    && !selectionMode
    && !searchOpen
    && (
      (!hasNotesKey() && (messages.length > 0 || Boolean(conversation?.last_message_at)))
      || (hasNotesKey() && lockedNotesCount > 0)
      || (hasNotesKey()
        && lockedNotesCount === 0
        && notesBackup === null
        && (messages.length > 0 || Boolean(conversation?.last_message_at)))
    );

  // Notes are a normal chronological list — pinned notes included, exactly like
  // Telegram keeps a pinned message in its place in the history. The compact
  // banner above the list is only a shortcut.
  const botKeyboardState = useMemo<{
    messageId: string;
    markup: BotReplyMarkup | null;
    forceReply: boolean;
    placeholder: string;
  } | null>(() => {
    if (!conversation || conversation.is_notes || conversation.is_group) return null;
    let userRepliedAfter = false;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      if (msg.sender_user_id === me?.id) {
        userRepliedAfter = true;
        continue;
      }
      const markup = replyMarkupOf(msg);
      if (!markup) continue;
      if (markup.remove_keyboard) return null;
      const placeholder = markup.input_field_placeholder?.trim() ?? "";
      if (markup.force_reply) {
        // force_reply is one-shot: once the user has sent a message after it,
        // the hint (and placeholder) must disappear.
        return userRepliedAfter
          ? null
          : { messageId: msg.id, markup: null, forceReply: true, placeholder: placeholder || "Напиши ответ боту…" };
      }
      if (markup.reply_keyboard && markup.reply_keyboard.length > 0) {
        // A one-time keyboard is spent as soon as the user sends any message
        // after it (including a request_user pick), even across reloads.
        if (markup.one_time_keyboard && userRepliedAfter) return null;
        return { messageId: msg.id, markup, forceReply: false, placeholder };
      }
    }
    return null;
  }, [conversation?.id, conversation?.is_notes, conversation?.is_group, messages, me?.id]);

  // force_reply is Telegram's one-shot reply prompt: focus the composer as
  // soon as such a message arrives (placeholder alone was not enough).
  const forceReplyMessageId = botKeyboardState?.forceReply ? botKeyboardState.messageId : null;
  const canFocusForceReply = Boolean(conversation && !conversation.is_group && !conversation.is_notes);
  useEffect(() => {
    if (!forceReplyMessageId || !canFocusForceReply) return;
    const raf = requestAnimationFrame(() => composerRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [forceReplyMessageId, canFocusForceReply, composerRef]);

  const replyKeyboardMarkup = useMemo<BotReplyMarkup | null>(() => {
    const state = botKeyboardState;
    if (!state || !state.markup) return null;
    if (state.markup.one_time_keyboard && dismissedKeyboardId === state.messageId) return null;
    return state.markup;
  }, [botKeyboardState, dismissedKeyboardId]);

  const keyboardPlaceholder = (() => {
    const state = botKeyboardState;
    if (!state) return undefined;
    if (
      state.markup?.one_time_keyboard
      && dismissedKeyboardId === state.messageId
    ) {
      return undefined;
    }
    return state.placeholder || undefined;
  })();
  const botComposerPlaceholder = keyboardPlaceholder;

  // 1:1 chat with a *_bot peer (backend enforces the username suffix).
  const isBotChat = Boolean(
    conversation
    && !conversation.is_group
    && !conversation.is_notes
    && conversation.other_username?.endsWith("bot"),
  );

  // Bot command menu + chat menu button for the composer (1:1 bot chat).
  // Re-fetch when a new message arrives so setChatMenuButton/setMyCommands
  // changes made by a command show up without reopening the chat.
  const botInfoConversationRef = useRef<string | null>(null);
  useEffect(() => {
    const conv = conversation;
    const isBotPeer = Boolean(conv && !conv.is_group && !conv.is_notes && conv.other_username?.endsWith("bot"));
    if (!conv || !isBotPeer) {
      setBotCommands([]);
      setBotMenuButton(null);
      botInfoConversationRef.current = null;
      return;
    }
    if (botInfoConversationRef.current !== conv.id) {
      setBotCommands([]);
      setBotMenuButton(null);
      botInfoConversationRef.current = conv.id;
    }
    if (typeof messengerApi.getConversationBot !== "function") return;
    let cancelled = false;
    void messengerApi.getConversationBot(conv.id)
      .then((info) => {
        if (!cancelled && info?.is_bot) {
          setBotCommands(info.commands ?? []);
          setBotMenuButton(info.menu_button ?? null);
        }
      })
      .catch(() => {
        // Bot metadata is an enhancement; the composer works without it.
      });
    return () => {
      cancelled = true;
    };
  }, [conversation?.id, conversation?.other_username, conversation?.is_group, conversation?.is_notes, lastMessageId]);

  // The unread boundary is captured when the conversation is opened: while the
  // reader reads, their own read line advances and would take the marker away
  // under them. The next open recomputes it (Telegram does the same).
  //
  // Gated on the unread count the conversation had when it was selected: the
  // boundary alone cannot tell "nothing is known to be read" (a chat the reader
  // never opened — a marker belongs at its top) from "the server never recorded a
  // read" (a chat that has none — no marker at all).
  const openingUnreadCount = useMessengerStore((s) => s.openingUnreadCount);
  const unreadBoundaryRef = useRef<{ id: string; at: string | null | undefined } | null>(null);
  if (conversation && unreadBoundaryRef.current?.id !== conversation.id) {
    unreadBoundaryRef.current = {
      id: conversation.id,
      // No unread ⇒ no marker at all (`undefined` = "the caller says nothing"),
      // which is different from `null` = "nothing is known to be read" — the
      // latter is what a chat the reader never opened looks like, and where the
      // marker belongs at the top.
      at: openingUnreadCount > 0 ? getConversationReadThrough(conversation.id) : undefined,
    };
  }
  // Switching chats swaps the composer's per-chat state: the draft comes back
  // for the chat being opened, and the reply/edit/attachment staging of the one
  // being left must not follow the reader. A layout effect, so the staging is
  // gone before the frame paints (the draft itself is already right — it is
  // derived during render).
  useLayoutEffect(() => {
    if (!activeConversationId) return;
    flushDrafts();
    setDraftState((current) => (
      current.conversationId === activeConversationId
        ? current
        : { conversationId: activeConversationId, text: readDraft(activeConversationId) }
    ));
    setReplyToMessage(null);
    setEditingMessageId(null);
    setEditingContent("");
    // Staged files belong to the chat they were picked in.
    setStagedItems((prev) => {
      prev.forEach(releaseStaged);
      return [];
    });
    setPreviewOpen(false);
    setPreviewCaption("");
    setPreviewCaptionDirty(false);
    setSearchOpen(false);
    setShowUserInfo(false);
  }, [activeConversationId]);

  // A message that disappears (deleted here or on another device) must not stay
  // quoted in the composer or open in the editor: the banner would point at
  // something that no longer exists. The journal is the authority — a message
  // missing from `messages` merely because it is outside the loaded window is
  // still a valid reply target.
  useEffect(() => {
    if (replyToMessage && isMessageDeleted(replyToMessage.id)) {
      setReplyToMessage(null);
    }
    if (editingMessageId && isMessageDeleted(editingMessageId)) {
      setEditingMessageId(null);
      setEditingContent("");
    }
  }, [deletedMessagesVersion, replyToMessage, editingMessageId]);

  // Mark the last received message delivered when new messages arrive. Read
  // marking is handled by MessageList's visibility tracking (a message is read
  // only while it is actually on screen).
  useEffect(() => {
    if (!me?.id || !conversation || messages.length === 0) return;
    const lastOther = [...messages].reverse().find(
      (m) => m.sender_user_id !== me.id && !m.is_deleted && !m.deleting && !m.localStatus,
    );
    if (lastOther) {
      queueMarkDelivered(conversation.id, lastOther.id, lastOther.sent_at);
    }
  }, [messages.length, latestMessageId, latestMessageSentAt, conversation?.id]);

  // Jump to the pinned message. The list pages older history on demand, so a
  // pin outside the loaded window still resolves.
  /** Tap on a quote: jump to the quoted message (the list flashes it). */
  const handleJumpToMessage = useCallback((messageId: string) => {
    messageListRef.current?.scrollToMessage(messageId);
  }, []);

  // Scroll to the pinned note on the next frame so the list already contains
  // the target (the pinned strip is a shortcut into the normal chronology).
  const handleJumpToPinnedNote = useCallback((messageId: string) => {
    requestAnimationFrame(() => messageListRef.current?.scrollToMessage(messageId));
  }, []);

  // Telegram's unblock panel replaces the composer while I block the peer.
  // Unblocking restores the composer and refreshes the list so the real
  // presence comes back (the server hid it for both sides while blocked).
  const handleUnblock = useCallback(async () => {
    if (unblocking) return;
    const peerId = conversation?.other_user_id;
    if (!peerId) return;
    setUnblocking(true);
    try {
      await messengerApi.unblockUser(peerId);
      setConversationBlockedByMe(conversation.id, false);
      toast.success("Пользователь разблокирован");
      void loadConversations({ force: true });
    } catch {
      toast.error("Не удалось разблокировать");
    } finally {
      setUnblocking(false);
    }
  }, [unblocking, conversation, setConversationBlockedByMe, loadConversations]);

  const handleJumpToPinned = useCallback((messageId: string) => {
    if (messageId) messageListRef.current?.scrollToMessage(messageId);
  }, []);

  // Escape key to go back to conversation list. Suppressed while the photo
  // editor is up: that screen owns Escape (it steps back a screen, then leaves).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !editingMessageId && !editingPhoto) {
        if (selectionMode) {
          clearSelection();
          return;
        }
        if (searchOpen) {
          closeSearch();
          return;
        }
        handleBack();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleBack, clearSelection, editingMessageId, editingPhoto, searchOpen, closeSearch, selectionMode]);

  // ── Staged media: paperclip / paste / drop → preview → send ──────────────
  // Picking files no longer uploads anything. They are staged locally (object
  // URLs + dimensions), and the preview screen becomes the center of the chat.
  const handleAttachFiles = useCallback(async (files: File[]) => {
    const accepted = validatePickedFiles(files);
    if (accepted.length === 0) return;
    const staged = await stageFiles(accepted);
    if (staged.length === 0) return;
    setStagedItems((prev) => [...prev, ...staged]);
    setPreviewOpen(true);
    // The preview owns the screen: drop the soft keyboard so it cannot push
    // the overlay around while the reader picks tiles.
    (document.activeElement as HTMLElement | null)?.blur?.();
  }, []);

  const handleRemoveStaged = useCallback((id: string) => {
    setStagedItems((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) releaseStaged(target);
      return prev.filter((item) => item.id !== id);
    });
  }, []);

  const handleReorderStaged = useCallback((from: number, to: number) => {
    setStagedItems((prev) => {
      if (from === to || from < 0 || to < 0 || from >= prev.length || to >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }, []);

  const handlePreviewCaption = useCallback((value: string) => {
    setPreviewCaption(value);
    setPreviewCaptionDirty(true);
  }, []);

  const handleClosePreview = useCallback(() => {
    // The caption the reader typed belongs to the composer, not to the picked
    // files: closing the preview keeps it as the draft.
    if (previewCaptionDirty) setDraft(previewCaption);
    setStagedItems((prev) => {
      prev.forEach(releaseStaged);
      return [];
    });
    setPreviewOpen(false);
    setPreviewCaption("");
    setPreviewCaptionDirty(false);
  }, [previewCaptionDirty, previewCaption, setDraft]);

  // Removing the last tile closes the screen instead of leaving an empty
  // preview with a dead send button.
  useEffect(() => {
    if (previewOpen && stagedItems.length === 0) handleClosePreview();
  }, [previewOpen, stagedItems.length, handleClosePreview]);

  // A preview tile tap: the photo editor for an image, the clip editor for a
  // video. Both work on the local file — nothing has been uploaded yet.
  const handleEditStaged = useCallback((item: StagedAttachment) => {
    if (item.type === "image") {
      if (item.previewUrl) setEditingPhoto(item);
      return;
    }
    if (item.type !== "video") return;
    void (async () => {
      const edit = await openVideoEditor(item.file);
      if (!edit) return;
      setStagedItems((prev) => prev.map((candidate) => candidate.id === item.id
        ? {
            ...candidate,
            videoEdit: edit,
            edited: true,
            ...(typeof edit.end === "number"
              ? { duration: Math.max(0.1, edit.end - (edit.start ?? 0)) }
              : {}),
          }
        : candidate));
    })();
  }, []);

  /** Replaces a staged photo with its edited version and returns the new list,
      so «Отправить» from the editor can send the batch it just changed. */
  const applyPhotoEdit = useCallback(async (
    item: StagedAttachment,
    dataUrl: string,
  ): Promise<StagedAttachment[]> => {
    try {
      // Decode in memory, never `fetch(dataUrl)`: the production CSP sets
      // `connect-src 'self' wss: …` without `data:`, so fetching the canvas
      // output was blocked and every edit failed with «Не удалось сохранить фото».
      const blob = dataUrlToBlob(dataUrl);
      const name = `${item.file.name.replace(/\.[^.]+$/, "")}.${dataUrlExtension(dataUrl)}`;
      const staged = await stageFile(new File([blob], name, { type: blob.type || "image/png" }));
      const next = stagedItems.map((candidate) => {
        if (candidate.id !== item.id) return candidate;
        releaseStaged(candidate);
        // Keep the id so the tile keeps its place and drag identity.
        return { ...staged, id: candidate.id, edited: true };
      });
      setStagedItems(next);
      return next;
    } catch {
      toast.error("Не удалось сохранить фото");
      return stagedItems;
    }
  }, [stagedItems]);

  // Uploads the staged batch and turns each chunk into a real message. The
  // optimistic bubbles already exist (local previews + clocks), so the reader
  // watches the rings fill instead of a blocked composer.
  const runStagedSend = useCallback((
    items: StagedAttachment[],
    caption: string,
    parentId?: string,
    reuseClientId?: string,
  ) => {
    const conversationId = conversation?.id;
    if (!conversationId || items.length === 0) return;

    // Telegram's album limit, shared with the renderer's mosaic (and the
    // backend, which rejects more than ten attachments). A retry owns one
    // stored chunk, so it is always a single message.
    const chunkSize = MAX_ALBUM_ATTACHMENTS;
    const chunks: StagedAttachment[][] = reuseClientId
      ? [items]
      : [];
    if (!reuseClientId) {
      for (let index = 0; index < items.length; index += chunkSize) {
        chunks.push(items.slice(index, index + chunkSize));
      }
    }
    const clientIds = reuseClientId
      ? [reuseClientId]
      : chunks.map((_, index) => `c${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 8)}`);

    chunks.forEach((chunk, index) => {
      const clientId = clientIds[index];
      insertPendingMessage({
        conversationId,
        clientId,
        content: index === chunks.length - 1 ? caption : "",
        parentMessageId: index === 0 ? parentId : undefined,
        attachments: chunk.map(optimisticAttachment),
      });
      rememberStagedBatch(clientId, chunk);
    });

    void (async () => {
      for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
        const clientId = clientIds[chunkIndex];
        const chunk = chunks[chunkIndex];
        if (isSendCancelled(clientId)) {
          forgetStagedBatch(clientId);
          continue;
        }
        const uploaded: Attachment[] = [];
        try {
          for (let index = 0; index < chunk.length; index += 1) {
            if (isSendCancelled(clientId)) throw new Error("cancelled");
            const item = chunk[index];
            let lastReported = -1;
            const attachment = await uploadStagedAttachment(item, (percent) => {
              // The ring only needs a few frames per second: message rows are
              // memoized on the message object, so a 60Hz write would re-render
              // every tile on every network tick.
              if (percent >= 100 || percent - lastReported >= 4) {
                lastReported = percent;
                updateAttachmentProgress(conversationId, clientId, index, percent);
              }
            });
            seedStagedPreviewCache(attachment, item);
            uploaded.push(attachment);
          }
          if (isSendCancelled(clientId)) throw new Error("cancelled");
          await sendMessage(
            chunkIndex === chunks.length - 1 ? caption : "",
            clientId,
            chunkIndex === 0 ? parentId : undefined,
            uploaded,
            conversationId,
          );
          forgetStagedBatch(clientId);
          // Videos are not cached by the blob cache (their server preview is a
          // poster, not the clip), so their local object URLs go now.
          chunk.forEach((item) => {
            if (item.type !== "image") releaseStaged(item);
          });
        } catch {
          if (isSendCancelled(clientId)) {
            forgetStagedBatch(clientId);
            continue;
          }
          failPendingMessage(conversationId, clientId);
          toast.error(
            chunk.length > 1
              ? `Не удалось отправить ${chunk.length} файла — попробуйте ещё раз`
              : `Не удалось отправить «${chunk[0].file.name}»`,
          );
          // The later chunks never started: turn their clocks into the
          // tap-to-retry state instead of leaving them pending forever.
          for (let rest = chunkIndex + 1; rest < chunks.length; rest += 1) {
            failPendingMessage(conversationId, clientIds[rest]);
          }
          break;
        }
      }
    })();
  }, [conversation?.id, insertPendingMessage, updateAttachmentProgress, failPendingMessage, sendMessage]);

  const handleSendStaged = useCallback((override?: StagedAttachment[]) => {
    // `override` is the list the photo editor just changed. Guard the shape:
    // the button used to hand its click event in here, which silently turned
    // the whole batch into a non-array and made «Отправить» do nothing.
    const items = Array.isArray(override) ? override : stagedItems;
    if (!conversation || items.length === 0) return;
    const caption = (previewCaptionDirty ? previewCaption : draft).trim();
    const parentId = replyToMessage?.id ?? undefined;
    setPreviewOpen(false);
    setStagedItems([]);
    setPreviewCaption("");
    setPreviewCaptionDirty(false);
    setDraft("");
    setReplyToMessage(null);
    // Follow the optimistic bubble we just wrote, even if the reader had
    // scrolled up to read history.
    requestAnimationFrame(() => messageListRef.current?.scrollToBottom());
    runStagedSend(items, caption, parentId);
  }, [conversation, stagedItems, previewCaptionDirty, previewCaption, draft, replyToMessage, setDraft, runStagedSend]);

  const handleDropFiles = useCallback((files: File[]) => {
    void handleAttachFiles(files);
    composerRef.current?.focus();
  }, [handleAttachFiles, composerRef]);

  const { isDragging: isDraggingFiles, dragHandlers } = useFileDrop(handleDropFiles);

  const handleReply = useCallback((msg: MessageView, opts?: { focus?: boolean }) => {
    setReplyToMessage(msg);
    // The swipe path arms the reply banner MID-DRAG with { focus: false } —
    // focusing there would pop the soft keyboard under the moving finger. The
    // keyboard is summoned on the gesture lift ({ focus: true }) instead.
    // Menu / double-click call without opts and focus right away.
    //
    // The focus must land SYNCHRONOUSLY inside the triggering gesture (menu
    // click / double click / swipe lift are all user gestures): iOS Safari
    // raises the soft keyboard only for a focus in the same event tick, so a
    // deferred (setTimeout) focus silently does nothing there.
    if (opts?.focus !== false) {
      composerRef.current?.focus();
    }
  }, [composerRef]);

  const handleCopy = useCallback((text: string) => {
    // Strip BBCode formatting tags but keep [e:…] tokens — pasting the text
    // back into the messenger re-renders the emojis.
    navigator.clipboard.writeText(messengerTextToCopy(text)).catch(() => {
      const ta = document.createElement("textarea");
      ta.value = messengerTextToCopy(text);
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    });
  }, []);

  const handleCopySelected = useCallback(() => {
    const text = selectedMessages
      .map((message) => messengerTextToCopy(message.content))
      .filter((part) => part.trim().length > 0)
      .join("\n\n");
    if (!text) return;
    navigator.clipboard.writeText(text).catch(() => {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    });
  }, [selectedMessages]);

  const handleCancelReply = useCallback(() => setReplyToMessage(null), []);

    // Avoice note is already uploaded by the recorder; this only sends the
  // message that carries it (same path as an attachment, no caption).
  const handleSendVoice = useCallback(async (attachment: Attachment) => {
    const clientId = `c${Date.now().toString(36)}_v${Math.random().toString(36).slice(2, 8)}`;
    const sentId = await sendMessage("", clientId, replyToMessage?.id ?? undefined, [attachment]);
    if (sentId) setReplyToMessage(null);
  }, [sendMessage, replyToMessage]);

  const handleSendSticker = useCallback((sticker: PickedSticker) => {
    if (!conversation) return;
    const replyTo = replyToMessage?.id ?? undefined;
    setReplyToMessage(null);
    requestAnimationFrame(() => messageListRef.current?.scrollToBottom());
    const clientId = `c${Date.now().toString(36)}_s${Math.random().toString(36).slice(2, 8)}`;
    void Promise.resolve(
      sendMessage("", clientId, replyTo, undefined, undefined, {
        type: "sticker",
        payload: {
          sticker_id: sticker.stickerId,
          pack_id: sticker.packId,
          image_url: sticker.imageUrl,
          name: sticker.name,
          is_animated: sticker.isAnimated,
        },
      }),
    ).catch(() => "");
  }, [conversation, replyToMessage, sendMessage]);

  const sendTextImmediate = useCallback((text: string) => {
    if (!conversation || !text) return;
    if (sendLockRef.current) return;
    sendLockRef.current = true;
    window.setTimeout(() => { sendLockRef.current = false; }, 250);
    const replyTo = replyToMessage?.id ?? undefined;
    setDraft("");
    setReplyToMessage(null);
    requestAnimationFrame(() => messageListRef.current?.scrollToBottom());
    const clientId = `c${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    void Promise.resolve(sendMessage(text, clientId, replyTo)).catch(() => "");
  }, [conversation, replyToMessage, setDraft, sendMessage]);

  const handleBotReplyKeyboardPress = useCallback((text: string) => {
    const state = botKeyboardState;
    if (state?.markup?.one_time_keyboard) setDismissedKeyboardId(state.messageId);
    sendTextImmediate(text);
  }, [botKeyboardState, sendTextImmediate]);

  const openBotWebApp = useCallback(async (url: string, buttonText?: string) => {
    if (!conversation || !url) return;
    try {
      const res = await messengerApi.launchBotWebApp(conversation.id, url);
      setWebAppSession({
        conversationId: conversation.id,
        url,
        initData: res.init_data,
        buttonText,
        botUsername: res.bot_username ?? conversation.other_username,
        botDisplayName: res.bot_display_name ?? conversation.other_display_name,
        startParam: res.start_param || undefined,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Не удалось открыть Web App");
    }
  }, [conversation]);

  const handleBotReplyWebApp = useCallback((url: string, buttonText?: string) => {
    const state = botKeyboardState;
    if (state?.markup?.one_time_keyboard) setDismissedKeyboardId(state.messageId);
    void openBotWebApp(url, buttonText);
  }, [botKeyboardState, openBotWebApp]);

  // Direct link `/messages?user=<bot>&startapp=<param>`: launch the bot's
  // Web App menu button once its bot metadata has loaded.
  const startAppHandledRef = useRef<string | null>(null);
  useEffect(() => {
    if (!conversation || !isBotChat) return;
    const startApp = (searchParams.get("startapp") || "").trim();
    if (!startApp) return;
    const key = `${conversation.id}:${startApp}`;
    if (startAppHandledRef.current === key) return;
    const menu = botMenuButton;
    if (!menu || menu.type !== "web_app" || !menu.web_app?.url) return;
    startAppHandledRef.current = key;
    const next = new URLSearchParams(searchParams);
    next.delete("startapp");
    setSearchParams(next, { replace: true });
    try {
      const url = new URL(menu.web_app.url);
      url.searchParams.set("startapp", startApp);
      void openBotWebApp(url.toString(), menu.text);
    } catch {
      toast.error("У бота некорректный адрес Mini App");
    }
  }, [conversation, isBotChat, searchParams, botMenuButton, openBotWebApp, setSearchParams]);

  // Chat-list Web App button: `?openapp=<token>` launches the bot's menu
  // Mini App once the selected conversation and its bot metadata are ready.
  const openAppHandledRef = useRef<string | null>(null);
  useEffect(() => {
    if (!conversation || !isBotChat) return;
    const token = searchParams.get("openapp");
    if (!token) return;
    const key = `${conversation.id}:${token}`;
    if (openAppHandledRef.current === key) return;
    const menu = botMenuButton;
    if (!menu || menu.type !== "web_app" || !menu.web_app?.url) return;
    openAppHandledRef.current = key;
    const next = new URLSearchParams(searchParams);
    next.delete("openapp");
    setSearchParams(next, { replace: true });
    void openBotWebApp(menu.web_app.url, menu.text);
  }, [conversation, isBotChat, searchParams, botMenuButton, openBotWebApp, setSearchParams]);

  const handleWebAppSendData = useCallback(async (data: string, buttonText?: string) => {
    if (!conversation) throw new Error("Чат не выбран");
    try {
      const msg = await messengerApi.sendBotWebAppData(conversation.id, data, buttonText ?? webAppSession?.buttonText);
      if (msg) useMessengerStore.getState().addMessage(msg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Не удалось отправить данные боту");
      throw err;
    }
  }, [conversation, webAppSession?.buttonText]);

  const handleBotRequestUser = useCallback((button: BotReplyButton) => {
    setRequestUserPick({ requestId: button.request_user?.request_id });
    const state = botKeyboardState;
    if (state?.markup?.one_time_keyboard) setDismissedKeyboardId(state.messageId);
  }, [botKeyboardState]);

  const handlePickedUser = useCallback((user: PickedBotUser) => {
    const request = requestUserPick;
    setRequestUserPick(null);
    if (!conversation || !request) return;
    const clientId = `c${Date.now().toString(36)}_u${Math.random().toString(36).slice(2, 8)}`;
    const replyTo = replyToMessage?.id ?? undefined;
    setReplyToMessage(null);
    requestAnimationFrame(() => messageListRef.current?.scrollToBottom());
    void Promise.resolve(sendMessage(`@${user.username}`, clientId, replyTo, undefined, conversation.id, {
      payload: {
        request_user: {
          ...(request.requestId ? { request_id: request.requestId } : {}),
          user_id: user.id,
          username: user.username,
        },
      },
    })).catch(() => "");
  }, [conversation, requestUserPick, replyToMessage, sendMessage]);

  const selectedBotDraft = conversation ? botDrafts?.[conversation.id] ?? null : null;
  const handleStopBotDraft = useCallback(() => {
    const draft = selectedBotDraft;
    if (!conversation || !draft) return;
    if (typeof clearBotDraft === "function") clearBotDraft(conversation.id, draft.draftId);
    void messengerApi.stopBotDraft(conversation.id, draft.draftId).catch(() => {
      toast.error("Не удалось остановить генерацию");
    });
  }, [conversation, selectedBotDraft, clearBotDraft]);

  // Stable across renders: message rows keep this callback while memoized, so
  // a command link must always reach the latest `sendTextImmediate` (draft /
  // reply state) rather than the closure captured when the row mounted.
  const sendTextImmediateRef = useRef(sendTextImmediate);
  sendTextImmediateRef.current = sendTextImmediate;
  const handleSendCommand = useCallback((command: string) => {
    const text = command.startsWith("/")
      ? command
      : `/${command.replace(/^\/+/, "")}`;
    sendTextImmediateRef.current(text);
  }, []);

  const handleBotCallback = useCallback((messageId: string, data: string) => {
    if (!conversation) return;
    void messengerApi.sendBotCallback(conversation.id, messageId, data).catch(() => {
      toast.error("Не удалось отправить ответ боту");
    });
  }, [conversation]);

  const handleBotSwitchInline = useCallback((botUsername: string, query: string) => {
    const username = botUsername.replace(/^@/, "").trim();
    if (!username) return;
    applyDraft(query ? `@${username} ${query}` : `@${username} `);
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [applyDraft, composerRef]);

  const handleInlineQuery = useCallback(async (username: string, query: string, offset = "") => {
    return messengerApi.inlineQuery(username, query, offset);
  }, []);

  const handleInlineSwitchPm = useCallback((botUserId: string, parameter: string) => {
    if (!botUserId) return;
    const params = new URLSearchParams({ user: botUserId });
    if (parameter) params.set("start", parameter);
    navigate(`/messages?${params.toString()}`);
  }, [navigate]);

  const handleInlineResult = useCallback(async (inlineQueryId: string, result: InlineQueryResult) => {
    if (!conversation) return;
    try {
      const message = await messengerApi.sendInlineResult(conversation.id, inlineQueryId, result.id);
      if (message) useMessengerStore.getState().addMessage(message);
    } catch {
      toast.error("Не удалось отправить результат");
    }
  }, [conversation]);

  const handleSend = useCallback(() => {
    if (isMessengerTextEmpty(draft)) return;
    if (sendLockRef.current) return;
    // The wire format (BBCode tags, [e:…] tokens) inflates the payload — the
    // server enforces 4000 runes, so a fully-formatted near-limit message
    // could be rejected. Block it with a clear error instead of a silent drop.
    if (draft.length > 4000) {
      toast.error("Сообщение слишком длинное — уберите часть форматирования");
      return;
    }
    sendLockRef.current = true;

    const caption = draft.trim();
    const replyTo = replyToMessage?.id ?? undefined;

    // Telegram's model: the composer empties at once and the message lives in
    // the chat with a clock while the outbox delivers it. Waiting for the
    // server here is exactly what used to block the next message.
    setDraft("");
    setReplyToMessage(null);
    // Sending is an explicit "I am here" gesture: follow the message we just
    // wrote, even if the user had scrolled up to read history.
    requestAnimationFrame(() => messageListRef.current?.scrollToBottom());

    const clientId = `c${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    // `Promise.resolve` keeps this safe for a stubbed store in tests, and a
    // rejection must never escape as an unhandled one.
    void Promise.resolve(sendMessage(caption, clientId, replyTo)).catch(() => "");
  }, [draft, sendMessage, replyToMessage, setDraft]);

  const handleStartEdit = useCallback((msgId: string, content: string) => {
    setEditingMessageId(msgId);
    setEditingContent(content);
    // The message body, not a draft.
    applyDraft(content, false);
    // Same synchronous-focus rule as reply: iOS raises the soft keyboard only
    // for a focus that lands in the same event tick as the user gesture (the
    // action-panel click), so a deferred focus silently does nothing there.
    // The editor re-seeds from the new draft on the next commit (resetKey
    // bump) without losing focus — GomoRichEditor keeps the instance.
    composerRef.current?.focus();
  }, [composerRef, applyDraft]);

  const handleCancelEdit = useCallback(() => {
    setEditingMessageId(null);
    setEditingContent("");
    // Cancelling an edit brings back whatever the reader was writing.
    applyDraft(activeConversationId ? readDraft(activeConversationId) : "");
  }, [activeConversationId, applyDraft]);

  const handleSaveEdit = useCallback((msgId: string, content: string) => {
    if (content.trim() && content.trim() !== editingContent) {
      editMessage(msgId, content.trim());
    }
    setEditingMessageId(null);
    setEditingContent("");
    // Same as cancel: the draft the reader had before the edit is still theirs.
    applyDraft(activeConversationId ? readDraft(activeConversationId) : "");
  }, [activeConversationId, editMessage, editingContent, applyDraft]);

  const handleRetryMessage = useCallback((message: MessageView) => {
    // A message whose files failed to upload has no server row yet: retry the
    // staged batch (same client id, so the bubble is replaced, not duplicated).
    const staged = takeStagedBatch(message.client_id);
    if (staged && staged.length > 0) {
      runStagedSend(staged, message.content, message.parent_message_id ?? undefined, message.client_id);
      return;
    }
    void Promise.resolve(
      sendMessage(
        message.content,
        message.client_id,
        message.parent_message_id ?? undefined,
        message.attachments,
        undefined,
        message.type === "sticker" || message.payload
          ? { type: message.type, payload: message.payload ?? undefined }
          : undefined,
      ),
    ).catch(() => "");
  }, [runStagedSend, sendMessage]);

  const renderMessage = useCallback(
    (
      msg: MessageView,
      prev: MessageView | null,
      extras: MessageRenderExtras,
    ) => {
      void language;
      if (!conversation || !me) return null;
      // The reply target and the peer's receipt arrive resolved from the list
      // (it owns the full history + the receipts map), so this renderer's
      // identity does not change on every arrival and message rows can be
      // memoized. `renderVersion` below covers the ambient inputs.
      const { dateLabel, isConsecutive: isGrouped, quoted, peerReceipt } = extras;
      const giftData = parseGiftContent(msg.content, msg.payload);

      if (giftData) {
        // A gift is a standalone centered card, not a side bubble: pill label
        // above, big artwork, recipient line and the View button.
        return (
          <div data-message-id={msg.id}>
            {dateLabel && <div className="date-separator"><span>{dateLabel}</span></div>}
            <div className={`bubble-row msg-gift-row${msg.sender_user_id === me.id ? " is-mine" : ""}`}>
              <GiftMessageCard
                data={giftData}
                isMine={msg.sender_user_id === me.id}
                peer={
                  conversation.is_group
                    ? undefined
                    : {
                        id: conversation.other_user_id,
                        username: conversation.other_username,
                        displayName: conversation.other_display_name,
                        avatarUrl: conversation.other_avatar_url,
                      }
                }
                me={me}
                sentAt={msg.sent_at}
                formatTime={formatTime}
                onOpen={({ giftId, recordId, recipientId }) => {
                  setGiftDetailId(giftId);
                  setGiftDetailRecordId(recordId ?? null);
                  setGiftDetailRecipientId(
                    recipientId ?? (msg.sender_user_id === me.id ? conversation.other_user_id : me.id),
                  );
                }}
              />
            </div>
          </div>
        );
      }

      if (msg.type === "web_app_data") {
        return (
          <div data-message-id={msg.id}>
            {dateLabel && <div className="date-separator"><span>{dateLabel}</span></div>}
            <div className="chat-service-line bot-webapp-data-line">
              <AppWindow size={12} aria-hidden="true" />
              <span>Данные Web App отправлены боту</span>
            </div>
          </div>
        );
      }

      const isInlineBotMessage = !conversation.is_group
        && !conversation.is_notes
        && msg.sender_user_id !== me.id
        && msg.sender_user_id !== conversation.other_user_id;
      return (
        <div data-message-id={msg.id}>
          {dateLabel && <div className="date-separator"><span>{dateLabel}</span></div>}
          {conversation.is_group && !isGrouped && msg.sender_user_id !== me.id && msg.sender_username && (
            <div className={`msg-sender-name ${getUserColorClass(msg.sender_user_id)}`} style={{ fontSize: 12, fontWeight: 600, marginBottom: 2, marginLeft: 4, paddingLeft: 4 }}>
              {msg.sender_username}
            </div>
          )}
          {isInlineBotMessage && (
            <button
              type="button"
              className="msg-sender-name msg-inline-bot-sender"
              onClick={() => handleBotSwitchInline(msg.sender_username || "bot", "")}
              title={`Вставить @${msg.sender_username || "bot"}`}
            >
              <span>inline by</span>
              {" "}
              <span className="msg-inline-bot-username">@{msg.sender_username || "bot"}</span>
            </button>
          )}
          <MessageBubble
            message={msg}
            isMine={msg.sender_user_id === me.id}
            isConsecutive={isGrouped}
            isPinned={pinnedIdSet.has(msg.id)}
            isGroup={conversation.is_group}
            onEdit={handleStartEdit}
            onDelete={deleteMessage}
            onTogglePin={conversation.is_notes ? toggleNotesPin : togglePin}
            onToggleReaction={conversation.is_notes ? toggleNotesReaction : toggleReaction}
            onVoiceListen={msg.sender_user_id === me.id ? undefined : () => void markVoiceListened(msg.id)}
            voiceUnheard={isVoiceUnheard(msg, {
              viewerId: me.id,
              otherUserId: conversation.other_user_id,
              isGroup: conversation.is_group,
              isNotes: conversation.is_notes,
            })}
            viewerId={me.id}
            onRetry={handleRetryMessage}
            onReply={handleReply}
            onCopy={handleCopy}
            onJumpToMessage={handleJumpToMessage}
            onBotCallback={handleBotCallback}
            onBotSwitchInline={handleBotSwitchInline}
            onBotWebApp={openBotWebApp}
            onBotCommand={isBotChat ? handleSendCommand : undefined}
            onForward={conversation.encryption_mode === "e2e" ? undefined : handleForwardSingle}
            onOpenProfile={handleOpenUserProfile}
            quotedMessage={quoted}
            peerReadAt={peerReceipt?.read_at ?? null}
            selectionMode={selectionMode}
            isSelected={selectedMessageIds.has(msg.id)}
            onToggleSelect={handleToggleSelection}
            onStartSelection={handleStartSelection}
            onOpenStickerPack={openStickerPack}
            onOpenEmojiPacks={openEmojiPacks}
          />
        </div>
      );
    },
    [
      conversation,
      me,
      language,
      pinnedIdSet,
      handleStartEdit,
      deleteMessage,
      togglePin,
      toggleNotesPin,
      toggleNotesReaction,
      handleRetryMessage,
      handleReply,
      handleCopy,
      handleJumpToMessage,
      handleBotCallback,
      handleBotSwitchInline,
      openBotWebApp,
      handleSendCommand,
      isBotChat,
      handleForwardSingle,
      handleOpenUserProfile,
      toggleReaction,
      markVoiceListened,
      selectionMode,
      selectedMessageIds,
      handleToggleSelection,
      handleStartSelection,
      openStickerPack,
      openEmojiPacks,
    ],
  );

  // Identity of the ambient render inputs: pinned id, group/notes flags, the
  // reader's own id. Message rows compare it to know whether they must
  // re-render even though their own message object did not change.
  const pinnedVersion = useMemo(
    () => pinnedMessages.map((pin) => pin.id).join(","),
    [pinnedMessages],
  );
  const selectionKey = useMemo(
    () => (selectionMode ? [...selectedMessageIds].sort().join(",") : ""),
    [selectedMessageIds, selectionMode],
  );
  const renderVersion = useMemo(
    () => ({
      pinned: pinnedVersion,
      group: conversation?.is_group ?? false,
      notes: conversation?.is_notes ?? false,
      bot: isBotChat,
      me: me?.id ?? null,
      selection: selectionKey,
    }),
    [pinnedVersion, conversation?.is_group, conversation?.is_notes, isBotChat, me?.id, selectionKey],
  );

  if (!conversation || !me) {
    return (
      <div className="empty-thread hero chat-empty-state">
        <MessageCircle size={18} />
        <h2>Выбери диалог</h2>
        <p>Открой переписку слева или начни разговор из профиля любого пользователя.</p>
      </div>
    );
  }

  return (
    <div
      className={`chat-view-dnd-root${selectionMode ? " has-selection" : ""}${searchOpen && search.tags.length > 0 ? " has-search-tags" : ""}${showsNotesKeyBanner ? " has-notes-key-banner" : ""}`}
      {...dragHandlers}
    >
      {/* Header group: topbar + pinned banner — one grid row */}
      <div className="chat-header-group">
        {selectionMode ? (
          <ChatSelectionBar
            count={selectedMessageIds.size}
            canDelete={canDeleteSelected}
            canForward={conversation.encryption_mode !== "e2e"}
            onClose={clearSelection}
            onCopy={handleCopySelected}
            onForward={() => setForwardMessageIds(selectedMessages.map((message) => message.id))}
            onDelete={() => setConfirmDeleteSelected(true)}
          />
        ) : searchOpen ? (
          <ChatSearchHeader search={search} onClose={closeSearch} />
        ) : (
          <ChatTopbar
            conversation={conversation}
            connection={connection}
            typingUsername={typingUsername}
            onBack={handleBack}
            onOpenInfo={() => setShowUserInfo(true)}
            onOpenProfile={openConversationProfile}
            onOpenSearch={openSearch}
            hasComposerText={messengerTextToPlain(draft).length > 0}
            onAttach={() => setComposerAttachSignal((n) => n + 1)}
          />
        )}

        {/* Pinned messages bar — below topbar, above messages. Notes keep their
            own device-local pinned index/banner. Hidden in selection mode so
            the toolbar has the whole header row. */}
        {!selectionMode && !isNotesChat && pinnedMessages.length > 0 && (
          <PinnedMessagesBar pins={pinnedMessages} onJump={handleJumpToPinned} />
        )}

        {/* Pinned notes: ONE compact row (Telegram's pinned bar), never a
            section that pushes the conversation down. */}
        {!selectionMode && conversation.is_notes && pinnedNotes.length > 0 && (
          <NotesPinnedBanner notes={pinnedNotes} onJump={handleJumpToPinnedNote} />
        )}

        {/* Notes encryption notice: lives in the floating header group right
            under the topbar, never in the message column (where it would sit
            behind the frosted header and read as a ghost message). */}
        {showsNotesKeyBanner && !hasNotesKey() && (
          <div className="notes-key-banner">
            <Lock size={13} />
            <span>Заметки зашифрованы — введи парольную фразу</span>
            <button type="button" className="notes-key-banner-action" onClick={() => setShowNotesInfo(true)}>
              Открыть
            </button>
          </div>
        )}
        {showsNotesKeyBanner && hasNotesKey() && lockedNotesCount > 0 && (
          <div className="notes-key-banner">
            <Lock size={13} />
            <span>{lockedNotesCount} заметок зашифрованы другим ключом</span>
            <button type="button" className="notes-key-banner-action" onClick={() => setShowNotesInfo(true)}>
              Восстановить
            </button>
          </div>
        )}
        {showsNotesKeyBanner && hasNotesKey() && lockedNotesCount === 0 && notesBackup === null && (
          <div className="notes-key-banner">
            <Lock size={13} />
            <span>Заметки не откроются на другом устройстве — задай парольную фразу</span>
            <button type="button" className="notes-key-banner-action" onClick={() => setShowNotesInfo(true)}>
              Настроить
            </button>
          </div>
        )}
      </div>

      {/* Messages */}
      <div className="chat-messages-area">
        {searchOpen && (
          <ChatSearchResults search={search} conversation={conversation} meId={me.id} />
        )}
        {isLoading && messages.length === 0 ? (
          <div className="inline-loader"><PentagramLoader size="md" /></div>
        ) : messages.length === 0 ? (
          conversation.is_notes ? (
            <div className="empty-thread hero notes-empty">
              <div className="notes-empty-icon"><StickyNote size={24} strokeWidth={2} /></div>
              <h2>Личные Заметки</h2>
              <p>Пиши сюда всё, что хочешь сохранить. Каждая заметка шифруется прямо на твоём устройстве — сервер хранит только шифротекст и не может его прочитать.</p>
            </div>
          ) : (
            <div className="empty-thread hero">
              <MessageCircle size={18} />
              <h2>Диалог готов</h2>
              <p>Напиши первое сообщение, и переписка начнётся сразу.</p>
            </div>
          )
        ) : (
          <MessageList
            key={conversation.id}
            ref={messageListRef}
            renderMessage={renderMessage}
            renderVersion={renderVersion}
            messagesOverride={messages}
            unreadBoundaryAt={unreadBoundaryRef.current?.at}
            trailing={selectedBotDraft && !searchOpen
              ? <BotDraftBubble
                  draft={selectedBotDraft}
                  quotedMessage={selectedBotDraft.replyToMessageId
                    ? messageById.get(selectedBotDraft.replyToMessageId) ?? null
                    : null}
                />
              : null}
            trailingKey={selectedBotDraft ? `${selectedBotDraft.draftId}:${selectedBotDraft.updatedAt}` : null}
          />
        )}
      </div>

      {/* Composer — or Telegram's unblock panel while I blocked the peer. */}
      {conversation.blocked_by_me ? (
        <div className="chat-blocked-panel">
          <span className="chat-blocked-copy">
            <strong>
              Вы заблокировали {conversation.other_display_name
                || (conversation.other_username ? `@${conversation.other_username}` : "этого пользователя")}
            </strong>
            <span>Сообщения и звонки недоступны, пока пользователь заблокирован.</span>
          </span>
          <button
            type="button"
            className="chat-blocked-unblock"
            onClick={() => void handleUnblock()}
            disabled={unblocking}
          >
            {unblocking ? "Разблокируем…" : "Разблокировать"}
          </button>
        </div>
      ) : (
      <MessageComposer
        // Keyed by conversation: the composer owns an editor instance, an emoji
        // sheet, a full-mode flag — state that must not survive into another
        // chat. Remounting is what guarantees it (the editor seeds from the
        // draft it is mounted with, so the right chat's text is in the box).
        key={conversation.id}
        draft={draft}
        setDraft={setDraft}
        isSending={isSending}
        onSend={handleSend}
        onSendVoice={handleSendVoice}
        onSendSticker={handleSendSticker}
        composerRef={composerRef}
        onTyping={onTyping}
        editingMessageId={editingMessageId}
        editingContent={editingContent}
        onCancelEdit={handleCancelEdit}
        onSaveEdit={handleSaveEdit}
        replyToMessage={replyToMessage}
        replySenderLabel={replyToMessage ? (replyToMessage.sender_user_id === me?.id ? "Вы" : "Собеседник") : undefined}
        onCancelReply={handleCancelReply}
        onAttachFiles={handleAttachFiles}
        botCommands={botCommands}
        onSendCommand={handleSendCommand}
        onInlineQuery={!conversation.is_group && !conversation.is_notes ? handleInlineQuery : undefined}
        onInlineResult={!conversation.is_group && !conversation.is_notes ? handleInlineResult : undefined}
        onInlineSwitchPm={!conversation.is_group && !conversation.is_notes ? handleInlineSwitchPm : undefined}
        botReplyMarkup={replyKeyboardMarkup}
        onBotReplyKeyboardPress={handleBotReplyKeyboardPress}
        onBotRequestUser={handleBotRequestUser}
        onBotWebApp={handleBotReplyWebApp}
        botMenuButton={botMenuButton}
        canStopDraft={Boolean(selectedBotDraft?.canStop)}
        onStopDraft={handleStopBotDraft}
        placeholder={conversation.is_notes ? "Запиши мысль..." : botComposerPlaceholder}
        attachSignal={composerAttachSignal}
      />
      )}

      {/* Staged media: the picked batch owns the screen until «Отправить».
          Unmounted while the photo editor is open — that screen is full-screen
          and owns Escape, so the preview must not also react to it. */}
      <ChatMediaPreviewLayer
        previewOpen={previewOpen}
        editingPhoto={editingPhoto}
        stagedItems={stagedItems}
        previewCaption={previewCaption}
        previewCaptionDirty={previewCaptionDirty}
        draftPlain={messengerTextToPlain(draft)}
        photoEditorTitle={photoEditorTitle}
        onCaptionChange={handlePreviewCaption}
        onRemove={handleRemoveStaged}
        onReorder={handleReorderStaged}
        onEdit={handleEditStaged}
        onAddMore={(files) => void handleAttachFiles(files)}
        onSend={handleSendStaged}
        onClose={handleClosePreview}
        onEditorApply={(dataUrl) => {
          const item = editingPhoto;
          setEditingPhoto(null);
          if (item) void applyPhotoEdit(item, dataUrl);
        }}
        onEditorCancel={() => setEditingPhoto(null)}
        onEditorSend={(dataUrl) => {
          const item = editingPhoto;
          setEditingPhoto(null);
          void (async () => {
            const next = dataUrl && item ? await applyPhotoEdit(item, dataUrl) : stagedItems;
            handleSendStaged(next);
          })();
        }}
      />

      <BotWebAppOverlay
        session={webAppSession}
        onClose={() => setWebAppSession(null)}
        onSendData={handleWebAppSendData}
        onNavigate={(to) => {
          setWebAppSession(null);
          navigate(to);
        }}
      />

      <BotUserPickerDialog
        open={Boolean(requestUserPick)}
        onClose={() => setRequestUserPick(null)}
        onPick={handlePickedUser}
      />

      {/* Notes security dialog (self-chat): passphrase/recovery unlock + backup */}
      <NotesSettingsDialog
        open={showNotesInfo}
        onOpenChange={setShowNotesInfo}
        conversationId={conversation.id}
        lockedCount={lockedNotesCount}
        hasEncryptedNotes={messages.length > 0 || Boolean(conversation.last_message_at)}
        onKeyChanged={() => setNotesBackup(undefined)}
      />

      {/* Chat info panel (for notes: the notes card with one security menu item) */}
      <UserInfoPanel
        open={showUserInfo}
        onClose={() => setShowUserInfo(false)}
        conversationId={conversation.id}
        userId={conversation.other_user_id || undefined}
        username={conversation.other_username || undefined}
        displayName={conversation.other_display_name}
        avatarUrl={conversation.other_avatar_url}
        isOnline={conversation.other_is_online}
        lastSeenAt={conversation.other_last_seen_at}
        presenceHidden={conversation.presence_hidden}
        isMuted={conversation.is_muted}
        blockedByMe={conversation.blocked_by_me}
        onJumpToMessage={handleJumpToMessage}
        isGroup={conversation.is_group}
        groupName={conversation.group_name}
        groupAvatarUrl={conversation.group_avatar_url}
        memberCount={conversation.member_count}
        isNotes={Boolean(conversation.is_notes)}
        onOpenSecurity={() => setShowNotesInfo(true)}
      />

      {/* Gift detail dialog */}
      {giftDetailId && (
        <GiftDetailDialog
          giftId={giftDetailId}
          recordId={giftDetailRecordId ?? undefined}
          recipientId={giftDetailRecipientId ?? me.id}
          viewerId={me.id}
          open={true}
          onOpenChange={(v) => { if (!v) { setGiftDetailId(null); setGiftDetailRecipientId(null); setGiftDetailRecordId(null); } }}
        />
      )}

      {packSheet && (
        <PackPreviewSheet
          open
          onOpenChange={(open) => { if (!open) setPackSheet(null); }}
          kind={packSheet.kind}
          packIds={packSheet.packIds}
        />
      )}

      {/* Bulk delete confirmation: the toolbar closes only after an explicit
          choice; selection is cleared immediately on confirm while each row
          plays its own delete exit. */}
      <AlertDialog open={confirmDeleteSelected} onOpenChange={setConfirmDeleteSelected}>
        <AlertDialogContent
          aria-describedby={undefined}
          className="z-[150] w-auto min-w-[240px] max-w-[340px] gap-4 rounded-2xl p-5"
        >
          <AlertDialogTitle className="text-center text-[15px] font-semibold leading-5">
            Удалить выбранные сообщения ({selectedMessages.length})?
          </AlertDialogTitle>
          <AlertDialogFooter className="flex-row justify-center gap-2 sm:space-x-0">
            <AlertDialogAction
              className="rounded-full bg-destructive px-4 text-destructive-foreground hover:bg-destructive/90"
              onClick={handleDeleteSelected}
            >
              Удалить
            </AlertDialogAction>
            <AlertDialogCancel className="mt-0 rounded-full">
              Отмена
            </AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Forward picker — multi-select chats, then forward every selected
          message into each of them. */}
      <ForwardPickerDialog
        open={Boolean(forwardMessageIds)}
        onClose={() => setForwardMessageIds(null)}
        onSend={handleForwardSend}
      />

      {/* Drag & drop attach overlay */}
      {isDraggingFiles && (
        <div className="chat-drop-overlay">
          <div className="chat-drop-card">
            <div className="chat-drop-card-icon"><FileUp size={30} /></div>
            <div className="chat-drop-card-title">Отпустите, чтобы прикрепить</div>
            <div className="chat-drop-card-sub">Фото, видео и файлы откроются в предпросмотре</div>
          </div>
        </div>
      )}
    </div>
  );
});
