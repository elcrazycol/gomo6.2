import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { Edit2, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PresenceDot } from "@/components/profile/PresenceDot";
import { FriendButton } from "@/components/FriendButton";
import { FollowButton } from "@/components/FollowButton";
import { PostActionsMenu } from "@/components/PostActionsMenu";
import { UserAvatar } from "@/components/UserAvatar";
import { ProfileFieldReportMenu } from "@/components/profile/ProfileFieldReportMenu";
import type { ProfileCustomization } from "@/utils/profileCustomization";
import type { Profile } from "./types";

// The social-graph block is only needed once the panel is open — keep it in its
// own chunk so the regular social profile never pays for it.
const SubscriptionsPanel = lazy(() =>
  import("@/components/SubscriptionsPanel").then((m) => ({ default: m.SubscriptionsPanel }))
);

export interface ForumProfilePanelProps {
  profile: Profile;
  isOwnProfile: boolean;
  /** canViewSection(privateHideAvatar) — computed by the page. */
  avatarVisible: boolean;
  avatarUrl: string | null;
  currentUser: { id: string } | null;
  /** canViewSection(privateHideFriends) — computed by the page. */
  canViewSubscriptions: boolean;
  /** Live presence values (fallback to profile row when omitted). */
  isOnline?: boolean;
  lastSeen?: string | null;
  presenceVisible?: boolean;
  /** The owner's display customization (carries the saved QR skin). */
  customization?: ProfileCustomization | null;
  onAvatarClick: () => void;
  onOpenMessages: () => void;
  /** isEditing ? save-and-exit : start editing (own profile). */
  onEditClick: () => void;
  /** The viewer blocked this profile — the menu offers «Разблокировать». */
  blockedByMe?: boolean;
  onToggleBlock?: () => void;
  /** The avatar cover — named by the page for the avatar → gallery morph. */
  avatarRef?: (el: HTMLElement | null) => void;
}

/**
 * Compact side column of the forum layout — a stack of independent cards rather
 * than one solid block: an identity card (square cover + write/subscribe
 * actions) and a social-graph card (subscribers / subscriptions). Everything
 * else stays in the content column and reflows around it.
 */
export function ForumProfilePanel({
  profile,
  isOwnProfile,
  avatarVisible,
  avatarUrl,
  currentUser,
  canViewSubscriptions,
  isOnline,
  lastSeen,
  presenceVisible = true,
  customization,
  onAvatarClick,
  onOpenMessages,
  onEditClick,
  blockedByMe = false,
  onToggleBlock,
  avatarRef,
}: ForumProfilePanelProps) {
  const { t } = useTranslation();
  const displayName = profile.display_name?.trim() || profile.username;
  const showActions = !isOwnProfile && !!currentUser;
  const profileOnline = isOnline ?? profile.is_online ?? false;
  const profileLastSeen = lastSeen ?? profile.last_seen ?? profile.last_seen_at ?? null;

  return (
    <div className="space-y-2.5" data-testid="forum-profile-panel">
      {/* Identity card — square cover with the actions pinned underneath. */}
      <section className="surface-panel overflow-hidden rounded-xl border border-border/60 shadow-sm">
        {avatarVisible && (
          <div className="relative">
            <button
              type="button"
              onClick={onAvatarClick}
              aria-label={displayName}
              className="group/avatar relative block w-full overflow-hidden bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              ref={avatarRef}
            >
              <UserAvatar
                src={avatarUrl}
                userId={profile.id}
                alt={displayName}
                square
                className="aspect-square w-full text-3xl transition-transform duration-300 group-hover/avatar:scale-[1.03]"
              />
            </button>
            <PresenceDot
              isOnline={profileOnline}
              lastSeen={profileLastSeen}
              visible={presenceVisible && !profile.presence_hidden}
              tooltipPlacement="end"
              className="absolute bottom-1.5 right-1.5 z-20"
            />
            {!isOwnProfile && currentUser && (
              <ProfileFieldReportMenu
                field="avatar"
                userId={profile.id}
                fieldLabel="аватар"
                className="absolute right-1.5 top-1.5 z-30 h-7 w-7 bg-background/80 backdrop-blur-sm"
              />
            )}
          </div>
        )}

        {(showActions || isOwnProfile) && (
          <div className="space-y-1.5 p-2.5">
            {isOwnProfile ? (
              <div className="flex items-stretch gap-1.5">
                <Button
                  variant="default"
                  onClick={onEditClick}
                  className="h-9 flex-1 gap-1.5 rounded-lg text-xs font-medium"
                >
                  <Edit2 className="h-3.5 w-3.5" />
                  {t("common.edit")}
                </Button>
              </div>
            ) : profile.is_service ? (
              <p className="rounded-lg border border-border/60 bg-muted px-3 py-2 text-center text-xs text-muted-foreground">
                {t("profile.serviceNoMessages")}
              </p>
            ) : (
              <Button
                variant="default"
                onClick={onOpenMessages}
                title={t("profile.write")}
                className="h-9 w-full gap-1.5 rounded-lg text-xs font-medium"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                {t("profile.write")}
              </Button>
            )}

            {showActions && (
              <>
                <FollowButton
                  userId={profile.id}
                  isOwnProfile={isOwnProfile}
                  withLabel
                  className="h-9 w-full rounded-lg text-xs"
                />
                <div className="flex items-stretch gap-1.5">
                  <FriendButton
                    userId={profile.id}
                    isOwnProfile={isOwnProfile}
                    withLabel
                    className="h-9 rounded-lg text-xs"
                  />
                  <PostActionsMenu
                    targetType="user"
                    targetId={profile.id}
                    reportLabel="Пожаловаться на пользователя"
                    reportTargetLabel="на пользователя"
                    triggerTitle="Действия"
                    triggerClassName="h-9 w-9 rounded-lg border border-border/60 bg-background/60"
                    blockedByMe={blockedByMe}
                    onToggleBlock={onToggleBlock}
                  />
                </div>
              </>
            )}
          </div>
        )}
      </section>

      {/* Social-graph card — separate panel, its own header (the in-panel
          «Подписчики / Подписки» toggle) and a scrollable list. */}
      {canViewSubscriptions && (
        <section className="surface-panel rounded-xl border border-border/60 p-2.5 shadow-sm">
          <div className="max-h-[22rem] overflow-y-auto">
            <Suspense fallback={null}>
              <SubscriptionsPanel userId={profile.id} limit={5} isOwnProfile={isOwnProfile} />
            </Suspense>
          </div>
        </section>
      )}
    </div>
  );
}
