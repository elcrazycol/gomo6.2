import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { motion, useReducedMotion } from "motion/react";
import { MessageSquare, Plus, QrCode, Smile } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PostActionsMenu } from "@/components/PostActionsMenu";
import { AvatarUploadProgress } from "@/components/AvatarUploadProgress";
import { NicknameEmoji } from "@/components/NicknameEmoji";
import { BadgeDetailDialog } from "@/components/profile/BadgeDetailDialog";
import { ProfileFlair, normalizeFlairText } from "@/components/profile/ProfileFlair";
import { badgeRef, type Trophy } from "@/utils/trophies";
import { UserInlineBadges } from "@/components/UserInlineBadges";
import { UserAvatar } from "@/components/UserAvatar";
import { StoryRing } from "@/components/stories/StoryRing";
import { useQrDesign } from "@/components/profile/qr/ProfileQrButton";
import { ProfileQrDialog } from "@/components/profile/qr/ProfileQrDialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { FollowButton } from "@/components/FollowButton";
import { FriendButton } from "@/components/FriendButton";
import { useFriendsStore } from "@/stores/friendsStore";
import { hapticSelect } from "@/lib/haptics";
import { parseCssToStyle, type ProfileCustomization } from "@/utils/profileCustomization";
import {
  hoverLift,
  morphOrigin,
  pressFeedback,
  springFor,
} from "@/lib/motion";
import { formatDistanceToNow } from "date-fns";
import { useDateLocale } from "@/i18n/dateLocale";
import { safeDate } from "@/utils/safeDate";
import type { AvatarDragHandlers, Profile } from "./types";

