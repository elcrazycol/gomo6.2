import { useCallback, useEffect, useRef } from "react";
import { ArrowLeft, Info, MoreHorizontal, Paperclip, Search, StickyNote } from "lucide-react";
import { UserBadge } from "@/components/UserBadge";
import { UserAvatar } from "@/components/UserAvatar";
import { storageUrl } from "@/utils/storage";
import type { ConversationView } from "./types";
import type { MessengerConnectionStatus } from "@/hooks/useMessengerConnection";
import { formatPresence, getGroupInitials, getInitials } from "./utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const LONG_PRESS_MS = 450;
const MOVE_CANCEL_PX = 10;

interface Props {
  conversation: ConversationView;
  connection: MessengerConnectionStatus;
  typingUsername?: string | null;
  onBack: () => void;
  onOpenInfo: () => void;
  onOpenProfile: (element: HTMLElement) => void;
  onOpenSearch: () => void;
  /** Composer contains text: paperclip moves into the menu button. */
  hasComposerText?: boolean;
  onAttach?: () => void;
}

/**
 * Telegram-style chat header. A long press on the avatar/name/status capsule
 * turns it into in-chat search (the old click still opens the info panel; the
 * release after a long press is swallowed so it does not also open it).
 */
export function ChatTopbar({
  conversation,
  connection,
  typingUsername,
  onBack,
  onOpenInfo,
  onOpenProfile,
  onOpenSearch,
  hasComposerText = false,
  onAttach,
}: Props) {
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    suppressClickRef.current = false;
    startRef.current = { x: event.clientX, y: event.clientY };
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      startRef.current = null;
      suppressClickRef.current = true;
      onOpenSearch();
    }, LONG_PRESS_MS);
  }, [clearTimer, onOpenSearch]);

  const handlePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const start = startRef.current;
    if (!start || timerRef.current === null) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > MOVE_CANCEL_PX) {
      clearTimer();
      startRef.current = null;
    }
  }, [clearTimer]);

  const handlePointerEnd = useCallback(() => {
    clearTimer();
    startRef.current = null;
  }, [clearTimer]);

  const handlePillClickCapture = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return;
    suppressClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const handleContextMenu = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    // A long press must open search, not the native text/callout menu. On
    // desktop there is no long-press gesture, so right-click on the capsule
    // does the same thing as the touch long press.
    event.preventDefault();
    const coarse = typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(pointer: coarse)").matches;
    if (coarse) return;
    onOpenSearch();
  }, [onOpenSearch]);

  return (
    <div className="chat-topbar">
      <div className="chat-topbar-main">
        <button type="button" className="mobile-only messenger-back-button" onClick={(e) => { e.stopPropagation(); onBack(); }} aria-label="Назад">
          <ArrowLeft size={16} />
        </button>
        {/* Avatar + name + status live in one capsule; the back button is
            its own circle beside it (the composer's pill language, moved
            to the header). Long press = search. */}
        <div
          className="chat-topbar-pill"
          onClick={onOpenInfo}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onPointerLeave={handlePointerEnd}
          onClickCapture={handlePillClickCapture}
          onContextMenu={handleContextMenu}
        >
          {conversation.other_user_id && !conversation.is_group && !conversation.is_notes ? (
            <button
              type="button"
              className="chat-topbar-profile-trigger"
              aria-label="Открыть профиль"
              onClick={(event) => {
                event.stopPropagation();
                onOpenProfile(event.currentTarget);
              }}
            >
              <div className="avatar small">
                {conversation.other_avatar_url ? (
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
            </button>
          ) : (
            <div className="avatar small">
              {conversation.is_notes ? (
                <div className="avatar notes-avatar">
                  <span className="notes-avatar-icon"><StickyNote size={18} strokeWidth={2.1} /></span>
                </div>
              ) : conversation.is_group && conversation.group_avatar_url ? (
                <img
                  src={storageUrl("post-images", conversation.group_avatar_url) || undefined}
                  alt=""
                  className="h-full w-full object-cover"
                />
              ) : (
                <span>{getGroupInitials(conversation.group_name)}</span>
              )}
            </div>
          )}
          <div className="chat-topbar-info">
            <div className="chat-topbar-username flex items-center gap-1">
              {conversation.is_notes ? (
                <span className="font-bold text-sm">Заметки</span>
              ) : conversation.is_group ? (
                <span className="font-bold text-sm">{conversation.group_name || "Группа"}</span>
              ) : (
                <UserBadge userId={conversation.other_user_id || ""} username={conversation.other_username || ""} displayName={conversation.other_display_name} emojiId={conversation.other_nickname_emoji_id} disableLink />
              )}
            </div>
            <p className="presence-copy">
              {connection !== "connected" && !conversation.is_notes ? (
                <span className={`presence-connection is-${connection}`}>
                  <span className="presence-connection-dot" aria-hidden="true" />
                  {connection === "offline" ? "Нет соединения" : "Соединение…"}
                </span>
              ) : conversation.is_notes
                ? "Шифрование на устройстве"
                : conversation.encryption_mode === "e2e"
                  ? "🔒 Сквозное шифрование"
                  : typingUsername
                  ? <em>{conversation.is_group ? "печатают..." : "печатает..."}</em>
                  : conversation.is_group
                    ? `${conversation.member_count} участник${conversation.member_count === 1 ? "" : conversation.member_count < 5 ? "а" : "ов"}`
                    : formatPresence(
                        conversation.other_is_online,
                        conversation.other_last_seen_at,
                        conversation.presence_hidden,
                      )
              }
            </p>
          </div>
        </div>
      </div>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="chat-topbar-menu-btn"
            aria-label="Меню чата"
            title="Меню"
            onClick={(event) => event.stopPropagation()}
          >
            <MoreHorizontal size={18} />
            {hasComposerText && (
              <Paperclip
                size={11}
                strokeWidth={2.4}
                className="chat-topbar-menu-attach-badge"
                aria-hidden="true"
              />
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="min-w-[12.5rem]"
          onClick={(event) => event.stopPropagation()}
        >
          {hasComposerText && onAttach && (
            <>
              <DropdownMenuItem
                onSelect={() => onAttach()}
                className="gap-2"
              >
                <Paperclip size={14} />
                Прикрепить
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem
            onSelect={() => onOpenInfo()}
            className="gap-2"
          >
            <Info size={14} />
            Информация о чате
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => onOpenSearch()}
            className="gap-2"
          >
            <Search size={14} />
            Поиск по сообщениям
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
