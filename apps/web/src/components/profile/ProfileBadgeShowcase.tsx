import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { badgeRef, pickFeaturedBadge, type Trophy } from "@/utils/trophies";
import { BadgeFace, badgeSearchText } from "./BadgeFace";
import { BadgeDetailDialog } from "./BadgeDetailDialog";
import { BadgeTooltipPortal, useBadgeTooltip } from "./BadgeTooltip";

export interface ProfileBadgeShowcaseProps {
  userId: string;
  isOwnProfile: boolean;
  badges: Trophy[];
  /** "milestone:<group_key>:<level>" | "award:<user_award_id>" | null. */
  featuredBadge?: string | null;
  /** Already-resolved featured badge (e.g. from the profile summary) so the
   *  pinned badge paints immediately, before the full badge wall loads. */
  featuredTrophy?: Trophy | null;
  /** Forum layout wraps every block in a surface panel. */
  panel?: boolean;
  /** Apply the new featured badge to the page state immediately after save. */
  onFeaturedSaved?: (ref: string) => void;
}

/**
 * Full WPD-style achievements showcase that sits directly on the profile,
 * above the tabs: a large featured badge, the collection counter, and the
 * dense progression-ordered grid of every earned badge level + award.
 */
export function ProfileBadgeShowcase({
  userId,
  isOwnProfile,
  badges,
  featuredBadge,
  featuredTrophy: featuredTrophyOverride = null,
  panel = false,
  onFeaturedSaved,
}: ProfileBadgeShowcaseProps) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<Trophy | null>(null);
  const { tooltip, showTooltip, hideTooltip } = useBadgeTooltip();

  const featured = useMemo(
    () => pickFeaturedBadge(badges, featuredBadge) ?? featuredTrophyOverride,
    [badges, featuredBadge, featuredTrophyOverride],
  );
  const featuredRef = (featured ? badgeRef(featured) : featuredBadge) ?? "";

  if (badges.length === 0 && !featured) return null;

  return (
    <section
      className={cn(
        "flex w-full flex-col items-center",
        panel && "surface-panel rounded-xl border border-border/60 p-3 shadow-sm sm:p-4",
      )}
      aria-label={t("profile.badgesCount", { count: badges.length })}
    >
      {/* Featured badge — large, centered, above the grid, like the WPD
          profile header. Shown only when the owner actually picked one. */}
      {featured && (
        <>
          <p className="text-sm font-medium text-muted-foreground sm:text-base">
            {t("profile.featuredBadge")}
          </p>
          <button
            type="button"
            onClick={() => {
              hideTooltip();
              setSelected(featured);
            }}
            onMouseEnter={(e) => showTooltip(featured, e.currentTarget)}
            onMouseLeave={hideTooltip}
            onFocus={(e) => showTooltip(featured, e.currentTarget)}
            onBlur={hideTooltip}
            className="group mt-3 flex flex-col items-center rounded-2xl p-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            aria-label={badgeSearchText(t, featured)}
          >
            <BadgeFace
              trophy={featured}
              size="featured"
              className="w-28 transition-transform duration-300 group-hover:scale-[1.04] sm:w-36"
            />
          </button>
        </>
      )}

      {badges.length > 0 && (
        <>
          <h2 className={cn("text-xl font-semibold tracking-tight text-foreground sm:text-2xl", featured ? "mt-4" : "mt-1")}>
            {t("profile.badgeShowcaseHeading", { count: badges.length })}
          </h2>

          <div className="mt-4 flex w-full flex-wrap justify-center gap-1.5 sm:gap-2">
            {badges.map((badge) => (
          <button
            key={badge.key}
            type="button"
            onClick={() => {
              hideTooltip();
              setSelected(badge);
            }}
            onMouseEnter={(e) => showTooltip(badge, e.currentTarget)}
            onMouseLeave={hideTooltip}
            onFocus={(e) => showTooltip(badge, e.currentTarget)}
            onBlur={hideTooltip}
            className="group relative flex aspect-square w-[calc((100%-3rem)/9)] min-w-[32px] max-w-[48px] items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            aria-label={badgeSearchText(t, badge)}
          >
            <BadgeFace
              trophy={badge}
              flat
              className="h-full w-full transition-transform duration-200 ease-out group-hover:-translate-y-0.5 group-hover:scale-[1.07]"
            />
          </button>
            ))}
          </div>
        </>
      )}

      <BadgeTooltipPortal tooltip={tooltip} />

      <BadgeDetailDialog
        trophy={selected}
        onClose={() => setSelected(null)}
        userId={userId}
        isOwnProfile={isOwnProfile}
        featuredRef={featuredRef}
        onFeaturedSaved={onFeaturedSaved}
      />
    </section>
  );
}
