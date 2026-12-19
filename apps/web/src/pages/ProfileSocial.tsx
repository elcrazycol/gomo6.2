import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Search } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useFriendsStore } from "@/stores/friendsStore";
import { getCachedProfileSummary, requestProfileSummary, type ProfileSummary } from "@/utils/profileSummaryLoader";
import { SubscriptionList } from "@/components/SubscriptionList";
import { FriendRequestsList } from "@/components/FriendRequestsList";
import { UserAvatar } from "@/components/UserAvatar";
import { ContentEnter } from "@/components/motion/ContentEnter";
import { cn } from "@/lib/utils";

export type ProfileSocialKind = "subscribers" | "subscriptions" | "friends";

interface ProfileSocialProps {
  kind: ProfileSocialKind;
}

const TITLE_KEYS: Record<ProfileSocialKind, string> = {
  subscribers: "profile.subscribers",
  subscriptions: "profile.subscriptions",
  friends: "profile.friends",
};

/**
 * Minimal dedicated social-list page — one route per list (subscribers,
 * subscriptions, friends). It resolves the profile param (UUID or public
 * number), fetches only the list it shows, and reuses the cached store rows
 * and shared row renderer. On the owner's friends page it also hosts pending
 * friend requests.
 */
export default function ProfileSocial({ kind }: ProfileSocialProps) {
  const { t } = useTranslation();
  const { userId: routeParam = "" } = useParams();
  const { user } = useAuth();
  const [summary, setSummary] = useState<ProfileSummary | null>(() =>
    routeParam ? getCachedProfileSummary(routeParam) : null,
  );
  const [summaryResolved, setSummaryResolved] = useState(false);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"list" | "requests">("list");

  useEffect(() => {
    let cancelled = false;
    setTab("list");
    setQuery("");
    if (!routeParam) {
      setSummary(null);
      setSummaryResolved(true);
      return;
    }
    const cached = getCachedProfileSummary(routeParam);
    setSummary(cached);
    if (cached) {
      setSummaryResolved(true);
      return;
    }
    setSummaryResolved(false);
    void requestProfileSummary(routeParam).then((result) => {
      if (cancelled) return;
      setSummary(result);
      setSummaryResolved(true);
    });
    return () => {
      cancelled = true;
    };
  }, [routeParam]);

  const canonicalId = summary?.id ?? "";
  const profileSubscribers = useFriendsStore((s) => s.profileSubscribers);
  const profileSubscriptions = useFriendsStore((s) => s.profileSubscriptions);
  const profileFriends = useFriendsStore((s) => s.profileFriends);
  const subscribersFor = useFriendsStore((s) => s.profileSubscribersFor);
  const subscriptionsFor = useFriendsStore((s) => s.profileSubscriptionsFor);
  const friendsFor = useFriendsStore((s) => s.profileFriendsFor);
  const subscribersLoading = useFriendsStore((s) => s.profileSubscribersLoading);
  const subscriptionsLoading = useFriendsStore((s) => s.profileSubscriptionsLoading);
  const friendsLoading = useFriendsStore((s) => s.profileFriendsLoading);
  const subscribersError = useFriendsStore((s) => s.profileSubscribersError);
  const subscriptionsError = useFriendsStore((s) => s.profileSubscriptionsError);
  const friendsError = useFriendsStore((s) => s.profileFriendsError);
  const friendRequestsLoaded = useFriendsStore((s) => s.friendRequestsLoaded);
  const fetchProfileSubscribers = useFriendsStore((s) => s.fetchProfileSubscribers);
  const fetchProfileSubscriptions = useFriendsStore((s) => s.fetchProfileSubscriptions);
  const fetchProfileFriends = useFriendsStore((s) => s.fetchProfileFriends);
  const fetchFriendRequests = useFriendsStore((s) => s.fetchFriendRequests);

  const isOwnProfile = Boolean(canonicalId && user?.id === canonicalId);
  const canShowRequests = kind === "friends" && isOwnProfile;

  useEffect(() => {
    if (!canonicalId) return;
    const state = useFriendsStore.getState();
    if (kind === "subscribers" && state.profileSubscribersFor !== canonicalId) {
      void fetchProfileSubscribers(canonicalId);
    } else if (kind === "subscriptions" && state.profileSubscriptionsFor !== canonicalId) {
      void fetchProfileSubscriptions(canonicalId);
    } else if (kind === "friends" && state.profileFriendsFor !== canonicalId) {
      void fetchProfileFriends(canonicalId);
    }
  }, [canonicalId, kind, fetchProfileSubscribers, fetchProfileSubscriptions, fetchProfileFriends]);

  useEffect(() => {
    if (!canShowRequests || tab !== "requests") return;
    const state = useFriendsStore.getState();
    if (!state.friendRequestsLoaded && !state.friendRequestsLoading) void fetchFriendRequests();
  }, [canShowRequests, tab, fetchFriendRequests]);

  const readyFor =
    kind === "subscribers" ? subscribersFor === canonicalId
      : kind === "subscriptions" ? subscriptionsFor === canonicalId
        : friendsFor === canonicalId;
  const list = kind === "subscribers" ? profileSubscribers : kind === "subscriptions" ? profileSubscriptions : profileFriends;
  const listLoading =
    kind === "subscribers" ? subscribersLoading : kind === "subscriptions" ? subscriptionsLoading : friendsLoading;
  const listError =
    kind === "subscribers" ? subscribersError : kind === "subscriptions" ? subscriptionsError : friendsError;
  const loading = !canonicalId || !readyFor || listLoading;
  const error = Boolean(canonicalId) && readyFor && !listLoading && listError;

  const showSearch = tab === "list" && (list.length > 6 || query.length > 0);
  const backTo = profileParamHref(routeParam);
  const displayName = summary?.display_name?.trim() || summary?.username || "";
  const title = t(TITLE_KEYS[kind]);
  const count = !loading && !error ? list.length : null;

  const retry = () => {
    if (!canonicalId) return;
    if (kind === "subscribers") void fetchProfileSubscribers(canonicalId);
    else if (kind === "subscriptions") void fetchProfileSubscriptions(canonicalId);
    else void fetchProfileFriends(canonicalId);
  };

  const header = useMemo(
    () => (
      <header className="mb-4 flex items-center gap-3">
        <Link
          to={backTo}
          aria-label={t("common.back", { defaultValue: "Назад" })}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-border/60 bg-background text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        {summary && (
          <UserAvatar
            src={summary.avatar_url}
            userId={summary.id}
            alt={displayName}
            className="h-10 w-10 shrink-0"
          />
        )}
        <div className="min-w-0 flex-1">
          <h1 className="flex items-baseline gap-2 text-lg font-bold leading-tight">
            <span className="truncate">{title}</span>
            {count !== null && <span className="text-sm font-medium tabular-nums text-muted-foreground">{count}</span>}
          </h1>
          {displayName && (
            <p className="truncate text-xs text-muted-foreground">
              {displayName} <span className="text-muted-foreground/60">@{summary?.username}</span>
            </p>
          )}
        </div>
      </header>
    ),
    [backTo, t, summary, displayName, title, count],
  );

  return (
    <main className="relative mx-auto w-full max-w-2xl p-4">
      <ContentEnter>
        {header}

        {summaryResolved && !summary ? (
          <p className="px-2 py-6 text-sm text-muted-foreground">{t("profile.notFoundTitle")}</p>
        ) : (
          <>
            {canShowRequests && (
              <div role="tablist" className="mb-2 flex items-stretch gap-4 border-b border-border/60">
                {(["list", "requests"] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={tab === key}
                    onClick={() => setTab(key)}
                    className={cn(
                      "relative -mb-px inline-flex items-center border-b-2 px-0.5 py-2 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                      tab === key
                        ? "border-primary text-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {key === "list" ? t("profile.friends") : t("profile.requests")}
                  </button>
                ))}
              </div>
            )}

            {tab === "requests" && canShowRequests ? (
              <FriendRequestsList />
            ) : (
              <>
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
                <SubscriptionList
                  kind={kind}
                  query={query}
                  loading={loading}
                  error={error}
                  onRetry={retry}
                />
              </>
            )}
          </>
        )}
      </ContentEnter>
    </main>
  );
}

function profileParamHref(param: string): string {
  return param ? `/profile/${encodeURIComponent(param)}` : "/";
}
