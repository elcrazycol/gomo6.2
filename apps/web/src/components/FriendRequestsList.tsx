import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AlertCircle, Check, RotateCw, UserX, X } from "lucide-react";
import { useFriendsStore, type FriendRequestItem } from "@/stores/friendsStore";
import { UserAvatar } from "@/components/UserAvatar";
import { UserInlineBadges } from "@/components/UserInlineBadges";
import { profileUrl } from "@/utils/entityUrl";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

const RequestRow = ({
  item,
  direction,
}: {
  item: FriendRequestItem;
  direction: "incoming" | "outgoing";
}) => {
  const { t } = useTranslation();
  const acceptFriendRequest = useFriendsStore((s) => s.acceptFriendRequest);
  const rejectFriendRequest = useFriendsStore((s) => s.rejectFriendRequest);
  const cancelFriendRequest = useFriendsStore((s) => s.cancelFriendRequest);

  const run = async (action: () => Promise<void>, okKey: string, errKey: string) => {
    try {
      await action();
      toast.success(t(okKey));
    } catch {
      toast.error(t(errKey));
    }
  };

  return (
    <div className="flex items-center gap-3 px-2 py-3">
      <Link
        to={profileUrl({ id: item.user_id, public_id: item.public_id })}
        className="flex min-w-0 flex-1 items-center gap-3 transition-colors hover:text-primary"
      >
        <span className="relative shrink-0">
          <UserAvatar src={item.avatar_url} userId={item.user_id} alt={item.username} className="h-10 w-10" />
          {item.is_online && (
            <span
              className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-background bg-emerald-500"
              aria-label={t("time.online")}
            />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1 text-sm font-medium">
            <span className="truncate">{item.display_name || item.username}</span>
            <UserInlineBadges userId={item.user_id} emojiId={item.nickname_emoji_id} className="contents" />
          </span>
          <span className="block truncate text-xs text-muted-foreground">@{item.username}</span>
        </span>
      </Link>

      <div className="flex shrink-0 items-center gap-1.5">
        {direction === "incoming" ? (
          <>
            <button
              type="button"
              onClick={() =>
                void run(
                  () => acceptFriendRequest(item.id, item.user_id),
                  "profile.friendAcceptedToast",
                  "profile.friendActionError",
                )
              }
              title={t("profile.acceptFriendRequest")}
              aria-label={t("profile.acceptFriendRequest")}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <Check className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t("profile.acceptFriendRequest")}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void run(
                  () => rejectFriendRequest(item.id, item.user_id),
                  "profile.friendRejectedToast",
                  "profile.friendActionError",
                )
              }
              title={t("profile.declineFriendRequest")}
              aria-label={t("profile.declineFriendRequest")}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive"
            >
              <X className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t("profile.declineFriendRequest")}</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() =>
              void run(
                () => cancelFriendRequest(item.id, item.user_id),
                "profile.friendRequestCanceled",
                "profile.friendRequestCancelError",
              )
            }
            title={t("profile.cancelFriendRequest")}
            aria-label={t("profile.cancelFriendRequest")}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive"
          >
            <UserX className="h-3.5 w-3.5" />
            <span>{t("profile.cancelFriendRequest")}</span>
          </button>
        )}
      </div>
    </div>
  );
};

const Section = ({
  title,
  empty,
  items,
  direction,
}: {
  title: string;
  empty: string;
  items: FriendRequestItem[];
  direction: "incoming" | "outgoing";
}) => (
  <section>
    <h4 className="flex items-center gap-1.5 px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
      {title}
      <span className="font-normal tabular-nums">{items.length}</span>
    </h4>
    {items.length === 0 ? (
      <p className="px-2 py-4 text-center text-xs text-muted-foreground">{empty}</p>
    ) : (
      <div>
        {items.map((item, index) => (
          <div key={item.id} className={cn(index > 0 && "border-t border-border/50")}>
            <RequestRow item={item} direction={direction} />
          </div>
        ))}
      </div>
    )}
  </section>
);

export const FriendRequestsList = () => {
  const { t } = useTranslation();
  const requests = useFriendsStore((s) => s.friendRequests);
  const loaded = useFriendsStore((s) => s.friendRequestsLoaded);
  const loading = useFriendsStore((s) => s.friendRequestsLoading);
  const error = useFriendsStore((s) => s.friendRequestsError);
  const fetchFriendRequests = useFriendsStore((s) => s.fetchFriendRequests);

  if (!loaded || loading) {
    return (
      <div aria-hidden="true">
        {[0, 1].map((row) => (
          <div key={row} className={cn("flex items-center gap-3 px-3 py-2.5", row > 0 && "border-t border-border/50")}>
            <span className="h-10 w-10 shrink-0 animate-pulse rounded-full bg-muted" />
            <span className="min-w-0 flex-1 space-y-1.5">
              <span className="block h-3 w-32 animate-pulse rounded bg-muted" />
              <span className="block h-3 w-20 animate-pulse rounded bg-muted" />
            </span>
          </div>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center gap-2 border border-dashed border-border/70 bg-muted/10 px-4 py-10 text-center">
        <span className="grid h-10 w-10 place-items-center rounded-full bg-muted text-muted-foreground">
          <AlertCircle className="h-5 w-5" />
        </span>
        <p className="text-sm font-medium">{t("profile.peopleError")}</p>
        <button
          type="button"
          onClick={() => void fetchFriendRequests()}
          className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-foreground/[0.04]"
        >
          <RotateCw className="h-3.5 w-3.5" />
          {t("profile.retry")}
        </button>
      </div>
    );
  }

  const hasAny = requests.incoming.length > 0 || requests.outgoing.length > 0;
  if (!hasAny) {
    return (
      <div className="flex flex-col items-center gap-2 border border-dashed border-border/70 bg-muted/10 px-4 py-10 text-center">
        <span className="grid h-10 w-10 place-items-center rounded-full bg-muted text-muted-foreground">
          <UserX className="h-5 w-5" />
        </span>
        <p className="text-sm font-medium">{t("profile.requestsEmpty")}</p>
        <p className="max-w-xs text-xs leading-snug text-muted-foreground">{t("profile.requestsEmptyHint")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <Section
        title={t("profile.incomingRequests")}
        empty={t("profile.incomingRequestsEmpty")}
        items={requests.incoming}
        direction="incoming"
      />
      <Section
        title={t("profile.outgoingRequests")}
        empty={t("profile.outgoingRequestsEmpty")}
        items={requests.outgoing}
        direction="outgoing"
      />
    </div>
  );
};
