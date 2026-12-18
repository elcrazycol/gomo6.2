import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import { SubscriptionList } from "@/components/SubscriptionList";
import { FriendRequestsList } from "@/components/FriendRequestsList";
import { useFriendsStore } from "@/stores/friendsStore";
import { ContentEnter } from "@/components/motion/ContentEnter";
import { cn } from "@/lib/utils";

type Mode = "subscribers" | "subscriptions" | "friends" | "requests";

/**
 * The profile's social graph: who follows this user, who they follow, their
 * confirmed friends, and (on the owner's own profile) pending friend requests.
 *
 * The segment control is a real tablist, the counts come from the loaded lists,
 * and the body has explicit loading / error / empty states — the panel no longer
 * disappears while it loads or shows the previous profile's rows after a failed
 * request.
 */
export const SubscriptionsPanel = ({
  userId,
  limit,
  isOwnProfile = false,
}: {
  userId: string;
  limit?: number;
  isOwnProfile?: boolean;
}) => {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>("subscribers");
  const [query, setQuery] = useState("");
  const compact = Boolean(limit);

  const profileSubscribers = useFriendsStore((s) => s.profileSubscribers);
  const profileSubscriptions = useFriendsStore((s) => s.profileSubscriptions);
  const profileFriends = useFriendsStore((s) => s.profileFriends);
  const profileSubscribersFor = useFriendsStore((s) => s.profileSubscribersFor);
  const profileSubscriptionsFor = useFriendsStore((s) => s.profileSubscriptionsFor);
  const profileFriendsFor = useFriendsStore((s) => s.profileFriendsFor);
  const subscribersLoading = useFriendsStore((s) => s.profileSubscribersLoading);
  const subscriptionsLoading = useFriendsStore((s) => s.profileSubscriptionsLoading);
  const friendsLoading = useFriendsStore((s) => s.profileFriendsLoading);
  const subscribersError = useFriendsStore((s) => s.profileSubscribersError);
  const subscriptionsError = useFriendsStore((s) => s.profileSubscriptionsError);
  const friendsError = useFriendsStore((s) => s.profileFriendsError);
  const fetchProfileSubscribers = useFriendsStore((s) => s.fetchProfileSubscribers);
  const fetchProfileSubscriptions = useFriendsStore((s) => s.fetchProfileSubscriptions);
  const fetchProfileFriends = useFriendsStore((s) => s.fetchProfileFriends);
  const friendRequests = useFriendsStore((s) => s.friendRequests);
  const friendRequestsLoaded = useFriendsStore((s) => s.friendRequestsLoaded);
  const fetchFriendRequests = useFriendsStore((s) => s.fetchFriendRequests);

  // Preload every list so switching the toggle never fetches on the spot.
  useEffect(() => {
    if (!userId) return;
    if (profileSubscribersFor !== userId) void fetchProfileSubscribers(userId);
    if (profileSubscriptionsFor !== userId) void fetchProfileSubscriptions(userId);
    if (profileFriendsFor !== userId) void fetchProfileFriends(userId);
    if (isOwnProfile && !friendRequestsLoaded) void fetchFriendRequests();
  }, [
    userId,
    isOwnProfile,
    friendRequestsLoaded,
    profileSubscribersFor,
    profileSubscriptionsFor,
    profileFriendsFor,
    fetchProfileSubscribers,
    fetchProfileSubscriptions,
    fetchProfileFriends,
    fetchFriendRequests,
  ]);

  const effectiveMode: Mode = mode === "requests" && !isOwnProfile ? "subscribers" : mode;
  const isRequests = effectiveMode === "requests";
  const isSubscribers = effectiveMode === "subscribers";
  const isSubscriptions = effectiveMode === "subscriptions";
  const ready = isSubscribers
    ? profileSubscribersFor === userId
    : isSubscriptions
      ? profileSubscriptionsFor === userId
      : profileFriendsFor === userId;
  const list = isSubscribers ? profileSubscribers : isSubscriptions ? profileSubscriptions : profileFriends;
  const loading = !ready || (isSubscribers ? subscribersLoading : isSubscriptions ? subscriptionsLoading : friendsLoading);
  const error =
    ready && !loading && (isSubscribers ? subscribersError : isSubscriptions ? subscriptionsError : friendsError);

  const segments = useMemo(
    () => [
      {
        key: "subscribers" as const,
        label: t("profile.subscribers"),
        count: profileSubscribersFor === userId ? profileSubscribers.length : null,
      },
      {
        key: "subscriptions" as const,
        label: t("profile.subscriptions"),
        count: profileSubscriptionsFor === userId ? profileSubscriptions.length : null,
      },
      {
        key: "friends" as const,
        label: t("profile.friends"),
        count: profileFriendsFor === userId ? profileFriends.length : null,
      },
      ...(isOwnProfile
        ? [
            {
              key: "requests" as const,
              label: t("profile.requests"),
              count: friendRequestsLoaded
                ? friendRequests.incoming.length + friendRequests.outgoing.length
                : null,
            },
          ]
        : []),
    ],
    [
      t,
      isOwnProfile,
      userId,
      friendRequestsLoaded,
      friendRequests.incoming.length,
      friendRequests.outgoing.length,
      profileSubscribersFor,
      profileSubscriptionsFor,
      profileFriendsFor,
      profileSubscribers.length,
      profileSubscriptions.length,
      profileFriends.length,
    ],
  );

  const retry = () => {
    if (!userId) return;
    if (isSubscribers) void fetchProfileSubscribers(userId);
    else if (isSubscriptions) void fetchProfileSubscriptions(userId);
    else void fetchProfileFriends(userId);
  };

  const showSearch = !isRequests && !compact && (list.length > 6 || query.length > 0);

  return (
    <ContentEnter>
      {/* Underline tabs, same language as the profile's own tab bar: square,
          full width, count as a quiet number — no floating pill. */}
      <div
        role="tablist"
        aria-label={t("profile.people")}
        className="mb-1 flex items-stretch gap-4 overflow-x-auto border-b border-border/60 sm:gap-5"
      >
        {segments.map((segment) => {
          const active = effectiveMode === segment.key;
          return (
            <button
              key={segment.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setMode(segment.key)}
              className={cn(
                "relative -mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-0.5 py-2.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {segment.label}
              {segment.count != null && (
                <span className="text-[11px] tabular-nums text-muted-foreground">{segment.count}</span>
              )}
            </button>
          );
        })}
      </div>

      {showSearch && (
        <div className="mb-2 flex items-center gap-2 border border-border/60 bg-background px-3">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("profile.peopleSearch")}
            aria-label={t("profile.peopleSearch")}
            className="h-9 w-full bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
          />
        </div>
      )}

      {effectiveMode === "requests" ? (
        <FriendRequestsList />
      ) : (
        <SubscriptionList
          kind={effectiveMode}
          limit={limit}
          query={query}
          loading={loading}
          error={error}
          onRetry={retry}
        />
      )}
    </ContentEnter>
  );
};
