import { useEffect } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useFriendsStore, type SocialCounts } from "@/stores/friendsStore";
import { entityParam } from "@/utils/entityUrl";
import { cn } from "@/lib/utils";
import { formatCompactNumber } from "@/utils/formatNumber";
import type { Profile } from "@/pages/profile/types";

interface ProfileSocialLinksProps {
  profile: Profile;
  centered?: boolean;
  className?: string;
  /** Show the public aura counter under the social links. */
  showAura?: boolean;
}

/**
 * Social counters block (subscribers / subscriptions / friends) sitting right
 * under the profile flair. Styled as plain text links — no card, border or
 * button chrome — with every counter leading to its dedicated list page. A
 * list hidden by privacy arrives as `null` and simply has no link.
 */
export function ProfileSocialLinks({ profile, centered = false, className, showAura = false }: ProfileSocialLinksProps) {
  const { t } = useTranslation();
  const counts = useFriendsStore((s) => s.socialCounts[profile.id]);
  const fetchSocialCounts = useFriendsStore((s) => s.fetchSocialCounts);
  const profileParam = entityParam(profile) || profile.id;

  useEffect(() => {
    if (!profile.id) return;
    void fetchSocialCounts?.(profile.id);
  }, [profile.id, fetchSocialCounts]);

  const entries: Array<{ key: keyof SocialCounts; label: string; slug: string }> = [
    { key: "subscribers", label: t("profile.subscribers"), slug: "subscribers" },
    { key: "subscriptions", label: t("profile.subscriptions"), slug: "subscriptions" },
    { key: "friends", label: t("profile.friends"), slug: "friends" },
  ];
  const visible = counts ? entries.filter((entry) => typeof counts[entry.key] === "number") : [];
  const aura = showAura && typeof profile.aura === "number" ? profile.aura : null;
  if (visible.length === 0 && aura === null) return null;

  return (
    <div
      className={cn(
        "flex flex-col gap-1",
        centered ? "items-center" : "items-start",
        className,
      )}
    >
      {visible.length > 0 && (
        <nav
          aria-label={t("profile.people")}
          data-testid="profile-social-links"
          className={cn(
            "flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[13px] leading-snug text-muted-foreground sm:text-sm",
            centered ? "justify-center" : "justify-start",
          )}
        >
          {visible.map((entry) => (
            <Link
              key={entry.key}
              to={`/profile/${profileParam}/${entry.slug}`}
              className="inline-flex items-baseline gap-1 text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:underline"
            >
              <span>{entry.label}</span>
              <span className="font-semibold tabular-nums text-foreground">{counts![entry.key]}</span>
            </Link>
          ))}
        </nav>
      )}
      {aura !== null && (
        <span
          data-testid="profile-aura"
          className="inline-flex items-baseline gap-1 text-[13px] leading-snug text-muted-foreground sm:text-sm"
        >
          <span>{t("profile.aura")}</span>
          <span className="font-semibold tabular-nums text-foreground">{formatCompactNumber(aura)}</span>
        </span>
      )}
    </div>
  );
}
