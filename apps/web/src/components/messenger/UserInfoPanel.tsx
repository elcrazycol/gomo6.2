import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Ban, Bell, BellOff, ChevronLeft, ExternalLink, FileText, Gift, Image as ImageIcon, KeyRound, MoreHorizontal, Play, Search, StickyNote, Unlock, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DropsBalance } from "@/components/DropsBalance";
import { UserInlineBadges, UserLevelBadge } from "@/components/UserInlineBadges";
import { CurrencyIcon } from "@/components/CurrencyIcon";
import { useProfileSummary } from "@/hooks/useProfileSummary";
import { UserAvatar } from "@/components/UserAvatar";
import { storageUrl, giftImageUrl } from "@/utils/storage";
import { GESTURE_OWNING_SELECTOR } from "@/utils/overlaySwipeGesture";
import { formatPresence, getGroupInitials, getInitials } from "./utils";
import type { GiftCatalogItem } from "@/components/GiftCard";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import { messengerApi, type SharedAttachment } from "@/services/messengerApi";
import { apiClient } from "@/integrations/api/client";
import { useAuthenticatedAttachmentUrl } from "./attachmentMedia";
import { useMessengerStore } from "@/stores/messengerStore";
import type { Attachment, GroupMember } from "./types";

interface Props {
  open: boolean;
  onClose: () => void;
  conversationId: string;
  // 1:1 fields
  userId?: string;
  username?: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  isOnline?: boolean | null;
  lastSeenAt?: string | null;
  /** The peer blocked the viewer: presence is hidden, the label is «давно». */
  presenceHidden?: boolean;
  isMuted?: boolean;
  /** The viewer already blocked this user (conversation row flag). */
  blockedByMe?: boolean;
  /** Jump to the message a shared attachment belongs to. */
  onJumpToMessage?: (messageId: string) => void;
  // Group fields
  isGroup?: boolean;
  groupName?: string | null;
  groupAvatarUrl?: string | null;
  memberCount?: number;
  /** Personal encrypted notes self-chat: show the notes card instead of a user profile. */
  isNotes?: boolean;
  /** Notes only: open the notes encryption panel from the three-dot menu. */
  onOpenSecurity?: () => void;
}

const SHARED_MEDIA_LIMIT = 9;
const SHARED_FILE_LIMIT = 4;

/** Horizontal travel that commits the gesture to the axis (px). */
const SWIPE_START_PX = 8;
/** Share of the page width dragged back that closes it. */
const CLOSE_FRACTION = 0.28;
/** Rightward flick speed that closes it regardless of distance (px/ms). */
const CLOSE_VELOCITY = 0.45;

/** `user-info-panel` becomes a full page below this width (see messenger.css). */
const PAGE_MODE_QUERY = "(max-width: 980px)";

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  /** Chosen on the first few pixels: `x` drags the page, `y` is a scroll. */
  axis: "x" | "y" | null;
  lastX: number;
  lastAt: number;
}

/**
 * Telegram-style chat profile panel.
 *
 * Desktop: a quiet sidebar card — who this is, the two switches people actually
 * change here (notifications, block), and the media already exchanged in the
 * conversation.
 *
 * Mobile: the same content as a full page, pushed in from the right the way
 * Telegram opens a chat profile, closed by a back-swipe (drag to the right) or
 * the floating arrow. Everything is loaded when the panel opens — the message
 * history is never touched.
 */