// Heavy interaction-only component — split into a separate chunk so the
// profile page's initial JS is small on mobile. Loaded on first use (edit
// mode) instead of on every visit.
const EmojiPanel = lazy(() => import("@/components/emoji/EmojiPanel").then((m) => ({ default: m.EmojiPanel })));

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
  /** Live flair draft while editing own profile (previews underneath @username). */
  flairDraft?: string;
  customization: ProfileCustomization | null;
  nicknameEmojiId: string | null;
  showOnlineStatus: boolean;
  currentUser: { id: string } | null;
  onAvatarClick: () => void;
  onAvatarUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onNicknameEmojiSelect: (sel: { emojiId: string }) => void;
  onNicknameEmojiRemove: () => void;
  /** Owner-picked featured badge, rendered as a small inline icon next to the nickname. */
  featuredBadge?: Trophy | null;
  /** Applies the new featured ref to page state immediately after save. */
  onFeaturedSaved?: (ref: string) => void;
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
  flairDraft,
  customization,
  nicknameEmojiId,
  showOnlineStatus,
  currentUser,
  onAvatarClick,
  onAvatarUpload,
  onNicknameEmojiSelect,
  onNicknameEmojiRemove,
  featuredBadge = null,
  onFeaturedSaved,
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
  avatarRef,
  avatarMorphing = false,
}: ProfileHeaderProps) {
  const { t } = useTranslation();
  const dateLocale = useDateLocale();
  const reduceMotion = useReducedMotion();
  const nicknameEmojiButtonRef = useRef<HTMLDivElement>(null);

  // ── Avatar long-press menu ───────────────────────────────────────────────
  // The avatar already does one thing on tap: it opens the live story when
  // there is one, the photo gallery otherwise. A long press (only meaningful
  // while a story exists) offers both explicitly: «Открыть историю» /
  // «Открыть аватары», Telegram-style.
  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false);
  const [featuredDialogOpen, setFeaturedDialogOpen] = useState(false);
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

  // Follow/friendship controls are their own components (independent actions);
  // the QR page lives inside the «⋯» menu.
  const [qrOpen, setQrOpen] = useState(false);
  const { design: qrDesign, handleDesignChange: handleQrDesignChange } = useQrDesign(profile, customization, false);
  const socialCounts = useFriendsStore((state) => state.socialCounts[profile.id]);
  const fetchSocialCounts = useFriendsStore((state) => state.fetchSocialCounts);
  useEffect(() => {
    if (!profile.id) return;
    void fetchSocialCounts?.(profile.id);
  }, [profile.id, fetchSocialCounts]);
  // Last seen: the relative time only («2 месяца назад»), never the verbose
  // «был(а) в сети …» sentence. Hidden while privacy withholds it.
  const lastSeenAgo = (() => {
    if (profile.is_online || !profile.last_seen) return "";
    const date = safeDate(profile.last_seen);
    if (!date || Number.isNaN(date.getTime())) return "";
    return formatDistanceToNow(date, { addSuffix: true, locale: dateLocale });
  })();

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

  const avatarElement = avatarVisible && !forumMode ? (
    <motion.div
      style={morphOrigin({ x: 0 })}
      className="-mt-12 shrink-0 sm:-mt-14"
    >
      <StoryRing total={isEditing ? 0 : storyCount} read={storyReadCount} closeFriends={storyCloseFriends}>
        <div className="relative">
          <motion.div
            {...(isOwnProfile && isEditing ? avatarDragHandlers : {})}
            {...hoverLift(reduceMotion, 1.03)}
            {...pressFeedback(reduceMotion, 0.95)}
            transition={springFor("snappy", reduceMotion)}
            className={`w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-muted flex items-center justify-center overflow-hidden cursor-pointer ring-4 ring-card ${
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
  ) : null;

  const nameContent = isEditing && isOwnProfile ? (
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
        <EmojiPanel
          closeOnSelect
          title={t("profile.chooseEmoji")}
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
              <NicknameEmoji emojiId={nicknameEmojiId} sizeClassName="h-[25px] w-[25px]" />
            ) : (
              <Smile className="h-[0.82em] w-[0.82em] text-muted-foreground/50" />
            )}
          </span>
        </EmojiPanel>
      </Suspense>
    </div>
  ) : (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <h1
        className="text-2xl sm:text-[28px] font-bold tracking-tight leading-tight"
        style={customization?.username_css ? parseCssToStyle(customization.username_css) : undefined}
      >
        {profile.display_name?.trim() || profile.username}
      </h1>
      {profile.is_service && (
        <span
          className="px-2 py-1 rounded text-xs font-medium ml-2 bg-primary/10 text-primary"
          title={t("profile.serviceNoMessages")}
        >
          {t("profile.serviceBadge")}
        </span>
      )}
      <UserInlineBadges
        userId={profile.id}
        emojiId={nicknameEmojiId || profile.nickname_emoji_id}
        sizeClassName="h-[25px] w-[25px]"
        featuredTrophy={featuredBadge}
        hideFeatured={Boolean(isOwnProfile && isEditing)}
        onFeaturedClick={
          featuredBadge && !(isOwnProfile && isEditing)
            ? () => setFeaturedDialogOpen(true)
            : undefined
        }
        className="contents"
      />
    </div>
  );

  // Foreign profile: write + follow + friend + the «⋯» menu live under the
  // @username row (centered, with the dots on the right). The QR page stays in
  // the menu. Follow and friendship are two independent actions.
  const profileActionsElement =
    !isOwnProfile && currentUser && !forumMode && !profile.is_service ? (
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        <Button
          type="button"
          size="sm"
          onClick={onOpenMessages}
          title={t("profile.write")}
          className="h-9 gap-1.5 rounded-full px-4"
        >
          <MessageSquare className="h-4 w-4" />
          {t("profile.write")}
        </Button>
        <FollowButton userId={profile.id} isOwnProfile={isOwnProfile} />
        <FriendButton userId={profile.id} isOwnProfile={isOwnProfile} />
        <PostActionsMenu
          targetType="user"
          targetId={profile.id}
          reportLabel="Пожаловаться на пользователя"
          reportTargetLabel="на пользователя"
          triggerTitle="Действия"
          triggerClassName="h-9 w-9 rounded-full border-0 bg-transparent hover:bg-foreground/5"
          blockedByMe={blockedByMe}
          onToggleBlock={onToggleBlock}
        >
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              setQrOpen(true);
            }}
            className="cursor-pointer px-3 py-2 transition-colors hover:bg-primary/15 hover:text-primary focus:bg-primary/15 focus:text-primary"
          >
            <QrCode className="mr-3 h-4 w-4" />
            {t("profile.qrButton")}
          </DropdownMenuItem>
        </PostActionsMenu>
      </div>
    ) : null;

  const usernameRow = (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
      <button
        type="button"
        className={`max-w-full truncate text-left text-[15px] text-muted-foreground ${isOwnProfile ? 'hover:text-primary cursor-pointer transition-colors' : ''}`}
        onClick={isOwnProfile ? onUsernameClick : undefined}
        disabled={!isOwnProfile}
      >
        @{profile.username}
      </button>
      {showOnlineStatus && (profile.is_online || lastSeenAgo) && (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] text-muted-foreground">
          {profile.is_online ? (
            <>
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              <span>{t("time.online")}</span>
            </>
          ) : (
            <span>{lastSeenAgo}</span>
          )}
        </span>
      )}
    </div>
  );

  const activeFlair = normalizeFlairText(
    isEditing && isOwnProfile && flairDraft !== undefined ? flairDraft : profile.flair,
  );
  const flairElement = activeFlair ? (
    <div className={forumMode ? "mt-1.5" : "mt-1.5 flex max-w-full justify-center"}>
      <ProfileFlair
        flair={activeFlair}
        css={customization?.flair_css}
        centered={!forumMode}
        onClick={
          isEditing && isOwnProfile
            ? () => document.getElementById("profile-flair-input")?.focus()
            : undefined
        }
      />
    </div>
  ) : null;

  // Social counters: each value is null when the owner's privacy hides that
  // list from this viewer, so hidden lists simply do not render.
  const hasSocialCounts = Boolean(
    socialCounts &&
      (socialCounts.subscribers !== null ||
        socialCounts.subscriptions !== null ||
        socialCounts.friends !== null),
  );
  const socialCountsElement = hasSocialCounts && socialCounts ? (
    <div
      data-testid="profile-social-counts"
      className={`mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground sm:text-xs ${
        forumMode ? "justify-start" : "justify-center"
      }`}
    >
      {socialCounts.subscribers !== null && (
        <span>
          {t("profile.subscribers")}{" "}
          <span className="font-semibold tabular-nums text-foreground">{socialCounts.subscribers}</span>
        </span>
      )}
      {socialCounts.subscriptions !== null && (
        <span>
          {t("profile.subscriptions")}{" "}
          <span className="font-semibold tabular-nums text-foreground">{socialCounts.subscriptions}</span>
        </span>
      )}
      {socialCounts.friends !== null && (
        <span>
          {t("profile.friends")}{" "}
          <span className="font-semibold tabular-nums text-foreground">{socialCounts.friends}</span>
        </span>
      )}
    </div>
  ) : null;

  return (
    <div className="flex flex-col gap-2">
      {forumMode ? (
        /* Forum mode keeps the compact left-aligned identity for the side panel. */
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="flex min-w-0 flex-1 items-start gap-3 sm:gap-4">
            <motion.div style={morphOrigin({ x: 0 })} className="min-w-0 flex-1">
              <div className="relative">
                <div className="flex items-end justify-between gap-2 sm:gap-3">
                  {nameContent}
                </div>
              </div>
              {usernameRow}
              {flairElement}
              {socialCountsElement}
            </motion.div>
          </div>
        </div>
      ) : (
        /* Social layout — WPD composition: the avatar is the centered hero
           overlapping the cover, the nickname sits underneath it. */
        <div className="flex flex-col items-center">
          {avatarElement}
          <motion.div
            style={morphOrigin({ x: 0 })}
            className="mt-2 flex min-w-0 max-w-full flex-col items-center"
          >
            <div className="flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1">
              {nameContent}
            </div>
            <div className="mt-0.5 flex justify-center">
              {usernameRow}
            </div>
            {flairElement}
            {socialCountsElement}
            {profileActionsElement}
          </motion.div>
        </div>
      )}

      <ProfileQrDialog
        open={qrOpen}
        onClose={() => setQrOpen(false)}
        profile={profile}
        design={qrDesign}
        canEdit={false}
        onDesignChange={handleQrDesignChange}
      />

      {featuredBadge && (
        <BadgeDetailDialog
          trophy={featuredDialogOpen ? featuredBadge : null}
          onClose={() => setFeaturedDialogOpen(false)}
          userId={profile.id}
          isOwnProfile={isOwnProfile}
          featuredRef={badgeRef(featuredBadge)}
          onFeaturedSaved={onFeaturedSaved}
        />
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
