import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Trophy as TrophyIcon } from "lucide-react";
import {
  badgeRef,
  pickFeaturedBadge,
  trophyDescription,
  trophyName,
  type Trophy,
} from "@/utils/trophies";
import { BadgeFace, badgeSearchText, perkLines } from "./BadgeFace";
import { BadgeDetailDialog } from "./BadgeDetailDialog";
import { BadgeTooltipPortal, useBadgeTooltip } from "./BadgeTooltip";

export interface ProfileBadgeWallProps {
  userId: string;
  isOwnProfile: boolean;
  badges: Trophy[];
  loaded: boolean;
  /** "milestone:<group_key>:<level>" | "award:<user_award_id>" | null. */
  featuredBadge?: string | null;
  /** Apply the new featured badge to the page state immediately after save. */
  onFeaturedSaved?: (ref: string) => void;
}

/**
 * WPD-style profile badge wall: featured badge on top, collection count, and a
 * dense hex grid of every earned milestone level + hand-granted award. Clicking
 * a tile opens its detail (description, rarity, perms, proof link) and — for
 * the owner — lets them pin it as the featured badge.
 */
export function ProfileBadgeWall({
  userId,
  isOwnProfile,
  badges,
  loaded,
  featuredBadge,
  onFeaturedSaved,
}: ProfileBadgeWallProps) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<Trophy | null>(null);
  const { tooltip, showTooltip, hideTooltip } = useBadgeTooltip();

  const featured = useMemo(
    () => pickFeaturedBadge(badges, featuredBadge),
    [badges, featuredBadge],
  );

  if (!loaded) return null;

  if (badges.length === 0) {
    return <p className="text-muted-foreground">{t("profile.noAchievements")}</p>;
  }

  const currentFeaturedRef = featured ? badgeRef(featured) : "";

  return (
    <div className="space-y-6 pt-5 sm:pt-6">
      {/* Featured badge — same big centered presentation as the profile
          showcase, shown only when the owner actually picked one. */}
      {featured && (
        <section className="flex flex-col items-center text-center">
          <p className="text-sm font-medium text-muted-foreground sm:text-base">
            {t("profile.featuredBadge")}
          </p>
          <button
            type="button"
            onClick={() => setSelected(featured)}
            className="group mt-3 flex flex-col items-center rounded-xl p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            aria-label={badgeSearchText(t, featured)}
          >
            <BadgeFace
              trophy={featured}
              size="featured"
              className="w-28 transition-transform duration-300 group-hover:scale-[1.04] sm:w-32"
            />
            <span className="mt-2 max-w-xs text-sm font-medium text-foreground">{trophyName(t, featured)}</span>
            <span className="mt-0.5 max-w-sm text-xs text-muted-foreground">{trophyDescription(t, featured)}</span>
            <span className="sr-only">{badgeSearchText(t, featured)}</span>
          </button>
        </section>
      )}

      {/* Count + full wall */}
      <section className="space-y-3">
        <div className="flex items-center justify-center">
          <h3 className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">
            {t("profile.badgesCount", { count: badges.length })}
          </h3>
        </div>

        <div className="grid grid-cols-[repeat(auto-fill,minmax(48px,1fr))] gap-2 sm:grid-cols-[repeat(auto-fill,minmax(54px,1fr))] sm:gap-2.5">
          {badges.map((badge) => {
            const name = trophyName(t, badge);
            const description = trophyDescription(t, badge);
            const perks = perkLines(badge.perks, t);
            return (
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
                className="group relative flex aspect-square w-full items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                aria-label={badgeSearchText(t, badge)}
              >
                <BadgeFace
                  trophy={badge}
                  flat
                  className="h-full w-full transition-transform duration-200 ease-out group-hover:-translate-y-0.5 group-hover:scale-[1.07]"
                />
                <span className="sr-only">
                  {name} — {description}
                  {perks.length > 0 ? ` (${perks.join(", ")})` : ""}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex justify-center pt-1">
          <Link
            to={`/achievements/${userId}`}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-primary group/link"
          >
            <TrophyIcon className="h-4 w-4 transition-colors group-hover/link:text-amber-400" />
            {t("achievements.goToQuests")}
            <span className="text-xs text-muted-foreground/50">({badges.length})</span>
            <span className="ml-1 transition-transform group-hover/link:translate-x-0.5">→</span>
          </Link>
        </div>
      </section>

      <BadgeTooltipPortal tooltip={tooltip} />

      <BadgeDetailDialog
        trophy={selected}
        onClose={() => setSelected(null)}
        userId={userId}
        isOwnProfile={isOwnProfile}
        featuredRef={currentFeaturedRef}
        onFeaturedSaved={onFeaturedSaved}
      />
    </div>
  );
}