export function UserInfoPanel({
  open,
  onClose,
  conversationId,
  userId,
  username,
  displayName,
  avatarUrl,
  isOnline,
  lastSeenAt,
  presenceHidden = false,
  isMuted = false,
  blockedByMe = false,
  onJumpToMessage,
  isGroup,
  groupName,
  groupAvatarUrl,
  memberCount,
  isNotes = false,
  onOpenSecurity,
}: Props) {
  const setConversationMuted = useMessengerStore((s) => s.setConversationMuted);
  const setConversationBlockedByMe = useMessengerStore((s) => s.setConversationBlockedByMe);
  const loadConversations = useMessengerStore((s) => s.loadConversations);

  const [giftCatalog, setGiftCatalog] = useState<GiftCatalogItem[]>([]);
  const [showCatalog, setShowCatalog] = useState(false);
  const [selectedGift, setSelectedGift] = useState<GiftCatalogItem | null>(null);
  const [showSendDialog, setShowSendDialog] = useState(false);
  const [message, setMessage] = useState("");
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [groupMembers, setGroupMembers] = useState<GroupMember[]>([]);
  const [sending, setSending] = useState(false);
  const [showAddMember, setShowAddMember] = useState(false);
  const [addMemberQuery, setAddMemberQuery] = useState("");
  const [addMemberResults, setAddMemberResults] = useState<Array<{ id: string; username: string; display_name: string | null; avatar_url: string | null }>>([]);

  const [muted, setMuted] = useState(isMuted);
  const [muteBusy, setMuteBusy] = useState(false);
  const [blocked, setBlocked] = useState(blockedByMe);
  const [blockBusy, setBlockBusy] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [media, setMedia] = useState<SharedAttachment[]>([]);
  const [files, setFiles] = useState<SharedAttachment[]>([]);
  const [mediaLoading, setMediaLoading] = useState(false);
  const mediaLoadedForRef = useRef<string | null>(null);
  const profileSummary = useProfileSummary(!isNotes && !isGroup ? userId : undefined);
  const dropsBalance =
    typeof profileSummary?.drops_balance === "number" ? profileSummary.drops_balance : null;

  useEffect(() => {
    setMuted(isMuted);
  }, [isMuted, conversationId]);

  useEffect(() => {
    setBlocked(blockedByMe);
  }, [blockedByMe, conversationId]);

  // The component stays mounted while the reader switches chats: drop the
  // previous conversation's media/member rows synchronously in the same
  // commit that changes conversationId (no stale group members / attachments).
  useEffect(() => {
    mediaLoadedForRef.current = null;
    setMedia([]);
    setFiles([]);
    setMediaLoading(false);
    setGroupMembers([]);
    setSelectedGift(null);
    setShowCatalog(false);
    setShowSendDialog(false);
  }, [conversationId]);

  useEffect(() => {
    if (!open || isNotes) return;
    apiClient
      .request<GiftCatalogItem[]>("/api/v1/gift_catalog")
      .then((res) => setGiftCatalog((res.data ?? []) as GiftCatalogItem[]))
      .catch(() => {});
  }, [open, isNotes]);

  useEffect(() => {
    if (!open || isGroup || !userId) return;
    let cancelled = false;
    messengerApi
      .listBlocks()
      .then((blocks) => {
        if (!cancelled) setBlocked(blocks.some((block) => block.user_id === userId));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, isGroup, userId]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const firstLoad = mediaLoadedForRef.current !== conversationId;
    if (firstLoad) {
      // Fresh conversation (or the very first open): no old list to retain.
      setMedia([]);
      setFiles([]);
      setMediaLoading(true);
    }
    Promise.all([
      messengerApi.listSharedAttachments(conversationId, ["image", "video"], SHARED_MEDIA_LIMIT),
      messengerApi.listSharedAttachments(conversationId, ["file", "audio"], SHARED_FILE_LIMIT),
    ])
      .then(([mediaRows, fileRows]) => {
        if (cancelled) return;
        mediaLoadedForRef.current = conversationId;
        setMedia(mediaRows);
        setFiles(fileRows);
      })
      .catch(() => {
        // A failed background refresh keeps the already-painted media; only a
        // failed first load falls back to the empty state.
        if (!cancelled && firstLoad) {
          setMedia([]);
          setFiles([]);
        }
      })
      .finally(() => {
        if (!cancelled) setMediaLoading(false);
      });
    return () => { cancelled = true; };
  }, [open, conversationId]);

  useEffect(() => {
    if (!open || !isGroup || !conversationId) return;
    let cancelled = false;
    messengerApi.getGroupMembers(conversationId)
      .then((members) => {
        if (!cancelled) setGroupMembers(members);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, isGroup, conversationId]);

  useEffect(() => {
    if (!showAddMember || !addMemberQuery.trim()) {
      setAddMemberResults([]);
      return;
    }
    const timer = window.setTimeout(() => {
      apiClient
        .request<Array<{ id: string; username: string; display_name: string | null; avatar_url: string | null }>>(
          `/api/v1/drops/users/search?q=${encodeURIComponent(addMemberQuery.trim())}`,
        )
        .then((res) => setAddMemberResults((res.data ?? []) as typeof addMemberResults))
        .catch(() => setAddMemberResults([]));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [showAddMember, addMemberQuery]);

  const handleAddMember = useCallback(async (memberId: string) => {
    if (!conversationId) return;
    try {
      await messengerApi.addGroupMembers(conversationId, [memberId]);
      const members = await messengerApi.getGroupMembers(conversationId);
      setGroupMembers(members);
      setShowAddMember(false);
      setAddMemberQuery("");
    } catch (err) {
      const text = err instanceof Error ? err.message : "";
      if (/friend/i.test(text)) toast.error("Добавлять в группу можно только друзей");
      else if (/limit/i.test(text)) toast.error("Достигнут лимит участников группы (100)");
      else toast.error("Не удалось добавить участника");
    }
  }, [conversationId]);

  const handleToggleMute = useCallback(async () => {
    if (muteBusy) return;
    const next = !muted;
    setMuted(next);
    setMuteBusy(true);
    try {
      await messengerApi.setMuted(conversationId, next);
      setConversationMuted(conversationId, next);
    } catch {
      setMuted(!next);
      toast.error("Не удалось изменить уведомления");
    } finally {
      setMuteBusy(false);
    }
  }, [muteBusy, muted, conversationId, setConversationMuted]);

  const handleToggleBlock = useCallback(async () => {
    if (!userId || blockBusy) return;
    const next = !blocked;
    setBlockBusy(true);
    try {
      if (next) await messengerApi.blockUser(userId);
      else await messengerApi.unblockUser(userId);
      setBlocked(next);
      setConfirmBlock(false);
      // The chat behind the panel swaps its composer for the unblock bar (and
      // the peer's presence is hidden immediately, as the server does).
      setConversationBlockedByMe(conversationId, next);
      if (!next) void loadConversations({ force: true });
      toast.success(next ? "Пользователь заблокирован" : "Пользователь разблокирован");
    } catch {
      toast.error(next ? "Не удалось заблокировать" : "Не удалось разблокировать");
    } finally {
      setBlockBusy(false);
    }
  }, [userId, blocked, blockBusy, conversationId, setConversationBlockedByMe, loadConversations]);

  const sendDialogImage = selectedGift ? giftImageUrl(selectedGift.image_url) : null;

  const handleSendGift = async () => {
    if (!selectedGift || sending) return;
    setSending(true);
    try {
      await apiClient.request("/api/v1/gifts/send", {
        method: "POST",
        body: JSON.stringify({
          gift_id: selectedGift.id,
          recipient_id: userId,
          message: message.trim() || undefined,
          is_anonymous: isAnonymous,
        }),
      });
      toast.success(`Подарок «${selectedGift.name}» отправлен!`);
      setMessage("");
      setIsAnonymous(false);
      setShowSendDialog(false);
      setSelectedGift(null);
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : "Не удалось отправить подарок");
    } finally {
      setSending(false);
    }
  };

  const jumpTo = useCallback((messageId: string) => {
    onJumpToMessage?.(messageId);
    onClose();
  }, [onJumpToMessage, onClose]);

  const avatarSrc = avatarUrl ? storageUrl("post-images", avatarUrl) || undefined : undefined;

  // ── Back-swipe (mobile page mode) ──────────────────────────────────────
  // The page enters from the right, so dragging it back to the right is the
  // reverse gesture. The offset lives in a CSS variable (`--panel-drag`) that
  // is part of both transforms, which lets the release animation continue from
  // the dropped position instead of jumping back to 0 first.
  const panelRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [dragging, setDragging] = useState(false);

  const writeDragOffset = useCallback((px: number) => {
    panelRef.current?.style.setProperty("--panel-drag", `${px.toFixed(1)}px`);
  }, []);

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (!open) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (!window.matchMedia(PAGE_MODE_QUERY).matches) return;
    // A control that owns the horizontal axis (button, link, input, media with
    // native controls) keeps it. This is deliberately narrower than
    // `canStartOverlayDrag`: the page body is a scroll container, and that
    // helper treats any scrollable ancestor as an owner of the gesture — which
    // would make the swipe work nowhere on the page itself.
    if (!(event.target instanceof Element)) return;
    if (event.target.closest(GESTURE_OWNING_SELECTOR)) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      axis: null,
      lastX: event.clientX,
      lastAt: event.timeStamp,
    };
  }, [open]);

  const handlePointerMove = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;

    if (!drag.axis) {
      if (Math.abs(dx) < SWIPE_START_PX && Math.abs(dy) < SWIPE_START_PX) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        // This is a scroll, not a swipe: let the page have it.
        dragRef.current = null;
        return;
      }
      drag.axis = "x";
      setDragging(true);
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }

    drag.lastX = event.clientX;
    drag.lastAt = event.timeStamp;

    const width = event.currentTarget.getBoundingClientRect().width || window.innerWidth;
    // Rightwards only: the page entered from the right, so that is "back".
    writeDragOffset(Math.min(width, Math.max(0, dx)));
  }, [writeDragOffset]);

  const finishDrag = useCallback(
    (event: React.PointerEvent<HTMLElement>, cancelled: boolean) => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (!drag || drag.axis !== "x") return;

      const width = event.currentTarget.getBoundingClientRect().width || window.innerWidth;
      const dx = Math.min(width, Math.max(0, event.clientX - drag.startX));
      const elapsed = event.timeStamp - drag.lastAt;
      const velocity = elapsed > 0 ? (event.clientX - drag.lastX) / elapsed : 0;

      const close = !cancelled && (dx > width * CLOSE_FRACTION || velocity > CLOSE_VELOCITY);

      // Reset the finger offset in the same commit that drops `is-dragging`, so
      // the transform animates from where it was released (0 → exit when
      // closing, back to 0 when snap-back is the answer).
      setDragging(false);
      writeDragOffset(0);
      if (close) onClose();
    },
    [onClose, writeDragOffset],
  );

  return (
    <>
      {open && <div className="user-info-panel-backdrop" onClick={onClose} />}

      <aside
        ref={panelRef}
        className={`user-info-panel ${open ? "is-open" : ""}${dragging ? " is-dragging" : ""}`}
        aria-label="Информация о чате"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishDrag(event, false)}
        onPointerCancel={(event) => finishDrag(event, true)}
      >
        {/* No title bar: the page is just the profile, and the way out floats
            below the status bar (Telegram's back button) instead of sitting in
            a strip that ate 47px of a phone screen. The actions that used to be
            a row of switches in the body live behind the three dots on the
            other side — same circle, same glass. */}
        <button type="button" className="user-info-panel-back" onClick={onClose} aria-label="Назад">
          <ChevronLeft size={22} />
        </button>

        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button type="button" className="user-info-panel-more" aria-label="Ещё">
              <MoreHorizontal size={20} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[13.5rem]">
            {isNotes ? (
              <DropdownMenuItem
                onClick={() => {
                  onClose();
                  onOpenSecurity?.();
                }}
                title="Шифрование заметок"
              >
                <KeyRound className="h-4 w-4" />
                Шифрование заметок
              </DropdownMenuItem>
            ) : (
              <>
                <DropdownMenuItem
                  onClick={() => void handleToggleMute()}
                  disabled={muteBusy}
                  title={muted ? "Включить уведомления" : "Отключить уведомления"}
                >
                  {muted ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
                  {muted ? "Включить уведомления" : "Отключить уведомления"}
                </DropdownMenuItem>
                {userId && (
                  <DropdownMenuItem
                    onClick={() => (blocked ? void handleToggleBlock() : setConfirmBlock(true))}
                    disabled={blockBusy}
                    className={
                      blocked
                        ? "text-green-600 focus:bg-green-500/15 focus:text-green-600"
                        : "text-destructive focus:bg-destructive/15 focus:text-destructive"
                    }
                    title={blocked ? "Разблокировать" : "Заблокировать"}
                  >
                    {blocked ? <Unlock className="h-4 w-4" /> : <Ban className="h-4 w-4" />}
                    {blocked ? "Разблокировать" : "Заблокировать"}
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="user-info-panel-body">
          {isGroup ? (
            <>
              <div className="user-info-avatar">
                {groupAvatarUrl ? (
                  <img src={storageUrl("post-images", groupAvatarUrl) || undefined} alt={groupName || ""} />
                ) : (
                  <span>{getGroupInitials(groupName)}</span>
                )}
              </div>

              <h3 className="user-info-name">{groupName || "Группа"}</h3>
              <p className="user-info-presence">
                {memberCount} участник{memberCount === 1 ? "" : memberCount && memberCount < 5 ? "а" : "ов"}
              </p>

              <div className="user-info-section">
                <div className="user-info-section-head">
                  <span>Участники</span>
                  <button
                    type="button"
                    className="user-info-inline-btn"
                    onClick={() => setShowAddMember((value) => !value)}
                  >
                    <UserPlus size={13} />
                    Добавить
                  </button>
                </div>

                {showAddMember && (
                  <div className="user-info-member-search">
                    <div className="user-info-member-search-field">
                      <Search size={14} aria-hidden="true" />
                      <input
                        type="text"
                        value={addMemberQuery}
                        onChange={(event) => setAddMemberQuery(event.target.value)}
                        placeholder="Найти пользователя…"
                        autoFocus
                      />
                    </div>
                    {addMemberResults.map((user) => (
                      <button
                        key={user.id}
                        type="button"
                        className="user-info-member-row is-result"
                        onClick={() => void handleAddMember(user.id)}
                      >
                        <span className="avatar small">
                          {user.avatar_url ? (
                            <img src={storageUrl("post-images", user.avatar_url) || undefined} alt={user.username} />
                          ) : (
                            <span>{getInitials(user.username)}</span>
                          )}
                        </span>
                        <span className="user-info-member-name">{user.display_name || user.username}</span>
                        <UserPlus size={13} className="user-info-member-add" />
                      </button>
                    ))}
                  </div>
                )}

                {groupMembers.map((member) => (
                  <div key={member.user_id} className="user-info-member-row">
                    <span className="avatar small">
                      {member.avatar_url ? (
                        <img src={storageUrl("post-images", member.avatar_url) || undefined} alt={member.username} />
                      ) : (
                        <span>{getInitials(member.username)}</span>
                      )}
                    </span>
                    <span className="user-info-member-name">
                      <UserLevelBadge userId={member.user_id} />
                      {member.display_name || member.username}
                      <UserInlineBadges
                        userId={member.user_id}
                        emojiId={member.nickname_emoji_id}
                        className="contents"
                      />
                    </span>
                    {member.role === "admin" && <span className="user-info-member-role">admin</span>}
                    {member.is_online && <span className="online-dot" />}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              {isNotes ? (
                <div className="user-info-hero">
                  <div className="user-info-avatar">
                    <div className="notes-avatar">
                      <span className="notes-avatar-icon"><StickyNote size={30} strokeWidth={2} /></span>
                    </div>
                  </div>
                  <h3 className="user-info-name">Заметки</h3>
                  <p className="user-info-presence">Шифрование на устройстве</p>
                </div>
              ) : (
                <div className="user-info-hero">
                  <div className="user-info-avatar">
                    {avatarSrc ? (
                      <UserAvatar src={avatarUrl || ""} userId={userId || ""} alt={username || ""} className="h-full w-full" />
                    ) : (
                      <span>{getInitials(username || "")}</span>
                    )}
                  </div>
                  <h3 className="user-info-name">{displayName || username}</h3>
                  {userId && username && (
                    <Link to={`/profile/${userId}`} className="user-info-username" onClick={onClose}>
                      @{username}
                      <ExternalLink size={11} />
                    </Link>
                  )}
                  <p className="user-info-presence">{formatPresence(isOnline ?? null, lastSeenAt ?? null, presenceHidden)}</p>
                  {dropsBalance !== null && (
                    <div
                      className="user-info-balance"
                      title="Баланс дропсов"
                      aria-label={`Баланс: ${dropsBalance} ${formatDropsLabel(dropsBalance)}`}
                    >
                      <CurrencyIcon kind="drops" className="h-3.5 w-3.5" />
                      <span className="user-info-balance-value">
                        {dropsBalance.toLocaleString("ru-RU")}
                      </span>
                      <span>{formatDropsLabel(dropsBalance)}</span>
                    </div>
                  )}
                </div>
              )}

              {/* No "Профиль" button: the @username above is already the link
                  to the profile, so the wide button only repeated it. */}
              {!isNotes && giftCatalog.length > 0 && (
                <div className="user-info-actions">
                  <button type="button" className="user-info-action-btn primary" onClick={() => setShowCatalog(true)}>
                    <Gift size={14} />
                    Подарить
                  </button>
                </div>
              )}

              <div className="user-info-section">
                <div className="user-info-section-head">
                  <span>Медиа</span>
                  {media.length > 0 && <small>{media.length}</small>}
                </div>
                {mediaLoading ? (
                  <div className="user-info-media-empty">Загружаем…</div>
                ) : media.length > 0 ? (
                  <div className="user-info-media-grid">
                    {media.map((item) => (
                      <SharedMediaTile key={item.id} item={item} onOpen={() => jumpTo(item.message_id)} />
                    ))}
                  </div>
                ) : (
                  <div className="user-info-media-empty">
                    <ImageIcon size={16} />
                    <span>Пока нет фото и видео</span>
                  </div>
                )}
              </div>

              {files.length > 0 && (
                <div className="user-info-section">
                  <div className="user-info-section-head">
                    <span>Файлы</span>
                    <small>{files.length}</small>
                  </div>
                  <div className="user-info-files">
                    {files.map((item) => (
                      <button key={item.id} type="button" className="user-info-file-row" onClick={() => jumpTo(item.message_id)}>
                        <span className="user-info-file-icon"><FileText size={15} /></span>
                        <span className="user-info-file-copy">
                          <span>{item.name}</span>
                          <small>{Math.max(1, Math.round(item.size / 1024))} КБ</small>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </aside>

      <Dialog open={showCatalog} onOpenChange={setShowCatalog}>
        <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
          <DialogHeader className="pr-10">
            <div className="flex items-center justify-between">
              <DialogTitle>Выберите подарок</DialogTitle>
              <DropsBalance />
            </div>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3 py-2">
            {giftCatalog.map((gift) => {
              const catalogImage = giftImageUrl(gift.image_url);
              return (
                <button
                  key={gift.id}
                  type="button"
                  onClick={() => {
                    setSelectedGift(gift);
                    setShowCatalog(false);
                    setShowSendDialog(true);
                  }}
                  className="flex flex-col items-center gap-2 p-3 rounded-lg border border-border hover:border-primary/50 hover:bg-muted/50 transition-colors text-left"
                >
                  <div className="w-16 h-16 rounded-lg bg-muted flex items-center justify-center overflow-hidden">
                    {catalogImage ? (
                      <img src={catalogImage} alt={gift.name} className="w-full h-full object-cover" />
                    ) : (
                      <Gift className="w-8 h-8 text-muted-foreground" />
                    )}
                  </div>
                  <div className="text-center">
                    <p className="text-sm font-medium">{gift.name}</p>
                    <p className="text-xs text-muted-foreground">{gift.price} {formatDropsLabel(gift.price)}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showSendDialog} onOpenChange={setShowSendDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader className="pr-10">
            <div className="flex items-center justify-between">
              <DialogTitle>Отправить подарок</DialogTitle>
              <DropsBalance />
            </div>
          </DialogHeader>
          {selectedGift && (
            <div className="space-y-4">
              <div className="flex items-center gap-4 p-4 bg-muted/50 rounded-lg">
                <div className="w-16 h-16 rounded-lg bg-muted flex items-center justify-center overflow-hidden flex-shrink-0">
                  {sendDialogImage ? (
                    <img src={sendDialogImage} alt={selectedGift.name} className="w-full h-full object-cover" />
                  ) : (
                    <Gift className="w-8 h-8 text-muted-foreground" />
                  )}
                </div>
                <div>
                  <p className="font-medium">{selectedGift.name}</p>
                  <p className="text-sm text-muted-foreground">{selectedGift.price} {formatDropsLabel(selectedGift.price)}</p>
                </div>
              </div>
              <p className="text-sm text-muted-foreground">
                Получатель: <span className="text-foreground font-medium">@{username}</span>
              </p>
              <div>
                <label className="text-sm font-medium" htmlFor="messenger-gift-msg">Сообщение</label>
                <input
                  id="messenger-gift-msg"
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  placeholder="Напишите что-нибудь…"
                  maxLength={500}
                  className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium">Анонимно</p>
                  <p className="text-xs text-muted-foreground">Получатель не узнает от кого</p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsAnonymous((value) => !value)}
                  className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${isAnonymous ? "bg-primary" : "bg-input"}`}
                  aria-pressed={isAnonymous}
                >
                  <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${isAnonymous ? "translate-x-6" : "translate-x-1"}`} />
                </button>
              </div>
              <Button onClick={() => void handleSendGift()} disabled={sending} className="w-full">
                {sending ? "Отправка…" : `Отправить за ${selectedGift.price} ${formatDropsLabel(selectedGift.price)}`}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={confirmBlock} onOpenChange={setConfirmBlock}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Заблокировать @{username}?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Вы больше не сможете обмениваться сообщениями. Разблокировать можно здесь же.
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" className="user-info-action-btn" onClick={() => setConfirmBlock(false)}>
              Отмена
            </button>
            <button
              type="button"
              className="user-info-action-btn is-danger"
              onClick={() => void handleToggleBlock()}
              disabled={blockBusy}
            >
              Заблокировать
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * One shared-media cell. The full image is fetched through the authenticated
 * attachment cache (the storage bucket is private), and the tile itself links
 * back to the message it came from instead of opening a separate viewer.
 */
/**
 * Clip lengths probed from the video itself, by attachment id. Uploads carry
 * their duration in the meta (the server measured the finished file), but
 * anything older than that field has to be asked once — and a media grid must
 * not pay for the same probe twice per session.
 */
const probedVideoDurations = new Map<string, number>();

/** `0:20` / `1:05` — the tile badge, not a player clock. */
const formatClipLength = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

function SharedMediaTile({ item, onOpen }: { item: SharedAttachment; onOpen: () => void }) {
  const meta = useMemo(() => {
    if (!item.meta) return {} as { preview_key?: string; thumb_hash?: string; lqip?: string; duration?: number };
    try {
      return JSON.parse(item.meta) as { preview_key?: string; thumb_hash?: string; lqip?: string; duration?: number };
    } catch {
      return {};
    }
  }, [item.meta]);

  const attachment = useMemo<Attachment>(() => ({
    id: item.id,
    url: item.url,
    type: item.type === "video" ? "video" : "image",
    name: item.name,
    size: item.size,
    mime: item.mime,
    meta: item.meta,
  }), [item]);

  const isVideo = item.type === "video";
  const metaDuration = typeof meta.duration === "number" && meta.duration > 0 ? meta.duration : null;
  const [probedDuration, setProbedDuration] = useState<number | null>(
    () => probedVideoDurations.get(item.id) ?? null,
  );
  const needsProbe = isVideo && metaDuration === null && probedDuration === null;

  // The thumbnail is always a still frame: the stored poster for a video, the
  // image itself otherwise. (Old uploads predate `preview_key` in the meta, but
  // every processed clip got a `<key>.poster.jpg` next to it.)
  const posterKey = meta.preview_key || (isVideo ? `${item.url}.poster.jpg` : item.url);
  const src = useAuthenticatedAttachmentUrl(attachment, posterKey, true);
  // Reading the length off the clip needs the clip itself — only fetched when
  // the meta has no duration and the session has not probed it yet.
  const videoSrc = useAuthenticatedAttachmentUrl(attachment, item.url, needsProbe);

  // Older uploads predate the meta field: read the length off the clip's own
  // metadata (a small range request, once per attachment per session).
  useEffect(() => {
    if (!needsProbe || !videoSrc) return;
    let cancelled = false;
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    const settle = (seconds: number) => {
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute("src");
      if (cancelled) return;
      const value = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
      probedVideoDurations.set(item.id, value);
      setProbedDuration(value);
    };
    video.onloadedmetadata = () => settle(video.duration);
    video.onerror = () => settle(0);
    video.src = videoSrc;
    return () => {
      cancelled = true;
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute("src");
    };
  }, [needsProbe, videoSrc, item.id]);

  const clipLength = metaDuration ?? (probedDuration && probedDuration > 0 ? probedDuration : null);

  return (
    <button type="button" className="user-info-media-tile" onClick={onOpen} title={item.name}>
      {src ? (
        <img src={src} alt={item.name} loading="lazy" decoding="async" />
      ) : (
        <span className="user-info-media-placeholder" aria-hidden="true" />
      )}
      {isVideo && (
        // Same thumbnail as a photo, with the clip's badge in the bottom-left
        // corner: a filled triangle and how long it runs.
        <span className="user-info-media-badge" aria-hidden="true">
          <Play size={9} fill="currentColor" strokeWidth={0} />
          {clipLength !== null && <span>{formatClipLength(clipLength)}</span>}
        </span>
      )}
    </button>
  );
}
