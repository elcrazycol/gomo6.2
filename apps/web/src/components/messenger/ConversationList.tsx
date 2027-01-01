import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppWindow, BellOff, Gift, Link2, MessageCircle, Pin, StickyNote, UserPlus, Sticker } from "lucide-react";
import { PentagramLoader } from "@/components/PentagramLoader";
import { UserBadge } from "@/components/UserBadge";
import { UserAvatar } from "@/components/UserAvatar";
import { storageUrl } from "@/utils/storage";
import { useMessengerStore } from "@/stores/messengerStore";
import { useLanguageStore } from "@/stores/languageStore";
import { ConversationListSkeleton } from "@/components/skeletons/ContentSkeletons";
import { formatConversationDate, formatPresence, getGroupInitials, getInitials } from "./utils";
import { messengerConversationPreview } from "./messengerRichTextUtils";
import { useMessengerConnection } from "@/hooks/useMessengerConnection";
import { ConversationActionsMenu, type ConversationActionPoint } from "./ConversationActionsMenu";
import type { ConversationView } from "./types";

interface Props {
  onStartChat?: (userId: string) => void;
  onSelectConversation?: (id: string) => void;
  onOpenBotWebApp?: (conversation: ConversationView) => void;
  startingChat?: boolean;
  targetUserId?: string | null;
  isCollapsed?: boolean;
}

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_CANCEL_PX = 10;

/** Long-press / right-click handler for a chat row. */
function useConversationLongPress(onLongPress?: (point: ConversationActionPoint) => void) {
  const timerRef = useRef<number | null>(null);
  const originRef = useRef<{ x: number; y: number } | null>(null);
  const firedRef = useRef(false);
  // On touch, the browser fires its own `contextmenu` around the same moment
  // as our long-press timer. Opening the menu twice (with slightly different
  // coordinates) re-mounted/restarted its reveal, which read as a jerk. Keep
  // track of the touch long-press and swallow that duplicate event.
  const lastPointerTypeRef = useRef<string>("mouse");
  const lastTouchOpenAtRef = useRef(0);

  const clear = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    originRef.current = null;
  }, []);

  useEffect(() => clear, [clear]);

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (!onLongPress) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    clear();
    firedRef.current = false;
    lastPointerTypeRef.current = event.pointerType || "mouse";
    originRef.current = { x: event.clientX, y: event.clientY };
    const point = { x: event.clientX, y: event.clientY };
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      // The native contextmenu may have opened it first on some engines.
      if (performance.now() - lastTouchOpenAtRef.current < 1200) return;
      firedRef.current = true;
      if (event.pointerType !== "mouse") lastTouchOpenAtRef.current = performance.now();
      onLongPress(point);
    }, LONG_PRESS_MS);
  }, [clear, onLongPress]);

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const origin = originRef.current;
    if (!origin) return;
    if (
      Math.abs(event.clientX - origin.x) > LONG_PRESS_MOVE_CANCEL_PX ||
      Math.abs(event.clientY - origin.y) > LONG_PRESS_MOVE_CANCEL_PX
    ) {
      clear();
    }
  }, [clear]);

  const onPointerEnd = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    originRef.current = null;
  }, []);

  const onClickCapture = useCallback((event: React.MouseEvent<HTMLElement>) => {
    if (!firedRef.current) return;
    firedRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const onContextMenu = useCallback((event: React.MouseEvent<HTMLElement>) => {
    if (!onLongPress) return;
    event.preventDefault();
    const now = performance.now();
    const isTouch = lastPointerTypeRef.current !== "mouse";
    // Already opened by the long-press timer (or a duplicate native event).
    if (isTouch && now - lastTouchOpenAtRef.current < 1500) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const point = {
      x: event.clientX || rect.left + 16,
      y: event.clientY || rect.top + 16,
    };
    if (isTouch) {
      lastTouchOpenAtRef.current = now;
      firedRef.current = true;
    }
    onLongPress(point);
  }, [onLongPress]);

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: onPointerEnd,
    onPointerCancel: onPointerEnd,
    onPointerLeave: onPointerEnd,
    onClickCapture,
    onContextMenu,
  };
}

