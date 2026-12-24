import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AlertCircle, ChevronRight, Users } from "lucide-react";
import { useFriendsStore, type SubscriptionUser } from "@/stores/friendsStore";
import { UserAvatar } from "@/components/UserAvatar";
import { UserInlineBadges, UserLevelBadge } from "@/components/UserInlineBadges";
import { useRealtimeOnlineStatus, type UserStatus } from "@/hooks/useRealtimeStatus";
import { profileUrl } from "@/utils/entityUrl";
import { cn } from "@/lib/utils";

interface SubscriptionListProps {
  /** `subscribers` = people following this user; `subscriptions` = who they follow; `friends` = confirmed friends. */
  kind: "subscribers" | "subscriptions" | "friends";
  /** Cap the rendered rows (the forum side panel previews the first 5). */
  limit?: number;
  /** Case-insensitive name/username filter (the profile tab's search field). */
  query?: string;
  /** Skeleton rows while the list for this profile is being fetched. */
  loading?: boolean;
  /** Failed request: offer a retry instead of pretending the list is empty. */
  error?: boolean;
  onRetry?: () => void;
}

const matches = (user: SubscriptionUser, query: string): boolean => {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    (user.username ?? "").toLowerCase().includes(needle) ||
    (user.display_name ?? "").toLowerCase().includes(needle)
  );
};

const SubscriptionItem = ({ user, liveStatus, showFriendBadge = true }: { user: SubscriptionUser; liveStatus?: UserStatus; showFriendBadge?: boolean }) => {
  const { t } = useTranslation();
  // Live status from the presence room when available, otherwise the
  // REST-loaded value from the store.
  const isOnline = liveStatus?.is_online ?? user.is_online;

  return (
    <Link
      to={profileUrl({ id: user.user_id, public_id: user.public_id })}
      className="group flex items-center gap-3 px-2 py-3 transition-colors hover:bg-foreground/[0.03]"
    >
      <span className="relative shrink-0">
        <UserAvatar src={user.avatar_url} userId={user.user_id} alt={user.username} className="h-10 w-10" />
        {isOnline && (
          <span
            className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-background bg-emerald-500"
            aria-label={t("time.online")}
          />
        )}
      </span>

      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1 text-sm font-medium">
          <UserLevelBadge userId={user.user_id} />
          <span className="truncate">{user.display_name || user.username}</span>
          <UserInlineBadges
            userId={user.user_id}
            emojiId={user.nickname_emoji_id}
            className="contents"
          />
        </span>
        <span className="block truncate text-xs text-muted-foreground">@{user.username}</span>
      </span>

      {/* Friend badge — confirmed friends are marked inside both follow lists. */}
      {showFriendBadge && user.is_friend && (
        <span className="flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
          <Users className="h-3 w-3" />
          <span>{t("profile.friends")}</span>
        </span>
      )}

      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
};

const SkeletonRows = () => (
  <div aria-hidden="true">
    {[0, 1, 2].map((row) => (
      <div
        key={row}
        className={cn("flex items-center gap-3 px-3 py-2.5", row > 0 && "border-t border-border/50")}
      >
        <span className="h-10 w-10 shrink-0 animate-pulse rounded-full bg-muted" />
        <span className="min-w-0 flex-1 space-y-1.5">
          <span className="block h-3 w-32 animate-pulse rounded bg-muted" />
          <span className="block h-3 w-20 animate-pulse rounded bg-muted" />
        </span>
      </div>
    ))}
  </div>
);

/**
 * Presentational list of subscribers/subscriptions. The parent
 * (SubscriptionsPanel) owns the mode, search and request state, so this file
 * only decides how a list looks in each of its four states: loading, error,
 * empty, ready.
 */
export const SubscriptionList = ({
  kind,
  limit,
  query = "",
  loading = false,
  error = false,
  onRetry,
}: SubscriptionListProps) => {
  const { t } = useTranslation();
  const profileSubscribers = useFriendsStore((s) => s.profileSubscribers);
  const profileSubscriptions = useFriendsStore((s) => s.profileSubscriptions);
  const profileFriends = useFriendsStore((s) => s.profileFriends);

  const list = kind === "subscribers" ? profileSubscribers : kind === "subscriptions" ? profileSubscriptions : profileFriends;
  const filtered = query.trim() ? list.filter((user) => matches(user, query)) : list;
  const shown = limit ? filtered.slice(0, limit) : filtered;
  const hiddenCount = filtered.length - shown.length;

  // Bulk presence: one subscription per visible user (capped inside the hook);
  // snapshots arrive instantly, then deltas keep the dots live. Called before
  // the state branches so the hook order never changes between renders.
  const liveStatuses = useRealtimeOnlineStatus(shown.map((u) => u.user_id));

  if (loading) return <SkeletonRows />;

  if (error) {
    return (
      <div className="flex items-center gap-2 px-2 py-4 text-sm text-muted-foreground">
        <AlertCircle className="h-4 w-4 shrink-0" />
        <span>{t("profile.peopleError")}</span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
          >
            {t("profile.retry")}
          </button>
        )}
      </div>
    );
  }

  if (list.length === 0) {
    const emptyTitle =
      kind === "subscribers"
        ? t("profile.subscribersEmpty")
        : kind === "subscriptions"
          ? t("profile.subscriptionsEmpty")
          : t("profile.friendsEmpty");
    return <p className="px-2 py-4 text-sm text-muted-foreground">{emptyTitle}</p>;
  }

  if (filtered.length === 0) {
    return <p className="px-2 py-4 text-sm text-muted-foreground">{t("profile.peopleNoMatches")}</p>;
  }

  return (
    <div>
      <div>
        {shown.map((user, index) => (
          <div key={user.user_id} className={cn(index > 0 && "border-t border-border/50")}>
            <SubscriptionItem
              user={user}
              liveStatus={liveStatuses.get(user.user_id)}
              showFriendBadge={kind !== "friends"}
            />
          </div>
        ))}
      </div>
      {hiddenCount > 0 && (
        <p className="px-2 pt-2 text-center text-xs text-muted-foreground">
          {t("profile.morePeople", { count: hiddenCount })}
        </p>
      )}
    </div>
  );
};
