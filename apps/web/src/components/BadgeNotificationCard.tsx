import { useTranslation } from "react-i18next";
import type { Notification } from "@/integrations/api/client";
import { BadgeFace, perkLines } from "@/components/profile/BadgeFace";
import type { Trophy } from "@/utils/trophies";

/**
 * Rich WPD-style "badge granted" card: renders the badge face (uploaded art
 * or vector medallion), its title, flavour description and permanent perks.
 * Used inside notifications from @autoguy (automatic badges) and from staff
 * members granting an award by hand.
 */
export function BadgeNotificationCard({ notification }: { notification: Notification }) {
  const { t } = useTranslation();
  const params = notification.params;
  if (!params) return null;

  const key = params.badge_key || params.award_key || params.group_key;
  if (!key) return null;
  const level = params.level && params.level > 0 ? params.level : 1;

  const translateMaybeKey = (value: string | undefined, fallbackKey: string): string => {
    const raw = (value || "").trim();
    if (raw) {
      if (raw.startsWith("achievements.")) {
        const translated = t(raw);
        if (translated !== raw) return translated;
      } else {
        return raw;
      }
    }
    if (!fallbackKey) return "";
    const translated = t(fallbackKey);
    return translated === fallbackKey ? "" : translated;
  };

  const title =
    translateMaybeKey(params.badge_title || params.award_title, `achievements.${key}.${level}.name`) ||
    translateMaybeKey(undefined, `achievements.${key}.title`) ||
    key;

  const description =
    translateMaybeKey(params.badge_description, `achievements.${key}.${level}.description`) ||
    translateMaybeKey(undefined, `achievements.${key}.description`);

  const perks = perkLines(params.perks, t);
  const trophy: Trophy = {
    key: `notification-badge-${notification.id}`,
    kind: params.award_key ? "award" : "milestone",
    groupKey: key,
    icon: params.badge_icon || "sparkles",
    artUrl: null,
    customArtUrl: params.badge_image_url || null,
    level,
    maxLevel: level,
    name: title,
    description,
    ownerShare: null,
    tier: "common",
    perks: params.perks,
  };

  return (
    <div className="mt-2 rounded-xl border border-border/60 bg-muted/25 p-3">
      <div className="flex items-start gap-3">
        <BadgeFace trophy={trophy} size="featured" className="w-20 shrink-0 sm:w-24" />
        <div className="min-w-0 flex-1 py-0.5">
          <p className="text-sm font-semibold leading-snug text-foreground">{title}</p>
          {description && (
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
          )}
          {perks.length > 0 && (
            <div className="mt-1.5 space-y-0.5">
              {perks.map((line) => (
                <p key={line} className="text-[11px] font-medium text-primary">{line}</p>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