const ConversationCard = memo(function ConversationCard({
  conversation,
  isSelected,
  onSelect,
  onLongPress,
  isCollapsed,
  myUserId,
  onOpenBotWebApp,
}: {
  conversation: ConversationView;
  isSelected: boolean;
  onSelect: (id: string) => void;
  onLongPress?: (conversation: ConversationView, point: ConversationActionPoint) => void;
  isCollapsed: boolean;
  myUserId: string | null;
  onOpenBotWebApp?: (conversation: ConversationView) => void;
}) {
  const handleSelect = useCallback(() => onSelect(conversation.id), [onSelect, conversation.id]);
  const handleLongPress = useCallback(
    (point: ConversationActionPoint) => onLongPress?.(conversation, point),
    [onLongPress, conversation],
  );
  const longPress = useConversationLongPress(onLongPress ? handleLongPress : undefined);
  const language = useLanguageStore((state) => state.language);
  void language;
  const prefetchConversation = useMessengerStore((s) => s.prefetchConversation);
  const isOnline = !conversation.is_group && conversation.other_is_online;
  const unread = conversation.unread_count ?? 0;
  const lastMessageIsMine = Boolean(myUserId && conversation.last_message_sender_id === myUserId);
  const groupAvatarSrc = conversation.is_group
    ? storageUrl("post-images", conversation.group_avatar_url)
    : null;

  // Real read status for the LAST message (1:1 only): the peer's read line
  // (backend chat_members.other_last_read_at) versus the message time.
  const lastMessageAt = conversation.last_message_at;
  const peerReadLine = !conversation.is_group && !conversation.is_notes ? conversation.other_last_read_at ?? null : null;
  const peerRead = Boolean(peerReadLine && lastMessageAt && Date.parse(peerReadLine) >= Date.parse(lastMessageAt));

  const rawPreview = conversation.last_message_preview;
  const previewIsGift = Boolean(rawPreview?.startsWith("__GIFT__"));
  const previewIsShare = Boolean(rawPreview?.startsWith("__SHARE__"));
  const previewIsSticker = rawPreview === "Стикер";
  const botWebApp = conversation.other_is_bot
    && conversation.other_menu_button?.type === "web_app"
    && conversation.other_menu_button.web_app?.url
    ? conversation.other_menu_button
    : null;

  return (
    <div
      role="button"
      tabIndex={0}
      className={`conversation-card${isSelected ? " is-active" : ""}${unread > 0 ? " has-unread" : ""}${botWebApp ? " has-webapp" : ""}`}
      onClick={handleSelect}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          handleSelect();
        }
      }}
      {...longPress}
      // Warm the last snapshot of this chat while the pointer travels to it, so
      // the click can paint the messages in the same frame (no skeleton).
      onPointerEnter={() => { if (!isSelected) void prefetchConversation(conversation.id); }}
      onFocus={() => { if (!isSelected) void prefetchConversation(conversation.id); }}
      title={isCollapsed ? (conversation.is_group ? conversation.group_name || "Группа" : conversation.other_username || "Диалог") : undefined}
      aria-label={isCollapsed ? (conversation.is_group ? conversation.group_name || "Группа" : conversation.other_username || "Диалог") : undefined}
    >
      <div className="avatar-wrapper">
        <div className="avatar">
          {conversation.is_group ? (
            groupAvatarSrc ? (
              <img src={groupAvatarSrc} alt="" className="h-full w-full object-cover" />
            ) : (
              <span>{getGroupInitials(conversation.group_name)}</span>
            )
          ) : conversation.other_avatar_url ? (
            <UserAvatar
              src={conversation.other_avatar_url}
              userId={conversation.other_user_id}
              alt={conversation.other_username || ""}
              className="w-full h-full"
            />
          ) : (
            <span>{getInitials(conversation.other_username || "")}</span>
          )}
        </div>
        {isOnline && <span className="online-dot" title="Онлайн" />}
      </div>
      <div className="conversation-copy">
        <div className="conversation-head">
          <div className="conversation-user-badge">
            <div className="conversation-name">
              {conversation.is_group ? (
                <span className="conversation-title">{conversation.group_name || "Группа"}</span>
              ) : (
                <UserBadge
                  userId={conversation.other_user_id || ""}
                  username={conversation.other_username || ""}
                  displayName={conversation.other_display_name}
                  emojiId={conversation.other_nickname_emoji_id}
                  disableLink
                  disableHoverCard
                />
              )}
            </div>
          </div>
          <div className="conversation-last-meta" aria-label={`Последнее сообщение: ${formatConversationDate(conversation.last_message_at)}`}>
            {conversation.is_pinned && (
              <Pin size={12} className="conversation-pin-icon" aria-label="Закреплён" />
            )}
            {lastMessageIsMine && !conversation.is_notes && (
              <span
                className={`conversation-status ${peerRead ? "status-double-check is-read" : "status-check"}`}
                aria-label={peerRead ? "Прочитано" : "Не прочитано"}
              >
                {peerRead ? "✓✓" : "✓"}
              </span>
            )}
            {conversation.is_muted && (
              <BellOff
                size={12}
                className="conversation-muted-icon"
                aria-label="Уведомления выключены"
              />
            )}
            <span className="conversation-time">
              {formatConversationDate(conversation.last_message_at)}
            </span>
          </div>
        </div>
        <div className="conversation-meta">
          {/* 1:1 chats now preview the last message too; gifts and shared
              posts render as decorated labels instead of raw tokens. */}
          {rawPreview ? (
            <span className="conversation-preview">
              {previewIsGift && <Gift size={13} className="conversation-preview-icon" aria-hidden="true" />}
              {previewIsShare && <Link2 size={13} className="conversation-preview-icon" aria-hidden="true" />}
              {previewIsSticker && <Sticker size={13} className="conversation-preview-icon" aria-hidden="true" />}
              {messengerConversationPreview(rawPreview)}
            </span>
          ) : !conversation.is_group && (conversation.other_is_online || conversation.other_last_seen_at) ? (
            <span className="conversation-preview muted">
              {formatPresence(
                conversation.other_is_online,
                conversation.other_last_seen_at,
                conversation.presence_hidden,
              )}
            </span>
          ) : (
            <span className="conversation-preview muted">Нет сообщений</span>
          )}
          {unread > 0 && <span className="count-badge">{unread > 99 ? "99+" : unread}</span>}
        </div>
      </div>
      {botWebApp && onOpenBotWebApp && (
        <span
          role="button"
          tabIndex={0}
          className="conversation-webapp-btn"
          title={botWebApp.text || "Открыть приложение"}
          aria-label={botWebApp.text || "Открыть приложение"}
          onPointerDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onOpenBotWebApp(conversation);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              event.stopPropagation();
              onOpenBotWebApp(conversation);
            }
          }}
        >
          <AppWindow size={12} aria-hidden="true" />
          <span>{botWebApp.text || "Открыть"}</span>
        </span>
      )}
    </div>
  );
});

