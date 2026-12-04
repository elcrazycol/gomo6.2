import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { motion, useReducedMotion } from "motion/react";
import { Edit2, MessageSquare, Palette, Plus, Smile } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AdminBadge } from "@/components/AdminBadge";
import { FriendButton } from "@/components/FriendButton";
import { PostActionsMenu } from "@/components/PostActionsMenu";
import { AvatarUploadProgress } from "@/components/AvatarUploadProgress";
import { NicknameEmoji } from "@/components/NicknameEmoji";
import { OnlineStatus } from "@/components/OnlineStatus";
import { UserAvatar } from "@/components/UserAvatar";
import { StoryRing } from "@/components/stories/StoryRing";
import { ProfileQrButton } from "@/components/profile/qr/ProfileQrButton";
import { hapticSelect } from "@/lib/haptics";
import { parseCssToStyle, type ProfileCustomization } from "@/utils/profileCustomization";
import {
  hoverLift,
  morphOrigin,
  pressFeedback,
  springFor,
} from "@/lib/motion";
import type { AvatarDragHandlers, Profile } from "./types";

// Heavy interaction-only component — split into a separate chunk so the
// profile page's initial JS is small on mobile. Loaded on first use (edit
// mode) instead of on every visit.
const EmojiPicker = lazy(() => import("@/components/EmojiPicker").then((m) => ({ default: m.EmojiPicker })));

export interface ProfileHeaderProps {
  profile: Profile;
  isOwnProfile: boolean;
  isEditing: boolean;
  /** canViewSection(privateHideAvatar) — computed by the page. */
  avatarVisible: boolean;
  avatarUrl: string | null;
  avatarUploading: boolean;
  /** Avatar upload progress, 0..100 (drives the ring loader). */
  avatarUploadPercent: number;
  isAvatarDragging: boolean;
  avatarDragHandlers: AvatarDragHandlers;
  /** Display-name editing field (shown next to the emoji picker in edit mode). */
  newDisplayName: string;
  onNewDisplayNameChange: (value: string) => void;
  customization: ProfileCustomization | null;
  nicknameEmojiId: string | null;
  showOnlineStatus: boolean;
  currentUser: { id: string } | null;
  onAvatarClick: () => void;
  onAvatarUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onNicknameEmojiSelect: (sel: { emojiId: string }) => void;
  onNicknameEmojiRemove: () => void;
  /** isEditing ? save-and-exit : start editing. */
  onEditClick: () => void;
  onUsernameClick: () => void;
  onOpenMessages: () => void;
  /** The viewer blocked this profile — the actions menu offers «Разблокировать». */
  blockedByMe?: boolean;
  onToggleBlock?: () => void;
  /** Forum layout: the avatar and the write/subscribe actions live in the side panel. */
  forumMode?: boolean;
  /** Live stories of this profile → the avatar gets a segmented ring. */
  storyCount?: number;
  storyReadCount?: number;
  storyCloseFriends?: boolean;
  /** Opens the story viewer at the first unread slide. */
  onOpenStories?: () => void;
  /** Opens the composer (own profile, no live story). */
  onAddStory?: () => void;
  /** Edit mode: opens the profile studio (replaces the QR shortcut there). */
  onOpenStudio?: () => void;
  /** The avatar circle — the page uses it as the origin of the
      avatar → gallery morph (see components/profile/AvatarMorph). */
  avatarRef?: (el: HTMLElement | null) => void;
  /** A morph is in flight: the avatar's own furniture (the add-story badge) gets
      out of the way instead of sitting on top of the flying photo. */
  avatarMorphing?: boolean;
}

/** Header row (avatar + identity + actions) — rendered inside the active
 * background variant (banner strip / card / frosted panel / plain). */
export function ProfileHeader({
  profile,
  isOwnProfile,
  isEditing,
  avatarVisible,
  avatarUrl,
  avatarUploading,
  avatarUploadPercent,
  isAvatarDragging,
  avatarDragHandlers,
  newDisplayName,
  onNewDisplayNameChange,
  customization,
  nicknameEmojiId,
  showOnlineStatus,
  currentUser,
  onAvatarClick,
  onAvatarUpload,
  onNicknameEmojiSelect,
  onNicknameEmojiRemove,
  onEditClick,
  onUsernameClick,
  onOpenMessages,
  blockedByMe = false,
  onToggleBlock,
  forumMode = false,
  storyCount = 0,
  storyReadCount = 0,
  storyCloseFriends = false,
  onOpenStories,
  onAddStory,
  onOpenStudio,
  avatarRef,
  avatarMorphing = false,
}: ProfileHeaderProps) {
  const { t } = useTranslation();
  const reduceMotion = useReducedMotion();
  const nicknameEmojiButtonRef = useRef<HTMLDivElement>(null);

  // ── Avatar long-press menu ───────────────────────────────────────────────
  // The avatar already does one thing on tap: it opens the live story when
  // there is one, the photo gallery otherwise. A long press (only meaningful
  // while a story exists) offers both explicitly: «Открыть историю» /
  // «Открыть аватары», Telegram-style.
  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false);
  // Fixed viewport position: the menu is portalled, because the avatar lives
  // inside the banner's transformed/overflow-hidden stack where an absolutely
  // positioned panel would be clipped or painted under the stats row.
  const [avatarMenuPos, setAvatarMenuPos] = useState<{ left: number; top: number } | null>(null);
  const avatarMenuRef = useRef<HTMLDivElement>(null);
  const avatarArtRef = useRef<HTMLElement | null>(null);
  const avatarFileRef = useRef<HTMLInputElement>(null);
  const nameEditRef = useRef<HTMLSpanElement>(null);
  const longPressTimer = useRef<number | null>(null);
  const longPressOrigin = useRef<{ x: number; y: number } | null>(null);
  // The press that opened the menu still ends with a `click` on the avatar;
  // swallow that one (by timestamp — the menu can also be dismissed elsewhere,
  // and the next real tap must work again).
  const suppressClickUntil = useRef(0);
  const hasStory = storyCount > 0 && !!onOpenStories;

  const cancelLongPress = () => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
    longPressOrigin.current = null;
  };

  useEffect(() => () => cancelLongPress(), []);

  // The name is edited where it is displayed (contenteditable span with the
  // profile's own styling), so React must not rewrite it while it has focus —
  // that would move the caret. Seed the text whenever it is not being edited.
  useEffect(() => {
    const el = nameEditRef.current;
    if (!el) return;
    if (document.activeElement === el) return;
    const text = newDisplayName || profile.display_name || profile.username || "";
    if (el.textContent !== text) el.textContent = text;
  }, [newDisplayName, profile.display_name, profile.username, isEditing]);

  // Dismiss the menu on any press outside it, and on Escape.
  useEffect(() => {
    if (!avatarMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (avatarMenuRef.current?.contains(event.target as Node)) return;
      setAvatarMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAvatarMenuOpen(false);
    };
    // The panel is viewport-positioned: scrolling would leave it behind.
    const onScroll = () => setAvatarMenuOpen(false);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll);
    };
  }, [avatarMenuOpen]);

  const handleAvatarPointerDown = (event: React.PointerEvent) => {
    // A fresh press is a fresh gesture: the click that followed the previous
    // long press (if any) has already been delivered.
    suppressClickUntil.current = 0;
    if (!hasStory || isEditing) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    longPressOrigin.current = { x: event.clientX, y: event.clientY };
    longPressTimer.current = window.setTimeout(() => {
      longPressTimer.current = null;
      suppressClickUntil.current = Date.now() + 800;
      hapticSelect();
      const rect = avatarArtRef.current?.getBoundingClientRect();
      const width = 224;
      const left = rect ? Math.min(Math.max(8, rect.left), window.innerWidth - width - 8) : 8;
      setAvatarMenuPos({ left, top: rect ? rect.bottom + 8 : 80 });
      setAvatarMenuOpen(true);
    }, 450);
  };

  const handleAvatarPointerMove = (event: React.PointerEvent) => {
    const origin = longPressOrigin.current;
    if (!origin) return;
    // A scroll/drag is not a long press.
    if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 10) cancelLongPress();
  };

  const handleAvatarClick = () => {
    if (Date.now() < suppressClickUntil.current) return;
    // Edit mode: the avatar IS the editor — tapping it opens the upload picker
    // (no gallery, no story; there is no ring on the avatar while editing).
    if (isOwnProfile && isEditing) {
      avatarFileRef.current?.click();
      return;
    }
    if (storyCount > 0 && onOpenStories) onOpenStories();
    else onAvatarClick();
  };

  // The header itself does not animate in: the page-level fade is the only
  // entrance (see ContentEnter in Profile.tsx). Micro-interactions (hover/press)
  // stay on the controls.

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2 sm:gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-3 sm:gap-4">
        {/* Avatar */}
        {avatarVisible && !forumMode && (
          <motion.div
            style={morphOrigin({ x: 0 })}
          >
          <StoryRing total={isEditing ? 0 : storyCount} read={storyReadCount} closeFriends={storyCloseFriends}>
            <div className="relative">
              <motion.div
                {...(isOwnProfile && isEditing ? avatarDragHandlers : {})}
                {...hoverLift(reduceMotion, 1.03)}
                {...pressFeedback(reduceMotion, 0.95)}
                transition={springFor("snappy", reduceMotion)}
                className={`w-14 h-14 sm:w-20 sm:h-20 rounded-full bg-muted flex items-center justify-center overflow-hidden cursor-pointer ${
                  isOwnProfile && isEditing && isAvatarDragging
                    ? "ring-2 ring-primary ring-offset-2 ring-offset-background"
                    : ""
                }`}
                animate={{ scale: isOwnProfile && isEditing && isAvatarDragging ? 1.05 : 1 }}
                ref={(el) => {
                  avatarArtRef.current = el;
                  avatarRef?.(el);
                }}
                data-testid="profile-avatar"
                onPointerDown={handleAvatarPointerDown}
                onPointerMove={handleAvatarPointerMove}
                onPointerUp={cancelLongPress}
                onPointerCancel={cancelLongPress}
                onPointerLeave={cancelLongPress}
                // A long press with a story has its own menu — never let the
                // native image menu/selection fight it on touch devices.
                onContextMenu={hasStory ? (event) => event.preventDefault() : undefined}
                onClick={handleAvatarClick}
              >
                <UserAvatar src={avatarUrl} userId={profile.id} alt="Avatar" className="w-full h-full" />
              </motion.div>
              {avatarUploading && <AvatarUploadProgress percent={avatarUploadPercent} />}
              {/* The avatar itself is the upload control in edit mode (see
                  handleAvatarClick) — no camera badge on top of it. */}
              {isOwnProfile && isEditing && (
                <input
                  ref={avatarFileRef}
                  type="file"
                  accept="image/*,video/*"
                  onChange={onAvatarUpload}
                  className="hidden"
                />
              )}
              {isOwnProfile && !isEditing && onAddStory && (
                <motion.button
                  type="button"
                  onClick={onAddStory}
                  aria-label={t("stories.addYourStory")}
                  title={t("stories.addYourStory")}
                  {...hoverLift(reduceMotion, 1.08)}
                  {...pressFeedback(reduceMotion, 0.9)}
                  // Leaves on a spring before the photo lifts (it belongs to the
                  // avatar, not to the photo) and springs back when it lands.
                  animate={{
                    scale: avatarMorphing ? 0.2 : 1,
                    opacity: avatarMorphing ? 0 : 1,
                  }}
                  transition={springFor("pop", reduceMotion)}
                  className="absolute -bottom-1 -right-1 grid h-7 w-7 place-items-center rounded-full border-2 border-background bg-primary text-primary-foreground"
                  style={{ pointerEvents: avatarMorphing ? "none" : undefined }}
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={3} />
                </motion.button>
              )}

            </div>
          </StoryRing>
          </motion.div>
        )}

        {/* User Info */}
        <motion.div
          style={morphOrigin({ x: 0 })}
          className="min-w-0 flex-1">
          <div className="flex items-center gap-2 mb-1">
            {isEditing && isOwnProfile ? (
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span
                  ref={nameEditRef}
                  contentEditable
                  suppressContentEditableWarning
                  role="textbox"
                  aria-label={t("auth.displayName")}
                  spellCheck={false}
                  onInput={(event) => onNewDisplayNameChange(event.currentTarget.textContent ?? "")}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      event.currentTarget.blur();
                    }
                  }}
                  onPaste={(event) => {
                    // Plain text only: a pasted fragment must not smuggle markup
                    // into the editable name.
                    event.preventDefault();
                    const text = event.clipboardData.getData("text/plain").replace(/\s+/g, " ").trim();
                    document.execCommand("insertText", false, text);
                  }}
                  className="min-w-[2ch] max-w-full whitespace-pre-wrap break-words bg-transparent text-xl font-bold leading-tight outline-none sm:text-2xl"
                  style={customization?.username_css ? parseCssToStyle(customization.username_css) : undefined}
                />
                {/* The emoji is the control itself — no button, no plate. */}
                <Suspense fallback={null}>
                  <EmojiPicker
                    closeOnSelect
                    triggerClassName="inline-flex shrink-0 self-center"
                    triggerAriaLabel={nicknameEmojiId ? t("profile.changeEmoji") : t("profile.chooseEmoji")}
                    onEmojiSelect={(selection) => {
                      if (nicknameEmojiId && selection.emojiId === nicknameEmojiId) {
                        onNicknameEmojiRemove();
                        return;
                      }
                      onNicknameEmojiSelect(selection);
                    }}
                    triggerRef={nicknameEmojiButtonRef}
                  >
                    <span
                      title={nicknameEmojiId ? t("profile.changeEmoji") : t("profile.chooseEmoji")}
                      className="-m-1 inline-flex items-center p-1 text-xl leading-none sm:text-2xl"
                    >
                      {nicknameEmojiId ? (
                        <NicknameEmoji emojiId={nicknameEmojiId} />
                      ) : (
                        <Smile className="h-[0.82em] w-[0.82em] text-muted-foreground/50" />
                      )}
                    </span>
                  </EmojiPicker>
                </Suspense>
              </div>
            ) : (
              <div className="flex items-center gap-2 flex-wrap">
                <h1
                  className="text-xl sm:text-2xl font-bold"
                  style={customization?.username_css ? parseCssToStyle(customization.username_css) : undefined}
                >
                  {profile.display_name?.trim() || profile.username}
                </h1>
                {(nicknameEmojiId || profile.nickname_emoji_id) && <NicknameEmoji emojiId={nicknameEmojiId || profile.nickname_emoji_id} />}
                <AdminBadge userId={profile.id} />
                {profile.is_service && (
                  <span
                    className="px-2 py-1 rounded text-xs font-medium ml-2 bg-primary/10 text-primary"
                    title={t("profile.serviceNoMessages")}
                  >
                    {t("profile.serviceBadge")}
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 gap-y-0.5 flex-wrap">
            <button
              type="button"
              className={`text-sm text-muted-foreground ${isOwnProfile ? 'hover:text-primary cursor-pointer transition-colors' : ''}`}
              onClick={isOwnProfile ? onUsernameClick : undefined}
              disabled={!isOwnProfile}
            >
              @{profile.username}
            </button>
            {showOnlineStatus && (
              <>
                <span className="text-muted-foreground">·</span>
                <OnlineStatus
                  userId={profile.id}
                  isOnline={profile.is_online}
                  lastSeen={profile.last_seen}
                  withoutPrefix
                />
              </>
            )}
          </div>
        </motion.div>
      </div>

      {/* Edit Button (own profile). In forum mode editing lives in the side panel. */}
      {isOwnProfile && !forumMode && (
        <motion.div
          style={morphOrigin({ x: 1 })}
          {...pressFeedback(reduceMotion)}
          className="flex shrink-0 items-center gap-1"
        >
          {isEditing ? (
            /* Editing: the studio replaces the QR shortcut here. */
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onOpenStudio}
              title={t("profile.studio")}
              aria-label={t("profile.studio")}
              className="h-9 w-9 shrink-0 rounded-xl text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
            >
              <Palette className="h-4 w-4" />
            </Button>
          ) : (
            /* Share this profile as a QR code — beside «Изменить», as in Telegram. */
            <ProfileQrButton profile={profile} customization={customization} isOwnProfile />
          )}
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 shrink-0 rounded-xl text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
            onClick={onEditClick}
          >
            {isEditing ? (
              <span className="text-lg leading-none text-green-500">✓</span>
            ) : (
              <Edit2 className="h-4 w-4" />
            )}
          </Button>
        </motion.div>
      )}

      {/* Guests (and service accounts, which have no actions cluster) still get
          the QR page — it is the share affordance of a public profile. */}
      {!isOwnProfile && !forumMode && (!currentUser || profile.is_service) && (
        <motion.div
          style={morphOrigin({ x: 1 })}
          className="shrink-0"
        >
          <ProfileQrButton profile={profile} customization={customization} />
        </motion.div>
      )}

      {/* Share + actions stay in the corner next to the name (as before); the
          message/friends pair lives on its own row below. */}
      {!isOwnProfile && currentUser && !forumMode && !profile.is_service && (
        <motion.div
          style={morphOrigin({ x: 1 })}
          className="flex shrink-0 items-center gap-2"
        >
          <motion.div {...pressFeedback(reduceMotion)}>
            <ProfileQrButton
              profile={profile}
              customization={customization}
              className="h-8 w-8 rounded-[6px]"
            />
          </motion.div>
          <PostActionsMenu
            targetType="user"
            targetId={profile.id}
            reportLabel="Пожаловаться на пользователя"
            reportTargetLabel="на пользователя"
            triggerTitle="Действия"
            triggerClassName="h-8 w-8 rounded-[6px] border border-border/60 bg-background/85 backdrop-blur-md hover:bg-background"
            blockedByMe={blockedByMe}
            onToggleBlock={onToggleBlock}
          />
        </motion.div>
      )}

      </div>

      {/* Message + friends under the identity block: the labelled button needs
          room the corner never had. «Написать» stays the only labelled control. */}
      {/* One action bar across the whole content width: the primary CTA
          stretches (it anchors the row instead of floating in the middle),
          the secondary friend toggle sits on its right edge, and the quiet
          utilities (QR, actions) live up in the corner by the name. */}
      {!isOwnProfile && currentUser && !forumMode && !profile.is_service && (
        <motion.div
          style={morphOrigin({ x: 1 })}
          className="flex items-center gap-2"
        >
          <motion.div {...pressFeedback(reduceMotion)} className="min-w-0 flex-1">
            <Button
              variant="default"
              size="sm"
              onClick={onOpenMessages}
              className="h-9 w-full justify-center gap-1.5 rounded-[6px] px-4 text-sm font-medium shadow-sm outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0"
              title={t("profile.write")}
            >
              <MessageSquare className="h-4 w-4" />
              <span>{t("profile.write")}</span>
            </Button>
          </motion.div>
          <FriendButton
            userId={profile.id}
            isOwnProfile={isOwnProfile}
            className="!h-9 !w-9 !rounded-[6px]"
          />
        </motion.div>
      )}

      {/* Long-press choice: live story or the avatar gallery. Portalled to the
          body and viewport-positioned — the avatar sits inside the banner's
          transformed stack, where an inline panel would be clipped. Plain text
          rows, deliberately angular and icon-free. */}
      {createPortal(
        avatarMenuOpen && hasStory && avatarMenuPos ? (
          <motion.div
            ref={avatarMenuRef}
            role="menu"
            aria-label={t("profile.avatarMenuTitle")}
            initial={reduceMotion ? false : { opacity: 0, scale: 0.94, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={springFor("pop", reduceMotion)}
            style={{ position: "fixed", left: avatarMenuPos.left, top: avatarMenuPos.top }}
            className="z-[120] w-48 origin-top-left overflow-hidden rounded-xl border border-border/70 bg-card/95 p-1 shadow-xl shadow-black/25 backdrop-blur-xl"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setAvatarMenuOpen(false);
                onOpenStories?.();
              }}
              className="flex w-full items-center rounded-lg px-3 py-2.5 text-left text-sm font-medium text-foreground transition-colors hover:bg-foreground/5"
            >
              {t("profile.openStory")}
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setAvatarMenuOpen(false);
                onAvatarClick();
              }}
              className="flex w-full items-center rounded-lg px-3 py-2.5 text-left text-sm font-medium text-foreground transition-colors hover:bg-foreground/5"
            >
              {t("profile.openAvatars")}
            </button>
          </motion.div>
        ) : null,
        document.body,
      )}
    </div>
  );
}