// ─── Notes (Заметки) card — sorted among chats like any conversation ───────
// The personal self-chat. When the backend conversation does not exist yet
// (first visit), a lightweight placeholder card is shown and the conversation
// is created lazily on click.

const NotesCard = memo(function NotesCard({
  notes,
  isSelected,
  isCollapsed,
  creating,
  myUserId,
  onOpen,
  onLongPress,
}: {
  notes: ConversationView | null;
  isSelected: boolean;
  isCollapsed: boolean;
  creating: boolean;
  myUserId: string | null;
  onOpen: () => void;
  onLongPress?: (notes: ConversationView, point: ConversationActionPoint) => void;
}) {
  const handleLongPress = useCallback(
    (point: ConversationActionPoint) => {
      if (notes) onLongPress?.(notes, point);
    },
    [notes, onLongPress],
  );
  const longPress = useConversationLongPress(onLongPress && notes ? handleLongPress : undefined);
  const unread = notes?.unread_count ?? 0;
  const lastMessageIsMine = Boolean(myUserId && notes && notes.last_message_sender_id === myUserId);

  return (
    <button
      type="button"
      className={`conversation-card notes-card${isSelected ? " is-active" : ""}${creating ? " is-creating" : ""}${unread > 0 ? " has-unread" : ""}`}
      onClick={onOpen}
      {...longPress}
      title={isCollapsed ? "Заметки" : undefined}
      aria-label="Заметки — личный зашифрованный чат"
    >
      <div className="avatar-wrapper">
        <div className="avatar notes-avatar">
          <span className="notes-avatar-icon"><StickyNote size={16} strokeWidth={2.1} /></span>
        </div>
      </div>
      <div className="conversation-copy">
        <div className="conversation-head">
          <div className="conversation-user-badge">
            <div className="conversation-name">
              <span className="conversation-title notes-title">Заметки</span>
            </div>
          </div>
          <div className="conversation-last-meta" aria-label={`Последнее сообщение: ${formatConversationDate(notes?.last_message_at)}`}>
            {notes?.is_pinned && (
              <Pin size={12} className="conversation-pin-icon" aria-label="Закреплён" />
            )}
            {lastMessageIsMine && <span className="conversation-status" aria-label="Отправлено">✓</span>}
            <span className="conversation-time">
              {formatConversationDate(notes?.last_message_at)}
            </span>
          </div>
        </div>
        <div className="conversation-meta">
          {notes?.last_message_preview ? (
            <span className="conversation-preview notes-preview">
              {messengerConversationPreview(notes.last_message_preview)}
            </span>
          ) : creating ? (
            <span className="conversation-preview muted">Создаём чат...</span>
          ) : (
            <span className="conversation-preview muted notes-subtitle">Только для тебя · E2E</span>
          )}
          {unread > 0 && <span className="count-badge">{unread > 99 ? "99+" : unread}</span>}
        </div>
      </div>
    </button>
  );
});

/**
 * The conversation rows.
 *
 * Deliberately NOT virtualized and NOT animated on entry: a sidebar list of a
 * few hundred rows is cheap once every row carries the native
 * `content-visibility` contract (`.chat-native-row`) — the browser skips the
 * layout/paint of the rows that are outside the scrollport. Entering the
 * messenger paints the cached list in one frame with no stagger/cascade.
 */
interface ConversationRowWrapperProps {
  children: React.ReactNode;
}

const ConversationRowWrapper = ({ children }: ConversationRowWrapperProps) => (
  <div className="conversation-native-row chat-native-row" style={{ containIntrinsicSize: "auto 72px" }}>
    {children}
  </div>
);

type ConversationListItem =
  | { kind: "notes"; conversation: ConversationView | null }
  | { kind: "conversation"; conversation: ConversationView };

function listItemTime(item: ConversationListItem): number {
  const value = item.conversation?.last_message_at;
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function listItemPinTime(item: ConversationListItem): number {
  const value = item.conversation?.pinned_at;
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

export const ConversationList = memo(function ConversationList({
  onStartChat,
  onSelectConversation,
  onOpenBotWebApp,
  startingChat,
  targetUserId,
  isCollapsed = false,
}: Props) {
  const conversations = useMessengerStore((s) => s.conversations);
  const myUserId = useMessengerStore((s) => s.me?.id ?? null);
  const selectedId = useMessengerStore((s) => s.selectedConversationId);
  const selectConversation = useMessengerStore((s) => s.selectConversation);
  const connection = useMessengerConnection();
  const initLoading = useMessengerStore((s) => s.isInitialLoading);
  const deleteConversation = useMessengerStore((s) => s.deleteConversation);
  const clearConversationHistory = useMessengerStore((s) => s.clearConversationHistory);
  const setConversationPinned = useMessengerStore((s) => s.setConversationPinned);
  const [notesCreating, setNotesCreating] = useState(false);
  const [actionsTarget, setActionsTarget] = useState<{
    conversation: ConversationView;
    point: ConversationActionPoint;
  } | null>(null);
  const [actionBusy, setActionBusy] = useState<"delete" | "clear" | "pin" | null>(null);

  const notesConversation = useMemo(() => conversations.find((c) => c.is_notes) ?? null, [conversations]);

  const listItems = useMemo(() => {
    const items: ConversationListItem[] = conversations
      .filter((c) => !c.is_notes)
      .map((conversation) => ({ kind: "conversation" as const, conversation }));
    items.push({ kind: "notes", conversation: notesConversation });

    // Pinned chats stay above every unpinned chat; within the pinned group
    // the newest pin goes on top. Notes are a normal row in that ordering.
    return items.sort((a, b) => {
      const aPinned = Boolean(a.conversation?.is_pinned);
      const bPinned = Boolean(b.conversation?.is_pinned);
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
      if (aPinned) {
        const byPin = listItemPinTime(b) - listItemPinTime(a);
        if (byPin !== 0) return byPin;
      }
      return listItemTime(b) - listItemTime(a);
    });
  }, [conversations, notesConversation]);

  const handleStartChat = useCallback(() => {
    if (onStartChat && targetUserId) onStartChat(targetUserId);
  }, [onStartChat, targetUserId]);

  const handleSelect = useCallback((id: string) => {
    if (onSelectConversation) {
      onSelectConversation(id);
    } else {
      selectConversation(id);
    }
  }, [onSelectConversation, selectConversation]);

  const handleOpenNotes = useCallback(async () => {
    if (notesConversation) {
      handleSelect(notesConversation.id);
      return;
    }
    setNotesCreating(true);
    const convId = await useMessengerStore.getState().ensureNotesConversation();
    setNotesCreating(false);
    if (convId) handleSelect(convId);
  }, [notesConversation, handleSelect]);

  const handleDeleteChat = useCallback(async () => {
    if (!actionsTarget || actionBusy) return;
    setActionBusy("delete");
    const ok = await deleteConversation(actionsTarget.conversation.id);
    setActionBusy(null);
    if (ok) setActionsTarget(null);
  }, [actionBusy, actionsTarget, deleteConversation]);

  const handleClearHistory = useCallback(async () => {
    if (!actionsTarget || actionBusy) return;
    setActionBusy("clear");
    const ok = await clearConversationHistory(actionsTarget.conversation.id);
    setActionBusy(null);
    if (ok) setActionsTarget(null);
  }, [actionBusy, actionsTarget, clearConversationHistory]);

  const handleTogglePin = useCallback(async () => {
    if (!actionsTarget || actionBusy) return;
    setActionBusy("pin");
    const target = actionsTarget.conversation;
    const ok = await setConversationPinned(target.id, !target.is_pinned);
    setActionBusy(null);
    if (ok) setActionsTarget(null);
  }, [actionBusy, actionsTarget, setConversationPinned]);

  const handleCloseActions = useCallback(() => {
    if (!actionBusy) setActionsTarget(null);
  }, [actionBusy]);

  const openActions = useCallback((conversation: ConversationView, point: ConversationActionPoint) => {
    setActionsTarget({ conversation, point });
  }, []);

  return (
    <>
      {initLoading && conversations.length === 0 ? (
        <ConversationListSkeleton isCollapsed={isCollapsed} />
      ) : (
        <div
          className="conversation-list"
          role="navigation"
          aria-label="Диалоги"
          data-testid="conversation-list"
        >
          {listItems.map((item) =>
            item.kind === "notes" ? (
              <ConversationRowWrapper key="__notes__">
                <NotesCard
                  notes={notesConversation}
                  isSelected={Boolean(notesConversation && selectedId === notesConversation.id)}
                  isCollapsed={isCollapsed}
                  creating={notesCreating}
                  myUserId={myUserId}
                  onOpen={handleOpenNotes}
                  onLongPress={notesConversation ? openActions : undefined}
                />
              </ConversationRowWrapper>
            ) : (
              <ConversationRowWrapper key={item.conversation.id}>
                <ConversationCard
                  conversation={item.conversation}
                  isSelected={item.conversation.id === selectedId}
                  onSelect={handleSelect}
                  onLongPress={openActions}
                  isCollapsed={isCollapsed}
                  myUserId={myUserId}
                  onOpenBotWebApp={onOpenBotWebApp}
                />
              </ConversationRowWrapper>
            ),
          )}

          {conversations.length === 0 && !initLoading && (
            <div className="empty-card">
              <MessageCircle size={18} />
              <p>Диалогов пока нет.</p>
              {targetUserId && onStartChat && (
                <button
                  type="button"
                  className="cta-button"
                  onClick={handleStartChat}
                  disabled={startingChat}
                >
                  {startingChat ? <PentagramLoader size="sm" /> : (
                    <>
                      <UserPlus size={14} /> Открыть диалог
                    </>
                  )}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <ConversationActionsMenu
        conversation={actionsTarget?.conversation ?? null}
        anchor={actionsTarget?.point ?? null}
        busy={actionBusy}
        onClose={handleCloseActions}
        onPin={() => void handleTogglePin()}
        onDelete={() => void handleDeleteChat()}
        onClear={() => void handleClearHistory()}
      />

      {/* Telegram's chat-list footer: a quiet spinner while the socket is
          reconnecting. It floats over the empty space at the bottom-left and
          never moves the list. */}
      {connection !== "connected" && (
        <div className={`messenger-connection-pill is-${connection}`} role="status">
          <span className="messenger-connection-spinner" aria-hidden="true" />
          <span>{connection === "offline" ? "Нет соединения" : "Соединение…"}</span>
        </div>
      )}
    </>
  );
});
